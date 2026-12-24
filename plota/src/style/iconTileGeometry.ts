/**
 * The cloud service tile's geometry — PURE module, one copy of the arithmetic.
 *
 * ## Why this file exists at all
 *
 * The reported complaint was "why does the diagram appear like this. it must
 * appear with big icons and the label of the icon at the bottom". A cloud
 * component was being built as the `card` kind: a 200×80 white box with a 20 px
 * badge glyph beside the text — measured, the glyph occupied **400 px² of a
 * 16 000 px² node, 2.5 %**. The tile below inverts that: on its default
 * 148×164 box the glyph square is 94.8×94.8 = **8 987 px², 37 %** of the node,
 * with the caption in a band underneath it.
 *
 * ## Why it is a module and not two blocks of arithmetic
 *
 * `src/canvas/NodeView.tsx` and `src/io/exportSvg.ts` are two separate
 * renderers and the project's core invariant is that they agree pixel for
 * pixel. They manage that by sharing pure geometry (`labelGeometry`,
 * `edgeLabelGeometry`, `edgePathD`). The tile needs two numbers neither of
 * those provides — where the glyph goes, and where the caption band goes — so
 * both come from here:
 *
 *   `iconTileIconBox`   the square the `<image>` is drawn into; called by both
 *                       renderers where they currently special-case `icon`
 *   `iconTileLabelBox`  the caption band; wired in as the shape's `inset`, so
 *                       the *existing* shared `labelGeometry` lays the caption
 *                       out and neither renderer needs to know it is special
 *
 * `tests/cloudTileParity.test.mjs` renders every tile through both paths and
 * asserts zero mismatches.
 */
import type { Rect } from '../engine/types';

/** Horizontal padding inside the tile, px. */
export const TILE_PAD_X = 8;
/** Clear space above the glyph, px. */
export const TILE_PAD_TOP = 8;
/** Gap between the glyph square and the caption band, px. */
export const TILE_GAP = 6;
/** Clear space below the caption band, px. */
export const TILE_PAD_BOTTOM = 6;
/**
 * Caption band height as a fraction of the node, with absolute clamps.
 *
 * 0.30 of the 164 px default is 49.2 px, which is three 12.5 px lines at the
 * theme's 1.22 line height (45.75 px) plus a little air — measured against the
 * longest label the cloud builder emits, "Application Load Balancer", which
 * wraps to three lines at 132 px of band width and would otherwise be shrunk
 * by auto-fit to 9.5 px.
 */
export const TILE_LABEL_FRACTION = 0.30;
export const TILE_LABEL_MIN = 26;
export const TILE_LABEL_MAX = 52;
/** The glyph never collapses below this, however small the node is dragged. */
export const TILE_ICON_MIN = 8;

/** The tile's own corner radius; both renderers draw the same outline. */
export const TILE_RADIUS = 12;

/** Natural size of a freshly built tile: glyph ≈ 95 px, caption ≈ 3 lines. */
export const TILE_SIZE: [number, number] = [148, 164];

const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);

/** Width / height that can never be zero — everything below divides by these. */
const w0 = (r: Rect): number => Math.max(1, r.w || 0);
const h0 = (r: Rect): number => Math.max(1, r.h || 0);

/** Height of the caption band for a tile of this size. */
export function iconTileLabelHeight(r: Rect): number {
  return clamp(h0(r) * TILE_LABEL_FRACTION, TILE_LABEL_MIN, TILE_LABEL_MAX);
}

/**
 * The caption band, in document coordinates.
 *
 * Deliberately *inside* the node rect rather than hanging below it the way the
 * `icon` kind's caption does: a tile that owns its caption is a tile the
 * layout engine can space correctly and a group can size around, which is what
 * keeps the grouping the user said was already fine from breaking.
 */
export function iconTileLabelBox(r: Rect): Rect {
  const h = iconTileLabelHeight(r);
  return {
    x: r.x + TILE_PAD_X,
    y: r.y + h0(r) - TILE_PAD_BOTTOM - h,
    w: Math.max(1, w0(r) - 2 * TILE_PAD_X),
    h,
  };
}

/**
 * The square the service glyph is drawn into: as large as the room above the
 * caption band allows, centred horizontally, hung from the top padding.
 */
export function iconTileIconBox(r: Rect): Rect {
  const room = h0(r) - TILE_PAD_TOP - TILE_GAP - iconTileLabelHeight(r) - TILE_PAD_BOTTOM;
  const side = Math.max(TILE_ICON_MIN, Math.min(w0(r) - 2 * TILE_PAD_X, room));
  return {
    x: r.x + (w0(r) - side) / 2,
    y: r.y + TILE_PAD_TOP,
    w: side,
    h: side,
  };
}
