/**
 * Corridors sized by traffic estimated from the IR before routing (A0 PR 5.2,
 * P14). The corridors are the gaps between consecutive lines along the flow
 * (between ranks): PR 5.1 measured that the gaps across the flow are not
 * channels (most of their bands overlap). A corridor's traffic is the number
 * of connectors whose ends lie on lines either side of it — every one of them
 * must cross it, and any that turns does so in it. P14's width for `n` of
 * them is `n × LANE_PITCH + margin` (32 px, `GUTTER_MARGIN`, M17).
 *
 * Measuring, not deciding: the same rule installed in `layered`
 * (`LayeredStrategy.corridor`, `tools/compiler/experiments.mjs` strategies
 * `corridors` and `corridors-exact`) made the review worse on more classes
 * than it helped (A0 §10, PR 5.2), so nothing on the import path calls this.
 * Orthogonal compaction sizing gaps by what passes through them: Tamassia
 * 1987; the estimate and the margin are ours.
 */
import type { SolveState } from '../state/types.ts';
import type { Grid } from './grid.ts';

/** Air beside the outermost lanes of a corridor, both sides together (M17's `GUTTER_MARGIN`). */
export const CORRIDOR_MARGIN = 32;

/** Fill `grid.traffic` along the flow from the IR: per corridor, the connectors whose end lines are on either side of it. */
export function estimateTraffic(s: SolveState, grid: Grid): number[] {
  const k = grid.flow;
  const line = k === 'x' ? grid.col : grid.row;
  const out = new Array(Math.max(0, grid.lines[k].length - 1)).fill(0);
  for (const e of s.graph.edges) {
    if (e.selfLoop) continue;
    const a = line[s.graph.nodeIndex.get(e.from)!], b = line[s.graph.nodeIndex.get(e.to)!];
    if (a < 0 || b < 0 || a === b) continue;
    for (let i = Math.min(a, b); i < Math.max(a, b); i++) out[i]++;
  }
  grid.traffic[k] = out;
  return out;
}

/** P14: px each corridor along the flow lacks for its estimated traffic (0 where it has room). */
export function corridorNeeds(grid: Grid, margin = CORRIDOR_MARGIN): number[] {
  const k = grid.flow;
  return grid.traffic[k].map((n, i) => (n ? Math.max(0, Math.round(n * grid.pitch + margin - grid.gap(k, i))) : 0));
}

/** Widen every corridor to its need, last first so indices hold; returns one undo for all. */
export function widenCorridors(grid: Grid, needs: number[]): () => void {
  const undos: (() => void)[] = [];
  for (let i = needs.length - 1; i >= 0; i--) if (needs[i] > 0) undos.push(grid.expand(grid.flow, i, needs[i]));
  return () => { while (undos.length) undos.pop()!(); };
}
