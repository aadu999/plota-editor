/**
 * Phone, tablet or desktop — which arrangement of the editor this window gets.
 *
 * The chrome was built for a laptop: two fixed side panels, a toolbar that
 * folds groups into "More", a status bar. On a 390px phone the two panels
 * alone are wider than the screen, and the canvas — the one thing a phone
 * user came for — was squeezed to nothing between them.
 *
 * The answer is one attribute on `<html>`, `data-ff`, which the stylesheet
 * keys on: on a phone the panels become bottom sheets over a full-bleed
 * canvas, and a dock along the bottom edge carries the tools; on a tablet the
 * panels slide over the canvas instead of pushing it; on a desktop nothing
 * changes. Which one a window gets is a pure function of its size and its
 * pointer, so the same window always gets the same answer and the rule can be
 * tested without a browser.
 */
import { create } from 'zustand';

export type FormFactor = 'phone' | 'tablet' | 'desktop';

/** Narrower than this (or, on a touch screen, shorter: a phone in landscape) is a phone. */
export const PHONE_MAX_W = 640;
export const PHONE_MAX_H = 500;
/** Narrower than this is a tablet whatever the pointer. */
export const TABLET_MAX_W = 900;
/** A touch screen up to this wide still gets the tablet arrangement. */
export const TOUCH_TABLET_MAX_W = 1200;

/**
 * The arrangement for a `w × h` window.
 *
 * `coarse` is the primary pointer being a finger. A desktop window at 1024
 * with a mouse stays a desktop — the toolbar fit was tuned for exactly that —
 * while an iPad at the same width gets drawers, because a finger cannot work a
 * 291px panel and a 1024px canvas at once the way a mouse can.
 */
export function formFactorOf(w: number, h: number, coarse: boolean): FormFactor {
  if (!(w > 0) || !(h > 0)) return 'desktop';
  if (w < PHONE_MAX_W || (coarse && h < PHONE_MAX_H && w < TOUCH_TABLET_MAX_W)) return 'phone';
  if (w < TABLET_MAX_W || (coarse && w < TOUCH_TABLET_MAX_W)) return 'tablet';
  return 'desktop';
}

/** Whether panels float over the canvas (phone, tablet) rather than beside it. */
export const panelsOverlay = (ff: FormFactor): boolean => ff !== 'desktop';

/**
 * Whether the inspector should appear by itself when something is selected.
 * On a desktop it has its own column and coming back costs nothing; on a phone
 * it is a sheet over the drawing, and a sheet that rises on every tap hides
 * the very shape that was tapped.
 */
export const inspectorFollowsSelection = (ff: FormFactor): boolean => ff === 'desktop';

/**
 * Whether a document is fitted to the screen when it opens. A desktop keeps
 * its 100 % top-left start (and its users' muscle memory); a phone or tablet
 * would otherwise show a corner of the banner and nothing else.
 */
export const fitsOnOpen = (ff: FormFactor): boolean => ff !== 'desktop';

/** Smallest touch target, in CSS px (WCAG 2.5.5 / Apple HIG). */
export const TOUCH_TARGET_PX = 44;

interface DeviceState {
  ff: FormFactor;
  coarse: boolean;
  w: number;
  h: number;
}

const coarseNow = (): boolean => {
  try {
    return typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  } catch {
    return false;
  }
};

const measure = (): DeviceState => {
  if (typeof window === 'undefined') return { ff: 'desktop', coarse: false, w: 1440, h: 900 };
  const w = window.innerWidth, h = window.innerHeight;
  const coarse = coarseNow();
  return { ff: formFactorOf(w, h, coarse), coarse, w, h };
};

export const useDevice = create<DeviceState>(() => measure());

export const formFactor = (): FormFactor => useDevice.getState().ff;
export const isCoarse = (): boolean => useDevice.getState().coarse;

const stamp = (s: DeviceState): void => {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (root.dataset.ff !== s.ff) root.dataset.ff = s.ff;
  const touch = s.coarse ? 'coarse' : 'fine';
  if (root.dataset.pointer !== touch) root.dataset.pointer = touch;
};

/**
 * The viewport the editor wants: edge to edge on a notched phone (the chrome
 * pads itself with the safe-area insets), and the layout viewport resized when
 * the on-screen keyboard opens, so an input near the bottom is not hidden
 * under it. index.html is shared with the marketing page, so the editor
 * adjusts the tag when it boots rather than changing it for both.
 */
export const EDITOR_VIEWPORT = 'width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content';

let started = false;

/** Stamp `data-ff` now and keep it current. Idempotent. */
export function startResponsive(): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  const meta = document.querySelector('meta[name="viewport"]');
  if (meta) meta.setAttribute('content', EDITOR_VIEWPORT);
  stamp(useDevice.getState());
  let frame = 0;
  const update = (): void => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const next = measure();
      const cur = useDevice.getState();
      if (next.ff !== cur.ff || next.coarse !== cur.coarse || next.w !== cur.w || next.h !== cur.h) {
        useDevice.setState(next);
        stamp(next);
      }
    });
  };
  window.addEventListener('resize', update);
  window.addEventListener('orientationchange', update);
  try { matchMedia('(pointer: coarse)').addEventListener('change', update); } catch { /* old engines */ }
}

/** A sheet dragged down this far closes… */
export const SHEET_CLOSE_PX = 90;
/** …and so does a flick: at least this far, at least this fast (px per ms). */
export const SHEET_FLICK_PX = 28;
export const SHEET_FLICK_SPEED = 0.5;

/** Whether a sheet dragged down by `dy` px over `ms` milliseconds should close. */
export function sheetShouldClose(dy: number, ms: number): boolean {
  if (!(dy > 0)) return false;
  if (dy >= SHEET_CLOSE_PX) return true;
  return dy >= SHEET_FLICK_PX && dy / Math.max(1, ms) >= SHEET_FLICK_SPEED;
}
