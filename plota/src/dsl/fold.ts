/**
 * Folding a tall top-to-bottom flow into two columns (D7b).
 *
 * A `mode: flowchart` document lays its ranks out one under another, and a
 * runbook of a dozen steps comes out as a column four times taller than it is
 * wide: the `incident-response` template was 487 × 1868, a 0.26:1 page that
 * shows at a third of its size when fitted to a screen.
 *
 * The fold is the newspaper one, not a boustrophedon: the ranks from a cut
 * onward move to a second column that starts at the top again, so both
 * columns still read downwards (P10) and the main flow stays straight in each
 * (P5). What it costs is one connector that runs from the foot of the first
 * column to the head of the second. That is where the cut is allowed to be:
 * **only between two ranks that exactly one connector crosses**, a forward
 * one. A cut through a branch sends every arm of it across the page — the
 * "wrapping edges" Rüegg & von Hanxleden (2018) set out to minimise — and
 * measured on the template, a cut inside the severity branch drew two
 * connectors across the page where the single-connector cut draws one.
 *
 * Judged on the routed drawing (P9): a fold is taken only when it is a real
 * one (the page at most two thirds as tall), nearer the top-to-bottom band
 * (0.67–1.0) than the column, and drawn by the router with no more crossings
 * and overlaps than the column. Among those the fewest bends win, then the
 * shortest — the nearest-to-square cut on `incident-response` sent the
 * wrapping connector up the far side and over the top.
 * It trades routed length for proportion, and says so: on `incident-response`
 * 2069 → 3201 px of connector for 0.26:1 → 1.20:1, crossings 0 → 0.
 * `cicd-pipeline` has no admissible cut — its quality gate's "No" runs to
 * rank 9, so the only cuts one connector crosses are after ranks 2, 3 and 9,
 * and none of them takes the page to two thirds of its height — and keeps its
 * column. (Cut anyway, by hand, at ranks 4–7, it draws 1–2 routed crossings.)
 */
import type { DEdge, DNode, Doc } from '../engine/types';
import { measureRoutedGeometry } from '../layout/routedMetrics.ts';
import type { Placed } from './layout.ts';

/** Taller than this, over wide, and a column is worth folding. */
export const FOLD_TALL = 3;
/** Between the two columns: room for the wrapping connector and a label. */
const COLUMN_GAP = 120;
const BAND: [number, number] = [0.67, 1.0];

const deviation = (r: number): number =>
  (r < BAND[0] ? Math.log(BAND[0] / r) : r > BAND[1] ? Math.log(r / BAND[1]) : 0);

interface Box { x: number; y: number; w: number; h: number }
const extent = (list: Box[]): { x0: number; y0: number; x1: number; y1: number } => ({
  x0: Math.min(...list.map((n) => n.x)), y0: Math.min(...list.map((n) => n.y)),
  x1: Math.max(...list.map((n) => n.x + n.w)), y1: Math.max(...list.map((n) => n.y + n.h)),
});

/**
 * Fold `doc` in place when it is a tall column with an admissible cut.
 * `placed` is the layered placement that produced it (for the ranks).
 * Returns the rank the second column starts at, or null when nothing moved.
 * `tall` is the height-to-width ratio past which a fold is tried: a drawing
 * judged against another on the review's page band (`decisionFlow.ts`, M23)
 * tries from the band's edge.
 */
export function foldTallFlow(doc: Doc, placed: Placed[], tall = FOLD_TALL): number | null {
  const nodes: DNode[] = placed.map((p) => doc.nodes[p.id]).filter((n): n is DNode => !!n);
  if (nodes.length < 6) return null;
  const all = extent(nodes);
  const W = all.x1 - all.x0, H = all.y1 - all.y0;
  if (!(W > 0) || H / W <= tall) return null;

  const rank = new Map(placed.map((p) => [p.id, p.rank]));
  const ranks = Math.max(...placed.map((p) => p.rank)) + 1;
  const edges: DEdge[] = Object.values(doc.edges).filter((e) =>
    rank.has(e.from.node ?? '') && rank.has(e.to.node ?? ''));
  const rankOf = (id: string | undefined): number => rank.get(id ?? '') ?? 0;
  const top = (k: number): number => Math.min(...nodes.filter((n) => rankOf(n.id) === k).map((n) => n.y));

  const before = measureRoutedGeometry(doc);
  const conflicts = (m: { crossings: number; overlaps: number }): number => m.crossings + m.overlaps;

  let best: { k: number; bends: number; length: number; at: Map<string, { x: number; y: number }> } | null = null;
  // a second column needs at least two ranks, and so does the first
  for (let k = 2; k <= ranks - 2; k++) {
    const crossing = edges.filter((e) => {
      const a = rankOf(e.from.node), b = rankOf(e.to.node);
      return (a < k && b >= k) || (b < k && a >= k);
    });
    if (crossing.length !== 1 || rankOf(crossing[0].from.node) >= k) continue;
    const first = nodes.filter((n) => rankOf(n.id) < k);
    const second = nodes.filter((n) => rankOf(n.id) >= k);
    const a = extent(first), b = extent(second);
    const dx = a.x1 + COLUMN_GAP - b.x0, dy = top(0) - top(k);
    const at = new Map(second.map((n) => [n.id, { x: n.x + dx, y: n.y + dy }]));

    const trial = structuredClone(doc);
    for (const [id, p] of at) { trial.nodes[id].x = p.x; trial.nodes[id].y = p.y; }
    const folded = extent([...first, ...second.map((n) => ({ ...n, ...at.get(n.id)! }))]);
    const ratio = (folded.x1 - folded.x0) / (folded.y1 - folded.y0);
    // a fold, not a ledge: a second column of two ranks under one long
    // wrapping connector leaves the page as tall as it was
    if (folded.y1 - folded.y0 > (2 / 3) * H) continue;
    if (deviation(ratio) >= deviation(W / H)) continue;
    const after = measureRoutedGeometry(trial);
    if (conflicts(after) > conflicts(before)) continue;
    // then the drawing with the fewest bends, then the shortest: where the
    // wrapping connector has to climb round something, both say so
    if (!best || after.bends < best.bends || (after.bends === best.bends && after.length < best.length)) {
      best = { k, bends: after.bends, length: after.length, at };
    }
  }
  if (!best) return null;
  for (const [id, p] of best.at) { doc.nodes[id].x = p.x; doc.nodes[id].y = p.y; }
  return best.k;
}
