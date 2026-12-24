/**
 * The compiler's objective (the review's measure, `evaluateDoc`) of review diagrams built from the
 * tree at ROOT — a quick before/after between full review runs (LAYOUT-SPEED-1).
 *   ROOT=<tree> node --import ./tests/resolve.mjs tools/speed/score.mjs id,id > s.json
 *   node tools/speed/score.mjs --diff a.json b.json
 */
import { readFileSync } from 'node:fs';

if (process.argv[2] === '--diff') {
  const a = JSON.parse(readFileSync(process.argv[3], 'utf8')), b = JSON.parse(readFileSync(process.argv[4], 'utf8'));
  for (const id of Object.keys(a)) console.log(`${id.padEnd(24)} ${a[id].toFixed(2).padStart(7)} -> ${(b[id] ?? NaN).toFixed(2).padStart(7)}${b[id] > a[id] * 1.1 + 0.05 ? '   WORSE' : b[id] < a[id] - 0.05 ? '   better' : ''}`);
  process.exit(0);
}
const ROOT = process.env.ROOT ?? new URL('../..', import.meta.url).pathname.replace(/\/$/, '');
const { FIXTURES, TEMPLATES, build, buildMermaid } = await import('../audit/lib.mjs');
const { ARCHETYPES } = await import('../../tests/corpus/archetypes.mjs');
const { evaluateDoc } = await import(ROOT + '/src/layout/compiler/objective/evaluate.ts');
const ids = new Set(process.argv[2].split(','));
const out = {};
for (const d of [...FIXTURES, ...TEMPLATES, ...ARCHETYPES]) {
  if (!ids.has(d.id)) continue;
  const doc = d.cls ? buildMermaid(d.src) : build(d.id).doc;
  const dir = d.src ? (d.src.match(/^\s*(?:flowchart|graph)\s+(\w+)/m) ?? [])[1] : undefined;
  out[d.id] = Math.round(evaluateDoc(doc, { dir }).penalty.score * 100) / 100;
}
console.log(JSON.stringify(out));
