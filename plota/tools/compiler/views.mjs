// A0 PR 9.2–9.3: a chart decomposed into an overview and one detail view per section, each view
// drawn by the import's pipeline; per view: shapes, connectors, the plan, time, the review score,
// routed crossings and hops, the page. With --svg, each page as SVG (render to PNG with headless
// chromium). Against the single drawing with --single.
//
//   node --import ./tests/resolve.mjs tools/compiler/views.mjs [file.mmd ...] [--svg dir] [--single] [--json out]
//   (default: tests/corpus/phm.mmd)
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { basename } from 'node:path';

const ROOT = process.env.ROOT ?? decodeURIComponent(new URL('../..', import.meta.url).pathname).replace(/\/$/, '');
const { mermaidToDoc, mermaidToFile } = await import(ROOT + '/src/io/mermaid.ts');
const { docToSvg } = await import(ROOT + '/src/io/exportSvg.ts');
const { evaluateDoc } = await import(ROOT + '/src/layout/compiler/objective/index.ts');
const { setDecompose, DECOMPOSE } = await import(ROOT + '/src/layout/compiler/views/index.ts');

const args = process.argv.slice(2);
const flag = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const svgDir = flag('--svg');
const jsonOut = flag('--json');
const single = args.includes('--single');
setDecompose({ ...DECOMPOSE, ...(flag('--stubs') ? { stubs: flag('--stubs') } : {}), ...(flag('--overview') ? { overview: flag('--overview') } : {}), ...(flag('--stubsize') ? { stubSize: flag('--stubsize') } : {}), ...(flag('--mutual') ? { mutual: flag('--mutual') } : {}) });
const files = args.filter((a, i) => !a.startsWith('--') && !['--svg', '--json', '--stubs', '--overview', '--stubsize', '--mutual'].includes(args[i - 1]));
if (!files.length) files.push(ROOT + '/tests/corpus/phm.mmd');
if (svgDir) mkdirSync(svgDir, { recursive: true });
const dirOf = (src) => /^\s*(?:flowchart|graph)\s+(LR|RL|TD|TB|BT)/m.exec(src)?.[1] ?? 'TD';
const visible = (d) => Object.values(d.edges).filter((e) => !e.hidden).length;
const shapes = (d) => Object.values(d.nodes).filter((n) => n.kind !== 'group' && !n.hidden).length;
const report = [];
for (const f of files) {
  const src = readFileSync(f, 'utf8');
  const name = basename(f).replace(/\.mmd$/, '');
  const row = { chart: name, views: [] };
  if (single) {
    const t0 = performance.now();
    const doc = mermaidToDoc(src).doc;
    const ms = Math.round(performance.now() - t0);
    const ev = evaluateDoc(doc, { dir: dirOf(src) });
    row.single = { ms, score: ev.penalty.score, crossings: ev.measures.crossings, hops: ev.measures.hops, page: [doc.width, doc.height] };
    console.log(`${name} single: ${ms} ms, review ${ev.penalty.score}, crossings ${ev.measures.crossings}, hops ${ev.measures.hops}, page ${doc.width} × ${doc.height}`);
    if (svgDir) writeFileSync(`${svgDir}/${name}.single.svg`, docToSvg(doc));
  }
  const t0 = performance.now();
  const r = mermaidToFile(src, { views: 'overview-detail' }, () => performance.now());
  const total = Math.round(performance.now() - t0);
  if (!r.ok) { console.log(`${name}: ${r.error}`); continue; }
  console.log(`${name} views: ${r.file.pages.length} pages, ${total} ms in all`);
  for (const [i, p] of r.file.pages.entries()) {
    const doc = p.doc;
    const v = r.views?.[i];
    const ev = evaluateDoc(doc, { dir: v?.dir ?? dirOf(src) });
    const out = { page: p.name, shapes: shapes(doc), connectors: visible(doc), plan: v?.plan ?? null, ms: v ? Math.round(v.ms) : null, score: ev.penalty.score, crossings: ev.measures.crossings, hops: ev.measures.hops, page: [doc.width, doc.height] };
    row.views.push(out);
    console.log(`  ${String(i).padStart(2)} ${p.name.slice(0, 44).padEnd(44)} ${String(out.shapes).padStart(3)} sh ${String(out.connectors).padStart(3)} cn  ${String(out.ms).padStart(5)} ms  review ${String(out.score).padStart(6)}  cross ${String(out.crossings).padStart(3)}  hops ${String(out.hops).padStart(3)}  ${doc.width}×${doc.height}  ${out.plan}`);
    if (svgDir) writeFileSync(`${svgDir}/${name}.${String(i).padStart(2, '0')}.svg`, docToSvg(doc));
  }
  row.total = total;
  report.push(row);
}
if (jsonOut) writeFileSync(jsonOut, JSON.stringify(report, null, 1));
