import assert from 'node:assert/strict';
import test from 'node:test';
import { routeEdge, routeGraph, slotPoint, sidesOfPolyline } from '../src/engine/routing.ts';
import { pathIsClear } from '../src/engine/router.ts';

const proc = (id, x, y, w = 140, h = 80) => ({ id, kind: 'process', x, y, w, h });
const ortho = (id, a, b, extra = {}) =>
  ({ id, from: { node: a }, to: { node: b }, routing: 'orthogonal', ...extra });

/** every consecutive pair must be axis-aligned */
const isOrthogonal = (pts) => pts.every((p, i) =>
  i === 0 || Math.abs(p.x - pts[i - 1].x) < 0.51 || Math.abs(p.y - pts[i - 1].y) < 0.51);

const segsOf = (pts, owner) => {
  const out = [];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const dx = Math.abs(b.x - a.x), dy = Math.abs(b.y - a.y);
    if (dx < 0.5 && dy < 0.5) continue;
    out.push(dx >= dy
      ? { axis: 'h', c: (a.y + b.y) / 2, lo: Math.min(a.x, b.x), hi: Math.max(a.x, b.x), owner }
      : { axis: 'v', c: (a.x + b.x) / 2, lo: Math.min(a.y, b.y), hi: Math.max(a.y, b.y), owner });
  }
  return out;
};

/** collinear overlapping segment pairs belonging to different edges */
function collinearOverlaps(routes, tol = 3, minLen = 12) {
  const segs = [];
  for (const [id, pts] of Object.entries(routes)) segs.push(...segsOf(pts, id));
  let n = 0;
  for (let i = 0; i < segs.length; i++) {
    for (let j = i + 1; j < segs.length; j++) {
      const a = segs[i], b = segs[j];
      if (a.owner === b.owner || a.axis !== b.axis) continue;
      if (Math.abs(a.c - b.c) > tol) continue;
      if (Math.min(a.hi, b.hi) - Math.max(a.lo, b.lo) > minLen) n++;
    }
  }
  return n;
}

// ── fixtures ─────────────────────────────────────────────────────
const fanIn = () => {
  const nodes = { hub: proc('hub', 620, 250, 170, 100) };
  const edges = [];
  for (let i = 0; i < 5; i++) {
    nodes['s' + i] = proc('s' + i, 120, 60 + i * 120);
    edges.push(ortho('e' + i, 's' + i, 'hub'));
  }
  return { nodes, edges };
};

const blocked = () => ({
  nodes: {
    a: proc('a', 60, 260), b: proc('b', 760, 260),
    wall: proc('wall', 380, 120, 160, 380),
  },
  edges: [ortho('e', 'a', 'b')],
});

// ── tests ────────────────────────────────────────────────────────
test('a route around an obstacle never enters it and stays orthogonal', () => {
  const { nodes, edges } = blocked();
  const { points } = routeEdge(edges[0], nodes, { obstacles: Object.values(nodes), avoid: true });
  assert.ok(points.length >= 2);
  assert.ok(isOrthogonal(points), 'segments must be axis-aligned');
  assert.ok(pathIsClear(points, [nodes.wall], 1), 'route entered the obstacle');
});

test('no route in a fan-in penetrates a shape', () => {
  const { nodes, edges } = fanIn();
  const obstacles = Object.values(nodes);
  for (const e of edges) {
    const { points } = routeEdge(e, nodes, { obstacles, avoid: true, edges });
    const others = obstacles.filter((n) => n.id !== e.from.node && n.id !== e.to.node);
    assert.ok(pathIsClear(points, others, 1), `${e.id} penetrates a shape`);
  }
});

test('a fan-in draws no two connectors on the same line', () => {
  const { nodes, edges } = fanIn();
  const routes = routeGraph(edges, nodes, Object.values(nodes));
  const pts = Object.fromEntries(Object.entries(routes).map(([k, v]) => [k, v.points]));
  assert.equal(collinearOverlaps(pts), 0, 'fan-in connectors share a lane');
});

test('a fan-in spreads its arrivals across the face', () => {
  const { nodes, edges } = fanIn();
  const routes = routeGraph(edges, nodes, Object.values(nodes));
  const arrivals = Object.values(routes).map((r) => {
    const p = r.points[r.points.length - 1];
    return `${Math.round(p.x)},${Math.round(p.y)}`;
  });
  assert.equal(new Set(arrivals).size, arrivals.length, 'connectors stacked on one port point');
});

test('identical input gives byte-identical output', () => {
  const { nodes, edges } = fanIn();
  const obstacles = Object.values(nodes);
  const once = edges.map((e) => routeEdge(e, nodes, { obstacles, avoid: true, edges }));
  const twice = edges.map((e) => routeEdge(e, nodes, { obstacles, avoid: true, edges }));
  assert.deepEqual(twice, once);
  // and the same when the whole-graph pass is bypassed
  const solo1 = edges.map((e) => routeEdge(e, nodes, { obstacles, avoid: true }));
  const solo2 = edges.map((e) => routeEdge(e, nodes, { obstacles, avoid: true }));
  assert.deepEqual(solo2, solo1);
});

test('the whole-graph pass is order-independent', () => {
  const { nodes, edges } = fanIn();
  const a = routeGraph(edges, nodes, Object.values(nodes));
  const b = routeGraph([...edges].reverse(), nodes, Object.values(nodes));
  assert.deepEqual(b, a);
});

test('a self-connection gets a real loop, not a zero-length path', () => {
  const nodes = { a: proc('a', 300, 200, 160, 90) };
  const { points, d } = routeEdge(ortho('l', 'a', 'a'), nodes, {
    obstacles: [nodes.a], avoid: true,
  });
  assert.ok(points.length >= 4, 'loop should have four corners');
  assert.ok(isOrthogonal(points));
  let len = 0;
  for (let i = 1; i < points.length; i++) {
    len += Math.abs(points[i].x - points[i - 1].x) + Math.abs(points[i].y - points[i - 1].y);
  }
  assert.ok(len > 40, `degenerate loop, length ${len}`);
  // Since 99af846 a right-angle bend is drawn as a circular arc (A); the
  // quadratic (Q) is kept only for near-straight joins. Either is a rounded
  // corner; what must never happen is a bare polyline of L segments.
  assert.ok(/[AQ]/.test(d), 'loop corners should be rounded');
});

test('slotPoint stays on its own face and is clamped', () => {
  const n = proc('n', 0, 0, 200, 100);
  assert.deepEqual(slotPoint(n, 'n', 0), { x: 100, y: 0 });
  assert.deepEqual(slotPoint(n, 's', 0), { x: 100, y: 100 });
  assert.equal(slotPoint(n, 'e', 10).x, 200);
  assert.ok(slotPoint(n, 'e', 10).y < 100 && slotPoint(n, 'e', 10).y > 50);
  assert.ok(slotPoint(n, 'w', -10).y < 50 && slotPoint(n, 'w', -10).y > 0);
});

test('sidesOfPolyline reads the take-off and landing faces', () => {
  assert.deepEqual(
    sidesOfPolyline([{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 80 }, { x: 90, y: 80 }]),
    { fs: 'e', ts: 'w' },
  );
});

test('hysteresis keeps the face pair across a small drag', () => {
  const nodes = {
    a: proc('a', 80, 300), b: proc('b', 700, 300), o: proc('o', 380, 260, 160, 160),
  };
  const e = ortho('e', 'a', 'b');
  const obstacles = Object.values(nodes);
  let prev = routeEdge(e, nodes, { obstacles, avoid: true }).points;
  const first = sidesOfPolyline(prev);
  let flips = 0;
  for (let i = 0; i < 12; i++) {
    nodes.a = proc('a', 80, 300 - i * 6);
    const pts = routeEdge(e, nodes, { obstacles: Object.values(nodes), avoid: true, prev }).points;
    if (sidesOfPolyline(pts).fs !== first.fs) flips++;
    prev = pts;
  }
  assert.equal(flips, 0, 'connector flipped faces during a small drag');
});

test('two edges between the same pair of nodes fan out', () => {
  const nodes = { a: proc('a', 100, 200, 150, 80), b: proc('b', 560, 200, 150, 80) };
  const edges = [ortho('e1', 'a', 'b'), ortho('e2', 'b', 'a')];
  const routes = routeGraph(edges, nodes, Object.values(nodes));
  const pts = Object.fromEntries(Object.entries(routes).map(([k, v]) => [k, v.points]));
  assert.equal(collinearOverlaps(pts), 0, 'parallel edges drawn on top of each other');
});
