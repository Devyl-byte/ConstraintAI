"""Single-image local evidence. Reads bytes from stdin only and never connects to Patram."""
import os
os.environ['OPENBLAS_NUM_THREADS']='1'
os.environ['OMP_NUM_THREADS']='1'
os.environ['OPENCV_IO_MAX_IMAGE_PIXELS']='20000000'
import json
from pathlib import Path
import sys
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import numpy as np
import cv2 as cv
import cells
from digits.table import prepare
from digits.recognize import read_table, readers


def evidence(raw,local):
    """Keep the union of the top three choices from each visual method."""
    result=[]
    for a,b in zip(raw,local):
        if not np.isfinite([a,b]).all():
            raise ValueError('Invalid OCR score')
        # Score of a digit before and after matching other rows. An empty
        # dictionary represents an unsupported character, never a placeholder 0.
        best=np.maximum(a,b)
        top=set(np.argsort(-a)[:3])|set(np.argsort(-b)[:3])
        codes={str(i):[round(float(a[i]),6),round(float(b[i]),6)]
               for i in range(10) if i in top and best[i]>=.01}
        result.append(codes if min(a[10:].sum(),b[10:].sum())<.50 else {})
    return result


def corroborate(cell):
    """Optional independent sequence reader. Both views must retain the decimal."""
    if not cells.MODEL.is_file():
        return None
    alt=cv.normalize(cv.GaussianBlur(cell,(0,0),.85),None,0,255,cv.NORM_MINMAX)
    try:
        pair=list(cells.CellReader().recognize([cell,alt]))
    except Exception:
        # A missing runtime or wrong model cannot be evidence of a digit.
        return None
    if len(pair)!=2:
        return None
    result=[]
    for raw,confidence in pair:
        txt=cells.normalize(raw)
        if not txt or '.' not in txt or not .90<=confidence<=1:
            return None
        result.append(dict(value=txt,score=round(confidence,6)))
    return result if result[0]['value']==result[1]['value'] else None


def analyze(t,nets):
    boxes,raw,local,foot,loss=read_table(t,nets)
    rows=[]
    for i,b in enumerate(boxes):
        if not i%3:
            rows.append({})
        rows[-1][b.field]=evidence(raw[i],local[i])
    return dict(rows=rows,subtotal=evidence(foot,foot),independent=corroborate(t.total),
                spacingError=round(loss,6))


def run(data):
    t=prepare(data)
    if t is None:
        return None
    geo=dict(rows=len(t.cells),angle=t.angle,compact=bool(t.compact),processed=t.view is not None)
    try:
        result=analyze(t,readers())
    except (ValueError,ArithmeticError,np.linalg.LinAlgError):
        result=None
    return dict(geo=geo,view=t.view,evidence=result)


if __name__=='__main__':
    print(json.dumps(run(sys.stdin.buffer.read()),allow_nan=False,separators=(',',':')))

