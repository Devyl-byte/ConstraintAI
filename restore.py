"""Produce two alternative readings of a page's pixels. No labels or OCR here."""
import os
import sys
import json
import base64
os.environ["OPENCV_IO_MAX_IMAGE_PIXELS"] = "20000000"
import cv2 as cv
import numpy as np

cv.setNumThreads(1)


def alignment(gray):
    """Maximise the concentration of ink into horizontal text lines."""
    scale = min(1, 870 / max(gray.shape))
    thumb = cv.resize(gray, None, fx=scale, fy=scale, interpolation=cv.INTER_AREA)
    y, x = np.nonzero(thumb < min(206, np.percentile(thumb, 15)))
    if len(x) < 80:
        return 0.0
    stride = max(1, len(x) // 30000)
    x, y = x[::stride], y[::stride]

    def score(angle):
        a = np.deg2rad(angle)
        z = np.rint(y * np.cos(a) - x * np.sin(a)).astype(int)
        freq = np.bincount(z - z.min()).astype(float)
        return freq @ freq

    coarse = max(range(-20, 21), key=score)
    fine = max((coarse + i / 10 for i in range(-8, 9)), key=score)
    return float(fine) if score(fine) > score(0) * 1.07 else 0.0


def views(data):
    page = cv.imdecode(np.frombuffer(data, np.uint8), cv.IMREAD_GRAYSCALE)
    if page is None or min(page.shape) < 32:
        raise ValueError("Invalid image")
    angle = alignment(page)
    height, width = page.shape
    scale = min(2.6, 1460 / max(page.shape))
    m = cv.getRotationMatrix2D((width / 2, height / 2), angle, scale)
    w, h = np.ceil(np.abs(m[:, :2]) @ [width, height]).astype(int)
    m[:, 2] += [(w - width) / 2, (h - height) / 2]
    aligned = cv.warpAffine(page, m, (w, h), flags=cv.INTER_LANCZOS4, borderValue=255)
    bounds = cv.boundingRect((aligned < 211).astype('uint8'))
    x, y, bw, bh = bounds
    if min(bw, bh) < 20:
        raise ValueError("Insufficient contrast")
    full = aligned[max(0, y-25):y+bh+25, max(0, x-25):x+bw+25]
    # One view preserves shading. The second suppresses shadows and boosts fine edges.
    blur = cv.GaussianBlur(full, (0, 0), max(1., scale * .95))
    sharp = cv.addWeighted(full, 1.8, blur, -.8, 0)
    floor = min(90, float(np.percentile(sharp, 1)))
    sharp = np.clip((sharp.astype(float)-floor)*255/(250-floor), 0, 255).astype('uint8')
    background = cv.GaussianBlur(full, (0, 0), max(2., scale * 2.2))
    ink = cv.subtract(background, full)
    alt = 255 - cv.multiply(ink, float(min(5., 245 / max(1., np.percentile(ink, 99.6)))))
    alt = cv.resize(alt, None, fx=.86, fy=.93, interpolation=cv.INTER_AREA)
    return angle, [sharp, alt]


if __name__ == "__main__":
    angle, images = views(sys.stdin.buffer.read())
    encoded = [base64.b64encode(cv.imencode('.png', a)[1]).decode() for a in images]
    print(json.dumps(dict(angle=angle, images=encoded)))
