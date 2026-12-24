/**
 * The interaction features driven through the real editor store.
 *
 * `ops.ts` proves the geometry; this proves the wiring: that each gesture is
 * exactly one undo step, that the selection ends up where the user is looking,
 * and that a re-space drag collapses into a single history entry no matter how
 * many pointermoves it took.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { useEditor, emptyDoc } from '../src/engine/store.ts';
import { routeEdge, pointAt } from '../src/engine/routing.ts';
import {
  commitRespace, dropOnEdge, insertBetweenNodes, insertTarget, quickAdd,
  respaceQuiet, selectConnected, selectSimilar, setSelectionFill,
  swapSelectedKind, tidySelection,
} from '../src/interact/actions.ts';
import { findRun } from '../src/interact/geometry.ts';

const ed = () => useEditor.getState();

const node = (id, x, y, extra = {}) => ({
  id, kind: 'process', x, y, w: 160, h: 70, text: id, styleKey: 'process', layer: 'base', ...extra,
});
const edge = (id, from, to) => ({
  id, from: { node: from }, to: { node: to }, routing: 'orthogonal', styleKey: 'default', layer: 'base',
});

/** Load a fresh document with a clean history. */
function load(nodes, edges = []) {
  const d = emptyDoc('interaction');
  for (const n of nodes) { d.nodes[n.id] = n; d.order.push(n.id); }
  for (const e of edges) d.edges[e.id] = e;
  ed().loadDoc(d);
  return ed();
}

const historyLength = () => ed().past.length;

// ───────────────────────────────────────────── drop on a connector

test('dropping a shape on a connector is one undo step, and undo puts it back', () => {
  const st = load([node('a', 100, 300), node('b', 700, 300)], [edge('e1', 'a', 'b')]);
  const { points } = routeEdge(st.doc.edges.e1, st.doc.nodes, {
    obstacles: Object.values(st.doc.nodes), avoid: true, edges: [st.doc.edges.e1],
  });
  const mid = pointAt(points, 0.5);

  const before = historyLength();
  const id = dropOnEdge('e1', 'decision', mid);

  assert.ok(id);
  assert.equal(historyLength(), before + 1, 'one gesture, one history entry');
  assert.equal(Object.keys(ed().doc.edges).length, 2);
  assert.equal(ed().doc.nodes[id].kind, 'decision');
  assert.deepEqual(ed().sel.nodes, [id], 'the new shape is what you are now editing');
  // it is centred on the point of the route it was dropped on
  assert.equal(ed().doc.nodes[id].x + ed().doc.nodes[id].w / 2, Math.round(mid.x));

  ed().undo();
  assert.equal(Object.keys(ed().doc.edges).length, 1);
  assert.equal(ed().doc.nodes[id], undefined);
  assert.deepEqual(ed().doc.edges.e1.to, { node: 'b' });
});

// ───────────────────────────────────────────── quick add

test('a quick-add ghost creates a connected sibling and opens its label', () => {
  const st = load([node('a', 200, 200)]);
  st.select({ nodes: ['a'], edges: [] });
  const before = historyLength();

  const id = quickAdd('a', 'e');
  assert.ok(id);
  assert.equal(historyLength(), before + 1);
  const made = ed().doc.nodes[id];
  assert.equal(made.y, 200, 'a sibling to the east keeps the row');
  assert.ok(made.x > 200 + 160, 'and sits clear of its parent');

  const link = Object.values(ed().doc.edges)[0];
  assert.deepEqual([link.from.node, link.to.node], ['a', id], 'the arrow runs outward');
  assert.deepEqual(ed().sel.nodes, [id]);
  assert.equal(ed().editingText, id, 'ready to be named');
});

test('quick add above or left points the arrow back at the selection', () => {
  const st = load([node('a', 400, 400)]);
  st.select({ nodes: ['a'], edges: [] });
  const id = quickAdd('a', 'n');
  const link = Object.values(ed().doc.edges)[0];
  assert.deepEqual([link.from.node, link.to.node], [id, 'a'],
                   'a shape placed above feeds into the one below it');
  assert.ok(ed().doc.nodes[id].y + ed().doc.nodes[id].h < 400);
});

test('a quick-add sibling inherits its parent styling', () => {
  const st = load([node('a', 200, 200, { styleKey: 'accent.blue', style: { fill: '#123456' } })]);
  st.select({ nodes: ['a'], edges: [] });
  const id = quickAdd('a', 's');
  assert.equal(ed().doc.nodes[id].styleKey, 'accent.blue');
  assert.deepEqual(ed().doc.nodes[id].style, { fill: '#123456' });
});

test('a quick-add sibling never lands on an existing shape', () => {
  const st = load([node('a', 200, 200), node('blocker', 416, 200)]);
  st.select({ nodes: ['a'], edges: [] });
  const id = quickAdd('a', 'e');
  const made = ed().doc.nodes[id];
  const b = ed().doc.nodes.blocker;
  assert.ok(made.x >= b.x + b.w, `landed at ${made.x}, on top of the blocker at ${b.x}`);
});

// ───────────────────────────────────────────── insert between

test('insert-between is offered for two connected shapes and for one connector', () => {
  const st = load([node('a', 100, 300), node('b', 700, 300), node('c', 100, 700)], [edge('e1', 'a', 'b')]);

  st.select({ nodes: ['a', 'b'], edges: [] });
  assert.deepEqual(insertTarget(ed().doc, ed().sel), { a: 'a', b: 'b' });

  st.select({ nodes: ['a', 'c'], edges: [] });
  assert.equal(insertTarget(ed().doc, ed().sel), null, 'unconnected shapes have nothing between them');

  st.select({ nodes: [], edges: ['e1'] });
  assert.deepEqual(insertTarget(ed().doc, ed().sel), { a: 'a', b: 'b' });

  st.select({ nodes: ['a'], edges: [] });
  assert.equal(insertTarget(ed().doc, ed().sel), null);
});

test('insert-between rewires and makes room in a single undo step', () => {
  load([node('a', 100, 300), node('b', 300, 300), node('c', 520, 300)],
       [edge('e1', 'a', 'b'), edge('e2', 'b', 'c')]);
  const before = historyLength();
  const id = insertBetweenNodes('a', 'b', 'decision');

  assert.ok(id);
  assert.equal(historyLength(), before + 1);
  assert.equal(Object.keys(ed().doc.edges).length, 3);
  assert.ok(ed().doc.nodes.b.x > 300, 'the far shape moved to make room');

  ed().undo();
  assert.equal(ed().doc.nodes.b.x, 300, 'undo restores the room it took');
  assert.equal(Object.keys(ed().doc.edges).length, 2);
});

// ───────────────────────────────────────────── selection helpers

test('select connected and select similar drive the store selection', () => {
  const st = load([
    node('a', 0, 0), node('b', 300, 0), node('far', 0, 600),
    node('d', 300, 600, { kind: 'decision' }),
  ], [edge('e1', 'a', 'b')]);

  st.select({ nodes: ['a'], edges: [] });
  selectConnected();
  assert.deepEqual([...ed().sel.nodes].sort(), ['a', 'b']);
  assert.deepEqual(ed().sel.edges, ['e1']);

  st.select({ nodes: ['a'], edges: [] });
  selectSimilar('kind');
  assert.deepEqual([...ed().sel.nodes].sort(), ['a', 'b', 'far'], 'the decision is a different kind');
});

// ───────────────────────────────────────────── swap and fill

test('a swap through the store keeps the connectors and is undoable', () => {
  const st = load([node('a', 100, 300), node('b', 700, 300)], [edge('e1', 'a', 'b')]);
  st.select({ nodes: ['a'], edges: [] });
  assert.equal(swapSelectedKind('decision'), 1);
  assert.equal(ed().doc.nodes.a.kind, 'decision');
  assert.deepEqual(ed().doc.edges.e1.from, { node: 'a' });
  ed().undo();
  assert.equal(ed().doc.nodes.a.kind, 'process');
});

test('a fill swatch merges into the overrides a shape already has', () => {
  const st = load([node('a', 0, 0, { style: { stroke: '#00FF00', strokeWidth: 3 } })]);
  st.select({ nodes: ['a'], edges: [] });
  setSelectionFill('#FF0000');
  assert.deepEqual(ed().doc.nodes.a.style, { stroke: '#00FF00', strokeWidth: 3, fill: '#FF0000' });
});

// ───────────────────────────────────────────── spacing drag

test('a spacing drag is one undo step however many moves it took', () => {
  const st = load([node('a', 0, 100), node('b', 260, 100), node('c', 520, 100)]);
  st.select({ nodes: ['a'], edges: [] });
  const run = findRun(Object.values(ed().doc.nodes), ed().doc.nodes.a, 'h');
  const before = historyLength();

  for (const gap of [95, 88, 70, 40]) respaceQuiet(run, gap);
  commitRespace();

  assert.equal(historyLength(), before + 1, 'a drag is one entry, not one per frame');
  assert.equal(ed().doc.nodes.a.x, 0, 'the head of the run is the anchor');
  assert.equal(ed().doc.nodes.b.x, 200);
  assert.equal(ed().doc.nodes.c.x, 400);

  ed().undo();
  assert.equal(ed().doc.nodes.b.x, 260);
  assert.equal(ed().doc.nodes.c.x, 520);
});

test('a spacing drag leaves a locked shape alone', () => {
  const st = load([node('a', 0, 100), node('b', 260, 100, { locked: true })]);
  st.select({ nodes: ['a'], edges: [] });
  const run = findRun(Object.values(ed().doc.nodes), ed().doc.nodes.a, 'h');
  respaceQuiet(run, 20);
  commitRespace();
  assert.equal(ed().doc.nodes.b.x, 260);
});

// ───────────────────────────────────────────── tidy the selection

test('Tidy Up on a selection moves only the selection', () => {
  const st = load([
    node('a', 40, 40), node('b', 640, 90), node('c', 900, 610),
    node('away', 1200, 40),
  ], [edge('e1', 'a', 'b'), edge('e2', 'b', 'c')]);
  const untouched = { ...ed().doc.nodes.away };

  st.select({ nodes: ['a', 'b', 'c'], edges: [] });
  const before = historyLength();
  const changed = tidySelection();

  assert.ok(changed > 0, 'the engine had something to place');
  assert.equal(historyLength(), before + 1, 'one undo step');
  assert.equal(ed().doc.nodes.away.x, untouched.x, 'a shape outside the selection never moves');
  assert.equal(ed().doc.nodes.away.y, untouched.y);
});
