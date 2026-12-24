/**
 * Who wins the pointer where a connector's handles overlap.
 *
 * The label chip is wide (a 30-character label is ~200 doc units across) and
 * it is centred on `edge.labelPos`, which is 0.5 by default — exactly where a
 * two-bend route puts the middle segment's drag pill. Rendering order alone
 * cannot resolve that: whichever group is painted last swallows the whole
 * overlap, so either the label or the segment becomes undraggable.
 *
 * The rule this module states instead:
 *
 *  1. The small, precise handles own their own footprint. Inside it they win,
 *     no matter what is painted on top of them.
 *  2. Between two precise handles that both contain the point, the one whose
 *     centre is nearest *relative to its own footprint* wins; a tie goes to
 *     the more specific kind (endpoint > waypoint > segment).
 *  3. Everywhere else on the chip, the label wins.
 *
 * Everything is in DOCUMENT units. The caller scales the screen-constant
 * radii by `1 / zoom` before building the spots, exactly as `EdgeHandles`
 * already does for the glyphs it draws, so the grabbable area matches the
 * drawn area at every zoom.
 */
import type { Vec } from '../engine/types';

export type HandleKind = 'segment' | 'waypoint' | 'endpoint';

/** One precise handle: a centre plus an axis-aligned half-extent. */
export interface HandleSpot {
  kind: HandleKind;
  /** segment/waypoint index; unused for endpoints */
  index: number;
  axis?: 'h' | 'v';
  end?: 'from' | 'to';
  x: number;
  y: number;
  /** half-width / half-height of the grab footprint, doc units */
  hw: number;
  hh: number;
}

export interface LabelRect { x: number; y: number; w: number; h: number }

export type HandlePick = HandleSpot | { kind: 'label' } | null;

/** Priority when two footprints overlap and the point sits dead centre of both. */
const SPECIFICITY: Record<HandleKind, number> = { endpoint: 3, waypoint: 2, segment: 1 };

/** Screen-pixel grab radii — the drawn glyph plus a little slop. */
export const GRAB = {
  /** segment pill is 18x7 drawn; grab the pill, not the whole hit line */
  segmentLong: 11,
  segmentShort: 7,
  waypoint: 8,
  endpoint: 10,
} as const;

const inside = (s: HandleSpot, p: Vec): boolean =>
  Math.abs(p.x - s.x) <= s.hw && Math.abs(p.y - s.y) <= s.hh;

/** 0 at the centre, 1 on the footprint boundary. */
const normDist = (s: HandleSpot, p: Vec): number =>
  Math.max(Math.abs(p.x - s.x) / Math.max(1e-6, s.hw),
           Math.abs(p.y - s.y) / Math.max(1e-6, s.hh));

export const inRect = (r: LabelRect, p: Vec): boolean =>
  p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;

/**
 * Build the precise-handle footprints for one routed connector.
 *
 * `k` is `1 / zoom`: the same factor the view uses to keep handles a constant
 * size on screen.
 */
export function handleSpots(
  points: Vec[],
  segments: { index: number; axis: 'h' | 'v'; mid: Vec; movable: boolean }[],
  waypoints: Vec[],
  k: number,
): HandleSpot[] {
  const out: HandleSpot[] = [];
  for (const sg of segments) {
    if (!sg.movable) continue;
    out.push({
      kind: 'segment', index: sg.index, axis: sg.axis, x: sg.mid.x, y: sg.mid.y,
      hw: (sg.axis === 'h' ? GRAB.segmentLong : GRAB.segmentShort) * k,
      hh: (sg.axis === 'h' ? GRAB.segmentShort : GRAB.segmentLong) * k,
    });
  }
  waypoints.forEach((w, i) => {
    out.push({ kind: 'waypoint', index: i, x: w.x, y: w.y, hw: GRAB.waypoint * k, hh: GRAB.waypoint * k });
  });
  const first = points[0], last = points[points.length - 1];
  if (first) out.push({ kind: 'endpoint', index: 0, end: 'from', x: first.x, y: first.y, hw: GRAB.endpoint * k, hh: GRAB.endpoint * k });
  if (last) out.push({ kind: 'endpoint', index: 1, end: 'to', x: last.x, y: last.y, hw: GRAB.endpoint * k, hh: GRAB.endpoint * k });
  return out;
}

/**
 * Resolve one pointer position against a connector's handles.
 *
 * Returns the precise handle that owns the point, `{ kind: 'label' }` when the
 * point is on the chip but clear of every handle, or null when it is on
 * neither.
 */
export function pickEdgeHandle(spots: HandleSpot[], p: Vec, label: LabelRect | null): HandlePick {
  let best: HandleSpot | null = null;
  let bestD = Infinity;
  for (const s of spots) {
    if (!inside(s, p)) continue;
    const d = normDist(s, p);
    if (d < bestD - 1e-9 ||
        (Math.abs(d - bestD) <= 1e-9 && best && SPECIFICITY[s.kind] > SPECIFICITY[best.kind])) {
      best = s; bestD = d;
    }
  }
  if (best) return best;
  if (label && inRect(label, p)) return { kind: 'label' };
  return null;
}
