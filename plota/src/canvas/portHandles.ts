/**
 * How big a connection port's hit target may be.
 *
 * Reported as *"for an icon or shape it only shows 4 connectors"*. Eight were
 * drawn. Four were unreachable, and the cause was arithmetic rather than
 * rendering.
 *
 * Each port carried a transparent hit disc of a flat `14 / zoom` document
 * units — a constant 28 px on screen, whatever the zoom — while the distance
 * between adjacent ports is fixed in *document* space at half the node's
 * shorter edge. On a default 190×84 `process` that pitch is 42 units, so the
 * discs fit at 100% and stop fitting below about 67%: at 50% zoom they are 56
 * units across against a 42-unit pitch, and at 18% a single disc is wider than
 * the whole shape. Overlapping discs meant the port you got was decided by
 * paint order, not by where you aimed — and because `onPortDown` starts a
 * connector, a shape whose ports had swallowed it could no longer be selected
 * or dragged at all.
 *
 * The rule here is simply that a hit target may never reach its neighbour:
 * radius is capped at a fraction of the real pitch. On a small shape, or at a
 * low zoom, that yields small targets — which is honest. Eight distinct
 * targets cannot exist on a 34 px shape, and pretending otherwise is what
 * produced the report.
 *
 * Pure, so `tests/connectHitTest.test.mjs` can pin the geometry; `Canvas.tsx`
 * is a thin renderer over it.
 */

/** Screen-space sizes the handles aim for when there is room for them. */
export const PORT_HIT_PX = 14;
/**
 * The same target for a finger: 22px of radius is a 44px disc, the smallest
 * target a fingertip hits reliably. The pitch cap below still applies — a
 * finger gets a bigger port, never one that swallows its neighbour.
 */
export const PORT_HIT_TOUCH_PX = 22;
export const PORT_DOT_PX = 4.5;
export const PORT_DOT_ACTIVE_PX = 6.5;

/**
 * Largest share of the gap between neighbouring ports each circle may occupy.
 * A hit disc stops at 0.45 so two never meet (0.45 + 0.45 < 1); the dots are
 * smaller again, because a dot that touches its neighbour reads as a smear
 * even when the targets underneath are still distinct.
 */
export const HIT_PITCH_SHARE = 0.45;
export const DOT_PITCH_SHARE = 0.3;
export const DOT_ACTIVE_PITCH_SHARE = 0.42;

/**
 * Distance between adjacent ports, in document units.
 *
 * The eight ports sit at the corners and edge midpoints, so along either axis
 * neighbours are half that side apart; the tightest pair therefore governs.
 */
export const portPitch = (w: number, h: number): number =>
  Math.max(1, Math.min(Math.abs(w), Math.abs(h)) / 2);

export interface PortHandleSizes {
  /** radius of the invisible hit target, in document units */
  hit: number;
  /** radius of the drawn dot */
  dot: number;
  /** radius of the drawn dot under the cursor */
  active: number;
}

/**
 * Handle radii for one node at one zoom, in document units.
 *
 * Each is the smaller of "the size it wants on screen" and "the size the pitch
 * allows", so handles keep a constant screen size while they fit and shrink
 * only once they would otherwise collide.
 */
export function portHandleSizes(w: number, h: number, zoom: number, hitPx = PORT_HIT_PX): PortHandleSizes {
  const z = zoom > 0 ? zoom : 1;
  const pitch = portPitch(w, h);
  return {
    hit: Math.min(hitPx / z, pitch * HIT_PITCH_SHARE),
    dot: Math.min(PORT_DOT_PX / z, pitch * DOT_PITCH_SHARE),
    active: Math.min(PORT_DOT_ACTIVE_PX / z, pitch * DOT_ACTIVE_PITCH_SHARE),
  };
}

/** True when two adjacent hit discs of radius `r` would overlap. */
export const portsOverlap = (r: number, pitch: number): boolean => r * 2 > pitch;
