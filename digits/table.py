"""Locate printed numeric cells and a separate footer crop."""
from dataclasses import dataclass
import base64
import cv2 as cv
import numpy as np
import cells
import scan


@dataclass
class Table:
    cells: list
    layout: tuple
    total: np.ndarray
    view: str | None
    compact: bool
    angle: float


def _rectify(gray):
    """A converging pair of dark rules defines the table homography."""
    h,w=gray.shape
    raw=cv.createLineSegmentDetector().detect(gray)[0]
    if raw is None:
        return None
    choices=[]
    for x,y,u,v in raw[:,0,:]:
        if x>u:x,y,u,v=u,v,x,y
        if u-x<.56*w or abs(v-y)>.42*(u-x):
            continue
        xs=np.linspace(x,u,100).astype(int)
        ys=np.linspace(y,v,100).round().astype(int)
        if ys.min()<8 or ys.max()>h-9:
            continue
        paper=min(np.median(gray[ys+offset,xs]) for offset in (-7,7))
        shade=min(np.median(gray[ys+offset,xs]) for offset in range(-3,4))
        if paper<145 or paper-shade<50:
            continue
        choices.append(np.array([x,y,u,v]))
    if len(choices)<2:
        return None
    choices.sort(key=lambda a:a[1]+a[3])
    def middle(edge):
        nearby=[l for l in choices if abs(l[1]+l[3]-edge[1]-edge[3])<h*.05]
        return np.median(nearby,axis=0)
    a,b=middle(choices[0]),middle(choices[-1])
    delta=abs((a[3]-a[1])/(a[2]-a[0])-(b[3]-b[1])/(b[2]-b[0]))
    if delta<.038 or min(b[1]-a[1],b[3]-a[3])<.22*h:
        return None
    src=np.float32([a[:2],a[2:],b[:2],b[2:]])
    wide=((a[2]-a[0])+(b[2]-b[0]))*.5
    high=((b[1]-a[1])+(b[3]-a[3]))*.5
    width=960
    height=round(width*high/wide*1.18)
    if not 220<height<1700:
        return None
    margin=104
    dst=np.float32([[24,margin],[24+width,margin],[24,margin+height],[24+width,margin+height]])
    matrix=cv.getPerspectiveTransform(src,dst)
    fixed=cv.warpPerspective(gray,matrix,(width+48,height+margin*2),
                              flags=cv.INTER_LANCZOS4,borderValue=250)
    return fixed


def _bounds(gray):
    h,w=gray.shape
    stroke=cv.subtract(cv.GaussianBlur(gray,(0,0),max(2,w/120)),gray)
    gap=max(3,w//100)
    bars=[(a,b) for a,b in scan.runs((stroke>30).mean(axis=1)>.5)
          if gap<a and b+gap<h and b-a<.03*h and
          min(np.median(gray[a-gap]),np.median(gray[b+gap]))>142]
    if len(bars)!=2:
        return None
    return bars[0][1],bars[1][0],stroke


def prepare(data):
    g=scan.analyze(data)
    if g['compact'] and g['image'] and g['rows']:
        im=cv.imdecode(np.frombuffer(base64.b64decode(g['image']),np.uint8),0)
        rows=g['rows']
    elif not g['compact'] and not g['rows']:
        gray=cv.imdecode(np.frombuffer(data,np.uint8),0)
        if max(gray.shape)>1700:
            ratio=1700/max(gray.shape)
            gray=cv.resize(gray,None,fx=ratio,fy=ratio,interpolation=cv.INTER_AREA)
        im=_rectify(gray)
        if im is None:
            return None
        rows=scan.table_rows(im)
        if rows is None:
            # Close narrow breaks within blurred strokes; still demand that
            # all three strips return the same regularly spaced row count.
            continuous=cv.morphologyEx(im,cv.MORPH_OPEN,np.ones((3,1),np.uint8))
            rows=scan.table_rows(continuous)
    else:
        return None
    if not rows or not 3<=rows<=32:
        return None
    box=_bounds(im)
    if not box:
        return None
    top,bottom,stroke=box
    pitch=(bottom-top)/rows
    table=cells.boxes(im,rows)
    if len(table)!=rows:
        return None
    # Tables in scope contain a short quantity, a unit rate and a rightmost amount.
    widths=np.median([[cell.shape[1] for cell in row] for row in table],axis=0)
    qty=int(np.argmin(widths[:2]))
    if min(widths[1-qty],widths[2])<1.24*widths[qty]:
        return None
    layout=('qty','rate','amount') if qty==0 else ('rate','qty','amount')
    start=bottom+max(5,round(pitch*.15))
    end=min(len(im),round(bottom+pitch*2.1))
    left=round(im.shape[1]*.725)
    region=stroke[start:end,left:]
    if min(region.shape)<8:
        return None
    ink=region>max(30,.29*np.max(region))
    active=ink.sum(axis=1)>=max(4,.12*pitch)
    active=cv.morphologyEx(active.astype(np.uint8)[:,None],cv.MORPH_CLOSE,
                           np.ones((3,1),np.uint8)).ravel().astype(bool)
    bands=[(a,b) for a,b in scan.runs(active) if b-a>.16*pitch]
    if len(bands)!=1:
        return None
    a,b=bands[0]
    y,x=np.nonzero(ink[a:b])
    y+=a
    if not len(y) or np.ptp(y)>1.1*pitch or np.ptp(x)<.65*pitch:
        return None
    pad=max(3,round(.18*pitch))
    y0,y1=max(start,start+y.min()-pad),min(end,start+y.max()+pad+1)
    total=im[y0:y1,left+max(0,x.min()-pad):left+x.max()+pad+1]
    if min(total.shape)<8:
        return None
    # Preserve the earlier full-page Patram input, even if the local
    # recognizer separately rectified converging table lines.
    return Table(table,layout,total,g['image'],g['compact'],g['angle'])
