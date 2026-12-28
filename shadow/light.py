"""Conservative local illumination correction for small scans."""
from dataclasses import dataclass
import base64
import cv2 as cv
import numpy as np
import scan
from digits.table import prepare as locate, _bounds


@dataclass
class Page:
    table: object
    corrected: bool
    contrast: float


def normalize_paper(gray):
    """Estimate paper at native resolution so the deskew step still samples only once."""
    w=gray.shape[1]
    # A closing fills text. The following robust fit suppresses bright JPEG
    # fringes and lets the estimate follow a moving shadow across the page.
    radius=max(3,round(w*.009))
    kernel=cv.getStructuringElement(cv.MORPH_ELLIPSE,(2*radius+1,)*2)
    im=gray.astype(np.float32)
    sigma=max(3.,w*.015)
    smooth=lambda a:cv.GaussianBlur(a,(0,0),sigma)
    light=smooth(cv.morphologyEx(im,cv.MORPH_CLOSE,kernel))
    for _ in range(2):
        residual=im-light
        # Ignore deep foreground ink while fitting the local paper surface.
        weight=np.exp(-.5*(residual/14)**2)
        light+=smooth(weight*residual)/np.maximum(.08,smooth(weight))
    body=light[len(gray)//4:len(gray)*4//5,w//5:-w//15]
    p5,p90=np.percentile(body,[5,90])
    contrast=float((p90-p5)/max(p90,1))
    # Bound amplification on near-black areas. Preserve banners and margins.
    gain=np.clip(249/np.maximum(light,95),1,2.45)
    gain=1+(gain-1)*np.clip((light-60)/42,0,1)
    corrected=np.clip(np.rint(im*gain),0,255).astype('uint8')
    return corrected,contrast


def prepare(data):
    gray=cv.imdecode(np.frombuffer(data,np.uint8),0)
    if gray is None or min(gray.shape)<32:
        raise ValueError('Invalid image')
    if gray.shape[1]>=640:
        return Page(locate(data),False,0.)
    corrected,contrast=normalize_paper(gray)
    if contrast>.24:
        # The gain map is computed from the original image alone. Re-detect
        # the rows from three strips and reject inconsistent geometry.
        clean=locate(cv.imencode('.png',corrected)[1].tobytes())
        if clean is not None:
            original=scan.analyze(data)
            if original['rows'] and len(clean.cells)!=original['rows']:
                return Page(None,False,contrast)
            return Page(clean,True,contrast)
    return Page(locate(data),False,contrast)


def model_view(t,readings):
    """Enlarge the actual printed table if several crops have unstable readings."""
    if not t.compact or not t.view or not readings:
        return t.view,False
    cells=[v for row in readings['extra'] for v in row.values()]
    weak=sum(max((x[0] for x in v['words'].values()),default=0)*2<v['views'] for v in cells)
    if weak<2:
        return t.view,False
    gray=cv.imdecode(np.frombuffer(base64.b64decode(t.view),np.uint8),0)
    bars=_bounds(gray)
    if not bars:
        return t.view,False
    top,bottom,stroke=bars
    pitch=(bottom-top)/len(t.cells)
    # Retain the entire ruled area, labels and footer, with margin above
    # the column names. No synthesized characters or OCR hints are overlaid.
    area=gray[max(0,round(top-1.65*pitch)):,:]
    # Suppress near-white JPEG blocks. Limit sharpening around dark strokes.
    softened=cv.GaussianBlur(area,(0,0),.72)
    paper=cv.GaussianBlur(cv.dilate(softened,np.ones((9,9),np.uint8)),(0,0),3)
    ink=cv.subtract(paper,softened).astype(np.float32)
    floor=np.maximum(0.,ink-15)
    enhanced=np.clip(255-1.55*floor,0,255).astype(np.uint8)
    view=cv.resize(enhanced,None,fx=1.28,fy=1.28,interpolation=cv.INTER_CUBIC)
    return base64.b64encode(cv.imencode('.png',view)[1]).decode('ascii'),True

