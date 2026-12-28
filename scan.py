"""Geometry and conservative image cleanup. No OCR or model calls."""
import os
import base64
import json
import sys
os.environ["OPENCV_IO_MAX_IMAGE_PIXELS"]="20000000"
import cv2 as cv
import numpy as np
from restore import alignment

cv.setNumThreads(1)


def runs(mask):
    ends=np.flatnonzero(np.diff(np.r_[False,mask,False].astype(int)))
    return ends.reshape(-1,2)


def table_rows(gray):
    """Count lines only when table rules and three text bands agree."""
    h,w=gray.shape
    local=cv.GaussianBlur(gray,(0,0),max(2,w/120))
    stroke=cv.subtract(local,gray)
    spans=np.mean(stroke>30,axis=1)
    # Ignore edges of filled banners; a separator has light paper on both sides.
    gap=max(3,w//110)
    bars=[(a,b) for a,b in runs(spans>.5)
          if b-a<h*.03 and gap<=a and b+gap<h
          and min(np.median(gray[a-gap]),np.median(gray[b+gap]))>142]
    if len(bars)<2:return None
    # Prefer two long dark rules bounding a regularly spaced body.
    top,bottom=sorted(sorted(bars,key=lambda p:max(spans[p[0]:p[1]]),reverse=True)[:2])
    start,stop=top[1]+2,bottom[0]-2
    if stop-start<.24*h:return None
    mask=stroke[start:stop]>max(18,float(np.percentile(stroke[start:stop],98))*.32)
    support=np.where(stroke[top[0]:top[1]].max(axis=0)>30)[0]
    if not support.size:return None
    x1,x2=np.percentile(support,[1,99]).astype(int)
    centers=[]
    for left,right in [(0,.32),(.32,.74),(.74,1)]:
        strip=mask[:,x1+int((x2-x1)*left):x1+int((x2-x1)*right)]
        density=strip.mean(axis=1)
        bands=runs((density>.025)&(density<.82))
        mids=[(a+b)/2 for a,b in bands if b-a>=max(3,w*.004)]
        if len(mids)<3:return None
        gaps=np.diff(mids)
        if np.max(abs(gaps-np.median(gaps)))>.22*np.median(gaps):return None
        if centers and len(mids)!=len(centers[0]):return None
        centers.append(mids)
    pitch=np.median(np.diff(centers[0]))
    if np.max(np.ptp(np.array(centers),axis=0))>.23*pitch:return None
    if abs(len(centers[0])*pitch-(stop-start))>pitch*.55:return None
    return len(centers[0])


def analyze(data):
    img=cv.imdecode(np.frombuffer(data,np.uint8),cv.IMREAD_GRAYSCALE)
    if img is None or min(img.shape)<32:raise ValueError("Invalid scan")
    if max(img.shape)>1700:
        f=1700/max(img.shape)
        img=cv.resize(img,None,fx=f,fy=f,interpolation=cv.INTER_AREA)
    h,w=img.shape
    compact=w<640
    angle=alignment(img)
    # Avoid rotating a converging pair of borders as though both were parallel.
    segments=cv.createLineSegmentDetector().detect(img)[0]
    if segments is not None:
        dx,dy=(segments[:,0,2:]-segments[:,0,:2]).T
        slopes=np.degrees(np.arctan(dy[np.abs(dx)>.48*w]/dx[np.abs(dx)>.48*w]))
        if len(slopes)>1:
            if np.ptp(slopes)>2.0:
                return dict(angle=0,rows=None,compact=compact,image=None)
            angle=float(np.median(slopes))
    if abs(angle)<.35:angle=0.
    if abs(angle)>22:return dict(angle=0,rows=None,compact=compact,image=None)
    scale=min(2.3,980/w) if compact else 1.
    m=cv.getRotationMatrix2D((w/2,h/2),angle,scale)
    ww,hh=np.ceil(np.abs(m[:,:2])@[w,h]).astype(int)
    m[:,2]+=[(ww-w)/2,(hh-h)/2]
    aligned=cv.warpAffine(img,m,(ww,hh),flags=cv.INTER_LANCZOS4,borderValue=255)
    x,y,bw,bh=cv.boundingRect((aligned<185).astype(np.uint8))
    if min(bw,bh)<25:return dict(angle=0,rows=None,compact=compact,image=None)
    margin=max(12,round(ww*.025))
    crop=aligned[max(0,y-margin):y+bh+margin,max(0,x-margin):x+bw+margin]
    rows=table_rows(crop)
    if not compact and abs(angle)<6:
        return dict(angle=round(angle,2),rows=rows,compact=False,image=None)
    if compact:
        # Normalize uneven paper illumination before strengthening small strokes.
        local=cv.dilate(crop,cv.getStructuringElement(cv.MORPH_ELLIPSE,(33,33)))
        paper=cv.GaussianBlur(local,(0,0),5)
        paper=np.maximum(paper,170)
        normal=cv.divide(crop,paper,scale=250)
        blur=cv.GaussianBlur(normal,(0,0),scale*.92)
        adjusted=cv.addWeighted(normal,1.8,blur,-.8,0)
        crop=cv.bilateralFilter(adjusted,5,12,1.5)
    encoded=base64.b64encode(cv.imencode('.png',crop)[1]).decode('ascii')
    return dict(rows=rows,angle=round(angle,2),compact=compact,image=encoded)


if __name__=='__main__':
    print(json.dumps(analyze(sys.stdin.buffer.read())))
