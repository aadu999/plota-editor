/**
 * Grid and orthogonal layouts.
 *
 * `grid` is a thin, honest wrapper: the connectivity-ordered packing already in
 * `src/dsl/layout.ts` is exactly the right algorithm, so this reuses it rather
 * than growing a second copy. It only adds the column choice (aspect-aware
 * instead of always near-square) and the layout-engine result shape.
 *
 * `orthogonal` is the hierarchical layout run onto a lattice: in-rank
 * coordinates are quantised to a grid pitch and 1-in/1-out chains are then
 * straightened onto a shared line, so most connectors become a single straight
 * horizontal or vertical run for the router to pick up.
 */
import { connectivityOrder, gridPack } from '../../dsl/layout.ts';
import type { LBox } from '../../dsl/layout.ts';
import type { Direction, LayoutEdge, LayoutNode, Placement, SpacingOptions } from '../types.ts';
import { layered } from './layered.ts';

export interface GridInput {
  nodes: LayoutNode[];
  edges: LayoutEdge[];
  spacing: SpacingOptions;
  originX: number;
  originY: number;
  columns?: number;
  /** target width/height of the block; 1.6 reads well on a 16:9 canvas */
  aspect?: number;
}

export function grid(input: GridInput): { placements: Placement[]; rank: Record<string, number>; order: Record<string, number> } {
  const { nodes, spacing } = input;
  if (!nodes.length) return { placements: [], rank: {}, order: {} };
  const boxes: LBox[] = nodes.map((n) => ({ id: n.id, w: n.w, h: n.h }));
  const ordered = input.edges.length ? connectivityOrder(boxes, input.edges) : boxes;

  const avgW = boxes.reduce((s, b) => s + b.w, 0) / boxes.length + input.spacing.nodeGap;
  const avgH = boxes.reduce((s, b) => s + b.h, 0) / boxes.length + input.spacing.rankGap;
  const target = input.aspect ?? 1.6;
  const columns = input.columns
    ?? Math.max(1, Math.round(Math.sqrt((boxes.length * target * avgH) / avgW)));

  const placed = gridPack(ordered, {
    originX: input.originX,
    originY: input.originY,
    gapX: spacing.nodeGap,
    gapY: spacing.rankGap,
    columns,
  });
  const rank: Record<string, number> = {};
  const order: Record<string, number> = {};
  for (const p of placed) { rank[p.id] = p.rank; order[p.id] = p.order; }
  return {
    placements: placed.map((p) => ({ id: p.id, x: p.x, y: p.y, w: p.w, h: p.h })),
    rank,
    order,
  };
}

export interface OrthogonalInput {
  nodes: LayoutNode[];
  edges: LayoutEdge[];
  direction: Direction;
  spacing: SpacingOptions;
  originX: number;
  originY: number;
  /** lattice pitch */
  pitch?: number;
}

export function orthogonal(input: OrthogonalInput): { placements: Placement[]; rank: Record<string, number>; order: Record<string, number> } {
  const pitch = input.pitch ?? 20;
  const out = layered({
    nodes: input.nodes,
    edges: input.edges,
    direction: input.direction,
    spacing: input.spacing,
    originX: input.originX,
    originY: input.originY,
    sweeps: 10,
    quantise: pitch,
  });

  // straighten chains: a node with exactly one predecessor and one successor
  // is pulled onto its neighbours' centre line when nothing else occupies it
  const across = input.direction === 'right' || input.direction === 'left';
  const pos = new Map(out.placements.map((p) => [p.id, p]));
  const preds = new Map<string, string[]>();
  const succs = new Map<string, string[]>();
  for (const e of input.edges) {
    if (e.from === e.to || !pos.has(e.from) || !pos.has(e.to)) continue;
    (succs.get(e.from) ?? succs.set(e.from, []).get(e.from)!).push(e.to);
    (preds.get(e.to) ?? preds.set(e.to, []).get(e.to)!).push(e.from);
  }
  const centre = (p: Placement): number => (across ? p.y + p.h / 2 : p.x + p.w / 2);
  const clashes = (p: Placement, want: number): boolean =>
    out.placements.some((q) => q.id !== p.id && out.rank[q.id] === out.rank[p.id] &&
      (across
        ? want - p.h / 2 < q.y + q.h + 8 && want + p.h / 2 > q.y - 8
        : want - p.w / 2 < q.x + q.w + 8 && want + p.w / 2 > q.x - 8));

  for (let pass = 0; pass < 3; pass++) {
    for (const p of out.placements) {
      const inn = preds.get(p.id) ?? [];
      const outn = succs.get(p.id) ?? [];
      if (inn.length !== 1 && outn.length !== 1) continue;
      const refs = [...inn, ...outn].map((id) => pos.get(id)).filter(Boolean) as Placement[];
      if (!refs.length) continue;
      const want = Math.round((refs.reduce((s, r) => s + centre(r), 0) / refs.length) / pitch) * pitch;
      if (Math.abs(want - centre(p)) < 1 || clashes(p, want)) continue;
      if (across) p.y = Math.round(want - p.h / 2);
      else p.x = Math.round(want - p.w / 2);
    }
  }
  return { placements: out.placements, rank: out.rank, order: out.order };
}
