/**
 * A paste makes room for itself.
 *
 * Reported: "i pasted a diagram - but the canvas did not auto resize." The
 * status bar at the time read x 2882 · y 1108 at 29% zoom — the paste landed
 * at the viewport centre, a long way right of a 1400-wide page, and the sheet
 * stayed 1400 wide, so every pasted shape was off the page and would have been
 * clipped out of the export.
 *
 * Auto page sizing was working exactly as written: rule (1) makes it opt-in
 * and rule (7) refuses to follow an outlier cluster, and a block pasted far
 * from the drawing is, by that measure, an outlier. Both clauses are about
 * *drift*, and a paste is not drift — it is content the user just handed the
 * document. So arriving content gets its own rule, asserted here: grow once,
 * to whatever it needs, never shrink, and independently of `autoPage.on`.
 *
 * This file is the pure half, so it runs with no dependencies installed. The
 * store-side half — that the growth survives the next edit, and that it does
 * not fight the drift rule — lives at the foot of `autoPage.test.mjs`, beside
 * the rule it has to coexist with.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { AUTO_MARGIN, AUTO_STEP, MIN_PAGE, nodesBounds, pageGrowthFor } from '../src/io/pageFit.ts';

const node = (id, x, y, w = 160, h = 70) => ({
  id, kind: 'process', x, y, w, h, text: id, styleKey: 'process', layer: 'base',
});

// ───────────────────────────────────────────── the pure rule
test('a page that already holds the content is left exactly as it is', () => {
  assert.equal(pageGrowthFor({ w: 1400, h: 900 }, { x: 10, y: 10, w: 100, h: 100 }), null);
  assert.equal(pageGrowthFor({ w: 1400, h: 900 }, null), null, 'nothing pasted, nothing to do');
  assert.equal(
    pageGrowthFor({ w: 1400, h: 900 }, { x: 0, y: 0, w: 1400, h: 900 }), null,
    'content that ends exactly on the edge fits — growing here would ratchet',
  );
});

test('content past the edge grows that axis, and only that axis', () => {
  const g = pageGrowthFor({ w: 1400, h: 900 }, { x: 2882, y: 100, w: 300, h: 200 });
  assert.ok(g, 'the reported paste position must grow the page');
  assert.equal(g.h, 900, 'the axis that still fits does not move');
  assert.ok(g.w >= 2882 + 300 + AUTO_MARGIN, 'the pasted block and its margin fit inside the new page');
  assert.equal(g.w % AUTO_STEP, 0, 'the grown page snaps, like every other automatic size');
});

test('growth never shrinks, whatever arrives', () => {
  // a small block pasted into a big page: the page keeps its size
  assert.equal(pageGrowthFor({ w: 4000, h: 3000 }, { x: 0, y: 0, w: 50, h: 50 }), null);
  // and a page below the floor is never grown to less than one
  const g = pageGrowthFor({ w: 10, h: 10 }, { x: 0, y: 0, w: 60, h: 60 });
  assert.ok(g.w >= MIN_PAGE && g.h >= MIN_PAGE);
});

test('content at a negative coordinate is left to the clipping notice', () => {
  // resizing cannot reach it (pageFit clause 5); it must not crash or move anything
  assert.equal(pageGrowthFor({ w: 1400, h: 900 }, { x: -500, y: -500, w: 100, h: 100 }), null);
});

test('applying it twice changes nothing the second time', () => {
  const rect = { x: 2882, y: 1108, w: 300, h: 200 };
  const once = pageGrowthFor({ w: 1400, h: 900 }, rect);
  assert.equal(pageGrowthFor(once, rect), null, 'one shot, then a fixed point');
});

test('nodesBounds measures only the named nodes, and survives strays', () => {
  const doc = { nodes: { a: node('a', 100, 100), b: node('b', 900, 400), far: node('far', 5000, 5000) } };
  assert.deepEqual(nodesBounds(doc, ['a', 'b']), { x: 100, y: 100, w: 960, h: 370 });
  assert.equal(nodesBounds(doc, ['nope']), null);
  assert.equal(nodesBounds(doc, []), null);
});

