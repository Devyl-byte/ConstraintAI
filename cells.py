"""Offline transcription of printed cells. Receives only pixels, never Patram answers."""
import base64
import hashlib
import json
from pathlib import Path
import re
import sys

import scan
import cv2 as cv
import numpy as np

LOCAL = Path(__file__).resolve().parent / ".local-ocr"
MODEL = LOCAL / "rapidocr/models/PP-OCRv6_rec_small.onnx"
DIGEST = "6f327246b50388f3c176ae304bd95767ea6dc0c9ae92153ef8cbe210b3c14884"


def normalize(value):
    # A lost decimal point must not become an inferred decimal value.
    if re.fullmatch(r"[1-9][0-9]{0,11}", value):
        return value
    if re.fullmatch(r"(?:[0-9]{1,12}|[0-9]{1,3}(?:,[0-9]{3})+|[0-9]{1,2}(?:,[0-9]{2})+,[0-9]{3})\.[0-9]{2}", value):
        return value.replace(",", "")
    return None


def boxes(gray, rows):
    if not rows or rows < 3 or rows > 40:
        return []
    h, w = gray.shape
    stroke = cv.subtract(cv.GaussianBlur(gray, (0, 0), max(2, w / 120)), gray)
    density = (stroke > 30).mean(axis=1)
    gap = max(3, w // 100)
    bars = [(a, b) for a, b in scan.runs(density > .5)
            if gap < a and b + gap < h and b - a < .03 * h
            and min(np.median(gray[a-gap]), np.median(gray[b+gap])) > 142]
    if len(bars) != 2:
        return []
    start, stop = bars[0][1], bars[1][0]
    pitch = (stop - start) / rows
    if pitch < 12 or stop - start < .24*h:
        return []
    table = []
    midpoints = []
    for i in range(rows):
        top = round(start + (i+.16)*pitch)
        bottom = round(start + (i+.88)*pitch)
        mask = (stroke[top:bottom] > 33).sum(axis=0) > 1
        joined = cv.morphologyEx(mask.astype('uint8')[None, :], cv.MORPH_CLOSE,
                                 np.ones((1, int(pitch*.55)), np.uint8))[0]
        spans = [(a, b) for a, b in scan.runs(joined > 0) if b-a > .09*pitch]
        if len(spans) != 4:
            return []
        numeric = spans[1:]
        midpoints.append([(a+b)/2 for a,b in numeric])
        pad = round(pitch*.23)
        table.append([gray[top:bottom, max(0, a-pad):b+pad] for a,b in numeric])
    centers = np.array(midpoints)
    if np.max(centers[:, :-1] - centers[:, 1:].min(axis=0)) > -pitch:
        return []
    return table


def decode(probs, chars):
    sequence = probs.argmax(axis=1)
    positions = np.flatnonzero((sequence != 0) & (sequence != np.r_[-1, sequence[:-1]]))
    if not len(positions):
        return "", 0.
    return ("".join(chars[i] for i in sequence[positions]),
            float(probs[positions, sequence[positions]].min()))


def ordered(cells):
    """Only accept unambiguous quantities and two money columns."""
    clean = [normalize(text) for text, _ in cells]
    if not all(clean) or '.' not in clean[2]:
        return None
    if ('.' in clean[0]) == ('.' in clean[1]):
        return None
    order = ['rate', 'qty', 'amount'] if '.' in clean[0] else ['qty', 'rate', 'amount']
    return {k: (v, score) for k, v, (_, score) in zip(order, clean, cells)}


class CellReader:
    """Run the pinned PP-OCRv6 recognizer on isolated cells with the CPU provider."""
    def __init__(self):
        if hashlib.sha256(MODEL.read_bytes()).hexdigest() != DIGEST:
            raise RuntimeError("Unrecognized local OCR model")
        sys.path.insert(0, str(LOCAL))
        import onnxruntime as ort
        options = ort.SessionOptions()
        options.intra_op_num_threads = 1
        options.inter_op_num_threads = 1
        self.session = ort.InferenceSession(str(MODEL), options, providers=['CPUExecutionProvider'])
        self.chars = [''] + self.session.get_modelmeta().custom_metadata_map['character'].split('\n') + [' ']
        if len(self.chars) != self.session.get_outputs()[0].shape[-1]:
            raise ValueError("Unexpected OCR vocabulary")

    def recognize(self, patches):
        for k in range(0, len(patches), 6):
            batch = patches[k:k+6]
            tensors = np.zeros((len(batch), 3, 48, 320), dtype=np.float32)
            for i, patch in enumerate(batch):
                height, width = patch.shape
                px = min(320, int(np.ceil(48*width/height)))
                resized = cv.resize(patch, (px, 48))
                tensors[i, :, :, :px] = resized.astype(np.float32) / 127.5 - 1
            scores = self.session.run(None, {'x': tensors})[0]
            for logits in scores:
                yield decode(logits, self.chars)

    def read(self, data, indices):
        result = scan.analyze(data)
        if not (result.get('compact') and result.get('image') and result.get('rows')):
            return []
        image = cv.imdecode(np.frombuffer(base64.b64decode(result['image']), np.uint8), cv.IMREAD_GRAYSCALE)
        table = boxes(image, result['rows'])
        if not table or not indices or any(i < 0 or i >= len(table) for i in indices):
            return []
        patches = [cell for i in indices for cell in table[i]]
        softened = [cv.normalize(cv.GaussianBlur(p, (0, 0), .85), None, 0, 255, cv.NORM_MINMAX)
                    for p in patches]
        raw, alternate = list(self.recognize(patches)), list(self.recognize(softened))
        evidence = []
        for j, index in enumerate(indices):
            a = ordered(raw[3*j:3*j+3])
            b = ordered(alternate[3*j:3*j+3])
            if not a or not b or list(a) != list(b):
                return []
            evidence.append(dict(index=index, values={k: v[0] for k, v in a.items()},
                                 confidence={k: min(a[k][1], b[k][1]) if a[k][0] == b[k][0] else 0.
                                             for k in a}))
        return evidence


if __name__ == "__main__":
    print(json.dumps(CellReader().read(sys.stdin.buffer.read(), [int(v) for v in sys.argv[1:]]),
                     allow_nan=False))

