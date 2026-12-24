// Output identity of the Mermaid import (A0 Phase 9): every chart of the corpus fixtures, the
// review's Mermaid archetypes, Alpha's sets and PHM imported, each shipped document hashed (JSON,
// sha1) with its constructor verdict and the plan the planner chose. Two runs (before and after a
// no-output-change PR) diff line by line.
//
//   node --import ./tests/resolve.mjs tools/compiler/identity.mjs [--no-phm] > out.tsv
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const ROOT = process.env.ROOT ?? decodeURIComponent(new URL('../..', import.meta.url).pathname).replace(/\/$/, '');
const { mermaidToDoc } = await import(ROOT + '/src/io/mermaid.ts');
const { constructVerdict } = await import(ROOT + '/src/layout/compiler/production.ts');
const { FIXTURES } = await import(ROOT + '/tests/corpus/fixtures.mjs');
const { ARCHETYPES } = await import(ROOT + '/tests/corpus/archetypes.mjs');
const { ALPHA, ALPHA_MORE } = await import(ROOT + '/tests/compilerAlphaSet.mjs');
let lastPlan = () => null;
try { ({ lastPlan } = await import(ROOT + '/src/layout/compiler/plan/index.ts')); } catch { /* before the planner */ }
const list = [
  ...FIXTURES.map((f) => ({ id: f.id, src: f.src })),
  ...ARCHETYPES.filter((a) => /^\s*(flowchart|graph)\b/m.test(a.src)).map((a) => ({ id: a.id, src: a.src })),
  ...[...ALPHA, ...ALPHA_MORE].map((a) => ({ id: 'alpha:' + a.id, src: a.src })),
  ...(process.argv.includes('--no-phm') ? [] : [{ id: 'phm', src: readFileSync(ROOT + '/tests/corpus/phm.mmd', 'utf8') }]),
];
for (const d of list) {
  const t = performance.now();
  const doc = mermaidToDoc(d.src).doc;
  const ms = Math.round(performance.now() - t);
  const v = constructVerdict();
  const h = createHash('sha1').update(JSON.stringify(doc)).digest('hex').slice(0, 12);
  const p = lastPlan();
  console.log(`${d.id}\t${h}\t${v ? v.pick : '-'}\t${ms}${p ? '\t' + p.name : ''}`);
}
