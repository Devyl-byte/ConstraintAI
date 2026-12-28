"""Read closed rectangular invoice tables without knowing expected row count or values."""
import sys
import os
os.environ["OPENCV_IO_MAX_IMAGE_PIXELS"] = "20000000"
from pathlib import Path
import json
import cv2 as cv
import numpy as np
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from cells import CellReader, normalize
from scan import runs


def centers(mask):
    return [(a+b-1)//2 for a,b in runs(mask) if b-a <= 12]


def read(buf):
    gray=cv.imdecode(np.frombuffer(buf, np.uint8),cv.IMREAD_GRAYSCALE)
    if gray is None or min(gray.shape)<750:
        return None
    h,w=gray.shape
    ink=gray<225
    # Exclude isolated address separators above the item grid. Every interval
    # must be bounded by the same five lines, with no second candidate table.
    edges=centers(ink.mean(axis=1)>.65)
    spans=[(a,b) for a,b in zip(edges,edges[1:]) if b-a>=23 and
           len(centers(ink[a:b].mean(axis=0)>.9))==5]
    if not spans or any(s[1]!=t[0] for s,t in zip(spans,spans[1:])):
        return None
    ys=[spans[0][0]]+[b for a,b in spans]
    if not 3<=len(ys)<=42 or min(np.diff(ys))<23 or max(np.diff(ys))>3*min(np.diff(ys)):
        return None
    xs=centers(ink[ys[0]:ys[-1]].mean(axis=0)>.9)
    if len(xs)!=5 or min(np.diff(xs))<25 or xs[-1]-xs[0]<.65*w:
        return None
    if not all(ink[y-1:y+2,xs[0]:xs[-1]].any(axis=0).mean()>.95 for y in ys):
        return None
    patches=[]
    for a,b in zip(ys,ys[1:]):
        for l,r in zip(xs[1:],xs[2:]):
            cell=gray[a+4:b-3,l+4:r-3]
            if not cell.size or not (cell<130).any():
                return None
            patches.append(cell)
    outputs=list(CellReader().recognize(patches))
    headers=[''.join(c for c in s.lower() if c.isalpha()) for s,_ in outputs[:3]]
    if headers[0] not in ('qty','quantity') or headers[1] not in ('unitprice','rate','price') or headers[2] not in ('amount','total','linetotal'):
        return None
    rows=[]
    for i in range(3,len(outputs),3):
        row={}
        for k,(s,confidence) in zip(('qty','rate','amount'),outputs[i:i+3]):
            row[k]={'value':normalize(s.strip()),'confidence':round(float(confidence),5)}
        rows.append(row)
    return dict(rows=rows,headers=headers)


if __name__=='__main__':
    print(json.dumps(read(sys.stdin.buffer.read()),allow_nan=False))

