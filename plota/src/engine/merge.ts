/**
 * Putting a finished document in place of the open one without losing what the
 * user did meanwhile: structural equality, a three-way merge, and a minimal
 * patch into an immer draft. Pure; used by the store's whole-file steps.
 */
import type { DiagramFile, Doc, PageEntry } from './types';

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => !!x && typeof x === 'object' && !Array.isArray(x);

/** Deep equality; a key set to undefined equals a missing one (JSON drops it). */
export function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => same(x, b[i]));
  if (!isObj(a) || !isObj(b)) return false;
  for (const k of Object.keys(a)) if (!same(a[k], b[k])) return false;
  for (const k of Object.keys(b)) if (b[k] !== undefined && a[k] === undefined) return false;
  return true;
}

/**
 * Documents the editor derived from another (the live legend, a brand logo):
 * regenerated on their own, not a user's edit, so a merge does not count them as one.
 */
const origins = new WeakMap<object, object>();
const originOf = (d: Doc): object => origins.get(d) ?? d;
export const markDerived = (next: Doc, from: Doc): void => { origins.set(next, originOf(from)); };
/** Nobody edited between the two. */
export const untouched = (a: Doc, b: Doc): boolean => originOf(a) === originOf(b) || same(a, b);

const byId = (a: unknown): a is { id: string }[] => Array.isArray(a) && a.length > 0 && a.every((x) => isObj(x) && typeof x.id === 'string');

/**
 * `theirs` with every change `mine` made to `base` on top. Field by field;
 * where both changed the same field, `mine` wins, and a thing one side edited
 * and the other deleted is kept.
 */
export function merge3(base: unknown, mine: unknown, theirs: unknown): unknown {
  if (same(mine, base)) return theirs;
  if (same(theirs, base) || same(mine, theirs)) return mine;
  if (isObj(mine) && isObj(theirs)) {
    const b = isObj(base) ? base : {};
    const out: Obj = {};
    for (const k of new Set([...Object.keys(theirs), ...Object.keys(mine)])) {
      const v = merge3(b[k], mine[k], theirs[k]);
      if (v !== undefined) out[k] = v;
    }
    return out;
  }
  const lists = [base, mine, theirs].filter((x) => x !== undefined && !(Array.isArray(x) && !x.length));
  if (Array.isArray(mine) && Array.isArray(theirs) && lists.length && lists.every(byId)) {
    const map = (a: unknown): Map<string, unknown> => new Map(((a ?? []) as { id: string }[]).map((x) => [x.id, x]));
    const b = map(base), m = map(mine), t = map(theirs);
    return [...new Set([...t.keys(), ...m.keys()])].map((id) => merge3(b.get(id), m.get(id), t.get(id))).filter((x) => x !== undefined);
  }
  // one side deleted what the other edited: the edit stays
  return mine === undefined ? theirs : mine;
}

/** `merge3` of a page's document, left consistent: paint order, connector ends and parents all exist. */
export function mergeDocs(base: Doc, mine: Doc, theirs: Doc): Doc {
  if (untouched(mine, base)) return theirs;
  if (same(theirs, base)) return mine;
  const d = structuredClone(merge3({ ...base, order: [] }, { ...mine, order: [] }, { ...theirs, order: [] })) as Doc;
  d.order = [...new Set([...theirs.order, ...mine.order, ...Object.keys(d.nodes)])].filter((id) => d.nodes[id]);
  for (const [id, e] of Object.entries(d.edges)) {
    if ((e.from.node && !d.nodes[e.from.node]) || (e.to.node && !d.nodes[e.to.node])) delete d.edges[id];
  }
  for (const n of Object.values(d.nodes)) if (n.parent && !d.nodes[n.parent]) delete n.parent;
  return d;
}

/** The part of an open file a whole-file step replaces. */
export interface FileState { pages: PageEntry[]; activePageId: string; fileId: string; fileMeta?: DiagramFile['meta'] }

/** Whether anybody edited the file between the two (which page is open does not count). */
export const fileUntouched = (a: FileState, b: FileState): boolean => a.pages.length === b.pages.length && same(a.fileMeta, b.fileMeta)
  && a.pages.every((p, i) => p.id === b.pages[i].id && p.name === b.pages[i].name && untouched(p.doc, b.pages[i].doc));

/** `to`, with what happened between `from` and `cur` kept: pages added, edited, renamed or deleted since. */
export function rebaseFile(from: FileState, cur: FileState, to: FileState): FileState {
  const find = (s: FileState, id: string): PageEntry | undefined => s.pages.find((p) => p.id === id);
  const pages: PageEntry[] = [];
  for (const p of to.pages) {
    const f = find(from, p.id), c = find(cur, p.id);
    if (!c) { if (!f || !same(f.doc, p.doc)) pages.push(p); continue; }
    if (!f) { pages.push(c); continue; }
    const doc = mergeDocs(f.doc, c.doc, p.doc), name = c.name === f.name ? p.name : c.name;
    pages.push(doc === p.doc && name === p.name ? p : { ...p, name, doc });
  }
  for (const c of cur.pages) {
    if (find(to, c.id)) continue;
    const f = find(from, c.id);
    // a page the step itself removes goes, unless it was edited since
    if (!f || !untouched(f.doc, c.doc)) pages.push(c);
  }
  return { ...to, pages, activePageId: pages.some((p) => p.id === to.activePageId) ? to.activePageId : pages[0].id };
}

/** Make `draft` (currently `cur`) equal `to`, touching only what differs, so its patches stay small. */
export function reconcile(draft: Obj, cur: Obj, to: Obj): void {
  for (const k of Object.keys(cur)) if (to[k] === undefined && cur[k] !== undefined) delete draft[k];
  for (const [k, v] of Object.entries(to)) {
    if (v === undefined || same(cur[k], v)) continue;
    if (isObj(cur[k]) && isObj(v)) reconcile(draft[k] as Obj, cur[k], v);
    else draft[k] = v;
  }
}
