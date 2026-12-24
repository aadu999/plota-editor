/**
 * Circular layout: one ring, ordered so that few chords cross.
 *
 * The ring order starts from a depth-first walk (neighbours land next to each
 * other) and is then improved by repeated barycentre sorting followed by a
 * best-improvement swap pass measured with the exact circular-crossing count.
 * Radius is derived from the arc each shape actually needs.
 */
import type { LayoutEdge, LayoutNode, Placement, SpacingOptions } from '../types.ts';

export interface CircularInput {
  nodes: LayoutNode[];
  edges: LayoutEdge[];
  spacing: SpacingOptions;
  originX: number;
  originY: number;
}

/** Chords (a,b) and (c,d) on a ring cross iff exactly one of c,d lies between a and b. */
export function circularCrossings(order: string[], edges: LayoutEdge[]): number {
  const pos = new Map(order.map((id, i) => [id, i]));
  const list = edges
    .filter((e) => pos.has(e.from) && pos.has(e.to) && e.from !== e.to)
    .map((e) => {
      const a = pos.get(e.from)!;
      const b = pos.get(e.to)!;
      return a < b ? [a, b] as [number, number] : [b, a] as [number, number];
    });
  let n = 0;
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const [a, b] = list[i];
      const [c, d] = list[j];
      if (a === c || a === d || b === c || b === d) continue;
      const inside = (v: number): boolean => v > a && v < b;
      if (inside(c) !== inside(d)) n++;
    }
  }
  return n;
}

export function circular(input: CircularInput): { placements: Placement[]; order: string[] } {
  const { nodes, spacing } = input;
  if (!nodes.length) return { placements: [], order: [] };
  const adj = new Map<string, string[]>(nodes.map((n) => [n.id, []]));
  for (const e of input.edges) {
    if (e.from === e.to || !adj.has(e.from) || !adj.has(e.to)) continue;
    adj.get(e.from)!.push(e.to);
    adj.get(e.to)!.push(e.from);
  }

  // seed: DFS so neighbours start adjacent
  const seen = new Set<string>();
  let order: string[] = [];
  const seeds = [...nodes].sort((a, b) => adj.get(b.id)!.length - adj.get(a.id)!.length);
  for (const s of seeds) {
    if (seen.has(s.id)) continue;
    const stack = [s.id];
    while (stack.length) {
      const id = stack.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      order.push(id);
      for (const nb of adj.get(id)!) if (!seen.has(nb)) stack.push(nb);
    }
  }

  let best = order.slice();
  let bestCost = circularCrossings(best, input.edges);
  for (let round = 0; round < 6 && bestCost > 0; round++) {
    const pos = new Map(order.map((id, i) => [id, i]));
    const bary = new Map<string, number>();
    for (const id of order) {
      const nb = adj.get(id)!;
      bary.set(id, nb.length ? nb.reduce((s, k) => s + (pos.get(k) ?? 0), 0) / nb.length : pos.get(id)!);
    }
    order = [...order].sort((a, b) => (bary.get(a)! - bary.get(b)!) || (pos.get(a)! - pos.get(b)!));
    let cost = circularCrossings(order, input.edges);
    // one best-improvement swap pass
    for (let i = 0; i < order.length; i++) {
      for (let j = i + 1; j < order.length; j++) {
        [order[i], order[j]] = [order[j], order[i]];
        const c = circularCrossings(order, input.edges);
        if (c < cost) cost = c;
        else [order[i], order[j]] = [order[j], order[i]];
      }
      if (order.length > 60) break;            // the swap pass is O(n^2 * E)
    }
    if (cost < bestCost) { bestCost = cost; best = order.slice(); }
  }

  const byId = new Map(nodes.map((n) => [n.id, n]));
  const need = best.reduce((s, id) => {
    const n = byId.get(id)!;
    return s + Math.max(n.w, n.h) + spacing.nodeGap;
  }, 0);
  const r = Math.max(140, need / (Math.PI * 2));
  const placements: Placement[] = best.map((id, i) => {
    const n = byId.get(id)!;
    const a = (i / best.length) * Math.PI * 2 - Math.PI / 2;
    return { id, x: Math.cos(a) * r - n.w / 2, y: Math.sin(a) * r - n.h / 2, w: n.w, h: n.h };
  });
  const x0 = Math.min(...placements.map((p) => p.x));
  const y0 = Math.min(...placements.map((p) => p.y));
  for (const p of placements) {
    p.x = Math.round(p.x - x0 + input.originX);
    p.y = Math.round(p.y - y0 + input.originY);
  }
  return { placements, order: best };
}
