/**
 * The one statement of how a routed connector becomes a path string.
 *
 * Canvas/export parity is the project's core invariant, and the two renderers
 * live in different files with different chrome. Anything that decides
 * *geometry* therefore has to sit here, where both of them call it: which
 * routing modes take crossing hops, and what `d` a connector ends up with.
 */
import type { DEdge, DNode, Vec } from '../engine/types';
import { routeEdge, pathWithJumps } from '../engine/routing.ts';

/**
 * Modes that get a crossing hop. Straight and curved connectors are excluded
 * on purpose: `pathWithJumps` splices arcs into an axis-aligned polyline, and
 * a bezier has no such polyline to splice into.
 */
export function edgeTakesJumps(e: DEdge): boolean {
  return e.routing === 'orthogonal' || e.routing === 'smart';
}

/**
 * `d` for a connector: the routed path, with hops spliced in where it crosses
 * another route and the document draws them.
 */
export function edgePathD(
  edge: DEdge, routed: { points: Vec[]; d: string },
  crossings: Vec[][] | undefined, jumps: boolean,
): string {
  if (!jumps || !crossings?.length || !edgeTakesJumps(edge)) return routed.d;
  return pathWithJumps(routed.points, crossings);
}

interface PolyCache {
  edges: DEdge[]; nodes: Record<string, DNode>; obstacles: DNode[]; avoid: boolean;
  out: Record<string, Vec[]>;
}
let lastPoly: PolyCache | null = null;

/**
 * Every connector's polyline, for the "what does this one cross?" question.
 * The canvas already keeps this map; the exporter did not, and building it
 * per edge would be O(E²) routing calls, so it is memoised on the identity of
 * the arguments exactly like the whole-graph routing cache.
 */
export function routedPolylines(
  edges: DEdge[], nodes: Record<string, DNode>, obstacles: DNode[], avoid: boolean,
): Record<string, Vec[]> {
  if (lastPoly && lastPoly.edges === edges && lastPoly.nodes === nodes &&
      lastPoly.obstacles === obstacles && lastPoly.avoid === avoid) return lastPoly.out;
  const out: Record<string, Vec[]> = {};
  for (const e of edges) {
    if (e.hidden) continue;
    out[e.id] = routeEdge(e, nodes, { obstacles, avoid, edges }).points;
  }
  lastPoly = { edges, nodes, obstacles, avoid, out };
  return out;
}

/** The other connectors' polylines — the `crossings` argument of `edgePathD`. */
export function crossingsOf(id: string, all: Record<string, Vec[]>): Vec[][] {
  const out: Vec[][] = [];
  for (const k of Object.keys(all).sort()) if (k !== id) out.push(all[k]);
  return out;
}

/** Drop the polyline memo. */
export function clearRenderCache(): void { lastPoly = null; }
