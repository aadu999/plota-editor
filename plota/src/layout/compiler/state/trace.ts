/**
 * The compilation trace and element provenance (A0 PR 1.4; WP-12 and WP-14,
 * minimal). Two things are recorded, neither on the import path:
 *
 *  - **moves** (`Trace.entries`): what the search tried and kept — empty until
 *    the move framework (Phase 6) makes any;
 *  - **provenance** (`Trace.provenance`): for each element, the chain of keys
 *    that produced it, oldest first. The first key names its origin in the
 *    semantic graph — `ir:node:<index>` or `ir:edge:<index>` — so every
 *    emitted shape and connector maps back to an IR element by index, not
 *    only by a shared id; then one key per step that placed it
 *    (`state:doc` read back from a finished document, `emit:doc`,
 *    `emit:scene`, later a move's key). An element the semantic graph does
 *    not hold is `passthrough:<reason>` — it is drawn as the document has it.
 *
 * A side table keyed by id, as WP-12 asks ("not on the node objects, so the
 * hot path stays lean"), and no clock anywhere: the same build gives the same
 * trace, byte for byte (`traceJSON`).
 */
import type { DEdge, DNode, Doc } from '../../../engine/types.ts';
import type { SemanticGraph } from '../ir/types.ts';
import type { Trace } from './types.ts';

export const irNodeKey = (index: number): string => `ir:node:${index}`;
export const irEdgeKey = (index: number): string => `ir:edge:${index}`;
/** The state was read back from a finished document (PR 1.3). */
export const STEP_STATE_DOC = 'state:doc';
export const STEP_EMIT_DOC = 'emit:doc';
export const STEP_EMIT_SCENE = 'emit:scene';

/** Kinds `graphOfDoc` never lays out (its `SKIP_KINDS` and decoration): why such a shape is passed through. */
export function passthroughNode(n: DNode): string {
  return n.hidden ? 'passthrough:hidden' : `passthrough:kind:${n.kind}`;
}
export function passthroughEdge(e: DEdge, g: SemanticGraph): string {
  if (e.hidden) return 'passthrough:hidden';
  if (!e.from.node || !e.to.node) return 'passthrough:free-end';
  const off = !g.nodeIndex.has(e.from.node) ? e.from.node : e.to.node;
  return `passthrough:end:${off}`;
}

/** Record the IR origin of every node and edge of `g`, then `step`. */
export function seedProvenance(trace: Trace, g: SemanticGraph, step: string): void {
  for (const v of g.nodes) trace.provenance.set(v.id, [irNodeKey(v.index), step]);
  for (const e of g.edges) trace.provenance.set(e.id, [irEdgeKey(e.index), step]);
}

/**
 * The provenance of every element of `doc` as an emitter writes it: an IR
 * element's chain with `step` appended, anything else its passthrough reason.
 * The trace itself is not changed, so emitting twice gives the same answer.
 */
export function provenanceOf(trace: Trace, g: SemanticGraph, doc: Doc, step: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [id, n] of Object.entries(doc.nodes)) {
    out.set(id, g.nodeIndex.has(id) ? [...(trace.provenance.get(id) ?? [irNodeKey(g.nodeIndex.get(id)!)]), step] : [passthroughNode(n)]);
  }
  for (const [id, e] of Object.entries(doc.edges)) {
    out.set(id, g.edgeIndex.has(id) ? [...(trace.provenance.get(id) ?? [irEdgeKey(g.edgeIndex.get(id)!)]), step] : [passthroughEdge(e, g)]);
  }
  return out;
}

/** The IR element an emitted element came from, or null for a passthrough. */
export function irOrigin(chain: readonly string[] | undefined): { kind: 'node' | 'edge'; index: number } | null {
  const m = /^ir:(node|edge):(\d+)$/.exec(chain?.[0] ?? '');
  return m ? { kind: m[1] as 'node' | 'edge', index: Number(m[2]) } : null;
}

/** The trace as JSON with a fixed key order: provenance sorted by element id. */
export function traceJSON(trace: Trace, provenance: ReadonlyMap<string, string[]> = trace.provenance): string {
  const ids = [...provenance.keys()].sort();
  return JSON.stringify({ entries: trace.entries, provenance: ids.map((id) => [id, provenance.get(id)]) });
}
