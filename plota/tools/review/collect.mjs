// collect.mjs <outdir>   (cwd = ROOT, ROOT env = the source tree under review)
//
// Builds every diagram of the review set from the source tree ROOT — corpus fixtures and code
// templates as *that tree* defines them, archetypes from *this* tree (they are the fixed
// yardstick) — and writes, per diagram:
//   <out>/svg/<id>.svg     the export (docToSvg), what the reader sees
//   <out>/doc/<id>.json    the doc, for the detectors (node rects, parents, edge ends)
// plus <out>/meta.json (kind, class, declared direction, routed metrics, build time) and
// <out>/measure.html, one page holding every SVG in its own shadow root so the browser can
// measure outlines and text boxes for all of them after a single page load.
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { ROOT, FIXTURES, TEMPLATES, build, buildMermaid, declaredDir, mermaidDir, docToSvg } from '../audit/lib.mjs';
import { ARCHETYPES } from '../../tests/corpus/archetypes.mjs';

const { measureRouted, measureRoutedGeometry } = await import(ROOT + '/src/layout/routedMetrics.ts');
const out = process.argv[2];
const only = new Set(process.argv.slice(3));
for (const d of ['svg', 'doc']) mkdirSync(`${out}/${d}`, { recursive: true });

const set = [
  ...FIXTURES.map((f) => ({ id: f.id, kind: 'fixture', cls: 'corpus', note: f.note ?? '' })),
  ...TEMPLATES.map((t) => ({ id: t.id, kind: 'template', cls: 'template', note: t.name ?? t.title ?? '' })),
  ...ARCHETYPES.map((a) => ({ id: a.id, kind: 'archetype', cls: a.cls, note: a.note, src: a.src })),
].filter((d) => !only.size || only.has(d.id));

const meta = [];
for (const d of set) {
  const t0 = performance.now();
  let doc, svg, err = null;
  try {
    if (d.kind === 'archetype') { doc = buildMermaid(d.src); svg = docToSvg(doc); }
    else ({ doc, svg } = build(d.id));
  } catch (e) { err = String(e?.message ?? e); }
  const ms = Math.round(performance.now() - t0);
  if (err) { meta.push({ ...d, src: undefined, error: err, ms }); console.error(`${d.id}: ${err}`); continue; }
  let routed = null;
  try {
    const g = measureRoutedGeometry(doc), l = measureRouted(doc);
    routed = { crossings: g.crossings, occlusions: g.occlusions, overlaps: g.overlaps, sharedTrack: g.sharedTrack, crowd: g.crowd, bends: g.bends, length: Math.round(g.length), routed: g.routed, lifted: l.lifted, labelled: l.labelled, labelEdgeHits: l.labelEdgeHits, labelNodeHits: l.labelNodeHits, labelLabelHits: l.labelLabelHits };
  } catch (e) { routed = { error: String(e?.message ?? e) }; }
  writeFileSync(`${out}/svg/${d.id}.svg`, svg);
  // page, theme and banner too, so the objective can re-measure the drawing from the file (A0 PR 6.a)
  writeFileSync(`${out}/doc/${d.id}.json`, JSON.stringify({ nodes: doc.nodes, edges: doc.edges, meta: doc.meta ?? {}, width: doc.width, height: doc.height, banner: doc.banner, theme: doc.theme }));
  const vb = svg.match(/viewBox="([^"]+)"/)?.[1].split(/\s+/).map(Number) ?? [0, 0, 0, 0];
  meta.push({
    id: d.id, kind: d.kind, cls: d.cls, note: d.note,
    declared: d.kind === 'archetype' ? mermaidDir(d.src) : declaredDir(d.id),
    page: { w: vb[2], h: vb[3] }, routed, ms, msTotal: Math.round(performance.now() - t0),
  });
}
writeFileSync(`${out}/meta.json`, JSON.stringify(meta, null, 1));

// one measuring page: each SVG in its own shadow root (its <style> stays its own)
const svgs = Object.fromEntries(meta.filter((m) => !m.error).map((m) => [m.id, readFileSync(`${out}/svg/${m.id}.svg`, 'utf8').replace(/^<\?xml[^>]*>/, '')]));
const blob = JSON.stringify(svgs).replace(/<\//g, '<\\/');
// the page carries this tree's bundled faces (QUALITY-6), so both sides are measured in the face
// the product draws in, not a system fallback
const { interFontFaces } = await import(new URL('../../src/style/interFont.ts', import.meta.url).href);
writeFileSync(`${out}/measure.html`, `<!doctype html><meta charset="utf-8"><style>${interFontFaces(undefined, ['Inter Display', 'Inter'])}</style><body style="margin:0;background:#fff">
<script>
const SVGS = ${blob};
const roots = {};
for (const [id, s] of Object.entries(SVGS)) {
  const host = document.createElement('div'); host.dataset.id = id; document.body.appendChild(host);
  const r = host.attachShadow({ mode: 'open' }); r.innerHTML = s; roots[id] = r;
}
${readFileSync(new URL('./geomAll.js', import.meta.url), 'utf8')}
</script>`);
console.log(`${meta.length} diagrams, ${meta.filter((m) => m.error).length} failed, ${meta.reduce((s, m) => s + m.msTotal, 0)} ms`);
