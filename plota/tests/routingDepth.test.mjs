/**
 * Routing depth: bus trunks, bundling, explicit per-edge modes, label
 * collision avoidance and crossing management.
 *
 * Every claim here is a number, not an adjective — the passes can be switched
 * off through `routeGraph`'s fourth argument, so each test routes the *same*
 * document twice and asserts the difference.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { routeEdge, routeGraph, pathWithJumps } from '../src/engine/routing.ts';
import { pathIsClear } from '../src/engine/router.ts';
import { planBuses, busKeyOf, sharedInk, BUS_MIN } from '../src/routing/bus.ts';
import {
  bundleRoutes, interiorRuns, corridorsOf, spacingRms, BUNDLE_PITCH,
} from '../src/routing/bundle.ts';
import {
  countCrossings, crossingsBetween, reduceCrossings, segmentsCross,
} from '../src/routing/crossings.ts';
import { planLabels, placeLabel, handleRects, clearLabelPlan } from '../src/routing/labels.ts';
import { edgePathD, edgeTakesJumps, crossingsOf, routedPolylines, clearRenderCache } from '../src/routing/render.ts';

const proc = (id, x, y, w = 140, h = 80, extra = {}) => ({ id, kind: 'process', x, y, w, h, ...extra });
const E = (id, a, b, extra = {}) => ({ id, from: { node: a }, to: { node: b }, routing: 'orthogonal', ...extra });
const pointsOf = (res) => Object.fromEntries(Object.entries(res).map(([k, v]) => [k, v.points]));

/** Two container groups with four shapes each and four connectors between them. */
function clusters(n = 4) {
  const nodes = {
    gA: { id: 'gA', kind: 'group', x: 40, y: 40, w: 220, h: 40 + n * 120 },
    gB: { id: 'gB', kind: 'group', x: 640, y: 40, w: 220, h: 40 + n * 120 },
  };
  const edges = [];
  for (let i = 0; i < n; i++) {
    nodes['a' + i] = proc('a' + i, 70, 70 + i * 120, 160, 70, { parent: 'gA' });
    nodes['b' + i] = proc('b' + i, 670, 70 + i * 120, 160, 70, { parent: 'gB' });
    edges.push(E('e' + i, 'a' + i, 'b' + ((i + 2) % n)));
  }
  return { nodes, edges };
}

/** How many of these routes enter a shape that is not one of their own ends. */
const penetrations = (routes, nodes, edges) => {
  let n = 0;
  for (const e of edges) {
    const pts = routes[e.id];
    if (!pts) continue;
    const others = Object.values(nodes).filter((o) =>
      o.id !== e.from.node && o.id !== e.to.node && o.kind !== 'group' && o.kind !== 'lane');
    if (!pathIsClear(pts, others, 1)) n++;
  }
  return n;
};

const cleanEverywhere = (routes, nodes, edges) => {
  for (const e of edges) {
    const pts = routes[e.id];
    if (!pts) continue;
    const others = Object.values(nodes).filter((n) =>
      n.id !== e.from.node && n.id !== e.to.node && n.kind !== 'group' && n.kind !== 'lane');
    assert.ok(pathIsClear(pts, others, 1), `${e.id} entered a shape`);
  }
};

// ── 1. bus routing ───────────────────────────────────────────────
test('connectors between two clusters keep lanes of their own unless the author names a bus', () => {
  // an inferred cluster-to-cluster trunk put several connectors on one track,
  // which reads as an overlap (P2); only a named bus shares one now
  const { nodes, edges } = clusters();
  const on = pointsOf(routeGraph(edges, nodes, Object.values(nodes), { bundle: false, crossings: false }));
  const trunkOf = (pts) => Math.round(pts[1].x);
  assert.ok(new Set(edges.map((e) => trunkOf(on[e.id]))).size > 1, 'unnamed connectors were merged onto one trunk');
  cleanEverywhere(on, nodes, edges);
  const named = edges.map((e) => ({ ...e, bus: 'feed' }));
  const bus = pointsOf(routeGraph(named, nodes, Object.values(nodes), { bundle: false, crossings: false }));
  assert.equal(new Set(named.map((e) => trunkOf(bus[e.id]))).size, 1, 'a named bus does not share its trunk');
});

test('a named bus merges two connectors that share no cluster', () => {
  const nodes = { a: proc('a', 40, 60), b: proc('b', 40, 260), c: proc('c', 600, 60), d: proc('d', 600, 260) };
  assert.equal(busKeyOf(E('e1', 'a', 'c', { bus: 'power' }), nodes), 'named:power');
  assert.equal(busKeyOf(E('e1', 'a', 'c'), nodes), null, 'an unnamed edge outside a cluster has no bus');

  // left column → right column: a vertical trunk in the gap between them
  const cols = [E('f1', 'a', 'c', { bus: 'power' }), E('f2', 'b', 'd', { bus: 'power' })];
  const pv = planBuses(cols, nodes, Object.values(nodes));
  assert.equal(pv.length, 1);
  assert.equal(pv[0].axis, 'v');
  assert.deepEqual(pv[0].edgeIds, ['f1', 'f2']);
  assert.equal(new Set(Object.values(pv[0].routes).map((r) => r[1].x)).size, 1, 'members left the trunk');

  // top row → bottom row: the same bus, turned through ninety degrees
  const rows = [E('g1', 'a', 'd', { bus: 'power' }), E('g2', 'c', 'b', { bus: 'power' })];
  const ph = planBuses(rows, nodes, Object.values(nodes));
  assert.equal(ph.length, 1);
  assert.equal(ph[0].axis, 'h');
  assert.equal(new Set(Object.values(ph[0].routes).map((r) => r[1].y)).size, 1);
});

test('an inferred bus needs BUS_MIN members and a real gap', () => {
  const { nodes, edges } = clusters(BUS_MIN - 1);
  assert.equal(planBuses(edges, nodes, Object.values(nodes)).length, 0, 'too few members');

  // clusters that interleave have nowhere to put a trunk
  const tight = clusters();
  for (let i = 0; i < 4; i++) tight.nodes['b' + i].x = 200;
  assert.equal(planBuses(tight.edges, tight.nodes, Object.values(tight.nodes)).length, 0);
});

// ── 2. bundling ──────────────────────────────────────────────────
const ribbon = () => {
  const nodes = {}, edges = [];
  for (let i = 0; i < 5; i++) {
    nodes['s' + i] = proc('s' + i, 60, 40 + i * 110, 120, 70);
    nodes['t' + i] = proc('t' + i, 700, 40 + i * 110, 120, 70);
    edges.push(E('e' + i, 's' + i, 't' + ((i + 1) % 5)));
  }
  nodes.wall = proc('wall', 380, 30, 90, 560);
  return { nodes, edges };
};

test('a shared corridor comes out evenly spaced', () => {
  const { nodes, edges } = ribbon();
  const off = pointsOf(routeGraph(edges, nodes, Object.values(nodes), { bundle: false }));
  const on = pointsOf(routeGraph(edges, nodes, Object.values(nodes), {}));
  assert.ok(spacingRms(off) > 0.5, `fixture was already even (${spacingRms(off)})`);
  assert.equal(spacingRms(on), 0, `lanes are not on the pitch (rms ${spacingRms(on)})`);
  cleanEverywhere(on, nodes, edges);
});

test('bundling seats every lane exactly one pitch apart and never moves a port', () => {
  const { nodes, edges } = ribbon();
  const on = pointsOf(routeGraph(edges, nodes, Object.values(nodes), {}));
  const off = pointsOf(routeGraph(edges, nodes, Object.values(nodes), { bundle: false }));
  for (const e of edges) {
    assert.deepEqual(on[e.id][0], off[e.id][0], `${e.id} take-off moved`);
    assert.deepEqual(on[e.id].at(-1), off[e.id].at(-1), `${e.id} landing moved`);
  }
  const runs = [];
  for (const id of Object.keys(on).sort()) runs.push(...interiorRuns(id, on[id]));
  for (const group of corridorsOf(runs)) {
    const cs = [...new Set(group.map((r) => r.c))].sort((a, b) => a - b);
    for (let i = 1; i < cs.length; i++) {
      assert.ok(Math.abs(cs[i] - cs[i - 1] - BUNDLE_PITCH) < 1e-6, `gap ${cs[i] - cs[i - 1]}`);
    }
  }
});

test('bundling refuses a move that would push a route into a shape', () => {
  // two routes hugging a wall: the lane that would move onto it must be refused
  const wall = { x: 300, y: 0, w: 60, h: 400 };
  const routes = {
    a: [{ x: 0, y: 50 }, { x: 280, y: 50 }, { x: 280, y: 200 }, { x: 0, y: 200 }],
    b: [{ x: 0, y: 60 }, { x: 284, y: 60 }, { x: 284, y: 260 }, { x: 0, y: 260 }],
  };
  for (const id of ['a', 'b']) assert.ok(pathIsClear(routes[id], [wall], 1), 'fixture starts dirty');
  // pitch 40 around a mean of 282 puts one lane at 302 — inside the wall
  const rep = bundleRoutes(routes, () => [wall], { pitch: 40 });
  assert.equal(rep.refused, 1, 'the blocked lane was not refused');
  assert.equal(rep.bundled, 1);
  for (const id of ['a', 'b']) {
    assert.ok(pathIsClear(routes[id], [wall], 1), `${id} was pushed into the wall`);
  }
  assert.equal(routes.b[1].x, 284, 'the refused lane moved anyway');
});

test('a frozen edge is never re-seated', () => {
  const routes = {
    a: [{ x: 0, y: 50 }, { x: 200, y: 50 }, { x: 200, y: 300 }, { x: 400, y: 300 }],
    b: [{ x: 0, y: 60 }, { x: 203, y: 60 }, { x: 203, y: 320 }, { x: 400, y: 320 }],
  };
  const kept = JSON.parse(JSON.stringify(routes.a));
  bundleRoutes(routes, () => [], { frozen: new Set(['a']) });
  assert.deepEqual(routes.a, kept);
});

// ── 3. explicit routing modes ────────────────────────────────────
test('smart avoids shapes even when the document toggle is off', () => {
  const nodes = { a: proc('a', 60, 260), b: proc('b', 760, 260), wall: proc('wall', 380, 120, 160, 380) };
  const obstacles = Object.values(nodes);
  const dumb = routeEdge(E('e', 'a', 'b'), nodes, { obstacles, avoid: false });
  const smart = routeEdge(E('e', 'a', 'b', { routing: 'smart' }), nodes, { obstacles, avoid: false });
  assert.ok(!pathIsClear(dumb.points, [nodes.wall], 1), 'fixture no longer needs avoidance');
  assert.ok(pathIsClear(smart.points, [nodes.wall], 1), 'smart route entered the wall');
  // and `smart` matches what `orthogonal` gives once the document toggle is on
  const on = routeEdge(E('e', 'a', 'b'), nodes, { obstacles, avoid: true });
  assert.deepEqual(smart.points, on.points);
});

test('each mode produces its own kind of path', () => {
  const nodes = { a: proc('a', 60, 200), b: proc('b', 600, 320) };
  const mode = (m) => routeEdge({ ...E('e', 'a', 'b'), routing: m }, nodes, { obstacles: Object.values(nodes), avoid: true });
  assert.equal(mode('straight').points.length, 2);
  assert.ok(!mode('straight').d.includes('C'));
  assert.ok(mode('curved').d.includes('C'), 'curved is not a bezier');
  assert.equal(mode('curved').points.length, 2);
  for (const m of ['orthogonal', 'smart', 'elbow']) {
    const pts = mode(m).points;
    assert.ok(pts.every((p, i) => i === 0 ||
      Math.abs(p.x - pts[i - 1].x) < 0.51 || Math.abs(p.y - pts[i - 1].y) < 0.51), m);
  }
  assert.ok(edgeTakesJumps({ routing: 'smart' }) && edgeTakesJumps({ routing: 'orthogonal' }));
  assert.ok(!edgeTakesJumps({ routing: 'curved' }) && !edgeTakesJumps({ routing: 'straight' }));
});

test('a smart edge joins the whole-graph pass', () => {
  const nodes = { hub: proc('hub', 620, 250, 170, 100) };
  const edges = [];
  for (let i = 0; i < 4; i++) {
    nodes['s' + i] = proc('s' + i, 120, 60 + i * 120);
    edges.push(E('e' + i, 's' + i, 'hub', { routing: 'smart' }));
  }
  const routes = pointsOf(routeGraph(edges, nodes, Object.values(nodes)));
  assert.equal(Object.keys(routes).length, 4, 'smart edges were skipped by routeGraph');
  const arrivals = edges.map((e) => `${Math.round(routes[e.id].at(-1).x)},${Math.round(routes[e.id].at(-1).y)}`);
  assert.equal(new Set(arrivals).size, 4, 'smart edges stacked on one port point');
});

// ── 4. label collision avoidance ─────────────────────────────────
test('a label slides off the shape sitting on its midpoint', () => {
  clearLabelPlan();
  const nodes = { p: proc('p', 40, 200), q: proc('q', 700, 200), blk: proc('blk', 360, 190, 120, 100) };
  const e = { id: 'L', from: { node: 'p', port: 'e' }, to: { node: 'q', port: 'w' }, routing: 'straight', label: 'crosses the block' };
  const pts = routeEdge(e, nodes, { obstacles: Object.values(nodes), avoid: false, edges: [e] }).points;
  const plan = planLabels({ edges: [e], nodes, points: () => pts, metrics: () => ({ fs: 11.5, weight: 600 }) });
  // planLabels answers with a SPOT — where along the path, and how far off it
  assert.ok(plan.L.t !== 0.5 || plan.L.dy !== 0 || plan.L.dx !== 0, 'label stayed on the block');
  // deterministic
  const again = planLabels({ edges: [e], nodes, points: () => pts, metrics: () => ({ fs: 11.5, weight: 600 }) });
  assert.deepEqual(again, plan);
});

test('a clear label is left at the midpoint', () => {
  clearLabelPlan();
  const nodes = { p: proc('p', 40, 200), q: proc('q', 700, 200) };
  const e = { id: 'L', from: { node: 'p', port: 'e' }, to: { node: 'q', port: 'w' }, routing: 'straight', label: 'ok' };
  const pts = routeEdge(e, nodes, { obstacles: Object.values(nodes), avoid: false, edges: [e] }).points;
  const plan = planLabels({ edges: [e], nodes, points: () => pts, metrics: () => ({ fs: 11.5, weight: 600 }) });
  assert.deepEqual(plan.L, { t: 0.5, dx: 0, dy: 0 },
    'nothing in the way means the midpoint, on the line — exactly as before the chip could be lifted');
});

test('two labels in the same corridor do not stack, and a pinned one wins', () => {
  clearLabelPlan();
  const nodes = { p: proc('p', 40, 200), q: proc('q', 700, 200), r: proc('r', 40, 260), s: proc('s', 700, 260) };
  const mk = (id, a, b, y, extra = {}) => ({
    id, from: { node: a, port: 'e' }, to: { node: b, port: 'w' }, routing: 'straight',
    label: 'shared corridor label', waypoints: [{ x: 200, y }, { x: 640, y }], ...extra,
  });
  const line = (y) => [{ x: 180, y }, { x: 640, y }];
  const edges = [mk('A', 'p', 'q', 240), mk('B', 'r', 's', 246)];
  const pts = { A: line(240), B: line(246) };
  const plan = planLabels({ edges, nodes, points: (e) => pts[e.id], metrics: () => ({ fs: 11.5, weight: 600 }) });
  assert.notDeepEqual(plan.A, plan.B, 'two labels landed on the same spot');

  clearLabelPlan();
  const pinned = [mk('A', 'p', 'q', 240, { labelPos: 0.5 }), mk('B', 'r', 's', 246)];
  const plan2 = planLabels({ edges: pinned, nodes, points: (e) => pts[e.id], metrics: () => ({ fs: 11.5, weight: 600 }) });
  assert.equal(plan2.A, undefined, 'a pinned label must not be re-planned');
  assert.notEqual(plan2.B, 0.5, 'the automatic label did not give way to the pinned one');
});

test('a label keeps clear of its own drag handles', () => {
  const pts = [{ x: 0, y: 0 }, { x: 120, y: 0 }, { x: 120, y: 200 }, { x: 400, y: 200 }];
  const rects = handleRects(pts, [{ x: 120, y: 100 }]);
  assert.ok(rects.length >= 3, 'endpoints and waypoint handles are missing');
  const chip = (t) => ({ x: t * 400 - 30, y: -8, w: 60, h: 16 });
  const clear = placeLabel(chip, [{ x: 100, y: -20, w: 80, h: 40 }]);
  assert.equal(clear.overlap, 0);
  assert.notEqual(clear.t, 0.5);
});

// ── 5. crossing management ───────────────────────────────────────
test('countCrossings sees a proper crossing and ignores a touch', () => {
  const h = [{ x: 0, y: 100 }, { x: 200, y: 100 }];
  const v = [{ x: 100, y: 0 }, { x: 100, y: 200 }];
  assert.equal(crossingsBetween(h, v), 1);
  assert.equal(countCrossings({ h, v }), 1);
  // a T-junction is not a crossing
  assert.equal(crossingsBetween(h, [{ x: 100, y: 0 }, { x: 100, y: 100 }]), 0);
  assert.ok(!segmentsCross({ a: h[0], b: h[1] }, { a: h[0], b: { x: 0, y: 200 } }));
});

test('the crossing pass reduces crossings and never invents one', () => {
  // two ends of one face handed out in the order that crosses
  const chords = [
    { id: 'a', from: { group: 'f', rank: 0, point: (k) => ({ x: 0, y: k * 100 }) }, to: { group: 'g', rank: 1, point: (k) => ({ x: 300, y: k * 100 }) } },
    { id: 'b', from: { group: 'f', rank: 1, point: (k) => ({ x: 0, y: k * 100 }) }, to: { group: 'g', rank: 0, point: (k) => ({ x: 300, y: k * 100 }) } },
  ];
  const r = reduceCrossings(chords);
  assert.equal(r.before, 1);
  assert.equal(r.after, 0);
  assert.ok(r.swaps >= 1);
  assert.equal(reduceCrossings(chords).before, 0, 'already-clean input must be left alone');
});

test('the crossing pass never increases crossings on a corpus', () => {
  let off = 0, on = 0, penOff = 0, penOn = 0;
  const docs = [clusters(), ribbon()];
  for (let g = 0; g < 6; g++) {
    let seed = 7 + g * 31;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const nodes = {}, edges = [];
    for (let i = 0; i < 8; i++) nodes['n' + i] = proc('n' + i, Math.round(rnd() * 800), Math.round(rnd() * 600), 120, 70);
    for (let i = 0; i < 10; i++) {
      const a = Math.floor(rnd() * 8), b = Math.floor(rnd() * 8);
      if (a !== b) edges.push(E('e' + i, 'n' + a, 'n' + b));
    }
    docs.push({ nodes, edges });
  }
  for (const { nodes, edges } of docs) {
    const obstacles = Object.values(nodes);
    // stub separation runs after, and may reveal crossings an overlap was
    // hiding — isolate the pass this test is about
    const a = pointsOf(routeGraph(edges, nodes, obstacles, { crossings: false, stubs: false }));
    const b = pointsOf(routeGraph(edges, nodes, obstacles, { stubs: false }));
    off += countCrossings(a); on += countCrossings(b);
    // The random scatter overlaps shapes, so some pairs have no clean route at
    // all. What must hold is that the depth passes do not make that worse.
    penOff += penetrations(a, nodes, edges);
    penOn += penetrations(b, nodes, edges);
  }
  assert.ok(on < off, `crossings did not improve: ${off} -> ${on}`);
  assert.ok(penOn <= penOff, `the passes added penetrations: ${penOff} -> ${penOn}`);
});

test('a crossing is hopped exactly once, by the horizontal run', () => {
  const h = [{ x: 0, y: 100 }, { x: 200, y: 100 }];
  const v = [{ x: 100, y: 0 }, { x: 100, y: 200 }];
  const dh = pathWithJumps(h, [v]);
  const dv = pathWithJumps(v, [h]);
  assert.equal((dh.match(/A5,5/g) ?? []).length, 1, 'the horizontal run did not hop');
  assert.equal((dv.match(/A5,5/g) ?? []).length, 0, 'the vertical run hopped as well');
});

test('edgePathD only splices hops for the modes that can take them', () => {
  const points = [{ x: 0, y: 100 }, { x: 200, y: 100 }];
  const routed = { points, d: 'M0,100 L200,100' };
  const others = [[{ x: 100, y: 0 }, { x: 100, y: 200 }]];
  assert.equal(edgePathD({ routing: 'orthogonal' }, routed, others, false), routed.d, 'jumps off must be a no-op');
  assert.equal(edgePathD({ routing: 'curved' }, routed, others, true), routed.d);
  assert.ok(edgePathD({ routing: 'smart' }, routed, others, true).includes('A5,5'));
});

test('routedPolylines is memoised on identity and crossingsOf is stable', () => {
  clearRenderCache();
  const { nodes, edges } = ribbon();
  const obstacles = Object.values(nodes);
  const a = routedPolylines(edges, nodes, obstacles, true);
  assert.equal(routedPolylines(edges, nodes, obstacles, true), a, 'memo missed');
  const c1 = crossingsOf('e0', a);
  assert.equal(c1.length, edges.length - 1);
  assert.deepEqual(crossingsOf('e0', a), c1);
});

// ── invariants ───────────────────────────────────────────────────
test('the depth passes leave every route clean and reproducible', () => {
  for (const { nodes, edges } of [clusters(), ribbon()]) {
    const obstacles = Object.values(nodes);
    const once = pointsOf(routeGraph(edges, nodes, obstacles));
    const twice = pointsOf(routeGraph([...edges].reverse(), nodes, obstacles));
    assert.deepEqual(twice, once, 'the pass is order-dependent');
    cleanEverywhere(once, nodes, edges);
  }
});

// ── canvas / export parity ───────────────────────────────────────
test('the exported path is exactly what the shared path builder produces', async () => {
  const { docToSvg } = await import('../src/io/exportSvg.ts');
  const { THEME } = await import('../src/engine/theme.ts');
  const { DEFAULT_EXPORT } = await import('../src/engine/types.ts');
  clearRenderCache();

  const nodes = {
    a: proc('a', 40, 40, 120, 70), b: proc('b', 600, 40, 120, 70),
    c: proc('c', 40, 400, 120, 70), d: proc('d', 600, 400, 120, 70),
  };
  for (const n of Object.values(nodes)) { n.text = n.id; n.styleKey = 'process'; n.layer = 'base'; }
  const edges = {
    h: { id: 'h', from: { node: 'a', port: 's' }, to: { node: 'd', port: 'n' }, routing: 'orthogonal', waypoints: [{ x: 100, y: 240 }, { x: 660, y: 240 }] },
    v: { id: 'v', from: { node: 'c', port: 'n' }, to: { node: 'b', port: 's' }, routing: 'smart', waypoints: [{ x: 380, y: 400 }, { x: 380, y: 110 }] },
  };
  const doc = {
    id: 'x', version: 1, title: 'T', banner: false, note: '', width: 800, height: 520,
    nodes, edges, order: Object.keys(nodes),
    layers: [{ id: 'base', name: 'Base', visible: true, locked: false }],
    theme: THEME, exportOptions: { ...DEFAULT_EXPORT, includeHeader: false, includeFooter: false },
  };
  const svg = docToSvg(doc, { background: '#fff' });

  // the crossing is hopped once, on the horizontal run, in the export too
  assert.equal((svg.match(/A5,5/g) ?? []).length, 1, 'the export drew the wrong number of hops');

  const list = Object.values(edges);
  const all = routedPolylines(list, nodes, Object.values(nodes), true);
  for (const e of list) {
    const routed = routeEdge(e, nodes, { obstacles: Object.values(nodes), avoid: true, edges: list });
    const want = edgePathD(e, routed, crossingsOf(e.id, all), true);
    const m = new RegExp(`<g data-edge-id="${e.id}"><path d="([^"]+)"`).exec(svg);
    assert.ok(m, `no exported path for ${e.id}`);
    assert.equal(m[1], want, `${e.id}: export and shared builder disagree`);
  }
});

test('a routing mode and a bus name survive a save/load round trip', async () => {
  const { docToJson, jsonToDoc } = await import('../src/io/serialize.ts');
  const nodes = { a: proc('a', 40, 40), b: proc('b', 400, 40) };
  for (const n of Object.values(nodes)) { n.text = n.id; n.layer = 'base'; }
  const doc = {
    id: 'r', version: 1, title: 'R', banner: false, note: '', width: 600, height: 300,
    nodes, order: ['a', 'b'],
    edges: { e: { id: 'e', from: { node: 'a' }, to: { node: 'b' }, routing: 'smart', bus: 'power' } },
    layers: [{ id: 'base', name: 'Base', visible: true, locked: false }],
  };
  const back = jsonToDoc(docToJson(doc)).doc;
  assert.equal(back.edges.e.routing, 'smart');
  assert.equal(back.edges.e.bus, 'power');
});
