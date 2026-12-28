"""Restore faint printed strokes without reconstructing characters."""
import numpy as np
import cv2 as cv
import cells


def subtotal_views(cell):
    """Suppress light JPEG halos, retaining an explicit decimal in both crops."""
    x=cv.GaussianBlur(cell,(0,0),.62).astype(np.float32)
    low,high=np.percentile(x,[3,85])
    if high-low<24:
        return []
    ys,xs=np.nonzero(x<high-.36*(high-low))
    if not len(ys):
        return []
    inner=x[max(0,ys.min()-2):ys.max()+3,max(0,xs.min()-3):xs.max()+4]
    smooth=cv.GaussianBlur(inner,(0,0),1.)
    black,white=np.percentile(smooth,[4,93])
    ink=(white-smooth)/max(12,white-black)
    flat=np.clip(255-335*(ink-.38),0,255).astype('uint8')
    result=[]
    for scale in (1.,1.25):
        scaled=cv.resize(flat,None,fx=scale,fy=1.,interpolation=cv.INTER_CUBIC)
        result.append(cv.copyMakeBorder(scaled,4,4,5,5,cv.BORDER_CONSTANT,value=255))
    return result


def read_pair(result):
    if len(result)!=2:
        return None
    printed=[]
    for raw,score in result:
        v=cells.normalize(raw)
        if not v or '.' not in v or not .90<=score<=1:
            return None
        printed.append(dict(value=v,score=round(float(score),6)))
    return printed if printed[0]['value']==printed[1]['value'] else None


def clean_table(gray,rows):
    """Apply limited local contrast correction to the original table pixels."""
    from digits.table import _bounds
    bars=_bounds(gray)
    if not bars or not rows:
        return None
    start,stop,_=bars
    pitch=(stop-start)/rows
    if not 14<=pitch<=100:
        return None
    # Keep the entire header row, the numeric columns and the original subtotal.
    table=gray[max(0,round(start-1.65*pitch)):,:].astype('float32')
    scale=np.clip(pitch/40,.65,1.25)
    soft=cv.GaussianBlur(table,(0,0),.88*scale)
    # Closing across strokes estimates paper locally even under a diagonal shadow.
    size=2*int(max(3,round(.14*pitch)))+1
    paper=cv.morphologyEx(soft,cv.MORPH_CLOSE,cv.getStructuringElement(cv.MORPH_ELLIPSE,(size,size)))
    paper=cv.GaussianBlur(paper,(0,0),2.25*scale)
    ink=np.maximum(0.,paper-soft)
    # Avoid boosting the low-contrast block boundaries between lines.
    ref=cv.dilate(ink,np.ones((size,size),np.uint8))
    ref=cv.GaussianBlur(ref,(0,0),.45*pitch)
    gain=np.clip(163/(ref+25),1.05,1.90)
    ink=np.maximum(ink-11.,0)*gain
    clear=np.clip(254-ink,0,255).astype('uint8')
    zoom=np.clip(52/pitch,1.,1.55)
    return cv.resize(clear,None,fx=zoom,fy=zoom,interpolation=cv.INTER_CUBIC)

