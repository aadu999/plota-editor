/**
 * Measure a finished document for the objective (A0 §5, PR 2): route it the
 * way the canvas does (P9), count what `penalty.ts` weighs, and build the
 * `PenaltyVector`. From scratch — this is the verifier the incremental
 * indices (`routing/crossingIndex.ts`, later phases) are tested against.
 *
 * The routed counts reuse the one definition of each (`geometryOfRoutes`,
 * `adjacentCrossings`, `measureRouted`, `routing/overlap.ts`,
 * `routing/bus.ts`). Titles, foreign transits, doubled lines and border rides
 * are counted exactly as the import's judge counts them (`judged()` in
 * `io/mermaidFlowchart.ts`); `tools/compiler/shadow.mjs` checks the two agree
 * on every candidate it sees.
 */
import type { DEdge, DNode, Doc, NodeStyle, Vec } from '../../../engine/types.ts';
import { THEME } from '../../../engine/theme.ts';
import { inkBand } from '../../../style/labelGeometry.ts';
import { routedPolylines } from '../../../routing/render.ts';
import { runsOf, type Run } from '../../../routing/overlap.ts';
import { adjacentCrossings, geometryOfRoutes, meaningsShared, measureRouted } from '../../routedMetrics.ts';
import { formOf } from '../../form.ts';
import { contentId } from '../../fingerprint.ts';
import type { SemanticGraph } from '../ir/types.ts';
import { penaltyOf, type FeasibilityVector, type Measures, type PenaltyVector } from './penalty.ts';
import { crossFrameCovers } from '../../frameCover.ts';
import { reviewDefects, reviewGeometry } from './review.ts';

export interface EvaluationContext {
  /** mermaid direction word or layout direction of the chart (P10, the form's axis) */
  dir?: string;
  /** the semantic graph the document was built from: enables `lostEdges` */
  graph?: SemanticGraph;
  /** routes already computed for this document (as `routedPolylines` gives them) */
  routes?: Record<string, Vec[]>;
  /**
   * The reading direction the source declares, as the review takes it ('R',
   * 'L', 'D', 'U'; null: none declared, the connectors vote). Default: from
   * `dir`.
   */
  declared?: string | null;
}

/** The review's declared direction ('R' | 'L' | 'D' | 'U') of a direction word, or null. */
export function declaredOf(dir: string | undefined): string | null {
  if (dir === undefined) return null;
  return /^(LR|right)$/i.test(dir) ? 'R' : /^(RL|left)$/i.test(dir) ? 'L' : /^(BT|up)$/i.test(dir) ? 'U' : /^(TD|TB|down)$/i.test(dir) ? 'D' : null;
}

export interface Evaluation {
  penalty: PenaltyVector;
  measures: Measures;
  routes: Record<string, Vec[]>;
}

type Box = { x: number; y: number; w: number; h: number };

/** Length of the segment a→b inside rectangle r shrunk by 2 px (Liang–Barsky), as the import's judge measures a transit. */
function insideLength(a: Vec, b: Vec, r: Box): number {
  const x0 = r.x + 2, x1 = r.x + r.w - 2, y0 = r.y + 2, y1 = r.y + r.h - 2;
  if (x1 <= x0 || y1 <= y0) return 0;
  let t0 = 0, t1 = 1;
  const dx = b.x - a.x, dy = b.y - a.y;
  for (const [p, q] of [[-dx, a.x - x0], [dx, x1 - a.x], [-dy, a.y - y0], [dy, y1 - a.y]] as [number, number][]) {
    if (p === 0) { if (q < 0) return 0; continue; }
    const t = q / p;
    if (p < 0) { if (t > t1) return 0; if (t > t0) t0 = t; } else { if (t < t0) return 0; if (t < t1) t1 = t; }
  }
  return t1 > t0 ? (t1 - t0) * Math.hypot(dx, dy) : 0;
}

const SEQ_ANCHORED = new Set(['lifeline', 'activation']);
const SEQ_FRAMES = new Set(['lifeline', 'activation', 'fragment']);

/** The P1 checks: sibling boxes that overlap, children outside their container. */
function shapeFeasibility(nodes: Record<string, DNode>): { nodeOverlaps: number; containment: number } {
  const shown = Object.values(nodes).filter((n) => !n.hidden);
  const byParent = new Map<string, DNode[]>();
  for (const n of shown) {
    const p = n.parent && nodes[n.parent] && !nodes[n.parent].hidden ? n.parent : '';
    (byParent.get(p) ?? byParent.set(p, []).get(p)!).push(n);
  }
  const E = 0.5;
  let nodeOverlaps = 0, containment = 0;
  for (const list of byParent.values()) {
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j];
      // nested `alt`/`loop` fragments and stacked activations overlap by design
      if (SEQ_FRAMES.has(a.kind) && SEQ_FRAMES.has(b.kind)) continue;
      if (Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > E && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > E) nodeOverlaps++;
    }
  }
  for (const n of shown) {
    const p = n.parent ? nodes[n.parent] : undefined;
    if (!p || p.hidden) continue;
    // a lifeline hangs below its actor and an activation sits on its lifeline:
    // the parent is the anchor they move with, not a frame they belong inside
    if (SEQ_ANCHORED.has(n.kind)) continue;
    if (n.x < p.x - E || n.y < p.y - E || n.x + n.w > p.x + p.w + E || n.y + n.h > p.y + p.h + E) containment++;
  }
  // a frame over a shape of another branch (a subnet over a shape outside its VPC): the
  // sibling pairs above cannot see it (`frameCover.ts`)
  nodeOverlaps += crossFrameCovers({ nodes });
  return { nodeOverlaps, containment };
}

/**
 * The content box: every shown shape and every routed point, as the import's
 * judge reads the page. An empty drawing is the unit box at the origin.
 */
export function contentBox(nodes: Record<string, DNode>, routes: Record<string, Vec[]>): Box {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const n of Object.values(nodes)) {
    if (n.hidden) continue;
    x0 = Math.min(x0, n.x); y0 = Math.min(y0, n.y); x1 = Math.max(x1, n.x + n.w); y1 = Math.max(y1, n.y + n.h);
  }
  for (const pts of Object.values(routes)) for (const q of pts) { x0 = Math.min(x0, q.x); y0 = Math.min(y0, q.y); x1 = Math.max(x1, q.x); y1 = Math.max(y1, q.y); }
  if (!Number.isFinite(x0)) { x0 = y0 = 0; x1 = y1 = 1; }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/**
 * Two runs drawn as a doubled line (D1): parallel, 3–9 px apart — too far to
 * read as one line, too near to read as two — for more than 20 px. As the
 * import's judge counts it.
 */
export function doubledRuns(r: Run, t: Run): boolean {
  return r.axis === t.axis && Math.abs(r.c - t.c) >= 3 && Math.abs(r.c - t.c) <= 9
    && Math.min(r.hi, t.hi) - Math.max(r.lo, t.lo) > 20;
}

/** A connector's border rides (D6b): its runs within 8 px of a frame's side for more than 30 px, one per run and side. */
export function ridesOf(runs: readonly Run[], frames: readonly Box[]): number {
  let rides = 0;
  for (const r of runs) for (const f of frames) {
    const lines = r.axis === 'h' ? [[f.y, f.x, f.x + f.w], [f.y + f.h, f.x, f.x + f.w]] : [[f.x, f.y, f.y + f.h], [f.x + f.w, f.y, f.y + f.h]];
    for (const [c, lo, hi] of lines) if (Math.abs(r.c - c) <= 8 && Math.min(r.hi, hi) - Math.max(r.lo, lo) > 30) rides++;
  }
  return rides;
}

/**
 * Connectors against the declared flow (D12, as the audit detector counts
 * them): between two shapes (no frame), on no cycle (the target does not
 * reach the source), the target's centre more than 20 px back along the
 * declared direction. Unknown direction: none.
 */
/** Ends that are not a step of the flow (the detector's frames and sequence ends). */
const NOT_A_STEP = new Set(['group', 'lane', 'plane', 'pool', 'container', 'bpmnPool', 'bpmnLane', 'lifeline', 'activation']);

export function againstFlow(doc: Doc, edges: readonly DEdge[], dir?: string): number {
  const d = dir === undefined ? null : /^(LR|right)$/i.test(dir) ? 'R' : /^(RL|left)$/i.test(dir) ? 'L'
    : /^(BT|up)$/i.test(dir) ? 'U' : /^(TD|TB|down)$/i.test(dir) ? 'D' : null;
  if (!d) return 0;
  const nodes = doc.nodes;
  const shape = (id: string | undefined): DNode | undefined =>
    (id && nodes[id] && !NOT_A_STEP.has(nodes[id].kind) ? nodes[id] : undefined);
  const adj = new Map<string, string[]>();
  for (const e of edges) if (e.from.node && e.to.node) (adj.get(e.from.node) ?? adj.set(e.from.node, []).get(e.from.node)!).push(e.to.node);
  const reaches = (s: string, t: string): boolean => {
    const seen = new Set([s]); const st = [s];
    while (st.length) { const c = st.pop()!; if (c === t) return true; for (const x of adj.get(c) ?? []) if (!seen.has(x)) { seen.add(x); st.push(x); } }
    return false;
  };
  let n = 0;
  for (const e of edges) {
    const a = shape(e.from.node), b = shape(e.to.node);
    if (!a || !b || a === b || reaches(e.to.node!, e.from.node!)) continue;
    const dx = b.x + b.w / 2 - (a.x + a.w / 2), dy = b.y + b.h / 2 - (a.y + a.h / 2);
    if ((d === 'R' ? dx : d === 'L' ? -dx : d === 'D' ? dy : -dy) < -20) n++;
  }
  return n;
}

/** Everything the objective weighs, from one routed document. */
export function evaluateDoc(doc: Doc, ctx: EvaluationContext = {}): Evaluation {
  const nodes = doc.nodes;
  const all = Object.values(doc.edges);
  const edges = all.filter((e) => !e.hidden);
  // the same call the import's judge makes, so the routes are the canvas's
  const routes = ctx.routes ?? routedPolylines(all, nodes, Object.values(nodes).filter((n) => !n.hidden), true);
  const g = geometryOfRoutes(edges, nodes, routes);
  const hops = adjacentCrossings(edges, routes);
  const lab = measureRouted(doc, undefined, routes);

  // frames: titles struck (D2), transits (D6), border rides (D6b) — as `judged()` counts them
  const frames = Object.values(nodes).filter((n) => n.kind === 'group');
  const th = doc.theme?.node as Record<string, NodeStyle | undefined> | undefined;
  const base = THEME.node as Record<string, NodeStyle | undefined>;
  const bands = frames.map((n) => ({ id: n.id, r: inkBand(n, { ...(base[n.styleKey ?? n.kind] ?? {}), ...(th?.[n.styleKey ?? n.kind] ?? th?.[n.kind] ?? {}), ...(n.style ?? {}) }, 0) }))
    .filter((b): b is { id: string; r: Box } => !!b.r);
  let titles = 0, foreign = 0;
  for (const e of all) {
    const pts = routes[e.id] ?? [];
    for (const b of bands) {
      if (b.id === e.from.node || b.id === e.to.node) continue;
      if (pts.some((q, i) => i > 0 && Math.max(pts[i - 1].x, q.x) >= b.r.x && Math.min(pts[i - 1].x, q.x) <= b.r.x + b.r.w
        && Math.max(pts[i - 1].y, q.y) >= b.r.y && Math.min(pts[i - 1].y, q.y) <= b.r.y + b.r.h)) titles++;
    }
    const mine = new Set<string>();
    for (const id of [e.from.node, e.to.node]) {
      let c: string | undefined = id;
      while (c && !mine.has(c)) { mine.add(c); c = nodes[c]?.parent; }
    }
    for (const f of frames) {
      if (mine.has(f.id)) continue;
      let inside = 0;
      for (let i = 1; i < pts.length; i++) inside += insideLength(pts[i - 1], pts[i], f);
      if (inside > 4) foreign++;
    }
  }
  const runs = all.map((e) => runsOf(routes[e.id] ?? []));
  let doubled = 0;
  for (let i = 0; i < runs.length; i++) for (let k = i + 1; k < runs.length; k++) {
    if (runs[i].some((r) => runs[k].some((t) => doubledRuns(r, t)))) doubled++;
  }
  let rides = 0;
  for (const rs of runs) rides += ridesOf(rs, frames);

  // D10: a fan on one trunk whose branches mean different things
  const shared = meaningsShared(edges, routes);

  const against = againstFlow(doc, edges, ctx.dir);

  // feasibility
  const shapes = shapeFeasibility(nodes);
  const drawn = new Set(edges.map((e) => e.id));
  const lostEdges = ctx.graph ? ctx.graph.edges.filter((e) => !drawn.has(e.id)).length : 0;
  const routingFailures = edges.filter((e: DEdge) => (routes[e.id]?.length ?? 0) < 2).length;
  const feasibility: FeasibilityVector = {
    lostEdges, routingFailures, nodeOverlaps: shapes.nodeOverlaps, containment: shapes.containment,
    throughShapes: g.occlusions,
  };

  // the content box: shapes and routes, as the import's judge reads the page
  const cb = contentBox(nodes, routes);
  const aspect = cb.w / Math.max(1, cb.h);
  const area = cb.w * cb.h;
  const across = /^(LR|RL|right|left)$/i.test(ctx.dir ?? '');
  const key = contentId('geom', Object.values(nodes).filter((n) => !n.hidden)
    .map((n) => `${n.id}@${Math.round(n.x)},${Math.round(n.y)},${Math.round(n.w)},${Math.round(n.h)}`).sort().join("|"));

  // every other review term, from the review's own detectors over the drawing (PR 6.a)
  const review = reviewDefects(reviewGeometry(doc, routes), ctx.declared !== undefined ? ctx.declared : declaredOf(ctx.dir));

  const measures: Measures = {
    connectors: edges.length, feasibility,
    titles, labelEdgeHits: lab.labelEdgeHits, labelLabelHits: lab.labelLabelHits, labelNodeHits: lab.labelNodeHits,
    overlaps: g.overlaps, crossings: g.crossings, hops, meaningsShared: shared, doubled, foreign,
    rides, lifted: lab.lifted, bends: g.bends, crowd: g.crowd, against,
    length: g.length, area, aspect, form: formOf(doc, area, across ? 'LR' : 'TD'), across, key, review,
  };
  return { penalty: penaltyOf(measures), measures, routes };
}

