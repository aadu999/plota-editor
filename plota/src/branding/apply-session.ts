/**
 * Session bootstrap: pushing the branding profile into documents.
 *
 * Two triggers, one writer:
 *   • the profile changes  → restamp every open page
 *   • the store settles    → stamp whatever document is now open, which is how
 *                            a brand-new diagram, a switched page and an
 *                            opened file all pick the branding up
 *
 * Both go through `applyDerived`, so branding never lands in the undo stack —
 * it is a property of the session, not an edit the user made.
 */
import { produce } from 'immer';
import { useEditor } from '../engine/store.ts';
import { applyDerived, onDocSettled } from './derived.ts';
import { applyBrandingDraft } from './apply.ts';
import { branding, subscribeBranding } from './session.ts';

/** Stamp the open document. Returns true when it changed. */
export function applyBrandingNow(): boolean {
  return applyDerived((d) => { applyBrandingDraft(d, branding()); });
}

/** Stamp every page of the open file, not only the visible one. */
export function applyBrandingEverywhere(): boolean {
  const p = branding();
  const st = useEditor.getState();
  let touched = false;
  const pages = st.pages.map((pg) => {
    const next = produce(pg.doc, (d) => { applyBrandingDraft(d, p); });
    if (next === pg.doc) return pg;
    touched = true;
    return { ...pg, doc: next };
  });
  if (!touched) return false;
  const active = pages.find((pg) => pg.id === st.activePageId);
  useEditor.setState({ pages, doc: active ? active.doc : st.doc, dirty: true });
  return true;
}

let started = false;

export function startBranding(): void {
  if (started) return;
  started = true;
  subscribeBranding(() => { applyBrandingEverywhere(); });
  onDocSettled(() => { applyBrandingNow(); });
}
