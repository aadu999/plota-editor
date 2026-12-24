/**
 * When two routed connectors are drawn on top of each other.
 *
 * One definition, shared by the router (which removes overlaps —
 * `separateStubs` in `engine/routing.ts`) and the measurement that counts them
 * (`measureRoutedGeometry` in `layout/routedMetrics.ts`), so the two cannot
 * drift apart.
 *
 * Two axis-aligned runs overlap when they lie on the same axis within
 * `OVERLAP_GAP` of each other — at a 2 px stroke they read as one line — and
 * share more than `OVERLAP_MIN` of length. A pair of connectors that overlap
 * is **ambiguous** unless it is a bus: two connectors fanning out of one
 * source, or into one target, may share a trunk on purpose. Two that share an
 * end but run opposite ways through it (a loop's two halves, a retry drawn
 * back up an exit) put arrowheads pointing both ways on one line, and count.
 */
import type { Vec } from '../engine/types.ts';

/** Two parallel runs closer than this read as one line at a 2 px stroke. */
export const OVERLAP_GAP = 3;
/**
 * Distance between two connectors drawn side by side on separate lanes. One
 * number for the router's lane separation, its stub moves and the bundler.
 *
 * It was 9, and at a 2 px stroke two lines 9 px apart read as one doubled
 * line — every one of the 62 doubled-line defects the audit measured
 * (`80-defect-audit.md`, D1) was two lanes exactly one pitch apart. Measured
 * over the corpus at 9 / 12 / 14 / 16: crossings 64 / 65 / 64 / 65, overlaps
 * and crossed labels 0 at all four, crowded channels 22 / 22 / 12 / 12. 14 is
 * the smallest pitch that reads as two lines and costs no crossing.
 */
export const LANE_PITCH = 14;

/** A shared run shorter than this is a touch at a corner, not an overlap. */
export const OVERLAP_MIN = 4;

export interface Run { axis: 'h' | 'v'; c: number; lo: number; hi: number; index: number }

/** The axis-aligned runs of a polyline; `index` is the run's first point. */
export function runsOf(pts: Vec[]): Run[] {
  const out: Run[] = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1];
    if (Math.abs(a.y - b.y) < 0.5 && Math.abs(a.x - b.x) >= 0.5) {
      out.push({ axis: 'h', c: a.y, lo: Math.min(a.x, b.x), hi: Math.max(a.x, b.x), index: i });
    } else if (Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) >= 0.5) {
      out.push({ axis: 'v', c: a.x, lo: Math.min(a.y, b.y), hi: Math.max(a.y, b.y), index: i });
    }
  }
  return out;
}

/** Length two runs share, or 0 when they do not overlap. */
export function runOverlap(r: Run, t: Run): number {
  if (r.axis !== t.axis || Math.abs(r.c - t.c) > OVERLAP_GAP) return 0;
  const len = Math.min(r.hi, t.hi) - Math.max(r.lo, t.lo);
  return len > OVERLAP_MIN ? len : 0;
}

/** Total length two polylines share. */
export function sharedLength(a: Run[], b: Run[]): number {
  let s = 0;
  for (const r of a) for (const t of b) s += runOverlap(r, t);
  return s;
}

interface Ends { from: { node?: string }; to: { node?: string } }

/** A fan-out from one source or a fan-in to one target: sharing a trunk is fine. */
export function isBus(a: Ends, b: Ends): boolean {
  return (a.from.node === b.from.node && a.to.node !== b.to.node)
    || (a.to.node === b.to.node && a.from.node !== b.from.node);
}
