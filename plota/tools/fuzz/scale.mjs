/**
 * The scale curve (LAYOUT-ROBUST-1): time and peak memory of a Mermaid flowchart import plus its
 * SVG export at growing sizes, each size in its own process with a hard timeout.
 *
 *   node tools/fuzz/scale.mjs [--sizes=100,250,500,1000,2000] [--kinds=sectioned,frameless,tree]
 *        [--timeout=600000] [--json=out.json]
 *
 * Kinds: `sectioned` (a flow in sections, a few loops back), `frameless` (a sparse DAG), `tree`.
 * Average degree is about two connectors per shape in each, as in the corpus.
 */
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const opt = (k, d) => { const a = args.find((x) => x.startsWith(`--${k}=`)); return a ? a.slice(k.length + 3) : d; };

if (args[0] === '--child') {
  const [, kind, n] = args;
  const { rng } = await import('../../tests/corpus/archetypes.mjs');
  const { graph, toMermaid } = await import('./gen.mjs');
  const R = rng(1000 + +n);
  const g = graph(R, kind === 'sectioned' ? 'mixed' : kind === 'tree' ? 'tree' : 'dag', +n);
  if (kind !== 'sectioned') g.groups = [];
  const src = toMermaid(R, g, { dir: 'LR', flavour: 'plain', arrows: false });
  const ROOT = new URL('../..', import.meta.url).pathname;
  const { mermaidToDoc } = await import(ROOT + 'src/io/mermaid.ts');
  const { docToSvg } = await import(ROOT + 'src/io/exportSvg.ts');
  const t0 = performance.now();
  const r = mermaidToDoc(src);
  const t1 = performance.now();
  const svg = r.ok ? docToSvg(r.doc) : '';
  const t2 = performance.now();
  const doc = r.ok ? r.doc : null;
  if (process.env.SCALE_DUMP && doc) (await import('node:fs')).writeFileSync(process.env.SCALE_DUMP, JSON.stringify(doc));
  console.log(JSON.stringify({
    kind, n: +n, edges: g.edges.length, sections: g.groups.length, ok: r.ok,
    layoutMs: Math.round(t1 - t0), exportMs: Math.round(t2 - t1),
    maxRssMB: Math.round(process.resourceUsage().maxRSS / 1024),
    page: doc ? [Math.round(doc.width), Math.round(doc.height)] : null, svgKB: Math.round(svg.length / 1024),
    via: doc?.meta?.layoutVia ?? null,
  }));
  process.exit(0);
}

const sizes = opt('sizes', '100,250,500,1000,2000').split(',').map(Number);
const kinds = opt('kinds', 'sectioned,frameless,tree').split(',');
const timeout = +opt('timeout', 600000);
const RESOLVE = new URL('../../tests/resolve.mjs', import.meta.url).pathname;
const rows = [];
for (const kind of kinds) {
  for (const n of sizes) {
    const t0 = Date.now();
    const r = spawnSync(process.execPath, ['--max-old-space-size=8192', '--import', RESOLVE, new URL(import.meta.url).pathname, '--child', kind, String(n)], { encoding: 'utf8', timeout, maxBuffer: 16 << 20 });
    let row;
    if (r.error?.code === 'ETIMEDOUT' || r.signal) row = { kind, n, timeout: true, wallMs: Date.now() - t0 };
    else { try { row = { ...JSON.parse(r.stdout.trim().split('\n').pop()), wallMs: Date.now() - t0 }; } catch { row = { kind, n, crashed: (r.stderr || '').slice(-400), wallMs: Date.now() - t0 }; } }
    rows.push(row);
    console.log(JSON.stringify(row));
  }
}
if (opt('json', '')) writeFileSync(opt('json', ''), JSON.stringify(rows, null, 1));
