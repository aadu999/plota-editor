/**
 * Deterministic ids for document elements.
 *
 * Layout, routing and the compiler break ties by id on purpose (a stable sort
 * needs *some* total order, and the id is the only field every element has).
 * When new shapes and connectors were named `n_` + `Math.random()`, that tie
 * break was a coin toss: the same document with the same edits laid out
 * differently from run to run, and now and then badly. The fix is to make the
 * name itself deterministic, not to hunt every comparator down.
 *
 * An id is minted *against the document it will live in*: `${prefix}_${k}`
 * where `k` is one past the largest number already used with that prefix,
 * skipping anything taken. So
 *
 *  - the same document plus the same edits mints the same ids, on every run
 *    and every machine (no clock, no randomness, no process-wide counter);
 *  - ids stay unique within the document whatever arrived in it — a saved
 *    file, a paste, a merge, an import, an undo — because the scan reads the
 *    document as it is now, not a counter that may have drifted from it;
 *  - "one past the largest" (rather than "lowest free") keeps a freshly
 *    deleted id from being handed straight to a different element.
 *
 * These ids are identities, not secrets: nothing in the app or the MCP server
 * relies on an element id being unguessable. Document / file / page ids are a
 * different matter — they key storage across documents — and keep their own
 * random minting (`uid('doc')` and friends).
 */
import type { DEdge, DNode, Doc, ID } from './types.ts';

/** The parts of a document that hold element ids. */
export type IdScope = Pick<Doc, 'nodes' | 'edges'> & Partial<Pick<Doc, 'layers' | 'notes'>>;

/** Every element id in use in `doc`: nodes, edges, layers and notes share one namespace. */
export function takenIds(doc: IdScope | null | undefined): Set<string> {
  const out = new Set<string>();
  if (!doc) return out;
  for (const k of Object.keys(doc.nodes ?? {})) out.add(k);
  for (const k of Object.keys(doc.edges ?? {})) out.add(k);
  for (const l of doc.layers ?? []) out.add(l.id);
  for (const n of doc.notes ?? []) out.add(n.id);
  return out;
}

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** One past the largest `${prefix}_${k}` in `taken`, or 1. */
function firstCandidate(prefix: string, taken: Iterable<string>): number {
  const re = new RegExp(`^${escape(prefix)}_(\\d{1,15})$`);
  let max = 0;
  for (const id of taken) {
    const m = re.exec(id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max + 1;
}

/** A minting function bound to one document (and anything else reserved). */
export type IdMinter = (prefix?: string) => ID;

/**
 * A minter for a run of new ids against one document.
 *
 * It snapshots the ids in use when created and remembers every id it hands
 * out, so a loop that mints many ids before inserting any (an importer, a
 * duplicate) never repeats itself. `reserve` adds ids that are about to arrive
 * from elsewhere (a merged-in block, a plan's explicit ids).
 */
export function idMinter(doc?: IdScope | null, reserve?: Iterable<string>): IdMinter & { taken: Set<string> } {
  const taken = takenIds(doc);
  if (reserve) for (const r of reserve) taken.add(r);
  const next = new Map<string, number>();
  const mint = ((prefix = 'n'): ID => {
    let k = next.get(prefix) ?? firstCandidate(prefix, taken);
    // `doc` is read live as well: ids inserted after the snapshot (a plan's
    // explicit ids, a step of the same import) must not be handed out again
    const used = (id: string): boolean => taken.has(id) || !!doc?.nodes?.[id] || !!doc?.edges?.[id]
      || !!doc?.layers?.some((l) => l.id === id) || !!doc?.notes?.some((x) => x.id === id);
    while (used(`${prefix}_${k}`)) k++;
    const id = `${prefix}_${k}`;
    taken.add(id);
    next.set(prefix, k + 1);
    return id;
  }) as IdMinter & { taken: Set<string> };
  mint.taken = taken;
  return mint;
}

/** One new id unique in `doc`. For a run of ids, use `idMinter`. */
export const mintId = (doc: IdScope | null | undefined, prefix = 'n'): ID => idMinter(doc)(prefix);

/**
 * Rename a block of elements built elsewhere (an import, a generated fragment,
 * anything numbered from `n_1` on its own) into `doc`, so nothing it brings
 * overwrites what is there. Parent and endpoint references follow; references
 * to elements outside the block are left alone.
 */
export function adoptElements<N extends DNode, E extends DEdge>(
  doc: IdScope, nodes: readonly N[], edges: readonly E[],
): { nodes: N[]; edges: E[]; ids: Map<ID, ID> } {
  const mint = idMinter(doc);
  const ids = new Map<ID, ID>();
  for (const n of nodes) ids.set(n.id, mint('n'));
  const end = (e: DEdge['from']): DEdge['from'] => (e.node ? { ...e, node: ids.get(e.node) ?? e.node } : e);
  return {
    nodes: nodes.map((n) => ({
      ...n, id: ids.get(n.id)!, ...(n.parent ? { parent: ids.get(n.parent) ?? n.parent } : {}),
    })),
    edges: edges.map((e) => {
      const id = mint('e');
      ids.set(e.id, id);
      return { ...e, id, from: end(e.from), to: end(e.to) };
    }),
    ids,
  };
}
