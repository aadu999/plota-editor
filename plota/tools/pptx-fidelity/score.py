#!/usr/bin/env python3
"""score.py <map.json> <ref dir> <plota dir> <out.json> [sheet dir]

Score every probe/sample page: LibreOffice's render (ref-N.png) against
Plota's (S<NN>.png, the converter's page for slide N). Both are compared on
the slide area at 640 px wide:

  structure  SSIM of the grey images (8 px Gaussian window), after a 1 px blur
             so sub-pixel text placement and anti-aliasing do not count;
  colour     1 - mean CIE76 ΔE of the 3 px-blurred images / 30 (clamped at 0).

score = 100 × (0.5 × structure + 0.5 × colour). Identical pages score 100; a
blank page against a busy one scores roughly 30–50. With a sheet dir it also
writes a side-by-side image per page (LibreOffice | Plota | difference).

Needs numpy and opencv-python. Run with `python3 -P`.
"""
import json
import os
import sys

import cv2
import numpy as np

W = 640


def load(path, size):
    im = cv2.imread(path, cv2.IMREAD_COLOR)
    if im is None:
        return None
    return cv2.resize(im, size, interpolation=cv2.INTER_AREA)


def ssim(a, b):
    a = a.astype(np.float64)
    b = b.astype(np.float64)
    c1 = (0.01 * 255) ** 2
    c2 = (0.03 * 255) ** 2
    g = lambda x: cv2.GaussianBlur(x, (0, 0), 1.5 * 2)
    mu_a, mu_b = g(a), g(b)
    saa = g(a * a) - mu_a ** 2
    sbb = g(b * b) - mu_b ** 2
    sab = g(a * b) - mu_a * mu_b
    m = ((2 * mu_a * mu_b + c1) * (2 * sab + c2)) / ((mu_a ** 2 + mu_b ** 2 + c1) * (saa + sbb + c2))
    return float(m.mean())


def score(ref, got):
    ga = cv2.GaussianBlur(cv2.cvtColor(ref, cv2.COLOR_BGR2GRAY), (0, 0), 1)
    gb = cv2.GaussianBlur(cv2.cvtColor(got, cv2.COLOR_BGR2GRAY), (0, 0), 1)
    s = max(0.0, ssim(ga, gb))
    la = cv2.cvtColor(cv2.GaussianBlur(ref, (0, 0), 3).astype(np.float32) / 255, cv2.COLOR_BGR2LAB)
    lb = cv2.cvtColor(cv2.GaussianBlur(got, (0, 0), 3).astype(np.float32) / 255, cv2.COLOR_BGR2LAB)
    de = np.sqrt(((la - lb) ** 2).sum(axis=2))
    c = max(0.0, 1 - float(de.mean()) / 30)
    return 100 * (0.5 * s + 0.5 * c), s, c, de


def main():
    mpath, refd, gotd, outp = sys.argv[1:5]
    sheet = sys.argv[5] if len(sys.argv) > 5 else None
    m = json.load(open(mpath))
    cx, cy = m['cx'], m['cy']
    k = min(1280 / cx, 720 / cy)
    bw, bh = round(cx * k), round(cy * k)
    ox, oy = round((1280 - bw) / 2), round((720 - bh) / 2)
    size = (W, round(W * bh / bw))
    nref = len([f for f in os.listdir(refd) if f.startswith('ref-')])
    pad = len(str(nref))
    rows = []
    if sheet:
        os.makedirs(sheet, exist_ok=True)
    for e in m['slides']:
        n = e['n']
        ref = load(os.path.join(refd, f'ref-{str(n).zfill(pad)}.png'), size)
        sid = f'S{str(n).zfill(2)}'
        raw = cv2.imread(os.path.join(gotd, f'{sid}.png'), cv2.IMREAD_COLOR)
        row = dict(e, id=sid)
        if ref is None or raw is None:
            row['score'] = 0
            row['error'] = 'missing render' + ('' if ref is not None else ' (LibreOffice)') + ('' if raw is not None else ' (Plota)')
            rows.append(row)
            continue
        got = cv2.resize(raw[oy:oy + bh, ox:ox + bw], size, interpolation=cv2.INTER_AREA)
        sc, s, c, de = score(ref, got)
        row.update(score=round(sc, 1), structure=round(s, 3), colour=round(c, 3))
        rows.append(row)
        if sheet:
            heat = cv2.applyColorMap(np.clip(de * 6, 0, 255).astype(np.uint8), cv2.COLORMAP_INFERNO)
            gap = np.full((size[1], 8, 3), 255, np.uint8)
            cv2.imwrite(os.path.join(sheet, f'{sid}.png'), np.hstack([ref, gap, got, gap, heat]))
    json.dump(rows, open(outp, 'w'), indent=1)
    by = {}
    for r in rows:
        key = 'samples' if r['kind'] == 'sample' else f"master {r['master']}"
        by.setdefault(key, []).append(r['score'])
    for key, v in by.items():
        print(f'{key:10s} n={len(v):3d} mean={sum(v) / len(v):5.1f} worst={min(v):5.1f}')


if __name__ == '__main__':
    main()
