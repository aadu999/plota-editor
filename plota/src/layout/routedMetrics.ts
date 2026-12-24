/**
 * What the labels actually do, once the connectors are really routed.
 *
 * `metrics.ts` has a cheap label term: a box at the midpoint of the straight
 * centre-to-centre line. It is fast enough to run per candidate and it
 * **understates** — badly. Measured on the parcel chart it reports zero node
 * hits, while the real pipeline needs a perpendicular lift on 8 of its 11
 * labels and still leaves 7 pairs overlapping. A non-zero lift means every
 * position at zero offset was blocked, so "zero collisions" there is bought
 * entirely by the avoidance pass working at full stretch, and a layout that
 * needs that is not a layout that reads well.
 *
 * This is the other tier: route the edges for real, run the same `planLabels`
 * the canvas runs, and measure the chips it actually produced.
 *
 * **It lives here and not in `metrics.ts` on purpose.** `metrics.ts` is pure —
 * boxes and edges in, numbers out, no `Doc`, no router, no fonts. This needs
 * all three. Keeping the two apart is what lets the candidate loop stay cheap
 * and `metrics.ts` stay testable without a document.
 *
 * **Do not call this per candidate.** The router is the expensive part of the
 * pipeline; this is a winner-only measurement, for the benchmark, for
 * diagnostics, and for the final validation pass.
 *
 * See `docs/internal/architecture/10-foundations.md`, WP-01.
 */
import type { DEdge, DNode, Doc, Vec } from '../engine/types.ts';
import { crossingsOf, edgeTakesJumps, routedPolylines } from '../routing/render.ts';
import { jumpsOf } from '../engine/routing.ts';
import { isBus, runsOf, sharedLength } from '../routing/overlap.ts';
import { sharesTrunk } from '../routing/bus.ts';
import { planLabels } from '../routing/labels.ts';
import { edgeLabelChipRect } from '../style/edgeLabelGeometry.ts';
import { designRules, ruleInputOf, type DesignReport } from './designRules.ts';

export interface RoutedLabelMetrics {
  /** labels whose chip lands on a shape that is neither of its own ends */
  labelNodeHits: number;
  /** pairs of chips that overlap each other */
  labelLabelHits: number;
  /**
   * Labels the avoidance pass had to push off the line to place.
   *
   * The number that matters most and the one the cheap tier cannot see at all.
   * A lift means every candidate position along the path at zero offset was
   * blocked. A drawing where most labels are lifted is crowded whatever the
   * final collision count says.
   */
  lifted: number;
  /**
   * Labels kept at their line only by moving them to its other side or
   * wrapping them narrower (M18): pressure that no longer shows as a lift.
   */
  reseated: number;
  /** labelled edges considered */
  labelled: number;
  /** labels with another connector running through the chip */
  labelEdgeHits: number;
}

interface Rect { x: number; y: number; w: number; h: number }

/** Two rectangles' interiors meet. Shared with the compiler's label index (`layout/compiler/labels/`). */
export const hit = (a: Rect, b: Rect): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Font size and weight a chip is measured at. Mirrors the canvas default. */
export const DEFAULT_METRICS = { fs: 11, weight: 600 };

/**
 * The far corner of everything drawn: shapes, routed connectors, and their
 * label chips. A connector routed up the page's side channel (a return, P12)
 * runs past the outermost shape, and its label past that; a page sized to the
 * shapes alone cut both off in the export.
 */
export function routedExtent(doc: Pick<Doc, 'nodes' | 'edges'> & { theme?: Doc['theme'] }): { x: number; y: number } {
  const nodes: Record<string, DNode> = doc.nodes ?? {};
  const edges: DEdge[] = Object.values(doc.edges ?? {});
  let x = 0, y = 0;
  for (const n of Object.values(nodes)) {
    if (n.hidden) continue;
    x = Math.max(x, n.x + n.w); y = Math.max(y, n.y + n.h);
  }
  let routed: Record<string, Vec[]> = {};
  try {
    routed = routedPolylines(edges, nodes, Object.values(nodes).filter((n) => !n.hidden), true);
  } catch { return { x, y }; }
  const points = (e: DEdge): Vec[] => routed[e.id] ?? [];
  for (const e of edges) for (const p of points(e)) { x = Math.max(x, p.x); y = Math.max(y, p.y); }
  const plan = planLabels({ edges, nodes, points, metrics: () => DEFAULT_METRICS, theme: doc.theme });
  for (const e of edges) {
    const spot = plan[e.id], pts = points(e);
    if (e.hidden || !e.label || !spot || pts.length < 2) continue;
    const r = edgeLabelChipRect(pts, spot.t, e.label, DEFAULT_METRICS.fs, DEFAULT_METRICS.weight, spot);
    x = Math.max(x, r.x + r.w); y = Math.max(y, r.y + r.h);
  }
  return { x, y };
}

/**
 * Route every connector, place every label the way the product does, and count
 * what collides.
 *
 * `metrics` is injectable because a chip's size depends on the font it is
 * measured in, and the benchmark should not silently measure in whatever the
 * default happens to be the day it runs.
 */
export function measureRouted(
  doc: Doc,
  metrics: (e: DEdge) => { fs: number; weight: number } = () => DEFAULT_METRICS,
  /** the canvas's routes when the caller already has them (`routedPolylines`, same arguments) */
  given?: Record<string, Vec[]>,
): RoutedLabelMetrics {
  const nodes: Record<string, DNode> = doc.nodes ?? {};
  const edges: DEdge[] = Object.values(doc.edges ?? {});

  // Route once, the way the canvas does, then read the polyline back per edge
  // — `planLabels` asks for the points of each edge and would otherwise
  // re-route on every call.
  //
  // This used to call `routeEdge(e, nodes)` with no obstacles, while the canvas
  // and the exporter route with obstacles and avoidance on — so every number
  // here described connectors the reader never sees (G3 in
  // `60-production-plan.md`). `routedPolylines` is the one call both renderers
  // share.
  const obstacles = Object.values(nodes).filter((n) => !n.hidden);
  let routed: Record<string, Vec[]>;
  try {
    routed = given ?? routedPolylines(edges, nodes, obstacles, true);
  } catch {
    // A connector the router cannot place is a routing failure, not a label
    // failure. It is counted nowhere here on purpose; `QualityMetrics` is
    // where routing quality belongs.
    routed = {};
  }
  const points = (e: DEdge): Vec[] => routed[e.id] ?? [];

  const plan = planLabels({ edges, nodes, points, metrics, theme: doc.theme });

  const chips: { id: string; from?: string; to?: string; rect: Rect }[] = [];
  let lifted = 0, reseated = 0;
  for (const e of edges) {
    if (e.hidden || !e.label) continue;
    const spot = plan[e.id];
    if (!spot) continue;
    const pts = points(e);
    if (pts.length < 2) continue;
    const m = metrics(e);
    const rect = edgeLabelChipRect(
      pts, spot.t, e.label, m.fs, m.weight, spot,
    );
    // A nudge off the line is the avoidance pass telling us the line was full.
    if (Math.abs(spot.dx) > 0.5 || Math.abs(spot.dy) > 0.5) lifted++;
    else if (spot.side === -1 || spot.wrap) reseated++;
    chips.push({ id: e.id, from: e.from.node, to: e.to.node, rect });
  }

  let labelNodeHits = 0;
  for (const c of chips) {
    for (const [id, n] of Object.entries(nodes)) {
      // A caption resting on the shape at either of its own ends is where a
      // caption legitimately lives, and a container is a frame the label is
      // meant to sit inside. Neither is a collision.
      if (id === c.from || id === c.to) continue;
      if (n.hidden || n.kind === 'group' || n.kind === 'lane' || n.kind === 'plane' || SEQUENCE_FURNITURE.has(n.kind)) continue;
      if (hit(c.rect, { x: n.x, y: n.y, w: n.w, h: n.h })) { labelNodeHits++; break; }
    }
  }

  // a chip another connector runs through: the label reads as belonging to
  // whichever line is on top
  let labelEdgeHits = 0;
  for (const c of chips) {
    const shrunk = { x: c.rect.x + 1, y: c.rect.y + 1, w: c.rect.w - 2, h: c.rect.h - 2 };
    for (const e of edges) {
      if (e.id === c.id || e.hidden) continue;
      const pts = points(e);
      let through = false;
      for (let i = 0; i + 1 < pts.length && !through; i++) through = segThroughRect([pts[i], pts[i + 1]], shrunk, 0);
      if (through) { labelEdgeHits++; break; }
    }
  }

  let labelLabelHits = 0;
  for (let i = 0; i < chips.length; i++) {
    for (let j = i + 1; j < chips.length; j++) {
      if (hit(chips[i].rect, chips[j].rect)) labelLabelHits++;
    }
  }

  return { labelNodeHits, labelLabelHits, lifted, reseated, labelled: chips.length, labelEdgeHits };
}

/**
 * The editorial design rules (`designRules.ts`) over the drawing as the canvas
 * routes it: the same routes, the same label chips `measureRouted` measures,
 * and the crossing hops the exporter draws. A report, not a score term — it
 * is not in `tools/review/score.mjs`. Winner-only, like `measureRouted`.
 */
export function measureRoutedDesign(
  doc: Doc,
  metrics: (e: DEdge) => { fs: number; weight: number } = () => DEFAULT_METRICS,
): DesignReport {
  const nodes: Record<string, DNode> = doc.nodes ?? {};
  const edges: DEdge[] = Object.values(doc.edges ?? {});
  let routed: Record<string, Vec[]> = {};
  try {
    routed = routedPolylines(edges, nodes, Object.values(nodes).filter((n) => !n.hidden), true);
  } catch { /* an unroutable drawing is reported elsewhere; the rules see no routes */ }
  const points = (e: DEdge): Vec[] => routed[e.id] ?? [];
  const chips: Record<string, Rect> = {};
  const plan = planLabels({ edges, nodes, points, metrics, theme: doc.theme });
  for (const e of edges) {
    const spot = plan[e.id], pts = points(e);
    if (e.hidden || !e.label || !spot || pts.length < 2) continue;
    const m = metrics(e);
    chips[e.id] = edgeLabelChipRect(pts, spot.t, e.label, m.fs, m.weight, spot);
  }
  const hops: Record<string, Vec[]> = {};
  if (doc.exportOptions?.edgeJumps !== false) {
    for (const e of edges) {
      if (e.hidden || !edgeTakesJumps(e) || !routed[e.id]) continue;
      hops[e.id] = jumpsOf(routed[e.id], crossingsOf(e.id, routed));
    }
  }
  return designRules(ruleInputOf(doc, routed, chips, hops));
}

export interface RoutedGeometryMetrics {
  /** pairs of routed connectors that properly cross, ends shared excluded */
  crossings: number;
  /** routed connectors passing through a shape that is neither of their ends */
  occlusions: number;
  /** total routed length, px */
  length: number;
  /** interior corners over all routes */
  bends: number;
  routed: number;
  /**
   * Pairs of connectors that are drawn on the same
   * track — collinear and close enough to read as one line (`routing/overlap.ts`). The reader cannot tell which line goes where.
   * Connectors that fan out of one source, or into one target, may share a
   * trunk on purpose (a bus); those are counted apart, in `sharedTrack`. Two
   * that share an end but run *opposite* ways through it — a loop's halves —
   * are overlaps: their arrowheads point both ways on one line.
   */
  overlaps: number;
  /** total length of those overlapping runs, px */
  overlapLength: number;
  /** pairs that fan out of one source or into one target on one track — a bus, not ambiguous */
  sharedTrack: number;
  /**
   * The most connectors bunched in one channel: for each run, how many other
   * connectors run parallel to it within `CROWD_BAND` for at least
   * `CROWD_MIN` px. A channel too narrow for its traffic shows here before it
   * shows as an overlap (principle P8).
   */
  crowd: number;
}

const CROWD_BAND = 12;
const CROWD_MIN = 40;


type Seg = [Vec, Vec];

const cross = (o: Vec, a: Vec, b: Vec): number =>
  (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

/** Proper crossing: the interiors meet at one point. Touching and collinear runs do not count. */
const properlyCross = ([p, q]: Seg, [r, s]: Seg): boolean => {
  const d1 = cross(r, s, p), d2 = cross(r, s, q), d3 = cross(p, q, r), d4 = cross(p, q, s);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
};

/** Does the segment pass through the rectangle's interior (shrunk by `pad`)? Shared with the compiler's label index. */
export const segThroughRect = ([a, b]: Seg, r: Rect, pad = 2): boolean => {
  const x0 = r.x + pad, y0 = r.y + pad, x1 = r.x + r.w - pad, y1 = r.y + r.h - pad;
  if (x1 <= x0 || y1 <= y0) return false;
  let t0 = 0, t1 = 1;
  const dx = b.x - a.x, dy = b.y - a.y;
  for (const [p, q] of [[-dx, a.x - x0], [dx, x1 - a.x], [-dy, a.y - y0], [dy, y1 - a.y]] as [number, number][]) {
    if (p === 0) { if (q < 0) return false; continue; }
    const t = q / p;
    if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; }
    else { if (t < t0) return false; if (t < t1) t1 = t; }
  }
  return t1 > t0;
};

const FRAME_KINDS = new Set(['group', 'lane', 'plane', 'pool', 'container', 'bpmnPool', 'bpmnLane']);
/**
 * A sequence diagram's furniture: a message runs across the lifelines and
 * activations between its two ends, and inside its `alt`/`loop` fragment, by
 * design — none of them is a shape it can pass "through", and a label resting
 * on one is where Mermaid draws it. No flowchart has any of these kinds.
 */
export const SEQUENCE_FURNITURE = new Set(['lifeline', 'activation', 'fragment']);

/**
 * Crossings, occlusions, length and bends of the connectors **as the canvas
 * routes them** — `routedPolylines` with obstacles and avoidance on, the same
 * call `Canvas.tsx` and the exporter make.
 *
 * The straight-line tier in `metrics.ts` draws every connector as a
 * centre-to-centre diagonal, and on a framed chart that stops describing the
 * drawing: two frames stacked in one column put a diagonal through everything
 * between them, where the router runs a clean orthogonal channel. Measured on
 * the 15-frame aircraft chart, a column fold scored 46 straight-line crossings
 * on a drawing that visibly has a handful. Winner-only, like `measureRouted`.
 */
export function measureRoutedGeometry(doc: Doc): RoutedGeometryMetrics {
  const nodes: Record<string, DNode> = doc.nodes ?? {};
  const edges: DEdge[] = Object.values(doc.edges ?? {}).filter((e) => !e.hidden);
  const obstacles = Object.values(nodes).filter((n) => !n.hidden);
  return geometryOfRoutes(edges, nodes, routedPolylines(edges, nodes, obstacles, true));
}

/** The same measurement over routes the caller already has — for comparing routers. */
export function geometryOfRoutes(
  edges: DEdge[], nodes: Record<string, DNode>, routes: Record<string, Vec[]>,
): RoutedGeometryMetrics {
  const obstacles = Object.values(nodes).filter((n) => !n.hidden);

  const segsOf = new Map<string, Seg[]>();
  let length = 0, bends = 0;
  for (const e of edges) {
    const pts = routes[e.id] ?? [];
    const segs: Seg[] = [];
    for (let i = 0; i + 1 < pts.length; i++) {
      segs.push([pts[i], pts[i + 1]]);
      length += Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
    }
    bends += Math.max(0, pts.length - 2);
    segsOf.set(e.id, segs);
  }

  let crossings = 0;
  for (let i = 0; i < edges.length; i++) {
    for (let j = i + 1; j < edges.length; j++) {
      const a = edges[i], b = edges[j];
      const ends = new Set([a.from.node, a.to.node]);
      if (ends.has(b.from.node) || ends.has(b.to.node)) continue;
      const sa = segsOf.get(a.id)!, sb = segsOf.get(b.id)!;
      if (sa.some((s) => sb.some((t) => properlyCross(s, t)))) crossings++;
    }
  }

  // overlapping runs — one definition with the router, in `routing/overlap.ts`
  const runs = new Map(edges.map((e) => [e.id, runsOf(routes[e.id] ?? [])]));
  let overlaps = 0, overlapLength = 0, sharedTrack = 0;
  for (let i = 0; i < edges.length; i++) {
    for (let j = i + 1; j < edges.length; j++) {
      const a = edges[i], b = edges[j];
      const shared = sharedLength(runs.get(a.id)!, runs.get(b.id)!);
      if (!shared) continue;
      if (isBus(a, b)) { sharedTrack++; continue; }
      overlaps++;
      overlapLength += shared;
    }
  }

  const solid = obstacles.filter((n) => !FRAME_KINDS.has(n.kind) && !SEQUENCE_FURNITURE.has(n.kind));
  let occlusions = 0;
  for (const e of edges) {
    for (const n of solid) {
      if (n.id === e.from.node || n.id === e.to.node) continue;
      if (segsOf.get(e.id)!.some((s) => segThroughRect(s, n))) occlusions++;
    }
  }

  let crowd = 0;
  for (const e of edges) {
    for (const r of runs.get(e.id)!) {
      if (r.hi - r.lo < CROWD_MIN) continue;
      let n = 0;
      for (const o of edges) {
        if (o === e) continue;
        // members of one named bus on its trunk are one line, not a crowd (FANOUT-ROUTING-1)
        const trunk = !!e.bus && e.bus === o.bus;
        const near = runs.get(o.id)!.some((t) => t.axis === r.axis && Math.abs(t.c - r.c) <= CROWD_BAND
          && !(trunk && Math.abs(t.c - r.c) < 1)
          && Math.min(r.hi, t.hi) - Math.max(r.lo, t.lo) >= CROWD_MIN);
        if (near) n++;
      }
      crowd = Math.max(crowd, n);
    }
  }
  return {
    crossings, occlusions, length: Math.round(length), bends, routed: edges.length,
    overlaps, overlapLength: Math.round(overlapLength), sharedTrack, crowd,
  };
}

/**
 * Pairs of connectors that share a shape and still cross away from it (M23):
 * `geometryOfRoutes` leaves every pair with a common end out of its count,
 * since two connectors meeting at a shape is not a crossing — but a loop's
 * return cutting the branch that feeds it, or a connector into a shape cutting
 * the one out of it, is drawn with a hop like any other crossing.
 */
export function adjacentCrossings(edges: DEdge[], routes: Record<string, Vec[]>): number {
  const segs = new Map<string, Seg[]>();
  for (const e of edges) {
    const pts = routes[e.id] ?? [];
    const s: Seg[] = [];
    for (let i = 0; i + 1 < pts.length; i++) s.push([pts[i], pts[i + 1]]);
    segs.set(e.id, s);
  }
  let n = 0;
  for (let i = 0; i < edges.length; i++) {
    for (let j = i + 1; j < edges.length; j++) {
      const a = edges[i], b = edges[j];
      const ends = new Set([a.from.node, a.to.node]);
      if (!ends.has(b.from.node) && !ends.has(b.to.node)) continue;
      const sa = segs.get(a.id)!, sb = segs.get(b.id)!;
      if (sa.some((s) => sb.some((t) => properlyCross(s, t)))) n++;
    }
  }
  return n;
}

/**
 * Pairs of connectors on one track that do not mean the same thing (D10,
 * P14), counted as the review counts them (`tools/audit/detectors.mjs`): a
 * fan (`isBus`) whose branches `sharesTrunk` would not have bundled — a Yes
 * and a No on one line, the branch lost — and any two connectors that are
 * not a fan at all (an overlap, P2, is also two meanings on one line). Only a
 * deliberate bus of one meaning is left out.
 */
export function meaningsShared(edges: DEdge[], routes: Record<string, Vec[]>): number {
  const vis = edges.map((e) => ({ e, r: runsOf(routes[e.id] ?? []) }));
  let n = 0;
  for (let i = 0; i < vis.length; i++) for (let k = i + 1; k < vis.length; k++) {
    const a = vis[i], b = vis[k];
    if (sharesTrunk(a.e, b.e)) continue;
    if (sharedLength(a.r, b.r) > 0) n++;
  }
  return n;
}
