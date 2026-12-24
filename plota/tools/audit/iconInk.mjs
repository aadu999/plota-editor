// Collects every distinct <image href> in <dir>/*.svg and writes <dir>/icons.html, a page that
// measures each glyph's ink bbox (alpha > 24) as fractions of its own box. Run the page with
// the browse binary (iconInk.sh) to produce <dir>/icons-ink.json, keyed by sha1(href).
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
const dir = process.argv[2];
const seen = new Map();
for (const f of readdirSync(dir).filter((x) => x.endsWith('.svg'))) {
  const s = readFileSync(`${dir}/${f}`, 'utf8');
  for (const m of s.matchAll(/<image href="([^"]+)"/g)) {
    const href = m[1].replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
    seen.set(createHash('sha1').update(href).digest('hex'), href);
  }
}
const imgs = [...seen].map(([k, h]) => `<img data-k="${k}" src="${h.replace(/"/g, '&quot;')}">`).join('\n');
writeFileSync(`${dir}/icons.html`, `<!doctype html><meta charset="utf-8"><body>${imgs}<script>
window.measure = () => { const out = {}; const N = 240;
  for (const im of document.images) { const c = document.createElement('canvas'); c.width = N; c.height = N;
    const g = c.getContext('2d'); g.drawImage(im, 0, 0, N, N); let d;
    try { d = g.getImageData(0, 0, N, N).data; } catch (e) { out[im.dataset.k] = null; continue; }
    let x0 = N, y0 = N, x1 = -1, y1 = -1;
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) if (d[(y * N + x) * 4 + 3] > 24) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    out[im.dataset.k] = x1 < 0 ? null : { x: x0 / N, y: y0 / N, w: (x1 + 1 - x0) / N, h: (y1 + 1 - y0) / N, nw: im.naturalWidth, nh: im.naturalHeight };
  } return JSON.stringify(out); };
</script>`);
console.log(seen.size, 'distinct images');
