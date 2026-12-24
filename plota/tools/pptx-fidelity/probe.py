#!/usr/bin/env python3
"""probe.py <in.pptx|.potx> <out.pptx> <map.json>

Build the reference deck the fidelity harness renders with LibreOffice and
with Plota: the file's own slides (unhidden, so LibreOffice exports them all),
then one "probe" slide per layout of every master whose placeholders carry the
layout's own prompt paragraphs (or PowerPoint's default prompt). A probe slide
looks exactly like the layout does in PowerPoint's slide-master view, minus the
empty picture/chart/table frames, which neither renderer draws on a slide.

map.json lists every slide of out.pptx: {"n": 1-based index, "kind":
"sample"|"layout", "master": 1-based, "layout": name}.

Needs python-pptx (pip install python-pptx). Run with `python3 -P` so nothing
is imported from the current directory.
"""
import copy
import io
import json
import sys
import zipfile

from pptx import Presentation
from pptx.oxml.ns import qn

PROMPTS = {
    'title': 'Click to add title', 'ctrTitle': 'Click to add title', 'subTitle': 'Click to add subtitle',
    'body': 'Click to add text', 'obj': 'Click to add text',
}
DROP = {'pic', 'chart', 'tbl', 'dgm', 'media', 'clipArt', 'dt', 'ftr', 'sldNum', 'hdr', 'sldImg'}
PRES = 'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml'


def open_any(path):
    """python-pptx opens .pptx only: a template (.potx) or macro file is retyped in memory."""
    data = open(path, 'rb').read()
    zin = zipfile.ZipFile(io.BytesIO(data))
    out = io.BytesIO()
    with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as zout:
        for item in zin.infolist():
            buf = zin.read(item.filename)
            if item.filename == '[Content_Types].xml':
                s = buf.decode('utf8')
                for ct in ('presentationml.template.main+xml', 'presentationml.slideshow.main+xml',
                           'ms-powerpoint.presentation.macroEnabled.main+xml', 'ms-powerpoint.template.macroEnabled.main+xml',
                           'ms-powerpoint.slideshow.macroEnabled.main+xml'):
                    s = s.replace('application/vnd.openxmlformats-officedocument.' + ct, PRES)
                    s = s.replace('application/vnd.' + ct, PRES)
                buf = s.encode('utf8')
            zout.writestr(item, buf)
    out.seek(0)
    return Presentation(out)


def ph_type(ph_el):
    return ph_el.get('type', 'obj')


def main():
    src, dst, mpath = sys.argv[1:4]
    prs = open_any(src)
    entries = []
    for i, s in enumerate(prs.slides):
        s._element.set('show', '1')
        entries.append({'n': i + 1, 'kind': 'sample'})
    for mi, master in enumerate(prs.slide_masters):
        for layout in master.slide_layouts:
            slide = prs.slides.add_slide(layout)
            by_idx = {}
            for lph in layout.placeholders:
                by_idx[lph.placeholder_format.idx] = lph
            for sph in list(slide.placeholders):
                el = sph._element
                ph = el.find('.//' + qn('p:ph'))
                t = ph_type(ph) if ph is not None else 'obj'
                if t in DROP:
                    el.getparent().remove(el)
                    continue
                lph = by_idx.get(sph.placeholder_format.idx)
                tx = el.find(qn('p:txBody'))
                if tx is None:
                    el.getparent().remove(el)
                    continue
                for p in tx.findall(qn('a:p')):
                    tx.remove(p)
                paras = []
                if lph is not None:
                    ltx = lph._element.find(qn('p:txBody'))
                    if ltx is not None:
                        paras = [copy.deepcopy(p) for p in ltx.findall(qn('a:p'))]
                has = any((r.text or '') for p in paras for r in p.iter(qn('a:t')))
                if not has:
                    prompt = PROMPTS.get(t)
                    if not prompt:
                        el.getparent().remove(el)
                        continue
                    p = tx.makeelement(qn('a:p'), {})
                    r = p.makeelement(qn('a:r'), {})
                    tt = r.makeelement(qn('a:t'), {})
                    tt.text = prompt
                    r.append(tt)
                    p.append(r)
                    paras = [p]
                for p in paras:
                    tx.append(p)
            entries.append({'n': len(prs.slides), 'kind': 'layout', 'master': mi + 1, 'layout': layout.name})
    prs.save(dst)
    with open(mpath, 'w') as f:
        json.dump({'cx': prs.slide_width, 'cy': prs.slide_height, 'slides': entries}, f, indent=1)


if __name__ == '__main__':
    main()
