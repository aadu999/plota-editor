/**
 * What "fit" means on a small screen.
 *
 * A document opened on a phone used to arrive at 100 %, top-left — a phone
 * showed the corner of the banner and nothing else — and presentation mode
 * fitted the whole page sheet, so a drawing that fills a third of a landscape
 * page started as a postage stamp on a portrait phone. Both are pure here, so
 * `tests/mobileEditor.test.mjs` can pin them.
 */
import type { Doc, Rect, Viewport } from '../engine/types';
import { contentBounds, drawingFrame } from '../io/pageFit';
import { clampZoom } from './zoom';

/**
 * The view that centres `f` in a `w × h` canvas with `gutter` screen pixels
 * clear on every side, never magnifying past `max`. (The same arithmetic the
 * toolbar's Fit has always used.)
 */
export function frameView(f: Rect, w: number, h: number, gutter = 16, max = 2): Viewport {
  const z = clampZoom(Math.min((w - 2 * gutter) / Math.max(1, f.w), (h - 2 * gutter) / Math.max(1, f.h), max));
  return { zoom: z, x: (w - f.w * z) / 2 - f.x * z, y: (h - f.h * z) / 2 - f.y * z };
}

/** How much bigger the drawing must come out before the page's empty width is given up for it. */
export const FOCUS_GAIN = 1.6;

/** Zoom that fits `f` with `gutter` px clear, uncapped: for comparing frames, not for showing them. */
const rawZoom = (f: Rect, w: number, h: number, gutter: number): number =>
  Math.min((w - 2 * gutter) / Math.max(1, f.w), (h - 2 * gutter) / Math.max(1, f.h));

/**
 * What a phone or tablet fits a document to — when it is opened in the editor
 * and when it is presented.
 *
 * The drawing: its shapes (notes included) and every connector and label
 * routed from them. A wide banner over a narrow drawing made the old frame as
 * wide as the page, and the drawing came out unreadable (a 1400px page on a
 * 390px phone is 26 %). The banner's left end — its title — is included, with
 * the band above the drawing, only while the drawing still comes out at least
 * `FOCUS_GAIN` times bigger than the whole-page fit; a drawing that fills its
 * page anyway keeps the whole page, banner and all. Pinching out shows the rest.
 */
export function focusFrame(
  doc: Doc, vw: number, vh: number, bannerH: number,
  extent?: (doc: Doc) => { x: number; y: number }, gutter = 16,
): Rect {
  const whole: Rect = { x: 0, y: 0, w: Math.max(1, doc.width), h: Math.max(1, doc.height) };
  const frame = drawingFrame(doc, bannerH, extent) ?? whole;
  const c = contentBounds(doc);
  if (!c) return frame;
  let x1 = c.x + c.w, y1 = c.y + c.h;
  const far = extent?.(doc);
  if (far) { x1 = Math.max(x1, far.x); y1 = Math.max(y1, far.y); }
  const drawing: Rect = { x: c.x, y: c.y, w: x1 - c.x, h: y1 - c.y };
  const base = rawZoom(frame, vw, vh, gutter);
  const gain = (r: Rect): number => rawZoom(r, vw, vh, gutter) / base;
  if (doc.banner) {
    const x0 = Math.min(0, c.x), y0 = Math.min(0, c.y);
    const titled: Rect = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    if (gain(titled) >= FOCUS_GAIN) return titled;
  }
  return gain(drawing) >= FOCUS_GAIN || !doc.banner ? drawing : frame;
}

/** The editor's view of a document just opened on a phone or tablet: the focus frame, 16px clear, never past 100 %. */
export function openView(
  doc: Doc, vw: number, vh: number, bannerH: number, extent?: (doc: Doc) => { x: number; y: number },
): Viewport {
  return frameView(focusFrame(doc, vw, vh, bannerH, extent, OPEN_GUTTER), vw, vh, OPEN_GUTTER, OPEN_MAX_ZOOM);
}
export const OPEN_GUTTER = 16;
/** a tiny diagram opens at its real size, not blown up */
export const OPEN_MAX_ZOOM = 1;
