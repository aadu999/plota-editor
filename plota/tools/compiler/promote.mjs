// A0 PR 7.2: the compiler's constructor in production, per diagram — the import as it shipped
// before (`construct: 'legacy'`) against the import now (both constructors judged by the review,
// `layout/compiler/production.ts`), on the corpus fixtures, the review's Mermaid archetypes and
// Alpha's sets.
//
//   node --import ./tests/resolve.mjs tools/compiler/promote.mjs [--set corpus,review,alpha] [--only id,id] [--svg dir] [--json out]
import { writeFileSync, mkdirSync } from 'node:fs';

const ROOT = decodeURIComponent(new URL('../..', import.meta.url).pathname).replace(/\/$/, '');
const { mermaidToDoc } = await import(ROOT + '/src/io/mermaid.ts');
const { docToSvg } = await import(ROOT + '/src/io/exportSvg.ts');
const { evaluateDoc } = await import(ROOT + '/src/layout/compiler/objective/index.ts');
const { constructVerdict } = await import(ROOT + '/src/layout/compiler/production.ts');
const { FIXTURES } = await import(ROOT + '/tests/corpus/fixtures.mjs');
const { ARCHETYPES } = await import(ROOT + '/tests/corpus/archetypes.mjs');
const { ALPHA, ALPHA_MORE } = await import(ROOT + '/tests/compilerAlphaSet.mjs');

const args = process.argv.slice(2);
const flag = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const which = (flag('--set') ?? 'corpus,review,alpha').split(',');
const only = new Set((flag('--only') ?? '').split(',').filter(Boolean));
const svgDir = flag('--svg');
if (svgDir) mkdirSync(svgDir, { recursive: true });
const list = [
  ...(which.includes('corpus') ? FIXTURES.map((f) => ({ id: f.id, cls: 'corpus', src: f.src })) : []),
  ...(which.includes('review') ? ARCHETYPES.filter((a) => /^\s*(flowchart|graph)\b/m.test(a.src)).map((a) => ({ id: a.id, cls: a.cls, src: a.src })) : []),
  ...(which.includes('alpha') ? [...ALPHA, ...ALPHA_MORE].map((a) => ({ id: a.id, cls: 'alpha', src: a.src })) : []),
].filter((d) => !only.size || only.has(d.id));
const dirOf = (src) => /^\s*(?:flowchart|graph)\s+(LR|RL|TD|TB|BT)/m.exec(src)?.[1] ?? 'TD';

const rows = [];
for (const d of list) {
  const dir = dirOf(d.src);
  let t0 = performance.now();
  const before = mermaidToDoc(d.src, { construct: 'legacy' }).doc;
  const msB = performance.now() - t0;
  t0 = performance.now();
  const after = mermaidToDoc(d.src).doc;
  const msA = performance.now() - t0;
  const v = constructVerdict();
  const eb = evaluateDoc(before, { dir }), ea = evaluateDoc(after, { dir });
  rows.push({ id: d.id, cls: d.cls, before: eb.penalty.score, after: ea.penalty.score, pick: v?.pick ?? 'legacy',
    cross: [eb.measures.crossings, ea.measures.crossings], hops: [eb.measures.hops, ea.measures.hops], bends: [eb.measures.bends, ea.measures.bends],
    ms: [Math.round(msB), Math.round(msA)] });
  if (svgDir && v?.pick === 'compiler') {
    writeFileSync(`${svgDir}/${d.cls}-${d.id}.today.svg`, docToSvg(before));
    writeFileSync(`${svgDir}/${d.cls}-${d.id}.compiler.svg`, docToSvg(after));
  }
  process.stderr.write(`${d.id}: ${eb.penalty.score} -> ${ea.penalty.score} (${v?.pick}) ${Math.round(msB)} / ${Math.round(msA)} ms\n`);
}
const r2 = (v) => Math.round(v * 100) / 100;
console.log('| diagram | class | before | after | constructor | crossings | hops | bends | ms before / after |');
console.log('|---|---|---:|---:|---|---|---|---|---|');
for (const r of rows) console.log(`| ${r.id} | ${r.cls} | ${r.before} | ${r.after} | ${r.pick} | ${r.cross[0]} → ${r.cross[1]} | ${r.hops[0]} → ${r.hops[1]} | ${r.bends[0]} → ${r.bends[1]} | ${r.ms[0]} / ${r.ms[1]} |`);
for (const c of [...new Set(rows.map((r) => r.cls)), 'overall']) {
  const rs = c === 'overall' ? rows : rows.filter((r) => r.cls === c);
  const mean = (k) => r2(rs.reduce((s, r) => s + r[k], 0) / rs.length);
  console.log(`${c}: n ${rs.length}, ${mean('before')} → ${mean('after')}; compiler ${rs.filter((r) => r.pick === 'compiler').length}; better ${rs.filter((r) => r.after < r.before - 0.01).length}, worse ${rs.filter((r) => r.after > r.before + 0.01).length}; ms ${rs.reduce((s, r) => s + r.ms[0], 0)} → ${rs.reduce((s, r) => s + r.ms[1], 0)}`);
}
if (flag('--json')) writeFileSync(flag('--json'), JSON.stringify(rows, null, 1));
