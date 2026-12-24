/**
 * Wheel and trackpad input → viewport, one update per animation frame.
 *
 * Reported: "the zoom control via trackpad and mouse must be improved". Three
 * things were wrong, and all three are decided here, without a DOM, so they
 * are unit-tested (`tests/wheelZoom.test.mjs`):
 *
 * 1. Proportion. A trackpad pinch arrives as ctrl+wheel events whose deltaY
 *    is about −100·ln(scale) — Chrome and Safari both synthesise it that way —
 *    so `exp(−deltaY / 100)` IS the pinch, and the content tracks the fingers.
 *    The old single rate (0.0013 per px) made a pinch about eight times slower
 *    than the fingers, while a mouse notch (deltaY ≈ ±100, or a line-mode
 *    delta) needs a fixed, modest step instead. `wheelKind` tells them apart.
 * 2. Coalescing. A trackpad fires several wheel events per frame, and each one
 *    used to be its own store update and its own redraw. `addWheel` folds
 *    every event that lands within one frame into a single batch.
 * 3. Smoothness. A mouse notch jumped 14 % in one frame; it now eases over a
 *    short interpolation that keeps the point under the pointer fixed.
 */
import type { Viewport } from '../engine/types';
import { clampZoom } from './zoom';

export type Vec2 = { x: number; y: number };

/** One wheel event, already in stage (canvas-relative) coordinates. */
export interface WheelInput {
  deltaX: number;
  deltaY: number;
  /** DOM `deltaMode`: 0 pixels, 1 lines, 2 pages */
  deltaMode: number;
  /** ctrl or meta held — a pinch or a modified wheel, i.e. a zoom */
  zoom: boolean;
  /** pointer position, relative to the canvas */
  at: Vec2;
}

export const LINE_PX = 16;
export const PAGE_PX = 400;
/** A zoom delta at least this large (in px) is a mouse notch, not a pinch. */
export const NOTCH_PX = 50;
/** ln(zoom) per pixel of pinch: exp(−deltaY / 100) is the finger scale. */
export const PINCH_RATE = 0.01;
/** ln(zoom) per notch of 100 px — ×1.15, close to the old 14 % step. */
export const NOTCH_STEP = Math.log(1.15);
/** No single event, and no single frame, zooms by more than this (ln). */
export const MAX_EVENT_STEP = 0.5;
export const MAX_FRAME_STEP = 0.7;

export const wheelPixels = (delta: number, mode: number): number =>
  mode === 1 ? delta * LINE_PX : mode === 2 ? delta * PAGE_PX : delta;

export type WheelKind = 'pan' | 'pinch' | 'notch';

/**
 * A modified wheel is a zoom. A pinch is a run of small pixel deltas; a mouse
 * notch is a line-mode delta or a single large pixel one.
 */
export function wheelKind(e: Pick<WheelInput, 'deltaY' | 'deltaMode' | 'zoom'>): WheelKind {
  if (!e.zoom) return 'pan';
  if (e.deltaMode !== 0) return 'notch';
  return Math.abs(e.deltaY) >= NOTCH_PX ? 'notch' : 'pinch';
}

const clampStep = (s: number, lim: number): number => Math.max(-lim, Math.min(lim, s));

/** ln of the zoom factor one zoom event asks for (positive = zoom in). */
export function zoomStepOf(e: Pick<WheelInput, 'deltaY' | 'deltaMode' | 'zoom'>): number {
  const px = wheelPixels(e.deltaY, e.deltaMode);
  if (wheelKind(e) === 'notch') return clampStep(-(px / 100) * NOTCH_STEP, MAX_EVENT_STEP);
  return clampStep(-px * PINCH_RATE, MAX_EVENT_STEP);
}

/** Everything one frame's wheel events ask of the viewport. */
export interface WheelBatch {
  /** ln of the zoom factor */
  zoom: number;
  /** screen-space pan, in px */
  panX: number;
  panY: number;
  /** where the zoom is anchored — the latest pointer position */
  at: Vec2 | null;
  /** the zoom came (at least partly) from a mouse notch, so it may ease */
  notch: boolean;
  events: number;
}

export const EMPTY_BATCH: WheelBatch = { zoom: 0, panX: 0, panY: 0, at: null, notch: false, events: 0 };

/** Fold one event into the frame's batch. Pure. */
export function addWheel(b: WheelBatch, e: WheelInput): WheelBatch {
  const kind = wheelKind(e);
  if (kind === 'pan') {
    return {
      ...b,
      panX: b.panX - wheelPixels(e.deltaX, e.deltaMode),
      panY: b.panY - wheelPixels(e.deltaY, e.deltaMode),
      events: b.events + 1,
    };
  }
  return {
    ...b,
    zoom: clampStep(b.zoom + zoomStepOf(e), MAX_FRAME_STEP),
    at: e.at,
    notch: b.notch || kind === 'notch',
    events: b.events + 1,
  };
}

/** The viewport a batch leads to: pan first, then zoom about the pointer. */
export function applyWheel(view: Viewport, b: WheelBatch): Viewport {
  let v: Viewport = { x: view.x + b.panX, y: view.y + b.panY, zoom: view.zoom };
  if (b.zoom && b.at) v = zoomAt(v, v.zoom * Math.exp(b.zoom), b.at);
  return v;
}

/** `zoomAbout` with the clamp applied first, so the anchor stays exact at the limits. */
export function zoomAt(view: Viewport, z: number, at: Vec2): Viewport {
  const nz = clampZoom(z);
  const k = nz / (view.zoom || 1);
  return { zoom: nz, x: at.x - (at.x - view.x) * k, y: at.y - (at.y - view.y) * k };
}

/**
 * Interpolate between two views about a screen anchor: the zoom moves
 * geometrically (equal ratios per frame, which is what reads as a constant
 * speed) and the document point under the anchor moves linearly. When both
 * views share that point — a pure zoom about the pointer — it never moves.
 * `t` is already eased.
 */
export function viewBetween(a: Viewport, b: Viewport, at: Vec2, t: number): Viewport {
  if (t <= 0) return a;
  if (t >= 1) return b;
  const z = a.zoom * Math.pow(b.zoom / a.zoom, t);
  const wa = { x: (at.x - a.x) / a.zoom, y: (at.y - a.y) / a.zoom };
  const wb = { x: (at.x - b.x) / b.zoom, y: (at.y - b.y) / b.zoom };
  const w = { x: wa.x + (wb.x - wa.x) * t, y: wa.y + (wb.y - wa.y) * t };
  return { zoom: z, x: at.x - w.x * z, y: at.y - w.y * z };
}

/** ease-out cubic: a notch responds at once and settles softly */
export const easeOut = (t: number): number => 1 - Math.pow(1 - Math.max(0, Math.min(1, t)), 3);

/** How long a notch eases. Short: the wheel is a direct control. */
export const NOTCH_MS = 110;
const FRAME_MS = 16;

export interface WheelDriver {
  read(): Viewport;
  write(v: Viewport): void;
  /** frame scheduler; tests drive it by hand */
  frame(cb: (now: number) => void): number;
  cancelFrame(id: number): void;
  /** called before the first update of a burst — e.g. to stop a fit animation */
  onStart?(): void;
}

/**
 * Coalesce wheel events into at most one viewport write per frame, and ease
 * mouse notches. A pinch or a pan lands on the next frame unchanged; a notch
 * retargets the in-flight ease, so a fast run of notches accumulates instead
 * of each one restarting from wherever the last one had got to.
 */
export function createWheelCoalescer(d: WheelDriver) {
  let batch: WheelBatch = EMPTY_BATCH;
  let queued = 0;
  /** an in-flight notch ease */
  let ease: { from: Viewport; to: Viewport; at: Vec2; t0: number } | null = null;
  /** what this coalescer last wrote, to notice anybody else moving the view */
  let last: Viewport | null = null;
  const write = (v: Viewport): void => { last = v; d.write(v); };
  const same = (a: Viewport, b: Viewport): boolean => a.x === b.x && a.y === b.y && a.zoom === b.zoom;

  const tick = (now: number): void => {
    queued = 0;
    const b = batch;
    batch = EMPTY_BATCH;
    // a pan drag, a fit or a page switch moved the view under an ease: theirs wins
    if (ease && last && !same(d.read(), last)) ease = null;
    if (b.events) {
      if (b.notch && b.zoom && b.at) {
        // retarget: continue from where the screen is, aim past the old target
        const base = ease ? ease.to : d.read();
        const panned = { ...base, x: base.x + b.panX, y: base.y + b.panY };
        const to = zoomAt(panned, panned.zoom * Math.exp(b.zoom), b.at);
        const cur = d.read();
        // started one frame in, so the notch moves on the frame it arrives
        ease = { from: { ...cur, x: cur.x + b.panX, y: cur.y + b.panY }, to, at: b.at, t0: now - FRAME_MS };
      } else if (ease) {
        // A pinch or a pan arriving mid-ease continues from where the view is
        // actually *displayed* right now — not from the ease's still-unfinished
        // target. Jumping to the target first made a pinch that started a few
        // frames into a notch's ease visibly snap the drawing ahead before the
        // pinch's own motion began.
        const t = (now - ease.t0) / NOTCH_MS;
        const shown = t >= 1 ? ease.to : viewBetween(ease.from, ease.to, ease.at, easeOut(t));
        const to = applyWheel(shown, b);
        ease = null;
        write(to);
      } else {
        write(applyWheel(d.read(), b));
      }
    }
    if (ease) {
      const t = (now - ease.t0) / NOTCH_MS;
      if (t >= 1) { write(ease.to); ease = null; }
      else {
        write(viewBetween(ease.from, ease.to, ease.at, easeOut(t)));
        queued = d.frame(tick);
      }
    }
  };

  return {
    push(e: WheelInput): void {
      if (!batch.events && !queued && !ease) d.onStart?.();
      batch = addWheel(batch, e);
      if (!queued) queued = d.frame(tick);
    },
    /** drop anything pending — e.g. another control took the viewport */
    cancel(): void {
      if (queued) d.cancelFrame(queued);
      queued = 0;
      batch = EMPTY_BATCH;
      ease = null;
    },
    get busy(): boolean { return !!queued || !!ease; },
  };
}
