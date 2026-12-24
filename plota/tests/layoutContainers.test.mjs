import assert from 'node:assert/strict';
import test from 'node:test';
import { runLayout, hierarchyOf, graphOfDoc, layoutDoc, applyLayoutTo, measureDoc } from '../src/layout/index.ts';

const N = (id, x, y, w = 110, h = 50, extra = {}) => ({ id, x, y, w, h, ...extra });
const E = (from, to) => ({ id: `${from}>${to}`, from, to });
const at = (r, id) => r.positions.find((p) => p.id === id);
const inside = (c, f, slack = 1) =>
  c.x >= f.x - slack && c.y >= f.y - slack &&
  c.x + c.w <= f.x + f.w + slack && c.y + c.h <= f.y + f.h + slack;
const overlap = (a, b) =>
  a.x < b.x + b.w - 1 && a.x + a.w > b.x + 1 && a.y < b.y + b.h - 1 && a.y + a.h > b.y + 1;

/** A VPC with two subnets, two shapes in each, and one shape outside. */
function vpc() {
  return {
    nodes: [
      N('vpc', 0, 0, 520, 420, { container: true, kind: 'group' }),
      N('sub1', 20, 40, 230, 170, { container: true, kind: 'group', parent: 'vpc' }),
      N('sub2', 270, 40, 230, 170, { container: true, kind: 'group', parent: 'vpc' }),
      N('web', 30, 70, 90, 40, { parent: 'sub1' }),
      N('app', 140, 130, 90, 40, { parent: 'sub1' }),
      N('db', 280, 70, 90, 40, { parent: 'sub2' }),
      N('cache', 390, 130, 90, 40, { parent: 'sub2' }),
      N('igw', 700, 200, 100, 44),
    ],
    edges: [E('igw', 'web'), E('web', 'app'), E('app', 'db'), E('db', 'cache')],
  };
}

test('hierarchyOf splits a document into levels, top level under the empty key', () => {
  const h = hierarchyOf(vpc());
  assert.deepEqual(h.children.get('').map((n) => n.id).sort(), ['igw', 'vpc']);
  assert.deepEqual(h.children.get('vpc').map((n) => n.id).sort(), ['sub1', 'sub2']);
  assert.deepEqual(h.children.get('sub1').map((n) => n.id).sort(), ['app', 'web']);
});

test('nested containers are laid out recursively and resized to fit', () => {
  const g = vpc();
  const r = runLayout(g, {});
  const frames = { vpc: at(r, 'vpc'), sub1: at(r, 'sub1'), sub2: at(r, 'sub2') };

  for (const [child, parent] of [['web', 'sub1'], ['app', 'sub1'], ['db', 'sub2'], ['cache', 'sub2']]) {
    assert.ok(inside(at(r, child), frames[parent]), `${child} is outside ${parent}`);
  }
  assert.ok(inside(frames.sub1, frames.vpc), 'sub1 is outside the vpc');
  assert.ok(inside(frames.sub2, frames.vpc), 'sub2 is outside the vpc');
  assert.ok(!overlap(frames.sub1, frames.sub2), 'the two subnets overlap');
  assert.equal(r.after.containerViolations, 0);
});

test('a container is shrunk to its contents, not left at its old size', () => {
  const g = vpc();
  // give sub1 far more room than its two shapes need
  g.nodes[1].w = 900;
  g.nodes[1].h = 700;
  const r = runLayout(g, {});
  const sub1 = at(r, 'sub1');
  assert.ok(sub1.w < 900, `container was not refitted (w ${sub1.w})`);
  assert.ok(sub1.w >= 90, 'container collapsed below its contents');
});

test('a container grows when its contents no longer fit', () => {
  const g = vpc();
  g.nodes[1].w = 120;
  g.nodes[1].h = 80;
  const r = runLayout(g, {});
  const sub1 = at(r, 'sub1');
  assert.ok(inside(at(r, 'web'), sub1) && inside(at(r, 'app'), sub1));
  assert.ok(sub1.w > 120 || sub1.h > 80, 'container did not grow for its contents');
});

test('containerAware:false lays everything out on one flat level', () => {
  const g = vpc();
  const flat = runLayout(g, { containerAware: false });
  assert.equal(flat.positions.length, g.nodes.length);
});

test('a three-deep nest still composes', () => {
  const g = {
    nodes: [
      N('a', 0, 0, 600, 500, { container: true, kind: 'group' }),
      N('b', 10, 10, 400, 300, { container: true, kind: 'group', parent: 'a' }),
      N('c', 20, 20, 200, 150, { container: true, kind: 'group', parent: 'b' }),
      N('leaf1', 30, 30, 80, 36, { parent: 'c' }),
      N('leaf2', 30, 90, 80, 36, { parent: 'c' }),
      N('sibling', 250, 40, 80, 36, { parent: 'b' }),
    ],
    edges: [E('leaf1', 'leaf2'), E('leaf2', 'sibling')],
  };
  const r = runLayout(g, {});
  assert.ok(inside(at(r, 'leaf1'), at(r, 'c')));
  assert.ok(inside(at(r, 'c'), at(r, 'b')));
  assert.ok(inside(at(r, 'b'), at(r, 'a')));
  assert.equal(r.after.containerViolations, 0);
});

// ───────────────────────────────────────────── the document adapter

const doc = (nodes, edges = {}) => ({
  id: 'd', version: 1, title: 't', width: 1400, height: 900,
  nodes, edges, order: Object.keys(nodes), layers: [], theme: {},
});

const dn = (id, x, y, w = 120, h = 56, extra = {}) =>
  ({ id, kind: 'process', x, y, w, h, ...extra });

test('graphOfDoc keeps containers, drops lifelines and hidden shapes', () => {
  const d = doc({
    a: dn('a', 0, 0),
    b: dn('b', 200, 0),
    frame: dn('frame', 0, 0, 400, 300, { kind: 'group' }),
    ghost: dn('ghost', 0, 0, 10, 10, { hidden: true }),
    line: dn('line', 0, 0, 2, 200, { kind: 'lifeline' }),
    caption: dn('caption', 0, 0, 90, 20, { kind: 'text' }),
  });
  const g = graphOfDoc(d);
  assert.deepEqual(g.nodes.map((n) => n.id).sort(), ['a', 'b', 'frame']);
  assert.equal(g.nodes.find((n) => n.id === 'frame').container, true);
  assert.ok(graphOfDoc(d, { includeDecoration: true }).nodes.some((n) => n.id === 'caption'));
});

test('graphOfDoc scoped to a selection pulls the selected container subtree in', () => {
  const d = doc({
    frame: dn('frame', 0, 0, 400, 300, { kind: 'group' }),
    a: dn('a', 20, 40, 90, 40, { parent: 'frame' }),
    b: dn('b', 140, 40, 90, 40, { parent: 'frame' }),
    outside: dn('outside', 900, 900),
  });
  const g = graphOfDoc(d, { only: ['frame'] });
  assert.deepEqual(g.nodes.map((n) => n.id).sort(), ['a', 'b', 'frame']);
});

test('applyLayoutTo writes positions, refits containers and never moves a locked shape', () => {
  const d = doc({
    frame: dn('frame', 0, 0, 900, 700, { kind: 'group' }),
    a: dn('a', 20, 40, 90, 40, { parent: 'frame' }),
    b: dn('b', 500, 400, 90, 40, { parent: 'frame' }),
    pinned: dn('pinned', 800, 60, 90, 40, { locked: true }),
  }, {
    e1: { id: 'e1', from: { node: 'a' }, to: { node: 'b' }, routing: 'orthogonal' },
  });
  const before = { x: d.nodes.pinned.x, y: d.nodes.pinned.y };
  const result = layoutDoc(d);
  const changed = applyLayoutTo(d, result);
  assert.ok(changed.length >= 2);
  assert.equal(d.nodes.pinned.x, before.x);
  assert.equal(d.nodes.pinned.y, before.y);
  assert.ok(d.nodes.frame.w < 900, 'the frame was not refitted');
  assert.ok(d.nodes.a.x >= d.nodes.frame.x - 1);
});

test('measureDoc scores a document without moving anything', () => {
  const d = doc({ a: dn('a', 0, 0), b: dn('b', 40, 20) },
    { e1: { id: 'e1', from: { node: 'a' }, to: { node: 'b' }, routing: 'straight' } });
  const m = measureDoc(d);
  assert.equal(m.overlaps, 1);
  assert.equal(d.nodes.a.x, 0);
  assert.ok(m.score >= 0 && m.score <= 100);
});

test('applying a layout twice is stable: the second run barely moves anything', () => {
  const d = doc({
    a: dn('a', 30, 500), b: dn('b', 400, 90), c: dn('c', 700, 610), e: dn('e', 120, 40),
  }, {
    e1: { id: 'e1', from: { node: 'a' }, to: { node: 'b' }, routing: 'orthogonal' },
    e2: { id: 'e2', from: { node: 'b' }, to: { node: 'c' }, routing: 'orthogonal' },
    e3: { id: 'e3', from: { node: 'e' }, to: { node: 'a' }, routing: 'orthogonal' },
  });
  applyLayoutTo(d, layoutDoc(d));
  const snapshot = Object.values(d.nodes).map((n) => `${n.id}:${n.x},${n.y}`);
  const second = layoutDoc(d);
  applyLayoutTo(d, second);
  assert.deepEqual(Object.values(d.nodes).map((n) => `${n.id}:${n.x},${n.y}`), snapshot);
  assert.equal(second.moved, 0, 'a settled diagram should not move again');
});
