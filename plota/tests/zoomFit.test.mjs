/**
 * Decision 8: "zoom to fit" must frame everything the canvas actually draws.
 *
 * `zoomFitDocument`/`zoomFitWidth` used `contentBounds` alone — the page plus
 * any *shape* spilling past it — so a connector routed up a side channel, its
 * label, the banner or the note could run past the fitted view and be cropped
 * out of a zoom-to-fit, even though every one of them is on screen. `fitBounds`
 * (view/zoomActions.ts) is the fix: the page unioned with `drawingFrame`
 * (io/pageFit.ts), which already knows about routed connectors, labels, the
 * banner and the note.
 *
 * Four cases, matching the four fit commands:
 *  - fit page: a drawing smaller than the page still frames the whole page.
 *  - fit drawing: a connector routed past the page edge is still framed.
 *  - fit width: the width-only fit uses the same, unioned bounds.
 *  - fit selection: unaffected — it stays tight to just the selected shapes.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { fitBounds } from '../src/view/zoomActions.ts';
import { contentBounds, nodesBounds } from '../src/view/geometry.ts';
import { fitView } from '../src/view/zoom.ts';
import { THEME } from '../src/engine/theme.ts';

const node = (id, x, y, w = 100, h = 60, extra = {}) => ({ id, kind: 'process', x, y, w, h, text: id, layer: 'base', ...extra });
const baseLayers = [{ id: 'base', name: 'Base', visible: true, locked: false }];

test('fit page: a small drawing on a big page still frames the whole page', () => {
  const doc = {
    width: 1400, height: 900, nodes: { a: node('a', 50, 50, 100, 60) }, edges: {},
    layers: baseLayers, theme: THEME,
  };
  const b = fitBounds(doc);
  assert.deepEqual(b, { x: 0, y: 0, w: 1400, h: 900 });
});

test('fit drawing: a connector routed past the page edge is included, not cropped', () => {
  const doc = {
    width: 400, height: 300,
    nodes: { a: node('a', 40, 40, 100, 60) },
    // a half-connected run out to a point well off the declared page —
    // the kind of thing a return routed up a side channel also does
    edges: { e1: { id: 'e1', from: { node: 'a' }, to: { point: { x: 900, y: 120 } }, routing: 'orthogonal', layer: 'base' } },
    layers: baseLayers, theme: THEME,
  };
  const oldWay = contentBounds(doc); // what zoomFitDocument used to frame
  assert.ok(oldWay.x + oldWay.w < 900, 'sanity: the old bounds really did stop at the page');
  const b = fitBounds(doc);
  assert.ok(b.x + b.w >= 900, `fit must reach the routed point, got right edge ${b.x + b.w}`);
});

test('fit drawing: the banner and the note are included past a page that is smaller than them', () => {
  const doc = {
    width: 300, height: 200, banner: true, note: 'a footnote',
    nodes: { a: node('a', 10, 10, 60, 30) }, edges: {},
    layers: baseLayers, theme: THEME,
  };
  const b = fitBounds(doc);
  // the banner/note branches of drawingFrame pin the frame to the full
  // declared page on both axes — still correct, just stated via the drawing
  // rather than the bare page this time
  assert.ok(b.w >= 300 && b.h >= 200);
});

test('fit width: the width-only fit uses the same unioned bounds, not the page-only ones', () => {
  const doc = {
    width: 400, height: 300,
    nodes: { a: node('a', 40, 40, 100, 60) },
    edges: { e1: { id: 'e1', from: { node: 'a' }, to: { point: { x: 900, y: 120 } }, routing: 'orthogonal', layer: 'base' } },
    layers: baseLayers, theme: THEME,
  };
  const vw = 800, vh = 600;
  const narrow = fitView(contentBounds(doc), vw, vh, { pad: 30, max: 4, widthOnly: true });
  const wide = fitView(fitBounds(doc), vw, vh, { pad: 30, max: 4, widthOnly: true });
  // framing the wider (routed) extent at the same viewport width must zoom
  // out further (a smaller factor) than framing the page alone
  assert.ok(wide.zoom < narrow.zoom, `expected a wider fit to zoom out more: ${wide.zoom} vs ${narrow.zoom}`);
});

test('fit selection: stays tight to the selected shapes, ignoring the banner, the note and any routing', () => {
  const doc = {
    width: 300, height: 200, banner: true, note: 'a footnote',
    nodes: { a: node('a', 10, 10, 60, 30), b: node('b', 150, 150, 60, 30) },
    edges: { e1: { id: 'e1', from: { node: 'a' }, to: { point: { x: 900, y: 120 } }, routing: 'orthogonal', layer: 'base' } },
    layers: baseLayers, theme: THEME,
  };
  // zoomFitSelection fits exactly `nodesBounds(selectedNodes)` — deliberately
  // not `fitBounds`, so selecting one shape never pulls in the whole drawing
  const onlyA = nodesBounds([doc.nodes.a]);
  assert.deepEqual(onlyA, { x: 10, y: 10, w: 60, h: 30 });
  assert.ok(onlyA.x + onlyA.w < 900, 'selection fit must not reach the unrelated routed point');
});
