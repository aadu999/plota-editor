/**
 * Pure geometry for the editor's direct-manipulation affordances.
 *
 * Nothing here touches React, the store or the DOM: the floating toolbar's
 * position, the quick-add slots and the spacing runs are all decided by these
 * functions so they can be asserted in `node:test` instead of by eye.
 */
import type { DNode, ID, Rect } from '../engine/types';
import { DEFAULT_SPACING } from '../layout/types';

// ───────────────────────────────────────────── floating toolbar

export type ToolbarSide = 'above' | 'below' | 'right' | 'left';

export interface ToolbarPlacement {
  /** top-left of the toolbar, in the canvas viewport's own pixels */
  x: number;
  y: number;
  side: ToolbarSide;
  /** true when the selection is so large that no side fits without overlap */
  overlaps: boolean;
}

/** Distance between the selection frame and the toolbar, px. */
export const TOOLBAR_GAP = 12;
/** Keep-out band along the viewport edges, px. */
export const TOOLBAR_MARGIN = 8;

const clamp = (v: number, lo: number, hi: number): number =>
  hi < lo ? lo : Math.min(hi, Math.max(lo, v));

const overlap = (a: Rect, b: Rect): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/**
 * Where the contextual toolbar goes for a selection.
 *
 * Preference order is above → below → right → left. The first side with real
 * room wins, which is what makes the bar "flip" when the selection is pushed
 * against the top or the bottom of the viewport. `x` is centred on the
 * selection and then clamped inside the viewport, so a shape at the far left
 * still gets a fully visible bar.
 *
 * The degenerate case — a selection that fills the viewport — cannot be
 * satisfied: every position overlaps something. It is pinned to the bottom
 * margin and flagged `overlaps`, so the caller can drop the bar's opacity
 * rather than silently covering the shape.
 */
export function placeToolbar(
  sel: Rect,
  size: { w: number; h: number },
  vp: { w: number; h: number },
  gap = TOOLBAR_GAP,
  margin = TOOLBAR_MARGIN,
): ToolbarPlacement {
  const midX = clamp(sel.x + sel.w / 2 - size.w / 2, margin, vp.w - margin - size.w);
  const midY = clamp(sel.y + sel.h / 2 - size.h / 2, margin, vp.h - margin - size.h);

  const tries: { side: ToolbarSide; x: number; y: number }[] = [
    { side: 'above', x: midX, y: sel.y - gap - size.h },
    { side: 'below', x: midX, y: sel.y + sel.h + gap },
    { side: 'right', x: sel.x + sel.w + gap, y: midY },
    { side: 'left', x: sel.x - gap - size.w, y: midY },
  ];

  for (const t of tries) {
    const inside = t.x >= margin && t.y >= margin &&
      t.x + size.w <= vp.w - margin && t.y + size.h <= vp.h - margin;
    if (inside && !overlap({ ...t, w: size.w, h: size.h }, sel)) {
      return { x: Math.round(t.x), y: Math.round(t.y), side: t.side, overlaps: false };
    }
  }

  const y = clamp(vp.h - margin - size.h, margin, Math.max(margin, vp.h - margin - size.h));
  return { x: Math.round(midX), y: Math.round(y), side: 'below', overlaps: true };
}

// ───────────────────────────────────────────── quick-add ghosts

export type Dir = 'n' | 's' | 'e' | 'w';
export const DIRS: Dir[] = ['n', 'e', 's', 'w'];

/**
 * Gap used when quick-add drops a sibling.
 *
 * The layout engine's own spacing, so a diagram grown one ghost at a time is
 * already at the pitch Tidy Up would give it: `rankGap` down the flow (the
 * engine's default direction is 'down', so vertical is between ranks) and
 * `nodeGap` across it.
 */
export const QUICK_ADD_GAP = { x: DEFAULT_SPACING.nodeGap, y: DEFAULT_SPACING.rankGap };

const snap = (v: number, grid: number): number => (grid > 0 ? Math.round(v / grid) * grid : Math.round(v));

/**
 * Where a quick-add sibling lands: one gap out from `src` in `dir`, the same
 * size as its parent, snapped to the grid, and stepped further out for as long
 * as it would land on top of something that is already there.
 */
export function quickAddRect(
  src: Rect,
  dir: Dir,
  occupied: Rect[],
  grid = 10,
  size: { w: number; h: number } = { w: src.w, h: src.h },
): Rect {
  const horiz = dir === 'e' || dir === 'w';
  const gap = horiz ? QUICK_ADD_GAP.x : QUICK_ADD_GAP.y;
  const sign = dir === 'e' || dir === 's' ? 1 : -1;
  const step = (horiz ? size.w : size.h) + gap;

  // centred on the parent across the direction of travel
  const acrossX = src.x + src.w / 2 - size.w / 2;
  const acrossY = src.y + src.h / 2 - size.h / 2;

  for (let i = 0; i < 24; i++) {
    const push = gap + i * step;
    const r: Rect = horiz
      ? {
          x: snap(sign > 0 ? src.x + src.w + push : src.x - push - size.w, grid),
          y: snap(acrossY, grid), w: size.w, h: size.h,
        }
      : {
          x: snap(acrossX, grid),
          y: snap(sign > 0 ? src.y + src.h + push : src.y - push - size.h, grid),
          w: size.w, h: size.h,
        };
    if (!occupied.some((o) => overlap(o, r))) return r;
  }
  // 24 shapes deep in one direction: give up and stack on the last try rather
  // than loop forever — the caller can still drag it clear.
  return horiz
    ? { x: snap(sign > 0 ? src.x + src.w + gap : src.x - gap - size.w, grid), y: snap(acrossY, grid), w: size.w, h: size.h }
    : { x: snap(acrossX, grid), y: snap(sign > 0 ? src.y + src.h + gap : src.y - gap - size.h, grid), w: size.w, h: size.h };
}

// ───────────────────────────────────────────── spacing runs

export type Axis = 'h' | 'v';

export interface SpacingRun {
  axis: Axis;
  /** members in visual order along `axis` */
  ids: ID[];
  /** gaps[i] is the clear space between ids[i] and ids[i+1] */
  gaps: number[];
}

/** How far two centres may differ across the run and still count as aligned. */
export const RUN_TOL = 12;

const alongMin = (n: DNode, axis: Axis): number => (axis === 'h' ? n.x : n.y);
const alongMax = (n: DNode, axis: Axis): number => (axis === 'h' ? n.x + n.w : n.y + n.h);
const crossMid = (n: DNode, axis: Axis): number => (axis === 'h' ? n.y + n.h / 2 : n.x + n.w / 2);

/**
 * The run of aligned shapes `seed` belongs to on one axis.
 *
 * "Aligned" is centre alignment across the run within `RUN_TOL`, which is what
 * both the snap guides and the eye use. Members must also not overlap along
 * the run — two shapes stacked on the same spot are not a row — and the run is
 * only returned when it has at least two members, because one shape has no gap
 * to drag.
 */
export function findRun(nodes: DNode[], seed: DNode, axis: Axis): SpacingRun | null {
  const mid = crossMid(seed, axis);
  const members = nodes
    .filter((n) => !n.hidden && Math.abs(crossMid(n, axis) - mid) <= RUN_TOL)
    .sort((a, b) => alongMin(a, axis) - alongMin(b, axis));
  if (members.length < 2) return null;

  // Overlapping neighbours break the row in two: a shape sitting on top of
  // another is not the next stop along it. Keep the chain the seed is in.
  let start = 0;
  let chain: DNode[] = [];
  for (let i = 1; i <= members.length; i++) {
    const broken = i === members.length ||
      alongMin(members[i], axis) < alongMax(members[i - 1], axis);
    if (!broken) continue;
    const part = members.slice(start, i);
    if (part.some((n) => n.id === seed.id)) chain = part;
    start = i;
  }
  if (chain.length < 2) return null;

  const gaps: number[] = [];
  for (let i = 1; i < chain.length; i++) {
    gaps.push(alongMin(chain[i], axis) - alongMax(chain[i - 1], axis));
  }
  return { axis, ids: chain.map((n) => n.id), gaps };
}

/** Both runs a seed belongs to, best (most members) first. */
export function runsOf(nodes: DNode[], seed: DNode): SpacingRun[] {
  return (['h', 'v'] as Axis[])
    .map((a) => findRun(nodes, seed, a))
    .filter((r): r is SpacingRun => !!r)
    .sort((a, b) => b.ids.length - a.ids.length);
}

/**
 * The draggable band between two consecutive members of a run: the clear gap,
 * as wide as the narrower neighbour across the run so the grip sits on the
 * line the shapes share.
 */
export function gapRects(run: SpacingRun, byId: Record<ID, DNode>): { index: number; rect: Rect }[] {
  const out: { index: number; rect: Rect }[] = [];
  for (let i = 1; i < run.ids.length; i++) {
    const a = byId[run.ids[i - 1]];
    const b = byId[run.ids[i]];
    if (!a || !b) continue;
    const lo = alongMax(a, run.axis);
    const hi = alongMin(b, run.axis);
    if (hi - lo < 1) continue;
    const thick = run.axis === 'h' ? Math.min(a.h, b.h) : Math.min(a.w, b.w);
    const mid = run.axis === 'h'
      ? (a.y + a.h / 2 + b.y + b.h / 2) / 2
      : (a.x + a.w / 2 + b.x + b.w / 2) / 2;
    out.push({
      index: i - 1,
      rect: run.axis === 'h'
        ? { x: lo, y: mid - thick / 2, w: hi - lo, h: thick }
        : { x: mid - thick / 2, y: lo, w: thick, h: hi - lo },
    });
  }
  return out;
}

/** Smallest gap a spacing drag may close to; below this shapes touch. */
export const MIN_RUN_GAP = 4;

/**
 * New positions that give every gap in the run the same value. The first
 * member never moves — a re-space grows or shrinks the run away from its head,
 * which is what keeps the drag feeling anchored.
 */
export function respacePlan(
  run: SpacingRun, byId: Record<ID, DNode>, gap: number,
): Record<ID, { x: number; y: number }> {
  const g = Math.max(MIN_RUN_GAP, Math.round(gap));
  const plan: Record<ID, { x: number; y: number }> = {};
  let cursor = 0;
  run.ids.forEach((id, i) => {
    const n = byId[id];
    if (!n) return;
    if (i === 0) { cursor = alongMax(n, run.axis); return; }
    const at = cursor + g;
    plan[id] = run.axis === 'h' ? { x: Math.round(at), y: n.y } : { x: n.x, y: Math.round(at) };
    cursor = at + (run.axis === 'h' ? n.w : n.h);
  });
  return plan;
}
