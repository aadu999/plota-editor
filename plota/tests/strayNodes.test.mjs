/**
 * The stray empty shape, and the page that chased it.
 *
 * Reported as "the canvas is expanding beyond expected": every screenshot had a
 * small empty shape with a selection outline sitting alone near the right edge
 * of the page, hundreds of units from the drawing, with no text and no
 * connector on it, and the Inspector said "About 49% of the page is empty".
 *
 * Driving the real app found the gesture. `Canvas.tsx` mounts `onDoubleClick`
 * on the SVG root, and a `dblclick` is retargeted there by pointer capture, so
 * a double-click anywhere on the canvas's own chrome — the page-resize bands
 * along the right and bottom edges, the corner handle, a quick-add ghost, a
 * spacing grip — arrived at the background handler, which hit-tested, found no
 * node (chrome is not a node) and created one. Measured in Chromium on a new
 * 1400×900 auto-sizing document with two shapes on it: eight double-clicks on
 * the right-edge resize band left eight empty `process` nodes centred on the
 * page's right edge and walked the page 1400 → 1540 → … → 2520, because each
 * new node grew the page, which moved the band the user was aiming at further
 * right. `pageNotice` then said 46% of the page was empty.
 *
 * Sweeping the same battery of gestures across the canvas found a second maker
 * of empty shapes with the same "I never made that" character: a bare click on
 * a connector port. Ports are 9 px dots that appear on hover, and `onUp` read
 * the press that never moved as a connector dragged to empty space, so it
 * created a shape and wired it to the one under the pointer. Measured on the
 * microservices template: one click on the `sync` group's port added an empty
 * 190×84 `process` at 745,68.
 *
 * All of it is asserted here: the press bookkeeping that decides whether a
 * double-click was really on the background and whether a press became a drag
 * (`src/canvas/surfacePress.ts`), and the store behaviour that used to ratchet.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { useEditor, emptyDoc } from '../src/engine/store.ts';
import { DEFAULT_MARGIN, diagnosePage, pageNotice } from '../src/io/pageFit.ts';
import {
  CONNECT_MIN_DRAG, NO_PRESSES, doubleOnBackground, movedEnough, onBackground, pressed,
} from '../src/canvas/surfacePress.ts';

const ed = () => useEditor.getState();

/** One press that reached the background handler. */
const background = (p) => onBackground(pressed(p));
/** One press swallowed by chrome, which stops propagation before the root. */
const chrome = (p) => pressed(p);

test('a double-click counts as "on the page" only when both presses were', () => {
  assert.equal(doubleOnBackground(NO_PRESSES), false, 'nothing pressed yet');

  let p = background(background(NO_PRESSES));
  assert.equal(doubleOnBackground(p), true, 'two presses on bare canvas');

  p = background(chrome(NO_PRESSES));
  assert.equal(doubleOnBackground(p), false,
    'the first press was on a resize band — the second landing on canvas does not redeem it');

  p = chrome(background(NO_PRESSES));
  assert.equal(doubleOnBackground(p), false,
    'the second press was on chrome, which is the page-resize-band case');

  p = chrome(chrome(NO_PRESSES));
  assert.equal(doubleOnBackground(p), false);
});

test('the pair is a two-slot window, so an old background press cannot vouch for a new gesture', () => {
  // the quick-add ghost case: click the ghost, it fires and moves, then the
  // second click of the same double-click lands on bare canvas behind it
  let p = background(background(NO_PRESSES));
  assert.equal(doubleOnBackground(p), true);
  p = background(chrome(p));
  assert.equal(doubleOnBackground(p), false, 'the ghost press is still in the window');
  p = background(p);
  assert.equal(doubleOnBackground(p), true, 'and out of it one press later');
});

test('a lone empty shape near the page edge no longer walks the page out', () => {
  // exactly the measured gesture, replayed through the store: the shape the
  // stray double-click created, centred on the right-hand page edge
  const d = emptyDoc('stray');
  for (const [id, y] of [['a', 208], ['b', 408], ['c', 608]]) {
    d.nodes[id] = { id, kind: 'process', x: 205, y, w: 190, h: 84,
                    text: id, styleKey: 'process', layer: 'base' };
    d.order.push(id);
  }
  ed().loadDoc(d);
  assert.deepEqual([ed().doc.width, ed().doc.height], [1400, 900]);

  ed().addNode('process', { x: ed().doc.width, y: 450 });
  assert.deepEqual([ed().doc.width, ed().doc.height], [1400, 900],
    'the page stays the size the user chose');

  const dg = diagnosePage(ed().doc);
  assert.equal(dg.clipped, 1, 'the stray is off the page, and counted');
  assert.match(pageNotice(dg), /1 shape extends past the 1400×900 page/,
    'and reported rather than chased');

  // and the page the stray would have demanded is available on request: the
  // Inspector's fit button is unchanged, because a fit is a thing the user asks
  // for and auto-sizing is a thing that happens to them
  // (addNode snaps the new shape's top-left to the visible grid, so its right
  // edge is read back rather than assumed to be 1400 + w/2 = 1495)
  const stray = ed().doc.order[ed().doc.order.length - 1];
  const sn = ed().doc.nodes[stray];
  assert.ok(sn.x + sn.w > 1400 + 60, `the stray still sits across the page edge (right edge ${sn.x + sn.w})`);
  assert.ok(dg.suggestion.w >= sn.x + sn.w + DEFAULT_MARGIN, `fit still offers ${dg.suggestion.w}`);

  // dragging the stray back into the body lets the page follow it again
  ed().mutate('Move', (dd) => { dd.nodes[stray].x = 700; });
  assert.equal(diagnosePage(ed().doc).clipped, 0);
});

test('a shape the user really did put out there is still followed, and undoes in one step', () => {
  const d = emptyDoc('one shape');
  d.nodes.a = { id: 'a', kind: 'process', x: 100, y: 100, w: 160, h: 70,
                text: 'a', styleKey: 'process', layer: 'base' };
  d.order.push('a');
  ed().loadDoc(d);

  const before = ed().past.length;
  ed().addNode('process', { x: 2400, y: 200 });
  assert.ok(ed().doc.width > 2400, `two shapes are not one outlier: page grew to ${ed().doc.width}`);
  assert.equal(ed().past.length, before + 1, 'one undo step for the insert and the page it caused');
  assert.equal(diagnosePage(ed().doc).clipped, 0);
});

test('a port press that never moved is a click, and a click draws no connector', () => {
  const port = { x: 400, y: 300 };
  assert.equal(movedEnough(port, port, 1), false, 'a press and a release in the same place');
  assert.equal(movedEnough(port, { x: 402, y: 301 }, 1), false, 'the wobble of a click');
  assert.equal(movedEnough(port, { x: 420, y: 300 }, 1), true, 'a connector actually dragged out');

  // the threshold is what the hand moved, not what the document did, so it is
  // the same gesture at every zoom
  const short = { x: port.x + CONNECT_MIN_DRAG, y: port.y };
  assert.equal(movedEnough(port, short, 1), true);
  assert.equal(movedEnough(port, short, 0.25), false, 'zoomed out, that is one screen pixel');
  assert.equal(movedEnough(port, { x: port.x + 1, y: port.y }, 4), true, 'and zoomed in, four');
});
