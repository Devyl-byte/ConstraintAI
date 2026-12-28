"""Bounded CPU deblocking for tiny JPEGs. No OCR or arithmetic here."""
from io import BytesIO
from PIL import Image
import numpy as np
import cv2 as cv
from jpeg.paper import extract,frame
from shadow.light import normalize_paper
import scan,base64


def restore(gray,quant,steps=12):
    """Damp block jumps by reducing curvature subject to quantization intervals.

    The file's luminance quantization table limits how far each observed block
    coefficient can plausibly move. Clamp spatial changes as a second safeguard.
    """
    h,w=gray.shape
    padded=cv.copyMakeBorder(gray,0,(-h)%8,0,(-w)%8,cv.BORDER_REPLICATE).astype('float32')
    u,v=padded.shape
    pack=lambda a:a.reshape(u//8,8,v//8,8).transpose(0,2,1,3)
    unpack=lambda a:a.transpose(0,2,1,3).reshape(u,v)
    dct=cv.dct(np.eye(8,dtype=np.float32),flags=cv.DCT_ROWS).T.copy()
    coeff=lambda a:dct@pack(a)@dct.T
    inverse=lambda a:unpack(dct.T@a@dct)
    margin=np.maximum(0,.46*np.asarray(quant,dtype='float32').reshape(8,8)-.5)
    a=padded.copy()
    prior=a.copy()
    # The projection uses coefficients relative to the decoded image, avoiding
    # a second lossy encode, and leaves the original luminance as the reference.
    for i in range(steps):
        probe=a+(a-prior)*np.float32(i/(i+3))
        lap=cv.Laplacian(probe,cv.CV_32F)
        grad=cv.Laplacian(lap/np.sqrt(1+(lap/36)**2),cv.CV_32F)
        update=probe-.015*grad-padded
        delta=inverse(np.clip(coeff(update),-margin,margin))
        prior,a=a,padded+np.clip(delta,-18,18)
    return np.clip(np.rint(a[:h,:w]),0,255).astype('uint8')


def alternate(data,rows):
    """Remeasure the printed table on the independently deblocked scan."""
    with Image.open(BytesIO(data)) as im:
        if im.format!='JPEG' or im.width>=640 or min(im.size)<32:
            return None
        quant=im.quantization.get(0)
        if not quant or len(quant)!=64 or max(quant)<100:
            return None
    gray=cv.imdecode(np.frombuffer(data,np.uint8),0)
    clean=restore(gray,quant)
    light,depth=normalize_paper(clean)
    g=scan.analyze(cv.imencode('.png',light if depth>.20 else clean)[1].tobytes())
    if not g['image']:
        return None
    aligned=cv.imdecode(np.frombuffer(base64.b64decode(g['image']),np.uint8),0)
    return extract(frame(aligned),rows,g['angle'])

