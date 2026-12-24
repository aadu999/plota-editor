/**
 * Data charts — the `chart` node's spec.
 *
 * A chart is a node (`kind: 'chart'`) carrying `DNode.chart`: the chart type,
 * the data in a small, forgiving shape, and a handful of presentation toggles.
 * `compile.ts` turns it into an Apache ECharts option with Plota's defaults;
 * `render.ts` draws that option to an SVG fragment (server-side rendering, so
 * the canvas, every export and the MCP server share one picture).
 *
 * Everything here is plain JSON. `option` is a raw ECharts override for what
 * the simple spec cannot say; it is sanitised on load (`sanitizeOption`): JSON
 * values only, no functions, bounded depth and size.
 */

export const CHART_TYPES = [
  'bar', 'line', 'area', 'pie', 'donut', 'scatter', 'radar', 'funnel', 'gauge',
  'heatmap', 'treemap', 'sankey', 'sunburst', 'candlestick', 'waterfall', 'combo',
  // presentation-grade variants: a stick and a dot, two points joined, actual against
  // target on qualitative bands, a headline number over its trend
  'lollipop', 'slope', 'bullet', 'kpi',
] as const;

export type ChartType = typeof CHART_TYPES[number];

/** Named palettes; a literal list of colours is also accepted. */
export const CHART_PALETTES = ['theme', 'brand', 'vivid', 'spectrum', 'cool', 'warm', 'mono'] as const;
export type ChartPaletteName = typeof CHART_PALETTES[number];

export interface ChartSeries {
  name?: string;
  values: (number | null)[];
  /** per-series mark for `combo` (default: first series bars, the rest lines) */
  type?: 'bar' | 'line' | 'area';
  /** put this series on a second value axis */
  axis?: 'left' | 'right';
  color?: string;
}

/** A node of a hierarchy (treemap, sunburst). */
export interface ChartTreeNode {
  name: string;
  value?: number;
  children?: ChartTreeNode[];
}

export interface ChartLink { source: string; target: string; value: number }

/**
 * The data, in whichever of these shapes is natural for the chart:
 *  - `categories` + `series` (or `values` for one series): bar, line, area,
 *    pie, donut, radar, funnel, combo, waterfall
 *  - `rows`: a table, first row the header, first column the category — the
 *    shape a CSV paste arrives in; every type can be fed this way
 *  - `points` ([x, y] or [x, y, size]): scatter
 *  - `tree`: treemap, sunburst (or `rows` of path columns + a value column)
 *  - `links`: sankey (or `rows` of source, target, value)
 *  - `values` / `value` with `min`/`max`: gauge
 *  - `rows` of [date, open, close, low, high]: candlestick
 */
export interface ChartData {
  categories?: string[];
  series?: ChartSeries[];
  values?: (number | null)[];
  rows?: (string | number | null)[][];
  points?: number[][];
  tree?: ChartTreeNode[];
  links?: ChartLink[];
  /** gauge value */
  value?: number;
  min?: number;
  max?: number;
  /** categories drawn in the accent colour, the rest muted (single-series bars) */
  highlight?: string[];
  /** printed labels per category, overriding the formatted value (e.g. "$1.2M") */
  labels?: string[];
  /** bullet / kpi / gauge: the goal the value is read against */
  target?: number;
}

export interface ChartColors {
  /** title and strong text */
  text?: string;
  /** axis labels, legend */
  axis?: string;
  /** grid lines */
  grid?: string;
  /** what the chart sits on (slices are outlined in it) */
  background?: string;
  /** bars that are not highlighted, when `data.highlight` is set (and grey series in `editorial`) */
  neutral?: string;
}

/**
 * A design preset: the whole look in one word.
 *  - `clean`: the default — quiet grid, soft rounded marks, labels where they fit
 *  - `bold`: heavier marks, gradients and soft shadows, big confident title — for slides
 *  - `editorial`: magazine — the key series in colour, the rest grey, lines named at their ends
 *  - `minimal`: no grid, no axis lines, direct labels only — for small multiples and dashboards
 */
export const CHART_PRESETS = ['clean', 'bold', 'editorial', 'minimal'] as const;
export type ChartPreset = typeof CHART_PRESETS[number];

export const CHART_ANNOTATIONS = ['target', 'average', 'max', 'min', 'point', 'band', 'callout'] as const;
export type ChartAnnotationKind = typeof CHART_ANNOTATIONS[number];

/**
 * Something drawn over the data to say what matters:
 *  - `target` (or a threshold): a dashed line at `value`, labelled
 *  - `average`: a line at the series mean
 *  - `max` / `min`: a pin on the series' highest / lowest point
 *  - `point`: a pin on category `at` (with `label`)
 *  - `band`: a shaded range `value`…`to` (a goal zone, a forecast period by `at`…`toAt`)
 *  - `callout`: a sentence pinned to category `at` (or the max when absent)
 */
export interface ChartAnnotation {
  kind: ChartAnnotationKind;
  value?: number;
  to?: number;
  /** a category (point, callout, band start) */
  at?: string;
  toAt?: string;
  /** which series (name or index; default the first) */
  series?: string | number;
  label?: string;
  color?: string;
}

export const CHART_ENTRIES = ['auto', 'grow', 'draw', 'sweep', 'fade', 'rise', 'none'] as const;
export type ChartEntry = typeof CHART_ENTRIES[number];
export const CHART_EASINGS = ['smooth', 'snappy', 'gentle', 'spring', 'linear'] as const;
export type ChartEasing = typeof CHART_EASINGS[number];
export const CHART_DURATIONS = ['fast', 'normal', 'slow'] as const;

/**
 * How the chart moves where motion plays (the editor canvas, the interactive HTML
 * page, the presenter, the HTML deck). Static exports (SVG, PNG, PDF) draw the
 * final frame; a PowerPoint export gets an entrance effect on the chart.
 */
export interface ChartAnimation {
  /** the entry: bars `grow`, lines `draw`, slices `sweep`, marks `fade` or `rise` (default `auto`: each type's natural one) */
  entry?: ChartEntry;
  /** ms, or fast (≈500) · normal (≈900) · slow (≈1400) */
  duration?: number | typeof CHART_DURATIONS[number];
  easing?: ChartEasing;
  /** each point / each series a beat after the previous one (default `points`) */
  stagger?: 'none' | 'points' | 'series';
  /** ms before the entry starts */
  delay?: number;
  /** reveal step by step: one series, or one category, per step (presenter →, HTML page click / →) */
  story?: 'series' | 'points';
  /** a caption per story step, shown as the subtitle while that step is on */
  captions?: string[];
}

export interface ChartSpec {
  type?: ChartType;
  /** the look (default `clean`) */
  preset?: ChartPreset;
  /** target lines, max/min pins, callouts, bands */
  annotations?: ChartAnnotation[];
  /** motion; `false` keeps it still everywhere */
  animation?: ChartAnimation | false;
  data: ChartData;
  /** raw ECharts option merged over the compiled one (JSON only) */
  option?: Record<string, unknown>;
  palette?: ChartPaletteName | string[];
  title?: string;
  subtitle?: string;
  /** show the legend; a side places it (default: auto, only for several series) */
  legend?: boolean | 'top' | 'bottom' | 'right';
  /** value labels on marks (default: auto, when they fit) */
  labels?: boolean;
  /** stack the series; `percent` stacks each category to 100% */
  stacked?: boolean | 'percent';
  horizontal?: boolean;
  /** "%", "ms", "$", "€" … — a currency symbol is a prefix, anything else a suffix */
  unit?: string;
  /** smooth lines (default true) */
  smooth?: boolean;
  /** explicit inks; absent = derived from the document theme */
  colors?: ChartColors;
  /** font family for every label; absent = the document font */
  font?: string;
  /** a scale on every font size (default 1) */
  fontScale?: number;
}
