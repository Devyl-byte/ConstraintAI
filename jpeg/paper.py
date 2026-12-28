"""Remove slowly varying illumination and edge shadows without replacing text."""
import base64
import cv2 as cv
import numpy as np
from digits.table import Table, _bounds
from shadow.light import normalize_paper
import cells
import scan


def whiten(gray):
    # A short, narrow vertical closing bridges ink, following a slanted paper
    # edge much more closely than an isotropic dilate-and-blur background.
    length=2*max(4,round(gray.shape[1]*.013))+1
    image=gray.astype(np.float32)
    close=cv.morphologyEx(image,cv.MORPH_CLOSE,np.ones((length,3),np.uint8))
    light=cv.GaussianBlur(close,(0,0),1.5,sigmaY=2.8)
    # Only adjust pixels supported by their neighborhood. Limit amplification
    # on dark banners and avoid turning the edge of the page into a new stroke.
    for _ in range(2):
        delta=image-light
        weight=np.exp(-.5*(delta/14)**2)
        smooth=lambda a:cv.GaussianBlur(a,(0,0),2.,sigmaY=4.)
        light+=smooth(weight*delta)/np.maximum(.1,smooth(weight))
    gain=np.clip(249/np.maximum(light,85),1,2.75)
    gain=1+(gain-1)*np.clip((light-50)/34,0,1)
    return np.clip(np.rint(image*gain),0,255).astype('uint8')


def frame(gray):
    """Exclude a continuous outer border only across an empty gutter."""
    h,w=gray.shape
    stroke=cv.subtract(cv.GaussianBlur(gray,(0,0),w/120),gray)
    body=stroke[h//4:4*h//5]
    dense=(body>26).mean(axis=0)
    # An edge continues through interline gaps. Digits do not.
    connected=cv.dilate(body,np.ones((1,7),np.uint8))
    border=np.flatnonzero((connected>24).mean(axis=0)>.58)
    border=border[border>w*.91]
    if len(border):
        x=int(border[0])
        gutter=scan.runs(dense[:x]<.035)
        allowed=[(a,b) for a,b in gutter if b-a>=w*.008 and b>x-w*.03]
        if allowed:
            a,b=allowed[-1]
            gray=gray[:,:int(max((a+b)//2,b-.006*w))]
    # Discard only the outside margin when a paper edge looks like a third
    # horizontal separator. A printed footer must still be present below.
    if not _bounds(gray):
        outer=scan.runs((stroke>30).mean(axis=1)>.5)
        limit=[a for a,b in outer if a>.93*h]
        if limit:
            gray=gray[:max(limit)-2]
    return gray


def extract(im,original_rows,angle):
    rows=scan.table_rows(im)
    if not rows or not 3<=rows<=32 or original_rows and rows!=original_rows:
        return None
    bounds=_bounds(im)
    if not bounds:
        return None
    top,bottom,stroke=bounds
    patches=cells.boxes(im,rows)
    if len(patches)!=rows:
        return None
    widths=np.median([[c.shape[1] for c in row] for row in patches],axis=0)
    qty=int(np.argmin(widths[:2]))
    if min(widths[1-qty],widths[2])<1.24*widths[qty]:
        return None
    layout=('qty','rate','amount') if not qty else ('rate','qty','amount')
    pitch=(bottom-top)/rows
    a=bottom+max(5,round(.15*pitch))
    b=min(len(im),round(bottom+pitch*2.1))
    left=round(im.shape[1]*.725)
    footer=stroke[a:b,left:]
    if min(footer.shape)<8:
        return None
    ink=footer>max(32,.30*footer.max())
    active=ink.sum(axis=1)>=max(4,.12*pitch)
    active=cv.morphologyEx(active.astype('uint8')[:,None],cv.MORPH_CLOSE,np.ones((3,1),'uint8'))
    bands=[(y,z) for y,z in scan.runs(active.ravel()) if z-y>.16*pitch]
    if len(bands)!=1:
        return None
    y,z=bands[0]
    yy,xx=np.nonzero(ink[y:z])
    if not len(xx) or np.ptp(xx)<.65*pitch or np.ptp(yy)>1.1*pitch:
        return None
    pad=max(3,round(.18*pitch))
    total=im[max(a,a+y-pad):min(b,a+z+pad),left+max(0,xx.min()-pad):left+xx.max()+pad+1]
    if min(total.shape)<8:
        return None
    return Table(patches,layout,total,base64.b64encode(cv.imencode('.png',im)[1]).decode(),True,angle)


def corrected(data):
    gray=cv.imdecode(np.frombuffer(data,np.uint8),0)
    if gray is None or gray.shape[1]>=640 or min(gray.shape)<32:
        return None
    original=scan.analyze(data)
    for clean in (normalize_paper(gray)[0],whiten(gray)):
        g=scan.analyze(cv.imencode('.png',clean)[1].tobytes())
        if not g['image']:
            continue
        im=cv.imdecode(np.frombuffer(base64.b64decode(g['image']),np.uint8),0)
        t=extract(frame(im),original['rows'],g['angle'])
        if t is not None:
            return t
    return None

