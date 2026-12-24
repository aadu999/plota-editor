/**
 * Adapters into the semantic graph IR: from the Mermaid reader's flow IR
 * (`FlowGraphIR`, what `docOfFlowIR` lays out today) and from a `Doc` (what
 * Tidy Up and the canvas engine lay out, through `graphOfDoc`).
 *
 * Both are pure and keep every connector: parallel edges and self-loops
 * included, ids stable. The flow adapter names edges exactly as `docOfFlowIR`
 * does (`e_<from>_<to>_<i>`), so an edge of the IR and the connector the
 * import draws for it share an id — which is what lets the objective count a
 * lost edge (`objective/`).
 */
import type { Doc } from '../../../engine/types.ts';
import { regularSizes, sizeOf, type FlowGraphIR } from '../../../io/mermaidFlowchart.ts';
import { graphOfDoc, type GraphOptions } from '../../graph.ts';
import { buildSemanticGraph, type RawEdge, type RawNode } from './build.ts';
import type { EdgeImportance, FlowDirection, SemanticGraph } from './types.ts';

const DIRECTIONS: Record<string, FlowDirection> = {
  TB: 'down', TD: 'down', BT: 'up', LR: 'right', RL: 'left',
  down: 'down', up: 'up', right: 'right', left: 'left',
};

/** A Mermaid direction word (or a layout direction) → `FlowDirection`; `down` by default, as the reader does. */
export const flowDirection = (dir?: string | null): FlowDirection =>
  DIRECTIONS[(dir ?? 'TD').trim()] ?? DIRECTIONS[(dir ?? 'TD').trim().toUpperCase()] ?? 'down';

/**
 * `FlowGraphIR` → `SemanticGraph`. Leaf sizes are the boxes the reader gives
 * them (`sizeOf`, then one size per kind family, `regularSizes`), so the IR
 * sees the same boxes the layout does. Subgraphs become container nodes
 * after the shapes, in declaration order. An edge whose end the reader never
 * declared is skipped, as `docOfFlowIR` skips it.
 */
export function semanticGraphOfFlow(ir: FlowGraphIR, dir?: string): SemanticGraph {
  const box = new Map<string, { w: number; h: number }>();
  for (const n of ir.nodes.values()) box.set(n.id, sizeOf(n));
  regularSizes(ir, box);
  const nodes: RawNode[] = [];
  for (const n of ir.nodes.values()) {
    if (ir.groups.has(n.id)) continue; // a subgraph id used as a shape: the frame is what is drawn
    const b = box.get(n.id)!;
    nodes.push({
      id: n.id, kind: n.kind, label: n.label, w: b.w, h: b.h,
      parent: n.parent && ir.groups.has(n.parent) ? n.parent : null,
    });
  }
  for (const g of ir.groups.values()) {
    nodes.push({ id: g.id, kind: 'group', label: g.title, parent: g.parent && ir.groups.has(g.parent) ? g.parent : null, container: true });
  }
  const known = new Set(nodes.map((n) => n.id));
  const edges: RawEdge[] = [];
  ir.edges.forEach((e, i) => {
    if (!known.has(e.from) || !known.has(e.to)) return;
    const importance: EdgeImportance = e.thick ? 'primary' : e.dashed || e.headless ? 'secondary' : 'normal';
    edges.push({
      id: `e_${e.from}_${e.to}_${i}`, from: e.from, to: e.to, label: e.label ?? null,
      bidirectional: !!e.bidirectional, importance, styleKey: e.styleKey ?? null,
    });
  });
  return buildSemanticGraph(nodes, edges, flowDirection(dir), 'flow');
}

/**
 * `Doc` → `SemanticGraph`. The shapes that take part are exactly those
 * `graphOfDoc` lets the layout engine see (no hidden shapes, lifelines or
 * decoration; inferred containment adopted), with their parents as it
 * resolves them. The edges are read from the document itself: `graphOfDoc`
 * drops self-loops, and the IR keeps them. Hidden connectors and connectors
 * with a free end are not part of the graph.
 */
export function semanticGraphOfDoc(doc: Doc, dir?: string, opts: GraphOptions = {}): SemanticGraph {
  const lg = graphOfDoc(doc, opts);
  const nodes: RawNode[] = lg.nodes.map((n) => ({
    id: n.id, kind: n.kind ?? 'process', label: doc.nodes[n.id]?.text ?? '',
    w: n.container ? 0 : n.w, h: n.container ? 0 : n.h,
    parent: n.parent ?? null, container: !!n.container, locked: !!n.locked,
  }));
  const ids = new Set(nodes.map((n) => n.id));
  const edges: RawEdge[] = [];
  for (const e of Object.values(doc.edges)) {
    if (e.hidden) continue;
    const a = e.from.node, b = e.to.node;
    if (!a || !b || !ids.has(a) || !ids.has(b)) continue;
    const dashed = e.style?.strokeStyle === 'dashed' || e.style?.strokeStyle === 'dotted';
    const thick = (e.style?.strokeWidth ?? 0) >= 3;
    edges.push({
      id: e.id, from: a, to: b, label: e.label ?? null,
      bidirectional: !!e.style?.start && e.style.start !== 'none',
      importance: thick ? 'primary' : dashed || e.style?.end === 'none' ? 'secondary' : 'normal',
      styleKey: e.styleKey ?? null,
    });
  }
  return buildSemanticGraph(nodes, edges, flowDirection(dir ?? declaredDirection(doc)), 'doc');
}

/**
 * The direction a document declares: the Mermaid reader's `meta.direction`
 * (`LR`, …) or the DSL's `meta.dslDirection` (`right`, …); null when neither.
 */
export function declaredDirection(doc: Doc): string | null {
  const meta = doc.meta as Record<string, unknown> | undefined;
  const d = meta?.direction ?? meta?.dslDirection;
  return typeof d === 'string' ? d : null;
}
