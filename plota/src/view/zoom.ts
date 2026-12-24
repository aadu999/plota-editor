/** Zoom presets, fit maths and animated viewport transitions. */
import type { Viewport } from '../engine/types';
import { canvasBox, type Box } from './geometry';

const clamp = (n: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, n));

export const ZOOM_MIN = 0.1;
export const ZOOM_MAX = 6;

/** Discrete presets offered by the zoom menu, as fractions. */
export const ZOOM_PRESETS = [0.25, 0.5, 0.75, 1, 1.5, 2, 4];

export const clampZoom = (z: number): number => clamp(z, ZOOM_MIN, ZOOM_MAX);

/** Round a zoom to the nearest preset when it is within 0.5 %. */
export function matchPreset(zoom: number): number | null {
  for (const p of ZOOM_PRESETS) if (Math.abs(p - zoom) < 0.005) return p;
  return null;
}

/** Next preset above / below the current zoom (used by the ± buttons). */
export function stepPreset(zoom: number, dir: 1 | -1): number {
  if (dir > 0) {
    for (const p of ZOOM_PRESETS) if (p > zoom + 1e-4) return p;
    return clampZoom(ZOOM_MAX);
  }
  for (let i = ZOOM_PRESETS.length - 1; i >= 0; i--) if (ZOOM_PRESETS[i] < zoom - 1e-4) return ZOOM_PRESETS[i];
  return ZOOM_MIN;
}

export interface FitOptions {
  /** document-space padding kept around the content */
  pad?: number;
  /** never magnify past this */
  max?: number;
  /** fit width only, keeping the top edge in view */
  widthOnly?: boolean;
}

/** Zoom that makes `content` (plus padding) fit a `vw × vh` viewport. */
export function fitZoom(content: Box, vw: number, vh: number, opts: FitOptions = {}): number {
  const pad = opts.pad ?? 40;
  const max = opts.max ?? 2;
  const w = Math.max(1, content.w + pad * 2);
  const h = Math.max(1, content.h + pad * 2);
  const z = opts.widthOnly ? vw / w : Math.min(vw / w, vh / h);
  return clamp(z, ZOOM_MIN, Math.min(max, ZOOM_MAX));
}

/** Full viewport (zoom + offset) that centres `content` in `vw × vh`. */
export function fitView(content: Box, vw: number, vh: number, opts: FitOptions = {}): Viewport {
  const pad = opts.pad ?? 40;
  const zoom = fitZoom(content, vw, vh, opts);
  const cx = content.x + content.w / 2;
  const cy = content.y + content.h / 2;
  const x = vw / 2 - cx * zoom;
  const y = opts.widthOnly
    ? -(content.y - pad) * zoom
    : vh / 2 - cy * zoom;
  return { x, y, zoom };
}

/**
 * The viewport a freshly-opened or freshly-created page should start at.
 *
 * A document with shapes keeps the old top-left placement (one margin in, at
 * 100%) — changing that is not this fix. An *empty* canvas has nothing for
 * that placement to be anchored to, so it used to leave the blank page
 * sitting in the viewport's top-left corner instead of in view. With nothing
 * to fit, centre the page itself: `fitView` on the page rectangle, capped at
 * 100% so a small page is not blown up.
 */
export function initialView(doc: { width: number; height: number; nodes: Record<string, { hidden?: boolean }> }): Viewport {
  const hasShapes = Object.values(doc.nodes).some((n) => !n.hidden);
  if (hasShapes) return { x: 40, y: 40, zoom: 1 };
  const { w, h } = canvasBox();
  const page: Box = { x: 0, y: 0, w: Math.max(1, doc.width), h: Math.max(1, doc.height) };
  return fitView(page, w, h, { pad: 40, max: 1 });
}

/**
 * The viewport as a CSS transform on the canvas camera: document units →
 * stage pixels, the same translate-then-scale the SVG `transform` was.
 */
export const cameraTransform = (v: Viewport): string =>
  `translate(${v.x}px, ${v.y}px) scale(${v.zoom})`;

/** Viewport that zooms about a fixed screen point (wheel / preset behaviour). */
export function zoomAbout(view: Viewport, z: number, centre: { x: number; y: number }): Viewport {
  const nz = clampZoom(z);
  const k = nz / (view.zoom || 1);
  return { zoom: nz, x: centre.x - (centre.x - view.x) * k, y: centre.y - (centre.y - view.y) * k };
}

/** ease-in-out cubic */
export const ease = (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export function lerpView(a: Viewport, b: Viewport, t: number): Viewport {
  const k = ease(clamp(t, 0, 1));
  return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, zoom: a.zoom + (b.zoom - a.zoom) * k };
}

let raf = 0;

/**
 * Smoothly drive `apply` from `from` to `to`. Cancels any run in flight.
 * `between` picks the path (`lerpView` by default; the zoom commands pass an
 * anchored, geometric one from `wheelZoom.ts`).
 */
export function animateView(
  from: Viewport,
  to: Viewport,
  apply: (v: Viewport) => void,
  ms = 220,
  between: (a: Viewport, b: Viewport, t: number) => Viewport = lerpView,
): void {
  cancelViewAnimation();
  if (typeof requestAnimationFrame !== 'function' || ms <= 0) { apply(to); return; }
  const t0 = performance.now();
  const tick = (now: number) => {
    const t = (now - t0) / ms;
    if (t >= 1) { raf = 0; apply(to); return; }
    apply(between(from, to, t));
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
}

export function cancelViewAnimation(): void {
  if (raf) { cancelAnimationFrame(raf); raf = 0; }
}
