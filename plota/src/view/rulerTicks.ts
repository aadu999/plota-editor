/** Pure ruler tick maths, shared by the ruler overlay and the tests. */
import type { Viewport } from '../engine/types';

const NICE = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000, 10000];

/** Smallest "nice" document step that keeps labels ~`target` px apart. */
export function tickStep(zoom: number, target = 72): number {
  const raw = target / Math.max(0.01, zoom);
  for (const n of NICE) if (n >= raw) return n;
  return NICE[NICE.length - 1];
}

/** Tick positions, in document units, covering a screen span on one axis. */
export function ticksFor(view: Viewport, span: number, axis: 'x' | 'y'): number[] {
  const step = tickStep(view.zoom);
  const off = axis === 'x' ? view.x : view.y;
  const z = view.zoom || 1;
  const from = Math.floor((-off / z) / step) * step;
  const to = (span - off) / z;
  const out: number[] = [];
  for (let v = from; v <= to && out.length < 400; v += step) {
    const t = Math.round(v * 1e4) / 1e4;
    out.push(t === 0 ? 0 : t);   // never emit -0, which reads badly on the ruler
  }
  return out;
}
