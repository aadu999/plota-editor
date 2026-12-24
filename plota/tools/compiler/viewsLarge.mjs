// A0 PR 9.3: the single drawing against the overview + detail pages on every sectioned chart of
// the corpus, the review set and the generated large charts (and PHM): per chart, the single
// drawing's review score, routed crossings and time; the views' overview score and crossings, the
// worst and mean detail score, the most crossings on one detail page, and their time in all.
//
//   node --import ./tests/resolve.mjs tools/compiler/viewsLarge.mjs [--min-shapes N] [--mutual separate|merged] [--json out]
import { readFileSync, writeFileSync } from 'node:fs';

const ROOT = process.env.ROOT ?? decodeURIComponent(new URL('../..', import.meta.url).pathname).replace(/\/$/, '');
const { mermaidToDoc, mermaidToFile } = await import(ROOT + '/src/io/mermaid.ts');
const { evaluateDoc } = await import(ROOT + '/src/layout/compiler/objective/index.ts');
const { lastPlan } = await import(ROOT + '/src/layout/compiler/plan/index.ts');
const { setDecompose, DECOMPOSE } = await import(ROOT + '/src/layout/compiler/views/index.ts');
const { FIXTURES } = await import(ROOT + '/tests/corpus/fixtures.mjs');
const { ARCHETYPES } = await import(ROOT + '/tests/corpus/archetypes.mjs');

const args = process.argv.slice(2);
const flag = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const minShapes = Number(flag('--min-shapes') ?? 0);
if (flag('--mutual')) setDecompose({ ...DECOMPOSE, mutual: flag('--mutual') });
const charts = [
  ...FIXTURES.map((f) => ({ id: f.id, src: f.src })),
  ...ARCHETYPES.filter((a) => /^\s*(flowchart|graph)\b/m.test(a.src)).map((a) => ({ id: a.id, src: a.src })),
  { id: 'phm', src: readFileSync(ROOT + '/tests/corpus/phm.mmd', 'utf8') },
];
const dirOf = (src) => /^\s*(?:flowchart|graph)\s+(LR|RL|TD|TB|BT)/m.exec(src)?.[1] ?? 'TD';
const now = () => performance.now();
const rows = [];
console.log('chart'.padEnd(24), 'shapes conn sect | single: review cross ms | views: overview cross | detail worst mean maxcross | ms');
for (const c of charts) {
  const t0 = now();
  const doc = mermaidToDoc(c.src).doc;
  const ms = now() - t0;
  const f = lastPlan()?.features;
  if (!f || f.sections < 2 || f.shapes < minShapes) continue;
  const ev = evaluateDoc(doc, { dir: dirOf(c.src) });
  const t1 = now();
  const r = mermaidToFile(c.src, { views: 'overview-detail' });
  const vms = now() - t1;
  if (!r.ok || r.file.pages.length < 2) continue;
  const evs = r.file.pages.map((p, i) => evaluateDoc(p.doc, { dir: r.views[i].dir }));
  const det = evs.slice(1);
  const row = {
    id: c.id, shapes: f.shapes, connectors: f.connectors, sections: f.sections,
    single: { score: ev.penalty.score, crossings: ev.measures.crossings, ms: Math.round(ms) },
    overview: { score: evs[0].penalty.score, crossings: evs[0].measures.crossings },
    detail: { worst: Math.max(...det.map((e) => e.penalty.score)), mean: +(det.reduce((a, e) => a + e.penalty.score, 0) / det.length).toFixed(2), maxCrossings: Math.max(...det.map((e) => e.measures.crossings)), crossings: det.reduce((a, e) => a + e.measures.crossings, 0) },
    ms: Math.round(vms),
  };
  rows.push(row);
  console.log(c.id.padEnd(24), String(f.shapes).padStart(6), String(f.connectors).padStart(4), String(f.sections).padStart(4), '|',
    String(row.single.score).padStart(6), String(row.single.crossings).padStart(4), String(row.single.ms).padStart(6), '|',
    String(row.overview.score).padStart(6), String(row.overview.crossings).padStart(4), '|',
    String(row.detail.worst).padStart(6), String(row.detail.mean).padStart(6), String(row.detail.maxCrossings).padStart(4), '|', String(row.ms).padStart(6));
}
if (flag('--json')) writeFileSync(flag('--json'), JSON.stringify(rows, null, 1));
