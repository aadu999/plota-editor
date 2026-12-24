/**
 * Byte identity of normal drawings (LAYOUT-ROBUST-1): a hash of every review diagram's SVG
 * (corpus fixtures, code templates, archetypes) built from the tree at ROOT, so a robustness
 * fix can show it changed nothing a reader sees.
 *
 *   ROOT=<app tree> node --import ./tests/resolve.mjs tools/fuzz/identity.mjs > a.json
 *   node tools/fuzz/identity.mjs --diff a.json b.json
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

if (process.argv[2] === '--diff') {
  const a = JSON.parse(readFileSync(process.argv[3], 'utf8')), b = JSON.parse(readFileSync(process.argv[4], 'utf8'));
  const ids = [...new Set([...Object.keys(a), ...Object.keys(b)])];
  const diff = ids.filter((id) => a[id] !== b[id]);
  console.log(`${ids.length} diagrams, ${diff.length} differ${diff.length ? ': ' + diff.join(', ') : ''}`);
  process.exit(diff.length ? 1 : 0);
}
const { FIXTURES, TEMPLATES, build, buildMermaid, docToSvg } = await import('../audit/lib.mjs');
const { ARCHETYPES } = await import('../../tests/corpus/archetypes.mjs');
const out = {};
for (const d of [...FIXTURES, ...TEMPLATES, ...ARCHETYPES]) {
  let svg;
  try { svg = d.cls ? docToSvg(buildMermaid(d.src)) : build(d.id).svg; } catch (e) { svg = 'ERROR ' + e.message; }
  out[d.id] = createHash('sha256').update(svg).digest('hex').slice(0, 16);
}
console.log(JSON.stringify(out, null, 1));
