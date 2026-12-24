/**
 * Swimlane and timeline layout.
 *
 * The flow axis is ranked exactly the way the hierarchical layout ranks it
 * (cycle-safe longest path), and the *other* axis is spent entirely on lane
 * membership: a shape never leaves its lane, and every lane is grown until its
 * busiest rank fits. That is the property that makes a swimlane diagram
 * readable and the one naive "layout then nudge" implementations lose.
 *
 * `timeline` is the degenerate one-lane case: everything on a single band,
 * ordered by rank, evenly spaced.
 */
import type { Direction, LayoutEdge, LayoutNode, Placement, SpacingOptions } from '../types.ts';
import { assignRanks, findBackEdges } from './layered.ts';

export interface Lane { id: string; members: string[] }

export interface SwimlaneInput {
  nodes: LayoutNode[];
  edges: LayoutEdge[];
  lanes: Lane[];
  direction: Direction;
  spacing: SpacingOptions;
  originX: number;
  originY: number;
}

export interface SwimlaneOutput {
  placements: Placement[];
  /** the lane frames themselves, sized to their contents */
  laneRects: Placement[];
  rank: Record<string, number>;
  order: Record<string, number>;
}

/** Rank every node along the flow axis, cycles removed. */
export function flowRanks(nodes: LayoutNode[], edges: LayoutEdge[]): Map<string, number> {
  const ids = nodes.map((n) => n.id);
  const back = findBackEdges(ids, edges);
  const acyclic = edges
    .filter((e) => e.from !== e.to)
    .map((e) => (back.has(`${e.from} ${e.to}`) ? { from: e.to, to: e.from } : { from: e.from, to: e.to }));
  return assignRanks(ids, acyclic);
}

export function swimlane(input: SwimlaneInput): SwimlaneOutput {
  const { nodes, spacing, direction } = input;
  if (!nodes.length) return { placements: [], laneRects: [], rank: {}, order: {} };
  const byId = new Map(nodes.map((n) => [n.id, n]));
  // flow runs along x for left/right, along y for up/down
  const acrossFlow = direction === 'right' || direction === 'left';
  const reverse = direction === 'up' || direction === 'left';
  const flowSize = (n: LayoutNode): number => (acrossFlow ? n.w : n.h);
  const laneSize = (n: LayoutNode): number => (acrossFlow ? n.h : n.w);

  const rank = flowRanks(nodes, input.edges);
  const laneOf = new Map<string, number>();
  input.lanes.forEach((l, i) => l.members.forEach((m) => { if (byId.has(m)) laneOf.set(m, i); }));
  const laneCount = Math.max(1, input.lanes.length);
  for (const n of nodes) if (!laneOf.has(n.id)) laneOf.set(n.id, 0);

  const maxRank = Math.max(0, ...rank.values());
  const key = (l: number, r: number): string => `${l}:${r}`;
  const cells = new Map<string, string[]>();
  for (const n of nodes) {
    const k = key(laneOf.get(n.id)!, rank.get(n.id)!);
    const c = cells.get(k);
    if (c) c.push(n.id); else cells.set(k, [n.id]);
  }
  for (const list of cells.values()) list.sort((a, b) => (laneSize(byId.get(a)!) - laneSize(byId.get(b)!)) || (a < b ? -1 : 1));

  // rank extent: the deepest cell in that rank, across all lanes
  const rankExtent: number[] = Array.from({ length: maxRank + 1 }, () => 0);
  const laneExtent: number[] = Array.from({ length: laneCount }, () => 0);
  for (let l = 0; l < laneCount; l++) {
    for (let r = 0; r <= maxRank; r++) {
      const ids = cells.get(key(l, r)) ?? [];
      if (!ids.length) continue;
      rankExtent[r] = Math.max(rankExtent[r], ...ids.map((i) => flowSize(byId.get(i)!)));
      const stack = ids.reduce((s, i) => s + laneSize(byId.get(i)!), 0) + spacing.nodeGap * (ids.length - 1);
      laneExtent[l] = Math.max(laneExtent[l], stack);
    }
  }
  for (let l = 0; l < laneCount; l++) laneExtent[l] = Math.max(laneExtent[l], 90);
  for (let r = 0; r <= maxRank; r++) rankExtent[r] = Math.max(rankExtent[r], 40);

  const pad = spacing.padding;
  const header = spacing.headerHeight;
  const laneAt: number[] = [];
  let lp = 0;
  for (let l = 0; l < laneCount; l++) {
    laneAt[l] = lp;
    lp += laneExtent[l] + pad * 2 + spacing.nodeGap * 0.5;
  }
  const rankAt: number[] = [];
  let rp = header + pad;
  for (let r = 0; r <= maxRank; r++) {
    rankAt[r] = rp;
    rp += rankExtent[r] + spacing.rankGap;
  }
  const flowTotal = Math.max(rp - spacing.rankGap + pad, 160);

  const placements: Placement[] = [];
  const rankOut: Record<string, number> = {};
  const orderOut: Record<string, number> = {};
  for (let l = 0; l < laneCount; l++) {
    for (let r = 0; r <= maxRank; r++) {
      const ids = cells.get(key(l, r)) ?? [];
      if (!ids.length) continue;
      const stack = ids.reduce((s, i) => s + laneSize(byId.get(i)!), 0) + spacing.nodeGap * (ids.length - 1);
      let cross = laneAt[l] + pad + (laneExtent[l] - stack) / 2;
      const rr = reverse ? maxRank - r : r;
      ids.forEach((id, i) => {
        const n = byId.get(id)!;
        const flow = rankAt[rr] + (rankExtent[rr] - flowSize(n)) / 2;
        placements.push({
          id,
          x: Math.round(input.originX + (acrossFlow ? flow : cross)),
          y: Math.round(input.originY + (acrossFlow ? cross : flow)),
          w: n.w,
          h: n.h,
        });
        rankOut[id] = rr;
        orderOut[id] = l * 1000 + i;
        cross += laneSize(n) + spacing.nodeGap;
      });
    }
  }

  const laneRects: Placement[] = input.lanes.map((l, i) => ({
    id: l.id,
    x: Math.round(input.originX + (acrossFlow ? 0 : laneAt[i])),
    y: Math.round(input.originY + (acrossFlow ? laneAt[i] : 0)),
    w: Math.round(acrossFlow ? flowTotal : laneExtent[i] + pad * 2),
    h: Math.round(acrossFlow ? laneExtent[i] + pad * 2 : flowTotal),
  }));

  return { placements, laneRects, rank: rankOut, order: orderOut };
}

export interface TimelineInput {
  nodes: LayoutNode[];
  edges: LayoutEdge[];
  direction: Direction;
  spacing: SpacingOptions;
  originX: number;
  originY: number;
}

/** Everything on one band, in flow order, evenly spaced. */
export function timeline(input: TimelineInput): SwimlaneOutput {
  const rank = flowRanks(input.nodes, input.edges);
  const ordered = [...input.nodes].sort((a, b) => (rank.get(a.id)! - rank.get(b.id)!) || (a.id < b.id ? -1 : 1));
  const across = input.direction === 'right' || input.direction === 'left';
  const reverse = input.direction === 'up' || input.direction === 'left';
  const list = reverse ? [...ordered].reverse() : ordered;
  const gap = input.spacing.rankGap;
  const band = Math.max(0, ...list.map((n) => (across ? n.h : n.w)));

  const placements: Placement[] = [];
  const rankOut: Record<string, number> = {};
  const orderOut: Record<string, number> = {};
  let p = 0;
  list.forEach((n, i) => {
    const cross = (band - (across ? n.h : n.w)) / 2;
    placements.push({
      id: n.id,
      x: Math.round(input.originX + (across ? p : cross)),
      y: Math.round(input.originY + (across ? cross : p)),
      w: n.w,
      h: n.h,
    });
    rankOut[n.id] = i;
    orderOut[n.id] = 0;
    p += (across ? n.w : n.h) + gap;
  });
  return { placements, laneRects: [], rank: rankOut, order: orderOut };
}
