/**
 * Dirty propagation (A0 PR 3.3): what an edit to the solve state invalidates,
 * and re-measuring exactly that.
 *
 * Moving shape *v* dirties, by construction:
 *  - its connectors' routes (every IR edge with an end at *v*, self-loops
 *    included) and both ports of each such end;
 *  - the label chips on those routes (a chip sits at its spot along its own
 *    route, `LabelChip.spot`);
 *  - the page when *v*'s old box touched the content box's edge (it may have
 *    held the hull) or its new box leaves it; `refresh` adds the page when a
 *    re-routed connector touched or leaves the hull too;
 *  - the structure when its centre moves along the flow axis (its rank may
 *    change); the frames border rides are measured against, when *v* is one.
 *
 * `refresh` re-measures the dirty set only — the crossing, overlap and label
 * indices, failures, chips and the page — through a caller's router, and
 * clears it. `measureState` is the same measurement from scratch; the dirty
 * closure test (`tests/compilerDirty.test.mjs`) asserts the two agree after
 * random single moves, so a quantity the closure misses shows as a mismatch.
 *
 * The incremental scheme is the standard one of incremental computation —
 * invalidate what depends on a change, recompute only that (U. A. Acar,
 * *Self-Adjusting Computation*, PhD thesis, Carnegie Mellon University, 2005;
 * the dependence here is stated by hand, per quantity, not tracked).
 */
import type { Vec } from '../../../engine/types.ts';
import { edgeLabelChipRect } from '../../../style/edgeLabelGeometry.ts';
import { DEFAULT_METRICS } from '../../routedMetrics.ts';
import { CrossingIndex } from '../routing/crossingIndex.ts';
import { OverlapIndex } from '../routing/overlapIndex.ts';
import { LabelIndex } from '../labels/labelIndex.ts';
import { endKey, fillLabelIndex, flowAxis, solidForLabels } from './build.ts';
import type { Box, EdgeIx, LabelChip, NodeIx, SolveState, Undo } from './types.ts';

/** Inside the box, or on its edge within this much: a shape or point there may hold the hull. */
const ON_HULL = 0.5;

const touches = (b: Box, x0: number, y0: number, x1: number, y1: number): boolean =>
  x0 <= b.x + ON_HULL || y0 <= b.y + ON_HULL || x1 >= b.x + b.w - ON_HULL || y1 >= b.y + b.h - ON_HULL;

/** The connectors with an end at `v`, in source order. */
export function edgesAt(s: SolveState, v: NodeIx): EdgeIx[] {
  const id = s.graph.nodes[v].id;
  return s.graph.edges.filter((e) => e.from === id || e.to === id).map((e) => e.index);
}

/** Mark what moving `v` from `old` to its current box invalidates. */
export function markMoved(s: SolveState, v: NodeIx, old: Box): void {
  const d = s.dirty, p = s.placement;
  d.nodes.add(v);
  for (const e of edgesAt(s, v)) {
    d.routes.add(e);
    const se = s.graph.edges[e];
    if (se.from === s.graph.nodes[v].id) d.ports.add(endKey(e, 'from'));
    if (se.to === s.graph.nodes[v].id) d.ports.add(endKey(e, 'to'));
    if (s.labels.chips.has(e)) d.labels.add(e);
  }
  const box = s.page.box;
  const nx = p.x[v], ny = p.y[v], nw = p.w[v], nh = p.h[v];
  if (touches(box, old.x, old.y, old.x + old.w, old.y + old.h)
    || nx < box.x || ny < box.y || nx + nw > box.x + box.w || ny + nh > box.y + box.h) d.page = true;
  const along = flowAxis(s.graph) === 'y' ? [old.y + old.h / 2, ny + nh / 2] : [old.x + old.w / 2, nx + nw / 2];
  if (along[0] !== along[1]) d.structure = true;
}

/** Move shape `v` by (dx, dy), marking what it invalidates. The undo moves it back (and marks the same). */
export function moveNode(s: SolveState, v: NodeIx, dx: number, dy: number): Undo {
  const p = s.placement;
  const old = { x: p.x[v], y: p.y[v], w: p.w[v], h: p.h[v] };
  p.x[v] = old.x + dx; p.y[v] = old.y + dy;
  markMoved(s, v, old);
  return () => {
    const now = { x: p.x[v], y: p.y[v], w: p.w[v], h: p.h[v] };
    p.x[v] = old.x; p.y[v] = old.y;
    markMoved(s, v, now);
  };
}

/** The frames border rides are measured against: the IR's groups where the state has them, and the rest. */
export function framesOf(s: SolveState): Box[] {
  const p = s.placement;
  const own = s.graph.nodes.filter((v) => v.kind === 'group').map((v) => ({ x: p.x[v.index], y: p.y[v.index], w: p.w[v.index], h: p.h[v.index] }));
  return [...own, ...s.routing.framesOutside];
}

/** A chip re-seated at its own spot along a new route. */
export function chipOn(s: SolveState, e: EdgeIx, pts: Vec[], chip: LabelChip): LabelChip {
  const label = s.graph.edges[e].label ?? '';
  const r = edgeLabelChipRect(pts, chip.spot.t, label, DEFAULT_METRICS.fs, DEFAULT_METRICS.weight, chip.spot);
  return { ...chip, x: r.x, y: r.y, w: r.w, h: r.h };
}

/** The content box from the state alone: shapes, routes and what the IR does not hold. */
export function pageBoxOf(s: SolveState): Box {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const o = s.page.outside;
  if (o) ({ x0, y0, x1, y1 } = o);
  const p = s.placement;
  for (let v = 0; v < s.graph.nodes.length; v++) {
    x0 = Math.min(x0, p.x[v]); y0 = Math.min(y0, p.y[v]); x1 = Math.max(x1, p.x[v] + p.w[v]); y1 = Math.max(y1, p.y[v] + p.h[v]);
  }
  for (const pts of s.routing.routes.values()) for (const q of pts) { x0 = Math.min(x0, q.x); y0 = Math.min(y0, q.y); x1 = Math.max(x1, q.x); y1 = Math.max(y1, q.y); }
  if (!Number.isFinite(x0)) { x0 = y0 = 0; x1 = y1 = 1; }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** A router for one dirty connector: its new route, given the state as it now stands. */
export type Reroute = (s: SolveState, e: EdgeIx) => Vec[];

export interface Refreshed {
  routes: number; labels: number;
  /** the page was re-measured — marked by the move, or found by a re-routed connector at the hull */
  page: boolean;
  frames: boolean;
}

/** Re-measure what `s.dirty` covers, through `reroute` for each dirty connector; clears it. */
export function refresh(s: SolveState, reroute: Reroute): Refreshed {
  const d = s.dirty, r = s.routing, g = s.graph;
  let page = d.page;
  const box = s.page.box;
  for (const e of d.routes) {
    const before = r.routes.get(e) ?? [];
    const next = reroute(s, e);
    for (const q of before) if (touches(box, q.x, q.y, q.x, q.y)) page = true;
    for (const q of next) if (q.x < box.x || q.y < box.y || q.x > box.x + box.w || q.y > box.y + box.h) page = true;
    r.routes.set(e, next);
    if (next.length < 2) r.failed.add(e); else r.failed.delete(e);
    const id = g.edges[e].id;
    r.crossings.update(id, next);
    r.overlaps.update(id, next);
    s.labels.index.setRoute(id, next);
  }
  for (const e of d.labels) {
    const chip = s.labels.chips.get(e);
    const pts = r.routes.get(e) ?? [];
    if (!chip || pts.length < 2) continue;
    const c = chipOn(s, e, pts, chip);
    s.labels.chips.set(e, c);
    s.labels.index.setChip(g.edges[e].id, { x: c.x, y: c.y, w: c.w, h: c.h });
  }
  const p = s.placement;
  for (const v of d.nodes) {
    const n = g.nodes[v];
    if (solidForLabels(n.kind, false)) s.labels.index.setNode(n.id, { x: p.x[v], y: p.y[v], w: p.w[v], h: p.h[v] });
  }
  const frames = [...d.nodes].some((v) => g.nodes[v].kind === 'group');
  if (frames) r.overlaps.setFrames(framesOf(s));
  if (page) {
    s.page.box = pageBoxOf(s);
    s.page.aspect = s.page.box.w / Math.max(1, s.page.box.h);
  }
  const out = { routes: d.routes.size, labels: d.labels.size, page, frames };
  d.structure = false; d.page = false;
  d.nodes.clear(); d.ports.clear(); d.routes.clear(); d.labels.clear();
  return out;
}

/** Every quantity `refresh` keeps, as numbers and boxes, for comparison. */
export interface StateMeasures {
  crossings: number; adjacentCrossings: number; crossPoints: number;
  overlaps: number; overlapLength: number; sharedTrack: number; meaningsShared: number; doubled: number; rides: number;
  /** label metrics (PR 3.4), over every chip of the drawing */
  labelNodeHits: number; labelEdgeHits: number; labelLabelHits: number; lifted: number;
  failed: number[];
  chips: [EdgeIx, Box][];
  page: Box;
}

/** What the state's indices and records hold now. */
export function readState(s: SolveState): StateMeasures {
  const r = s.routing;
  return {
    crossings: r.crossings.crossings(), adjacentCrossings: r.crossings.adjacentCrossings(), crossPoints: r.crossings.crossPoints(),
    overlaps: r.overlaps.overlaps(), overlapLength: r.overlaps.overlapLength(), sharedTrack: r.overlaps.sharedTrack(),
    meaningsShared: r.overlaps.meaningsShared(), doubled: r.overlaps.doubled(), rides: r.overlaps.rides(),
    labelNodeHits: s.labels.index.labelNodeHits(), labelEdgeHits: s.labels.index.labelEdgeHits(),
    labelLabelHits: s.labels.index.labelLabelHits(), lifted: s.labels.index.lifted(),
    failed: [...r.failed].sort((a, b) => a - b),
    chips: [...s.labels.chips].sort((a, b) => a[0] - b[0]).map(([e, c]) => [e, { x: c.x, y: c.y, w: c.w, h: c.h }]),
    page: s.page.box,
  };
}

/**
 * The same quantities measured from scratch over the state's routes, boxes
 * and spots — fresh indices, every chip re-seated, the page box recomputed.
 * `meta` gives each connector's overlap metadata (label, style), which the
 * state's IR edge carries only in part.
 */
export function measureState(s: SolveState, meta: (e: EdgeIx) => { label?: string | null; styleKey?: string | null; strokeStyle?: string | null }): StateMeasures {
  const g = s.graph, r = s.routing;
  const crossings = new CrossingIndex();
  const overlaps = new OverlapIndex({ frames: framesOf(s) });
  const failed: number[] = [];
  for (const e of g.edges) {
    const pts = r.routes.get(e.index) ?? [];
    crossings.insert(e.id, pts, { from: e.from, to: e.to });
    overlaps.insert(e.id, pts, { from: e.from, to: e.to, ...meta(e.index) });
    if (pts.length < 2) failed.push(e.index);
  }
  const chips: [EdgeIx, Box][] = [];
  const seated = new Map<EdgeIx, LabelChip>();
  for (const [e, c] of [...s.labels.chips].sort((a, b) => a[0] - b[0])) {
    const pts = r.routes.get(e) ?? [];
    const at = pts.length >= 2 ? chipOn(s, e, pts, c) : c;
    seated.set(e, at);
    chips.push([e, { x: at.x, y: at.y, w: at.w, h: at.h }]);
  }
  // a fresh label index over the same drawing, chips re-seated from scratch
  const labels = new LabelIndex();
  fillLabelIndex(labels, g, s.placement, r.routes, { ...s.labels, chips: seated, index: labels });
  return {
    crossings: crossings.crossings(), adjacentCrossings: crossings.adjacentCrossings(), crossPoints: crossings.crossPoints(),
    overlaps: overlaps.overlaps(), overlapLength: overlaps.overlapLength(), sharedTrack: overlaps.sharedTrack(),
    meaningsShared: overlaps.meaningsShared(), doubled: overlaps.doubled(), rides: overlaps.rides(),
    labelNodeHits: labels.labelNodeHits(), labelEdgeHits: labels.labelEdgeHits(), labelLabelHits: labels.labelLabelHits(), lifted: labels.lifted(),
    failed, chips, page: pageBoxOf(s),
  };
}
