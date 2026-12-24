/** Small shared helpers for the chrome. No document mutation lives here. */
import type { DNode, ID } from '../engine/types';
import { useEditor } from '../engine/store';
import { drawingFrame } from '../io/pageFit';
import { BANNER_H } from '../branding/model';
import { routedExtent } from '../layout/routedMetrics';
import { frameView, openView } from '../view/fitFrames';

/** The element the canvas developer renders into (see Shell). */
export const CANVAS_SELECTOR = '.dg-canvas';

export function canvasSize(): { w: number; h: number } {
  const el = document.querySelector(CANVAS_SELECTOR);
  if (el) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) return { w: r.width, h: r.height };
  }
  return { w: window.innerWidth, h: window.innerHeight };
}

/** Screen pixels kept clear around a fitted drawing. */
const FIT_GUTTER = 16;

/**
 * Fit the drawing to the canvas: the shapes, every connector and label routed
 * from them, the banner and the note (`drawingFrame`) — the shapes' box alone
 * cut off whatever ran past the outermost shape. Never magnifies past 200 %.
 */
export function zoomFitViewport(): void {
  const { w, h } = canvasSize();
  const st = useEditor.getState();
  const f = drawingFrame(st.doc, BANNER_H, routedExtent);
  if (!f) { st.zoomFit(w, h); return; }
  st.setView(frameView(f, w, h, FIT_GUTTER, 2));
}

/**
 * A document just opened on a phone or tablet: the drawing, readable, not the
 * empty page round it (`focusFrame`), never past 100 %. An empty page is
 * fitted whole.
 */
export function fitOpenedViewport(): void {
  const { w, h } = canvasSize();
  const st = useEditor.getState();
  if (!Object.values(st.doc.nodes).some((n) => !n.hidden)) { st.zoomFit(w, h); return; }
  st.setView(openView(st.doc, w, h, BANNER_H, routedExtent));
}

/** Scroll the viewport so a node sits in the middle of the canvas area. */
export function centreOnNode(id: ID): void {
  const st = useEditor.getState();
  const n: DNode | undefined = st.doc.nodes[id];
  if (!n) return;
  const { w, h } = canvasSize();
  const z = st.view.zoom;
  st.setView({
    x: w / 2 - (n.x + n.w / 2) * z,
    y: h / 2 - (n.y + n.h / 2) * z,
  });
}

export function selectAndCentre(id: ID): void {
  useEditor.getState().select({ nodes: [id], edges: [] });
  centreOnNode(id);
}

export { fuzzyScore } from './fuzzy';

export function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

export const isMac = (): boolean =>
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

export const mod = (): string => (isMac() ? '⌘' : 'Ctrl');

/** Common value across a set, or undefined when the values differ. */
export function common<T>(values: (T | undefined)[]): T | undefined {
  if (!values.length) return undefined;
  const first = values[0];
  return values.every((v) => v === first) ? first : undefined;
}
