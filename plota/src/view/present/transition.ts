/**
 * Slide transitions in the editor's presenter: the outgoing and incoming pages
 * as their SVG exports, over the canvas at exactly the place each is (or will
 * be) shown, run through the motion runtime the HTML deck embeds
 * (`present/motion/runtime.ts`). The live canvas already shows the new page
 * underneath; the overlay goes away when the transition ends.
 */
import type { Doc, DiagramFile, SlideTransition, Viewport } from '../../engine/types';
import { docToSvg } from '../../io/exportSvg';
import { matchSlides } from '../../present/motion/match';
import { runMotion, type MotionRun } from '../../present/motion/runtime';
import { scopeIds } from '../../present/motion/scope';

let current: MotionRun | null = null;

/** The transition a page arrives with: its own, the deck's, else a fade. */
export function transitionOf(doc: Doc, fileMeta?: DiagramFile['meta']): SlideTransition {
  const own = doc.present?.transition;
  if (own) return own;
  const deck = (fileMeta as { presentation?: { transition?: unknown } } | undefined)?.presentation?.transition;
  return deck === 'none' || deck === 'fade' || deck === 'push' || deck === 'morph' ? deck : 'fade';
}

/** Finish the running transition at once (a key pressed during it). True when one was running. */
export function finishTransition(): boolean {
  if (!current) return false;
  current.finish();
  current = null;
  return true;
}

export function transitionRunning(): boolean { return current !== null; }

function svgOf(doc: Doc, scope: string, holder: HTMLElement): SVGSVGElement | null {
  const text = docToSvg(doc, { embedFonts: false, watermark: false, animateFlow: false, animateCharts: false })
    .replace(/^[\s\S]*?(?=<svg[\s>])/, '')
    .replace(/<metadata[\s\S]*?<\/metadata>/, '');
  holder.insertAdjacentHTML('beforeend', scopeIds(text, scope));
  return holder.lastElementChild as SVGSVGElement | null;
}

function boxFor(svg: SVGSVGElement, v: Viewport) {
  const vb = svg.viewBox.baseVal;
  return { left: vb.x * v.zoom + v.x, top: vb.y * v.zoom + v.y, width: vb.width * v.zoom, height: vb.height * v.zoom };
}

/**
 * Play `type` from `from` (shown at `fromView`) to `to` (about to be shown at
 * `toView`). Resolves when it is over or finished early.
 */
export async function playTransition(type: SlideTransition, from: Doc, fromView: Viewport, to: Doc, toView: Viewport, back: boolean,
  o: { hide?: string[]; hideA?: string[] } = {}): Promise<void> {
  finishTransition();
  if (type === 'none') return;
  const canvas = document.querySelector('.dg-canvas') as HTMLElement | null;
  if (!canvas) return;
  const r = canvas.getBoundingClientRect();
  const stage = document.createElement('div');
  stage.className = 'pres-trans';
  stage.style.cssText = `left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px`;
  const holder = document.createElement('div');
  holder.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;visibility:hidden';
  stage.appendChild(holder);
  document.body.appendChild(stage);
  try {
    const a = svgOf(from, 'ta-', holder);
    const b = svgOf(to, 'tb-', holder);
    if (!a || !b) return;
    const pairs = type === 'morph' ? matchSlides(from, to) : undefined;
    // a morph pairs the two slides shown, adjacent or not (the grid, Home and End jump too)
    const run = runMotion(stage, a, b, { type, pairs, back: type === 'morph' ? false : back, fromBox: boxFor(a, fromView), toBox: boxFor(b, toView), hide: o.hide, hideA: o.hideA });
    current = run;
    await run.done;
  } catch {
    /* a page that cannot be drawn simply appears */
  } finally {
    if (current) current = null;
    stage.remove();
  }
}
