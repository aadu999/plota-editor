/**
 * Building and checking a `SemanticGraph`. Every adapter goes through
 * `buildSemanticGraph`, so indices, parallel-edge numbering and the
 * invariants in `types.ts` are established in one place.
 */
import type {
  EdgeImportance, FlowDirection, NodeRole, SemanticEdge, SemanticGraph, SemanticNode,
} from './types.ts';

/** Shape kind → role. Unlisted kinds are `other`; a kind that holds children is a `container`. */
const ROLE: Record<string, NodeRole> = {
  start: 'terminal', end: 'terminal', stop: 'terminal', doubleCircle: 'terminal', smallCircle: 'terminal',
  decision: 'decision',
  process: 'process', rect: 'process', subroutine: 'process', gate: 'process', trapezoid: 'process',
  trapezoidAlt: 'process', delay: 'process', loopLimit: 'process', dividedProcess: 'process',
  linedProcess: 'process', stackedProcess: 'process', taggedProcess: 'process', card: 'process',
  component: 'process', ellipse: 'process', cloud: 'process', collate: 'process', summary: 'process',
  junction: 'process', forkBar: 'process', manualInput: 'data',
  data: 'data', document: 'data', display: 'data', stackedDocument: 'data', taggedDocument: 'data',
  linedDocument: 'data', paperTape: 'data', manualFile: 'data', comLink: 'data',
  store: 'store', database: 'store', queue: 'store', storedData: 'store', internalStorage: 'store',
  directAccess: 'store', diskStorage: 'store',
  note: 'note', braceL: 'note', braceR: 'note', braces: 'note', text: 'note',
  actor: 'actor', person: 'actor',
  group: 'container', lane: 'container', plane: 'container', fragment: 'container',
};

export const roleOf = (kind: string, container = false): NodeRole =>
  container ? 'container' : ROLE[kind] ?? 'other';

export interface RawNode {
  id: string; kind: string; label?: string; w?: number; h?: number;
  parent?: string | null; container?: boolean; locked?: boolean;
}
export interface RawEdge {
  id: string; from: string; to: string; label?: string | null;
  bidirectional?: boolean; importance?: EdgeImportance; styleKey?: string | null;
}

/**
 * Normalise raw nodes and edges, in source order, into a `SemanticGraph`.
 * Throws on a duplicate id, an edge end that is not a node, or a parent that
 * is not a node — an adapter that produces one has lost something, and
 * silently dropping it is the failure mode the IR exists to prevent.
 */
export function buildSemanticGraph(
  rawNodes: readonly RawNode[], rawEdges: readonly RawEdge[], direction: FlowDirection,
  source: SemanticGraph['source'],
): SemanticGraph {
  const nodeIndex = new Map<string, number>();
  const parentIds = new Set<string>();
  for (const n of rawNodes) if (n.parent) parentIds.add(n.parent);
  const nodes: SemanticNode[] = rawNodes.map((n, i) => {
    if (nodeIndex.has(n.id)) throw new Error(`semantic graph: duplicate node ${n.id}`);
    nodeIndex.set(n.id, i);
    const container = !!n.container || parentIds.has(n.id);
    return {
      id: n.id, index: i, role: roleOf(n.kind, container), kind: n.kind, label: n.label ?? '',
      w: n.w ?? 0, h: n.h ?? 0, parent: n.parent ?? null, container, locked: !!n.locked, order: i,
    };
  });
  for (const n of nodes) {
    if (n.parent !== null && !nodeIndex.has(n.parent)) throw new Error(`semantic graph: ${n.id} has unknown parent ${n.parent}`);
  }
  const edgeIndex = new Map<string, number>();
  const pairCount = new Map<string, number>();
  const key = (a: string, b: string): string => `${a}\u0000${b}`;
  for (const e of rawEdges) pairCount.set(key(e.from, e.to), (pairCount.get(key(e.from, e.to)) ?? 0) + 1);
  const pairSeen = new Map<string, number>();
  const edges: SemanticEdge[] = rawEdges.map((e, i) => {
    if (edgeIndex.has(e.id)) throw new Error(`semantic graph: duplicate edge ${e.id}`);
    if (!nodeIndex.has(e.from) || !nodeIndex.has(e.to)) throw new Error(`semantic graph: edge ${e.id} has an unknown end`);
    edgeIndex.set(e.id, i);
    const k = key(e.from, e.to);
    const seen = pairSeen.get(k) ?? 0;
    pairSeen.set(k, seen + 1);
    return {
      id: e.id, index: i, from: e.from, to: e.to, label: e.label ? e.label : null, order: i,
      bidirectional: !!e.bidirectional, selfLoop: e.from === e.to,
      parallelIndex: seen, parallelCount: pairCount.get(k)!,
      importance: e.importance ?? 'normal', styleKey: e.styleKey ?? null,
    };
  });
  const g: SemanticGraph = { direction, nodes, edges, nodeIndex, edgeIndex, source };
  const bad = validateSemanticGraph(g);
  if (bad.length) throw new Error(`semantic graph: ${bad[0]}`);
  return g;
}

/** Every invariant of `types.ts`; returns the violations (empty when sound). */
export function validateSemanticGraph(g: SemanticGraph): string[] {
  const out: string[] = [];
  g.nodes.forEach((n, i) => {
    if (n.index !== i) out.push(`node ${n.id} index ${n.index} ≠ ${i}`);
    if (g.nodeIndex.get(n.id) !== i) out.push(`node ${n.id} not indexed`);
    if (n.parent !== null && !g.nodeIndex.has(n.parent)) out.push(`node ${n.id} parent missing`);
  });
  // no containment cycle
  for (const n of g.nodes) {
    const seen = new Set<string>();
    let c: string | null = n.id;
    while (c !== null) {
      if (seen.has(c)) { out.push(`containment cycle at ${n.id}`); break; }
      seen.add(c);
      c = g.nodes[g.nodeIndex.get(c)!]?.parent ?? null;
    }
  }
  g.edges.forEach((e, i) => {
    if (e.index !== i) out.push(`edge ${e.id} index ${e.index} ≠ ${i}`);
    if (g.edgeIndex.get(e.id) !== i) out.push(`edge ${e.id} not indexed`);
    if (!g.nodeIndex.has(e.from) || !g.nodeIndex.has(e.to)) out.push(`edge ${e.id} end missing`);
    if (e.selfLoop !== (e.from === e.to)) out.push(`edge ${e.id} selfLoop flag wrong`);
    if (e.parallelIndex >= e.parallelCount) out.push(`edge ${e.id} parallel numbering wrong`);
  });
  return out;
}
