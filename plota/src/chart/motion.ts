/**
 * Chart motion state for the editor and the presenter: whether charts move at
 * all (a preference, off under `prefers-reduced-motion`), a replay counter per
 * chart node, and the step a story chart is on. Tiny and React-free at the
 * core, so the canvas, the Inspector's chart editor and the presenter share it.
 */
import { useSyncExternalStore } from 'react';

const KEY = 'plota.chartMotion';
const listeners = new Set<() => void>();
const emit = (): void => { for (const fn of [...listeners]) fn(); };
const subscribe = (fn: () => void): (() => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };

let pref = ((): boolean => { try { return localStorage.getItem(KEY) !== '0'; } catch { return true; } })();
const reduced = (): boolean => {
  try { return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
};

// the OS setting can change while the editor is open: re-read it then
try {
  if (typeof matchMedia === 'function') matchMedia('(prefers-reduced-motion: reduce)').addEventListener?.('change', emit);
} catch { /* no media queries here (tests, workers) */ }

/** Charts animate in the editor and presenter (the preference, and the OS allows it). */
export const chartMotionOn = (): boolean => pref && !reduced();
export const chartMotionPref = (): boolean => pref;

export function setChartMotion(on: boolean): void {
  pref = on;
  try { localStorage.setItem(KEY, on ? '1' : '0'); } catch { /* private window: this session only */ }
  emit();
}

interface Play { nonce: number; step: number }
const plays = new Map<string, Play>();
const NONE: Play = { nonce: 0, step: -1 };

/** Replay a chart's entry (after an insert, on Play, when its slide appears). */
export function playChart(id: string): void {
  const p = plays.get(id) ?? NONE;
  plays.set(id, { nonce: p.nonce + 1, step: -1 });
  emit();
}

/** Set a story chart's step (-1: the whole chart). */
export function setChartStep(id: string, step: number): void {
  const p = plays.get(id) ?? NONE;
  plays.set(id, { nonce: p.nonce + 1, step });
  emit();
}

export const chartPlay = (id: string): Play => plays.get(id) ?? NONE;

/** Forget the steps of these charts (all, by default): they show whole next time. */
export function resetChartSteps(ids: string[] = [...plays.keys()]): void {
  let changed = false;
  for (const id of ids) {
    const p = plays.get(id);
    if (p && p.step !== -1) { plays.set(id, { nonce: p.nonce, step: -1 }); changed = true; }
  }
  if (changed) emit();
}

export function useChartPlay(id: string): Play {
  return useSyncExternalStore(subscribe, () => chartPlay(id), () => NONE);
}

export function useChartMotion(): boolean {
  return useSyncExternalStore(subscribe, chartMotionOn, () => false);
}
