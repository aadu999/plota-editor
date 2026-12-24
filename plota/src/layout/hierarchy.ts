/**
 * The container tree of a graph.
 *
 * Its own module because both halves of the layout run need it and they must
 * not import each other: `engine.ts` walks it to place level by level, and
 * `tidy.ts` walks it to repack level by level.
 */
import type { LayoutGraph, LayoutNode } from './types.ts';

export interface Hierarchy {
  /** container id (or '' for the top level) -> the nodes directly inside it */
  children: Map<string, LayoutNode[]>;
  byId: Map<string, LayoutNode>;
}

export function hierarchyOf(graph: LayoutGraph): Hierarchy {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const children = new Map<string, LayoutNode[]>([['', []]]);
  for (const n of graph.nodes) {
    const key = n.parent && byId.has(n.parent) ? n.parent : '';
    const list = children.get(key);
    if (list) list.push(n); else children.set(key, [n]);
  }
  return { children, byId };
}
