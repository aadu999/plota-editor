/**
 * The canvas's connector geometry: computed once per document, and previewed
 * cheaply while a shape is dragged.
 *
 * `connectorGeometry` must make exactly the calls `EdgeView` used to make, so
 * the canvas draws what the exporter draws; `previewGeometry` must re-route
 * only what a drag actually touched, and hand every other connector back as
 * the very same objects so its component does not re-render.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { connectorGeometry, previewGeometry, previewCrossings, crossingSets } from '../src/canvas/connectorGeometry.ts';
import { routeEdge } from '../src/engine/routing.ts';
import { THEME } from '../src/engine/theme.ts';

const node = (id, x, y) => ({ id, kind: 'process', x, y, w: 120, h: 60, text: id, layer: 'base' });
const edge = (id, a, b, label) => ({
  id, from: { node: a }, to: { node: b }, routing: 'orthogonal', layer: 'base', ...(label ? { label } : {}),
});

function chart() {
  const nodes = {
    A: node('A', 0, 0), B: node('B', 300, 0), C: node('C', 0, 240), D: node('D', 300, 240),
  };
  const edges = [edge('ab', 'A', 'B', 'yes'), edge('cd', 'C', 'D'), edge('ac', 'A', 'C', 'no'), edge('bd', 'B', 'D')];
  return { nodes, edges };
}
const args = (nodes, edges, avoid = true) => ({
  edges, nodes, obstacles: Object.values(nodes), avoid, theme: THEME, jumps: true,
});

test('the geometry is the router\'s own answer for every connector', () => {
  const { nodes, edges } = chart();
  const g = connectorGeometry(args(nodes, edges));
  for (const e of edges) {
    const want = routeEdge(e, nodes, { obstacles: Object.values(nodes), avoid: true, edges });
    assert.deepEqual(g.routed.get(e.id), want, e.id);
  }
  assert.deepEqual([...g.spots.keys()].sort(), ['ab', 'ac'], 'a spot for each labelled connector only');
  assert.equal(g.crossings.get('ab').length, 3, 'every other connector is a potential hop');
});

test('a hidden connector has no geometry, and hops are only gathered when drawn', () => {
  const { nodes, edges } = chart();
  edges[1] = { ...edges[1], hidden: true };
  const g = connectorGeometry({ ...args(nodes, edges), jumps: false });
  assert.equal(g.routed.has('cd'), false);
  assert.equal(g.crossings.size, 0);
});

test('a drag re-routes only the connectors of the shape that moved', () => {
  const { nodes, edges } = chart();
  const base = connectorGeometry(args(nodes, edges));
  const settled = { geometry: base, nodes, edges: Object.fromEntries(edges.map((e) => [e.id, e])) };
  const moved = { ...nodes, D: { ...nodes.D, x: 420, y: 300 } };
  const p = previewGeometry(settled, args(moved, edges));
  // untouched: the very same objects, so their components skip rendering
  assert.equal(p.routed.get('ab'), base.routed.get('ab'));
  assert.equal(p.routed.get('ac'), base.routed.get('ac'));
  assert.equal(p.crossings.get('ab'), base.crossings.get('ab'));
  assert.equal(p.spots.get('ab'), base.spots.get('ab'));
  // touched: re-routed to the shape's new place
  for (const id of ['cd', 'bd']) {
    assert.notEqual(p.routed.get(id), base.routed.get(id), id);
    const end = p.routed.get(id).points.at(-1);
    assert.ok(end.x >= 420 && end.x <= 540 && end.y >= 300 && end.y <= 360, `${id} ends on the moved shape`);
  }
  assert.equal(p.crossings.get('cd').length, 3);
});

test('a gesture that has not changed anything yet is the settled geometry itself', () => {
  const { nodes, edges } = chart();
  const base = connectorGeometry(args(nodes, edges));
  const settled = { geometry: base, nodes, edges: Object.fromEntries(edges.map((e) => [e.id, e])) };
  assert.equal(previewGeometry(settled, args(nodes, edges)), base);
});

test('crossing sets list the other connectors in document order', () => {
  const r = new Map([['a', { points: [{ x: 0, y: 0 }], d: '' }], ['b', { points: [{ x: 1, y: 1 }], d: '' }],
    ['c', { points: [{ x: 2, y: 2 }], d: '' }]]);
  const c = crossingSets(r);
  assert.deepEqual(c.get('b'), [[{ x: 0, y: 0 }], [{ x: 2, y: 2 }]]);
});

// ───────────────────────────────────────────── previewCrossings (decision 4)
const rr = (pts) => ({ points: pts, d: '' });

test('previewCrossings refreshes a peer\'s stale entry for a connector that moved near it', () => {
  const a = rr([{ x: 0, y: 0 }, { x: 10, y: 0 }]);       // bbox overlaps old b
  const oldB = rr([{ x: 0, y: -1 }, { x: 10, y: 1 }]);
  const c = rr([{ x: 100, y: 100 }, { x: 110, y: 100 }]); // far away, never overlaps
  const d = rr([{ x: 200, y: 200 }, { x: 210, y: 200 }]); // far away, never overlaps
  const prevRouted = new Map([['a', a], ['b', oldB], ['c', c], ['d', d]]);
  const prevCrossings = crossingSets(prevRouted);

  const newB = rr([{ x: 50, y: -1 }, { x: 60, y: 1 }]);  // b moved away from a
  const routed = new Map([['a', a], ['b', newB], ['c', c], ['d', d]]);
  const changed = new Set(['b']);

  const next = previewCrossings(prevCrossings, prevRouted, routed, changed);
  // 'a' is a's row name clash avoided: 'a' never moved but its box overlapped
  // b's *old* box, so it is a peer and must see b's new points, not the stale ones
  assert.deepEqual(next.get('a'), [newB.points, c.points, d.points]);
  assert.ok(!next.get('a').includes(oldB.points), 'stale points must be gone');
  // untouched rows (no overlap with the moved connector, before or after) are
  // carried over by reference — nothing was rebuilt for them
  assert.equal(next.get('c'), prevCrossings.get('c'));
  assert.equal(next.get('d'), prevCrossings.get('d'));
  // the moved connector itself always gets a fresh row
  assert.deepEqual(next.get('b'), [a.points, c.points, d.points]);
});

test('previewCrossings falls back to a full rebuild if the connector set itself changed', () => {
  const a = rr([{ x: 0, y: 0 }, { x: 1, y: 1 }]);
  const prevRouted = new Map([['a', a]]);
  const prevCrossings = crossingSets(prevRouted);
  const b = rr([{ x: 2, y: 2 }, { x: 3, y: 3 }]);
  const routed = new Map([['a', a], ['b', b]]); // a new connector appeared
  const next = previewCrossings(prevCrossings, prevRouted, routed, new Set(['b']));
  assert.deepEqual(next, crossingSets(routed));
});

// ───────────────────────────────────────────── decision 5: reroute around a moved shape
function hitsBoxish(pts, r) {
  const inside = (p) => p.x > r.x0 && p.x < r.x1 && p.y > r.y0 && p.y < r.y1;
  if (pts.some(inside)) return true;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1];
    const minX = Math.min(a.x, b.x), maxX = Math.max(a.x, b.x);
    const minY = Math.min(a.y, b.y), maxY = Math.max(a.y, b.y);
    if (maxX <= r.x0 || minX >= r.x1 || maxY <= r.y0 || minY >= r.y1) continue;
    return true;
  }
  return false;
}

test('a stationary connector is rerouted when the shape being dragged lands on its route', () => {
  const nodes = { P: node('P', 0, 0), Q: node('Q', 500, 0), M: node('M', 0, 400) };
  const edges = [edge('pq', 'P', 'Q')];
  const base = connectorGeometry(args(nodes, edges));
  // before the drag, M is nowhere near the pq route
  assert.ok(!hitsBoxish(base.routed.get('pq').points, { x0: 0, y0: 400, x1: 120, y1: 460 }));

  const movedM = { ...nodes.M, x: 250, y: 0 }; // dragged onto the pq line
  const moved = { ...nodes, M: movedM };
  const settled = { geometry: base, nodes, edges: Object.fromEntries(edges.map((e) => [e.id, e])) };
  const p = previewGeometry(settled, args(moved, edges));

  assert.notEqual(p.routed.get('pq'), base.routed.get('pq'), 'the stationary connector must re-route');
  const mRect = { x0: movedM.x, y0: movedM.y, x1: movedM.x + movedM.w, y1: movedM.y + movedM.h };
  assert.ok(!hitsBoxish(p.routed.get('pq').points, mRect), 'the new route must clear the moved shape');

  // the gesture ending (Canvas falls back to connectorGeometry, no hysteresis)
  // must reach exactly what a full routing gives for the dropped positions
  const dropped = connectorGeometry(args(moved, edges));
  assert.deepEqual(p.routed.get('pq').points, dropped.routed.get('pq').points);
});

// ───────────────────────────────────────────── decision 3: export parity
test('a doc with user-edited waypoints exports byte-for-byte the route the canvas computes', async () => {
  const { docToSvg } = await import('../src/io/exportSvg.ts');
  const { DEFAULT_EXPORT } = await import('../src/engine/types.ts');

  const nodes = {
    A: node('A', 0, 0), B: node('B', 400, 240),
    // sits squarely on the hand-placed leg, so only a doc whose export shares
    // the canvas's own obstacle list and `avoid` flag draws the same bend
    // around it — this is what the parity bug actually broke
    M: node('M', 150, 150, 80, 60),
  };
  // a bend the user dragged in by hand, off the router's own straight guess
  const edges = [{
    id: 'pq', from: { node: 'A' }, to: { node: 'B' }, routing: 'orthogonal', styleKey: 'default', layer: 'base',
    waypoints: [{ x: 60, y: 180 }, { x: 340, y: 180 }],
  }];
  const doc = {
    id: 'parity', version: 1, title: 'Parity', banner: false, note: '', width: 600, height: 400,
    nodes, edges: Object.fromEntries(edges.map((e) => [e.id, e])), order: Object.keys(nodes),
    layers: [{ id: 'base', name: 'Base', visible: true, locked: false }],
    theme: THEME, exportOptions: { ...DEFAULT_EXPORT, smartRoute: true, includeHeader: false, includeFooter: false },
  };

  // exactly the geometry the canvas draws (`Canvas.tsx`'s `geometry` useMemo)
  const canvas = connectorGeometry({
    edges, nodes, obstacles: Object.values(nodes), avoid: true, theme: THEME, jumps: false,
  });
  const canvasPoints = canvas.routed.get('pq').points;
  const canvasD = canvas.routed.get('pq').d;
  // sanity: the hand-placed bend actually shaped the route (more than a
  // straight two-point line from A to B), and it clears the obstacle sitting
  // on top of the waypoint leg
  assert.ok(canvasPoints.length > 2, 'the waypoint must have bent the route');
  const hitsM = canvasPoints.some((p) => p.x > 150 && p.x < 230 && p.y > 150 && p.y < 210);
  assert.ok(!hitsM, 'the canvas route itself must already clear the obstacle — sanity on the fixture');

  const svg = docToSvg(doc, { background: '#fff' });
  const m = new RegExp('<g data-edge-id="pq"><path d="([^"]+)"').exec(svg);
  assert.ok(m, 'no exported path for pq');
  assert.equal(m[1], canvasD, 'the exported path must be the canvas route, byte for byte');
});

test('a stationary connector that never comes near the moved shape is left exactly as it was', () => {
  const nodes = { P: node('P', 0, 0), Q: node('Q', 500, 0), M: node('M', 0, 900) };
  const edges = [edge('pq', 'P', 'Q')];
  const base = connectorGeometry(args(nodes, edges));
  const movedM = { ...nodes.M, x: 0, y: 950 }; // still nowhere near the pq route
  const moved = { ...nodes, M: movedM };
  const settled = { geometry: base, nodes, edges: Object.fromEntries(edges.map((e) => [e.id, e])) };
  const p = previewGeometry(settled, args(moved, edges));
  assert.equal(p, base, 'nothing changed, so the preview is the settled geometry itself');
});
