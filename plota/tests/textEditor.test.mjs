import assert from 'node:assert/strict';
import test from 'node:test';
import {
  EDITOR_MIN, FMT_BAR_H, editorBox, formatBarPlacement,
} from '../src/canvas/textEditorGeometry.ts';

const near = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} !≈ ${b}`);
const V = (x, y, zoom) => ({ x, y, zoom });

test('editorBox maps the inset into screen space at zoom 1', () => {
  const b = editorBox({ x: 100, y: 200, w: 260, h: 120 }, V(0, 0, 1));
  near(b.left, 100);
  near(b.top, 200);
  near(b.width, 260);
  near(b.height, 120);
});

test('editorBox honours the viewport pan and zoom', () => {
  const b = editorBox({ x: 100, y: 200, w: 260, h: 120 }, V(30, -40, 2));
  near(b.width, 520);
  near(b.height, 240);
  near(b.left, 30 + 100 * 2);
  near(b.top, -40 + 200 * 2);
});

test('a tiny inset is floored to the minimum size, still centred on the shape', () => {
  const inset = { x: 400, y: 300, w: 40, h: 6 };   // a squashed diamond
  const b = editorBox(inset, V(0, 0, 1));
  near(b.width, EDITOR_MIN.w);
  near(b.height, EDITOR_MIN.h);
  // centre is preserved
  near(b.left + b.width / 2, 420);
  near(b.top + b.height / 2, 303);
});

test('the floor is applied per axis, not to the whole box', () => {
  const b = editorBox({ x: 0, y: 0, w: 600, h: 8 }, V(0, 0, 1));
  near(b.width, 600);            // wide enough already
  near(b.height, EDITOR_MIN.h);  // but far too short
});

test('zooming out of a big shape can still hit the floor', () => {
  const b = editorBox({ x: 0, y: 0, w: 260, h: 120 }, V(0, 0, 0.2));
  near(b.width, EDITOR_MIN.w);   // 52 -> 140
  near(b.height, EDITOR_MIN.h);  // 24 -> 54
});

test('an explicit minimum overrides the default', () => {
  const b = editorBox({ x: 0, y: 0, w: 10, h: 10 }, V(0, 0, 1), { w: 300, h: 200 });
  near(b.width, 300);
  near(b.height, 200);
});

test('the format bar floats above when there is room', () => {
  assert.equal(formatBarPlacement(400), 'above');
  assert.equal(formatBarPlacement(FMT_BAR_H), 'above');
});

test('the format bar flips below near the top of the canvas', () => {
  assert.equal(formatBarPlacement(0), 'below');
  assert.equal(formatBarPlacement(FMT_BAR_H - 1), 'below');
  assert.equal(formatBarPlacement(-120), 'below');   // node scrolled off the top
});

test('the bar height used for the flip decision is configurable', () => {
  assert.equal(formatBarPlacement(20, 40), 'below');
  assert.equal(formatBarPlacement(20, 10), 'above');
});

test('a node at the very top of the canvas keeps its bar on canvas', () => {
  const b = editorBox({ x: 0, y: 0, w: 200, h: 90 }, V(0, 4, 1));
  assert.equal(formatBarPlacement(b.top), 'below');
  assert.ok(b.top >= 0);
});
