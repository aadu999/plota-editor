/**
 * "Edit this chart": every chart edit lives in the Inspector (the right
 * panel), so the gallery's Edit button, an insert from the gallery and the
 * `charts.edit` command all come here. It opens the Inspector on its own tab
 * and asks the chart editor to scroll into view (and, from a button, to take
 * keyboard focus). A request made while the Inspector is still closed waits
 * until the editor mounts.
 */
import { useUI } from '../ui/uiState.ts';

export interface ChartFocusRequest { id: string; focus: boolean; nonce: number }

const listeners = new Set<(r: ChartFocusRequest) => void>();
let pending: ChartFocusRequest | null = null;
let nonce = 0;

export function focusChartEditor(id: string, opts: { focus?: boolean } = {}): void {
  useUI.getState().setRightTab('inspector');
  const req: ChartFocusRequest = { id, focus: !!opts.focus, nonce: ++nonce };
  pending = req;
  for (const fn of [...listeners]) fn(req);
}

/** Subscribe to focus requests; returns an unsubscribe. */
export function onChartEditorFocus(fn: (r: ChartFocusRequest) => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** The last request for this chart that no editor has handled yet (consumed). */
export function takePendingChartFocus(id: string): ChartFocusRequest | null {
  if (!pending || pending.id !== id) return null;
  const r = pending;
  pending = null;
  return r;
}

export function clearPendingChartFocus(r: ChartFocusRequest): void {
  if (pending?.nonce === r.nonce) pending = null;
}
