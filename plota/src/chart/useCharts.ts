/**
 * React side of the lazy ECharts load: a component that draws a document
 * synchronously (an export preview, a slide thumbnail) asks for charts here
 * and re-renders when they arrive. Chart-free documents never load anything.
 */
import { useEffect, useSyncExternalStore } from 'react';
import type { Doc } from '../engine/types.ts';
import { chartsReady, docHasCharts, loadCharts, onChartsReady } from './render.ts';

export function useChartsReady(doc?: Pick<Doc, 'nodes'> | null): boolean {
  const ready = useSyncExternalStore(onChartsReady, chartsReady, chartsReady);
  const wants = !!doc && docHasCharts(doc);
  useEffect(() => { if (wants && !ready) void loadCharts(); }, [wants, ready]);
  return ready;
}
