/**
 * The one geometric primitive every structural move of Phase 6 is made of:
 * translating a set of shapes (a container carries everything inside it),
 * with its exact inverse — and the check that a translation keeps the
 * drawing's spacing, run before a move is ever routed.
 *
 * Spacing rule (ours): a move may not bring a shape closer to a sibling, or
 * to the inside of its container, than the layout's own gaps
 * (`DEFAULT_SPACING`: 56 between shapes, 26 padding) — unless they were
 * already closer, in which case it may not bring them closer still. So a move
 * never makes the drawing tighter than the pipeline that drew it, and never
 * overlaps (P1) or leaves a container.
 */
import { DEFAULT_SPACING } from '../../types.ts';
import { flowAxis } from '../state/build.ts';
import { moveNode } from '../state/dirty.ts';
import type { NodeIx, SolveState, Undo } from '../state/types.ts';

/** The shapes `nodes` stand for: each, and every shape inside a container among them; sorted, each once. */
export function closureOf(s: SolveState, nodes: Iterable<NodeIx>): NodeIx[] {
  const g = s.graph, kids = s.analysis.hierarchy.children;
  const out = new Set<NodeIx>();
  const visit = (v: NodeIx): void => {
    if (out.has(v)) return;
    out.add(v);
    for (const c of kids.get(g.nodes[v].id) ?? []) { const i = g.nodeIndex.get(c); if (i !== undefined) visit(i); }
  };
  for (const v of nodes) visit(v);
  return [...out].sort((a, b) => a - b);
}

/** A shift per shape: every shape listed moves by its own (dx, dy). */
export type Shifts = ReadonlyMap<NodeIx, readonly [number, number]>;

/** Each listed shape's shift applied to it and its contents (a container's contents take its shift). */
export function expand(s: SolveState, shifts: Shifts): Map<NodeIx, [number, number]> {
  const out = new Map<NodeIx, [number, number]>();
  for (const [v, d] of [...shifts].sort((a, b) => a[0] - b[0])) {
    for (const u of closureOf(s, [v])) if (!out.has(u)) out.set(u, [d[0], d[1]]);
  }
  return out;
}

/** Translate each listed shape (with its contents) by its shift; the undo moves them back exactly. */
export function translateEach(s: SolveState, shifts: Shifts): Undo {
  const all = [...expand(s, shifts)].filter(([, d]) => d[0] !== 0 || d[1] !== 0).sort((a, b) => a[0] - b[0]);
  const undos = all.map(([v, d]) => moveNode(s, v, d[0], d[1]));
  return () => { for (let i = undos.length - 1; i >= 0; i--) undos[i](); };
}

/** Translate `nodes` (with their contents) by (dx, dy); the undo moves them back exactly. */
export function translate(s: SolveState, nodes: Iterable<NodeIx>, dx: number, dy: number): Undo {
  return translateEach(s, new Map([...nodes].map((v) => [v, [dx, dy] as const])));
}

const sep = (ax: number, aw: number, bx: number, bw: number): number => Math.max(bx - (ax + aw), ax - (bx + bw));

/**
 * Would these shifts keep the spacing rule? Every moved shape whose
 * container does not move with it, against each sibling (moved or not, at
 * its new place) and its container's inside.
 */
export function keepsSpacing(s: SolveState, shifts: Shifts): boolean {
  const g = s.graph, p = s.placement;
  const moved = expand(s, shifts);
  const gap = DEFAULT_SPACING.nodeGap, pad = DEFAULT_SPACING.padding;
  const at = (u: NodeIx): [number, number] => { const d = moved.get(u); return d ? [p.x[u] + d[0], p.y[u] + d[1]] : [p.x[u], p.y[u]]; };
  for (const [v, d] of moved) {
    if (d[0] === 0 && d[1] === 0) continue;
    const parent = g.nodes[v].parent;
    const pi = parent ? g.nodeIndex.get(parent) : undefined;
    if (pi !== undefined && moved.has(pi)) continue;   // moves with its container
    const x = p.x[v], y = p.y[v], w = p.w[v], h = p.h[v];
    const [nx, ny] = at(v);
    // siblings: the same container (or both at the top level)
    for (let u = 0; u < g.nodes.length; u++) {
      if (u === v || g.nodes[u].parent !== parent) continue;
      const [ux, uy] = at(u);
      const before = Math.max(sep(x, w, p.x[u], p.w[u]), sep(y, h, p.y[u], p.h[u]));
      const after = Math.max(sep(nx, w, ux, p.w[u]), sep(ny, h, uy, p.h[u]));
      if (after < Math.min(before, gap) - 0.5) return false;
    }
    if (pi !== undefined) {
      const cx = p.x[pi], cy = p.y[pi], cw = p.w[pi], ch = p.h[pi];
      const sides = (ax: number, ay: number): number[] => [ax - cx, ay - cy, cx + cw - (ax + w), cy + ch - (ay + h)];
      const b = sides(x, y), a = sides(nx, ny);
      for (let k = 0; k < 4; k++) if (a[k] < Math.min(b[k], pad) - 0.5) return false;
    }
  }
  return true;
}

/** Centre of `v` along the flow axis and across it. */
export function centres(s: SolveState, v: NodeIx): { along: number; across: number } {
  const p = s.placement;
  const cx = p.x[v] + p.w[v] / 2, cy = p.y[v] + p.h[v] / 2;
  return flowAxis(s.graph) === 'y' ? { along: cy, across: cx } : { along: cx, across: cy };
}

/** A shift `d` across the flow as (dx, dy). */
export const across = (s: SolveState, d: number): [number, number] => (flowAxis(s.graph) === 'y' ? [d, 0] : [0, d]);
/** A shift `d` along the flow as (dx, dy). */
export const along = (s: SolveState, d: number): [number, number] => (flowAxis(s.graph) === 'y' ? [0, d] : [d, 0]);
