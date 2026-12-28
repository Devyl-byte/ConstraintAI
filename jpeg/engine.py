"""Read compact JPEGs with the frozen reader and a second bounded deblocking pass."""
import os
os.environ['OPENBLAS_NUM_THREADS']='1'
os.environ['OMP_NUM_THREADS']='1'
os.environ['OPENCV_IO_MAX_IMAGE_PIXELS']='20000000'
import sys
import json
import base64
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import numpy as np
import cv2 as cv
import scan
import cells
from shadow.engine import analyze,readers
from shadow.light import prepare,model_view
from jpeg.paper import corrected
from jpeg.restore import alternate
from digits.table import _bounds


class Footer:
    """Run the separate sequence reader in one batch on printed subtotal crops."""
    def __init__(self):
        self.reader=None

    def corroborate(self,tables):
        if not cells.MODEL.is_file():
            return [None]*len(tables)
        try:
            if self.reader is None:
                self.reader=cells.CellReader()
            crops=[]
            for table in tables:
                cell=table.total
                alt=cv.normalize(cv.GaussianBlur(cell,(0,0),.85),None,0,255,cv.NORM_MINMAX)
                crops.extend([cell,alt])
            result=list(self.reader.recognize(crops))
            pairs=[]
            for i in range(0,len(crops),2):
                a,b=result[i:i+2]
                value=cells.normalize(a[0])
                if value and '.' in value and value==cells.normalize(b[0]) and min(a[1],b[1])>=.90:
                    pairs.append([dict(value=value,score=round(s,6)) for _,s in (a,b)])
                else:
                    pairs.append(None)
            return pairs
        except Exception:
            return [None]*len(tables)


def examine(t,nets):
    if t is None:
        return None
    try:
        return analyze(t,nets,lambda _:None)
    except (ArithmeticError,ValueError,np.linalg.LinAlgError):
        return None


def unstable(evidence):
    """Use the whole page when the originals are clear and consistently aligned."""
    if not evidence:
        return True
    fields=[v for row in evidence['extra'] for v in row.values()]
    weak=sum(max((p[0] for p in v['words'].values()),default=0)<.50*v['views'] for v in fields)
    return weak>len(fields)*.20


def legible(t):
    """Retain each entire table row, column headings and the printed subtotal."""
    im=cv.imdecode(np.frombuffer(base64.b64decode(t.view),np.uint8),0)
    top,bottom,_=_bounds(im)
    step=(bottom-top)/len(t.cells)
    body=im[max(0,round(top-1.6*step)):,:]
    # Smooth ring artifacts but do not threshold faint decimals out of the page.
    ink=cv.GaussianBlur(body,(0,0),.85)
    ink=np.clip((ink.astype(np.float32)-234)*1.28+249,0,255).astype('uint8')
    factor=np.clip(46/step,1.,1.38)
    zoom=cv.resize(ink,None,fx=factor,fy=factor,interpolation=cv.INTER_CUBIC)
    return base64.b64encode(cv.imencode('.png',zoom)[1]).decode('ascii')


def run(data,nets=None,footer=None):
    page=prepare(data)
    t=page.table
    if (t is not None and not t.compact) or data[:2]!=b'\xff\xd8':
        return None
    scan_info=scan.analyze(data)
    if not scan_info['compact']:
        return None
    nets=nets or readers()
    e=examine(t,nets)
    edge=False
    if e is None:
        cleaned=corrected(data)
        extra=examine(cleaned,nets)
        if extra:
            edge=True
            t,e=cleaned,extra
    alt=alternate(data,len(t.cells) if e else scan_info['rows'])
    if alt and e and (t.layout!=alt.layout or len(t.cells)!=len(alt.cells)):
        alt=None
    other=examine(alt,nets)
    if not e and not other:
        return dict(geo=dict(rows=scan_info['rows'],angle=scan_info['angle'],compact=True,
                             processed=bool(scan_info['image'])),view=scan_info['image'],evidence=None)
    if not e:
        t,e=alt,other
        alt=other=None
        edge=True
    tables=[t,alt] if other else [t]
    pairs=(footer or Footer()).corroborate(tables)
    e['independent']=pairs[0]
    if other:
        other['independent']=pairs[1]
    # First request selection uses only optical stability and layout, never
    # arithmetic answers, prior responses, labels, JPEG names or confidence in Patram.
    use_clean=bool(edge or (other and unstable(e)))
    if use_clean:
        view=legible(alt if other and not edge else t)
        enlarged=True
    else:
        view,enlarged=model_view(t,e)
    geo=dict(rows=len(t.cells),angle=t.angle,compact=True,processed=True,
             illumination=bool(page.corrected or edge),enlarged=enlarged,
             edgeRecovery=edge,jpegCheck=bool(other),cleanView=use_clean)
    return dict(geo=geo,view=view,evidence=e,alternative=other)


if __name__=='__main__':
    print(json.dumps(run(sys.stdin.buffer.read()),allow_nan=False,separators=(',',':')))

