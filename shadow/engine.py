"""CPU-only optical evidence. No Patram output, arithmetic or reference data."""
import os
os.environ['OPENBLAS_NUM_THREADS']='1'
os.environ['OMP_NUM_THREADS']='1'
os.environ['OPENCV_IO_MAX_IMAGE_PIXELS']='20000000'
import sys
import json
from dataclasses import replace
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import numpy as np
import scan
from digits import layout, recognize
from digits.glyph import Network, sample
from digits.engine import evidence, corroborate
from shadow.light import prepare, model_view

MODEL=Path(__file__).with_name('compact.npz')
# Small offsets test whether an apparent stroke is just a crop boundary.
VIEWS=[(x,y,1.) for x in (0.,-.06,.06,-.12,.12) for y in (0.,-.045,.045)]
VIEWS+=list(recognize.VIEWS[-2:])
VIEWS+=[(x,0.,s) for x in (-.055,.055) for s in (.978,1.022)]


def readers():
    return [*recognize.readers(),Network(MODEL)]


def narrow_bounds(boxes,step,h,space,group,counts,nets):
    """Two narrow end figures can shrink an ink span by over half a pitch."""
    result=list(boxes)
    counts=counts.copy()
    for i,(b,num) in enumerate(zip(boxes,counts)):
        money=b.field!='qty'
        normal=layout.positions(num,money,group,space)[0]+.5
        wider=layout.positions(num+1,money,group,space)[0]+.5
        ink=(b.right-b.left)/step
        if ink<normal+.12 or not .48<wider-ink<1.00 or num>=14:
            continue
        # Both bearings must be supported by a confidently transcribed 1.
        extend=(wider-ink-.17)*step/2
        trial=replace(b,left=b.left-extend,right=b.right+extend)
        def inspect(cell,n):
            batch=np.stack([layout.patches([cell],step,h,space,group,[n],*view)
                            for view in recognize.VIEWS[:5]])
            return recognize.classify(batch,nets)
        p=inspect(trial,num+1)
        if min(p[0,1],p[-1,1])<.90 or p[:,:10].max(1).min()<.70:
            continue
        base=inspect(b,num)
        if p[:,:10].max(1).mean()>base[:,:10].max(1).mean()+.12:
            counts[i]=num+1
            result[i]=trial
    return result,counts


def boundary_views(boxes,step,h,space,group,counts):
    """Handle missing side bearings at the outer edges of a blurred field."""
    offsets=np.array([(edge,y) for edge in (-.25,-.18,.18,.25)
                      for y in (-.09,0.,.09)],dtype=np.float32)
    chunks=[]
    for b,num in zip(boxes,counts):
        spans=layout.positions(num,b.field!='qty',group,space)
        right=b.right+.085*step
        width=(spans[0]+.5)*step
        right+=np.clip((b.left-.085*step+width-right)*.40,-.09*step,.09*step)
        x=np.tile(right-spans*step,(len(offsets),1))
        # Keep interior digits in place. Move the first or last crop outward
        # by at most a quarter of the measured character pitch.
        edge=np.where(offsets[:,0]<0,0,num-1)
        x[np.arange(len(offsets)),edge]+=offsets[:,0]*step
        y=(b.top+b.bottom)*.5+offsets[:,1]*h
        tile=sample(b.patch,x.ravel(),np.repeat(y,num),step,h)
        chunks.append(tile.reshape(len(offsets),num,16,12))
    return np.concatenate(chunks,axis=1)


def read_fields(t,nets):
    boxes=[layout.measure(c,k) for row in t.cells for c,k in zip(row,t.layout)]
    step,h,space,group,counts,loss=layout.fit(boxes)
    if max(counts)>14 or loss>.11 or sum(counts)>1100 or h<6:
        raise ValueError('Uncertain spacing')
    boxes,counts=narrow_bounds(boxes,step,h,space,group,counts,nets)
    crops=np.stack([layout.patches(boxes,step,h,space,group,counts,*v) for v in VIEWS])
    crops=np.concatenate((crops,boundary_views(boxes,step,h,space,group,counts)))
    predictions=np.stack([net.predict(crops.reshape(-1,16,12)).reshape(len(crops),-1,12) for net in nets])
    center=predictions[:,[0,3,6,1,2,15,16]].mean(1)
    raw=center[:2].mean(0)
    rows=np.repeat(np.arange(len(boxes))//3,counts)
    v=recognize.neighbors(crops[:15],raw,rows)
    def adapt(p):
        a=p*np.exp(np.clip(v*50,-6,0))
        return a/a.sum(axis=-1,keepdims=True)
    local=adapt(raw)
    blended=.5*(raw+center[2])
    pooled=adapt(blended)
    views=predictions.mean(axis=0)
    votes=np.concatenate([predictions.reshape(-1,len(raw),12),views,adapt(views),center,
                          np.array([raw,local,blended,pooled])])
    split=lambda a:np.split(a,np.cumsum(counts)[:-1],axis=-2)
    footer=recognize.total_scores(t.total,step/h,space,nets[:2])
    return boxes,split(raw),split(local),split(pooled),split(votes),footer,loss


def readings(views,pooled,money):
    """Whole strings actually observed on a single crop. Never splice digits."""
    winners=views.argmax(axis=2)
    probability=views.max(axis=2)
    choices={}
    for digits,pr in zip(winners,probability):
        if digits.max()>=10 or pr.min()<.28:
            continue
        confidence=float(np.exp(np.log(pr).mean()))
        token=''.join(map(str,digits))
        if money:
            token=token[:-2]+'.'+token[-2:]
        word=choices.setdefault(token,[0,0.])
        word[0]+=1
        word[1]=max(word[1],round(confidence,5))
    return dict(words=choices,top=recognize.text_from_scores(pooled,money),views=len(views))


def analyze(t,nets,footer_reader=corroborate):
    boxes,raw,local,pooled,votes,foot,loss=read_fields(t,nets)
    main,extra=[],[]
    for i,b in enumerate(boxes):
        if i%3==0:
            main.append({})
            extra.append({})
        main[-1][b.field]=evidence(raw[i],local[i])
        extra[-1][b.field]=readings(votes[i],pooled[i],b.field!='qty')
    return dict(rows=main,extra=extra,subtotal=evidence(foot,foot),
                independent=footer_reader(t.total),spacingError=round(loss,6))


def run(data,nets=None,footer_reader=corroborate):
    page=prepare(data)
    t=page.table
    if t is None:
        g=scan.analyze(data)
        if g['compact'] or not g['rows']:
            geo={k:g[k] for k in ('rows','angle','compact')}
            geo.update(processed=bool(g['image']),illumination=False,enlarged=False)
            return dict(geo=geo,view=g['image'],evidence=None)
        return None
    geo=dict(rows=len(t.cells),angle=t.angle,compact=bool(t.compact),processed=t.view is not None,
             illumination=page.corrected)
    try:
        result=analyze(t,nets or readers(),footer_reader)
    except (ValueError,ArithmeticError,np.linalg.LinAlgError):
        result=None
    view,geo['enlarged']=model_view(t,result)
    return dict(geo=geo,view=view,evidence=result)


if __name__=='__main__':
    print(json.dumps(run(sys.stdin.buffer.read()),allow_nan=False,separators=(',',':')))

