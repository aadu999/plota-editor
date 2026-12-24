import assert from 'node:assert/strict';
import test from 'node:test';
import {
  runLayout, layered, tree, force, radial, circular, grid, orthogonal,
  swimlane, timeline, forestOf, assignRanks, findBackEdges, bilayerCrossings,
  circularCrossings, prng, chooseAlgorithm, classify, DEFAULT_SPACING,
} from '../src/layout/index.ts';

const N = (id, x, y, w = 120, h = 56, extra = {}) => ({ id, x, y, w, h, ...extra });
const E = (from, to) => ({ id: `${from}>${to}`, from, to });
const SP = { ...DEFAULT_SPACING };
const base = (nodes, edges) => ({ nodes, edges, spacing: SP, originX: 0, originY: 0 });

const chain = (n) => {
  const nodes = [];
  const edges = [];
  for (let i = 0; i < n; i++) nodes.push(N(`n${i}`, i * 7, i * 3));
  for (let i = 1; i < n; i++) edges.push(E(`n${i - 1}`, `n${i}`));
  return { nodes, edges };
};

const overlapping = (places) => {
  for (let i = 0; i < places.length; i++) {
    for (let j = i + 1; j < places.length; j++) {
      const a = places[i];
      const b = places[j];
      if (a.x < b.x + b.w - 1 && a.x + a.w > b.x + 1 && a.y < b.y + b.h - 1 && a.y + a.h > b.y + 1) {
        return [a.id, b.id];
      }
    }
  }
  return null;
};

// ───────────────────────────────────────────── phases of the layered layout

test('back edges are found, not guessed, and ranking survives a cycle', () => {
  const ids = ['a', 'b', 'c'];
  const edges = [E('a', 'b'), E('b', 'c'), E('c', 'a')];
  const back = findBackEdges(ids, edges);
  assert.equal(back.size, 1);
  assert.ok(back.has('c a'));

  const acyclic = edges.map((e) => (back.has(`${e.from} ${e.to}`) ? { from: e.to, to: e.from } : e));
  const rank = assignRanks(ids, acyclic);
  assert.equal(rank.get('a'), 0);
  assert.equal(rank.get('b'), 1);
  assert.equal(rank.get('c'), 2);
});

test('ranking is tightened, so a shortcut edge does not strand its source', () => {
  // a -> b -> c -> d and a -> d: longest path puts d at 3; a must stay at 0
  const ids = ['a', 'b', 'c', 'd'];
  const rank = assignRanks(ids, [
    { from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'c', to: 'd' }, { from: 'a', to: 'd' },
  ]);
  assert.deepEqual([...ids].map((i) => rank.get(i)), [0, 1, 2, 3]);
});

test('bilayer crossing count matches a hand-counted example', () => {
  // two parallel edges cross exactly once when the lower ends are swapped
  assert.equal(bilayerCrossings(['a', 'b'], ['x', 'y'], [['a', 'y'], ['b', 'x']]), 1);
  assert.equal(bilayerCrossings(['a', 'b'], ['x', 'y'], [['a', 'x'], ['b', 'y']]), 0);
  // three-way full crossing: every pair inverted
  assert.equal(
    bilayerCrossings(['a', 'b', 'c'], ['x', 'y', 'z'], [['a', 'z'], ['b', 'y'], ['c', 'x']]),
    3,
  );
});

test('layered ordering actually removes crossings a naive placement leaves', () => {
  // declaration order is deliberately the crossing one
  const nodes = [N('a', 0, 0), N('b', 0, 0), N('x', 0, 0), N('y', 0, 0)];
  const edges = [E('a', 'y'), E('b', 'x')];
  const out = layered({ ...base(nodes, edges), direction: 'down' });
  const at = Object.fromEntries(out.placements.map((p) => [p.id, p]));
  // a sits over y and b over x, so the two edges no longer cross
  assert.equal(Math.sign(at.a.x - at.b.x), Math.sign(at.y.x - at.x.x));
});

test('layered keeps every rank separated and never overlaps a shape', () => {
  const g = chain(9);
  g.edges.push(E('n0', 'n5'), E('n2', 'n7'));
  const out = layered({ ...base(g.nodes, g.edges), direction: 'down' });
  assert.equal(out.placements.length, 9);
  assert.equal(overlapping(out.placements), null);
  for (const e of g.edges) {
    if (e.from === 'n0' && e.to === 'n5') continue;
    assert.ok(out.rank[e.to] > out.rank[e.from], `${e.from} -> ${e.to} runs backwards`);
  }
});

test('every direction is honoured and is a real transform, not a relabel', () => {
  const g = chain(4);
  const down = layered({ ...base(g.nodes, g.edges), direction: 'down' });
  const right = layered({ ...base(g.nodes, g.edges), direction: 'right' });
  const up = layered({ ...base(g.nodes, g.edges), direction: 'up' });
  const at = (o, id) => o.placements.find((p) => p.id === id);
  assert.ok(at(down, 'n3').y > at(down, 'n0').y);
  assert.ok(Math.abs(at(down, 'n3').x - at(down, 'n0').x) < 2);
  assert.ok(at(right, 'n3').x > at(right, 'n0').x);
  assert.ok(at(up, 'n3').y < at(up, 'n0').y);
});

// ───────────────────────────────────────────── the other algorithms

test('tree centres a parent over its children and never overlaps siblings', () => {
  const nodes = [N('r', 0, 0), N('a', 0, 0), N('b', 0, 0), N('c', 0, 0)];
  const edges = [E('r', 'a'), E('r', 'b'), E('r', 'c')];
  const out = tree({ ...base(nodes, edges), direction: 'down' });
  const at = Object.fromEntries(out.placements.map((p) => [p.id, p]));
  const mid = (p) => p.x + p.w / 2;
  assert.equal(overlapping(out.placements), null);
  assert.ok(Math.abs(mid(at.r) - (mid(at.a) + mid(at.c)) / 2) < 2, 'root is not centred');
  assert.ok(at.a.y > at.r.y);
});

test('forestOf turns a cyclic graph into a real forest, each node claimed once', () => {
  const nodes = ['a', 'b', 'c', 'd'].map((id) => N(id, 0, 0));
  const edges = [E('a', 'b'), E('b', 'c'), E('c', 'a'), E('a', 'd')];
  const f = forestOf(nodes, edges);
  const claimed = [...f.kids.values()].flat();
  assert.equal(new Set(claimed).size, claimed.length, 'a node was claimed twice');
  assert.equal(claimed.length + f.roots.length, 4);
});

test('force is deterministic for a seed and separates every box', () => {
  const g = chain(12);
  g.edges.push(E('n0', 'n6'), E('n3', 'n9'), E('n11', 'n1'));
  const a = force({ ...base(g.nodes, g.edges), seed: 42 });
  const b = force({ ...base(g.nodes, g.edges), seed: 42 });
  const c = force({ ...base(g.nodes, g.edges), seed: 7 });
  assert.deepEqual(a.placements, b.placements, 'same seed gave a different layout');
  assert.notDeepEqual(a.placements, c.placements, 'a different seed gave the same layout');
  assert.equal(overlapping(a.placements), null);
});

test('the seeded prng is stable and stays in range', () => {
  const r = prng(1);
  const first = [r(), r(), r()];
  const again = prng(1);
  assert.deepEqual([again(), again(), again()], first);
  for (const v of first) assert.ok(v >= 0 && v < 1);
});

test('radial puts the hub in the middle and everything else on rings', () => {
  const nodes = [N('hub', 0, 0), ...Array.from({ length: 8 }, (_, i) => N(`s${i}`, 0, 0))];
  const edges = nodes.slice(1).map((n) => E('hub', n.id));
  const out = radial(base(nodes, edges));
  assert.equal(out.focus, 'hub');
  assert.equal(out.rank.hub, 0);
  const hub = out.placements.find((p) => p.id === 'hub');
  const radii = out.placements.filter((p) => p.id !== 'hub')
    .map((p) => Math.hypot(p.x - hub.x, p.y - hub.y));
  const spread = Math.max(...radii) - Math.min(...radii);
  assert.ok(spread < 60, `ring is not a ring, spread ${spread}`);
  assert.equal(overlapping(out.placements), null);
});

test('circular reduces chord crossings from the seed order', () => {
  const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
  const nodes = ids.map((id) => N(id, 0, 0, 90, 44));
  // a ring plus two chords, declared in a crossing order
  const edges = [E('a', 'd'), E('b', 'e'), E('c', 'f'), E('a', 'b'), E('c', 'd'), E('e', 'f')];
  const out = circular(base(nodes, edges));
  assert.equal(out.order.length, 6);
  assert.ok(circularCrossings(out.order, edges) <= circularCrossings(ids, edges));
  assert.equal(overlapping(out.placements), null);
});

test('circularCrossings counts a known crossing pair', () => {
  assert.equal(circularCrossings(['a', 'b', 'c', 'd'], [E('a', 'c'), E('b', 'd')]), 1);
  assert.equal(circularCrossings(['a', 'b', 'c', 'd'], [E('a', 'b'), E('c', 'd')]), 0);
});

test('grid packs loose shapes into rows with no overlap', () => {
  const nodes = Array.from({ length: 11 }, (_, i) => N(`g${i}`, i * 13, i * 5));
  const out = grid(base(nodes, []));
  assert.equal(out.placements.length, 11);
  assert.equal(overlapping(out.placements), null);
  assert.ok(new Set(out.placements.map((p) => p.y)).size > 1, 'everything landed on one row');
});

test('orthogonal snaps to a lattice and straightens a chain', () => {
  const g = chain(5);
  const out = orthogonal({ ...base(g.nodes, g.edges), direction: 'down', pitch: 20 });
  const xs = new Set(out.placements.map((p) => p.x + p.w / 2));
  assert.equal(xs.size, 1, 'a straight chain should share one centre line');
  assert.equal(overlapping(out.placements), null);
});

test('swimlane keeps every shape inside its own lane', () => {
  const nodes = [
    N('p1', 0, 0), N('p2', 0, 0), N('q1', 0, 0), N('q2', 0, 0),
  ];
  const edges = [E('p1', 'q1'), E('q1', 'p2'), E('p2', 'q2')];
  const out = swimlane({
    ...base(nodes, edges),
    lanes: [{ id: 'L1', members: ['p1', 'p2'] }, { id: 'L2', members: ['q1', 'q2'] }],
    direction: 'right',
  });
  const at = Object.fromEntries(out.placements.map((p) => [p.id, p]));
  const frames = Object.fromEntries(out.laneRects.map((p) => [p.id, p]));
  const inside = (c, f) => c.x >= f.x - 1 && c.y >= f.y - 1 &&
    c.x + c.w <= f.x + f.w + 1 && c.y + c.h <= f.y + f.h + 1;
  assert.ok(inside(at.p1, frames.L1) && inside(at.p2, frames.L1));
  assert.ok(inside(at.q1, frames.L2) && inside(at.q2, frames.L2));
  // and the flow still advances left to right
  assert.ok(at.q1.x > at.p1.x && at.p2.x > at.q1.x);
});

test('timeline puts everything on one band in flow order', () => {
  const g = chain(5);
  const out = timeline({ ...base(g.nodes, g.edges), direction: 'right' });
  const ys = new Set(out.placements.map((p) => p.y));
  assert.equal(ys.size, 1);
  const xs = out.placements.map((p) => p.x);
  assert.deepEqual(xs, [...xs].sort((a, b) => a - b));
});

// ───────────────────────────────────────────── the classifier

test('the classifier reads the shape of the graph', () => {
  const treeG = {
    nodes: ['r', 'a', 'b', 'c'].map((id) => N(id, 0, 0)),
    edges: [E('r', 'a'), E('r', 'b'), E('a', 'c')],
  };
  assert.equal(chooseAlgorithm(treeG).algorithm, 'tree');

  const ring = {
    nodes: Array.from({ length: 5 }, (_, i) => N(`r${i}`, 0, 0)),
    edges: Array.from({ length: 5 }, (_, i) => E(`r${i}`, `r${(i + 1) % 5}`)),
  };
  assert.equal(chooseAlgorithm(ring).algorithm, 'circular');
  assert.equal(classify(ring).ring, true);

  const star = {
    nodes: [N('hub', 0, 0), ...Array.from({ length: 9 }, (_, i) => N(`s${i}`, 0, 0))],
    edges: Array.from({ length: 9 }, (_, i) => E('hub', `s${i}`)),
  };
  assert.equal(chooseAlgorithm(star).algorithm, 'radial');

  const loose = { nodes: Array.from({ length: 6 }, (_, i) => N(`l${i}`, 0, 0)), edges: [] };
  assert.equal(chooseAlgorithm(loose).algorithm, 'grid');

  const dag = {
    nodes: ['a', 'b', 'c', 'd'].map((id) => N(id, 0, 0)),
    edges: [E('a', 'b'), E('a', 'c'), E('b', 'd'), E('c', 'd')],
  };
  assert.equal(chooseAlgorithm(dag).algorithm, 'layered');

  const lanes = {
    nodes: [
      N('L1', 0, 0, 400, 120, { container: true, kind: 'lane' }),
      N('L2', 0, 130, 400, 120, { container: true, kind: 'lane' }),
      N('a', 0, 0, 90, 40, { parent: 'L1' }), N('b', 0, 0, 90, 40, { parent: 'L2' }),
    ],
    edges: [E('a', 'b')],
  };
  assert.equal(chooseAlgorithm(lanes).algorithm, 'swimlane');
});

test('the classifier always explains itself', () => {
  const g = chain(4);
  const c = chooseAlgorithm(g);
  assert.ok(c.why.length > 4);
  assert.ok(['down', 'up', 'left', 'right'].includes(c.direction));
});

// ───────────────────────────────────────────── the whole run

test('a full run is deterministic and reports its own quality', () => {
  const g = chain(10);
  g.edges.push(E('n0', 'n4'), E('n2', 'n8'), E('n9', 'n3'));
  const a = runLayout(g, {});
  const b = runLayout(g, {});
  assert.deepEqual(a.positions, b.positions);
  assert.equal(a.positions.length, 10);
  assert.ok(a.after.score >= a.before.score, 'the run made the diagram worse');
  assert.ok(a.elapsedMs >= 0);
  assert.deepEqual(a.violations, []);
});

test('every named algorithm runs on the same graph and places every shape', () => {
  const g = chain(8);
  g.edges.push(E('n0', 'n5'));
  for (const algorithm of
    ['layered', 'tree', 'force', 'radial', 'circular', 'grid', 'orthogonal', 'swimlane', 'timeline']) {
    const r = runLayout(g, { algorithm });
    assert.equal(r.positions.length, 8, `${algorithm} dropped a shape`);
    assert.equal(overlapping(r.positions), null, `${algorithm} left an overlap`);
    for (const p of r.positions) {
      assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y), `${algorithm} produced NaN`);
    }
  }
});

test('an empty graph and a single shape are not special cases that throw', () => {
  assert.deepEqual(runLayout({ nodes: [], edges: [] }).positions, []);
  const one = runLayout({ nodes: [N('solo', 10, 10)], edges: [] });
  assert.equal(one.positions.length, 1);
});
