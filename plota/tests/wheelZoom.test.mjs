/**
 * Wheel and trackpad zoom: proportion, coalescing, anchoring, easing.
 *
 * Reported: "the zoom control via trackpad and mouse must be improved". A
 * pinch was about eight times slower than the fingers, every one of a
 * trackpad's many events per frame was its own redraw, and a mouse notch
 * jumped. `src/view/wheelZoom.ts` decides all of it without a DOM.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  EMPTY_BATCH, MAX_EVENT_STEP, MAX_FRAME_STEP, NOTCH_MS, NOTCH_STEP, PINCH_RATE,
  addWheel, applyWheel, createWheelCoalescer, easeOut, viewBetween, wheelKind, wheelPixels,
  zoomAt, zoomStepOf,
} from '../src/view/wheelZoom.ts';
import { wheelZoomFactor } from '../src/ui/viewportZoomInput.ts';
import { ZOOM_MAX, ZOOM_MIN } from '../src/view/zoom.ts';

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);
const at = { x: 300, y: 200 };
const ev = (deltaY, o = {}) => ({ deltaX: 0, deltaY, deltaMode: 0, zoom: true, at, ...o });
/** document point under a screen point */
const docAt = (v, p) => ({ x: (p.x - v.x) / v.zoom, y: (p.y - v.y) / v.zoom });

// ───────────────────────────────────────────── what kind of wheel is it
test('an unmodified wheel pans; a modified one zooms, small deltas as a pinch', () => {
  assert.equal(wheelKind(ev(-3, { zoom: false })), 'pan');
  assert.equal(wheelKind(ev(-3)), 'pinch');
  assert.equal(wheelKind(ev(-12.5)), 'pinch');
  assert.equal(wheelKind(ev(-100)), 'notch');
  assert.equal(wheelKind(ev(120)), 'notch');
  assert.equal(wheelKind(ev(-3, { deltaMode: 1 })), 'notch', 'a line-mode delta is a mouse');
  assert.equal(wheelPixels(3, 1), 48);
  assert.equal(wheelPixels(1, 2), 400);
});

// ───────────────────────────────────────────── proportion
test('a pinch tracks the fingers: deltaY = −100·ln(scale) gives back the scale', () => {
  for (const scale of [1.02, 1.1, 0.95, 0.8]) {
    const deltaY = -100 * Math.log(scale);
    near(Math.exp(zoomStepOf(ev(deltaY))), scale, 1e-12);
  }
  near(zoomStepOf(ev(-4)), 4 * PINCH_RATE);
});

test('a pinch gesture is proportional: twice the travel, the square of the factor', () => {
  let a = EMPTY_BATCH, b = EMPTY_BATCH;
  for (let i = 0; i < 5; i++) a = addWheel(a, ev(-2));
  for (let i = 0; i < 10; i++) b = addWheel(b, ev(-2));
  near(Math.exp(b.zoom), Math.exp(a.zoom) ** 2, 1e-12);
});

test('a mouse notch is a fixed, modest step in each direction', () => {
  near(Math.exp(zoomStepOf(ev(-100))), 1.15, 1e-12);
  near(Math.exp(zoomStepOf(ev(100))), 1 / 1.15, 1e-12);
  near(zoomStepOf(ev(-3, { deltaMode: 1 })), (48 / 100) * NOTCH_STEP);
  // in then out returns exactly
  near(zoomStepOf(ev(-100)) + zoomStepOf(ev(100)), 0);
});

test('no single event and no single frame zooms wildly', () => {
  near(zoomStepOf(ev(-5000)), MAX_EVENT_STEP);
  near(zoomStepOf(ev(5000)), -MAX_EVENT_STEP);
  let b = EMPTY_BATCH;
  for (let i = 0; i < 10; i++) b = addWheel(b, ev(-400));
  near(b.zoom, MAX_FRAME_STEP);
});

test('the single-event factor the chrome uses is the same rule', () => {
  near(wheelZoomFactor(-100, 0), 1.15, 1e-12);
  near(wheelZoomFactor(-4, 0), Math.exp(0.04), 1e-12);
});

// ───────────────────────────────────────────── coalescing
test('one frame of events folds into one batch: zoom summed, pan summed, latest anchor', () => {
  let b = EMPTY_BATCH;
  b = addWheel(b, ev(-2, { at: { x: 10, y: 10 } }));
  b = addWheel(b, ev(-3, { at: { x: 12, y: 11 } }));
  b = addWheel(b, { deltaX: 5, deltaY: 7, deltaMode: 0, zoom: false, at: { x: 0, y: 0 } });
  b = addWheel(b, { deltaX: -1, deltaY: 2, deltaMode: 0, zoom: false, at: { x: 0, y: 0 } });
  near(b.zoom, 5 * PINCH_RATE);
  assert.equal(b.panX, -4);
  assert.equal(b.panY, -9);
  assert.deepEqual(b.at, { x: 12, y: 11 }, 'a pan does not move the zoom anchor');
  assert.equal(b.events, 4);
  assert.equal(b.notch, false);
  assert.equal(addWheel(b, ev(-100)).notch, true);
});

test('applying a batch zooms about the pointer: the point under it stays put', () => {
  const view = { x: 37, y: -12, zoom: 1.35 };
  let b = EMPTY_BATCH;
  for (let i = 0; i < 6; i++) b = addWheel(b, ev(-3));
  const next = applyWheel(view, b);
  near(next.zoom, 1.35 * Math.exp(18 * PINCH_RATE), 1e-12);
  const p0 = docAt(view, at), p1 = docAt(next, at);
  near(p0.x, p1.x, 1e-9);
  near(p0.y, p1.y, 1e-9);
});

test('at the zoom limits the anchor still holds and the zoom clamps', () => {
  const v = zoomAt({ x: 5, y: 9, zoom: 5 }, 50, at);
  assert.equal(v.zoom, ZOOM_MAX);
  near(docAt(v, at).x, docAt({ x: 5, y: 9, zoom: 5 }, at).x);
  assert.equal(zoomAt({ x: 0, y: 0, zoom: 0.2 }, 0.001, at).zoom, ZOOM_MIN);
});

// ───────────────────────────────────────────── easing path
test('viewBetween keeps a pure zoom anchored on every frame and ends exactly', () => {
  const a = { x: 40, y: 40, zoom: 1 };
  const b = zoomAt(a, 2.3, at);
  for (const t of [0, 0.1, 0.25, 0.5, 0.9, 1]) {
    const v = viewBetween(a, b, at, t);
    near(docAt(v, at).x, docAt(a, at).x, 1e-9);
    near(docAt(v, at).y, docAt(a, at).y, 1e-9);
  }
  near(viewBetween(a, b, at, 0.5).zoom, Math.sqrt(2.3), 1e-12, 'geometric midpoint');
  assert.deepEqual(viewBetween(a, b, at, 1), b);
  assert.deepEqual(viewBetween(a, b, at, 0), a);
  assert.equal(easeOut(0), 0);
  assert.equal(easeOut(1), 1);
  assert.ok(easeOut(0.5) > 0.5, 'responds at once, settles softly');
});

// ───────────────────────────────────────────── the coalescer
function harness(view0 = { x: 0, y: 0, zoom: 1 }) {
  let view = view0;
  let frames = [];
  let id = 0;
  const writes = [];
  const c = createWheelCoalescer({
    read: () => view,
    write: (v) => { view = v; writes.push(v); },
    frame: (cb) => { frames.push(cb); return ++id; },
    cancelFrame: () => { frames = []; },
  });
  return {
    c, writes,
    get view() { return view; },
    set view(v) { view = v; },
    flush(now) { const f = frames; frames = []; f.forEach((cb) => cb(now)); },
    get pending() { return frames.length; },
  };
}

test('many pinch events in one frame are one viewport write', () => {
  const h = harness();
  for (let i = 0; i < 8; i++) h.c.push(ev(-2));
  assert.equal(h.pending, 1, 'one frame requested, however many events');
  assert.equal(h.writes.length, 0, 'nothing written until the frame');
  h.flush(1000);
  assert.equal(h.writes.length, 1);
  near(h.view.zoom, Math.exp(16 * PINCH_RATE), 1e-12);
  assert.equal(h.pending, 0, 'a pinch does not keep the frame loop running');
});

test('a mouse notch eases to its target over a short run of frames, anchored', () => {
  const h = harness({ x: 10, y: 20, zoom: 1 });
  const p0 = docAt(h.view, at);
  h.c.push(ev(-100));
  let now = 1000;
  h.flush(now);
  assert.ok(h.view.zoom > 1 && h.view.zoom < 1.15, 'moves on the first frame, not all the way');
  let guard = 0;
  while (h.pending && guard++ < 50) { now += 16; h.flush(now); }
  near(h.view.zoom, 1.15, 1e-12);
  assert.ok(guard * 16 <= NOTCH_MS + 32, 'the ease is short');
  for (const w of h.writes) near(docAt(w, at).x, p0.x, 1e-9);
});

test('notches in quick succession accumulate instead of restarting', () => {
  const h = harness();
  let now = 1000;
  h.c.push(ev(-100)); h.flush(now);
  now += 16; h.c.push(ev(-100)); h.flush(now);
  now += 16; h.c.push(ev(-100)); h.flush(now);
  let guard = 0;
  while (h.pending && guard++ < 50) { now += 16; h.flush(now); }
  near(h.view.zoom, 1.15 ** 3, 1e-9);
});

test('somebody else moving the view cancels an ease rather than fighting it', () => {
  const h = harness();
  h.c.push(ev(-100)); h.flush(1000);
  h.view = { x: 500, y: 500, zoom: 0.5 }; // e.g. a fit or a pan drag
  h.flush(1016);
  assert.deepEqual(h.view, { x: 500, y: 500, zoom: 0.5 });
  assert.equal(h.pending, 0);
});

test('a pinch arriving mid-ease continues from the displayed view, not the ease target (decision 7)', () => {
  const h = harness();
  h.c.push(ev(-100)); // a notch starts a ~110ms ease toward 1.15×
  h.flush(1000);
  assert.ok(h.view.zoom > 1 && h.view.zoom < 1.15, 'still mid-ease, not at the target yet');

  // the exact ease the coalescer is running, reconstructed from the same
  // primitives it uses internally (`t0 = now - one frame`, target = zoomAt)
  const from = { x: 0, y: 0, zoom: 1 };
  const to = zoomAt(from, from.zoom * Math.exp(NOTCH_STEP), at);
  const t0 = 1000 - 16;

  h.c.push({ deltaX: 0, deltaY: -3, deltaMode: 0, zoom: true, at }); // a pinch, mid-ease
  h.flush(1016);
  const result = h.view;
  assert.equal(h.pending, 0, 'the pinch lands the ease; nothing keeps running after it');

  // what the ease would actually be showing at the instant the pinch lands —
  // the fix continues from here; the bug continued from `to` instead
  const shownAtPinch = viewBetween(from, to, at, easeOut((1016 - t0) / NOTCH_MS));
  const pinchFactor = Math.exp(3 * PINCH_RATE);
  near(result.zoom, shownAtPinch.zoom * pinchFactor, 1e-9);
  assert.notEqual(result.zoom, to.zoom * pinchFactor, 'must not have snapped to the unfinished target first');
  // the anchor point itself never jumps regardless of which view it started from
  near(docAt(result, at).x, docAt(shownAtPinch, at).x, 1e-9);
  near(docAt(result, at).y, docAt(shownAtPinch, at).y, 1e-9);
});

test('cancel drops pending input', () => {
  const h = harness();
  h.c.push(ev(-2));
  h.c.cancel();
  h.flush(1000);
  assert.equal(h.writes.length, 0);
});
