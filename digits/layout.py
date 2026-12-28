"""Locate tabular figures without requesting or supplying any numeric values."""
from dataclasses import dataclass
import math
import numpy as np
import cv2 as cv
from digits.glyph import sample

@dataclass
class Box:
    patch: np.ndarray
    field: str
    left: float
    right: float
    top: float
    bottom: float
    profile: np.ndarray


def measure(cell,key):
    a=np.maximum(0,np.percentile(cell,85)-cell)
    a=np.maximum(a-a.max()*.14,0)
    v=a.sum(axis=1)
    h=a.sum(axis=0)
    yy=np.flatnonzero(v>v.max()*.35)
    xx=np.flatnonzero(h>h.max()*.20)
    if len(yy)<4 or len(xx)<2:
        raise ValueError('Insufficient digit contrast')
    profile=h/np.maximum(np.percentile(h,85),1)
    return Box(cell,key,float(xx[0]-.5),float(xx[-1]+.5),float(yy[0]-.5),
               float(yy[-1]+.5),profile)


def positions(count, money, group, space):
    # Offsets from the right edge of a right-aligned number in units of one digit.
    j=np.arange(count,dtype=np.float32)
    extra=(j>=2)*space if money else 0.
    if group and money:
        extra+=np.maximum((j-2)//3,0)*space
    return (j+.5+extra)[::-1]


def fit(boxes):
    """Estimate common spacing from widths, punctuation and interdigit gaps."""
    h=float(np.median([b.bottom-b.top for b in boxes]))
    width=np.array([b.right-b.left for b in boxes])
    money=np.array([b.field!='qty' for b in boxes])
    step,punct,group=np.meshgrid(np.arange(.60,1.011,.005)*h,np.arange(.34,.71,.04),
                                 [0,1],indexing='ij')
    step,punct,group=[x.reshape(-1,1) for x in (step,punct,group)]
    length=width/step+.17
    count=np.maximum(np.rint(length-money*punct),1+2*money)
    for _ in range(3):
        gaps=money*(1+group*np.maximum(0,(count-3)//3))
        count=np.maximum(np.rint(length-gaps*punct),1+2*money)
    gaps=money*(1+group*np.maximum(0,(count-3)//3))
    residual=length-count-gaps*punct
    loss=np.minimum(np.abs(residual)**1.5,.30).mean(axis=1)
    # Penalize hypotheses that put interdigit gaps on dark strokes.
    ids=np.flatnonzero(money)
    for j in (1,2,3,4,5,6,7,8):
        offset=j+punct*((1 if j>=2 else 0)+group*max(0,(j-2)//3))-.075
        if j==2:offset-=punct*.5
        if j in (5,8):offset-=group*punct*.5
        xx=(offset*step).ravel()
        phi=np.stack([np.interp(b.right-.0-xx,np.arange(len(b.profile)),b.profile,
                                left=0,right=0) for b in boxes],axis=1)
        mask=(count>j)&(money|(j<=2))
        loss+=.043*((phi-.52)*mask).mean(axis=1)
    loss+=.12*(step.ravel()/h-.79)**2+.04*(punct.ravel()-.5)**2
    k=int(loss.argmin())
    return float(step[k,0]),h,float(punct[k,0]),bool(group[k,0]),count[k].astype(int),float(loss[k])


def patches(boxes,step,height,space,group,counts,dx=0.,dy=0.,stretch=1.):
    chunks=[]
    for b,n in zip(boxes,counts):
        spans=positions(n,b.field!='qty',group,space)
        width=(spans[0]+.5)*step
        # Most digits have a similar right bearing. Use both edges to reduce jitter.
        r=b.right+.085*step
        r+=np.clip((b.left-.085*step+width-r)*.40,-.09*step,.09*step)
        x=r+dx*step-spans*step*stretch
        y=(b.top+b.bottom)*.5+height*dy
        chunks.append(sample(b.patch,x,y,step,height))
    return np.concatenate(chunks)


def examine(table,network):
    boxes=[measure(cell,k) for row in table.cells for cell,k in zip(row,table.layout)]
    step,h,space,group,counts,loss=fit(boxes)
    im=patches(boxes,step,h,space,group,counts)
    prob=network.predict(im)
    return (step,h,space,group,loss),boxes,np.split(prob,np.cumsum(counts)[:-1])

