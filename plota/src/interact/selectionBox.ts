/**
 * The document-space box the contextual toolbar hangs off.
 *
 * Split out of the toolbar so it takes its inputs as arguments (and so a test
 * can call it): shapes contribute their rotated bounds, and an edge-only
 * selection contributes its *routed* polyline's bounds, so the bar lands on
 * the connector the user picked rather than on the two shapes it joins.
 */
import type { Doc, Rect, Selection } from '../engine/types';
import * as TF from '../engine/transform';
import { routeEdge } from '../engine/routing';

export function selectionBox(doc: Doc, sel: Selection, avoidObstacles: boolean): Rect | null {
  const rects: Rect[] = [];
  for (const id of sel.nodes) {
    const n = doc.nodes[id];
    if (n) rects.push(TF.rotatedBounds(n));
  }
  if (!rects.length) {
    for (const id of sel.edges) {
      const e = doc.edges[id];
      if (!e) continue;
      const { points } = routeEdge(e, doc.nodes, { obstacles: Object.values(doc.nodes), avoid: avoidObstacles });
      if (points.length < 2) continue;
      const xs = points.map((p) => p.x), ys = points.map((p) => p.y);
      rects.push({
        x: Math.min(...xs), y: Math.min(...ys),
        w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys),
      });
    }
  }
  return TF.bboxOf(rects);
}
