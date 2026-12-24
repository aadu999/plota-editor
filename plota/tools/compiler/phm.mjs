// A0 PR 7.3: PHM (tests/corpus/phm.mmd, 12 sections) drawn by today's import and by the compiler's
// hierarchical constructor, timed and measured (routed crossings, hops, bends, review score).
//
//   node --import ./tests/resolve.mjs tools/compiler/phm.mjs [--svg <dir>] [--only today|compiler]
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const ROOT = decodeURIComponent(new URL('../..', import.meta.url).pathname).replace(/\/$/, '');
const { mermaidToDoc } = await import(ROOT + '/src/io/mermaid.ts');
const { docToSvg } = await import(ROOT + '/src/io/exportSvg.ts');
const { compileMermaidAlpha } = await import(ROOT + '/src/layout/compiler/alpha.ts');
const { evaluateDoc } = await import(ROOT + '/src/layout/compiler/objective/index.ts');

const args = process.argv.slice(2);
const flag = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const svgDir = flag('--svg');
const only = flag('--only');
if (svgDir) mkdirSync(svgDir, { recursive: true });
const src = readFileSync(ROOT + '/tests/corpus/phm.mmd', 'utf8');
const runs = {
  today: () => mermaidToDoc(src, { construct: 'legacy' }).doc,
  compiler: () => compileMermaidAlpha(src).doc,
};
for (const [name, f] of Object.entries(runs)) {
  if (only && only !== name) continue;
  const t0 = performance.now();
  const doc = f();
  const ms = Math.round(performance.now() - t0);
  const ev = evaluateDoc(doc, { dir: 'LR' });
  console.log(`${name}: ${ms} ms, score ${ev.penalty.score}, crossings ${ev.measures.crossings}, hops ${ev.measures.hops}, bends ${ev.measures.bends}, page ${doc.width} × ${doc.height}`);
  if (svgDir) writeFileSync(`${svgDir}/phm.${name}.svg`, docToSvg(doc));
}
