/**
 * Connectors under a node transform — `src/engine/edgeGeometry.ts`.
 *
 * Reported from the deployed editor as "when I'm trying to move the diagram the
 * waypoints are not moving": select the whole drawing, drag it, and every
 * hand-routed connector stayed anchored to the coordinates the shapes had just
 * left, so a 43-shape diagram sprouted a fan of long curves reaching back to
 * where it used to be. Waypoints are absolute document points and nothing
 * carried them.
 *
 * The rule pinned here is the one a person would describe: a connector with
 * both feet inside the moving selection travels with it, bends and all; a
 * connector with one foot outside stretches and keeps its bends where they were
 * put. That second half matters as much as the first — it is the behaviour that
 * was already correct, and a fix that moved every waypoint would break it.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyWaypoints, carriedEdgeIds, offsetCopy, rotateAbout, scaleInto,
  snapshotWaypoints, translateBy, translateWaypoints,
} from '../src/engine/edgeGeometry.ts';
import { useEditor, emptyDoc } from '../src/engine/store.ts';

const ed = () => useEditor.getState();

/** Three shapes, two hand-routed connectors: a→b inside, b→c reaching out. */
const scene = () => ({
  a: { id: 'a', kind: 'process', x: 0, y: 0, w: 100, h: 60 },
  b: { id: 'b', kind: 'process', x: 300, y: 0, w: 100, h: 60 },
  c: { id: 'c', kind: 'process', x: 900, y: 0, w: 100, h: 60 },
});

const edges = () => ({
  inside: {
    id: 'inside', from: { node: 'a' }, to: { node: 'b' }, routing: 'orthogonal',
    waypoints: [{ x: 150, y: 120 }, { x: 250, y: 120 }],
  },
  crossing: {
    id: 'crossing', from: { node: 'b' }, to: { node: 'c' }, routing: 'orthogonal',
    waypoints: [{ x: 600, y: 200 }],
  },
  auto: { id: 'auto', from: { node: 'a' }, to: { node: 'b' }, routing: 'orthogonal' },
});

test('an edge is carried only when both of its ends are moving', () => {
  const e = edges();
  assert.deepEqual(carriedEdgeIds(e, ['a', 'b']), ['inside']);
  assert.deepEqual(carriedEdgeIds(e, ['a', 'b', 'c']), ['inside', 'crossing']);
  assert.deepEqual(carriedEdgeIds(e, ['b', 'c']), ['crossing']);
  assert.deepEqual(carriedEdgeIds(e, ['a']), [], 'one foot in the selection is not enough');
  assert.deepEqual(carriedEdgeIds(e, []), []);
});

test('an auto-routed edge is never carried — it has no points to carry', () => {
  const e = edges();
  assert.equal(carriedEdgeIds(e, ['a', 'b']).includes('auto'), false);
  translateWaypoints(e, ['a', 'b'], 40, 40);
  assert.equal(e.auto.waypoints, undefined, 'still routed by the router, not by hand');
});

test('a free end pins the connector to the page, so it is not carried', () => {
  const e = {
    dangling: {
      id: 'dangling', from: { node: 'a' }, to: { point: { x: 700, y: 30 } },
      routing: 'orthogonal', waypoints: [{ x: 500, y: 30 }],
    },
  };
  assert.deepEqual(carriedEdgeIds(e, ['a']), []);
});

test('moving a selection moves the routes inside it and leaves the others put', () => {
  const e = edges();
  translateWaypoints(e, ['a', 'b'], 40, -25);
  assert.deepEqual(e.inside.waypoints, [{ x: 190, y: 95 }, { x: 290, y: 95 }]);
  assert.deepEqual(e.crossing.waypoints, [{ x: 600, y: 200 }],
    'c stayed behind, so this connector stretches and keeps its bend');
});

test('a drag maps the pointer-down snapshot, so a long drag cannot drift', () => {
  const e = edges();
  const snap = snapshotWaypoints(e, ['a', 'b']);

  // the frames of one gesture: out, further out, then back to the start
  applyWaypoints(e, snap, translateBy(13.4, 7.6));
  applyWaypoints(e, snap, translateBy(220.5, -99.5));
  applyWaypoints(e, snap, translateBy(0, 0));

  assert.deepEqual(e.inside.waypoints, [{ x: 150, y: 120 }, { x: 250, y: 120 }],
    'a drag returned to its origin returns the route to its origin');
});

test('the snapshot is a copy — mapping it never reads back its own output', () => {
  const e = edges();
  const snap = snapshotWaypoints(e, ['a', 'b']);
  e.inside.waypoints[0].x = -1;
  applyWaypoints(e, snap, translateBy(10, 0));
  assert.equal(e.inside.waypoints[0].x, 160, 'mapped from the snapshot, not the mutated live point');
});

test('scaling a selection keeps a bend in its proportional place', () => {
  const e = edges();
  const snap = snapshotWaypoints(e, ['a', 'b']);
  const from = { x: 0, y: 0, w: 400, h: 60 };
  applyWaypoints(e, snap, scaleInto(from, { x: 0, y: 0, w: 800, h: 60 }));
  assert.deepEqual(e.inside.waypoints, [{ x: 300, y: 120 }, { x: 500, y: 120 }],
    'twice as wide, so a bend at x=150 lands at x=300');
});

test('rotating a selection orbits its bends about the same pivot', () => {
  const e = edges();
  const snap = snapshotWaypoints(e, ['a', 'b']);
  applyWaypoints(e, snap, rotateAbout({ x: 150, y: 120 }, 90));
  const [p, q] = e.inside.waypoints;
  assert.deepEqual(p, { x: 150, y: 120 }, 'the point on the pivot stays');
  assert.deepEqual(q, { x: 150, y: 220 }, '100 to the right becomes 100 below');
});

test('waypoints survive a round trip through the store as whole numbers', () => {
  const e = edges();
  applyWaypoints(e, snapshotWaypoints(e, ['a', 'b']), translateBy(0.4, 0.6));
  assert.deepEqual(e.inside.waypoints, [{ x: 150, y: 121 }, { x: 250, y: 121 }]);
});

test('duplicating a selection gives the copy its own bends, on the copied shapes', () => {
  useEditor.setState({
    doc: { ...emptyDoc(), nodes: scene(), order: ['a', 'b', 'c'], edges: edges() },
    sel: { nodes: ['a', 'b'], edges: [] },
  });
  ed().duplicateSelection();

  const doc = ed().doc;
  const copies = Object.values(doc.edges).filter((x) => !['inside', 'crossing', 'auto'].includes(x.id));
  assert.equal(copies.length, 2, 'both a→b connectors are copied; b→c reaches outside and is not');
  const copy = copies.find((x) => x.waypoints?.length);
  assert.ok(copy, 'the hand-routed one kept its route');
  assert.deepEqual(copy.waypoints, [{ x: 174, y: 144 }, { x: 274, y: 144 }],
    'offset by the same 24,24 the shapes were');
  assert.deepEqual(doc.edges.inside.waypoints, [{ x: 150, y: 120 }, { x: 250, y: 120 }],
    'the original is untouched');

  // the aliasing that used to make the two connectors one: `{...e}` handed the
  // copy the original's own array instance
  assert.notEqual(copy.waypoints, doc.edges.inside.waypoints, 'not the same array');
  assert.notEqual(copy.waypoints[0], doc.edges.inside.waypoints[0], 'nor the same points');
});

test('offsetCopy leaves an auto-routed connector auto-routed', () => {
  assert.equal(offsetCopy(undefined, 24, 24), undefined);
  assert.equal(offsetCopy([], 24, 24), undefined);
  assert.deepEqual(offsetCopy([{ x: 1.5, y: 2 }], 24, 24), [{ x: 26, y: 26 }]);
});
