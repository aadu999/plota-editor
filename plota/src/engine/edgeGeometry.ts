/**
 * Connector geometry under a node transform.
 *
 * A waypoint is stored in absolute document coordinates, so by itself it does
 * not follow the shapes it was dragged between. That is right when only one end
 * of a connector moves — the run stretches and the bend the user placed stays
 * where they put it — and wrong when the *whole* connector moves: dragging a
 * selection used to leave every hand-routed edge pinned to the spot the shapes
 * had just vacated, which is how moving a 40-shape diagram produced a fan of
 * long curves reaching back to the old position.
 *
 * An edge is **carried** by a transform when both of its ends ride on nodes
 * that are being transformed. Only carried edges are re-mapped; a connector
 * with one foot outside the selection keeps its bends exactly as before.
 *
 * Every gesture works the same way: snapshot the waypoints at pointer-down,
 * then map that snapshot on each frame. Mapping the snapshot rather than the
 * live points is what keeps a drag idempotent — rounding cannot accumulate and
 * a drag that returns to its origin returns the route to its origin too.
 */
import type { DEdge, ID, Rect, Vec } from './types';
import { rotatePoint, scaleRect } from './transform';

export type EdgeMap = Record<ID, DEdge>;

/** Waypoint lists as they stood when a gesture began, keyed by edge id. */
export type WaypointSnapshot = Record<ID, Vec[]>;

/** Edges whose both ends sit on nodes in `moved`, and that have a hand route. */
export function carriedEdgeIds(edges: EdgeMap, moved: Iterable<ID>): ID[] {
  const set = moved instanceof Set ? moved : new Set(moved);
  const out: ID[] = [];
  for (const e of Object.values(edges)) {
    if (!e.waypoints?.length) continue;
    const a = e.from.node, b = e.to.node;
    if (!a || !b) continue;              // a free end is anchored to the page
    if (set.has(a) && set.has(b)) out.push(e.id);
  }
  return out;
}

/** Copy the waypoints of every carried edge, ready to be mapped each frame. */
export function snapshotWaypoints(edges: EdgeMap, moved: Iterable<ID>): WaypointSnapshot {
  const out: WaypointSnapshot = {};
  for (const id of carriedEdgeIds(edges, moved)) {
    out[id] = edges[id].waypoints!.map((p) => ({ x: p.x, y: p.y }));
  }
  return out;
}

/**
 * Write `map`ped copies of `snap` back into `edges`.
 *
 * Points are rounded to whole units, matching `store.setWaypoints`, so a route
 * that came out of a gesture is indistinguishable from one typed in by hand.
 */
export function applyWaypoints(edges: EdgeMap, snap: WaypointSnapshot, map: (p: Vec) => Vec): void {
  for (const [id, pts] of Object.entries(snap)) {
    const e = edges[id];
    if (!e) continue;
    e.waypoints = pts.map((p) => {
      const q = map(p);
      return { x: Math.round(q.x), y: Math.round(q.y) };
    });
  }
}

/** Shift every carried edge's route by `(dx, dy)`. For one-shot moves. */
export function translateWaypoints(edges: EdgeMap, moved: Iterable<ID>, dx: number, dy: number): void {
  if (!dx && !dy) return;
  applyWaypoints(edges, snapshotWaypoints(edges, moved), (p) => ({ x: p.x + dx, y: p.y + dy }));
}

/** The point map a translation gesture feeds to `applyWaypoints`. */
export const translateBy = (dx: number, dy: number) => (p: Vec): Vec => ({ x: p.x + dx, y: p.y + dy });

/**
 * The point map for a scale gesture: the selection box `from` becomes `to`, and
 * a waypoint keeps its proportional place inside it. Reusing `scaleRect` on a
 * zero-size rect is deliberate — a point is a degenerate rect, and sharing the
 * map is what stops a bend from drifting off the shapes it was routed around.
 */
export const scaleInto = (from: Rect, to: Rect) => (p: Vec): Vec => {
  const r = scaleRect({ x: p.x, y: p.y, w: 0, h: 0 }, from, to);
  return { x: r.x, y: r.y };
};

/** The point map for a rotate gesture: orbit `centre` by `deg` degrees. */
export const rotateAbout = (centre: Vec, deg: number) => (p: Vec): Vec => rotatePoint(p, centre, deg);

/**
 * Waypoints for a copy of a set of edges, offset by `(dx, dy)`.
 *
 * Duplicating a selection used to hand the copies the *same* array instance the
 * originals held, so reshaping one connector silently reshaped its twin. A copy
 * gets its own points, in its own place.
 */
export function offsetCopy(wp: Vec[] | undefined, dx: number, dy: number): Vec[] | undefined {
  if (!wp?.length) return undefined;
  return wp.map((p) => ({ x: Math.round(p.x + dx), y: Math.round(p.y + dy) }));
}
