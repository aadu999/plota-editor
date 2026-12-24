/**
 * The decisions the minimap needs, separated from the SVG that draws them.
 *
 * The map could pan and nothing else: no zoom, no way to tell where the
 * selection was on a long page, no hint that a shape had wandered off the
 * paper (which is how a stray shape ends up silently clipped out of an
 * export). Those are all questions about geometry, so they live here where
 * they can be tested without a browser, and `Minimap.tsx` stays a renderer.
 */
import type { Doc, DNode, ID, Vec } from '../engine/types';
import type { Box, MiniFit } from './geometry';
import { clamp, miniToWorld } from './geometry';

/** The three map sizes, cycled by the size button. */
export const MAP_SIZES = [
  { id: 'sm', label: 'S', w: 168, h: 112 },
  { id: 'md', label: 'M', w: 208, h: 138 },
  { id: 'lg', label: 'L', w: 320, h: 210 },
] as const;

export type MapSizeId = (typeof MAP_SIZES)[number]['id'];

export const mapSize = (id: MapSizeId): (typeof MAP_SIZES)[number] =>
  MAP_SIZES.find((s) => s.id === id) ?? MAP_SIZES[1];

export const nextMapSize = (id: MapSizeId): MapSizeId => {
  const i = MAP_SIZES.findIndex((s) => s.id === id);
  return MAP_SIZES[(i + 1) % MAP_SIZES.length].id;
};

/** What the map frames: everything drawn, or just the paper. */
export type MapFrame = 'content' | 'page';

/**
 * The zoom range the map's own controls will move through.
 *
 * Deliberately narrower than the canvas's own limits at the top end: a map is
 * for getting somewhere, and a 40× jump from a 200px panel is a mis-click, not
 * a navigation.
 */
export const MAP_ZOOM_MIN = 0.05;
export const MAP_ZOOM_MAX = 4;
/** One notch of the zoom buttons or the wheel. */
export const ZOOM_STEP = 1.25;

export const zoomStep = (zoom: number, dir: 1 | -1): number =>
  clamp(dir > 0 ? zoom * ZOOM_STEP : zoom / ZOOM_STEP, MAP_ZOOM_MIN, MAP_ZOOM_MAX);

/**
 * The zoom that would make `box` fill a `cw × ch` viewport, with a margin.
 *
 * Used by the map's Fit button, and by "fit to selection" — the same
 * arithmetic, a different box, which is why it takes one.
 */
export function zoomToFit(box: Box, cw: number, ch: number, pad = 40): number {
  if (box.w <= 0 || box.h <= 0 || cw <= 0 || ch <= 0) return 1;
  const k = Math.min((cw - pad * 2) / box.w, (ch - pad * 2) / box.h);
  return clamp(k, MAP_ZOOM_MIN, MAP_ZOOM_MAX);
}

/** The view offset that centres `at` in a `cw × ch` viewport at `zoom`. */
export const viewCentredOn = (at: Vec, zoom: number, cw: number, ch: number): Vec =>
  ({ x: cw / 2 - at.x * zoom, y: ch / 2 - at.y * zoom });

/** Centre of a box. */
export const boxCentre = (b: Box): Vec => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });

/**
 * Shapes with any part outside the paper.
 *
 * The map draws these in the warning colour, which is the only place in the
 * product where a shape that will be silently dropped from the export is
 * actually visible as such. `src/io/pageFit.ts` counts the same thing for the
 * export dialog; this returns the ids, because the map has to paint them.
 */
export function offPageIds(doc: Doc): Set<ID> {
  const w = Math.max(1, doc.width || 1200);
  const h = Math.max(1, doc.height || 800);
  const out = new Set<ID>();
  for (const id of Object.keys(doc.nodes)) {
    const n = doc.nodes[id];
    if (n.hidden) continue;
    if (n.x < 0 || n.y < 0 || n.x + n.w > w || n.y + n.h > h) out.add(id);
  }
  return out;
}

/**
 * The topmost shape under a point in map space, or null.
 *
 * Walks `doc.order` backwards so the hit matches what the canvas would pick:
 * the map is a view of the drawing, and clicking a shape on it has to select
 * the same shape clicking it on the canvas would.
 */
export function pickAt(doc: Doc, p: Vec, fit: MiniFit): ID | null {
  const world = miniToWorld(p, fit);
  const order = doc.order?.length ? doc.order : Object.keys(doc.nodes);
  for (let i = order.length - 1; i >= 0; i--) {
    const n: DNode | undefined = doc.nodes[order[i]];
    if (!n || n.hidden) continue;
    if (world.x >= n.x && world.x <= n.x + n.w && world.y >= n.y && world.y <= n.y + n.h) {
      return n.id;
    }
  }
  return null;
}

/**
 * Which way the selection lies when it is not on screen.
 *
 * Returned as a unit-ish direction so the map can draw an arrow on the edge of
 * the viewport rectangle. Null when the selection is visible, empty, or
 * centred — there is nothing to point at.
 */
export function offscreenHint(sel: Box | null, vp: Box): { dx: number; dy: number } | null {
  if (!sel || sel.w < 0 || sel.h < 0) return null;
  const overlaps = sel.x < vp.x + vp.w && vp.x < sel.x + sel.w
    && sel.y < vp.y + vp.h && vp.y < sel.y + sel.h;
  if (overlaps) return null;
  const c = boxCentre(sel);
  const v = boxCentre(vp);
  const dx = c.x - v.x;
  const dy = c.y - v.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return null;
  return { dx: dx / len, dy: dy / len };
}
