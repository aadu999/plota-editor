/**
 * Plain-text find in diagram. Deliberately independent of the AI module —
 * substring matching with a small ranking heuristic so the closest match to
 * what the user typed comes first.
 */
import type { Doc, ID } from '../engine/types';

export interface FindHit {
  kind: 'node' | 'edge';
  id: ID;
  /** which field matched */
  field: 'text' | 'body' | 'label';
  /** the field's full text, for the result readout */
  value: string;
  /** index of the match inside `value` */
  index: number;
  score: number;
}

const FIELD_WEIGHT: Record<FindHit['field'], number> = { text: 300, body: 120, label: 200 };

/** Higher is better. Whole-word and prefix matches outrank mid-word ones. */
export function scoreMatch(value: string, index: number, qlen: number, field: FindHit['field']): number {
  const before = index === 0 ? '' : value[index - 1];
  const after = value[index + qlen] ?? '';
  const startsField = index === 0;
  const wordStart = startsField || /[^A-Za-z0-9]/.test(before);
  const wordEnd = after === '' || /[^A-Za-z0-9]/.test(after);
  let s = FIELD_WEIGHT[field];
  if (startsField) s += 120;
  if (wordStart) s += 60;
  if (wordEnd) s += 25;
  if (qlen === value.length) s += 80;             // exact field match
  s -= Math.min(60, index * 1.5);                 // earlier is better
  s -= Math.min(40, value.length * 0.08);         // shorter field is a tighter hit
  return s;
}

/**
 * Every node/edge whose text contains `query` (case-insensitive), best first.
 * Ties fall back to the document paint order so stepping through hits is
 * stable across renders.
 */
export function findMatches(doc: Pick<Doc, 'nodes' | 'edges' | 'order'>, query: string): FindHit[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const order = new Map<ID, number>();
  (doc.order ?? []).forEach((id, i) => order.set(id, i));
  const rank = (id: ID): number => order.get(id) ?? 1e6;
  const hits: FindHit[] = [];

  const push = (kind: FindHit['kind'], id: ID, field: FindHit['field'], value: string | undefined) => {
    if (!value) return;
    const index = value.toLowerCase().indexOf(q);
    if (index < 0) return;
    hits.push({ kind, id, field, value, index, score: scoreMatch(value, index, q.length, field) });
  };

  for (const n of Object.values(doc.nodes)) {
    if (n.hidden) continue;
    push('node', n.id, 'text', n.text);
    push('node', n.id, 'body', n.body);
  }
  for (const e of Object.values(doc.edges)) {
    if (e.hidden) continue;
    push('edge', e.id, 'label', e.label);
  }

  // one hit per object — keep its strongest field
  const best = new Map<ID, FindHit>();
  for (const h of hits) {
    const cur = best.get(h.id);
    if (!cur || h.score > cur.score) best.set(h.id, h);
  }

  return [...best.values()].sort((a, b) =>
    b.score - a.score || rank(a.id) - rank(b.id) || a.id.localeCompare(b.id));
}

/** Wrap-around step through a hit list. */
export function stepHit(count: number, current: number, dir: 1 | -1): number {
  if (count <= 0) return -1;
  if (current < 0) return dir > 0 ? 0 : count - 1;
  return (current + dir + count) % count;
}

/** Short "3 of 12" style readout. */
export function matchLabel(count: number, current: number): string {
  if (!count) return 'No results';
  return `${current + 1} of ${count}`;
}
