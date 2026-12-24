/**
 * Every connector's route, label spot and crossing set, computed once per
 * document change rather than once per React render of each connector.
 *
 * `EdgeView` used to route its own connector and plan its own label on every
 * render. Each of those calls is cheap when the routing memos answer, but
 * the canvas rendered every connector on every zoom, pan and mouse move, and
 * on the 105-shape PHM chart the per-render work (obstacle lists, label
 * metrics, chip wrapping) was most of a 300 ms zoom frame. Computing the
 * geometry here, keyed on the document, lets the connector components be
 * memoised on values that only a document change can alter.
 *
 * The calls are exactly the ones `EdgeView` made — same arguments, same
 * order — so the canvas draws what it drew before, and what the exporter
 * draws.
 */
import type { DEdge, DNode, EdgeStyle, ID, Theme, Vec } from '../engine/types';
import { routeEdge, type RouteResult } from '../engine/routing';
import { labelSpotFor, type LabelSpot } from '../routing/labels';
import { edgeLabelWeight } from '../style/edgeLabelGeometry';

export function resolveEdgeStyle(e: DEdge, theme: Theme): EdgeStyle {
  const base = theme.edge[e.styleKey ?? 'default'] ?? theme.edge.default ?? {};
  return { ...base, ...(e.style ?? {}) };
}

/**
 * The auto label position for a connector, stated once for both renderers.
 *
 * The exporter calls `labelPosFor` with exactly these arguments; the canvas
 * has to as well or the chip lands in a different place on screen than in the
 * file, which is the one divergence this project does not tolerate. Keeping
 * the argument construction in one function is what stops the two call sites
 * drifting the next time either is touched.
 */
export function autoLabelPos(
  edge: DEdge,
  nodes: Record<string, DNode>,
  theme: Theme,
  allEdges: DEdge[] | undefined,
  route: (e: DEdge) => Vec[],
): LabelSpot {
  return labelSpotFor(edge, {
    edges: allEdges ?? [edge],
    nodes,
    points: route,
    metrics: (x) => {
      const xs = resolveEdgeStyle(x, theme);
      return { fs: xs.fontSize ?? 11.5, weight: edgeLabelWeight(xs) };
    },
    theme,
  });
}

export interface ConnectorGeometry {
  /** routed polyline + path of every visible, non-hidden connector */
  routed: Map<ID, RouteResult>;
  /** label spot of every routed connector that has a label */
  spots: Map<ID, LabelSpot>;
  /** the other connectors' polylines, per connector — only when hops are drawn */
  crossings: Map<ID, Vec[][]>;
}

export interface ConnectorGeometryArgs {
  /** the visible connectors, in document order (the canvas's `edges`) */
  edges: DEdge[];
  nodes: Record<string, DNode>;
  /** the visible shapes (the canvas's `nodes`) */
  obstacles: DNode[];
  avoid: boolean;
  theme: Theme;
  /** whether connectors hop each other, which is what needs `crossings` */
  jumps: boolean;
}

/** The canvas's whole connector geometry for one document state. */
export function connectorGeometry(a: ConnectorGeometryArgs): ConnectorGeometry {
  const opts = { obstacles: a.obstacles, avoid: a.avoid, edges: a.edges };
  const routed = new Map<ID, RouteResult>();
  for (const e of a.edges) {
    if (e.hidden) continue;
    routed.set(e.id, routeEdge(e, a.nodes, opts));
  }
  const spots = new Map<ID, LabelSpot>();
  // The label planner looks at every edge's line (for spacing against
  // neighbours), not just the one it is placing a chip for — reuse the routes
  // just computed above instead of calling `routeEdge` again per edge, which
  // made every labelled connector re-route the whole graph a second time.
  const route = (x: DEdge): Vec[] => routed.get(x.id)?.points ?? routeEdge(x, a.nodes, opts).points;
  for (const e of a.edges) {
    if (e.hidden || !e.label) continue;
    spots.set(e.id, autoLabelPos(e, a.nodes, a.theme, a.edges, route));
  }
  return { routed, spots, crossings: a.jumps ? crossingSets(routed) : new Map() };
}

/** What a preview starts from: the last full geometry and the inputs it had. */
export interface SettledGeometry {
  geometry: ConnectorGeometry;
  nodes: Record<string, DNode>;
  edges: Record<string, DEdge>;
}

const NO_SPOT_SHIFT = { dx: 0, dy: 0 };

/** Liang–Barsky: does segment `a→b` enter the axis-aligned box `r`? */
function segmentHitsRect(a: Vec, b: Vec, r: { x0: number; y0: number; x1: number; y1: number }): boolean {
  let t0 = 0, t1 = 1;
  const dx = b.x - a.x, dy = b.y - a.y;
  const checks: [number, number][] = [
    [-dx, a.x - r.x0], [dx, r.x1 - a.x],
    [-dy, a.y - r.y0], [dy, r.y1 - a.y],
  ];
  for (const [p, q] of checks) {
    if (p === 0) { if (q < 0) return false; continue; }
    const t = q / p;
    if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; }
    else { if (t < t0) return false; if (t < t1) t1 = t; }
  }
  return true;
}

/** Does any run of the polyline pass through the box? */
function polylineHitsRect(pts: Vec[], r: { x0: number; y0: number; x1: number; y1: number }): boolean {
  for (let i = 0; i + 1 < pts.length; i++) if (segmentHitsRect(pts[i], pts[i + 1], r)) return true;
  return false;
}

/**
 * The geometry to draw while a shape is being dragged, resized or rotated.
 *
 * The whole-graph router answers for every connector at once and is memoised
 * on every shape's rectangle, so moving one shape re-ran it for the whole
 * chart on every pointer move — about half a second a frame on PHM. During
 * the gesture only the connectors that actually changed (their own edge
 * object, or a shape at either end) are re-routed, one at a time, with the
 * previous route as hysteresis so they do not flip faces mid-drag; every
 * other connector keeps its settled route, label spot and hop set, object
 * for object, so its component does not even re-render. When the gesture
 * ends the canvas goes back to `connectorGeometry`, which is the drawing the
 * document actually has: the preview never reaches a file.
 */
export function previewGeometry(base: SettledGeometry, a: ConnectorGeometryArgs): ConnectorGeometry {
  const prev = base.geometry;
  const routed = new Map<ID, RouteResult>();
  const changed = new Set<ID>();
  const same = (id: ID | undefined): boolean => !id || a.nodes[id] === base.nodes[id];
  for (const e of a.edges) {
    if (e.hidden) continue;
    const old = prev.routed.get(e.id);
    if (old && base.edges[e.id] === e && same(e.from.node) && same(e.to.node)) {
      routed.set(e.id, old);
      continue;
    }
    routed.set(e.id, routeEdge(e, a.nodes, { obstacles: a.obstacles, avoid: a.avoid, prev: old?.points }));
    changed.add(e.id);
  }
  // A connector neither of whose ends moved can still end up running through
  // the shape that did move — nothing above re-routes it, so it used to sit
  // drawn straight through the dragged shape until the drop. Reroute only the
  // stationary connectors whose current line actually enters a moved shape's
  // new rectangle; everything else keeps its settled route untouched.
  if (a.avoid) {
    const movedRects: { x0: number; y0: number; x1: number; y1: number }[] = [];
    for (const n of a.obstacles) {
      if (base.nodes[n.id] === n) continue;
      movedRects.push({ x0: n.x, y0: n.y, x1: n.x + n.w, y1: n.y + n.h });
    }
    if (movedRects.length) {
      for (const e of a.edges) {
        if (e.hidden || changed.has(e.id)) continue;
        const cur = routed.get(e.id);
        if (!cur) continue;
        const curBox = polyBounds(cur.points);
        if (!movedRects.some((r) => boxesOverlap(curBox, r) && polylineHitsRect(cur.points, r))) continue;
        routed.set(e.id, routeEdge(e, a.nodes, { obstacles: a.obstacles, avoid: a.avoid, prev: cur.points }));
        changed.add(e.id);
      }
    }
  }
  if (!changed.size) return prev;
  const spots = new Map<ID, LabelSpot>();
  for (const e of a.edges) {
    if (e.hidden || !e.label) continue;
    spots.set(e.id, prev.spots.get(e.id)
      ?? { t: e.labelPos ?? 0.5, ...NO_SPOT_SHIFT });
  }
  const crossings = a.jumps ? previewCrossings(prev.crossings, prev.routed, routed, changed) : new Map<ID, Vec[][]>();
  return { routed, spots, crossings };
}

/** For each connector, every other connector's polyline, in document order. */
export function crossingSets(routed: Map<ID, RouteResult>): Map<ID, Vec[][]> {
  const n = routed.size;
  const ids: ID[] = new Array(n);
  const pts: Vec[][] = new Array(n);
  let idx = 0;
  for (const [id, r] of routed) {
    ids[idx] = id;
    pts[idx] = r.points;
    idx++;
  }
  const out = new Map<ID, Vec[][]>();
  for (let i = 0; i < n; i++) {
    const others: Vec[][] = new Array(n - 1);
    let k = 0;
    for (let j = 0; j < i; j++) others[k++] = pts[j];
    for (let j = i + 1; j < n; j++) others[k++] = pts[j];
    out.set(ids[i], others);
  }
  return out;
}

type BBox = { x0: number; y0: number; x1: number; y1: number };
const polyBoundsCache = new WeakMap<Vec[], BBox>();

/** Bounding box of a polyline, cached by immutable `Vec[]` reference. */
function polyBounds(pts: Vec[]): BBox {
  const cached = polyBoundsCache.get(pts);
  if (cached) return cached;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pts) {
    if (p.x < x0) x0 = p.x;
    if (p.y < y0) y0 = p.y;
    if (p.x > x1) x1 = p.x;
    if (p.y > y1) y1 = p.y;
  }
  const box = { x0, y0, x1, y1 };
  polyBoundsCache.set(pts, box);
  return box;
}
const boxesOverlap = (
  a: { x0: number; y0: number; x1: number; y1: number }, b: { x0: number; y0: number; x1: number; y1: number },
): boolean => a.x0 <= b.x1 && a.x1 >= b.x0 && a.y0 <= b.y1 && a.y1 >= b.y0;

/**
 * Crossing/hop sets for a preview frame, touching only the pairs a route
 * change could affect.
 *
 * The previous implementation rebuilt every connector's "every other
 * connector's line" list from scratch every frame (`crossingSets`, O(E²)) and
 * then, for a connector that did not itself move, kept its *old* list
 * verbatim — which still names the moved connectors by their stale, pre-drag
 * points, so a connector that now hops a moved line (or no longer needs to)
 * drew the wrong hops until the drag ended.
 *
 * Only two kinds of row need to change this frame: a `changed` connector's
 * own row (everyone else, fresh, since its line moved) and a *peer*'s row — a
 * connector whose line's bounding box overlaps a changed connector's old or
 * new box, so it may newly cross it or stop crossing it. Everything else is
 * carried over by reference, untouched. The peer set is normally small next
 * to the whole document, which is what keeps this off the O(E²) path; the
 * one-time position lookup (`posOf`/`patchIndex`) means even a peer's row is
 * patched in place rather than rescanned to find the stale entry.
 */
export function previewCrossings(
  prevCrossings: Map<ID, Vec[][]>, prevRouted: Map<ID, RouteResult>,
  routed: Map<ID, RouteResult>, changed: Set<ID>,
): Map<ID, Vec[][]> {
  const ids = [...routed.keys()];
  // Edges came or went (rare mid-gesture) — the positional patch below
  // assumes a stable id order, so fall back to a full, correct rebuild.
  if (prevRouted.size !== routed.size || ids.some((id) => !prevRouted.has(id))) {
    return crossingSets(routed);
  }
  const posOf = new Map(ids.map((id, i) => [id, i]));
  // index of `other` inside the row built for `id` (which omits `id` itself)
  const patchIndex = (id: ID, other: ID): number => {
    const p = posOf.get(other)!, at = posOf.get(id)!;
    return p < at ? p : p - 1;
  };
  const freshRow = (id: ID): Vec[][] => {
    const row: Vec[][] = [];
    for (const k of ids) if (k !== id) row.push(routed.get(k)!.points);
    return row;
  };

  const bounds = new Map(ids.map((id) => [id, polyBounds(routed.get(id)!.points)]));
  const affected = new Set(changed);
  for (const id of changed) {
    const newB = bounds.get(id)!;
    const oldPts = prevRouted.get(id)?.points;
    const oldB = oldPts ? polyBounds(oldPts) : newB;
    for (const other of ids) {
      if (other === id || affected.has(other)) continue;
      const ob = bounds.get(other)!;
      if (boxesOverlap(newB, ob) || boxesOverlap(oldB, ob)) affected.add(other);
    }
  }

  const out = new Map<ID, Vec[][]>();
  for (const id of ids) {
    if (changed.has(id)) { out.set(id, freshRow(id)); continue; }
    if (!affected.has(id)) { out.set(id, prevCrossings.get(id) ?? freshRow(id)); continue; }
    const prevRow = prevCrossings.get(id);
    if (!prevRow) { out.set(id, freshRow(id)); continue; }
    const row = prevRow.slice();
    for (const c of changed) row[patchIndex(id, c)] = routed.get(c)!.points;
    out.set(id, row);
  }
  return out;
}
