/**
 * Hierarchical composition (A0 PR 7.3): containers constructed by the
 * compiler. Each container's own graph — its direct children, a child
 * container standing in as one block — is solved by the level constructor
 * (`construct.ts`), which gives the container its intrinsic size (the
 * level's extent, the frame's padding and title band around it); the
 * container is then one block at its parent's level, and the parent is
 * solved the same way, up to the chart. Connectors between containers are
 * lifted to the blocks at the level of their lowest common container, so
 * every connector shapes exactly one level; the drawing is then routed whole
 * (the canvas's router: between the frames, and inside them).
 *
 * This is the compound-graph layout of the literature done bottom-up:
 * K. Sugiyama, K. Misue, "Visualization of structural information:
 * automatic drawing of compound digraphs", IEEE SMC 21(4), 1991; G. Sander,
 * "Layout of compound directed graphs", Technical report A/03/96, Universität
 * des Saarlandes, 1996 (nested layouts, a subgraph as a node of its parent);
 * the recursive treatment of hierarchy in C. D. Schulze, M. Spönemann,
 * R. von Hanxleden, JVLC 25(2), 2014 (ELK Layered's hierarchy handling, each
 * level laid out separately). A container's own `direction` is kept, as the
 * reader declares it; otherwise its nearest ancestor's. The padding and
 * title band are the layout's own (`DEFAULT_SPACING`).
 */
import { DEFAULT_SPACING } from '../../types.ts';
import { analyzeSemantics } from '../ir/analyze.ts';
import { buildSemanticGraph, type RawEdge, type RawNode } from '../ir/build.ts';
import type { EdgeRole } from '../ir/edgeRoles.ts';
import type { FlowDirection, SemanticGraph } from '../ir/types.ts';
import { constructPlacement, type Anchors, type ConstructOptions, type Constructed, type Face } from './construct.ts';

export interface Box { x: number; y: number; w: number; h: number }

export interface Composed {
  /** every shape and container, absolute, the drawing's top-left at (0, 0) */
  boxes: Map<string, Box>;
  /** each level's construction, by container id ('' the chart) */
  levels: Map<string, Constructed>;
  /** faces a contract fixes, per connector (only where the level saw the connector's own ends) */
  faces: Map<string, { from: Face; to: Face }>;
  /** the role each connector took at the level that placed it */
  roles: Map<string, EdgeRole>;
  /** connectors that stand on a decision's row at their level */
  rows: Map<string, string>;
}

/** Passes over the hierarchy: one alone, then with ports from the last (ours, by measurement). */
export const HIERARCHY_PASSES = 2;
/** A container with nothing in it (ours: one small shape's room). */
const EMPTY = { w: 160, h: 72 };

export function constructHierarchy(g: SemanticGraph, dirOf: (container: string) => FlowDirection = () => g.direction, root: ConstructOptions = {}): Composed {
  const pad = DEFAULT_SPACING.padding, head = DEFAULT_SPACING.headerHeight;
  const node = (id: string) => g.nodes[g.nodeIndex.get(id)!];
  const kids = new Map<string, string[]>();
  for (const v of g.nodes) (kids.get(v.parent ?? '') ?? kids.set(v.parent ?? '', []).get(v.parent ?? '')!).push(v.id);
  /** the ancestor of `id` (or itself) whose parent is `c`; null when `id` is not inside `c` or is `c` */
  const lift = (id: string, c: string): string | null => {
    let cur: string | null = id;
    while (cur !== null) {
      const p: string = node(cur).parent ?? '';
      if (p === c) return cur;
      cur = p === '' ? null : p;
    }
    return null;
  };
  const size = new Map<string, { w: number; h: number }>();
  const rel = new Map<string, { x: number; y: number }>();   // top-left inside the parent's content box
  const levels = new Map<string, Constructed>();
  const faces = new Map<string, { from: Face; to: Face }>();
  const roles = new Map<string, EdgeRole>();
  const rows = new Map<string, string>();

  /**
   * A container's ports, read off the previous pass's boxes (`Anchors`): each connector with one end
   * inside, its inner end lifted to a member, its outer end's centre across the container's flow
   * (relative to the container's content box) and whether it lies before or after the container
   * along it.
   */
  const anchorsOf = (c: string, prev: Map<string, Box>): Anchors => {
    const out = new Map<string, { pos: number; before: boolean }[]>();
    const cb = prev.get(c);
    if (c === '' || !cb) return out;
    const d = dirOf(c), acrossX = d === 'down' || d === 'up', sign = d === 'up' || d === 'left' ? -1 : 1;
    const ox = cb.x + pad, oy = cb.y + head + pad;
    const centre = (b: Box): { x: number; y: number } => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
    const mid = centre(cb);
    for (const e of g.edges) {
      const u = lift(e.from, c), v = lift(e.to, c);
      if ((u === null) === (v === null)) continue;
      const inner = (u ?? v)!, outer = u === null ? e.from : e.to;
      const ob = prev.get(outer);
      if (!ob) continue;
      const p = centre(ob);
      const along = sign * (acrossX ? p.y - mid.y : p.x - mid.x);
      (out.get(inner) ?? out.set(inner, []).get(inner)!).push({ pos: acrossX ? p.x - ox : p.y - oy, before: along < 0 });
    }
    return out;
  };
  let prevBoxes: Map<string, Box> | null = null;

  const solve = (c: string): { w: number; h: number } => {
    const members = kids.get(c) ?? [];
    for (const k of members) if (node(k).container) size.set(k, solve(k));
    if (!members.length) return EMPTY;
    const raw: RawNode[] = members.map((k) => {
      const v = node(k);
      const s = v.container ? size.get(k)! : { w: v.w, h: v.h };
      return { id: k, kind: v.container ? 'block' : v.kind, label: v.label, w: s.w, h: s.h };
    });
    const edges: RawEdge[] = [];
    for (const e of g.edges) {
      const u = lift(e.from, c), v = lift(e.to, c);
      if (u === null || v === null || (u === v && e.from !== e.to)) continue;
      if (u === v && (u !== e.from || v !== e.to)) continue;
      edges.push({ id: e.id, from: u, to: v, label: e.label, bidirectional: e.bidirectional, importance: e.importance, styleKey: e.styleKey });
    }
    const lg = buildSemanticGraph(raw, edges, c === '' ? g.direction : dirOf(c), g.source);
    const built = constructPlacement(lg, analyzeSemantics(lg), prevBoxes ? anchorsOf(c, prevBoxes) : undefined, c === '' ? root : {});
    levels.set(c, built);
    for (const k of members) rel.set(k, built.at.get(k)!);
    for (const e of lg.edges) {
      const orig = g.edges[g.edgeIndex.get(e.id)!];
      roles.set(e.id, built.roles[e.index]);
      const f = built.faces.get(e.id);
      if (f && orig.from === e.from && orig.to === e.to) faces.set(e.id, f);
    }
    for (const [t, d] of built.rows) rows.set(t, d);
    return c === '' ? built.size : { w: built.size.w + 2 * pad, h: built.size.h + 2 * pad + head };
  };
  const place = (c: string, ox: number, oy: number, boxes: Map<string, Box>): void => {
    for (const k of kids.get(c) ?? []) {
      const p = rel.get(k)!, v = node(k);
      const s = v.container ? size.get(k)! : { w: v.w, h: v.h };
      const b = { x: ox + p.x, y: oy + p.y, w: s.w, h: s.h };
      boxes.set(k, b);
      if (v.container) place(k, b.x + pad, b.y + head + pad, boxes);
    }
  };
  // pass 1: every level alone; then, while frames exist, the levels again with their ports read off
  // the last pass (`HIERARCHY_PASSES`), so a section orders its shapes toward the partners outside it
  let boxes = new Map<string, Box>();
  const framed = g.nodes.some((v) => v.container);
  for (let pass = 0; pass < (framed ? HIERARCHY_PASSES : 1); pass++) {
    levels.clear(); faces.clear(); roles.clear(); rows.clear();
    size.set('', solve(''));
    boxes = new Map();
    place('', 0, 0, boxes);
    prevBoxes = boxes;
  }
  return { boxes, levels, faces, roles, rows };
}
