/**
 * The arithmetic of a finger on the canvas: pinch, tap, double tap, long press.
 *
 * Pure, so `tests/mobileEditor.test.mjs` can pin it; `useTouchGestures.ts` is
 * the DOM plumbing around it.
 */
import type { Vec, Viewport } from '../engine/types';
import { clampZoom } from '../view/zoom';

/** How far a finger may wander (CSS px) and still be a tap or a long press. */
export const TAP_SLOP_PX = 10;
/** Held this long without moving, a press opens the context menu. */
export const LONG_PRESS_MS = 520;
/** Two taps this close in time… */
export const DOUBLE_TAP_MS = 320;
/** …and in space are one double tap. */
export const DOUBLE_TAP_PX = 32;
/** A touch shorter than this that did not move is a tap. */
export const TAP_MAX_MS = 350;

const dist = (a: Vec, b: Vec): number => Math.hypot(a.x - b.x, a.y - b.y);
const mid = (a: Vec, b: Vec): Vec => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

export interface PinchStart {
  view: Viewport;
  /** the two fingers when the pinch began, in canvas-local CSS px */
  a: Vec;
  b: Vec;
}

/**
 * The view for a pinch in progress.
 *
 * The drawing point that was under the fingers' midpoint when the pinch began
 * stays under their midpoint now, and the zoom follows the ratio of the finger
 * spread — so a pinch both zooms and pans, the way every map does, and
 * spreading the fingers back to where they started returns the exact view.
 */
export function pinchView(start: PinchStart, a: Vec, b: Vec): Viewport {
  const d0 = Math.max(1, dist(start.a, start.b));
  const d1 = Math.max(1, dist(a, b));
  const z0 = start.view.zoom;
  const zoom = clampZoom(z0 * (d1 / d0));
  const m0 = mid(start.a, start.b);
  const m1 = mid(a, b);
  const docX = (m0.x - start.view.x) / z0;
  const docY = (m0.y - start.view.y) / z0;
  return { x: m1.x - docX * zoom, y: m1.y - docY * zoom, zoom };
}

/** Whether a finger has moved far enough to be a drag rather than a press. */
export const pastSlop = (from: Vec, to: Vec, slop = TAP_SLOP_PX): boolean => dist(from, to) > slop;

export interface Tap { at: Vec; t: number }

/** Whether `cur` completes a double tap begun by `prev`. */
export function isDoubleTap(prev: Tap | null, cur: Tap): boolean {
  if (!prev) return false;
  return cur.t - prev.t <= DOUBLE_TAP_MS && cur.t >= prev.t && dist(prev.at, cur.at) <= DOUBLE_TAP_PX;
}

/** Whether a finger that went down at `down` and came up at `up` was a tap. */
export function isTap(down: Tap, up: Tap): boolean {
  return up.t - down.t <= TAP_MAX_MS && !pastSlop(down.at, up.at);
}
