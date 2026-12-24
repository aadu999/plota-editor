/**
 * The review of a document, measured once per document object and direction
 * (A0 PR 7.2): the constructor's judges ask about the same drawing more than
 * once (a fold's strip, the constructors' verdict), and the guards' counts
 * and the review share one routing. A document is never mutated after it is
 * judged.
 */
import type { Doc, Vec } from '../../../engine/types.ts';
import { routedPolylines } from '../../../routing/render.ts';
import { adjacentCrossings, geometryOfRoutes } from '../../routedMetrics.ts';
import { evaluateDoc, type Evaluation } from './evaluate.ts';

const routed = new WeakMap<Doc, Record<string, Vec[]>>();
/** Every connector's route as the canvas draws it (the call `evaluateDoc` makes), once per document. */
function routesOf(d: Doc): Record<string, Vec[]> {
  let r = routed.get(d);
  if (!r) routed.set(d, (r = routedPolylines(Object.values(d.edges), d.nodes, Object.values(d.nodes).filter((n) => !n.hidden), true)));
  return r;
}

const reviewed = new WeakMap<Doc, Map<string, Evaluation>>();

export function evaluateOnce(d: Doc, dir?: string): Evaluation {
  let m = reviewed.get(d);
  if (!m) reviewed.set(d, (m = new Map()));
  let e = m.get(dir ?? '');
  if (!e) m.set(dir ?? '', (e = evaluateDoc(d, { dir, routes: routesOf(d) })));
  return e;
}

export interface RoutedCounts { crossings: number; hops: number; bends: number; length: number }
const counted = new WeakMap<Doc, RoutedCounts>();

/**
 * Routed crossings, hops, bends and length of a document, as `evaluateDoc` counts them (the routes
 * the canvas draws) — the guards' measures, without the review's detectors: a judge asks the review
 * only of a drawing these hold for (a proxy that filters, never one that decides: P9).
 */
export function routedCountsOnce(d: Doc): RoutedCounts {
  let c = counted.get(d);
  if (!c) {
    const edges = Object.values(d.edges).filter((e) => !e.hidden), routes = routesOf(d);
    const g = geometryOfRoutes(edges, d.nodes, routes);
    counted.set(d, (c = { crossings: g.crossings, hops: adjacentCrossings(edges, routes), bends: g.bends, length: g.length }));
  }
  return c;
}

/**
 * Record a review already made of `d` (A0 PR 7.7): the composition optimizer's verifier reviews
 * the drawing it was given and the one it ships, and the constructors' judge (`production.ts`) asks
 * the same of the same document next. Only an evaluation equal to `evaluateOnce(d, dir)` may be
 * recorded: made on the routes `routedPolylines` draws for `d`, with nothing lost (a `graph` given
 * to `evaluateDoc` adds only `lostEdges`). The guards' counts are the review's own measures.
 */
export function seedEvaluation(d: Doc, dir: string | undefined, e: Evaluation): void {
  if (e.penalty.feasibility.lostEdges) return;
  if (!routed.has(d)) routed.set(d, e.routes);
  let m = reviewed.get(d);
  if (!m) reviewed.set(d, (m = new Map()));
  if (!m.has(dir ?? '')) m.set(dir ?? '', e);
  if (!counted.has(d)) {
    const x = e.measures;
    counted.set(d, { crossings: x.crossings, hops: x.hops, bends: x.bends, length: x.length });
  }
}
