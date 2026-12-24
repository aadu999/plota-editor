/**
 * Build time of every review diagram (and, with --seeds, fuzz seeds), as the review builds them
 * (LAYOUT-SPEED-1). CPU time of this thread, so a loaded machine distorts it less than wall time.
 *
 *   node --import ./tests/resolve.mjs tools/speed/time.mjs [--runs=1] [--seeds=32,38] [--max-n=60]
 *        [--only=id,id] [--no-review] > times.json
 *   node tools/speed/time.mjs --diff before.json after.json
 */
import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const opt = (k, d) => { const a = args.find((x) => x.startsWith(`--${k}=`)); return a ? a.slice(k.length + 3) : d; };

if (args[0] === '--diff') {
  const a = JSON.parse(readFileSync(args[1], 'utf8')), b = JSON.parse(readFileSync(args[2], 'utf8'));
  const cls = {};
  for (const id of Object.keys(a)) {
    if (!b[id]) continue;
    const c = (cls[a[id].cls] ??= { n: 0, a: 0, b: 0 });
    c.n++; c.a += a[id].ms; c.b += b[id].ms;
  }
  const tot = Object.values(cls).reduce((t, c) => ({ n: t.n + c.n, a: t.a + c.a, b: t.b + c.b }), { n: 0, a: 0, b: 0 });
  console.log('| class | n | before ms | after ms | × faster |\n|---|---:|---:|---:|---:|');
  for (const [k, c] of [...Object.entries(cls), ['total', tot]]) console.log(`| ${k} | ${c.n} | ${Math.round(c.a)} | ${Math.round(c.b)} | ${(c.a / c.b).toFixed(2)} |`);
  process.exit(0);
}

const runs = +opt('runs', 1), only = new Set(opt('only', '').split(',').filter(Boolean));
const { FIXTURES, TEMPLATES, build, buildMermaid, docToSvg } = await import('../audit/lib.mjs');
const { ARCHETYPES } = await import('../../tests/corpus/archetypes.mjs');
const items = [
  ...FIXTURES.map((f) => ({ id: f.id, cls: 'corpus', run: () => build(f.id) })),
  ...TEMPLATES.map((t) => ({ id: t.id, cls: 'template', run: () => build(t.id) })),
  ...ARCHETYPES.map((a) => ({ id: a.id, cls: a.cls, run: () => docToSvg(buildMermaid(a.src)) })),
].filter((d) => !only.size || only.has(d.id));
if (!args.includes('--no-review') || opt('seeds', '')) {
  if (opt('seeds', '')) {
    const { caseFor } = await import('../fuzz/gen.mjs');
    const { build: fb } = await import('../fuzz/check.mjs');
    const maxN = +opt('max-n', 60);
    for (const s of opt('seeds', '').split(',').map(Number)) items.push({ id: `seed-${s}`, cls: 'seed', run: () => fb(caseFor(s, { maxN })) });
  }
}
const list = args.includes('--no-review') ? items.filter((d) => d.cls === 'seed') : items;
buildMermaid('flowchart LR\n  A --> B{ok?}\n  B -->|yes| C\n  B -->|no| A'); // warm the module graph
const out = {};
for (const d of list) {
  let best = Infinity;
  for (let i = 0; i < runs; i++) {
    const c0 = process.cpuUsage();
    d.run();
    const c = process.cpuUsage(c0);
    best = Math.min(best, (c.user + c.system) / 1000);
  }
  out[d.id] = { cls: d.cls, ms: Math.round(best) };
  process.stderr.write(`${d.id} ${Math.round(best)} ms\n`);
}
console.log(JSON.stringify(out, null, 1));
