/**
 * Chart data: validation (for documents read from disk or written by an
 * agent), the table view every chart type compiles from, CSV/TSV parsing and
 * chart-type suggestion. Pure — no ECharts in here.
 */
import { parseCsvRows } from '../data/csv.ts';
import {
  CHART_ANNOTATIONS, CHART_DURATIONS, CHART_EASINGS, CHART_ENTRIES, CHART_PALETTES, CHART_PRESETS, CHART_TYPES,
  type ChartAnimation, type ChartAnnotation, type ChartData, type ChartLink, type ChartSeries, type ChartSpec, type ChartTreeNode, type ChartType,
} from './types.ts';

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

const MAX_ROWS = 2000;
const MAX_COLS = 60;
const MAX_STR = 200;

/** "$1,200", "12%", "3.4k", " 7 " → number; anything else → null. */
export function toNum(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  let s = v.trim();
  if (!s) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  s = s.replace(/^[$€£¥₹]|[$€£¥₹%]$/g, '').replace(/[,\s_]/g, '').replace(/^\+/, '');
  let k = 1;
  const suf = /^(-?\d*\.?\d+)([kKmMbB])$/.exec(s);
  if (suf) { s = suf[1]; k = { k: 1e3, m: 1e6, b: 1e9 }[suf[2].toLowerCase() as 'k' | 'm' | 'b']; }
  if (!/^-?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(s)) return null;
  const n = Number(s) * k;
  return Number.isFinite(n) ? (neg ? -n : n) : null;
}

const cell = (v: unknown): string | number | null => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (v === null || v === undefined) return null;
  return String(v).slice(0, MAX_STR);
};
const label = (v: unknown): string => (v === null || v === undefined ? '' : String(v).slice(0, MAX_STR));
const nums = (v: unknown): (number | null)[] => (Array.isArray(v) ? v.slice(0, MAX_ROWS).map(toNum) : []);
const isColour = (s: unknown): s is string =>
  typeof s === 'string' && /^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%]+\)|hsla?\([\d\s.,%deg]+\)|[a-z]{3,20})$/i.test(s.trim());

function cleanTree(v: unknown, depth = 0): ChartTreeNode[] | undefined {
  if (!Array.isArray(v) || depth > 6) return undefined;
  const out: ChartTreeNode[] = [];
  for (const t of v.slice(0, 400)) {
    if (!isObj(t)) continue;
    const n: ChartTreeNode = { name: label(t.name ?? t.label) };
    const val = toNum(t.value);
    if (val !== null) n.value = val;
    const kids = cleanTree(t.children, depth + 1);
    if (kids?.length) n.children = kids;
    out.push(n);
  }
  return out;
}

/** A forgiving, bounded copy of chart data. Never throws. */
export function cleanChartData(raw: unknown): ChartData {
  if (Array.isArray(raw)) return { rows: cleanRows(raw) };
  if (!isObj(raw)) return {};
  const d: ChartData = {};
  if (Array.isArray(raw.categories)) d.categories = raw.categories.slice(0, MAX_ROWS).map(label);
  else if (Array.isArray(raw.labels) && !Array.isArray(raw.values) && !Array.isArray(raw.series)) d.categories = raw.labels.map(label);
  if (Array.isArray(raw.series)) {
    d.series = raw.series.slice(0, MAX_COLS).flatMap((s): ChartSeries[] => {
      if (Array.isArray(s)) return [{ values: nums(s) }];
      if (!isObj(s)) return [];
      const out: ChartSeries = { values: nums(s.values ?? s.data) };
      if (s.name !== undefined) out.name = label(s.name);
      if (s.type === 'bar' || s.type === 'line' || s.type === 'area') out.type = s.type;
      if (s.axis === 'left' || s.axis === 'right') out.axis = s.axis;
      if (isColour(s.color)) out.color = s.color;
      return [out];
    });
  }
  if (Array.isArray(raw.values)) d.values = nums(raw.values);
  if (Array.isArray(raw.rows)) d.rows = cleanRows(raw.rows);
  if (Array.isArray(raw.points)) {
    d.points = raw.points.slice(0, MAX_ROWS).filter(Array.isArray)
      .map((p) => (p as unknown[]).slice(0, 3).map((x) => toNum(x) ?? 0));
  }
  const tree = cleanTree(raw.tree);
  if (tree?.length) d.tree = tree;
  if (Array.isArray(raw.links)) {
    d.links = raw.links.slice(0, MAX_ROWS).flatMap((l): ChartLink[] => {
      if (!isObj(l)) return [];
      const value = toNum(l.value);
      return l.source !== undefined && l.target !== undefined && value !== null
        ? [{ source: label(l.source), target: label(l.target), value }] : [];
    });
  }
  for (const k of ['value', 'min', 'max', 'target'] as const) {
    const n = toNum(raw[k]);
    if (n !== null) d[k] = n;
  }
  if (Array.isArray(raw.highlight)) d.highlight = raw.highlight.map(label);
  if (Array.isArray(raw.labels) && (Array.isArray(raw.values) || Array.isArray(raw.series) || d.categories && raw.categories)) {
    d.labels = raw.labels.map(label);
  }
  return d;
}

function cleanRows(v: unknown[]): (string | number | null)[][] {
  return v.slice(0, MAX_ROWS + 1).filter(Array.isArray).map((r) => (r as unknown[]).slice(0, MAX_COLS).map(cell));
}

// ───────────────────────────────────────────────── option sanitising

const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype', 'link', 'sublink', 'url', 'href', 'graphic', 'renderItem']);

/**
 * A raw ECharts override, reduced to plain JSON: no functions, no prototype
 * keys, no links or external images, bounded depth and size. Returns
 * undefined for anything that is not an object.
 */
export function sanitizeOption(raw: unknown): Record<string, unknown> | undefined {
  let budget = 20000;
  const walk = (v: unknown, depth: number): unknown => {
    if (--budget < 0 || depth > 12) return undefined;
    if (v === null) return null;
    switch (typeof v) {
      case 'number': return Number.isFinite(v) ? v : undefined;
      case 'boolean': return v;
      case 'string': return /^\s*(image:\/\/|javascript:|data:text\/html)/i.test(v) ? undefined : v.slice(0, 2000);
      case 'object': {
        if (Array.isArray(v)) return v.slice(0, 5000).map((x) => walk(x, depth + 1)).filter((x) => x !== undefined);
        const out: Record<string, unknown> = {};
        for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
          if (BAD_KEYS.has(k)) continue;
          const c = walk(x, depth + 1);
          if (c !== undefined) out[k] = c;
        }
        return out;
      }
      default: return undefined;
    }
  };
  if (!isObj(raw)) return undefined;
  const out = walk(raw, 0) as Record<string, unknown>;
  return Object.keys(out).length ? out : undefined;
}

/** Validate and repair a chart spec (`DNode.chart`). Undefined when there is nothing chart-like. */
export function normalizeChartSpec(raw: unknown): ChartSpec | undefined {
  if (!isObj(raw)) return undefined;
  const spec: ChartSpec = { data: cleanChartData(raw.data ?? {}) };
  const type = typeof raw.type === 'string' ? resolveChartType(raw.type) : undefined;
  if (type) spec.type = type;
  const option = sanitizeOption(raw.option);
  if (option) spec.option = option;
  if (typeof raw.palette === 'string' && (CHART_PALETTES as readonly string[]).includes(raw.palette)) spec.palette = raw.palette as ChartSpec['palette'];
  else if (Array.isArray(raw.palette)) {
    const cols = raw.palette.filter(isColour).slice(0, 24);
    if (cols.length) spec.palette = cols;
  }
  for (const k of ['title', 'subtitle', 'unit', 'font'] as const) {
    if (typeof raw[k] === 'string' && raw[k]) spec[k] = String(raw[k]).slice(0, k === 'unit' ? 12 : 200);
  }
  if (typeof raw.legend === 'boolean' || raw.legend === 'top' || raw.legend === 'bottom' || raw.legend === 'right') spec.legend = raw.legend;
  for (const k of ['labels', 'stacked', 'horizontal', 'smooth'] as const) {
    if (typeof raw[k] === 'boolean') spec[k] = raw[k] as boolean;
  }
  if (raw.stacked === 'percent' || raw.stacked === '100%' || raw.stacked === 'normalized') spec.stacked = 'percent';
  if (typeof raw.preset === 'string' && (CHART_PRESETS as readonly string[]).includes(raw.preset.toLowerCase())) spec.preset = raw.preset.toLowerCase() as ChartSpec['preset'];
  const ann = cleanAnnotations(raw.annotations);
  if (ann?.length) spec.annotations = ann;
  const anim = cleanAnimation(raw.animation);
  if (anim !== undefined) spec.animation = anim;
  const fs = toNum(raw.fontScale);
  if (fs !== null) spec.fontScale = Math.max(0.5, Math.min(3, fs));
  if (isObj(raw.colors)) {
    const c: NonNullable<ChartSpec['colors']> = {};
    for (const k of ['text', 'axis', 'grid', 'background', 'neutral'] as const) if (isColour(raw.colors[k])) c[k] = raw.colors[k] as string;
    if (Object.keys(c).length) spec.colors = c;
  }
  if (spec.horizontal === undefined && spec.type === 'bar' && barsWantSide(chartTable(spec.data).cats)) spec.horizontal = true;
  return spec;
}

/**
 * Bar categories whose names cannot sit under their bars: along the bottom a
 * name gets one bar's width, so twelve product areas of 20-30 characters broke
 * mid-word and most were hidden. Down the side they get a third of the chart.
 * Only when `horizontal` is not given.
 */
export function barsWantSide(cats: readonly unknown[]): boolean {
  const n = cats.length;
  const longest = cats.reduce<number>((m, c) => Math.max(m, String(c ?? '').length), 0);
  return longest > 24 || (n >= 6 && longest > 14) || (n >= 10 && longest > 9);
}

const ANN_ALIASES: Record<string, ChartAnnotation['kind']> = {
  goal: 'target', threshold: 'target', line: 'target', benchmark: 'target', limit: 'target',
  mean: 'average', avg: 'average', highest: 'max', peak: 'max', lowest: 'min', trough: 'min',
  highlight: 'point', pin: 'point', marker: 'point', range: 'band', zone: 'band', note: 'callout', text: 'callout',
};

/** Annotations, bounded and repaired: unknown kinds dropped, at most 12. */
export function cleanAnnotations(v: unknown): ChartAnnotation[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: ChartAnnotation[] = [];
  for (const a of v.slice(0, 12)) {
    if (!isObj(a)) continue;
    const k = typeof a.kind === 'string' ? a.kind.toLowerCase() : typeof a.type === 'string' ? (a.type as string).toLowerCase() : '';
    const kind = (CHART_ANNOTATIONS as readonly string[]).includes(k) ? k as ChartAnnotation['kind'] : ANN_ALIASES[k];
    if (!kind) continue;
    const n: ChartAnnotation = { kind };
    const value = toNum(a.value);
    if (value !== null) n.value = value;
    const to = toNum(a.to);
    if (to !== null) n.to = to;
    if (a.at !== undefined && a.at !== null) n.at = label(a.at);
    if (a.toAt !== undefined && a.toAt !== null) n.toAt = label(a.toAt);
    if (typeof a.series === 'number' && Number.isInteger(a.series) && a.series >= 0) n.series = a.series;
    else if (typeof a.series === 'string') n.series = label(a.series);
    if (typeof a.label === 'string' && a.label) n.label = a.label.slice(0, 120);
    else if (typeof a.text === 'string' && a.text) n.label = a.text.slice(0, 120);
    if (isColour(a.color)) n.color = a.color;
    // a line needs its value; a point or callout without `at` pins the max
    if ((kind === 'target' || kind === 'band') && n.value === undefined && !(kind === 'band' && n.at)) continue;
    out.push(n);
  }
  return out;
}

/** Animation settings: `false` (still), `true` (the defaults) or a bounded object. */
export function cleanAnimation(v: unknown): ChartAnimation | false | undefined {
  if (v === false || v === 'none' || v === 'off') return false;
  if (v === true || v === 'auto' || v === 'on') return {};
  if (typeof v === 'string' && (CHART_ENTRIES as readonly string[]).includes(v)) return { entry: v as ChartAnimation['entry'] };
  if (!isObj(v)) return undefined;
  const a: ChartAnimation = {};
  if (typeof v.entry === 'string' && (CHART_ENTRIES as readonly string[]).includes(v.entry)) a.entry = v.entry as ChartAnimation['entry'];
  if (typeof v.duration === 'string' && (CHART_DURATIONS as readonly string[]).includes(v.duration)) a.duration = v.duration as ChartAnimation['duration'];
  else { const d = toNum(v.duration); if (d !== null) a.duration = Math.max(0, Math.min(6000, Math.round(d))); }
  if (typeof v.easing === 'string' && (CHART_EASINGS as readonly string[]).includes(v.easing)) a.easing = v.easing as ChartAnimation['easing'];
  if (v.stagger === 'none' || v.stagger === 'points' || v.stagger === 'series') a.stagger = v.stagger;
  else if (v.stagger === false) a.stagger = 'none';
  const delay = toNum(v.delay);
  if (delay !== null) a.delay = Math.max(0, Math.min(10000, Math.round(delay)));
  if (v.story === 'series' || v.story === 'points') a.story = v.story;
  else if (v.story === true) a.story = 'series';
  if (Array.isArray(v.captions)) a.captions = v.captions.slice(0, 60).map((c) => label(c).slice(0, 160));
  if (a.entry === 'none' && !a.story) return false;
  return a;
}

const TYPE_ALIASES: Record<string, ChartType> = {
  column: 'bar', columns: 'bar', bars: 'bar', hbar: 'bar', histogram: 'bar',
  lines: 'line', timeseries: 'line', trend: 'line',
  stackedarea: 'area', areachart: 'area',
  doughnut: 'donut', ring: 'donut', piechart: 'pie',
  bubble: 'scatter', points: 'scatter', xy: 'scatter',
  spider: 'radar', web: 'radar',
  pipeline: 'funnel', conversion: 'funnel',
  meter: 'gauge', dial: 'gauge', progress: 'gauge',
  lollipops: 'lollipop', dotplot: 'lollipop', stick: 'lollipop', cleveland: 'lollipop',
  slopegraph: 'slope', slopechart: 'slope', beforeafter: 'slope', dumbbell: 'slope',
  bulletchart: 'bullet', bullets: 'bullet', target: 'bullet', actualvstarget: 'bullet',
  sparkline: 'kpi', stat: 'kpi', kpitile: 'kpi', bignumber: 'kpi', metric: 'kpi',
  matrix: 'heatmap', heat: 'heatmap',
  tree: 'treemap', hierarchy: 'treemap',
  flow: 'sankey', alluvial: 'sankey',
  radialtree: 'sunburst', ohlc: 'candlestick', stock: 'candlestick', candle: 'candlestick',
  bridge: 'waterfall', mixed: 'combo', barline: 'combo', dual: 'combo',
};

/** A chart type, or a familiar synonym for one ("doughnut", "column", "ohlc"). */
export function resolveChartType(v: string): ChartType | undefined {
  const k = v.toLowerCase().replace(/[^a-z]/g, '');
  if ((CHART_TYPES as readonly string[]).includes(k)) return k as ChartType;
  return TYPE_ALIASES[k];
}

// ───────────────────────────────────────────────── the table view

export interface ChartTable {
  cats: string[];
  series: ChartSeries[];
  /** the header of the category column, when the data came as rows */
  catName?: string;
}

/** Does the first row of a table look like a header (text over numbers)? */
function hasHeader(rows: (string | number | null)[][]): boolean {
  if (rows.length < 2) return false;
  const first = rows[0];
  const rest = first.slice(1);
  if (rest.length && rest.every((c) => toNum(c) === null && c !== null && c !== '')) return true;
  // an empty corner cell over a column of labels: a matrix header
  if ((first[0] === '' || first[0] === null) && rows.slice(1).every((r) => toNum(r[0]) === null)) return true;
  // "Region, 2025, 2026": year columns over values that are not years
  const year = (c: unknown) => { const n = toNum(c); return n !== null && Number.isInteger(n) && n >= 1900 && n <= 2100; };
  if (typeof first[0] === 'string' && toNum(first[0]) === null && rest.length && rest.every(year)
    && rows.slice(1).some((r) => r.slice(1).some((c) => toNum(c) !== null && !year(c)))) return true;
  return first.every((c) => typeof c === 'string' && toNum(c) === null) && rows.slice(1).some((r) => r.slice(1).some((c) => toNum(c) !== null));
}

/** Header and body of `rows` (a header is invented when there is none). */
export function splitRows(rows: (string | number | null)[][]): { header: string[]; body: (string | number | null)[][] } {
  const cols = Math.max(0, ...rows.map((r) => r.length));
  if (hasHeader(rows)) return { header: Array.from({ length: cols }, (_, i) => label(rows[0][i]) || `Series ${i}`), body: rows.slice(1) };
  return { header: Array.from({ length: cols }, (_, i) => (i === 0 ? '' : `Series ${i}`)), body: rows };
}

/** Categories and numeric series, whichever shape the data came in. */
export function chartTable(d: ChartData): ChartTable {
  if (d.series?.length || d.values?.length) {
    const series = d.series?.length ? d.series : [{ values: d.values ?? [] }];
    const n = Math.max(0, ...series.map((s) => s.values.length));
    const cats = d.categories?.length ? d.categories.slice() : Array.from({ length: n }, (_, i) => String(i + 1));
    return { cats, series };
  }
  if (d.rows?.length) {
    const { header, body } = splitRows(d.rows);
    const cats = body.map((r) => label(r[0]));
    const series: ChartSeries[] = [];
    for (let j = 1; j < header.length; j++) {
      const values = body.map((r) => toNum(r[j]));
      if (values.some((v) => v !== null)) series.push({ name: header[j], values });
    }
    // a single column of numbers: the row index is the category
    if (!series.length && header.length === 1) {
      return { cats: body.map((_, i) => String(i + 1)), series: [{ name: header[0] || undefined, values: body.map((r) => toNum(r[0])) }] };
    }
    return { cats, series, catName: header[0] || undefined };
  }
  if (d.categories?.length) return { cats: d.categories, series: [] };
  return { cats: [], series: [] };
}

/** Hierarchy from `tree`, or from rows of path columns ending in a value. */
export function chartTree(d: ChartData): ChartTreeNode[] {
  if (d.tree?.length) return d.tree;
  if (d.rows?.length) {
    const { body } = splitRows(d.rows);
    const root: ChartTreeNode = { name: '', children: [] };
    for (const r of body) {
      const value = toNum(r[r.length - 1]);
      const path = r.slice(0, -1).map(label).filter(Boolean);
      if (value === null || !path.length) continue;
      let at = root;
      path.forEach((name, i) => {
        at.children ??= [];
        let next = at.children.find((c) => c.name === name);
        if (!next) { next = { name }; at.children.push(next); }
        if (i === path.length - 1) next.value = (next.value ?? 0) + value;
        at = next;
      });
    }
    return root.children ?? [];
  }
  const t = chartTable(d);
  return t.cats.map((name, i) => ({ name, value: t.series[0]?.values[i] ?? 0 }));
}

/** Flows from `links`, or rows of source, target, value. */
export function chartLinks(d: ChartData): ChartLink[] {
  if (d.links?.length) return d.links;
  if (!d.rows?.length) return [];
  const { body } = splitRows(d.rows);
  return body.flatMap((r) => {
    const v = toNum(r[2]);
    return r.length >= 3 && v !== null ? [{ source: label(r[0]), target: label(r[1]), value: v }] : [];
  });
}

/** Scatter points: [x, y, size?] plus an optional name / group each. */
export function chartPoints(d: ChartData): { x: number; y: number; size?: number; name?: string; group?: string }[] {
  if (d.points?.length) return d.points.map((p) => ({ x: p[0] ?? 0, y: p[1] ?? 0, ...(p.length > 2 ? { size: p[2] } : {}) }));
  if (d.rows?.length) {
    const { body } = splitRows(d.rows);
    const named = body.some((r) => toNum(r[0]) === null && r[0] !== null && r[0] !== '');
    const pts = body.flatMap((r) => {
      const o = named ? 1 : 0;
      const x = toNum(r[o]); const y = toNum(r[o + 1]); const s = toNum(r[o + 2]);
      return x === null || y === null ? [] : [{ x, y, ...(s !== null ? { size: s } : {}), ...(named ? { name: label(r[0]) } : {}) }];
    });
    // few distinct names over many points: they are groups, one series each
    const names = new Set(pts.map((p) => p.name));
    if (named && names.size <= 8 && names.size < pts.length) return pts.map((p) => ({ ...p, group: p.name }));
    return pts;
  }
  const t = chartTable(d);
  const xs = t.cats.map(toNum);
  return t.series.flatMap((s) => s.values.flatMap((y, i) => (y === null ? [] : [{ x: xs[i] ?? i, y, group: s.name }])));
}

// ───────────────────────────────────────────────── CSV, suggestion

/** Parse pasted CSV / TSV text into table rows (numbers stay strings; compile parses them). */
export function rowsFromCsv(text: string): (string | number | null)[][] {
  return parseCsvRows(text).slice(0, MAX_ROWS + 1).map((r) => r.slice(0, MAX_COLS).map((c) => c.trim()));
}

/** Does pasted text look like a small table of numbers worth charting? */
export function looksLikeChartData(text: string): boolean {
  const s = text.trim();
  if (!s || s.length > 200_000 || !/\n/.test(s) || /^\s*[{<[]/.test(s)) return false;
  const rows = rowsFromCsv(s);
  if (rows.length < 2) return false;
  const cols = rows[0].length;
  if (cols < 2 || rows.some((r) => Math.abs(r.length - cols) > 0)) return false;
  const body = hasHeader(rows) ? rows.slice(1) : rows;
  let numeric = 0;
  let total = 0;
  for (const r of body) for (const c of r.slice(1)) { total++; if (toNum(c) !== null) numeric++; }
  return total > 0 && numeric / total >= 0.8;
}

const DATE_LIKE = /^(\d{4}([-/.]\d{1,2}([-/.]\d{1,2})?)?|q[1-4]\b.*|(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b.*|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|(mon|tue|wed|thu|fri|sat|sun)[a-z]*|w(ee)?k\s*\d+|h[12]\b.*|fy\d+.*)$/i;

/** The chart that answers the obvious question about this data. */
export function suggestChartType(d: ChartData): ChartType {
  if (d.links?.length) return 'sankey';
  if (d.tree?.length) return 'treemap';
  if (d.points?.length) return 'scatter';
  if (d.value !== undefined && !d.values && !d.series && !d.rows) return 'gauge';
  if (d.rows?.length) {
    const { header, body } = splitRows(d.rows);
    const lower = header.map((h) => h.toLowerCase());
    if (header.length === 3 && /source|from/.test(lower[0]) && /target|to/.test(lower[1])) return 'sankey';
    if (header.length >= 5 && ['open', 'close', 'low', 'high'].every((k) => lower.includes(k))) return 'candlestick';
    if (body.length && body.every((r) => toNum(r[0]) !== null) && header.length >= 2 && header.length <= 4 && body.length > 3) return 'scatter';
  }
  const t = chartTable(d);
  const dates = t.cats.length >= 3 && t.cats.filter((c) => DATE_LIKE.test(c.trim())).length / t.cats.length > 0.7;
  if (dates && t.cats.length > 4) return 'line';
  if (t.series.length === 1 && t.cats.length <= 6 && t.series[0].values.every((v) => v === null || v >= 0)) {
    const sum = t.series[0].values.reduce<number>((a, v) => a + (v ?? 0), 0);
    // shares of a whole: percentages that add up to ~100
    if (Math.abs(sum - 100) < 1.5 || Math.abs(sum - 1) < 0.02) return 'donut';
  }
  return 'bar';
}

/** A chart spec from pasted CSV / TSV text. */
export function chartFromCsv(text: string, type?: ChartType): ChartSpec {
  const data: ChartData = { rows: rowsFromCsv(text) };
  return { type: type ?? suggestChartType(data), data };
}

/** The data as CSV text, for the inspector's editor. */
export function chartDataToCsv(d: ChartData): string {
  const q = (v: unknown): string => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  if (d.rows?.length) return d.rows.map((r) => r.map(q).join(',')).join('\n');
  if (d.links?.length) return ['source,target,value', ...d.links.map((l) => [l.source, l.target, l.value].map(q).join(','))].join('\n');
  if (d.points?.length) return ['x,y,size', ...d.points.map((p) => p.map(q).join(','))].join('\n');
  if (d.tree?.length) {
    const lines: string[][] = [];
    const walk = (ns: ChartTreeNode[], path: string[]) => {
      for (const n of ns) {
        if (n.children?.length) walk(n.children, [...path, n.name]);
        else lines.push([...path, n.name, String(n.value ?? 0)]);
      }
    };
    walk(d.tree, []);
    const depth = Math.max(...lines.map((l) => l.length));
    const head = [...Array.from({ length: depth - 1 }, (_, i) => `level ${i + 1}`), 'value'];
    return [head, ...lines.map((l) => [...l.slice(0, -1), ...Array(depth - l.length).fill(''), l[l.length - 1]])].map((r) => r.map(q).join(',')).join('\n');
  }
  if (d.value !== undefined && !d.series && !d.values) return `value\n${d.value}`;
  const t = chartTable(d);
  return [
    ['', ...t.series.map((s, i) => s.name ?? `Series ${i + 1}`)].map(q).join(','),
    ...t.cats.map((c, i) => [c, ...t.series.map((s) => s.values[i] ?? '')].map(q).join(',')),
  ].join('\n');
}

/** A sample chart: what a fresh chart node draws until it is given data. */
export const SAMPLE_CHART: ChartSpec = {
  type: 'bar',
  data: {
    categories: ['Q1', 'Q2', 'Q3', 'Q4'],
    series: [{ name: '2025', values: [42, 58, 51, 74] }, { name: '2026', values: [48, 66, 63, 88] }],
  },
};
