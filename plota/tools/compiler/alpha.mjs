// A0 Phase 7: Compiler Alpha measured against today's import, per diagram (PR 7.1).
//
//   node --import ./tests/resolve.mjs tools/compiler/alpha.mjs [--set alpha|more|corpus|framed|all] [--only id,id]
//     [--svg <dir>] [--json out.json]
//
// Per diagram: the review score (the objective, PR 6.a) of today's build (`compose: false`), of
// today's shipped drawing (composed, legacy constructor), and of the compiler's (constructed
// placement → composition search → global routing); routed crossings and bends of the shipped and
// the compiler's drawing; and the time of each. With --svg the shipped and the compiler's drawings
// are exported (<class>-<id>.today.svg, <class>-<id>.compiler.svg). Deterministic apart from times.
import { writeFileSync, mkdirSync } from 'node:fs';

const ROOT = decodeURIComponent(new URL('../..', import.meta.url).pathname).replace(/\/$/, '');
const { mermaidToDoc } = await import(ROOT + '/src/io/mermaid.ts');
const { docToSvg } = await import(ROOT + '/src/io/exportSvg.ts');
const { compileMermaidAlpha } = await import(ROOT + '/src/layout/compiler/alpha.ts');
const { evaluateDoc } = await import(ROOT + '/src/layout/compiler/objective/index.ts');
const { FIXTURES } = await import(ROOT + '/tests/corpus/fixtures.mjs');
const { ALPHA, ALPHA_MORE } = await import(ROOT + '/tests/compilerAlphaSet.mjs');

const args = process.argv.slice(2);
const flag = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const which = flag('--set') ?? 'all';
const only = new Set((flag('--only') ?? '').split(',').filter(Boolean));
const svgDir = flag('--svg');
// --contracts rows=0,corridors=0,roleSpine=0,relax=1: switch the constructor's contracts (PR 7.1 ablation)
const { CONTRACTS } = await import(ROOT + '/src/layout/compiler/placement/construct.ts');
for (const kv of (flag('--contracts') ?? process.env.CONTRACTS ?? '').split(',').filter(Boolean)) { const [k, v] = kv.split('='); CONTRACTS[k] = v === '1'; }
if (svgDir) mkdirSync(svgDir, { recursive: true });

const framed = (src) => /^\s*subgraph\b/m.test(src);
const sets = {
  alpha: ALPHA.map((a) => ({ ...a, cls: 'alpha' })),
  more: ALPHA_MORE.map((a) => ({ ...a, cls: 'more' })),
  corpus: FIXTURES.filter((f) => !framed(f.src)).map((f) => ({ id: f.id, src: f.src, cls: 'corpus' })),
  framed: FIXTURES.filter((f) => framed(f.src)).map((f) => ({ id: f.id, src: f.src, cls: 'framed' })),
};
const list = (which === 'all' ? ['alpha', 'more', 'corpus', 'framed'] : which.split(',')).flatMap((k) => sets[k]).filter((d) => !only.size || only.has(d.id));
const dirOf = (src) => /^\s*(?:flowchart|graph)\s+(LR|RL|TD|TB|BT)/m.exec(src)?.[1] ?? 'TD';

const rows = [];
for (const d of list) {
  const dir = dirOf(d.src);
  let t0 = performance.now();
  const built = mermaidToDoc(d.src, { compose: false, construct: 'legacy' }).doc;
  const msBuilt = performance.now() - t0;
  t0 = performance.now();
  const shipped = mermaidToDoc(d.src, { construct: 'legacy' }).doc;
  const msToday = performance.now() - t0;
  t0 = performance.now();
  let comp = null, err = null;
  try { comp = compileMermaidAlpha(d.src); } catch (e) { err = String(e?.message ?? e); }
  const msComp = performance.now() - t0;
  const eb = evaluateDoc(built, { dir }), et = evaluateDoc(shipped, { dir });
  const ec = comp ? evaluateDoc(comp.doc, { dir }) : null;
  const feas = ec ? Object.entries(ec.penalty.feasibility).filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join(' ') : '';
  const row = {
    id: d.id, cls: d.cls, built: eb.penalty.score, today: et.penalty.score, compiler: ec ? ec.penalty.score : null, feas, err,
    cross: [et.measures.crossings, ec?.measures.crossings ?? null], hops: [et.measures.hops, ec?.measures.hops ?? null], bends: [et.measures.bends, ec?.measures.bends ?? null],
    ms: [Math.round(msBuilt), Math.round(msToday), Math.round(msComp)], kept: comp?.kept ?? [],
  };
  rows.push(row);
  if (svgDir) {
    writeFileSync(`${svgDir}/${d.cls}-${d.id}.today.svg`, docToSvg(shipped));
    if (comp) writeFileSync(`${svgDir}/${d.cls}-${d.id}.compiler.svg`, docToSvg(comp.doc));
  }
  process.stderr.write(`${d.id}: built ${row.built} today ${row.today} compiler ${row.compiler ?? err} ${feas} (${row.ms[1]} / ${row.ms[2]} ms)\n`);
}
const r2 = (v) => Math.round(v * 100) / 100;
console.log('| diagram | class | built | today | compiler | Δ | crossings | hops | bends | ms today / compiler | kept |');
console.log('|---|---|---:|---:|---:|---:|---|---|---|---|---|');
for (const r of rows) {
  const delta = r.compiler == null ? '—' : r2(r.compiler - r.today);
  console.log(`| ${r.id} | ${r.cls} | ${r.built} | ${r.today} | ${r.compiler ?? r.err}${r.feas ? ` (${r.feas})` : ''} | ${delta} | ${r.cross[0]} → ${r.cross[1]} | ${r.hops[0]} → ${r.hops[1]} | ${r.bends[0]} → ${r.bends[1]} | ${r.ms[1]} / ${r.ms[2]} | ${r.kept.join(' ')} |`);
}
for (const c of [...new Set(rows.map((r) => r.cls))]) {
  const rs = rows.filter((r) => r.cls === c && r.compiler != null);
  if (!rs.length) continue;
  const mean = (k) => r2(rs.reduce((s, r) => s + r[k], 0) / rs.length);
  console.log(`${c}: n ${rs.length}, today ${mean('today')}, compiler ${mean('compiler')}; better ${rs.filter((r) => r.compiler < r.today - 0.005).length}, equal ${rs.filter((r) => Math.abs(r.compiler - r.today) <= 0.005).length}, worse ${rs.filter((r) => r.compiler > r.today + 0.005).length}`);
}
if (flag('--json')) writeFileSync(flag('--json'), JSON.stringify(rows, null, 1));
