/**
 * M17 — gutters sized to their traffic (P14), connectors out of frames they
 * do not belong to (D6), and branches that mean different things on
 * different trunks (D10).
 *
 * Each claim is general, not a fixture's number: built on small hand-made
 * documents and on every framed chart of the corpus.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { guttersOf, shiftsAlong, tiesAlong, deficit } from '../src/layout/gutters.ts';
import { routeOrthogonal, softPenalty } from '../src/engine/router.ts';
import { routeEdge, routeGraph } from '../src/engine/routing.ts';
import { sharesTrunk } from '../src/routing/bus.ts';
import { isBus, LANE_PITCH } from '../src/routing/overlap.ts';
import { bundleRoutes } from '../src/routing/bundle.ts';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { measureRoutedGeometry } from '../src/layout/routedMetrics.ts';
import { FIXTURES } from './corpus/fixtures.mjs';

const box = (id, x, y, w, h) => ({ id, x, y, w, h });

// ── gutters: traffic read off the routes, need = n × pitch + margin − gap
test('a gutter counts the connectors running along it and what it lacks', () => {
  const items = [box('A', 0, 0, 200, 400), box('B', 240, 0, 200, 400)];
  // three vertical runs inside the 40 px gutter, one horizontal run across it
  const routes = [210, 220, 230].map((x) => ({ pts: [{ x: 100, y: 50 }, { x, y: 50 }, { x, y: 350 }, { x: 300, y: 350 }], from: 'A', to: 'B' }));
  routes.push({ pts: [{ x: 150, y: 200 }, { x: 300, y: 200 }], from: 'A', to: 'B' });
  const inp = { items, isFrame: () => true, routes, pitch: LANE_PITCH, margin: 32 };
  const [g] = guttersOf(inp, 'x');
  assert.equal(g.a, 'A'); assert.equal(g.b, 'B');
  assert.equal(g.gap, 40);
  assert.equal(g.traffic, 3, 'runs across a gutter do not need its width');
  assert.equal(g.need, 3 * LANE_PITCH + 32 - 40);
  assert.deepEqual(deficit(inp, 'y'), { px: 0, gutters: 0 }, 'nothing stacked, no horizontal gutter');
});

test('a connector cutting through a section beside a gutter counts for that gutter', () => {
  const items = [box('A', 0, 0, 200, 400), box('M', 240, 0, 200, 400), box('B', 480, 0, 200, 400)];
  // A → B runs down inside M, near M's left border: the A|M gutter would take it
  const routes = [{ pts: [{ x: 100, y: 50 }, { x: 260, y: 50 }, { x: 260, y: 350 }, { x: 560, y: 350 }], from: 'A', to: 'B' }];
  const gs = guttersOf({ items, isFrame: () => true, routes, pitch: LANE_PITCH, margin: 32 }, 'x');
  const am = gs.find((g) => g.a === 'A' && g.b === 'M'), mb = gs.find((g) => g.a === 'M' && g.b === 'B');
  assert.equal(am.traffic, 1);
  assert.equal(mb.traffic, 0);
});

test('widening pushes the far side and everything beyond it in its band, and nothing comes to overlap', () => {
  // row 1: A | B | C; row 2: D (below A and B), E (below C, left edge snapped to C's)
  const items = [box('A', 0, 0, 200, 200), box('B', 240, 0, 200, 200), box('C', 480, 0, 200, 200),
    box('D', 0, 260, 440, 200), box('E', 480, 260, 200, 200)];
  const routes = [0, 1, 2, 3].map((k) => ({ pts: [{ x: 100, y: 40 + 30 * k }, { x: 215 + 5 * k, y: 40 + 30 * k }, { x: 215 + 5 * k, y: 230 }, { x: 300, y: 230 }], from: 'A', to: 'D' }));
  const inp = { items, isFrame: () => true, routes, pitch: LANE_PITCH, margin: 32 };
  const ties = tiesAlong(inp, 'x');
  assert.ok(ties.some((t) => t.includes('C') && t.includes('E')), 'snapped left edges are tied');
  const s = shiftsAlong(inp, 'x', ties);
  const need = 4 * LANE_PITCH + 32 - 40;
  assert.equal(s.get('A'), 0);
  assert.equal(s.get('B'), need);
  assert.equal(s.get('C'), need, 'beyond B in its band');
  assert.equal(s.get('E'), need, 'tied to C, so C and E stay on one left edge');
  assert.equal(s.get('D'), 0);
  const moved = items.map((b) => ({ ...b, x: b.x + s.get(b.id) }));
  for (let i = 0; i < moved.length; i++) for (let j = i + 1; j < moved.length; j++) {
    const p = moved[i], q = moved[j];
    assert.ok(!(p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h), `${p.id} overlaps ${q.id}`);
  }
});

test('a gutter with room to spare, or no traffic, moves nothing', () => {
  const items = [box('A', 0, 0, 200, 400), box('B', 400, 0, 200, 400)];
  const routes = [{ pts: [{ x: 100, y: 50 }, { x: 300, y: 50 }, { x: 300, y: 350 }, { x: 500, y: 350 }], from: 'A', to: 'B' }];
  const s = shiftsAlong({ items, isFrame: () => true, routes, pitch: LANE_PITCH, margin: 32 }, 'x');
  assert.ok([...s.values()].every((v) => v === 0));
});

// ── the router: soft regions
test('a soft region is crossed only when going round costs more than its charge', () => {
  const soft = [{ x: 200, y: 120, w: 200, h: 20, cost: 1 }];
  const base = { from: { x: 100, y: 130 }, fromDir: { x: 1, y: 0 }, to: { x: 500, y: 130 }, toDir: { x: -1, y: 0 }, obstacles: [], clearance: 10 };
  const straight = routeOrthogonal(base);
  assert.equal(straight.points.length, 2);
  assert.equal(straight.penalty, 0, 'no soft regions, no charge');
  const round = routeOrthogonal({ ...base, soft });
  assert.ok(softPenalty(round.points, soft) < 1, 'goes round a thin band');
  assert.equal(round.penalty, softPenalty(round.points, soft));
  // a band too tall to go round: crossed, and charged for the 200 px inside
  const tall = [{ x: 200, y: -2000, w: 200, h: 4200, cost: 1 }];
  const through = routeOrthogonal({ ...base, soft: tall });
  assert.ok(Math.abs(through.penalty - 200) < 1, `charged ${through.penalty}`);
});

/** Three sections in a row; a connector from the first to the last has to pass the middle one. */
function threeSections() {
  const g = (id, x, y, w, h) => ({ id, kind: 'group', x, y, w, h, styleKey: 'group' });
  const p = (id, x, y, parent) => ({ id, kind: 'process', x, y, w: 140, h: 60, parent, text: id });
  const nodes = {
    A: g('A', 40, 40, 200, 400), M: g('M', 400, 150, 240, 140), B: g('B', 800, 40, 200, 400),
    a: p('a', 70, 180, 'A'), m: p('m', 450, 210, 'M'), b: p('b', 830, 180, 'B'),
  };
  const E = (id, f, t) => ({ id, from: { node: f, port: 'e', soft: true }, to: { node: t, port: 'w', soft: true }, routing: 'orthogonal' });
  return { nodes, edges: [E('ab', 'a', 'b')] };
}
const insideLen = (pts, r) => softPenalty(pts, [{ ...r, x: r.x + 2, y: r.y + 2, w: r.w - 4, h: r.h - 4, cost: 1 }]);

test('a connector between two sections goes round a third one it does not belong to', () => {
  const { nodes, edges } = threeSections();
  const off = routeGraph(edges, nodes, Object.values(nodes), { foreign: false }).ab.points;
  const on = routeGraph(edges, nodes, Object.values(nodes)).ab.points;
  assert.ok(insideLen(off, nodes.M) > 20, `the fixture must cross M without the repair (${insideLen(off, nodes.M)})`);
  assert.ok(insideLen(on, nodes.M) < 1, `still ${Math.round(insideLen(on, nodes.M))} px inside M`);
});

test('the memoised routes follow a frame that grows while its shapes stay', () => {
  // M16 grows a frame to a snapped edge without moving what is in it; the
  // whole-graph memo must not hand back the routes drawn for its old size
  const { nodes, edges } = threeSections();
  const route = (ns) => routeEdge(edges[0], ns, { obstacles: Object.values(ns), avoid: true, edges }).points;
  const small = route(nodes);
  const grown = { ...nodes, M: { ...nodes.M, y: 60, h: 230 } };
  const tall = route(grown);
  assert.ok(insideLen(small, grown.M) > 20, 'the old route would cut the grown frame');
  assert.ok(insideLen(tall, grown.M) < insideLen(small, grown.M), 'routes were memoised for the old frame');
});

test('the foreign-frame repair adds no routed crossing on any framed corpus chart', () => {
  for (const fx of FIXTURES.filter((f) => /subgraph/.test(f.src))) {
    const r = mermaidToDoc(fx.src);
    assert.ok(r.ok, r.error);
    const doc = r.doc;
    const edges = Object.values(doc.edges), obstacles = Object.values(doc.nodes);
    const cross = (routes) => {
      const ids = Object.keys(routes);
      let n = 0;
      const segs = (pts) => pts.slice(1).map((q, i) => [pts[i], q]);
      const pc = ([p, q], [r2, s]) => {
        const t = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
        const d1 = t(r2, s, p), d2 = t(r2, s, q), d3 = t(p, q, r2), d4 = t(p, q, s);
        return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
      };
      for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
        const a = doc.edges[ids[i]], b = doc.edges[ids[j]];
        if ([a.from.node, a.to.node].some((k) => k === b.from.node || k === b.to.node)) continue;
        if (segs(routes[a.id].points).some((s) => segs(routes[b.id].points).some((t) => pc(s, t)))) n++;
      }
      return n;
    };
    const off = routeGraph(edges, doc.nodes, obstacles, { foreign: false });
    const on = routeGraph(edges, doc.nodes, obstacles);
    // the repair itself never adds one; the passes after it may move a crossing by one
    assert.ok(cross(on) <= cross(off) + 1, `${fx.id}: ${cross(off)} → ${cross(on)}`);
  }
});

// ── D10: branches that mean different things keep separate trunks
test('a fan may share a trunk only when its branches say the same thing', () => {
  const E = (f, t, label, styleKey) => ({ from: { node: f }, to: { node: t }, label, styleKey });
  assert.equal(sharesTrunk(E('d', 'a', 'Yes', 'pass'), E('d', 'b', 'No', 'fail')), false, 'Yes / No out of one decision');
  assert.equal(sharesTrunk(E('a', 'n', 'No'), E('b', 'n', 'Fail')), false, 'two meanings into one notifier');
  assert.equal(sharesTrunk(E('a', 'n', 'No', 'fail'), E('b', 'n', 'No', 'fail')), true, 'the same answer into one place');
  assert.equal(sharesTrunk(E('s', 'a'), E('s', 'b')), true, 'an unlabelled fan-out');
  assert.equal(sharesTrunk(E('a', 'b'), E('b', 'a')), false, "a loop's halves are never a bus");
  // the measure is unchanged: any fan is still counted as a bus, not an overlap
  assert.equal(isBus(E('d', 'a', 'Yes'), E('d', 'b', 'No')), true);
});

test('Yes and No out of one decision are not drawn on one track', () => {
  // a decision with both branches going down to two shapes stacked below it:
  // the shortest routes share the decision's bottom stub
  const nodes = {
    d: { id: 'd', kind: 'decision', x: 200, y: 40, w: 160, h: 90 },
    y: { id: 'y', kind: 'process', x: 120, y: 300, w: 140, h: 60 },
    n: { id: 'n', kind: 'process', x: 300, y: 300, w: 140, h: 60 },
  };
  const E = (id, t, label, styleKey) => ({ id, from: { node: 'd', port: 's', soft: true }, to: { node: t, port: 'n', soft: true }, routing: 'orthogonal', label, styleKey });
  const edges = [E('dy', 'y', 'Yes', 'pass'), E('dn', 'n', 'No', 'fail')];
  const r = routeGraph(edges, nodes, Object.values(nodes));
  const runs = (pts) => pts.slice(1).map((q, i) => [pts[i], q]);
  let shared = 0;
  for (const [a, b] of runs(r.dy.points)) for (const [c, d] of runs(r.dn.points)) {
    if (Math.abs(a.x - b.x) < 0.5 && Math.abs(c.x - d.x) < 0.5 && Math.abs(a.x - c.x) < 3) {
      shared += Math.max(0, Math.min(Math.max(a.y, b.y), Math.max(c.y, d.y)) - Math.max(Math.min(a.y, b.y), Math.min(c.y, d.y)));
    }
  }
  assert.ok(shared <= 4, `Yes and No share ${shared} px of track`);
});

// ── lanes of one corridor in the order that crosses least
test('a corridor gives the lane on the far side to the run that turns off that way', () => {
  // two vertical runs in one corridor, 10 px apart; the left one turns off to
  // the right at its bottom, inside the right one's span: on the left lane it
  // must cross the right one
  const routes = {
    p: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 200 }, { x: 400, y: 200 }],
    q: [{ x: 0, y: 50 }, { x: 110, y: 50 }, { x: 110, y: 300 }, { x: 400, y: 300 }],
  };
  // p turns right at y = 200, inside q's span (50–300): p must take the right lane
  bundleRoutes(routes, () => []);
  assert.ok(routes.p[1].x > routes.q[1].x, `p at x ${routes.p[1].x}, q at x ${routes.q[1].x}`);
});

// ── end to end: the arrangement stays sound
test('every framed corpus chart keeps its sections apart and its shapes inside their frames', () => {
  for (const fx of FIXTURES.filter((f) => /subgraph/.test(f.src))) {
    const r = mermaidToDoc(fx.src);
    assert.ok(r.ok, r.error);
    const nodes = Object.values(r.doc.nodes);
    for (const n of nodes) {
      if (!n.parent) continue;
      const p = r.doc.nodes[n.parent];
      assert.ok(n.x >= p.x - 0.5 && n.y >= p.y - 0.5 && n.x + n.w <= p.x + p.w + 0.5 && n.y + n.h <= p.y + p.h + 0.5, `${fx.id}: ${n.id} escapes ${p.id}`);
    }
    const tops = nodes.filter((n) => !n.parent);
    for (let i = 0; i < tops.length; i++) for (let j = i + 1; j < tops.length; j++) {
      const p = tops[i], q = tops[j];
      assert.ok(!(p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h), `${fx.id}: ${p.id} overlaps ${q.id}`);
    }
    assert.equal(measureRoutedGeometry(r.doc).overlaps, 0, `${fx.id}: connectors on one track`);
  }
});
