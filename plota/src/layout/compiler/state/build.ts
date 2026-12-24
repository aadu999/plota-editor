/**
 * Building a `SolveState` from the semantic graph and a finished `Doc`
 * (A0 PR 1.3). Until Phases 4–5 build structure and placement themselves,
 * the compiler starts from what today's pipelines drew: boxes are the
 * document's, ranks are read back off the placement (`ranksOf`, the one
 * read-back every finishing pass already uses), ports are the document's
 * pinned faces, routes are the ones the canvas draws (P9), labels are where
 * `planLabels` puts them, and the penalty is the from-scratch measurement.
 *
 * Nothing here is on the import path: only the compiler calls it.
 */
import type { DEdge, Doc, EdgeEnd, Vec } from '../../../engine/types.ts';
import { planLabels } from '../../../routing/labels.ts';
import { routedPolylines } from '../../../routing/render.ts';
import { edgeLabelChipRect } from '../../../style/edgeLabelGeometry.ts';
import { DEFAULT_METRICS } from '../../routedMetrics.ts';
import { ranksOf } from '../../ranks.ts';
import { analyzeSemantics } from '../ir/analyze.ts';
import type { SemanticAnalysis, SemanticGraph } from '../ir/types.ts';
import { contentBox, evaluateDoc } from '../objective/evaluate.ts';
import type { PenaltyVector } from '../objective/penalty.ts';
import { CrossingIndex } from '../routing/crossingIndex.ts';
import { OverlapIndex } from '../routing/overlapIndex.ts';
import { LabelIndex } from '../labels/labelIndex.ts';
import { seedProvenance, STEP_STATE_DOC } from './trace.ts';
import type {
  Dirty, EdgeIx, Face, LabelState, NodeIx, PageState, PlacementState, PortAssignment, PortState,
  RoutingState, SolveState, StructuralState, Trace,
} from './types.ts';

export interface BuildStateOptions {
  /** the graph's analysis, when the caller already has it */
  analysis?: SemanticAnalysis;
  /** routes already computed for this document (as `routedPolylines` gives them) */
  routes?: Record<string, Vec[]>;
  /**
   * `'routes'`: route and index the drawing but leave the penalty unmeasured
   * (`score` Infinity) — the composition search measures with its own
   * objective and asks the review only of a state it may ship (PR 6.1).
   * `'none'`: structure and placement only, no routing, empty indices. Default
   * `'full'`.
   */
  measure?: 'full' | 'routes' | 'none';
}

/** A penalty not measured yet (`BuildStateOptions.measure`): never better than a measured one. */
export const unmeasuredPenalty = (connectors: number): PenaltyVector => ({
  feasibility: { lostEdges: 0, routingFailures: 0, nodeOverlaps: 0, containment: 0, throughShapes: 0 },
  bands: { struck: 0, tracing: 0, tidy: 0, page: 0 }, score: Infinity,
  tie: { bends: 0, length: 0, form: 0, area: 0, key: '' }, connectors,
});

/** Key of one connector end in `PortState.ends`. */
export const endKey = (e: EdgeIx, end: 'from' | 'to'): string => `${e}:${end}`;

const FACES = new Set<string>(['n', 'e', 's', 'w']);
/** The face a pinned side sits on: a corner is read as its vertical face (`ne` → `n`). */
const faceOf = (side: string): Face => (FACES.has(side) ? side as Face : side[0] as Face);

export const emptyDirty = (): Dirty => ({
  structure: false, nodes: new Set(), ports: new Set(), routes: new Set(), labels: new Set(), page: false,
});
export const emptyTrace = (): Trace => ({ entries: [], provenance: new Map() });

/** The flow axis of a direction: ranks advance along it. */
export const flowAxis = (g: SemanticGraph): 'x' | 'y' => (g.direction === 'right' || g.direction === 'left' ? 'x' : 'y');

/** Ranks, layers, reversed and flat edges, decision rows — read back off the placement. */
export function structureOf(g: SemanticGraph, p: PlacementState): StructuralState {
  const n = g.nodes.length;
  const axis = flowAxis(g);
  const leaves = g.nodes.filter((v) => !v.container);
  const read = ranksOf(leaves.map((v) => ({ id: v.id, x: p.x[v.index], y: p.y[v.index], w: p.w[v.index], h: p.h[v.index] })), axis);
  const rank = new Int32Array(n).fill(-1);
  let top = -1;
  for (const v of leaves) top = Math.max(top, read.get(v.id)!);
  // rank 0 at the source side: an upward or leftward chart reads from the far end
  const flip = g.direction === 'up' || g.direction === 'left';
  for (const v of leaves) rank[v.index] = flip ? top - read.get(v.id)! : read.get(v.id)!;

  const across = (v: NodeIx): number => (axis === 'y' ? p.x[v] + p.w[v] / 2 : p.y[v] + p.h[v] / 2);
  const layers: NodeIx[][] = Array.from({ length: top + 1 }, () => []);
  for (const v of leaves) layers[rank[v.index]].push(v.index);
  for (const l of layers) l.sort((a, b) => across(a) - across(b) || a - b);

  const reversed = new Uint8Array(g.edges.length);
  const flat = new Set<EdgeIx>();
  for (const e of g.edges) {
    const a = g.nodeIndex.get(e.from)!, b = g.nodeIndex.get(e.to)!;
    if (e.selfLoop || rank[a] < 0 || rank[b] < 0) continue;
    if (rank[a] > rank[b]) reversed[e.index] = 1;
    else if (rank[a] === rank[b]) flat.add(e.index);
  }

  // decision rows (M23): a decision's outcomes on its own rank either side of it,
  // and the child centred under it (M22's fixed alignment)
  const rows: StructuralState['rows'] = [];
  const forced = new Map<NodeIx, NodeIx>();
  for (const v of g.nodes) {
    if (v.role !== 'decision' || v.container) continue;
    const d = v.index;
    let before: NodeIx | null = null, after: NodeIx | null = null, south: NodeIx | null = null;
    for (const e of g.edges) {
      if (e.from !== v.id || e.selfLoop) continue;
      const t = g.nodeIndex.get(e.to)!;
      if (rank[t] < 0) continue;
      if (rank[t] === rank[d]) {
        if (across(t) < across(d)) { if (before === null || across(t) > across(before)) before = t; }
        else if (after === null || across(t) < across(after)) after = t;
      } else if (rank[t] === rank[d] + 1 && Math.abs(across(t) - across(d)) <= 0.5 && south === null) south = t;
    }
    if (south !== null) forced.set(d, south);
    if (before !== null || after !== null) rows.push({ decision: d, before, after, south });
  }
  return { reversed, rank, layers, segments: new Map(), flat, rows, forced };
}

/** The pinned faces of the IR's connector ends, with each end's slot on its face. */
function portsOf(g: SemanticGraph, edges: Record<string, DEdge>): PortState {
  const ends = new Map<string, PortAssignment>();
  const onFace = new Map<string, string[]>();
  for (const se of g.edges) {
    const de = edges[se.id];
    for (const end of ['from', 'to'] as const) {
      const ee: EdgeEnd = de[end];
      if (!ee.port) continue;
      const face = faceOf(ee.port);
      const a: PortAssignment = { face, slot: 0, of: 1, soft: !!ee.soft };
      if (!FACES.has(ee.port)) a.side = ee.port;
      const k = endKey(se.index, end);
      ends.set(k, a);
      const f = `${se[end]}\u0000${face}`;
      (onFace.get(f) ?? onFace.set(f, []).get(f)!).push(k);
    }
  }
  for (const keys of onFace.values()) keys.forEach((k, i) => { const a = ends.get(k)!; a.slot = i; a.of = keys.length; });
  return { ends };
}

/** Shapes a label chip can land on, as `measureRouted` counts them: shown, and not a frame. */
export const solidForLabels = (kind: string, hidden: boolean): boolean =>
  !hidden && kind !== 'group' && kind !== 'lane' && kind !== 'plane';

/** Register every chip, solid shape and route of the drawing in `index` — the IR's from the state, the rest from `outside`. */
export function fillLabelIndex(
  index: LabelIndex, g: SemanticGraph, p: PlacementState, routes: ReadonlyMap<EdgeIx, Vec[]>, labels: LabelState,
): void {
  for (const v of g.nodes) {
    if (solidForLabels(v.kind, false)) index.setNode(v.id, { x: p.x[v.index], y: p.y[v.index], w: p.w[v.index], h: p.h[v.index] });
  }
  for (const n of labels.outside.nodes) index.setNode(n.id, n.rect);
  for (const e of g.edges) index.setRoute(e.id, routes.get(e.index) ?? []);
  for (const r of labels.outside.routes) index.setRoute(r.id, r.points);
  for (const [e, c] of labels.chips) {
    const se = g.edges[e];
    index.setChip(se.id, { x: c.x, y: c.y, w: c.w, h: c.h }, { from: se.from, to: se.to, lifted: c.lifted });
  }
  for (const c of labels.outside.chips) index.setChip(c.id, c.rect, { from: c.from, to: c.to, lifted: c.lifted });
}

/**
 * The solve state of a finished document. `graph` must be the document's own
 * semantic graph (`semanticGraphOfDoc`): every IR node and edge is looked up
 * by id, and a missing one throws — a state that silently lost an element is
 * the failure the IR exists to prevent.
 */
export function buildSolveState(graph: SemanticGraph, doc: Doc, opts: BuildStateOptions = {}): SolveState {
  const n = graph.nodes.length;
  const placement: PlacementState = {
    x: new Float64Array(n), y: new Float64Array(n), w: new Float64Array(n), h: new Float64Array(n), grid: null,
  };
  for (const v of graph.nodes) {
    const d = doc.nodes[v.id];
    if (!d) throw new Error(`solve state: node ${v.id} is not in the document`);
    placement.x[v.index] = d.x; placement.y[v.index] = d.y; placement.w[v.index] = d.w; placement.h[v.index] = d.h;
  }
  for (const e of graph.edges) if (!doc.edges[e.id]) throw new Error(`solve state: edge ${e.id} is not in the document`);

  // routes and the penalty: one routing, the canvas's (P9)
  const measure = opts.measure ?? 'full';
  const evaluation = measure === 'full' ? evaluateDoc(doc, { dir: graph.direction, graph, routes: opts.routes }) : null;
  const all: Record<string, Vec[]> = evaluation ? evaluation.routes : measure === 'routes'
    ? opts.routes ?? routedPolylines(Object.values(doc.edges), doc.nodes, Object.values(doc.nodes).filter((d) => !d.hidden), true)
    : opts.routes ?? {};
  const routes = new Map<EdgeIx, Vec[]>();
  const failed = new Set<EdgeIx>();
  const crossings = new CrossingIndex();
  // border rides are measured against every frame, as the objective measures them
  const frames = Object.values(doc.nodes).filter((d) => d.kind === 'group');
  const overlaps = new OverlapIndex({ frames: frames.map((f) => ({ x: f.x, y: f.y, w: f.w, h: f.h })) });
  for (const e of graph.edges) {
    const pts = all[e.id] ?? [];
    routes.set(e.index, pts);
    if (pts.length < 2) failed.add(e.index);
    crossings.insert(e.id, pts, { from: e.from, to: e.to });
    const de = doc.edges[e.id];
    overlaps.insert(e.id, pts, { from: e.from, to: e.to, label: de.label, styleKey: de.styleKey, strokeStyle: de.style?.strokeStyle });
  }
  const framesOutside = frames.filter((f) => !graph.nodeIndex.has(f.id)).map((f) => ({ x: f.x, y: f.y, w: f.w, h: f.h }));
  const routing: RoutingState = { routes, failed, crossings, overlaps, framesOutside, congestion: new Float64Array(0) };

  // labels where the canvas plans them, measured as `measureRouted` measures them
  const docEdges = Object.values(doc.edges);
  const spots = planLabels({ edges: docEdges, nodes: doc.nodes, points: (e) => all[e.id] ?? [], metrics: () => DEFAULT_METRICS, theme: doc.theme });
  const labels: LabelState = { chips: new Map(), index: new LabelIndex(), outside: { chips: [], nodes: [], routes: [] } };
  for (const de of docEdges) {
    const spot = spots[de.id], pts = all[de.id] ?? [];
    if (de.hidden || !de.label || !spot || pts.length < 2) continue;
    const r = edgeLabelChipRect(pts, spot.t, de.label, DEFAULT_METRICS.fs, DEFAULT_METRICS.weight, spot);
    const lifted = Math.abs(spot.dx) > 0.5 || Math.abs(spot.dy) > 0.5;
    const i = graph.edgeIndex.get(de.id);
    if (i !== undefined) labels.chips.set(i, { x: r.x, y: r.y, w: r.w, h: r.h, lifted, spot });
    else labels.outside.chips.push({ id: de.id, rect: { x: r.x, y: r.y, w: r.w, h: r.h }, from: de.from.node, to: de.to.node, lifted });
  }
  // what a chip may land on (as `measureRouted`: no hidden shape, no frame) and run under
  for (const d of Object.values(doc.nodes)) {
    if (!solidForLabels(d.kind, !!d.hidden) || graph.nodeIndex.has(d.id)) continue;
    labels.outside.nodes.push({ id: d.id, rect: { x: d.x, y: d.y, w: d.w, h: d.h } });
  }
  for (const [id, pts] of Object.entries(all)) if (!graph.edgeIndex.has(id)) labels.outside.routes.push({ id, points: pts });
  fillLabelIndex(labels.index, graph, placement, routes, labels);

  const box = contentBox(doc.nodes, all);
  // what the page reads from elements the IR does not hold
  let outside: PageState['outside'] = null;
  const grow = (x0: number, y0: number, x1: number, y1: number): void => {
    const o = outside;
    outside = o ? { x0: Math.min(o.x0, x0), y0: Math.min(o.y0, y0), x1: Math.max(o.x1, x1), y1: Math.max(o.y1, y1) } : { x0, y0, x1, y1 };
  };
  for (const d of Object.values(doc.nodes)) if (!d.hidden && !graph.nodeIndex.has(d.id)) grow(d.x, d.y, d.x + d.w, d.y + d.h);
  for (const [id, pts] of Object.entries(all)) if (!graph.edgeIndex.has(id)) for (const q of pts) grow(q.x, q.y, q.x, q.y);
  const page: PageState = { box, aspect: box.w / Math.max(1, box.h), sheet: { w: doc.width, h: doc.height }, outside };

  // every IR element's origin, then the step that placed it: read back from this document
  const trace = emptyTrace();
  seedProvenance(trace, graph, STEP_STATE_DOC);

  return {
    graph, analysis: opts.analysis ?? analyzeSemantics(graph),
    structure: structureOf(graph, placement), placement, ports: portsOf(graph, doc.edges),
    routing, labels, page, penalty: evaluation ? evaluation.penalty : unmeasuredPenalty(graph.edges.length),
    dirty: emptyDirty(), trace,
    budget: { steps: Infinity, ms: Infinity, used: { steps: 0, ms: 0 } },
  };
}
