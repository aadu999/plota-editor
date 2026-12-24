import assert from 'node:assert/strict';
import test from 'node:test';
import { validatePlan, applyPlan, summarizePlan } from '../src/ai/ops.ts';
import { layoutDoc, measureDoc } from '../src/layout/index.ts';
import { layerLayout } from '../src/dsl/layout.ts';

const dn = (id, x, y, w = 120, h = 56, extra = {}) =>
  ({ id, kind: 'process', x, y, w, h, ...extra });

function doc() {
  return {
    id: 'd', version: 1, title: 'ops', width: 1400, height: 900,
    nodes: {
      a: dn('a', 40, 500), b: dn('b', 620, 90), c: dn('c', 900, 610), d: dn('d', 150, 60),
    },
    edges: {
      e1: { id: 'e1', from: { node: 'a' }, to: { node: 'b' }, routing: 'orthogonal' },
      e2: { id: 'e2', from: { node: 'b' }, to: { node: 'c' }, routing: 'orthogonal' },
      e3: { id: 'e3', from: { node: 'd' }, to: { node: 'a' }, routing: 'orthogonal' },
    },
    order: ['a', 'b', 'c', 'd'], layers: [], theme: {},
  };
}

/** The provider the editor injects; identical in shape to `copilotStore`'s. */
const provider = (d, args) => {
  const r = layoutDoc(d, {
    algorithm: args?.algorithm,
    direction: args?.direction,
    spacing: { nodeGap: args?.nodeGap, rankGap: args?.rankGap },
    preserveIntent: args?.preserveIntent,
    respectLocks: args?.respectLocks,
    containerAware: args?.containerAware,
    only: args?.ids,
  });
  return new Map(r.positions.map((p) => [p.id, { x: p.x, y: p.y, w: p.w, h: p.h }]));
};

test('an empty auto_layout still validates - the old call shape is untouched', () => {
  const v = validatePlan(doc(), [{ op: 'auto_layout', args: {} }]);
  assert.equal(v.ok, true);
  assert.deepEqual(v.ops, [{ op: 'auto_layout', args: {} }]);
});

test('auto_layout with no args object at all still validates', () => {
  const v = validatePlan(doc(), [{ op: 'auto_layout' }]);
  assert.equal(v.ok, true);
  assert.equal(v.ops[0].op, 'auto_layout');
});

test('auto_layout accepts a full argument set', () => {
  const v = validatePlan(doc(), [{
    op: 'auto_layout',
    args: {
      algorithm: 'tree', direction: 'right', nodeGap: 40, rankGap: 120,
      preserveIntent: false, respectLocks: true, containerAware: false, ids: ['a', 'b'],
    },
  }]);
  assert.equal(v.ok, true);
  assert.deepEqual(v.ops[0].args, {
    algorithm: 'tree', direction: 'right', nodeGap: 40, rankGap: 120,
    preserveIntent: false, respectLocks: true, containerAware: false, ids: ['a', 'b'],
  });
});

test('bad auto_layout arguments warn and are dropped, they do not fail the plan', () => {
  const v = validatePlan(doc(), [{
    op: 'auto_layout',
    args: { algorithm: 'spiral', direction: 'sideways', nodeGap: 9999, preserveIntent: 'yes', ids: ['nope'] },
  }]);
  assert.equal(v.ok, true);
  assert.deepEqual(v.ops[0].args, {});
  const paths = v.warnings.map((w) => w.path);
  assert.ok(paths.some((p) => p.endsWith('.algorithm')));
  assert.ok(paths.some((p) => p.endsWith('.direction')));
  assert.ok(paths.some((p) => p.endsWith('.nodeGap')));
  assert.ok(paths.some((p) => p.endsWith('.preserveIntent')));
  assert.ok(paths.some((p) => p.endsWith('.ids')));
});

test('algorithm and direction are case-insensitive', () => {
  const v = validatePlan(doc(), [{ op: 'auto_layout', args: { algorithm: 'LAYERED', direction: 'Down' } }]);
  assert.equal(v.ok, true);
  assert.deepEqual(v.ops[0].args, { algorithm: 'layered', direction: 'down' });
});

test('applying auto_layout through the engine tidies the document', () => {
  const before = doc();
  const beforeScore = measureDoc(before).score;
  const { doc: after, result } = applyPlan(before, [{ op: 'auto_layout', args: {} }], { layout: provider });
  assert.ok(measureDoc(after).score > beforeScore);
  assert.ok(result.log[0].includes('tidy layout'));
  assert.ok(result.changedNodes.length >= 2);
  // and the input document was not mutated
  assert.equal(before.nodes.a.x, 40);
});

test('auto_layout honours a named algorithm and direction', () => {
  const { doc: right } = applyPlan(doc(), [
    { op: 'auto_layout', args: { algorithm: 'layered', direction: 'right', preserveIntent: false } },
  ], { layout: provider });
  // d -> a -> b -> c is a chain; left to right means strictly increasing x
  assert.ok(right.nodes.a.x < right.nodes.b.x);
  assert.ok(right.nodes.b.x < right.nodes.c.x);
});

test('auto_layout leaves a locked shape alone even when the provider proposes a move', () => {
  const d = doc();
  d.nodes.b.locked = true;
  const was = { x: d.nodes.b.x, y: d.nodes.b.y };
  const { doc: after } = applyPlan(d, [{ op: 'auto_layout', args: {} }], { layout: provider });
  assert.equal(after.nodes.b.x, was.x);
  assert.equal(after.nodes.b.y, was.y);
});

test('auto_layout resizes a container in the same op', () => {
  const d = doc();
  d.nodes.frame = { id: 'frame', kind: 'group', x: 0, y: 0, w: 1200, h: 900 };
  d.nodes.a.parent = 'frame';
  d.nodes.b.parent = 'frame';
  d.order.push('frame');
  const { doc: after, result } = applyPlan(d, [{ op: 'auto_layout', args: {} }], { layout: provider });
  assert.ok(after.nodes.frame.w < 1200, 'the container was not refitted');
  assert.ok(result.log[0].includes('refitted'));
});

test('auto_layout with no provider is a documented no-op, not a crash', () => {
  const { doc: after, result } = applyPlan(doc(), [{ op: 'auto_layout', args: {} }], {});
  assert.equal(after.nodes.a.x, 40);
  assert.ok(result.log[0].includes('skipped'));
});

test('summarizePlan says what the layout op will do', () => {
  const d = doc();
  assert.match(summarizePlan(d, [{ op: 'auto_layout', args: {} }])[0], /best-fitting/);
  assert.match(
    summarizePlan(d, [{ op: 'auto_layout', args: { algorithm: 'radial', direction: 'right', ids: ['a'] } }])[0],
    /radial layout/,
  );
});

// ───────────────────────────────────────────── the DSL path

test('layerLayout is unchanged by default and reduces crossings when asked', () => {
  const boxes = [
    { id: 'a', w: 120, h: 50 }, { id: 'b', w: 120, h: 50 },
    { id: 'x', w: 120, h: 50 }, { id: 'y', w: 120, h: 50 },
  ];
  const links = [{ from: 'a', to: 'y' }, { from: 'b', to: 'x' }];
  const plain = layerLayout(boxes, links);
  const tidy = layerLayout(boxes, links, { reduceCrossings: true });
  assert.equal(plain.length, tidy.length);
  const px = Object.fromEntries(plain.map((p) => [p.id, p.x]));
  const tx = Object.fromEntries(tidy.map((p) => [p.id, p.x]));
  // the plain path keeps declaration order, so the two edges cross
  assert.ok(Math.sign(px.a - px.b) !== Math.sign(px.y - px.x));
  // the Sugiyama path reorders the lower rank so they do not
  assert.equal(Math.sign(tx.a - tx.b), Math.sign(tx.y - tx.x));
});

test('layerLayout keeps its own shape: ranks, orders and rounded coordinates', () => {
  const boxes = [{ id: 'a', w: 100, h: 40 }, { id: 'b', w: 100, h: 40 }];
  const out = layerLayout(boxes, [{ from: 'a', to: 'b' }], { reduceCrossings: true });
  for (const p of out) {
    assert.ok(Number.isInteger(p.x) && Number.isInteger(p.y));
    assert.ok(typeof p.rank === 'number' && typeof p.order === 'number');
  }
  assert.equal(out.find((p) => p.id === 'b').rank, 1);
});
