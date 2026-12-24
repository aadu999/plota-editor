/**
 * render.mjs <probe.pptx> <outdir> [--pages S]   (run with the tests' resolver:
 *   node --experimental-strip-types --no-warnings --import ./tests/resolve.mjs tools/pptx-fidelity/render.mjs …)
 *
 * Convert a PowerPoint file with Plota's converter and write one HTML page per
 * converted page (slide area only, 1280 × 720), ready for a headless browser
 * screenshot (shots.sh). Writes <outdir>/convert.json with the timing, the
 * notes, the page list and the template's layout summary.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { convertPptx } from '../../src/present/pptx/index.ts';
import { docToSvg } from '../../src/io/exportSvg.ts';
import { SLIDE_EXPORT_OPTIONS, PAGE_BORDER } from '../../src/present/workarounds.ts';
import { loadCharts } from '../../src/chart/index.ts';
import { jsonToDiagramFile } from '../../src/io/serialize.ts';

const [file, out] = process.argv.slice(2);
const only = process.argv.includes('--pages') ? process.argv[process.argv.indexOf('--pages') + 1] : 'S';
mkdirSync(out, { recursive: true });
await loadCharts().catch(() => {});
const bytes = readFileSync(file);
const t0 = performance.now();
// a .json is an already converted (or hand-made) Plota document: render its pages as they are
const conv = file.endsWith('.json')
  ? { file: jsonToDiagramFile(bytes.toString('utf8')).file, notes: [], template: { layouts: [], samples: [] } }
  : await convertPptx(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), { fileName: file.split('/').pop(), dedupe: false });
const ms = Math.round(performance.now() - t0);
const pages = [];
for (const p of conv.file.pages) {
  if (only !== 'all' && !p.id.startsWith(only)) continue;
  const svg = docToSvg(p.doc, { ...SLIDE_EXPORT_OPTIONS, embedFonts: true, watermark: false, animateFlow: false, scale: 1 });
  const html = `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;width:1280px;height:720px;overflow:hidden;background:#fff}
#s{position:absolute;left:-${PAGE_BORDER}px;top:-${PAGE_BORDER}px}#s>svg{display:block}</style><div id="s">${svg}</div>`;
  writeFileSync(join(out, `${p.id}.html`), html);
  pages.push({ id: p.id, name: p.name, nodes: p.doc.order.length });
}
writeFileSync(join(out, 'convert.json'), JSON.stringify({
  ms, notes: conv.notes, pages,
  layouts: conv.template.layouts.map((l) => ({ pageId: l.pageId, name: l.name, kind: l.kind, master: l.master, phs: l.placeholders.map((p) => p.type) })),
  samples: conv.template.samples,
}, null, 1));
console.log(`converted in ${ms} ms, ${pages.length} page(s)`);
