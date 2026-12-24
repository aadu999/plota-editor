/**
 * Tidy tree layout (Reingold-Tilford shape, contour-free variant).
 *
 * Children are packed side by side; a parent is centred over the block its
 * children occupy, so sibling subtrees never overlap and the drawing reads as
 * a tree rather than a layered graph. Forests are supported: each root gets its
 * own block and the blocks are flowed along the in-rank axis.
 */
import type { Direction, LayoutEdge, LayoutNode, Placement, SpacingOptions } from '../types.ts';

export interface TreeInput {
  nodes: LayoutNode[];
  edges: LayoutEdge[];
  direction: Direction;
  spacing: SpacingOptions;
  originX: number;
  originY: number;
  /** explicit roots; otherwise every node with no incoming edge */
  roots?: string[];
}

export interface TreeOutput {
  placements: Placement[];
  rank: Record<string, number>;
  order: Record<string, number>;
}

/**
 * Parent -> children map that is a real forest even when the input is not:
 * BFS from the chosen roots claims each node exactly once.
 */
export function forestOf(
  nodes: LayoutNode[], edges: LayoutEdge[], roots?: string[],
): { roots: string[]; kids: Map<string, string[]>; depth: Map<string, number> } {
  const ids = nodes.map((n) => n.id);
  const set = new Set(ids);
  const out = new Map<string, string[]>(ids.map((i) => [i, []]));
  const indeg = new Map<string, number>(ids.map((i) => [i, 0]));
  for (const e of edges) {
    if (e.from === e.to || !set.has(e.from) || !set.has(e.to)) continue;
    out.get(e.from)!.push(e.to);
    indeg.set(e.to, indeg.get(e.to)! + 1);
  }
  let start = (roots ?? []).filter((r) => set.has(r));
  if (!start.length) start = ids.filter((i) => indeg.get(i) === 0);
  if (!start.length) {
    // fully cyclic: seed from the most connected node
    start = [...ids].sort((a, b) => out.get(b)!.length - out.get(a)!.length).slice(0, 1);
  }

  const kids = new Map<string, string[]>(ids.map((i) => [i, []]));
  const depth = new Map<string, number>();
  const claimed = new Set<string>();
  const rootList: string[] = [];
  const seed = (r: string): void => {
    if (claimed.has(r)) return;
    rootList.push(r);
    claimed.add(r);
    depth.set(r, 0);
    const q = [r];
    while (q.length) {
      const id = q.shift()!;
      for (const k of out.get(id)!) {
        if (claimed.has(k)) continue;
        claimed.add(k);
        depth.set(k, depth.get(id)! + 1);
        kids.get(id)!.push(k);
        q.push(k);
      }
    }
  };
  for (const r of start) seed(r);
  for (const id of ids) seed(id);            // stragglers become their own roots
  return { roots: rootList, kids, depth };
}

export function tree(input: TreeInput): TreeOutput {
  const { nodes, spacing, direction } = input;
  if (!nodes.length) return { placements: [], rank: {}, order: {} };
  const across = direction === 'right' || direction === 'left';
  const reverse = direction === 'up' || direction === 'left';
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const along = (n: LayoutNode): number => (across ? n.h : n.w);
  const deep = (n: LayoutNode): number => (across ? n.w : n.h);
  const gapAlong = across ? Math.round(spacing.nodeGap * 0.75) : spacing.nodeGap;
  const gapDeep = spacing.rankGap;

  const { roots, kids, depth } = forestOf(nodes, input.edges, input.roots);
  const maxDepth = Math.max(0, ...depth.values());
  const bandDeep: number[] = Array.from({ length: maxDepth + 1 }, () => 0);
  for (const n of nodes) bandDeep[depth.get(n.id) ?? 0] = Math.max(bandDeep[depth.get(n.id) ?? 0], deep(n));

  const coord = new Map<string, number>();
  const width = new Map<string, number>();

  /** iterative post-order so a 5000-deep chain cannot blow the stack */
  const postOrder = (root: string): string[] => {
    const out: string[] = [];
    const stack = [root];
    while (stack.length) {
      const id = stack.pop()!;
      out.push(id);
      for (const k of kids.get(id)!) stack.push(k);
    }
    return out.reverse();
  };

  let cursor = 0;
  for (const root of roots) {
    const order = postOrder(root);
    for (const id of order) {
      const own = along(byId.get(id)!);
      const ks = kids.get(id)!;
      if (!ks.length) { width.set(id, own); continue; }
      const kw = ks.reduce((s, k) => s + width.get(k)!, 0) + gapAlong * (ks.length - 1);
      width.set(id, Math.max(own, kw));
    }
    // pre-order placement inside the block this root owns
    const place = (id: string, left: number): void => {
      const stack: { id: string; left: number }[] = [{ id, left }];
      while (stack.length) {
        const cur = stack.pop()!;
        const w = width.get(cur.id)!;
        coord.set(cur.id, cur.left + w / 2);
        const ks = kids.get(cur.id)!;
        const kw = ks.reduce((s, k) => s + width.get(k)!, 0) + gapAlong * Math.max(0, ks.length - 1);
        let x = cur.left + (w - kw) / 2;
        for (const k of ks) { stack.push({ id: k, left: x }); x += width.get(k)! + gapAlong; }
      }
    };
    place(root, cursor);
    cursor += width.get(root)! + gapAlong * 2;
  }

  const depthAt: number[] = [];
  let d = 0;
  for (let r = 0; r <= maxDepth; r++) { depthAt[r] = d; d += bandDeep[r] + gapDeep; }

  const placements: Placement[] = [];
  const rank: Record<string, number> = {};
  const order: Record<string, number> = {};
  const perRank = new Map<number, number>();
  const sorted = [...nodes].sort((a, b) =>
    (depth.get(a.id)! - depth.get(b.id)!) || (coord.get(a.id)! - coord.get(b.id)!));
  for (const n of sorted) {
    const r0 = depth.get(n.id) ?? 0;
    const r = reverse ? maxDepth - r0 : r0;
    const a = coord.get(n.id)! - along(n) / 2;
    const dd = depthAt[r] + (bandDeep[r] - deep(n)) / 2;
    placements.push({
      id: n.id,
      x: Math.round(input.originX + (across ? dd : a)),
      y: Math.round(input.originY + (across ? a : dd)),
      w: n.w,
      h: n.h,
    });
    rank[n.id] = r;
    const k = perRank.get(r) ?? 0;
    order[n.id] = k;
    perRank.set(r, k + 1);
  }
  return { placements, rank, order };
}
