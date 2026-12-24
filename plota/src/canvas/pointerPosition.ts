/**
 * The cursor's document position, for the status bar's "x · y" readout.
 *
 * It used to be Canvas state mirrored into the editor store on every pointer
 * move. Everything that reads the whole editor store — the canvas itself
 * first of all — then re-rendered on every move of an idle mouse, which on a
 * large chart is a full redraw per mouse event. The readout is the only
 * consumer, so the position lives in its own tiny store and is published at
 * most once per animation frame, rounded to what the readout shows.
 */
import { create } from 'zustand';
import type { Vec } from '../engine/types';

export const usePointerPosition = create<{ at: Vec | null }>(() => ({ at: null }));

let pending: Vec | null = null;
let frame = 0;

const flush = (): void => {
  frame = 0;
  const p = pending;
  pending = null;
  if (!p) return;
  const at = { x: Math.round(p.x), y: Math.round(p.y) };
  const cur = usePointerPosition.getState().at;
  if (cur && cur.x === at.x && cur.y === at.y) return;
  usePointerPosition.setState({ at });
};

/** Record the cursor; the store sees the latest value once per frame. */
export function publishPointer(p: Vec): void {
  pending = p;
  if (frame) return;
  if (typeof requestAnimationFrame !== 'function') { flush(); return; }
  frame = requestAnimationFrame(flush);
}
