// Micro-benchmark: the incremental crossing index (A0 PR 3) against a full recount.
//
//   node --import ./tests/resolve.mjs tools/compiler/crossingBench.mjs [--cells 48,96,192]
//
// For the largest charts we have (corpus, archetypes, and the 160- and 300-shape generated
// charts of the budget tests): the routes the canvas draws; then
//   recount  — every pair of connectors, every pair of segments (what `geometryOfRoutes` does
//              for its crossing count), best of 5;
//   build    — inserting every route into a fresh index;
//   update   — one connector re-routed (an interior run shifted a lane, 14 px) and the counts
//              read, averaged over 400 updates and back, best of 3 rounds, per cell size.
// Every index is checked against the recount before it is timed.
import { FIXTURES } from '../../tests/corpus/fixtures.mjs';
import { ARCHETYPES } from '../../tests/corpus/archetypes.mjs';
import { framedChart } from '../../tests/corpus/generate.mjs';

const ROOT = decodeURIComponent(new URL('../..', import.meta.url).pathname).replace(/\/$/, '');
const { mermaidToDoc } = await import(ROOT + '/src/io/mermaid.ts');
const { routedPolylines } = await import(ROOT + '/src/routing/render.ts');
const { CrossingIndex } = await import(ROOT + '/src/layout/compiler/routing/crossingIndex.ts');

const argv = process.argv.slice(2);
const cellsArg = argv[argv.indexOf('--cells') + 1];
const CELLS = argv.includes('--cells') ? cellsArg.split(',').map(Number) : [48, 96, 192];

const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
const properly = (p, q, r, s) => {
  const d1 = cross(r, s, p), d2 = cross(r, s, q), d3 = cross(p, q, r), d4 = cross(p, q, s);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
};
function recount(edges, routes) {
  let apart = 0;
  for (let i = 0; i < edges.length; i++) for (let j = i + 1; j < edges.length; j++) {
    const a = edges[i], b = edges[j];
    const ends = new Set([a.from.node, a.to.node]);
    if (ends.has(b.from.node) || ends.has(b.to.node)) continue;
    const pa = routes[a.id] ?? [], pb = routes[b.id] ?? [];
    let hit = false;
    for (let x = 0; x + 1 < pa.length && !hit; x++) for (let y = 0; y + 1 < pb.length && !hit; y++) hit = properly(pa[x], pa[x + 1], pb[y], pb[y + 1]);
    if (hit) apart++;
  }
  return apart;
}
const best = (f, n = 5) => { let b = Infinity, v; for (let i = 0; i < n; i++) { const t = performance.now(); v = f(); b = Math.min(b, performance.now() - t); } return { ms: b, v }; };

const charts = [
  ...['aircraft', 'ecommerce', 'gen-arch-c', 'gen-arch-a'].map((id) => ({ id, src: FIXTURES.find((f) => f.id === id).src })),
  ...['x-microservices-lr-3', 'x-microservices-td-3', 'x-org-td-3'].map((id) => ({ id, src: ARCHETYPES.find((a) => a.id === id)?.src })).filter((c) => c.src),
  { id: 'generated 160', src: framedChart(20, 8) },
  { id: 'generated 300', src: framedChart(30, 10) },
];

const pad = (s, n) => String(s).padEnd(n), lp = (s, n) => String(s).padStart(n);
console.log(pad('chart', 22) + lp('E', 5) + lp('segs', 6) + lp('cross', 6) + lp('recount ms', 12) + lp('build ms', 10)
  + CELLS.map((c) => lp(`upd µs@${c}`, 12)).join('') + lp('speed-up', 10));
let lcg = 12345;
const rnd = () => (lcg = (Math.imul(lcg, 1664525) + 1013904223) >>> 0) / 4294967296;
for (const c of charts) {
  const r = mermaidToDoc(c.src);
  if (!r.ok) continue;
  const doc = r.doc;
  const edges = Object.values(doc.edges).filter((e) => !e.hidden);
  const routes = routedPolylines(Object.values(doc.edges), doc.nodes, Object.values(doc.nodes).filter((n) => !n.hidden), true);
  const segs = edges.reduce((s, e) => s + Math.max(0, (routes[e.id]?.length ?? 0) - 1), 0);
  const full = best(() => recount(edges, routes));
  const build = best(() => {
    const idx = new CrossingIndex();
    for (const e of edges) idx.insert(e.id, routes[e.id] ?? [], { from: e.from.node, to: e.to.node });
    return idx;
  });
  if (build.v.crossings() !== full.v) throw new Error(`${c.id}: index ${build.v.crossings()} ≠ recount ${full.v}`);
  const upd = [];
  for (const cell of CELLS) {
    const idx = new CrossingIndex({ cell });
    for (const e of edges) idx.insert(e.id, routes[e.id] ?? [], { from: e.from.node, to: e.to.node });
    const N = 400;
    const picks = Array.from({ length: N }, () => edges[Math.floor(rnd() * edges.length)]);
    const moved = picks.map((e) => {
      const pts = routes[e.id] ?? [];
      if (pts.length < 4) return pts.map((p) => ({ x: p.x, y: p.y + 14 }));
      const i = 1 + Math.floor(rnd() * (pts.length - 3));
      const h = pts[i].y === pts[i + 1].y;
      return pts.map((p, k) => (k === i || k === i + 1 ? (h ? { x: p.x, y: p.y + 14 } : { x: p.x + 14, y: p.y }) : p));
    });
    // best of 3 rounds (the first warms the JIT)
    let us = Infinity, sink = 0;
    for (let round = 0; round < 3; round++) {
      const t = performance.now();
      for (let k = 0; k < N; k++) {
        idx.update(picks[k].id, moved[k]); sink += idx.crossings();
        idx.update(picks[k].id, routes[picks[k].id] ?? []); sink += idx.crossings();
      }
      us = Math.min(us, ((performance.now() - t) * 1000) / (2 * N));
    }
    if (idx.crossings() !== full.v || sink < 0) throw new Error(`${c.id}: index drifted`);
    upd.push(us);
  }
  const at96 = upd[CELLS.indexOf(96)] ?? upd[0];
  console.log(pad(c.id, 22) + lp(edges.length, 5) + lp(segs, 6) + lp(full.v, 6) + lp(full.ms.toFixed(2), 12) + lp(build.ms.toFixed(2), 10)
    + upd.map((u) => lp(u.toFixed(1), 12)).join('') + lp(`${Math.round((full.ms * 1000) / at96)}×`, 10));
}
console.log('\nspeed-up = recount ÷ one update (cell 96): what re-judging one moved connector costs, incrementally vs from scratch');
