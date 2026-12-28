"""Printed digit recognition at a proposed position and scale."""
from pathlib import Path
import numpy as np
import cv2 as cv

WEIGHTS=Path(__file__).with_name('numerals.npz')
WIDTH=12
HEIGHT=16
SPACE=10
POINT=11


def sample(gray,x,y,pitch,height):
    """Capture context around each predicted glyph, in cell-pixel coordinates."""
    x,y,pitch,height=(np.asarray(v,dtype=np.float32).reshape(-1,1,1)
                      for v in (x,y,pitch,height))
    mx=x+pitch*((np.arange(WIDTH,dtype=np.float32)-5.5)*.10)
    my=y+height*((np.arange(HEIGHT,dtype=np.float32)[:,None]-7.5)*.08)
    mx,my=np.broadcast_arrays(mx,my)
    n=len(mx)
    mx=np.broadcast_to(mx,(n,HEIGHT,WIDTH)).reshape(n*HEIGHT,WIDTH)
    my=np.broadcast_to(my,(n,HEIGHT,WIDTH)).reshape(n*HEIGHT,WIDTH)
    if n>1900:
        return np.concatenate([cv.remap(gray,mx[i:i+16000],my[i:i+16000],cv.INTER_LINEAR,
                                        borderMode=cv.BORDER_REPLICATE).reshape(-1,HEIGHT,WIDTH)
                               for i in range(0,n*HEIGHT,16000)])
    return cv.remap(gray,mx,my,cv.INTER_LINEAR,borderMode=cv.BORDER_REPLICATE).reshape(n,HEIGHT,WIDTH)


def normalize(patches):
    a=np.asarray(patches,dtype=np.float32).reshape(-1,WIDTH*HEIGHT)
    delta=a.mean(axis=1,keepdims=True)-a
    return np.clip(delta/np.maximum(18,np.sqrt(np.mean(delta*delta,axis=1,keepdims=True))),-3.0,3.0)


class Network:
    def __init__(self,weights=WEIGHTS):
        with np.load(weights,allow_pickle=False) as model:
            self.params=[model[f'v{i}'] for i in range(6)]

    @staticmethod
    def probabilities(logits):
        if not np.isfinite(logits).all():
            raise ValueError('Invalid logits')
        p=np.exp(logits-logits.max(axis=1,keepdims=True))
        return p/p.sum(axis=1,keepdims=True)

    def predict(self,patches):
        a,b,c,d,e,f=self.params
        layer=np.maximum(normalize(patches)@a+b,0)
        return self.probabilities((np.maximum(layer@c+d,0)@e+f)/1.25)

