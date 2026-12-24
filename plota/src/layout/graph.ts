/**
 * The adapter between the editor's `Doc` and the layout engine's plain model.
 *
 * This is the only file in `src/layout` that knows what a `Doc` is. Everything
 * else takes a `LayoutGraph` and gives back placements, which is what keeps the
 * algorithms unit-testable and lets the same engine serve the canvas, the AI
 * `auto_layout` op and the MCP server.
 */
import { CONTAINER_KINDS } from '../engine/transform.ts';
import type { Doc, DNode, ID, ShapeKind } from '../engine/types.ts';
import { runLayout } from './engine.ts';
import { measure } from './metrics.ts';
import { REFUSAL, detectStructure, sequenceTidy } from './structured.ts';
import type { StructureKind, StructuredPlan } from './structured.ts';
import type {
  LayoutEdge, LayoutGraph, LayoutNode, LayoutOptions, LayoutResult, QualityMetrics,
} from './types.ts';
import { DEFAULT_OPTIONS, DEFAULT_SPACING } from './types.ts';

const CONTAINER_SET = new Set<string>(CONTAINER_KINDS);

/**
 * Shapes that are drawn *by* the layout rather than placed in it: a lifeline is
 * owned by its actor, an activation by its lifeline, and decorative text and
 * images have no place in a flow. Containers are kept, because the engine lays
 * their contents out and resizes them.
 */
export const SKIP_KINDS = new Set<ShapeKind>(['lifeline', 'activation']);

export interface GraphOptions {
  /** only these node ids (plus their descendants) take part */
  only?: ID[];
  /** keep decorative shapes (text, notes, images) in the layout */
  includeDecoration?: boolean;
  /**
   * Treat a big shape that visually encloses several smaller ones as their
   * container, even when the document never grouped them (default: on).
   *
   * Diagrams are routinely drawn this way: a panel, a VPC box or a BPMN pool
   * is dropped on the canvas and shapes are dragged on top of it, with no
   * parent link anywhere. Without this the engine would treat the panel as one
   * more shape to place and would happily slide it out from under its own
   * contents.
   */
  inferContainers?: boolean;
}

/**
 * Adopt geometric containment as real containment.
 *
 * A shape becomes a container when it fully encloses at least two parentless
 * shapes and is at least three times their area; each enclosed shape is
 * adopted by the *smallest* frame that encloses it, so nested panels nest.
 */
export function inferContainment(nodes: LayoutNode[]): number {
  const free = nodes.filter((n) => !n.parent);
  // A frame the document already gives members to says who is in it: a parentless
  // shape lying on it is a shape drawn over a frame it is not in (a builder's grid,
  // a hand drag), not a member. Adopting it made Tidy lay it out inside the frame for
  // good — the C4 boundary drawn over "Users" and "Stripe" (`tests/frameCover.test.mjs`).
  const declared = new Set(nodes.filter((n) => n.parent).map((n) => n.parent!));
  const encloses = (outer: LayoutNode, inner: LayoutNode): boolean =>
    outer !== inner && !declared.has(outer.id) &&
    outer.w * outer.h >= inner.w * inner.h * 3 &&
    inner.x >= outer.x - 2 && inner.y >= outer.y - 2 &&
    inner.x + inner.w <= outer.x + outer.w + 2 &&
    inner.y + inner.h <= outer.y + outer.h + 2;

  const picked = new Map<string, LayoutNode>();
  for (const inner of free) {
    let best: LayoutNode | null = null;
    for (const outer of free) {
      if (!encloses(outer, inner)) continue;
      if (!best || outer.w * outer.h < best.w * best.h) best = outer;
    }
    if (best) picked.set(inner.id, best);
  }
  const tally = new Map<string, number>();
  for (const [, outer] of picked) tally.set(outer.id, (tally.get(outer.id) ?? 0) + 1);

  let adopted = 0;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  for (const [innerId, outer] of picked) {
    if ((tally.get(outer.id) ?? 0) < 2) continue;
    const inner = byId.get(innerId)!;
    inner.parent = outer.id;
    outer.container = true;
    adopted++;
  }
  return adopted;
}

const isLayoutable = (n: DNode, opts: GraphOptions): boolean => {
  if (n.hidden) return false;
  if (SKIP_KINDS.has(n.kind)) return false;
  if (!opts.includeDecoration && (n.kind === 'text' || n.kind === 'image')) return false;
  return true;
};

/** `Doc` -> the engine's model. Ids are preserved, so the result maps straight back. */
export function graphOfDoc(doc: Doc, opts: GraphOptions = {}): LayoutGraph {
  const all = Object.values(doc.nodes).filter((n) => isLayoutable(n, opts));

  let keep = all;
  if (opts.only?.length) {
    const wanted = new Set<ID>(opts.only);
    // a selected container brings its subtree with it
    let grew = true;
    while (grew) {
      grew = false;
      for (const n of all) {
        if (!wanted.has(n.id) && n.parent && wanted.has(n.parent)) { wanted.add(n.id); grew = true; }
      }
    }
    keep = all.filter((n) => wanted.has(n.id));
  }
  const ids = new Set(keep.map((n) => n.id));

  const nodes: LayoutNode[] = keep.map((n) => ({
    id: n.id,
    x: n.x,
    y: n.y,
    w: n.w,
    h: n.h,
    parent: n.parent && ids.has(n.parent) ? n.parent : null,
    container: CONTAINER_SET.has(n.kind),
    locked: !!n.locked,
    kind: n.kind,
  }));

  /**
   * A shape that something else calls its parent *is* a container, whatever its
   * kind. `CONTAINER_KINDS` covers the four the editor lets you drop into, but
   * the figure kit and the stencil libraries have frames of their own
   * (`figPlane`, `figFlow`, `bpmnPool`, `umlPackage`) that hold children
   * through the same `parent` field. Missing that would leave the frame free to
   * slide out from under its own contents.
   */
  const byId = new Map(nodes.map((n) => [n.id, n]));
  for (const n of nodes) {
    if (!n.parent) continue;
    const parent = byId.get(n.parent);
    if (parent) parent.container = true;
  }

  if (opts.inferContainers !== false) inferContainment(nodes);

  const edges: LayoutEdge[] = [];
  for (const e of Object.values(doc.edges)) {
    if (e.hidden) continue;
    const a = e.from.node;
    const b = e.to.node;
    if (!a || !b || a === b || !ids.has(a) || !ids.has(b)) continue;
    edges.push({ id: e.id, from: a, to: b });
  }
  return { nodes, edges };
}

/** Positions keyed by id, the shape `ops.ts` wants for `auto_layout`. */
export function positionMap(result: LayoutResult): Map<ID, { x: number; y: number; w: number; h: number }> {
  const out = new Map<ID, { x: number; y: number; w: number; h: number }>();
  for (const p of result.positions) out.set(p.id, { x: p.x, y: p.y, w: p.w, h: p.h });
  return out;
}

/**
 * The page a document's layout has to fit on.
 *
 * A `Doc` always has one, so a run off a document is always page-aware; a
 * caller holding only a `LayoutGraph` can still pass `page` itself, and one
 * that passes nothing keeps the page-blind scoring.
 */
export const pageOf = (doc: Doc): { w: number; h: number } => ({
  w: Math.max(LAYOUT_SHEET.w, doc.width || 1200),
  h: Math.max(LAYOUT_SHEET.h, doc.height || 800),
});

/**
 * The least sheet a re-layout is judged on.
 *
 * An imported or compiled document's page is its drawing plus a margin (D7a):
 * a four-step `flowchart LR` chain comes out on a 648 × 154 page. Judged on
 * that, every re-layout that changes the drawing's shape hangs off the page
 * and is refused — an explicit `direction: 'down'` and the strip rescue
 * included — when the export page is only following the drawing, not
 * constraining it. The importer used to floor every page at 640 × 480, which
 * is what these runs were tuned against, so that is the floor here; a larger
 * page constrains exactly as it always did.
 */
export const LAYOUT_SHEET = { w: 640, h: 480 } as const;

/**
 * The result of a run a structured pass placed, or refused to place.
 *
 * `before` and `after` are both real measurements — of the drawing as it
 * stands, and of the same graph with the plan's boxes written into it — so a
 * caller's quality readout stays honest whichever branch produced the result.
 */
function structuredResult(
  doc: Doc, graph: LayoutGraph, options: LayoutOptions & GraphOptions,
  structure: StructureKind, plan: StructuredPlan | null, refusal: string | undefined,
): LayoutResult {
  const page = pageOf(doc);
  const before = measure({ ...graph, page });
  const moved = new Map((plan?.positions ?? []).map((p) => [p.id, p]));
  const after = plan && plan.moved
    ? measure({
      ...graph,
      nodes: graph.nodes.map((n) => { const p = moved.get(n.id); return p ? { ...n, ...p } : n; }),
      page,
    })
    : before;
  const spacing = { ...DEFAULT_SPACING, ...options.spacing };
  /**
   * A refusal still hands back a placement for every shape — the one it
   * already has. Callers treat an empty `positions` as "the engine declined,
   * fall back to something else" (`ai/copilotStore.ts` does exactly that, and
   * its fallback is the very layered guess this refusal exists to prevent), so
   * the identity is the only safe way to say "nothing should move".
   */
  const identity = graph.nodes.map((n) => ({ id: n.id, x: n.x, y: n.y, w: n.w, h: n.h }));
  return {
    positions: plan?.positions ?? identity,
    edges: plan?.edges,
    refusal,
    strategy: plan && plan.moved ? 'tidied' : 'unchanged',
    hints: {
      // the algorithm field is what routing reads for its rank axis; nothing
      // chose one here, so it echoes the request rather than inventing a claim
      algorithm: options.algorithm && options.algorithm !== 'auto' ? options.algorithm : 'layered',
      structure,
      direction: options.direction ?? DEFAULT_OPTIONS.direction,
      rankAxis: 'x',
      rank: {},
      order: {},
      spacing,
    },
    before,
    after,
    moved: plan?.moved ?? 0,
    drift: 0,
    violations: [],
    elapsedMs: 0,
  };
}

/**
 * The whole run, straight off a document.
 *
 * A document with a rigid structure never reaches the graph engine: see
 * `structured.ts` for why a sequence diagram and a figure page cannot survive
 * one. They are refused unless the caller asked for `structured: 'rebuild'`
 * and the structure has a tidy of its own.
 */
export function layoutDoc(doc: Doc, options: LayoutOptions & GraphOptions = {}): LayoutResult {
  const graph = graphOfDoc(doc, options);
  const structure = detectStructure(doc);
  if (structure) {
    const plan = structure === 'sequence' && options.structured === 'rebuild'
      ? sequenceTidy(doc, { ...DEFAULT_SPACING, ...options.spacing })
      : null;
    const refusal = plan ? plan.refusal : REFUSAL[structure];
    return structuredResult(doc, graph, options, structure, plan?.refusal ? null : plan, refusal);
  }
  return runLayout(graph, { page: pageOf(doc), ...options });
}

/** Score a document as it stands, with no layout run. */
export function measureDoc(doc: Doc, opts: GraphOptions = {}): QualityMetrics {
  return measure({ ...graphOfDoc(doc, opts), page: pageOf(doc) });
}

/**
 * Write a result into a document, in place. Locked shapes never move, and a
 * container is resized as well as moved, because its contents were repacked.
 *
 * Callers wrap this in one `mutate()` so the whole layout is a single undo step.
 */
export function applyLayoutTo(doc: Doc, result: LayoutResult): ID[] {
  const changed: ID[] = [];
  /**
   * A structured run has already decided what every lock means — a locked
   * actor pins its whole column, and the run is refused outright when the
   * spacing cannot honour that. Its lifelines and activations are `locked` for
   * a different reason: to stop the user dragging one away from the actor that
   * owns it. Skipping those here is what would leave them behind.
   */
  const structural = !!result.hints.structure;
  for (const p of result.positions) {
    const n = doc.nodes[p.id];
    if (!n || (n.locked && !structural)) continue;
    // only a container ever comes back with a different size: the engine
    // repacked its contents. Leaf placements always carry the node's own box.
    const resize = n.w !== p.w || n.h !== p.h;
    if (n.x === p.x && n.y === p.y && !resize) continue;
    n.x = p.x;
    n.y = p.y;
    if (resize) { n.w = p.w; n.h = p.h; }
    changed.push(p.id);
  }
  for (const g of result.edges ?? []) {
    const e = doc.edges[g.id];
    if (!e) continue;
    if (g.from) e.from = g.from;
    if (g.to) e.to = g.to;
    if (g.waypoints) e.waypoints = g.waypoints;
    changed.push(g.id);
  }
  return changed;
}
