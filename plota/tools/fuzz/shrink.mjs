/**
 * Shrink a failing fuzz case to a minimal repro (LAYOUT-ROBUST-1): delta debugging over the
 * input's lines (Mermaid) or its nodes and edges (a Plota document), keeping every cut that
 * still shows the same failure. Each attempt runs in a child process with a timeout, so a
 * hang shrinks like any other failure.
 *
 *   node --import ./tests/resolve.mjs tools/fuzz/shrink.mjs <seed> [--max-n=400]
 *        [--match="substring of the problem"] [--timeout=20000] [--out=file] [--file=input]
 *
 * Without --match the first problem of the seed is the one kept (its leading words).
 */
import { spawnSync } from 'node:child_process';
import { writeFileSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { caseFor } from './gen.mjs';

const args = process.argv.slice(2);
const opt = (k, d) => { const a = args.find((x) => x.startsWith(`--${k}=`)); return a ? a.slice(k.length + 3) : d; };
const seed = +args.find((a) => !a.startsWith('--'));
const maxN = +opt('max-n', 400), timeout = +opt('timeout', 20000);
const file = opt('file', '');
// --file=<doc.json | chart.mmd>: shrink an input that is not a seed
const c = file
  ? (/\.json$/.test(file) ? { id: file, format: 'json', src: JSON.parse(readFileSync(file, 'utf8')), n: 0 } : { id: file, format: 'mermaid', src: readFileSync(file, 'utf8'), n: 0 })
  : caseFor(seed, { maxN });
const dir = mkdtempSync(join(tmpdir(), 'plota-shrink-'));
const PROBE = new URL('./probe.mjs', import.meta.url).pathname;
const RESOLVE = new URL('../../tests/resolve.mjs', import.meta.url).pathname;

/** Problems of one input (in a child, with the timeout). */
function problems(src) {
  const f = join(dir, 'case.json');
  writeFileSync(f, JSON.stringify({ ...c, src }));
  const r = spawnSync(process.execPath, ['--import', RESOLVE, PROBE, f], { encoding: 'utf8', timeout, maxBuffer: 64 << 20 });
  if (r.error?.code === 'ETIMEDOUT' || r.signal) return ['hang'];
  try { return JSON.parse(r.stdout.trim().split('\n').pop()); } catch { return [`probe crashed: ${(r.stderr || '').slice(0, 200)}`]; }
}

const first = problems(c.src);
const key = opt('match', '') || (first[0] ?? '').replace(/\(.*$/, '').replace(/\s+\S*\d\S*.*$/, '').slice(0, 40);
if (!first.length) { console.log('seed passes: nothing to shrink'); process.exit(0); }
console.error(`shrinking seed ${seed} on "${key}" (first: ${first[0]})`);
const fails = (src) => problems(src).some((p) => p.includes(key));

/** ddmin over a list: drop chunks while the failure holds. */
function ddmin(items, rebuild) {
  let n = 2;
  while (items.length >= 2) {
    const size = Math.ceil(items.length / n);
    let cut = false;
    for (let i = 0; i < items.length; i += size) {
      const rest = items.slice(0, i).concat(items.slice(i + size));
      if (rest.length && fails(rebuild(rest))) { items = rest; n = Math.max(n - 1, 2); cut = true; break; }
    }
    if (!cut) { if (n >= items.length) break; n = Math.min(items.length, n * 2); }
  }
  return items;
}

let out;
if (c.format === 'mermaid') {
  const lines = c.src.split(/\r?\n/);
  const head = lines[0];
  let body = ddmin(lines.slice(1), (b) => [head, ...b].join('\n'));
  // then simplify quoted labels one at a time
  body = body.map((l, i) => {
    const simple = l.replace(/"[^"]*"/g, '"x"');
    if (simple === l) return l;
    const trial = body.slice(); trial[i] = simple;
    return fails([head, ...trial].join('\n')) ? simple : l;
  });
  out = [head, ...body].join('\n');
} else {
  const doc = structuredClone(c.src);
  const asList = (v) => (Array.isArray(v) ? v : Object.values(v));
  let nodes = asList(doc.nodes), edges = asList(doc.edges);
  const make = (ns, es) => ({ ...doc, nodes: ns, edges: es });
  edges = ddmin(edges, (es) => make(nodes, es));
  if (edges.length === 1 && fails(make(nodes, []))) edges = [];
  nodes = ddmin(nodes, (ns) => make(ns, edges));
  out = JSON.stringify(make(nodes, edges), null, 1);
}
console.log(out);
console.error('problems of the shrunk case:', problems(c.format === 'mermaid' ? out : JSON.parse(out)));
if (opt('out', '')) writeFileSync(opt('out', ''), out);
