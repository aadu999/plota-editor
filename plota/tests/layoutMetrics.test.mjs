import assert from 'node:assert/strict';
import test from 'node:test';
import {
  measure, metricLines, countCrossings, countBends, countOverlaps,
  alignmentScore, spacingConsistency, containerViolations, segmentsCross, runLayout,
} from '../src/layout/index.ts';

const N = (id, x, y, w = 120, h = 56, extra = {}) => ({ id, x, y, w, h, ...extra });
const E = (from, to) => ({ id: `${from}>${to}`, from, to });
const boxMap = (list) => new Map(list.map((b) => [b.id, b]));

test('segmentsCross is a proper crossing test, not a bounding-box guess', () => {
  assert.equal(segmentsCross(0, 0, 10, 10, 0, 10, 10, 0), true);
  assert.equal(segmentsCross(0, 0, 10, 0, 0, 5, 10, 5), false, 'parallel lines do not cross');
  assert.equal(segmentsCross(0, 0, 10, 10, 10, 10, 20, 0), false, 'touching at an end is not a crossing');
});

test('countCrossings finds the X and ignores edges that share a shape', () => {
  const boxes = boxMap([
    { id: 'a', x: 0, y: 0, w: 40, h: 40 },
    { id: 'b', x: 200, y: 0, w: 40, h: 40 },
    { id: 'c', x: 0, y: 200, w: 40, h: 40 },
    { id: 'd', x: 200, y: 200, w: 40, h: 40 },
  ]);
  assert.equal(countCrossings(boxes, [E('a', 'd'), E('b', 'c')]), 1);
  assert.equal(countCrossings(boxes, [E('a', 'c'), E('b', 'd')]), 0);
  // a fan out of one shape is not a crossing however it is drawn
  assert.equal(countCrossings(boxes, [E('a', 'd'), E('a', 'c')]), 0);
});

test('countBends charges nothing for an aligned edge and double for a backward one', () => {
  const boxes = boxMap([
    { id: 'a', x: 0, y: 0, w: 40, h: 40 },
    { id: 'b', x: 0, y: 200, w: 40, h: 40 },
    { id: 'c', x: 300, y: 400, w: 40, h: 40 },
  ]);
  assert.equal(countBends(boxes, [E('a', 'b')], 'y'), 0, 'a straight run needs no bend');
  assert.equal(countBends(boxes, [E('b', 'c')], 'y'), 1, 'a forward dogleg needs one');
  assert.equal(countBends(boxes, [E('c', 'b')], 'y'), 2, 'a backward edge needs a detour');
});

test('countOverlaps measures pairs and area, and ignores a hairline touch', () => {
  const one = countOverlaps([
    { id: 'a', x: 0, y: 0, w: 100, h: 100 },
    { id: 'b', x: 50, y: 50, w: 100, h: 100 },
  ]);
  assert.equal(one.pairs, 1);
  assert.equal(one.area, 2500);
  const none = countOverlaps([
    { id: 'a', x: 0, y: 0, w: 100, h: 100 },
    { id: 'b', x: 100, y: 0, w: 100, h: 100 },
  ]);
  assert.equal(none.pairs, 0);
});

test('alignmentScore is 1 for a tidy row and low for a scatter', () => {
  const row = [
    { id: 'a', x: 0, y: 0, w: 80, h: 40 },
    { id: 'b', x: 120, y: 0, w: 80, h: 40 },
    { id: 'c', x: 240, y: 0, w: 80, h: 40 },
  ];
  assert.equal(alignmentScore(row), 1);
  const scatter = [
    { id: 'a', x: 0, y: 0, w: 80, h: 40 },
    { id: 'b', x: 137, y: 61, w: 80, h: 40 },
    { id: 'c', x: 299, y: 213, w: 80, h: 40 },
  ];
  assert.ok(alignmentScore(scatter) < 0.5, 'a scatter should not read as aligned');
});

test('spacingConsistency is 1 for even gaps and drops when they vary', () => {
  const even = [0, 200, 400, 600].map((x, i) => ({ id: `e${i}`, x, y: 0, w: 100, h: 40 }));
  assert.equal(spacingConsistency(even), 1);
  const uneven = [0, 130, 400, 410].map((x, i) => ({ id: `u${i}`, x, y: 0, w: 100, h: 40 }));
  assert.ok(spacingConsistency(uneven) < 0.9);
});

test('containerViolations counts escapees and overlapping frames', () => {
  const nodes = [
    N('frame', 0, 0, 200, 200, { container: true }),
    N('in', 20, 20, 60, 40, { parent: 'frame' }),
    N('out', 400, 20, 60, 40, { parent: 'frame' }),
  ];
  assert.equal(containerViolations(nodes, boxMap(nodes.map((n) => ({ ...n })))), 1);

  const frames = [
    N('f1', 0, 0, 200, 200, { container: true }),
    N('f2', 100, 100, 200, 200, { container: true }),
  ];
  assert.equal(containerViolations(frames, boxMap(frames.map((n) => ({ ...n })))), 1);
});

test('measure rolls everything up into a 0..100 score and reports every field', () => {
  const nodes = [N('a', 0, 0), N('b', 30, 20)];
  const m = measure({ nodes, edges: [E('a', 'b')] });
  for (const key of [
    'crossings', 'bends', 'totalEdgeLength', 'meanEdgeLength', 'overlaps', 'overlapArea',
    'alignmentScore', 'spacingConsistency', 'containerViolations', 'aspect', 'compactness',
    'area', 'edgeOcclusions', 'pageFit', 'score',
  ]) {
    assert.ok(key in m, `missing metric ${key}`);
    assert.ok(Number.isFinite(m[key]), `${key} is not a number`);
  }
  assert.ok(m.score >= 0 && m.score <= 100);
  assert.equal(metricLines(m).length, 12);
});

test('measure accepts an override placement without touching the nodes', () => {
  const nodes = [N('a', 0, 0), N('b', 10, 10)];
  const moved = measure({
    nodes,
    edges: [],
    positions: [{ id: 'b', x: 400, y: 400, w: 120, h: 56 }],
  });
  assert.equal(moved.overlaps, 0);
  assert.equal(nodes[1].x, 10);
});

// ───────────────────────────────────────────── the engine optimises these

const messyDag = (n, seed = 3) => {
  let s = seed;
  const rnd = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
  const nodes = [];
  const edges = [];
  for (let i = 0; i < n; i++) nodes.push(N(`n${i}`, Math.round(rnd() * 1400), Math.round(rnd() * 900)));
  for (let i = 1; i < n; i++) {
    edges.push(E(`n${Math.floor(rnd() * i)}`, `n${i}`));
    if (i % 4 === 0) edges.push(E(`n${Math.floor(rnd() * i)}`, `n${i}`));
  }
  return { nodes, edges };
};

test('a messy diagram measurably improves: fewer crossings, no overlaps, better score', () => {
  for (const size of [12, 24, 40]) {
    const g = messyDag(size);
    const r = runLayout(g, {});
    assert.ok(r.after.score > r.before.score,
      `${size} nodes: score ${r.before.score} -> ${r.after.score}`);
    assert.ok(r.after.crossings < r.before.crossings,
      `${size} nodes: crossings ${r.before.crossings} -> ${r.after.crossings}`);
    assert.equal(r.after.overlaps, 0, `${size} nodes: still overlapping`);
    assert.ok(r.after.alignmentScore >= r.before.alignmentScore);
  }
});

test('the run reports the same numbers a fresh measurement gives', () => {
  const g = messyDag(20);
  const r = runLayout(g, {});
  const again = measure({
    nodes: g.nodes, edges: g.edges, positions: r.positions, axis: r.hints.rankAxis,
  });
  assert.deepEqual(again, r.after);
});

test('an already-clean diagram is not made worse', () => {
  const nodes = [N('a', 400, 100), N('b', 260, 240), N('c', 540, 240), N('d', 400, 380)];
  const edges = [E('a', 'b'), E('a', 'c'), E('b', 'd'), E('c', 'd')];
  const r = runLayout({ nodes, edges }, {});
  assert.ok(r.after.score >= r.before.score - 0.1,
    `clean diagram went ${r.before.score} -> ${r.after.score}`);
  assert.equal(r.after.crossings, 0);
});
