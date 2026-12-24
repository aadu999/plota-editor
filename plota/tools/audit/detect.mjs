// Visual-defect detectors for Plota diagram exports.
//
//   ROOT=<repo> node --import <repo>/tests/resolve.mjs detect.mjs <outdir> [--json] [ids...]
//
// Inputs (all produced by the sibling scripts, from the same ROOT):
//   <outdir>/<id>.svg          render.mjs   (docToSvg output: what the reader sees)
//   <outdir>/geom/<id>.json    geom.sh      (browser-measured node outlines + text boxes)
//   <outdir>/icons-ink.json    iconInk.sh   (ink bbox of every icon glyph, by sha1(href))
// The doc is rebuilt with lib.mjs for node rects, parents and edge ends.
//
// Everything measured is the *exported* geometry: connector vertices are parsed from the
// path `d` (Q control points are the true corners, A arcs are crossing hops), label chips from
// the chip <rect>, frame titles and captions from the browser's text bboxes.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { ALL, build, declaredDir } from './lib.mjs';
import { analyseDiagram } from './detectors.mjs';

const args = process.argv.slice(2);
const DIR = args[0];
const asJson = args.includes('--json');
const only = args.slice(1).filter((a) => !a.startsWith('--'));
const ink = existsSync(`${DIR}/icons-ink.json`) ? JSON.parse(readFileSync(`${DIR}/icons-ink.json`, 'utf8')) : {};

const ids = only.length ? only : ALL.map((d) => d.id);
const analyse = (id) => analyseDiagram({
  id, doc: build(id).doc, svg: readFileSync(`${DIR}/${id}.svg`, 'utf8'),
  geom: JSON.parse(readFileSync(`${DIR}/geom/${id}.json`, 'utf8')), ink, declared: declaredDir(id),
});
const results = ids.map(analyse);
writeFileSync(`${DIR}/defects.json`, JSON.stringify(results, null, 1));
if (asJson) { console.log(JSON.stringify(results, null, 1)); process.exit(0); }
const classes = [...new Set(results.flatMap((r) => Object.keys(r.defects)))].sort();
const pad = (s, n) => String(s).padEnd(n);
console.log(pad('diagram', 22) + pad('E', 4) + pad('X', 4) + pad('fill', 6) + pad('asp', 6) + classes.map((c) => pad(c.split('_')[0], 5)).join(''));
for (const r of results) console.log(pad(r.id, 22) + pad(r.edges, 4) + pad(r.crossings.pairs, 4) + pad(r.empty.pageFill, 6) + pad(r.empty.aspect, 6) + classes.map((c) => pad(r.defects[c]?.length ?? '.', 5)).join(''));
console.log('\ntotals:'); for (const c of classes) console.log('  ' + pad(c, 28) + results.reduce((s, r) => s + (r.defects[c]?.length ?? 0), 0) + '  in ' + results.filter((r) => r.defects[c]?.length).length + ' diagrams');
