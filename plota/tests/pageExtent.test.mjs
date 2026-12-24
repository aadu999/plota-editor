/**
 * The page and the view around everything drawn, connectors and labels
 * included.
 *
 * Measured in the app on PHM (105 shapes, 157 connectors): pasted below an
 * existing chart, the page grew to the arrivals' shapes only, so connectors
 * routed past the outermost shape ran 9 px from the edge and the view stayed
 * where it was, 11 times smaller than the page; typed into the code pane on a
 * blank page, a small chart sat in a corner of the 1400×900 sheet; and "zoom
 * to fit" framed the shapes' box, cutting off whatever ran past it.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AUTO_MARGIN, ARRIVAL_MIN_W, drawingFrame, fitPageToExtent, growPageToExtent, noteRoom, placeArrival,
} from '../src/io/pageFit.ts';

const node = (id, x, y, w = 120, h = 60) => ({ id, kind: 'process', x, y, w, h, text: id });
const doc = (nodes, o = {}) => ({
  id: 'd', title: 't', width: 1400, height: 900, nodes: Object.fromEntries(nodes.map((n) => [n.id, n])),
  edges: {}, order: nodes.map((n) => n.id), layers: [], theme: {}, ...o,
});

test('the page grows to hold what is routed past the outermost shape, and never shrinks', () => {
  const d = doc([node('a', 40, 140)], { width: 400, height: 300 });
  assert.equal(growPageToExtent(d, () => ({ x: 610, y: 455 })), true);
  assert.equal(d.width, 610 + AUTO_MARGIN);
  assert.equal(d.height, 455 + AUTO_MARGIN);
  assert.equal(growPageToExtent(d, () => ({ x: 100, y: 100 })), false, 'a smaller extent leaves the page alone');
  assert.equal(d.width, 650);
});

test('the note keeps its room below a grown page', () => {
  const d = doc([node('a', 40, 140)], { width: 400, height: 300, note: 'Source: field data' });
  growPageToExtent(d, () => ({ x: 610, y: 455 }));
  assert.equal(d.height, 455 + AUTO_MARGIN + noteRoom(d));
});

test('a first drawing fits its page, shrinking the blank sheet, never below the banner width', () => {
  const d = doc([node('a', 40, 140)]);
  fitPageToExtent(d, () => ({ x: 882, y: 650 }));
  assert.deepEqual([d.width, d.height], [882 + AUTO_MARGIN, 650 + AUTO_MARGIN]);
  fitPageToExtent(d, () => ({ x: 200, y: 250 }));
  assert.equal(d.width, ARRIVAL_MIN_W);
});

test('an automatic page re-bases on the fitted size', () => {
  const d = doc([node('a', 40, 140)], { autoPage: { on: true, baseW: 1400, baseH: 900 } });
  fitPageToExtent(d, () => ({ x: 882, y: 650 }));
  assert.deepEqual([d.autoPage.baseW, d.autoPage.baseH], [d.width, d.height]);
});

test('content seated below a drawing gets a page that holds its connectors too', () => {
  const d = doc([node('old', 40, 140), node('new', 0, 0)], { width: 600, height: 400 });
  const r = placeArrival(d, { nodes: ['new'], edges: [] }, 92, {
    extent: (x) => ({ x: x.nodes.new.x + 120 + 300, y: x.nodes.new.y + 60 + 50 }),
  });
  assert.equal(r, 'below');
  const n = d.nodes.new;
  assert.ok(d.width >= n.x + 120 + 300 + AUTO_MARGIN, 'the routed run to the right is on the page');
  assert.ok(d.height >= n.y + 60 + 50 + AUTO_MARGIN, 'and so is the one below');
});

test('fit frames the shapes, what is routed from them, the banner and the note', () => {
  const d = doc([node('a', 100, 140), node('b', 400, 300)], { width: 900, height: 700, banner: true });
  const f = drawingFrame(d, 92, () => ({ x: 640, y: 420 }));
  assert.deepEqual(f, { x: 0, y: 0, w: 900, h: 420 }, 'the banner spans the page; the routes reach 420');
  const plain = drawingFrame({ ...d, banner: false }, 92, () => ({ x: 640, y: 420 }));
  assert.deepEqual(plain, { x: 100, y: 140, w: 540, h: 280 });
  const noted = drawingFrame({ ...d, banner: false, note: 'n' }, 92);
  assert.equal(noted.y + noted.h, 700, 'the note sits at the foot of the page');
  assert.equal(drawingFrame(doc([]), 92), null);
});
