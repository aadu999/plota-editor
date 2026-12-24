/** Shared hooks: the canvas box, and rAF-throttled reads of the editor store. */
import { useEffect, useReducer, useState } from 'react';
import { useEditor } from '../engine/store';
import type { EditorState } from '../engine/store';
import type { Viewport } from '../engine/types';
import { useUI } from '../ui/uiState';

export const CANVAS_WRAP = '.canvas-wrap';

export interface RectSize { w: number; h: number }

/** The `.canvas-wrap` element, once React has mounted the shell around us. */
export function useCanvasWrap(): HTMLElement | null {
  const [el, setEl] = useState<HTMLElement | null>(null);
  useEffect(() => {
    let raf = 0;
    const find = () => {
      const found = document.querySelector(CANVAS_WRAP) as HTMLElement | null;
      if (found) setEl(found);
      else raf = requestAnimationFrame(find);
    };
    find();
    return () => { if (raf) cancelAnimationFrame(raf); };
  }, []);
  return el;
}

/** Live size of an element, tracked with a ResizeObserver. */
export function useElementSize(el: HTMLElement | null): RectSize {
  const [size, setSize] = useState<RectSize>({ w: 0, h: 0 });
  useEffect(() => {
    if (!el) return;
    const read = () => {
      const r = el.getBoundingClientRect();
      setSize((s) => (Math.abs(s.w - r.width) < 0.5 && Math.abs(s.h - r.height) < 0.5 ? s : { w: r.width, h: r.height }));
    };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    window.addEventListener('resize', read);
    return () => { ro.disconnect(); window.removeEventListener('resize', read); };
  }, [el]);
  return size;
}

/**
 * Re-render at most once per animation frame whenever the editor store
 * changes. Used by the minimap and the rulers, which would otherwise redraw
 * on every pointer move of a drag on large documents.
 */
export function useEditorFrame(): EditorState {
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    let queued = false;
    return useEditor.subscribe(() => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => { queued = false; bump(); });
    });
  }, []);
  return useEditor.getState();
}

/** How long the view must be still before view-derived chrome catches up. */
export const VIEW_SETTLE_MS = 140;

/**
 * The editor's view, once it has stopped moving.
 *
 * Readouts of the view — the zoom percentages, the navigator's viewport box —
 * used to update on every step of a zoom or pan. Any layout during a view
 * change makes Chrome re-hit-test under the pointer, and that hit test
 * re-lays-out every label on the chart for the new scale: ~25 ms a frame on
 * PHM. Following the settled view keeps a gesture's frames layout-free; the
 * readouts catch up a moment after the hand stops.
 */
export function useSettledView(): Viewport {
  const [view, setView] = useState<Viewport>(() => useEditor.getState().view);
  useEffect(() => {
    let t = 0;
    const off = useEditor.subscribe((s, prev) => {
      if (s.view === prev.view) return;
      window.clearTimeout(t);
      t = window.setTimeout(() => setView(useEditor.getState().view), VIEW_SETTLE_MS);
    });
    return () => { off(); window.clearTimeout(t); };
  }, []);
  return view;
}

const rectCache = new Map<Element, DOMRect>();
let rectObserver: ResizeObserver | null = null;

/**
 * An element's client rect, remembered until it resizes or the window does.
 *
 * For the wheel handlers, which need the canvas origin on every event: a
 * `getBoundingClientRect` there forces whatever layout is pending, and in the
 * middle of a zoom what is pending is every label re-laid-out for the new
 * scale — the very work the camera transform exists to avoid.
 */
export function cachedClientRect(el: Element): DOMRect {
  let r = rectCache.get(el);
  if (r) return r;
  r = el.getBoundingClientRect();
  rectCache.set(el, r);
  if (typeof ResizeObserver !== 'undefined') {
    if (!rectObserver) {
      rectObserver = new ResizeObserver((entries) => entries.forEach((e) => rectCache.delete(e.target)));
      window.addEventListener('resize', () => rectCache.clear());
    }
    rectObserver.observe(el);
  }
  return r;
}

/**
 * Drop every cached rect. For a move the element's own `ResizeObserver` never
 * sees: a side panel opening or closing can slide the canvas sideways (a CSS
 * `transform`, or a panel on the *other* side taking the width) without the
 * canvas's own box ever changing size, so nothing above calls it a resize.
 * Left stale, the wheel handler kept zooming about a pointer position offset
 * by exactly the panel's width after it folded.
 */
export function invalidateCanvasRect(): void { rectCache.clear(); }

// The editor's own panels are the known, finite set of things that move the
// canvas without necessarily resizing it; each one that opens or closes drops
// the cache once; see `invalidateCanvasRect`'s note for why size alone cannot
// catch this.
if (typeof window !== 'undefined') {
  let prevLayout = { left: useUI.getState().leftOpen, inspector: useUI.getState().inspectorOpen,
    tab: useUI.getState().rightTab, minimap: useUI.getState().minimapOpen, ai: useUI.getState().aiOpen };
  useUI.subscribe((s) => {
    const next = { left: s.leftOpen, inspector: s.inspectorOpen, tab: s.rightTab, minimap: s.minimapOpen, ai: s.aiOpen };
    if (next.left !== prevLayout.left || next.inspector !== prevLayout.inspector ||
        next.tab !== prevLayout.tab || next.minimap !== prevLayout.minimap || next.ai !== prevLayout.ai) {
      invalidateCanvasRect();
    }
    prevLayout = next;
  });
}
