/**
 * The words the editor shows for chart types and presets: small, in the
 * first chunk (the inspector names types with them). The samples and the
 * gallery groups (`catalog.ts`) load with the Charts panel.
 */
import type { ChartPreset, ChartType } from './types.ts';

export const TYPE_LABEL: Record<ChartType, string> = {
  bar: 'Bar', line: 'Line', area: 'Area', pie: 'Pie', donut: 'Donut', scatter: 'Scatter', radar: 'Radar',
  funnel: 'Funnel', gauge: 'Gauge', heatmap: 'Heatmap', treemap: 'Treemap', sankey: 'Sankey', sunburst: 'Sunburst',
  candlestick: 'Candlestick', waterfall: 'Waterfall', combo: 'Bar + line',
  lollipop: 'Lollipop', slope: 'Slope', bullet: 'Bullet', kpi: 'KPI + sparkline',
};

/** Where the data goes, per type, in one line. */
export const CHART_HINT: Partial<Record<ChartType, string>> = {
  scatter: 'x, y, size? per row (a first text column names or groups the points)',
  sankey: 'source, target, value per row',
  treemap: 'path columns, then a value: Org, Team, GB',
  sunburst: 'path columns, then a value: Org, Team, GB',
  candlestick: 'date, open, close, low, high',
  gauge: 'one value (min/max from the data, else 0-100)',
  heatmap: 'a matrix: header row = columns, first column = rows',
  waterfall: 'category, change — leave the value empty on a total row',
  slope: 'one row per item: name, before, after',
  bullet: 'one row per measure: name, actual, target',
  kpi: 'one column of values over time; the last is the headline',
  lollipop: 'category, value (one series)',
};

export const PRESET_LABEL: Record<ChartPreset, { label: string; hint: string }> = {
  clean: { label: 'Clean', hint: 'Quiet grid, soft rounded marks — the default' },
  bold: { label: 'Bold', hint: 'Heavier marks, gradients, soft shadows — for slides' },
  editorial: { label: 'Editorial', hint: 'Key series in colour, the rest grey, lines named at their ends' },
  minimal: { label: 'Minimal', hint: 'No grid, direct labels — for dashboards and small multiples' },
};
