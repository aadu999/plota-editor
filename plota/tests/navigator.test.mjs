/**
 * The navigator's decisions.
 *
 * The map could only pan, so these are the questions it could not answer:
 * where the selection is, which way to look for it when it is off screen,
 * which shapes have wandered off the paper (and will therefore be dropped
 * from every export), and what a click on the map is pointing at.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAP_SIZES, MAP_ZOOM_MAX, MAP_ZOOM_MIN, ZOOM_STEP, boxCentre, mapSize, nextMapSize,
  offPageIds, offscreenHint, pickAt, viewCentredOn, zoomStep, zoomToFit,
} from '../src/view/navigator.ts';
import { fitToPanel, worldToMini } from '../src/view/geometry.ts';

const node = (id, x, y, w = 100, h = 60, extra = {}) => ({
  id, kind: 'process', x, y, w, h, text: id, layer: 'base', ...extra,
});
const doc = (width, height, nodes) => ({
  id: 'd', version: 1, title: 't', width, height,
  nodes: Object.fromEntries(nodes.map((n) => [n.id, n])),
  edges: {}, order: nodes.map((n) => n.id), theme: { node: {}, edge: {} },
});

test('the size button cycles through every size and comes back', () => {
  let id = MAP_SIZES[0].id;
  const seen = [id];
  for (let i = 0; i < MAP_SIZES.length; i++) { id = nextMapSize(id); seen.push(id); }
  assert.deepEqual(seen, [...MAP_SIZES.map((s) => s.id), MAP_SIZES[0].id]);
  assert.equal(mapSize('nope').id, 'md', 'an unknown size falls back to the middle one');
});

test('zoom steps are bounded — a map is for getting somewhere, not 40x', () => {
  assert.ok(Math.abs(zoomStep(1, 1) - ZOOM_STEP) < 1e-9);
  assert.ok(Math.abs(zoomStep(1, -1) - 1 / ZOOM_STEP) < 1e-9);
  let z = 1;
  for (let i = 0; i < 60; i++) z = zoomStep(z, 1);
  assert.equal(z, MAP_ZOOM_MAX);
  for (let i = 0; i < 200; i++) z = zoomStep(z, -1);
  assert.equal(z, MAP_ZOOM_MIN);
});

test('fit picks the zoom that puts the box on screen with room to spare', () => {
  const z = zoomToFit({ x: 0, y: 0, w: 1000, h: 500 }, 800, 600, 40);
  assert.ok(z <= (800 - 80) / 1000 + 1e-9, 'never wider than the viewport');
  assert.ok(z > 0.7, `expected roughly 0.72, got ${z}`);
  // and the view offset it pairs with really does centre the box
  const c = boxCentre({ x: 0, y: 0, w: 1000, h: 500 });
  const v = viewCentredOn(c, z, 800, 600);
  assert.ok(Math.abs(c.x * z + v.x - 400) < 1e-6);
  assert.ok(Math.abs(c.y * z + v.y - 300) < 1e-6);
});

test('a degenerate box does not produce a degenerate zoom', () => {
  assert.equal(zoomToFit({ x: 0, y: 0, w: 0, h: 0 }, 800, 600), 1);
  assert.equal(zoomToFit({ x: 0, y: 0, w: 100, h: 100 }, 0, 0), 1);
});

test('shapes off the paper are found — these are the ones exports drop', () => {
  const d = doc(1000, 800, [
    node('in', 100, 100),
    node('right', 950, 100),
    node('below', 100, 780),
    node('above', 100, -20),
    node('hidden', 5000, 5000, 100, 60, { hidden: true }),
  ]);
  assert.deepEqual([...offPageIds(d)].sort(), ['above', 'below', 'right']);
  assert.ok(!offPageIds(d).has('hidden'), 'a hidden shape is not exported either');
});

test('a click on the map picks the same shape the canvas would — topmost first', () => {
  const d = doc(1000, 800, [node('under', 100, 100, 200, 200), node('over', 150, 150, 100, 100)]);
  const fit = fitToPanel({ x: 0, y: 0, w: 1000, h: 800 }, 208, 138, 7);
  const at = worldToMini({ x: 200, y: 200 }, fit);      // inside both
  assert.equal(pickAt(d, at, fit), 'over', 'order decides, and "over" is last in it');
  const only = worldToMini({ x: 110, y: 110 }, fit);    // inside "under" only
  assert.equal(pickAt(d, only, fit), 'under');
  const none = worldToMini({ x: 900, y: 700 }, fit);
  assert.equal(pickAt(d, none, fit), null);
});

test('a hidden shape is not clickable on the map', () => {
  const d = doc(1000, 800, [node('h', 100, 100, 200, 200, { hidden: true })]);
  const fit = fitToPanel({ x: 0, y: 0, w: 1000, h: 800 }, 208, 138, 7);
  assert.equal(pickAt(d, worldToMini({ x: 200, y: 200 }, fit), fit), null);
});

test('the off-screen pointer points at the selection, and only when it has to', () => {
  const vp = { x: 0, y: 0, w: 400, h: 300 };
  assert.equal(offscreenHint({ x: 100, y: 100, w: 50, h: 50 }, vp), null, 'visible — nothing to point at');
  assert.equal(offscreenHint(null, vp), null);
  // touching counts as visible
  assert.equal(offscreenHint({ x: 390, y: 10, w: 50, h: 50 }, vp), null);

  const right = offscreenHint({ x: 900, y: 100, w: 50, h: 50 }, vp);
  assert.ok(right.dx > 0.9 && Math.abs(right.dy) < 0.3, JSON.stringify(right));
  const up = offscreenHint({ x: 150, y: -900, w: 50, h: 50 }, vp);
  assert.ok(up.dy < -0.9, JSON.stringify(up));
  // the direction is a unit vector, so the caller can scale it to any edge
  assert.ok(Math.abs(Math.hypot(right.dx, right.dy) - 1) < 1e-9);
});
