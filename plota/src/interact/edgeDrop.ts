/**
 * Which connector is under a point.
 *
 * Used by drop-shape-on-connector, and routed through the *same* `routeEdge`
 * call the canvas and the SVG exporter use — hit-testing an approximation of
 * the drawn path is how "it looked like it was on the line" bugs happen.
 */
import type { DEdge, DNode, Doc, ID, Vec } from '../engine/types';
import { nearestOnPath, routeEdge } from '../engine/routing';
import { isEdgeVisible, isNodeVisible, visibleNodes } from '../engine/transform';
import { nodeList, edgeList } from '../engine/store';

export interface EdgeHit {
  edge: ID;
  /** the point on the route nearest the probe */
  point: Vec;
  dist: number;
}

/** How near the cursor must be to a connector, in document units. */
export const EDGE_DROP_TOL = 14;

/**
 * The nearest connector within `tol` of `p`, or null.
 *
 * `avoid` must be the editor's `avoidObstacles` flag so the probed geometry is
 * the geometry on screen; the full edge list is handed to the router for the
 * same reason (it is what switches on the distributed-port graph pass).
 */
export function edgeAtPoint(doc: Doc, p: Vec, tol = EDGE_DROP_TOL, avoid = true): EdgeHit | null {
  let best: EdgeHit | null = null;
  for (const [id, points] of routesOf(doc, avoid)) {
    const near = nearestOnPath(points, p);
    if (near.dist > tol) continue;
    if (!best || near.dist < best.dist) best = { edge: id, point: near.point, dist: near.dist };
  }
  return best;
}

/**
 * Routed polylines for every visible connector, cached against the document
 * object itself.
 *
 * A palette drag fires `dragover` continuously over an unchanging document, so
 * without this the whole edge set would be re-routed dozens of times a second
 * — 9 ms a probe on a 150-connector diagram, measured. The document is
 * immutable (immer), so identity is a sound cache key: any edit produces a new
 * object and the cache misses exactly when it should.
 */
let cacheDoc: Doc | null = null;
let cacheAvoid = true;
let cacheRoutes: [ID, Vec[]][] = [];

function routesOf(doc: Doc, avoid: boolean): [ID, Vec[]][] {
  if (cacheDoc === doc && cacheAvoid === avoid) return cacheRoutes;
  const obstacles: DNode[] = visibleNodes(nodeList(doc), doc.layers, doc.nodes);
  const edges: DEdge[] = edgeList(doc).filter((e) => isEdgeVisible(e, doc.layers));
  const out: [ID, Vec[]][] = [];
  for (const e of edges) {
    // an end that is not attached to a visible shape has no stable route
    if (e.from.node && !visibleEnd(doc, e.from.node)) continue;
    if (e.to.node && !visibleEnd(doc, e.to.node)) continue;
    const { points } = routeEdge(e, doc.nodes, { obstacles, avoid, edges });
    if (points.length >= 2) out.push([e.id, points]);
  }
  cacheDoc = doc; cacheAvoid = avoid; cacheRoutes = out;
  return out;
}

const visibleEnd = (doc: Doc, id: ID): boolean => {
  const n = doc.nodes[id];
  return !!n && isNodeVisible(n, doc.layers, doc.nodes);
};
