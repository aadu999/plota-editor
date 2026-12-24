import assert from 'node:assert/strict';
import test from 'node:test';
import {
  runLayout, refine, separateBoxes, inferIntent, clusterBy, modalGap, DEFAULT_SPACING,
} from '../src/layout/index.ts';

const N = (id, x, y, w = 120, h = 56, extra = {}) => ({ id, x, y, w, h, ...extra });
const E = (from, to) => ({ id: `${from}>${to}`, from, to });
const at = (r, id) => r.positions.find((p) => p.id === id);
const cx = (p) => p.x + p.w / 2;
const cy = (p) => p.y + p.h / 2;

const chain = (n) => {
  const nodes = [];
  const edges = [];
  for (let i = 0; i < n; i++) nodes.push(N(`n${i}`, 100 + i * 5, 100 + i * 5));
  for (let i = 1; i < n; i++) edges.push(E(`n${i - 1}`, `n${i}`));
  return { nodes, edges };
};

// ───────────────────────────────────────────── hard constraints

test('a locked shape is never moved, and the rest is tidied around it', () => {
  const g = chain(6);
  g.nodes[3].locked = true;
  const pinnedBefore = { x: g.nodes[3].x, y: g.nodes[3].y };
  const r = runLayout(g, {});
  const p = at(r, 'n3');
  assert.equal(p.x, pinnedBefore.x);
  assert.equal(p.y, pinnedBefore.y);
  assert.deepEqual(r.violations, []);
  assert.ok(r.moved >= 3, 'nothing else moved, so nothing was tidied');
});

test('respectLocks:false lets the engine move a locked shape', () => {
  const g = chain(6);
  g.nodes[3].locked = true;
  const r = runLayout(g, { respectLocks: false });
  const p = at(r, 'n3');
  assert.notEqual(`${p.x},${p.y}`, `${g.nodes[3].x},${g.nodes[3].y}`);
});

test('an explicit pin holds a shape in place', () => {
  const g = chain(5);
  const r = runLayout(g, { constraints: [{ type: 'pin', id: 'n0' }] });
  assert.equal(at(r, 'n0').x, g.nodes[0].x);
  assert.equal(at(r, 'n0').y, g.nodes[0].y);
});

test('leftOf and above are satisfied, and reported when they cannot be', () => {
  const nodes = [N('a', 400, 0), N('b', 0, 0), N('c', 0, 300)];
  const g = { nodes, edges: [E('a', 'b'), E('b', 'c')] };
  const r = runLayout(g, {
    algorithm: 'grid',
    constraints: [{ type: 'leftOf', a: 'a', b: 'b' }, { type: 'above', a: 'b', b: 'c' }],
  });
  const a = at(r, 'a');
  const b = at(r, 'b');
  const c = at(r, 'c');
  assert.ok(a.x + a.w <= b.x + 1, `a is not left of b (${a.x + a.w} vs ${b.x})`);
  assert.ok(b.y + b.h <= c.y + 1, 'b is not above c');
  assert.deepEqual(r.violations, []);
});

test('an impossible pair of hard constraints is reported, not silently dropped', () => {
  const nodes = [N('a', 0, 0), N('b', 200, 0)];
  const r = runLayout({ nodes, edges: [] }, {
    algorithm: 'grid',
    constraints: [
      { type: 'pin', id: 'a' }, { type: 'pin', id: 'b' },
      { type: 'leftOf', a: 'b', b: 'a' },
    ],
  });
  assert.ok(r.violations.some((v) => v.includes('left of')), r.violations.join('; '));
});

test('hard alignRow / alignColumn land exactly on one line', () => {
  const nodes = [N('a', 0, 0), N('b', 300, 40, 90, 70), N('c', 600, 90)];
  const r = runLayout({ nodes, edges: [] }, {
    algorithm: 'grid',
    constraints: [{ type: 'alignRow', ids: ['a', 'b', 'c'] }],
  });
  const ys = ['a', 'b', 'c'].map((id) => cy(at(r, id)));
  assert.ok(Math.max(...ys) - Math.min(...ys) <= 1.5, `rows differ by ${Math.max(...ys) - Math.min(...ys)}`);
  assert.deepEqual(r.violations, []);
});

test('a child never escapes its container, even when the constraint fights the algorithm', () => {
  const nodes = [
    N('box', 0, 0, 400, 300, { container: true, kind: 'group' }),
    N('a', 20, 40, 100, 50, { parent: 'box' }),
    N('b', 200, 40, 100, 50, { parent: 'box' }),
    N('far', 900, 900),
  ];
  const r = runLayout({ nodes, edges: [E('a', 'b'), E('b', 'far')] }, {});
  const frame = at(r, 'box');
  for (const id of ['a', 'b']) {
    const c = at(r, id);
    assert.ok(c.x >= frame.x - 1 && c.y >= frame.y - 1 &&
      c.x + c.w <= frame.x + frame.w + 1 && c.y + c.h <= frame.y + frame.h + 1,
    `${id} escaped its container`);
  }
  assert.deepEqual(r.violations, []);
});

// ───────────────────────────────────────────── soft preferences

test('separateBoxes clears overlaps and leaves frozen boxes alone', () => {
  const list = [
    { id: 'a', x: 0, y: 0, w: 100, h: 50 },
    { id: 'b', x: 20, y: 10, w: 100, h: 50 },
    { id: 'c', x: 40, y: 20, w: 100, h: 50 },
  ];
  separateBoxes(list, new Set(['a']), 10);
  assert.equal(list[0].x, 0);
  assert.equal(list[0].y, 0);
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const p = list[i];
      const q = list[j];
      const clear = p.x + p.w <= q.x + 1 || q.x + q.w <= p.x + 1 ||
        p.y + p.h <= q.y + 1 || q.y + q.h <= p.y + 1;
      assert.ok(clear, `${p.id}/${q.id} still overlap`);
    }
  }
});

test('refine pulls a soft alignment group onto one line without breaking a pin', () => {
  const nodes = ['a', 'b', 'c'].map((id) => N(id, 0, 0));
  const placements = [
    { id: 'a', x: 0, y: 0, w: 100, h: 50 },
    { id: 'b', x: 200, y: 24, w: 100, h: 50 },
    { id: 'c', x: 400, y: 51, w: 100, h: 50 },
  ];
  const out = refine({
    nodes,
    placements,
    hard: [{ type: 'pin', id: 'a' }],
    soft: [{ type: 'alignRow', ids: ['a', 'b', 'c'], weight: 2 }],
    spacing: DEFAULT_SPACING,
    origin: new Map([['a', { x: 0, y: 0 }]]),
  });
  const got = Object.fromEntries(out.placements.map((p) => [p.id, p]));
  assert.equal(got.a.y, 0, 'the pin moved');
  const spread = Math.max(got.a.y, got.b.y, got.c.y) - Math.min(got.a.y, got.b.y, got.c.y);
  assert.ok(spread < 51, `alignment did not pull anything together (spread ${spread})`);
});

// ───────────────────────────────────────────── inference

test('clusterBy groups values within tolerance and splits beyond it', () => {
  const items = [{ v: 0 }, { v: 3 }, { v: 40 }, { v: 44 }, { v: 200 }];
  const groups = clusterBy(items, (i) => i.v, 8);
  assert.deepEqual(groups.map((g) => g.length), [2, 2, 1]);
});

test('modalGap only trusts a gap the drawing actually used consistently', () => {
  assert.equal(modalGap([40, 40, 41, 39]), 40);
  assert.equal(modalGap([40, 40]), 40, 'two samples that agree are evidence');
  assert.equal(modalGap([40]), null, 'one sample is not evidence');
  assert.equal(modalGap([10, 90, 300]), null, 'a scatter has no modal gap');
});

test('inferIntent reads alignment, direction and spacing off the drawing', () => {
  // three shapes in a neat vertical column, 40px apart, flowing downward
  const nodes = [N('a', 100, 100), N('b', 100, 196), N('c', 100, 292)];
  const got = inferIntent({ nodes, edges: [E('a', 'b'), E('b', 'c')] });
  assert.equal(got.direction, 'down');
  assert.equal(got.spacing.rankGap, 40);
  assert.ok(got.notes.some((n) => n.includes('vertical')));
  assert.ok(got.preferences.some((p) => p.type === 'alignColumn'));
});

test('inferIntent reads a horizontal flow as horizontal', () => {
  const nodes = [N('a', 100, 100), N('b', 300, 100), N('c', 500, 100)];
  const got = inferIntent({ nodes, edges: [E('a', 'b'), E('b', 'c')] });
  assert.equal(got.direction, 'right');
  assert.ok(got.preferences.some((p) => p.type === 'alignRow'));
});

test('preserveIntent keeps a hand-built vertical flow vertical', () => {
  const nodes = [N('a', 300, 100), N('b', 300, 220), N('c', 300, 340), N('d', 480, 220)];
  const edges = [E('a', 'b'), E('b', 'c'), E('b', 'd')];
  const kept = runLayout({ nodes, edges }, { preserveIntent: true });
  assert.equal(kept.hints.direction, 'down');
  // a, b, c still read top to bottom
  assert.ok(cy(at(kept, 'a')) < cy(at(kept, 'b')));
  assert.ok(cy(at(kept, 'b')) < cy(at(kept, 'c')));
});

test('preserveIntent keeps a tidy diagram nearly still', () => {
  // already a clean layered drawing: tidying it should barely move anything
  const nodes = [
    N('a', 300, 100), N('b', 200, 240), N('c', 440, 240), N('d', 320, 380),
  ];
  const edges = [E('a', 'b'), E('a', 'c'), E('b', 'd'), E('c', 'd')];
  const r = runLayout({ nodes, edges }, { preserveIntent: true });
  assert.ok(r.drift < 120, `a clean diagram drifted ${r.drift}px`);
  // left/right order of the two middle shapes is preserved
  assert.ok(at(r, 'b').x < at(r, 'c').x, 'siblings swapped sides for no reason');
});

test('the result is anchored on the drawing it replaced, not on the origin', () => {
  const g = chain(5);
  for (const n of g.nodes) { n.x += 1200; n.y += 800; }
  const r = runLayout(g, {});
  const mid = r.positions.reduce((s, p) => s + p.x, 0) / r.positions.length;
  assert.ok(mid > 800, `the diagram teleported to x=${Math.round(mid)}`);
});

test('preserveIntent off produces a plain textbook layout', () => {
  const g = chain(4);
  const off = runLayout(g, { preserveIntent: false, anchorToOriginal: false });
  const xs = new Set(off.positions.map((p) => p.x));
  assert.equal(xs.size, 1, 'an unconstrained chain should be one straight column');
});

test('spacing options are honoured exactly', () => {
  const nodes = [N('r', 0, 0), N('a', 0, 0), N('b', 0, 0)];
  const edges = [E('r', 'a'), E('r', 'b')];
  const r = runLayout({ nodes, edges }, {
    algorithm: 'tree', direction: 'down', preserveIntent: false, anchorToOriginal: false,
    spacing: { nodeGap: 30, rankGap: 200 },
  });
  const a = at(r, 'a');
  const b = at(r, 'b');
  const root = at(r, 'r');
  assert.equal(Math.round(Math.abs(a.x - b.x) - a.w), 30);
  assert.equal(Math.round(a.y - (root.y + root.h)), 200);
});

test('a selection-scoped run leaves everything outside it alone', () => {
  const nodes = [N('a', 0, 0), N('b', 40, 40), N('c', 900, 900)];
  const r = runLayout({ nodes: nodes.slice(0, 2), edges: [E('a', 'b')] }, {});
  assert.equal(r.positions.length, 2);
  assert.ok(!r.positions.some((p) => p.id === 'c'));
  void cx;
});
