/**
 * Writing *derived* document content back into the store.
 *
 * The branding logo and the live legend are both regenerated from other state
 * — a session profile, or what is already on the page. They are not user
 * edits, so they must not land in the undo stack: pressing ⌘Z after drawing a
 * box should take the box away, not the legend row the box caused.
 *
 * `applyDerived` therefore writes through zustand directly instead of
 * `store.mutate`. Every writer here is idempotent and self-healing, so an undo
 * that clips a generated node back out is simply regenerated on the next tick.
 * The document is still marked dirty, so the change is saved.
 */
import { produce } from 'immer';
import type { Doc } from '../engine/types.ts';
import { markDerived } from '../engine/merge.ts';
import { useEditor } from '../engine/store.ts';

/**
 * Run `fn` over a draft of the live document and store the result with no
 * history entry. Returns true when the document actually changed.
 */
export function applyDerived(fn: (d: Doc) => void): boolean {
  const st = useEditor.getState();
  const next = produce(st.doc, fn);
  if (next === st.doc) return false;
  markDerived(next, st.doc);
  useEditor.setState({
    doc: next,
    pages: st.pages.map((p) => (p.id === st.activePageId ? { ...p, doc: next } : p)),
    dirty: true,
  });
  return true;
}

/**
 * Subscribe to the editor, coalescing bursts into one pass on the next tick.
 * Re-entrancy is guarded: the pass writes to the store, which would otherwise
 * call us straight back.
 */
export function onDocSettled(run: () => void): () => void {
  let queued = false;
  let inside = false;
  const kick = (): void => {
    if (queued || inside) return;
    queued = true;
    const go = (): void => {
      queued = false;
      inside = true;
      try { run(); } finally { inside = false; }
    };
    if (typeof queueMicrotask === 'function') queueMicrotask(go);
    else setTimeout(go, 0);
  };
  const off = useEditor.subscribe(kick);
  kick();
  return off;
}
