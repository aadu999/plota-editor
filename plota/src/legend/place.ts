/**
 * Where the legend panel goes.
 *
 * The legend used to be dropped at a fixed (34, 640) and left there, which is
 * fine on exactly one diagram and wrong on every other: on the bundled
 * Kubernetes template it lands on top of the Vault card, on two others it
 * hangs off the bottom of the page. A key that covers the thing it is
 * explaining is worse than no key at all.
 *
 * So placement is a search, and this module is that search: a **pure function
 * of (content bounds, page, legend size, obstacles)** with no `Doc`, no store
 * and no renderer, so `tests/legendPlacement.test.mjs` can assert every rule
 * directly.
 *
 * The rules, in the order they are tried:
 *
 *   1. under the content, aligned with its left edge — where a caption goes;
 *   2. beside it, right then left, aligned with its top edge;
 *   3. above it;
 *   4. the page's own free corners, nearest the bottom-right first;
 *   5. a coarse scan of the whole page, bottom-up, for any clear slot;
 *   6. failing all of that, under the content and off the bottom of the page,
 *      reported as `overflow` so the caller can say so out loud.
 *
 * A candidate is accepted only when it is inside the page margins and clear of
 * every obstacle — which includes the title banner and the footer note, both
 * passed in as bands by the caller.
 */

export interface PRect { x: number; y: number; w: number; h: number }

export interface LegendPlaceInput {
  /** bounding box of everything the legend describes; null when nothing is drawn */
  content: PRect | null;
  page: { w: number; h: number };
  size: { w: number; h: number };
  /** rectangles the panel must not cover: shapes, the banner band, the footer band */
  obstacles?: PRect[];
  /** where it sits now — kept when it is still a legal spot */
  current?: { x: number; y: number } | null;
  /** clear space to leave against the page edge */
  margin?: number;
  /** clear space to leave against the content and any obstacle */
  gap?: number;
}

export type LegendSpot =
  | 'kept' | 'below' | 'right' | 'left' | 'above' | 'corner' | 'scan' | 'overflow';

export interface LegendPlacement {
  x: number;
  y: number;
  spot: LegendSpot;
  /** true when the panel had to go past the bottom of the page to find room */
  overflow: boolean;
}

export const LEGEND_MARGIN = 24;
export const LEGEND_GAP = 20;

const overlaps = (a: PRect, b: PRect): boolean =>
  a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

/** Grown by `gap`, so "clear of" means clear with breathing room, not touching. */
const grown = (r: PRect, by: number): PRect =>
  ({ x: r.x - by, y: r.y - by, w: r.w + by * 2, h: r.h + by * 2 });

export function placeLegend(input: LegendPlaceInput): LegendPlacement {
  const margin = input.margin ?? LEGEND_MARGIN;
  const gap = input.gap ?? LEGEND_GAP;
  const { page, size, content } = input;
  const blocked = (input.obstacles ?? []).map((o) => grown(o, gap));

  const inPage = (x: number, y: number): boolean =>
    x >= margin && y >= margin &&
    x + size.w <= page.w - margin && y + size.h <= page.h - margin;
  const clear = (x: number, y: number): boolean => {
    const box = { x, y, w: size.w, h: size.h };
    return !blocked.some((o) => overlaps(box, o));
  };
  const ok = (x: number, y: number): boolean => inPage(x, y) && clear(x, y);

  // the spot it is already in wins whenever it is still a legal spot: the user
  // may have dragged it there, and a panel that jumps on every keystroke is
  // its own defect
  if (input.current && ok(input.current.x, input.current.y)) {
    return { x: Math.round(input.current.x), y: Math.round(input.current.y), spot: 'kept', overflow: false };
  }

  const tries: [LegendSpot, number, number][] = [];
  if (content) {
    tries.push(
      ['below', content.x, content.y + content.h + gap],
      ['right', content.x + content.w + gap, content.y],
      ['left', content.x - gap - size.w, content.y],
      ['above', content.x, content.y - gap - size.h],
      // the same four, pushed back inside the margins: a diagram that starts at
      // the very top of the page still has room under it, just not at its own x
      ['below', page.w - margin - size.w, content.y + content.h + gap],
      ['right', content.x + content.w + gap, page.h - margin - size.h],
      ['left', content.x - gap - size.w, page.h - margin - size.h],
    );
  }
  tries.push(
    ['corner', margin, page.h - margin - size.h],
    ['corner', page.w - margin - size.w, page.h - margin - size.h],
    ['corner', page.w - margin - size.w, margin],
    ['corner', margin, margin],
  );
  for (const [spot, x, y] of tries) {
    if (ok(x, y)) return { x: Math.round(x), y: Math.round(y), spot, overflow: false };
  }

  // a coarse sweep from the bottom of the page up: a legend belongs low on the
  // sheet, and the step is small enough to find a real gap and coarse enough
  // to stay cheap on a page full of shapes
  const step = 24;
  const columns: number[] = [];
  // the drawing's own left edge is tried first on every row, so a panel that
  // ends up in a pocket inside the diagram still lines up with it rather than
  // sitting a few pixels off the paper's edge
  if (content && content.x >= margin && content.x + size.w <= page.w - margin) columns.push(content.x);
  for (let x = margin; x + size.w <= page.w - margin; x += step) columns.push(x);
  for (let y = page.h - margin - size.h; y >= margin; y -= step) {
    for (const x of columns) {
      if (clear(x, y)) return { x: Math.round(x), y: Math.round(y), spot: 'scan', overflow: false };
    }
  }

  // nowhere on the sheet: go under everything and admit it
  const floor = Math.max(
    page.h - margin - size.h,
    ...(content ? [content.y + content.h + gap] : []),
    ...blocked.map((o) => o.y + o.h),
  );
  return { x: Math.round(content ? content.x : margin), y: Math.round(floor), spot: 'overflow', overflow: true };
}

/** Bounding box of a set of rectangles, or null when there are none. */
export function boundsOf(rects: PRect[]): PRect | null {
  if (!rects.length) return null;
  const x0 = Math.min(...rects.map((r) => r.x));
  const y0 = Math.min(...rects.map((r) => r.y));
  const x1 = Math.max(...rects.map((r) => r.x + r.w));
  const y1 = Math.max(...rects.map((r) => r.y + r.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
