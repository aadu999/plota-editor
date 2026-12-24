/**
 * Reading ranks back off a finished placement, and measuring which way it reads.
 *
 * This is what is left of `ribbon.ts` after the ribbon itself was replaced by
 * `serpentine.ts`. The fold it described — cut the ranks into bands and stack
 * the bands, the way text wraps — fixed the bounding box of a long chart and
 * made the drawing worse, because a wrapped band begins again at the left
 * margin and the connector into it has to fly the whole band width backwards.
 * `wrapRibbon` and `bandWidths` went with it. These three outlived it: the
 * snake needs to know which rank a node is on, and every candidate needs to be
 * judged against the axis the author declared.
 */
import type { Placement } from './types.ts';

/**
 * Which rank each node landed on, read back off the placement.
 *
 * Taken from the geometry rather than plumbed out of the layered pass on
 * purpose: every algorithm in the pool produces a placement, only one of them
 * produces ranks, and a pass that works on all of them is worth more than one
 * that is exact for a single algorithm.
 *
 * **On the centre, not the leading edge.** This read `p.x` for one revision and
 * that was wrong in a way that was invisible until it was measured. `layered`
 * centres each node inside its rank band — `d = depthAt[r] + (bandDeep[r] -
 * deep) / 2` — so a 153 px decision diamond and a 132 px process box on the
 * *same* rank have leading edges 10.5 px apart and were counted as two ranks.
 * Measured on the reported charts, an 8-rank authentication flow read as 5 and
 * a 14-node parcel flow read as 7 against 4 real columns. Everything
 * downstream inherited it: the rank count gates whether a chart is reshaped at
 * all, and the snake splits a phantom rank across two grid cells. The centre is
 * exactly equal for same-rank nodes, which is the whole fix; the tolerance
 * below is for the algorithms that do not centre quite so exactly.
 */
export function ranksOf(items: Placement[], axis: 'x' | 'y'): Map<string, number> {
  const mid = (p: Placement): number => (axis === 'x' ? p.x + p.w / 2 : p.y + p.h / 2);
  const size = (p: Placement): number => (axis === 'x' ? p.w : p.h);
  if (!items.length) return new Map();

  // Half the median node size. Rank spacing is a node plus a rank gap — some
  // 216 px against a 66 px tolerance on the measured charts — so this cannot
  // swallow a real rank, and it comfortably absorbs a few pixels of rounding.
  const sizes = items.map(size).sort((a, b) => a - b);
  const tol = Math.max(1, sizes[sizes.length >> 1] * 0.5);

  // ...and two boxes that do not overlap along the axis are never one rank,
  // whatever their centres: a rank is centred in one band, so its members
  // always overlap there. Half the *median* size is no bound when the ranks
  // differ wildly — next to shapes 594 px deep two 78 px shapes one rank gap
  // apart were read as one rank, and the snake then drew them on the same
  // spot (LAYOUT-ROBUST-1, a chain past one very long label).
  const lead = (p: Placement): number => (axis === 'x' ? p.x : p.y);
  const sorted = [...items].sort((a, b) => mid(a) - mid(b));
  const out = new Map<string, number>();
  let rank = 0;
  let last = mid(sorted[0]);
  let end = lead(sorted[0]) + size(sorted[0]);
  for (const p of sorted) {
    if (mid(p) - last > tol || lead(p) > end) { rank++; end = -Infinity; }
    out.set(p.id, rank);
    last = mid(p);
    end = Math.max(end, lead(p) + size(p));
  }
  return out;
}

/** How many ranks a placement occupies. */
export const rankCountOf = (items: Placement[], axis: 'x' | 'y'): number => {
  const r = ranksOf(items, axis);
  return r.size ? new Set(r.values()).size : 0;
};

/**
 * The fraction of edges that advance the way a reader moves.
 *
 * The score the layout engine computes has no direction term at all, which is
 * why it happily crowns a compact layout that reads backwards. This is the
 * missing measurement, taken on the axis the *document declared* rather than
 * on whichever axis a candidate happens to favour — a candidate cannot earn
 * points by redefining forward.
 *
 * Every edge counts, including one that does not move along the axis at all.
 * An earlier version skipped those as "neither with the flow nor against", and
 * that is what let a five-row stack of purely vertical connectors in a
 * `graph LR` score a perfect 1.00: a connector that has gone vertical in a
 * left-to-right chart is not neutral, it is a connector that has stopped
 * reading left to right. Counting them, the measure falls monotonically with
 * the row count — 0.50, 0.40, 0.30, 0.20 on the reported chart — which is what
 * makes it usable as an objective rather than as decoration.
 */
export function forwardFraction(
  items: Placement[],
  edges: { from: string; to: string }[],
  axis: 'x' | 'y',
  sign: 1 | -1,
): number {
  const at = new Map(items.map((p) => [p.id, p]));
  const mid = (p: Placement): number => (axis === 'x' ? p.x + p.w / 2 : p.y + p.h / 2);

  let forward = 0;
  let counted = 0;
  for (const e of edges) {
    const a = at.get(e.from);
    const b = at.get(e.to);
    if (!a || !b) continue;
    counted++;
    if ((mid(b) - mid(a)) * sign > 1) forward++;
  }
  return counted === 0 ? 1 : forward / counted;
}
