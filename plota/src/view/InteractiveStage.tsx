/**
 * The interactive walkthrough, inside the editor: the current page as the same
 * offline page `Export → Interactive HTML` writes (animated flow, tour,
 * click-to-focus, minimap — `io/htmlViewer.ts`), full screen over the canvas.
 *
 * One implementation for every surface: the CLI's `render -f html`, the MCP's
 * `export_diagram`, the downloaded file and this stage all run the same page,
 * so what is presented here is exactly what a recipient opens. It runs in a
 * sandboxed frame (scripts, downloads and the Edit link only), which also
 * keeps its keyboard shortcuts from reaching the editor underneath.
 */
import { useEffect, useRef } from 'react';
import type { JSX } from 'react';
import { create } from 'zustand';
import { useEditor } from '../engine/store';
import { docToInteractiveHtml } from '../io';
import { currentExportOptions } from '../ui/exporters';
import { useUI } from '../ui/uiState';
import { Icon } from '../ui/icons';

/** How a walkthrough opened from the presenter hands control back. */
export type StageExit = 'end' | 'start' | 'close';

interface StageState { html: string | null; title: string; onExit?: (how: StageExit) => void }
const useStage = create<StageState>(() => ({ html: null, title: '' }));

/**
 * `tour`: the guided tour of the page (`present/motion/tour.ts`), playing
 * on its own; its end hands back like the presenter's steps.
 * `present`: the presenter's flow steps. The page opens on step 1 with manual
 * control; → past the last step and ← before the first come back through
 * `onExit`, so the presenter moves on to the next slide or stays put.
 */
export async function openInteractiveStage(
  opts: { present?: boolean; tour?: boolean; onExit?: (how: StageExit) => void } = {},
): Promise<void> {
  const ed = useEditor.getState();
  if (!Object.keys(ed.doc.nodes).length) {
    useUI.getState().notify('Nothing to present yet: this page is empty');
    return;
  }
  try {
    const html = await docToInteractiveHtml(ed.doc, { ...currentExportOptions(), embed: opts.tour ? 'tour' : opts.present ? 'present' : 'stage' });
    const page = ed.pages.find((p) => p.id === ed.activePageId);
    useStage.setState({ html, title: ed.doc.title || page?.name || 'Diagram', onExit: opts.onExit });
  } catch (err) {
    useUI.getState().notify(`Could not build the walkthrough: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export function closeInteractiveStage(how: StageExit = 'close'): void {
  const { onExit, html } = useStage.getState();
  useStage.setState({ html: null, onExit: undefined });
  if (html) onExit?.(how);
}

export function isInteractiveStageOpen(): boolean {
  return useStage.getState().html !== null;
}

export default function InteractiveStage(): JSX.Element | null {
  const html = useStage((s) => s.html);
  const title = useStage((s) => s.title);
  const frame = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    if (!html) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeInteractiveStage(); }
    };
    // the page asks to hand back: ← before step 1, → after the last, Esc
    const onMsg = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow) return;
      const how = (e.data as { plota?: string } | null)?.plota;
      if (how === 'tour-end') closeInteractiveStage('end');
      else if (how === 'tour-start') closeInteractiveStage('start');
      else if (how === 'close') closeInteractiveStage('close');
    };
    window.addEventListener('message', onMsg);
    window.addEventListener('keydown', onKey, true);
    // keys go to the walkthrough (Space: flow, T: tour) as soon as it is up
    const id = window.setTimeout(() => frame.current?.focus(), 60);
    return () => { window.removeEventListener('message', onMsg); window.removeEventListener('keydown', onKey, true); window.clearTimeout(id); };
  }, [html]);

  if (!html) return null;
  return (
    <div className="istage" role="dialog" aria-modal="true" aria-label={`Interactive walkthrough: ${title}`}>
      <iframe
        ref={frame}
        className="istage-frame"
        title={`Interactive walkthrough: ${title}`}
        sandbox="allow-scripts allow-downloads allow-popups allow-popups-to-escape-sandbox"
        srcDoc={html}
      />
      <button type="button" className="istage-close" onClick={() => closeInteractiveStage()}
              title="Back to the editor (Esc when the editor has focus)">
        <Icon name="close" size={13} /> Close
      </button>
    </div>
  );
}
