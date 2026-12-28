"""Supplement the frozen JPEG reader with one conservative source-only pass."""
import os
os.environ['OPENBLAS_NUM_THREADS']='1'
os.environ['OMP_NUM_THREADS']='1'
os.environ['OPENCV_IO_MAX_IMAGE_PIXELS']='20000000'
from pathlib import Path
import base64
import sys
import json
sys.path.insert(0,str(Path(__file__).resolve().parent.parent))
import cv2 as cv
import numpy as np
from jpeg.engine import run as jpeg_run, Footer
from jpeg.paper import corrected
from shadow.light import prepare
from glare.restore_light import subtotal_views,read_pair,clean_table
import cells


def extra(data,p,footer):
    if not p or not p.get('evidence') or not p['geo'].get('illumination'):
        return {}
    a,b=p['evidence'],p.get('alternative')
    if a.get('independent') or (b and b.get('independent')):
        return {}
    t=corrected(data) if p['geo'].get('edgeRecovery') else prepare(data).table
    if t is None or len(t.cells)!=p['geo']['rows']:
        return {}
    pair=None
    views=subtotal_views(t.total)
    if len(views)==2 and cells.MODEL.is_file():
        try:
            if footer.reader is None:
                footer.reader=cells.CellReader()
            pair=read_pair(list(footer.reader.recognize(views)))
        except Exception:
            pair=None
    clean=None
    if p['geo'].get('cleanView'):
        gray=cv.imdecode(np.frombuffer(base64.b64decode(t.view),np.uint8),0)
        image=clean_table(gray,len(t.cells))
        if image is not None:
            clean=base64.b64encode(cv.imencode('.png',image)[1]).decode('ascii')
    return dict(contrastPair=pair,contrastView=clean)


def supplement(data,p,footer):
    try:
        return extra(data,p,footer)
    except (cv.error,ValueError,ArithmeticError):
        return {}


def run(data):
    footer=Footer()
    p=jpeg_run(data,footer=footer)
    if p:
        p.update(supplement(data,p,footer))
    return p


if __name__=='__main__':
    print(json.dumps(run(sys.stdin.buffer.read()),allow_nan=False,separators=(',',':')))

