/**
 * Reading the drawing back.
 *
 * This is the "preserve intent" half of the engine, and the reason Tidy Up on a
 * hand-built diagram does not scramble it. Nothing here needs the user to have
 * pinned or declared anything: it looks at where the shapes already are and
 * turns the regularities it finds into soft preferences the layout run then
 * tries to keep.
 *
 * What it reads:
 *   - alignment groups   shapes the user lined up stay lined up
 *   - flow direction     a deliberate vertical (or horizontal) flow is kept
 *   - spacing            the gap the user actually used becomes the target gap
 *   - sibling clusters   children of one shape stay together
 *   - reading order      the left-to-right / top-to-bottom order of each rank
 *                        seeds the crossing-reduction sweep, so equally good
 *                        orderings resolve to the one already on screen
 */
import type {
  Direction, LayoutGraph, LayoutNode, SoftPreference, SpacingOptions,
} from './types.ts';
import { DEFAULT_SPACING } from './types.ts';

const TOL = 8;

const cx = (n: LayoutNode): number => n.x + n.w / 2;
const cy = (n: LayoutNode): number => n.y + n.h / 2;

export interface Inferred {
  preferences: SoftPreference[];
  /** null when the drawing has no clear flow */
  direction: Direction | null;
  spacing: Partial<SpacingOptions>;
  /** id -> sort key within its rank, from where the shape sits now */
  seedOrder: Map<string, number>;
  /** human lines for the "what we kept" readout */
  notes: string[];
}

/**
 * Cluster values that are within `tol` of *each other*, not merely of their
 * neighbour.
 *
 * The difference matters. Single-linkage chaining would read a staircase of
 * shapes five pixels apart as one perfectly aligned column, and then the
 * refinement pass would dutifully stack them all on one line. Comparing
 * against the group's anchor caps every group's spread at `tol`, so a gradient
 * stays a gradient and only a real alignment reads as one.
 */
export function clusterBy<T>(items: T[], value: (t: T) => number, tol: number): T[][] {
  const sorted = [...items].sort((a, b) => value(a) - value(b));
  const out: T[][] = [];
  let cur: T[] = [];
  let anchor = NaN;
  for (const it of sorted) {
    const v = value(it);
    if (cur.length && v - anchor > tol) { out.push(cur); cur = []; }
    if (!cur.length) anchor = v;
    cur.push(it);
  }
  if (cur.length) out.push(cur);
  return out;
}

/**
 * The gap people actually used - but only when they used *a* gap.
 *
 * A scatter of shapes has a median gap too, and adopting it would blow the
 * tidied diagram up to the size of the mess it replaced. So the median is only
 * returned when the samples agree: at least two of them, and a coefficient of
 * variation under 0.4. Otherwise the caller keeps its default.
 */
export function modalGap(values: number[]): number | null {
  const good = values.filter((v) => v > 4 && v < 400).sort((a, b) => a - b);
  if (good.length < 2) return null;
  const mean = good.reduce((s, v) => s + v, 0) / good.length;
  if (mean <= 0) return null;
  const sd = Math.sqrt(good.reduce((s, v) => s + (v - mean) ** 2, 0) / good.length);
  if (sd / mean > 0.4) return null;
  return good[good.length >> 1];
}

export function inferIntent(graph: LayoutGraph): Inferred {
  const leaves = graph.nodes.filter((n) => !n.container);
  const pool = leaves.length >= 2 ? leaves : graph.nodes;
  const notes: string[] = [];
  const preferences: SoftPreference[] = [];

  // alignment groups
  const columns = clusterBy(pool, cx, TOL).filter((g) => g.length >= 2);
  const rows = clusterBy(pool, cy, TOL).filter((g) => g.length >= 2);
  // Two shapes sharing a centre line to the pixel is a decision, not an
  // accident - including when every shape in the drawing shares it, which is
  // what a hand-built single column looks like.
  const meaningful = (g: LayoutNode[]): boolean => g.length >= 2;
  for (const g of columns) {
    if (!meaningful(g)) continue;
    preferences.push({ type: 'alignColumn', ids: g.map((n) => n.id), weight: Math.min(2, g.length / 3) });
  }
  for (const g of rows) {
    if (!meaningful(g)) continue;
    preferences.push({ type: 'alignRow', ids: g.map((n) => n.id), weight: Math.min(2, g.length / 3) });
  }
  // A set that reads as both a row and a column is a point, not an alignment;
  // keeping both would ask the refinement pass to collapse it.
  const keySet = (g: LayoutNode[]): string => g.map((n) => n.id).sort().join(',');
  const rowKeys = new Set(rows.filter(meaningful).map(keySet));
  for (let i = preferences.length - 1; i >= 0; i--) {
    const p = preferences[i];
    if (p.type === 'alignColumn' && rowKeys.has([...p.ids].sort().join(','))) preferences.splice(i, 1);
  }

  const alignedGroups = columns.filter(meaningful).length + rows.filter(meaningful).length;
  if (alignedGroups) notes.push(`kept ${alignedGroups} alignment group(s) the drawing already had`);

  // flow direction
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const votes: Record<Direction, number> = { down: 0, up: 0, right: 0, left: 0 };
  let counted = 0;
  for (const e of graph.edges) {
    const a = byId.get(e.from);
    const b = byId.get(e.to);
    if (!a || !b || a === b) continue;
    const dx = cx(b) - cx(a);
    const dy = cy(b) - cy(a);
    if (Math.abs(dx) < 2 && Math.abs(dy) < 2) continue;
    counted++;
    if (Math.abs(dy) >= Math.abs(dx)) votes[dy > 0 ? 'down' : 'up']++;
    else votes[dx > 0 ? 'right' : 'left']++;
  }
  let direction: Direction | null = null;
  if (counted >= 2) {
    const best = (Object.keys(votes) as Direction[]).sort((a, b) => votes[b] - votes[a])[0];
    if (votes[best] / counted >= 0.5) {
      direction = best;
      notes.push(`kept the ${best === 'down' || best === 'up' ? 'vertical' : 'horizontal'} flow (${best})`);
    }
  }

  // spacing the user actually used
  const hGaps: number[] = [];
  const vGaps: number[] = [];
  for (const g of rows) {
    const s = [...g].sort((a, b) => a.x - b.x);
    for (let i = 1; i < s.length; i++) hGaps.push(s[i].x - (s[i - 1].x + s[i - 1].w));
  }
  for (const g of columns) {
    const s = [...g].sort((a, b) => a.y - b.y);
    for (let i = 1; i < s.length; i++) vGaps.push(s[i].y - (s[i - 1].y + s[i - 1].h));
  }
  const spacing: Partial<SpacingOptions> = {};
  const across = direction === 'right' || direction === 'left';
  const inRank = modalGap(across ? vGaps : hGaps);
  const betweenRanks = modalGap(across ? hGaps : vGaps);
  // never more than twice the default: a tidy-up should not inherit sprawl
  if (inRank !== null) spacing.nodeGap = clamp(inRank, 24, DEFAULT_SPACING.nodeGap * 2);
  if (betweenRanks !== null) spacing.rankGap = clamp(betweenRanks, 32, DEFAULT_SPACING.rankGap * 2);
  if (inRank !== null || betweenRanks !== null) {
    notes.push(`kept the spacing already in use (${spacing.nodeGap ?? '-'} / ${spacing.rankGap ?? '-'}px)`);
    preferences.push({ type: 'spacing', nodeGap: spacing.nodeGap, rankGap: spacing.rankGap });
  }

  // sibling clusters: everything fanning out of one shape stays together
  const kidsOf = new Map<string, string[]>();
  for (const e of graph.edges) {
    if (e.from === e.to) continue;
    const k = kidsOf.get(e.from);
    if (k) k.push(e.to); else kidsOf.set(e.from, [e.to]);
  }
  let sib = 0;
  for (const [, kids] of kidsOf) {
    if (kids.length < 2) continue;
    preferences.push({ type: 'sibling', ids: [...new Set(kids)], weight: 1 });
    sib++;
  }
  // container membership is a sibling relation too
  const inContainer = new Map<string, string[]>();
  for (const n of graph.nodes) {
    if (!n.parent) continue;
    const l = inContainer.get(n.parent);
    if (l) l.push(n.id); else inContainer.set(n.parent, [n.id]);
  }
  for (const [, ids] of inContainer) {
    if (ids.length < 2) continue;
    preferences.push({ type: 'sibling', ids, weight: 2 });
    sib++;
  }
  if (sib) notes.push(`kept ${sib} sibling cluster(s) together`);

  // reading order, used to seed the crossing-reduction sweep
  const seedOrder = new Map<string, number>();
  const keyOf = across ? cy : cx;
  for (const n of graph.nodes) seedOrder.set(n.id, keyOf(n));
  if (graph.nodes.length > 1) notes.push('kept the existing left-to-right order where it costs nothing');

  preferences.push({ type: 'minimiseCrossings', weight: 1.5 });
  preferences.push({ type: 'compact', weight: 0.6 });

  return { preferences, direction, spacing, seedOrder, notes };
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, Math.round(v)));
