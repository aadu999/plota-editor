/**
 * The Charts panel on the left rail (the gallery for inserting charts), the
 * chart commands, and the rule that selecting a chart opens its editor in the
 * Inspector on the right. The panel itself (and ECharts with it) loads when it
 * is first opened.
 */
import { createElement, lazy, Suspense } from 'react';
import { registerCommands, registerPanel } from '../ui/commandRegistry.ts';
import { useUI } from '../ui/uiState.ts';
import { useEditor } from '../engine/store.ts';
import { chartFromSelection, insertChart } from './actions.ts';
import { chartMotionPref, playChart, setChartMotion } from './motion.ts';
import { focusChartEditor } from './focus.ts';
import { formFactor } from '../ui/responsive.ts';

const ChartsPanel = lazy(() => import('./panel/ChartsPanel.tsx'));
let ready = false;

const showCharts = (): void => {
  const u = useUI.getState();
  if (!u.leftOpen) u.toggleLeft();
  u.setLeftTab('charts' as never);
};

export function initChartFeatures(): void {
  if (ready) return;
  ready = true;
  const panel = {
    id: 'charts', title: 'Charts', side: 'left' as const, order: 4, icon: 'chart' as const,
    render: () => createElement(Suspense, { fallback: null }, createElement(ChartsPanel)),
  };
  registerPanel(panel);
  if (typeof setTimeout === 'function') setTimeout(() => registerPanel(panel), 0);
  const selChart = (): string | undefined => {
    const s = useEditor.getState();
    const id = s.sel.nodes[0];
    return id && s.doc.nodes[id]?.kind === 'chart' ? id : undefined;
  };
  // Selecting a chart shows its editor: the Inspector opens (on a desktop
  // window, where it sits beside the canvas rather than over it) unless the
  // right rail is busy with another tab the person opened.
  let lastChart: string | undefined;
  useEditor.subscribe((s) => {
    const id = s.sel.nodes.length === 1 && s.sel.edges.length === 0 && s.doc.nodes[s.sel.nodes[0]]?.kind === 'chart' ? s.sel.nodes[0] : undefined;
    if (id === lastChart) return;
    lastChart = id;
    if (!id || formFactor() !== 'desktop') return;
    const u = useUI.getState();
    if (!u.inspectorOpen) u.setRightTab('inspector');
  });
  registerCommands([
    { id: 'charts.show', title: 'Charts: open the gallery', group: 'Charts', keywords: 'chart graph plot gallery data viz', run: showCharts },
    { id: 'charts.insert', title: 'Insert chart', group: 'Charts', keywords: 'chart bar line graph insert', run: () => { void import('./catalog.ts').then((m) => { focusChartEditor(insertChart(m.CHART_SAMPLES.bar)); }); } },
    { id: 'charts.edit', title: 'Edit the selected chart (Inspector)', group: 'Charts', keywords: 'chart data edit annotations motion palette inspector',
      enabled: () => !!selChart(), run: () => { const id = selChart(); if (id) focusChartEditor(id, { focus: true }); } },
    { id: 'charts.fromSelection', title: 'Chart from the selected table', group: 'Charts', keywords: 'chart table csv selection',
      run: () => { if (!chartFromSelection()) useUI.getState().notify('Select a table (or a text box holding CSV) first'); } },
    { id: 'charts.play', title: 'Play chart animation', group: 'Charts', keywords: 'chart animate replay motion',
      enabled: () => !!selChart(), run: () => { const id = selChart(); if (id) playChart(id); } },
    { id: 'charts.motion', title: 'Chart motion on canvas: on / off', group: 'Charts', keywords: 'chart animation motion reduce',
      run: () => { setChartMotion(!chartMotionPref()); useUI.getState().notify(`Chart motion ${chartMotionPref() ? 'on' : 'off'}`); } },
  ]);
}
