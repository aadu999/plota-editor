/**
 * MOBILE-EDITOR-1 — the editor on phones and tablets.
 *
 *  1. Which arrangement a window gets (`formFactorOf`) is a pure function of
 *     its size and pointer; a desktop with a mouse at 1024–1920 is never
 *     re-arranged, so the toolbar fit tuned for those widths is untouched.
 *  2. Finger arithmetic: pinch keeps the point under the fingers still, taps
 *     and double taps, the sheet's drag-to-close.
 *  3. Touch-sized targets: ports grow under a finger but never overlap.
 *  4. The dark-theme Shapes panel: navy thumbnails are detected as faint.
 *  5. The stylesheet keeps its promises: 16px inputs on touch, reduced motion,
 *     the phone wrappers laid out exactly like the loose toolbar buttons.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

import {
  formFactorOf, panelsOverlay, inspectorFollowsSelection, sheetShouldClose,
  SHEET_CLOSE_PX, EDITOR_VIEWPORT, fitsOnOpen,
} from '../src/ui/responsive.ts';
import { frameView, focusFrame, openView, FOCUS_GAIN, OPEN_GUTTER, OPEN_MAX_ZOOM } from '../src/view/fitFrames.ts';
import { drawingFrame } from '../src/io/pageFit.ts';
import {
  pinchView, isTap, isDoubleTap, pastSlop, TAP_SLOP_PX, DOUBLE_TAP_MS,
} from '../src/canvas/touchGesture.ts';
import { portHandleSizes, portsOverlap, portPitch, PORT_HIT_PX, PORT_HIT_TOUCH_PX } from '../src/canvas/portHandles.ts';
import { inkIsFaint, LIGHT_TILE } from '../src/ui/thumbInk.ts';
import { THEME } from '../src/engine/theme.ts';

const ROOT = new URL('..', import.meta.url).pathname;
const read = (p) => readFileSync(ROOT + p, 'utf8');

// ───────────────────────────────────────────── 1. form factor

test('phones, portrait and landscape, get the phone arrangement', () => {
  for (const [w, h] of [[360, 740], [390, 844], [412, 915], [430, 932]]) {
    assert.equal(formFactorOf(w, h, true), 'phone', `${w}×${h}`);
    assert.equal(formFactorOf(h, w, true), 'phone', `${h}×${w} landscape`);
  }
});

test('tablets get drawers, by width or by finger', () => {
  assert.equal(formFactorOf(768, 1024, true), 'tablet');
  assert.equal(formFactorOf(820, 1180, true), 'tablet');
  assert.equal(formFactorOf(1024, 768, true), 'tablet');
  assert.equal(formFactorOf(1180, 820, true), 'tablet');
  assert.equal(formFactorOf(800, 900, false), 'tablet', 'a narrow desktop window');
});

test('a desktop with a mouse is never re-arranged at the widths the toolbar fit was tuned for', () => {
  for (const [w, h] of [[1024, 768], [1280, 800], [1440, 900], [1920, 1080], [1024, 450]]) {
    assert.equal(formFactorOf(w, h, false), 'desktop', `${w}×${h}`);
  }
  assert.equal(formFactorOf(1366, 1024, true), 'desktop', 'a large touch screen keeps the desktop');
  assert.equal(formFactorOf(0, 0, false), 'desktop', 'unmeasured');
});

test('only the desktop keeps side-by-side panels and an inspector that follows the selection', () => {
  assert.equal(panelsOverlay('desktop'), false);
  assert.equal(panelsOverlay('tablet'), true);
  assert.equal(panelsOverlay('phone'), true);
  assert.equal(inspectorFollowsSelection('desktop'), true);
  assert.equal(inspectorFollowsSelection('phone'), false);
  assert.equal(inspectorFollowsSelection('tablet'), false);
});

test('the editor asks for an edge-to-edge viewport and a keyboard that resizes it', () => {
  assert.match(EDITOR_VIEWPORT, /viewport-fit=cover/);
  assert.match(EDITOR_VIEWPORT, /width=device-width/);
  assert.doesNotMatch(EDITOR_VIEWPORT, /user-scalable=no|maximum-scale/, 'never take zoom away from the reader');
});

// ───────────────────────────────────────────── 2. gestures

const v0 = { x: 40, y: -20, zoom: 0.8 };
const start = { view: v0, a: { x: 100, y: 200 }, b: { x: 200, y: 200 } };
const docAt = (v, p) => ({ x: (p.x - v.x) / v.zoom, y: (p.y - v.y) / v.zoom });

test('a pinch that has not moved is the starting view', () => {
  const v = pinchView(start, start.a, start.b);
  assert.ok(Math.abs(v.x - v0.x) < 1e-9 && Math.abs(v.y - v0.y) < 1e-9 && Math.abs(v.zoom - v0.zoom) < 1e-9);
});

test('pinch zoom follows the finger spread and keeps the drawing under the midpoint', () => {
  const v = pinchView(start, { x: 50, y: 200 }, { x: 250, y: 200 });
  assert.ok(Math.abs(v.zoom - v0.zoom * 2) < 1e-9);
  const before = docAt(v0, { x: 150, y: 200 });
  const after = docAt(v, { x: 150, y: 200 });
  assert.ok(Math.abs(before.x - after.x) < 1e-9 && Math.abs(before.y - after.y) < 1e-9);
});

test('a two-finger drag pans, and the zoom stays inside its limits', () => {
  const v = pinchView(start, { x: 130, y: 260 }, { x: 230, y: 260 });
  assert.ok(Math.abs(v.zoom - v0.zoom) < 1e-9);
  assert.ok(Math.abs(v.x - (v0.x + 30)) < 1e-9 && Math.abs(v.y - (v0.y + 60)) < 1e-9);
  const tiny = pinchView(start, { x: 149, y: 200 }, { x: 151, y: 200 });
  const huge = pinchView(start, { x: -5000, y: 200 }, { x: 5000, y: 200 });
  assert.ok(tiny.zoom >= 0.1 && huge.zoom <= 6);
});

test('taps, double taps and the slop', () => {
  const t = (x, y, ms) => ({ at: { x, y }, t: ms });
  assert.equal(pastSlop({ x: 0, y: 0 }, { x: TAP_SLOP_PX, y: 0 }), false);
  assert.equal(pastSlop({ x: 0, y: 0 }, { x: TAP_SLOP_PX + 1, y: 0 }), true);
  assert.equal(isTap(t(10, 10, 0), t(14, 12, 120)), true);
  assert.equal(isTap(t(10, 10, 0), t(40, 10, 120)), false, 'moved: a drag');
  assert.equal(isTap(t(10, 10, 0), t(10, 10, 900)), false, 'held: a long press');
  assert.equal(isDoubleTap(null, t(0, 0, 0)), false);
  assert.equal(isDoubleTap(t(10, 10, 0), t(20, 18, DOUBLE_TAP_MS)), true);
  assert.equal(isDoubleTap(t(10, 10, 0), t(20, 18, DOUBLE_TAP_MS + 1)), false);
  assert.equal(isDoubleTap(t(10, 10, 0), t(90, 10, 100)), false, 'too far apart');
});

test('a sheet closes on a long drag or a flick, and springs back otherwise', () => {
  assert.equal(sheetShouldClose(SHEET_CLOSE_PX, 2000), true);
  assert.equal(sheetShouldClose(40, 60), true, 'flick');
  assert.equal(sheetShouldClose(40, 400), false, 'slow and short');
  assert.equal(sheetShouldClose(-200, 50), false, 'dragged up');
  assert.equal(sheetShouldClose(Number.NaN, 50), false);
});

// ───────────────────────────────────────────── 3. touch targets

test('ports get a 44px target under a finger, still never reaching a neighbour', () => {
  assert.equal(PORT_HIT_TOUCH_PX * 2, 44);
  const big = portHandleSizes(190, 84, 1, PORT_HIT_TOUCH_PX);
  assert.ok(big.hit > portHandleSizes(190, 84, 1).hit);
  assert.equal(portHandleSizes(190, 84, 1).hit, PORT_HIT_PX, 'the mouse default is unchanged');
  for (const z of [0.18, 0.5, 1, 2, 4]) {
    const s = portHandleSizes(190, 84, z, PORT_HIT_TOUCH_PX);
    assert.equal(portsOverlap(s.hit, portPitch(190, 84)), false, `zoom ${z}`);
  }
});

test('under a finger only the corners scale; the edge midpoints are the ports', () => {
  const src = read('src/canvas/Transform.tsx');
  assert.match(src, /TOUCH_HANDLES = HANDLE_IDS\.filter\(\(\[h\]\) => h\.length === 2\)/);
  assert.match(src, /\(touch \? TOUCH_HANDLES : HANDLE_IDS\)\.map/);
});

// ───────────────────────────────────────────── 4. thumbnails

test('the navy shapes are faint on the dark panel and get the halo; the rest do not', () => {
  const inks = (k) => { const s = THEME.node[k] ?? THEME.node.process; return [s.fill, s.stroke]; };
  for (const k of ['start', 'person', 'actor']) assert.equal(inkIsFaint(inks(k)), true, k);
  assert.equal(inkIsFaint([THEME.node.text.color]), true, 'text');
  for (const k of ['process', 'decision', 'end', 'database', 'note']) assert.equal(inkIsFaint(inks(k)), false, k);
  assert.equal(inkIsFaint(['none', 'transparent']), true, 'nothing painted');
  // and the other way round on the light panel
  for (const k of ['lane', 'group']) assert.equal(inkIsFaint(inks(k), LIGHT_TILE), true, `${k} on light`);
  for (const k of ['start', 'process', 'decision']) assert.equal(inkIsFaint(inks(k), LIGHT_TILE), false, `${k} on light`);
  const css = read('src/ui/responsive.css');
  assert.match(css, /:root:not\(\[data-theme='light'\]\) \.thumb\.faint-ink > g \{\s*filter:/);
});

// ───────────────────────────────────────────── 4b. fit on open, fit to present

const BANNER = 92;
const pageDoc = (nodes, extra = {}) => ({
  width: 1400, height: 900, banner: true, edges: {}, order: Object.keys(nodes),
  nodes: Object.fromEntries(Object.entries(nodes).map(([id, r]) => [id, { id, kind: 'process', ...r }])),
  ...extra,
});
const inView = (v, r, w, h, slack = 0.5) =>
  r.x * v.zoom + v.x >= -slack && r.y * v.zoom + v.y >= -slack &&
  (r.x + r.w) * v.zoom + v.x <= w + slack && (r.y + r.h) * v.zoom + v.y <= h + slack;
// the demo: a narrow drawing on a wide landscape page under a full-width banner
const narrow = () => pageDoc({ a: { x: 300, y: 380, w: 180, h: 50 }, b: { x: 620, y: 850, w: 180, h: 50 } });
const DRAWING = { x: 300, y: 380, w: 500, h: 520 };

test('a phone or tablet opens on the drawing, readable, not on the empty page round it', () => {
  assert.equal(fitsOnOpen('phone'), true);
  assert.equal(fitsOnOpen('tablet'), true);
  assert.equal(fitsOnOpen('desktop'), false);
  const doc = narrow();
  const page = frameView(drawingFrame(doc, BANNER), 390, 680, OPEN_GUTTER, 6);
  const v = openView(doc, 390, 680, BANNER);
  assert.ok(v.zoom / page.zoom >= FOCUS_GAIN, `drawing ${(v.zoom / page.zoom).toFixed(2)}× the whole-page fit`);
  assert.ok(inView(v, DRAWING, 390, 680), 'every shape on screen');
  assert.ok(DRAWING.x * v.zoom + v.x >= OPEN_GUTTER - 1e-6, 'with the 16px margin');
  // the title end came along because it still paid
  assert.ok(inView(v, { x: 0, y: 0, w: 120, h: BANNER }, 390, 680), 'the banner title is on screen');
  // a tiny diagram opens at its real size, not blown up
  const tiny = openView(pageDoc({ a: { x: 600, y: 400, w: 60, h: 30 } }, { banner: false }), 390, 680, BANNER);
  assert.equal(tiny.zoom, OPEN_MAX_ZOOM);
  // Shell fits when the document and the view change together (an open, a
  // page switch) and when the window becomes a phone or tablet
  const shell = read('src/ui/Shell.tsx');
  assert.match(shell, /s\.doc !== p\.doc && s\.view !== p\.view && fitsOnOpen/);
  assert.match(shell, /fitOpenedViewport\(\)/);
  assert.match(read('src/ui/util.ts'), /st\.setView\(openView\(st\.doc, w, h, BANNER_H, routedExtent\)\)/);
});

test('the title end is given up before the drawing gets small; a full page keeps everything', () => {
  // a drawing far from the title: including it would cost the gain
  const far = pageDoc({ a: { x: 900, y: 300, w: 200, h: 500 } });
  const r = focusFrame(far, 390, 844, BANNER);
  assert.equal(r.x, 900, 'the drawing alone');
  // a drawing that fills its page: the whole frame, banner and all
  const full = pageDoc({ a: { x: 40, y: 120, w: 1320, h: 740 } });
  assert.deepEqual(focusFrame(full, 390, 844, BANNER), drawingFrame(full, BANNER));
  // no banner: just the drawing
  const plain = { ...narrow(), banner: false };
  assert.deepEqual(focusFrame(plain, 390, 844, BANNER), DRAWING);
});

test('presentation on a phone uses the same frame as opening', () => {
  const doc = narrow();
  const whole = frameView(drawingFrame(doc, BANNER), 390, 844, 12, 3);
  const r = focusFrame(doc, 390, 844, BANNER, undefined, 12);
  const v = frameView(r, 390, 844, 12, 3);
  assert.ok(v.zoom / whole.zoom >= FOCUS_GAIN);
  assert.equal(r.x, 0);
  assert.equal(r.y, 0);
  // the presenter (loaded with the show) fits each slide with the editor's opening frame
  const pres = read('src/view/present/PresentationMode.tsx');
  assert.match(pres, /frameView\(focusFrame\(doc, w, h, BANNER_H, routedExtent, 12\), w, h, 12, 3\)/);
});

test('a phone has no page-size grips (the stray square at the page edge)', () => {
  assert.match(read('src/canvas/Canvas.tsx'), /<g data-page-resize="">/);
  assert.match(read('src/ui/responsive.css'), /\[data-ff='phone'\] \[data-page-resize\] \{ display: none; \}/);
});

// ───────────────────────────────────────────── 5. stylesheet promises

test('the responsive stylesheet keeps its promises', () => {
  const css = read('src/ui/responsive.css');
  assert.match(css, /--fs-touch: 16px/);
  assert.match(css, /\[data-pointer='coarse'\] \.shell \.inp,[\s\S]*?font-size: var\(--fs-touch\)/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(css, /env\(safe-area-inset-bottom/);
  // the wrappers the phone hides are laid out like the loose buttons they hold
  const tb = read('src/ui/styles.css');
  assert.match(tb, /\.tb-left, \.tb-right \{ display: flex; align-items: center; gap: 6px;/);
  assert.match(css, /\.tb-new, \.tb-file \{ display: flex; align-items: center; gap: 6px; flex: none; \}/);
  // every arrangement rule is scoped, so a desktop is not re-styled by accident
  const unscopedLayout = css.split('\n').filter((l) => /^\.(left|right|shell|toolbar|statusbar)\b/.test(l) && !/focus-visible/.test(l));
  assert.deepEqual(unscopedLayout, []);
  // the editor's stylesheets load in this order: chrome, then responsive
  const shell = read('src/ui/Shell.tsx');
  assert.ok(shell.indexOf("import './styles.css'") < shell.indexOf("import './responsive.css'"));
});
