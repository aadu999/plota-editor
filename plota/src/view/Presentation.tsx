/**
 * Presentation mode: the switches the rest of the editor calls (F5, the
 * toolbar, the mobile dock) and a shell that loads the presenter itself
 * (`present/PresentationMode.tsx`: slides, transitions and morph, flow steps,
 * presenter console, auto-play, rehearse, laser and highlighter, tour) only
 * when a show starts, so none of it weighs on the editor's first load.
 */
import { lazy, Suspense, useEffect } from 'react';
import type { JSX } from 'react';
import { useUI } from '../ui/uiState';
import { useEditor } from '../engine/store';

const BODY_CLASS = 'dg-presenting';
const PresentationMode = lazy(() => import('./present/PresentationMode'));

export function enterPresentation(): void {
  useUI.getState().setPresenting(true);
  void document.documentElement.requestFullscreen?.().catch(() => { /* not permitted — soft mode */ });
}

export function exitPresentation(): void {
  useUI.getState().setPresenting(false);
  if (document.fullscreenElement) void document.exitFullscreen?.().catch(() => {});
}

export function togglePresentation(): void {
  if (useUI.getState().presenting) exitPresentation();
  else enterPresentation();
}

export default function Presentation(): JSX.Element | null {
  const presenting = useUI((s) => s.presenting);
  useEffect(() => {
    if (!presenting) return;
    document.body.classList.add(BODY_CLASS);
    // a presented page is looked at, not edited: no handles, no open editor
    const ed = useEditor.getState();
    ed.setEditingText(null);
    ed.clearSel();
    return () => document.body.classList.remove(BODY_CLASS);
  }, [presenting]);
  if (!presenting) return null;
  return <Suspense fallback={null}><PresentationMode /></Suspense>;
}
