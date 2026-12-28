"""Read glyphs on a single printed page. No reference data, model requests or arithmetic."""
from dataclasses import replace
import numpy as np
from digits.glyph import Network, WEIGHTS
from digits.layout import measure, fit, patches

# Each transform samples the input image anew.
VIEWS=((0,0,1),(-.06,0,1),(.06,0,1),(0,-.045,1),(0,.045,1),(0,0,.985),(0,0,1.015))


def readers():
    return [Network(),Network(WEIGHTS.with_name('alternate.npz'))]


def neighbors(stack,p,lines):
    """Relative visual evidence from aligned digit shapes on *other* rows."""
    k,n,_,_=stack.shape
    if n>1100:
        raise ValueError('Too many digits')
    # Exclude neighboring strokes. Normalize for illumination, then register
    # small pixel offsets before estimating the mean shape of each class.
    x=stack[:,:,1:-1,2:-2].astype(np.float32).reshape(k,n,-1)
    x-=x.mean(2,keepdims=True)
    x/=np.maximum(1,np.linalg.norm(x,axis=-1,keepdims=True))
    labels=p[:,:10].argmax(1)
    confident=p[:,:10].max(1)>.90
    scores=np.zeros_like(p)
    for row in np.unique(lines):
        target=lines==row
        known=confident&~target
        if known.sum()<24:
            continue
        mask=(labels[:,None]==np.arange(10))*known[:,None]
        count=mask.sum(0)
        def centroid(aligned):
            m=mask.astype(np.float32).T@aligned/np.maximum(count,1)[:,None]
            return m/np.maximum(.01,np.linalg.norm(m,axis=1,keepdims=True))
        centers=centroid(x[0])
        shift=np.arange(k)[:,None]
        penalty=.015*(shift>=9)+.005*(shift>0)
        for _ in range(2):
            sim=np.einsum('ijk,jk->ij',x,centers[labels])
            best=(sim-penalty).argmax(0)
            aligned=x[best,np.arange(n)]
            centers=centroid(aligned)
        # Downweight pixel variations common to the page, e.g. JPEG ringing.
        delta=aligned[known]-centers[labels[known]]
        cov=delta.T@delta/len(delta)
        ridge=max(1e-6,2*cov.trace()/len(cov))
        mat=np.linalg.inv(cov+np.eye(len(cov))*ridge)*ridge
        test=x[:,target]
        w=centers@mat
        match=test@w.T-.5*np.sum(w*centers,axis=1)-.5*np.sum((test@mat)*test,axis=2,keepdims=True)
        evidence=(match-.6*penalty[:,:,None]).max(0)
        if (count>=2).sum()<5:
            continue
        evidence[:,count<2]=np.median(evidence[:,count>=2],axis=1,keepdims=True)
        scores[target,:10]=evidence-evidence.max(1,keepdims=True)
    return scores


def classify(crops,nets):
    full=crops.reshape(-1,*crops.shape[-2:])
    return np.mean([net.predict(full) for net in nets],axis=0).reshape(*crops.shape[:2],-1).mean(0)


def total_scores(cell,ratio,space,nets):
    """Fit the footer separately. Score punctuation and width without using the sum."""
    b=measure(cell,'subtotal')
    ht=b.bottom-b.top
    width=b.right-b.left
    options=[]
    for grouped in (False,True):
        for count in range(3,15):
            if grouped and count<=5:
                continue
            gaps=1+int(grouped)*((count-3)//3)
            # A narrow leading 1 or trailing 1 can reduce the visible width by
            # roughly a third of a digit. Require the boundary glyph to agree.
            for left,right in ((0,0),(.34,0),(0,.34),(.33,.33)):
                pitch=width/(count+space*gaps-.17-left-right)
                relative=pitch/(ratio*ht)
                if abs(relative-1)>.22:
                    continue
                region=replace(b,left=b.left-left*pitch,right=b.right+right*pitch)
                batch=np.stack([patches([region],pitch,ht,space,grouped,[count],*view) for view in VIEWS])
                scores=classify(batch,nets)
                if (left and scores[0].argmax()!=1) or (right and scores[-1].argmax()!=1):
                    continue
                confidence=np.log(scores[:,:10].max(1).clip(1e-8)).mean()
                options.append((confidence-7*(relative-1)**2-.10*(left+right),scores))
    if not options:
        raise ValueError('Unreadable subtotal')
    return max(options,key=lambda pair:pair[0])[1]


def text_from_scores(p,money):
    s=''.join(map(str,p[:,:10].argmax(1)))
    return s[:-2]+'.'+s[-2:] if money else s


def read_table(table,nets):
    boxes=[measure(c,k) for row in table.cells for c,k in zip(row,table.layout)]
    step,h,space,group,counts,loss=fit(boxes)
    if max(counts)>14 or loss>.11:
        raise ValueError('Uncertain digit spacing')
    views=[(x,y,1.) for x in (0.,-.06,.06,-.12,.12) for y in (0.,-.045,.045)]
    batch=np.stack([patches(boxes,step,h,space,group,counts,*view) for view in views+list(VIEWS[-2:])])
    p=classify(batch[[0,3,6,1,2,15,16]],nets)
    lines=np.repeat(np.arange(len(boxes))//3,counts)
    v=neighbors(batch[:15],p,lines)
    adjusted=p*np.exp(np.clip(v*50,-6,0))
    adjusted/=adjusted.sum(1,keepdims=True)
    split=lambda x:np.split(x,np.cumsum(counts)[:-1])
    footer=total_scores(table.total,step/h,space,nets)
    return boxes,split(p),split(adjusted),footer,loss

