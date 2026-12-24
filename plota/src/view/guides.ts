/**
 * Ruler guides. Guides live in `uiState` (see `useUI().viewGuides`) so any
 * other module can read them; everything here is pure so both the overlay and
 * the drag-snap driver share one implementation.
 */
export interface ViewGuide {
  id: string;
  axis: 'x' | 'y';
  /** document coordinate of the line */
  at: number;
}

export interface Box { x: number; y: number; w: number; h: number }

export interface GuideSnap {
  dx: number;
  dy: number;
  /** guide coordinates that ended up satisfied (for highlighting) */
  hitX: number | null;
  hitY: number | null;
}

export const NO_SNAP: GuideSnap = { dx: 0, dy: 0, hitX: null, hitY: null };

/** Snap tolerance in document units. */
export const GUIDE_TOL = 6;

/**
 * Nearest-guide delta for a moving box. Left / centre / right edges are tested
 * against every vertical guide and top / middle / bottom against horizontals;
 * the smallest movement within `tol` wins on each axis independently.
 */
export function resolveGuideSnap(box: Box, guides: ViewGuide[], tol = GUIDE_TOL): GuideSnap {
  if (!guides.length) return NO_SNAP;
  const xs = [box.x, box.x + box.w / 2, box.x + box.w];
  const ys = [box.y, box.y + box.h / 2, box.y + box.h];
  let dx = 0, dy = 0;
  let hitX: number | null = null, hitY: number | null = null;
  let bestX = Infinity, bestY = Infinity;

  for (const g of guides) {
    if (g.axis === 'x') {
      for (const v of xs) {
        const d = g.at - v;
        if (Math.abs(d) <= tol && Math.abs(d) < Math.abs(bestX)) { bestX = d; hitX = g.at; }
      }
    } else {
      for (const v of ys) {
        const d = g.at - v;
        if (Math.abs(d) <= tol && Math.abs(d) < Math.abs(bestY)) { bestY = d; hitY = g.at; }
      }
    }
  }
  if (hitX !== null) dx = bestX;
  if (hitY !== null) dy = bestY;
  return { dx, dy, hitX, hitY };
}

/** Guide nearest to a document coordinate on one axis, within `tol`. */
export function guideAt(guides: ViewGuide[], axis: 'x' | 'y', at: number, tol = GUIDE_TOL): ViewGuide | null {
  let best: ViewGuide | null = null;
  let bd = Infinity;
  for (const g of guides) {
    if (g.axis !== axis) continue;
    const d = Math.abs(g.at - at);
    if (d <= tol && d < bd) { bd = d; best = g; }
  }
  return best;
}

let seq = 0;
export const newGuideId = (): string => `gd_${Date.now().toString(36)}_${(seq++).toString(36)}`;
