/**
 * "Split into overview + details" as one function: the command in `feature.tsx` and the toast offered
 * after a large Mermaid paste or import both run it. Undoable like any page addition; never automatic.
 */
import { useEditor } from '../engine/store.ts';
import { useUI } from '../ui/uiState.ts';

export async function splitIntoViews(): Promise<boolean> {
  const { viewsOfDoc } = await import('./viewsOfDoc.ts');
  const ed = useEditor.getState(), ui = useUI.getState();
  const r = viewsOfDoc(ed.doc);
  if (!r.ok) { ui.notify(r.reason); return false; }
  ed.addPages(r.pages);
  ui.notify(`Added an overview and ${r.pages.length - 1} detail pages — "Go to linked page" follows a block or stub`);
  return true;
}

/** The offer after an import: a toast whose button runs the split. Nothing happens until it is clicked. */
export function offerSplit(why: string): void {
  useUI.getState().notifyAction(`Large chart: ${why}`, 'Split into overview + details', () => { void splitIntoViews(); });
}
