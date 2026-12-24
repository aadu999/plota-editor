/**
 * Crow's-foot relationship notation.
 *
 * The five cardinality heads already exist as arrow heads (`arrowheads.ts`),
 * and both the canvas (`MarkerDefs`) and the exporters draw them. What was
 * missing was a way to *say* "this connector is one-to-many" in one action:
 * a relationship has two ends, and setting them one at a time from the
 * connector command list is neither discoverable nor symmetric.
 *
 * Pure data plus small store helpers; the panel and the commands share both.
 */
import type { ArrowHead, DEdge, Doc } from '../engine/types.ts';
import type { StencilArrowHead } from './drawio.ts';
import { isErdEntityKind } from './erd.ts';

export interface Cardinality {
  id: string;
  /** short label, as an ERD reader would write it */
  label: string;
  hint: string;
  /** head at the `from` end */
  start: StencilArrowHead;
  /** head at the `to` end */
  end: StencilArrowHead;
}

export const CARDINALITIES: Cardinality[] = [
  { id: '1-1', label: '1:1', hint: 'exactly one to exactly one', start: 'crowOne', end: 'crowOne' },
  { id: '1-n', label: '1:N', hint: 'one to many', start: 'crowOne', end: 'crowMany' },
  { id: 'n-m', label: 'N:M', hint: 'many to many', start: 'crowMany', end: 'crowMany' },
  { id: '0-1', label: '0..1', hint: 'one to zero or one (optional)', start: 'crowOne', end: 'crowZeroOne' },
  { id: '0-n', label: '0..N', hint: 'one to zero or many (optional)', start: 'crowOne', end: 'crowZeroMany' },
  { id: '1-1n', label: '1:1..N', hint: 'one to one or many', start: 'crowOne', end: 'crowOneMany' },
];

export const cardinalityById = (id: string): Cardinality | undefined =>
  CARDINALITIES.find((c) => c.id === id);

/** The preset an edge currently matches, if any. */
export function cardinalityOf(e: Pick<DEdge, 'style'> | undefined): Cardinality | undefined {
  const s = e?.style;
  if (!s) return undefined;
  return CARDINALITIES.find((c) => c.start === s.start && c.end === s.end);
}

/** Style patch for one preset, keeping the rest of the edge style. */
export function cardinalityPatch(
  cur: DEdge['style'] | undefined, c: Cardinality, swap = false,
): NonNullable<DEdge['style']> {
  return {
    ...(cur ?? {}),
    start: (swap ? c.end : c.start) as ArrowHead,
    end: (swap ? c.start : c.end) as ArrowHead,
  };
}

/** True when both ends of the connector land on ERD entities. */
export function isEntityRelationship(doc: Doc, e: DEdge | undefined): boolean {
  if (!e) return false;
  const a = e.from.node ? doc.nodes[e.from.node] : undefined;
  const b = e.to.node ? doc.nodes[e.to.node] : undefined;
  return isErdEntityKind(a?.kind) && isErdEntityKind(b?.kind);
}
