/**
 * `SolveState` → `Doc` (A0 PR 1.3): write the state's geometry onto a
 * document — every IR shape's box, every IR connector end's pinned face, the
 * page size. Everything else (text, style, meta, and the elements the
 * semantic graph does not hold: hidden shapes, lifelines, free-ended
 * messages) is taken from `base` unchanged; the state does not own it.
 *
 * Pure: `base` is not mutated, and the document returned shares no node or
 * edge object with it. Key order is kept (a value is replaced in place), so
 * `emitDoc(buildSolveState(g, doc), doc)` serialises byte for byte as `doc`
 * does — the round trip `tests/compilerState.test.mjs` pins.
 */
import type { DEdge, DNode, Doc, EdgeEnd } from '../../../engine/types.ts';
import { endKey } from '../state/build.ts';
import { provenanceOf, STEP_EMIT_DOC } from '../state/trace.ts';
import type { SolveState } from '../state/types.ts';

function endOf(s: SolveState, e: number, which: 'from' | 'to', base: EdgeEnd): EdgeEnd {
  const out: EdgeEnd = { ...base };
  const a = s.ports.ends.get(endKey(e, which));
  if (!a) { delete out.port; delete out.soft; return out; }
  out.port = a.side ?? a.face;
  if (a.soft) out.soft = true; else delete out.soft;
  return out;
}

export function emitDoc(s: SolveState, base: Doc): Doc {
  const g = s.graph, p = s.placement;
  const nodes: Record<string, DNode> = {};
  for (const [id, n] of Object.entries(base.nodes)) {
    const i = g.nodeIndex.get(id);
    nodes[id] = i === undefined ? { ...n } : { ...n, x: p.x[i], y: p.y[i], w: p.w[i], h: p.h[i] };
  }
  const edges: Record<string, DEdge> = {};
  for (const [id, e] of Object.entries(base.edges)) {
    const i = g.edgeIndex.get(id);
    edges[id] = i === undefined ? { ...e } : { ...e, from: endOf(s, i, 'from', e.from), to: endOf(s, i, 'to', e.to) };
  }
  return { ...base, width: s.page.sheet.w, height: s.page.sheet.h, nodes, edges };
}

/**
 * The provenance of every element `emitDoc(s, base)` writes (PR 1.4): each IR
 * shape and connector's chain ending in `emit:doc`, and the passthrough
 * reason of each element the state does not own.
 */
export function emitDocProvenance(s: SolveState, base: Doc): Map<string, string[]> {
  return provenanceOf(s.trace, s.graph, base, STEP_EMIT_DOC);
}
