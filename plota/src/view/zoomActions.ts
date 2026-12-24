/** Store-facing zoom commands, all animated. Shared by toolbar and palette. */
import { useEditor } from '../engine/store';
import { useUI } from '../ui/uiState';
import type { Doc } from '../engine/types';
import { canvasBox, contentBounds, nodesBounds, unionBox, type Box } from './geometry';
import { animateView, cancelViewAnimation, ease, fitView, stepPreset, zoomAbout } from './zoom';
import { createWheelCoalescer, viewBetween, type WheelInput } from './wheelZoom';
import { drawingFrame } from '../io/pageFit';
import { routedExtent } from '../layout/routedMetrics';
import { BANNER_H } from '../branding/model';

export { canvasBox };

/**
 * What "zoom to fit" (document and width) should frame.
 *
 * `contentBounds` alone is the page plus any *shape* spilling past it —
 * `zoomFitDocument` used only that, so a connector routed up the side
 * channel, its label, the banner or the note could run past the fitted view
 * and simply be cropped out of it, even though all of them are drawn. Union
 * it with `drawingFrame` (shapes, their routed connectors and labels, the
 * banner, the note — see `io/pageFit.ts`): the page's own declared size still
 * wins when the drawing is smaller than it ("fit page"), and whatever the
 * drawing extends past the page still gets included ("fit drawing").
 */
export function fitBounds(doc: Doc): Box {
  const page = contentBounds(doc);
  const drawn = drawingFrame(doc, BANNER_H, routedExtent);
  return drawn ? unionBox(page, drawn) : page;
}

/**
 * Animate to a view. The path zooms geometrically about the middle of the
 * canvas — a linear zoom from 25 % to 200 % spends most of its time
 * magnified and reads as a lurch — and it takes the viewport from the wheel.
 */
const drive = (to: { x: number; y: number; zoom: number }, ms = 220): void => {
  const ed = useEditor.getState();
  const { w, h } = canvasBox();
  const mid = { x: w / 2, y: h / 2 };
  wheel.cancel();
  animateView(ed.view, to, (v) => useEditor.getState().setView(v), ms,
    (a, b, t) => viewBetween(a, b, mid, ease(t)));
};

/**
 * Every wheel and trackpad event on the canvas comes through here: at most
 * one viewport update per frame, pinch proportional to the fingers, mouse
 * notches eased. See `wheelZoom.ts`.
 */
const wheel = createWheelCoalescer({
  read: () => useEditor.getState().view,
  write: (v) => useEditor.getState().setView(v),
  frame: (cb) => requestAnimationFrame(cb),
  cancelFrame: (id) => cancelAnimationFrame(id),
  onStart: cancelViewAnimation,
});

export function wheelViewport(e: WheelInput): void {
  wheel.push(e);
}

/** Zoom to an absolute factor about the middle of the canvas. */
export function zoomToPreset(z: number): void {
  const { w, h } = canvasBox();
  const ed = useEditor.getState();
  drive(zoomAbout(ed.view, z, { x: w / 2, y: h / 2 }));
}

export function zoomStep(dir: 1 | -1): void {
  zoomToPreset(stepPreset(useEditor.getState().view.zoom, dir));
}

export function zoomFitDocument(): void {
  const { w, h } = canvasBox();
  const ed = useEditor.getState();
  drive(fitView(fitBounds(ed.doc), w, h, { pad: 40, max: 2 }));
}

export function zoomFitWidth(): void {
  const { w, h } = canvasBox();
  const ed = useEditor.getState();
  drive(fitView(fitBounds(ed.doc), w, h, { pad: 30, max: 4, widthOnly: true }));
}

export function zoomFitSelection(): void {
  const ed = useEditor.getState();
  const ns = ed.sel.nodes.map((id) => ed.doc.nodes[id]).filter(Boolean);
  if (!ns.length) {
    useUI.getState().notify('Select something first to zoom to it');
    return;
  }
  const { w, h } = canvasBox();
  drive(fitView(nodesBounds(ns), w, h, { pad: 60, max: 3 }));
}
