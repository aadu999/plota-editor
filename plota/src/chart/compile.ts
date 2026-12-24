/**
 * Chart spec → Apache ECharts option, with Plota's defaults.
 *
 * Pure and synchronous (no ECharts import), so it is unit-tested directly and
 * shared by the canvas, every exporter, the MCP server and the CLI. The look:
 * the document's font and inks, a palette taken from the document theme,
 * rounded marks, a quiet grid, value labels where they fit, a legend only when
 * there is more than one series — tuned per design preset (`clean`, `bold`,
 * `editorial`, `minimal`). Annotations (target lines, max/min pins, callouts,
 * bands) say what matters.
 *
 * Motion: without a `motion` argument the option is still (`animation:false`)
 * — what every static export draws. With one, the option carries the entry
 * (grow, draw, sweep), its easing, duration and stagger; ECharts plays it in a
 * live instance, and its server-side renderer writes it as CSS keyframes, so
 * the same option animates the canvas, the HTML page and the presenter. A
 * `frame` renders one step of a story reveal: the steps before it still, the
 * step itself entering, the rest not drawn yet (on fixed axes, so nothing
 * jumps between steps).
 */
import type { NodeStyle, Theme } from '../engine/types.ts';
import { FLOW_SPECTRUM } from '../style/edgeFlow.ts';
import { fontStack } from '../style/fontStack.ts';
import { deltaE, isHex, luminance, mix, parseHex } from '../colour/space.ts';
import type { ChartAnimation, ChartAnnotation, ChartPreset, ChartSeries, ChartSpec, ChartType } from './types.ts';
import { chartLinks, chartPoints, chartTable, chartTree, splitRows, toNum } from './data.ts';
import { CHART_FONT, chartTypeOf, formatValue } from './format.ts';

// the light half lives in format.ts (the app's first chunk needs it); this module loads with ECharts
export { CHART_FONT, chartTypeOf, formatValue };

type O = Record<string, unknown>;


/** Everything the compiler needs to know about where the chart is drawn. */
export interface ChartEnv {
  width: number;
  height: number;
  /** strong text: title, labels on light marks */
  ink: string;
  /** axis labels, legend, subtitle */
  mute: string;
  /** grid lines, tracks */
  grid: string;
  /** what the chart sits on */
  bg: string;
  dark: boolean;
  font: string;
  /** the document's own series colours */
  themePalette: string[];
}

/** Ask for a moving chart: the entry (and, for a story, which step is on). */
export interface ChartMotion {
  /** the story step drawn (0-based); absent: the whole chart enters */
  frame?: number;
}

// `brand` is ordered so neighbours stay apart for colour-blind readers (validated:
// adjacent CVD ΔE ≥ 8); `vivid` is a validated categorical set with its own dark steps
const NAMED: Record<string, string[]> = {
  brand: ['#2563EB', '#14B8A6', '#F59E0B', '#E11D48', '#8B5CF6', '#F97316', '#0EA5E9', '#84CC16', '#64748B'],
  vivid: ['#257DE0', '#F47230', '#00B894', '#F2A600', '#EE7FAC', '#008A17', '#6A4CE2', '#EC4647'],
  spectrum: [...FLOW_SPECTRUM],
  cool: ['#1D4ED8', '#0EA5E9', '#14B8A6', '#6366F1', '#38BDF8', '#2DD4BF', '#818CF8'],
  warm: ['#DC2626', '#F97316', '#F59E0B', '#E11D48', '#D97706', '#FB7185', '#FBBF24'],
};
const VIVID_DARK = ['#338CED', '#E76624', '#00A888', '#D28E05', '#E24D8B', '#0AAC23', '#9887EF', '#EB6263'];

/** Colours that read as different series: near-duplicates (ΔE < 12) dropped. */
function distinct(list: string[]): string[] {
  const out: string[] = [];
  for (const c of list) {
    if (!isHex(c)) { out.push(c); continue; }
    if (out.every((o) => !isHex(o) || deltaE(o, c) >= 12)) out.push(c);
  }
  return out;
}

/** The series colours for a spec in an environment. */
export function chartPalette(spec: Pick<ChartSpec, 'palette'>, env: Pick<ChartEnv, 'themePalette' | 'bg' | 'dark'>): string[] {
  const p = spec.palette;
  if (Array.isArray(p) && p.length) return p;
  if (p === 'mono') {
    const base = distinct(env.themePalette)[0] ?? '#2563EB';
    return [0, 0.22, 0.4, 0.55, 0.68, 0.78].map((t) => (isHex(env.bg) ? mix(base, env.bg, t) : base));
  }
  if (p === 'vivid') return env.dark ? VIVID_DARK : NAMED.vivid;
  if (typeof p === 'string' && NAMED[p]) return NAMED[p];
  const own = distinct(env.themePalette.filter(Boolean));
  if (own.length >= 3) {
    // a dark canvas needs the lighter half of a palette authored for paper
    return env.dark ? own.map((c) => (isHex(c) && luminance(c) < 0.12 ? mix(c, '#FFFFFF', 0.35) : c)) : own;
  }
  return NAMED.brand;
}

/** The environment for a document theme (and, optionally, the node's own style). */
export function chartEnv(theme: Theme | undefined, w: number, h: number, style?: NodeStyle): ChartEnv {
  const proc = theme?.node?.process ?? {};
  const fill = style?.fill && style.fill !== 'none' && isHex(style.fill) ? style.fill : undefined;
  const bg = fill ?? (isHex(theme?.canvasBg) ? theme!.canvasBg : '#FFFFFF');
  const dark = luminance(bg) < 0.3;
  const ink = style?.color ?? (dark ? '#E6EDF6' : proc.color && isHex(proc.color) && luminance(proc.color) < 0.3 ? proc.color : '#0B1F3A');
  const mute = dark ? '#9AA8BA' : proc.bodyColor && isHex(proc.bodyColor) && luminance(proc.bodyColor) < 0.35 ? proc.bodyColor : '#5B6B80';
  const grid = dark ? mix(bg, '#FFFFFF', 0.14) : mix(bg, '#0B1F3A', 0.09);
  return {
    width: w, height: h, ink, mute, grid, bg, dark,
    font: style?.fontFamily ?? proc.fontFamily ?? CHART_FONT,
    themePalette: theme?.palette ?? [],
  };
}

// ───────────────────────────────────────────────── numbers

/** 6.4%, 18%, 0.5% */
const pct = (v: number): string => `${v >= 10 || v === 0 ? Math.round(v) : v.toFixed(1).replace(/\.0$/, '')}%`;

const rgba = (c: string, a: number): string => {
  const p = parseHex(c);
  return p ? `rgba(${p[0]},${p[1]},${p[2]},${a})` : c;
};

/** Readable text on a fill. */
const inkOn = (fill: string, light = '#FFFFFF', dark = '#0B1F3A'): string =>
  isHex(fill) && luminance(fill) > 0.42 ? dark : light;

const niceMax = (v: number): number => {
  if (v <= 0) return 1;
  const e = 10 ** Math.floor(Math.log10(v));
  return [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].map((k) => k * e).find((k) => k >= v) ?? v;
};

const r1 = (v: number): number => Math.round(v * 10) / 10;

// ───────────────────────────────────────────────── merge

const isPlain = (v: unknown): v is O => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Deep merge: objects merge, arrays of objects merge index by index, the rest is replaced. */
export function mergeOption(base: unknown, over: unknown): unknown {
  if (isPlain(base) && isPlain(over)) {
    const out: O = { ...base };
    for (const [k, v] of Object.entries(over)) out[k] = k in base ? mergeOption(base[k], v) : v;
    return out;
  }
  if (Array.isArray(base) && Array.isArray(over) && over.every(isPlain)) {
    const n = Math.max(base.length, over.length);
    return Array.from({ length: n }, (_, i) => (i < over.length ? (i < base.length ? mergeOption(base[i], over[i]) : over[i]) : base[i]));
  }
  if (isPlain(over) && Array.isArray(base)) return base.map((b) => mergeOption(b, over));
  return over;
}

// ───────────────────────────────────────────────── presets

/** What a design preset decides. */
interface Look {
  /** bar corner radius (px at scale 1) */
  radius: number;
  /** widest bar (px at scale 1) */
  barMax: number;
  /** vertical gradient on bars */
  gradient: boolean;
  /** soft drop shadow under marks */
  shadow: boolean;
  lineWidth: number;
  symbol: number;
  grid: 'solid' | 'dashed' | 'none';
  /** draw the category axis line (the zero baseline) */
  axisLine: boolean;
  /** show value-axis tick labels */
  valueAxis: boolean;
  titleSize: number;
  titleWeight: number;
  /** labels on marks in the strong ink */
  labelInk: boolean;
  /** every series but the key one in the neutral grey */
  focus: boolean;
  /** lines named at their ends instead of a legend */
  endLabels: boolean;
  /** area fill strength (top, bottom) */
  area: [number, number];
}

const LOOKS: Record<ChartPreset, Look> = {
  clean: { radius: 4, barMax: 44, gradient: false, shadow: false, lineWidth: 2.6, symbol: 7, grid: 'solid', axisLine: true, valueAxis: true, titleSize: 15.5, titleWeight: 700, labelInk: false, focus: false, endLabels: false, area: [0.34, 0.02] },
  bold: { radius: 7, barMax: 56, gradient: true, shadow: true, lineWidth: 3.4, symbol: 8, grid: 'dashed', axisLine: true, valueAxis: true, titleSize: 18, titleWeight: 800, labelInk: true, focus: false, endLabels: false, area: [0.5, 0.04] },
  editorial: { radius: 1, barMax: 36, gradient: false, shadow: false, lineWidth: 2.4, symbol: 6, grid: 'dashed', axisLine: true, valueAxis: true, titleSize: 17, titleWeight: 800, labelInk: true, focus: true, endLabels: true, area: [0.22, 0] },
  minimal: { radius: 3, barMax: 40, gradient: false, shadow: false, lineWidth: 2.2, symbol: 6, grid: 'none', axisLine: false, valueAxis: false, titleSize: 14, titleWeight: 650, labelInk: false, focus: false, endLabels: true, area: [0.2, 0] },
};

// ───────────────────────────────────────────────── motion

const DURATION = { fast: 520, normal: 900, slow: 1400 } as const;
const EASING: Record<NonNullable<ChartAnimation['easing']>, string> = {
  smooth: 'cubicOut', snappy: 'quinticOut', gentle: 'sinusoidalInOut',
  // a small overshoot: marks land and settle
  spring: 'cubic-bezier(0.34,1.4,0.64,1)', linear: 'linear',
};

/** The resolved timing of a spec's entry (also what the HTML page's wrapper fade uses). */
export function chartTiming(spec: ChartSpec): { duration: number; delay: number; easing: string; entry: string; stagger: string } {
  const a = spec.animation || {};
  const type = chartTypeOf(spec);
  const base = ['line', 'area', 'slope', 'kpi'].includes(type) ? 1100 : ['pie', 'donut', 'sunburst', 'gauge'].includes(type) ? 1000 : 900;
  const duration = typeof a.duration === 'number' ? a.duration : a.duration ? DURATION[a.duration] : base;
  return { duration, delay: a.delay ?? 0, easing: EASING[a.easing ?? 'smooth'], entry: a.entry ?? 'auto', stagger: a.stagger ?? 'points' };
}

/** Steps of a story reveal (1 when the chart has no story). */
export function chartStorySteps(spec: ChartSpec): number {
  const a = spec.animation;
  if (!a || !a.story) return 1;
  const type = chartTypeOf(spec);
  const t = chartTable(spec.data);
  if (a.story === 'series') {
    if (['bar', 'line', 'area', 'combo', 'radar'].includes(type)) return Math.max(1, Math.min(24, t.series.length));
    if (type === 'slope') return Math.max(1, Math.min(24, t.cats.length));
    return 1;
  }
  if (['bar', 'line', 'area', 'combo', 'lollipop', 'pie', 'donut', 'funnel', 'waterfall', 'bullet'].includes(type)) return Math.max(1, Math.min(40, t.cats.length));
  if (type === 'slope') return Math.max(1, Math.min(24, t.cats.length));
  return 1;
}

// ───────────────────────────────────────────────── compile

interface Ctx {
  spec: ChartSpec;
  env: ChartEnv;
  type: ChartType;
  look: Look;
  preset: ChartPreset;
  colors: string[];
  s: number;
  unit: string;
  fmt: (v: unknown) => string;
  fmtAxis: (v: unknown) => string;
  font: string;
  ink: string;
  mute: string;
  grid: string;
  bg: string;
  /** the grey of series and bars that are not the point */
  neutral: string;
  /** where the plotting area starts below the title (and top legend) */
  top: number;
  bottom: number;
  legend: false | 'top' | 'bottom' | 'right';
  /** the story step drawn, when this is one frame of a story */
  frame?: number;
  story?: 'series' | 'points';
  /** motion on */
  moving: boolean;
  /** the chart's title (a KPI draws its own) */
  heading: string;
}


/** Number of series a spec draws (drives the legend default). */
function seriesCount(spec: ChartSpec, type: ChartType): number {
  if (type === 'scatter') return new Set(chartPoints(spec.data).map((p) => p.group ?? '')).size;
  if (['treemap', 'sunburst', 'sankey', 'gauge', 'candlestick', 'heatmap', 'waterfall', 'funnel', 'pie', 'donut', 'lollipop', 'slope', 'bullet', 'kpi'].includes(type)) return 1;
  return chartTable(spec.data).series.length;
}

/** Does the data hold anything to draw? */
function hasData(spec: ChartSpec, type: ChartType): boolean {
  const d = spec.data ?? {};
  if (type === 'gauge') return d.value !== undefined || chartTable(d).series.some((s) => s.values.some((v) => v !== null));
  if (type === 'sankey') return chartLinks(d).length > 0;
  if (type === 'treemap' || type === 'sunburst') return chartTree(d).length > 0;
  if (type === 'scatter') return chartPoints(d).length > 0;
  if (type === 'candlestick') return (d.rows?.length ?? 0) > 1;
  return chartTable(d).series.some((s) => s.values.some((v) => v !== null));
}

/** Width of a label in px (Inter-ish average advance), for layout guesses. */
const textW = (t: string, size: number): number => t.length * size * 0.56;

/** Lines named at their ends instead of a legend (editorial / minimal, 2–6 series). */
function wantsEndLabels(spec: ChartSpec, type: ChartType, look: Look, n: number): boolean {
  return look.endLabels && (type === 'line' || type === 'area') && n >= 1 && n <= 6 && spec.legend === undefined;
}

export function compileChart(spec: ChartSpec, env: ChartEnv, titleFallback?: string, motion?: ChartMotion): O {
  const type = chartTypeOf(spec);
  const preset: ChartPreset = spec.preset ?? 'clean';
  const look = LOOKS[preset] ?? LOOKS.clean;
  // type scales with the chart, but never below a readable 10 px label
  const s = Math.max(0.9, Math.min(1.5, Math.min(env.width / 520, env.height / 320))) * (spec.fontScale ?? 1);
  const unit = spec.stacked === 'percent' && ['bar', 'area', 'line', 'combo'].includes(type) ? '%' : spec.unit ?? '';
  const ink = spec.colors?.text ?? env.ink;
  const mute = spec.colors?.axis ?? env.mute;
  const grid = spec.colors?.grid ?? env.grid;
  const bg = spec.colors?.background ?? env.bg;
  const font = fontStack(spec.font ?? env.font) ?? CHART_FONT;
  const n = seriesCount(spec, type);
  const moving = !!motion && spec.animation !== false;
  const steps = moving ? chartStorySteps(spec) : 1;
  const frame = moving && steps > 1 && motion?.frame !== undefined ? Math.max(0, Math.min(steps - 1, motion.frame)) : undefined;
  const story = frame !== undefined && spec.animation ? spec.animation.story : undefined;
  const captions = spec.animation ? spec.animation.captions : undefined;
  // a story step's caption is the subtitle while that step is on
  const subtitle = frame !== undefined && captions?.[frame] ? captions[frame] : spec.subtitle ?? '';
  const title = type === 'kpi' ? '' : spec.title ?? titleFallback ?? '';
  const ends = wantsEndLabels(spec, type, look, n);
  const legendDefault = ['pie', 'donut'].includes(type) ? spec.labels === false
    : ['bar', 'line', 'area', 'combo', 'radar', 'scatter'].includes(type) && n > 1 && !ends;
  let legend: Ctx['legend'] = spec.legend === false ? false
    : typeof spec.legend === 'string' ? spec.legend
    : spec.legend === true || legendDefault ? (['pie', 'donut', 'radar'].includes(type) && env.width > env.height * 1.5 ? 'right' : 'top') : false;
  const titleSize = Math.round(look.titleSize * s);
  const titleH = title ? (subtitle ? titleSize + 4 * s + 16 * s : titleSize + 12 * s) : 0;
  // a short title leaves room for the legend on its own row: the plot keeps the height
  const names = legend === 'top' ? legendNames(spec, type) : [];
  const legendW = names.reduce((a, t) => a + textW(t, 11.5 * s) + 28 * s, 0);
  const inline = legend === 'top' && !!title && textW(title, titleSize) + legendW + 40 * s < env.width;
  const top = 10 * s + titleH + (legend === 'top' && !inline ? 24 * s : 0);
  const bottom = (legend === 'bottom' ? 30 : 8) * s;
  const colors = chartPalette(spec, { ...env, bg });
  const fmtShown = (v: unknown) => formatValue(toNum(v), unit, Math.abs(toNum(v) ?? 0) >= 1e5);
  const c: Ctx = {
    spec, env, type, look, preset, colors, s, unit,
    fmt: fmtShown,
    fmtAxis: (v) => formatValue(toNum(v), unit, true),
    font, ink, mute, grid, bg,
    neutral: spec.colors?.neutral ?? (env.dark ? mix(bg, '#FFFFFF', 0.3) : mix(bg, '#64748B', 0.42)),
    top, bottom, legend, frame, story, moving, heading: spec.title ?? titleFallback ?? '',
  };

  const opt: O = {
    animation: false,
    backgroundColor: 'transparent',
    color: colors,
    textStyle: { fontFamily: font, color: mute, fontSize: r1(11 * s) },
  };
  if (title) {
    opt.title = [{
      text: title, subtext: subtitle, left: 6 * s, top: 6 * s, itemGap: 5 * s,
      textStyle: { color: ink, fontSize: titleSize, fontWeight: look.titleWeight, fontFamily: font },
      subtextStyle: { color: mute, fontSize: Math.round(11.5 * s), fontFamily: font },
    }];
  }
  if (legend) {
    const pos: O = legend === 'top'
      ? (inline ? { top: 6 * s + (titleSize - 12 * s) / 2, right: 8 * s } : { top: 8 * s + titleH, left: 6 * s })
      : legend === 'bottom' ? { bottom: 4 * s, left: 'center' } : { right: 8 * s, top: 'middle', orient: 'vertical' };
    opt.legend = {
      ...pos, icon: 'roundRect', itemWidth: 10 * s, itemHeight: 10 * s, itemGap: 14 * s,
      textStyle: { color: mute, fontSize: Math.round(11.5 * s), fontFamily: font },
      // a revealed series joins the legend with its step
      ...(story === 'series' && frame !== undefined && names.length ? { data: names.slice(0, frame + 1) } : {}),
    };
  }

  if (!hasData(spec, type)) return emptyChart(c, opt);

  const body = BUILDERS[type](c);
  const merged = { ...opt, ...body };
  // a title the builder added (donut total, KPI figure) joins the chart title
  if (Array.isArray(body.title)) merged.title = [...((opt.title as O[] | undefined) ?? []), ...(body.title as O[])];
  annotate(c, merged);
  if (moving) applyMotion(c, merged);
  return spec.option ? (mergeOption(merged, spec.option) as O) : merged;
}

/** The legend's entries, in order (for its width and the story's reveal). */
function legendNames(spec: ChartSpec, type: ChartType): string[] {
  if (type === 'scatter') return [...new Set(chartPoints(spec.data).map((p) => p.group ?? ''))].map((g) => g || 'Points');
  if (type === 'pie' || type === 'donut') return chartTable(spec.data).cats;
  return chartTable(spec.data).series.map((x, i) => x.name ?? `Series ${i + 1}`);
}

/** No data yet: the title, and a quiet line where the chart will be. */
function emptyChart(c: Ctx, opt: O): O {
  const t = (opt.title as O[] | undefined) ?? [];
  return {
    ...opt,
    title: [...t, {
      text: 'No data yet', subtext: 'Paste a table or edit the data to draw this chart',
      left: 'center', top: c.top + (c.env.height - c.top - c.bottom) / 2 - 18 * c.s, itemGap: 6 * c.s,
      textStyle: { color: c.mute, fontSize: Math.round(13 * c.s), fontWeight: 600, fontFamily: c.font },
      subtextStyle: { color: c.mute, fontSize: Math.round(11 * c.s), fontFamily: c.font },
    }],
  };
}

// ───────────────────────────────────────────────── shared pieces

const axisLabel = (c: Ctx, extra: O = {}): O => ({
  color: c.mute, fontSize: r1(11 * c.s), fontFamily: c.font, margin: 10 * c.s, hideOverlap: true, ...extra,
});

/** The baseline: a touch stronger than the grid, so zero reads as zero. */
const baseline = (c: Ctx): string => (isHex(c.grid) && isHex(c.ink) ? mix(c.grid, c.ink, 0.22) : c.grid);

function catAxis(c: Ctx, cats: string[], extra: O = {}): O {
  return {
    type: 'category', data: cats,
    axisLine: { show: c.look.axisLine, lineStyle: { color: baseline(c), width: 1 } },
    axisTick: { show: false },
    // long category names wrap at word boundaries (two lines), never cut with an ellipsis: down the
    // side (horizontal bars) they get up to a third of the width, along the bottom a category's share
    axisLabel: axisLabel(c, extra.inverse === true
      ? { overflow: 'break', width: Math.max(80, Math.min(c.env.width * 0.34, 260 * c.s)) }
      : { overflow: 'break', width: Math.max(48, (c.env.width * 0.8) / Math.max(1, cats.length) - 4) }),
    ...extra,
  };
}

function splitLine(c: Ctx): O {
  return c.look.grid === 'none'
    ? { show: false }
    : { lineStyle: { color: c.grid, width: 1, ...(c.look.grid === 'dashed' ? { type: [3 * c.s, 4 * c.s] } : {}) } };
}

function valAxis(c: Ctx, extra: O = {}): O {
  return {
    type: 'value',
    axisLine: { show: false }, axisTick: { show: false },
    axisLabel: axisLabel(c, { formatter: c.fmtAxis, show: c.look.valueAxis }),
    splitLine: splitLine(c),
    splitNumber: c.env.height < 220 ? 3 : c.env.height > 520 ? 6 : 4,
    ...extra,
  };
}

const gridBox = (c: Ctx, extra: O = {}): O => ({
  left: 8 * c.s, right: (c.legend === 'right' ? 120 : 16) * c.s, top: c.top + 6 * c.s, bottom: c.bottom + 4 * c.s, containLabel: true, ...extra,
});

const labelStyle = (c: Ctx, extra: O = {}): O => ({
  color: c.look.labelInk ? c.ink : c.mute, fontSize: r1(11 * c.s), fontWeight: c.look.labelInk ? 700 : 600, fontFamily: c.font,
  formatter: (p: { value: unknown }) => c.fmt(Array.isArray(p.value) ? p.value[p.value.length - 1] : p.value), ...extra,
});

/** Formatter that prints a per-category display string when the data carries one. */
function labelFor(c: Ctx): (p: { value: unknown; dataIndex: number }) => string {
  const shown = c.spec.data.labels;
  return (p) => (shown?.[p.dataIndex] ? shown[p.dataIndex] : c.fmt(Array.isArray(p.value) ? p.value[p.value.length - 1] : p.value));
}

/** A bar's fill: flat, or (bold) a gradient from the colour into a lighter tint along the bar. */
function barFill(c: Ctx, color: string, horizontal: boolean): unknown {
  if (!c.look.gradient || !isHex(color)) return color;
  const tint = mix(color, c.env.dark ? '#FFFFFF' : '#FFFFFF', 0.28);
  return horizontal
    ? { type: 'linear', x: 1, y: 0, x2: 0, y2: 0, colorStops: [{ offset: 0, color }, { offset: 1, color: tint }] }
    : { type: 'linear', x: 0, y: 0, x2: 0, y2: 1, colorStops: [{ offset: 0, color }, { offset: 1, color: tint }] };
}

const shadow = (c: Ctx, color: string, k = 1): O => (c.look.shadow && isHex(color)
  ? { shadowBlur: 12 * c.s * k, shadowColor: rgba(color, c.env.dark ? 0.45 : 0.28), shadowOffsetY: 4 * c.s * k }
  : {});

/** Index of the key series in a focused (editorial) chart: the highlighted name, else the first. */
function keySeries(c: Ctx, series: ChartSeries[]): number {
  const hl = c.spec.data.highlight ?? [];
  const i = series.findIndex((x) => x.name !== undefined && hl.includes(x.name));
  return i >= 0 ? i : 0;
}

/** Shares of each category's total, for 100% stacks. */
function asPercent(series: ChartSeries[], cats: number): ChartSeries[] {
  const sums = Array.from({ length: cats }, (_, j) => series.reduce((a, x) => a + Math.abs(x.values[j] ?? 0), 0));
  return series.map((x) => ({ ...x, values: x.values.map((v, j) => (v === null ? null : sums[j] ? Math.round((v / sums[j]) * 1000) / 10 : 0)) }));
}

/** The value extent of everything a cartesian chart draws, nicely rounded (fixed axes for a story). */
function extentOf(series: ChartSeries[], stacked: boolean): { min: number; max: number } {
  let hi = 0;
  let lo = 0;
  const n = Math.max(0, ...series.map((x) => x.values.length));
  if (stacked) {
    for (let j = 0; j < n; j++) {
      let up = 0; let down = 0;
      for (const x of series) { const v = x.values[j] ?? 0; if (v >= 0) up += v; else down += v; }
      hi = Math.max(hi, up); lo = Math.min(lo, down);
    }
  } else {
    for (const x of series) for (const v of x.values) if (v !== null) { hi = Math.max(hi, v); lo = Math.min(lo, v); }
  }
  return { max: niceMax(hi), min: lo < 0 ? -niceMax(-lo) : 0 };
}

// ───────────────────────────────────────────────── cartesian

function cartesian(c: Ctx, mode: 'bar' | 'line' | 'area' | 'combo'): O {
  const t0 = chartTable(c.spec.data);
  const pctStack = c.spec.stacked === 'percent';
  const t = pctStack ? { ...t0, series: asPercent(t0.series, t0.cats.length) } : t0;
  const horizontal = c.spec.horizontal === true && (mode === 'bar' || mode === 'combo');
  const stacked = c.spec.stacked === true || pctStack;
  const many = t.series.length * t.cats.length;
  const ends = wantsEndLabels(c.spec, c.type, c.look, t.series.length);
  const showLabels = c.spec.labels ?? (c.preset === 'minimal' && mode === 'bar' ? many <= 30
    : mode === 'bar' ? !stacked && many <= 24 : t.series.length === 1 && t.cats.length <= 12 && !ends);
  const hl = new Set(c.spec.data.highlight ?? []);
  const neutral = c.neutral;
  // the key series in colour, the rest grey: editorial always, any preset when `highlight` names a series
  const namedKey = t.series.some((x) => x.name !== undefined && hl.has(x.name));
  const focus = t.series.length > 1 && (c.look.focus || namedKey) ? keySeries(c, t.series) : -1;
  // combo: a second axis when asked, or when the last series lives on another scale
  const maxOf = (x: ChartSeries) => Math.max(0, ...x.values.map((v) => Math.abs(v ?? 0)));
  const autoRight = mode === 'combo' && t.series.length >= 2 && !t.series.some((x) => x.axis)
    && (() => { const a = maxOf(t.series[0]); const b = maxOf(t.series[t.series.length - 1]); return a > 0 && b > 0 && (a / b > 6 || b / a > 6); })();
  const right = t.series.map((x, i) => x.axis === 'right' || (autoRight && i === t.series.length - 1));
  const dual = right.some(Boolean);
  const radius = Math.round(Math.min(c.look.radius * 1.5, c.look.radius * c.s));
  // a story step: series (or categories) past the step are not drawn yet
  const shownSeries = (i: number) => c.story !== 'series' || c.frame === undefined || i <= c.frame;
  const shownPoint = (j: number) => c.story !== 'points' || c.frame === undefined || j <= c.frame;

  const series = t.series.map((x, i) => {
    const kind = mode === 'combo' ? (x.type ?? (i === 0 || (!dual && i < t.series.length - 1) ? 'bar' : 'line')) : mode;
    const own = x.color ?? c.colors[i % c.colors.length];
    const color = focus >= 0 && i !== focus ? neutral : own;
    const values = x.values.map((v, j) => (shownSeries(i) && shownPoint(j) ? v : null));
    const base: O = { name: x.name ?? `Series ${i + 1}`, color, ...(dual && right[i] ? { yAxisIndex: 1 } : {}), z: focus === i ? 3 : 2 };
    if (kind === 'bar') {
      const data = values.map((v, j) => {
        const muted = hl.size && t.series.length === 1 && !hl.has(t.cats[j]);
        const fill = muted ? neutral : color;
        return { value: v, itemStyle: { color: barFill(c, fill, horizontal), ...(muted ? {} : shadow(c, fill, 0.6)) } };
      });
      const last = !stacked || i === t.series.length - 1;
      return {
        ...base, type: 'bar', data,
        ...(stacked ? { stack: 'total' } : {}),
        barMaxWidth: Math.round(c.look.barMax * c.s), barCategoryGap: t.series.length > 1 ? '28%' : '36%', barGap: '12%',
        itemStyle: { borderRadius: last ? (horizontal ? [0, radius, radius, 0] : [radius, radius, 0, 0]) : 0, ...(stacked ? { borderColor: c.bg, borderWidth: stacked ? Math.max(1, 1.5 * c.s) : 0 } : {}) },
        label: { show: showLabels, position: stacked ? 'inside' : horizontal ? 'right' : 'top', distance: 5 * c.s, ...labelStyle(c, stacked ? { color: inkOn(own), fontWeight: 600 } : {}), formatter: labelFor(c) },
        labelLayout: { hideOverlap: true },
      };
    }
    const area = kind === 'area';
    const pts = t.cats.length;
    // the first and last points sit on the plot's edges: a centred label there runs over the
    // value axis on the left and off the chart on the right, so they grow inwards instead
    const edged = showLabels && pts > 1 ? (values as unknown[]).map((v, j) => {
      if (j !== 0 && j !== pts - 1) return v;
      const align = j === 0 ? 'left' : 'right';
      const offset = [j === 0 ? -4 * c.s : 4 * c.s, 0];
      return v !== null && typeof v === 'object' && !Array.isArray(v)
        ? { ...(v as O), label: { ...((v as O).label as O ?? {}), align, offset } }
        : { value: v, label: { align, offset } };
    }) : values;
    return {
      ...base, type: 'line', data: edged,
      ...(stacked ? { stack: 'total' } : {}),
      smooth: c.spec.smooth === false ? false : 0.32,
      symbol: 'circle', symbolSize: Math.round(c.look.symbol * c.s), showSymbol: pts <= (c.preset === 'minimal' ? 0 : 16),
      lineStyle: { width: Math.max(2, (focus >= 0 && i !== focus ? c.look.lineWidth * 0.7 : c.look.lineWidth) * c.s), cap: 'round', join: 'round', ...shadow(c, color, 0.7) },
      itemStyle: { borderColor: c.bg, borderWidth: Math.max(1.5, 2 * c.s) },
      emphasis: { focus: 'series' },
      connectNulls: c.story !== 'points',
      ...(area ? {
        areaStyle: {
          opacity: 1,
          color: {
            type: 'linear', x: 0, y: 0, x2: 0, y2: 1,
            colorStops: [{ offset: 0, color: rgba(color, stacked ? 0.55 : c.look.area[0]) }, { offset: 1, color: rgba(color, stacked ? 0.3 : c.look.area[1]) }],
          },
        },
      } : {}),
      label: { show: showLabels, position: 'top', distance: 6 * c.s, ...labelStyle(c), formatter: labelFor(c) },
      labelLayout: { hideOverlap: true, moveOverlap: 'shiftY' },
      ...(ends && shownSeries(i) ? {
        endLabel: {
          show: true, distance: 8 * c.s, fontFamily: c.font, fontSize: r1(11.5 * c.s), fontWeight: focus < 0 || i === focus ? 700 : 500,
          color: focus >= 0 && i !== focus ? c.mute : c.ink,
          formatter: (p: { seriesName: string; value: unknown }) => `${t.series.length > 1 ? p.seriesName + '  ' : ''}${c.fmt(p.value)}`,
        },
      } : {}),
    };
  });

  const endW = ends ? Math.max(...t.series.map((x, i) => textW(`${t.series.length > 1 ? (x.name ?? `Series ${i + 1}`) + '  ' : ''}${c.fmt(x.values.at(-1))}`, 11.5 * c.s))) + 16 * c.s : 0;
  // a story keeps its axes where the whole chart puts them
  const fixed = c.frame !== undefined ? extentOf(t.series, stacked) : undefined;
  const cat = catAxis(c, t.cats, horizontal ? { inverse: true } : { boundaryGap: mode === 'bar' || mode === 'combo' });
  const val = valAxis(c, { ...(pctStack ? { max: 100 } : fixed && !dual ? fixed : {}) });
  const yAxes = horizontal ? cat : dual ? [val, valAxis(c, { splitLine: { show: false } })] : val;
  return {
    grid: gridBox(c, horizontal && showLabels ? { right: 52 * c.s } : ends ? { right: Math.max(16 * c.s, endW) } : {}),
    xAxis: horizontal ? val : cat,
    yAxis: yAxes,
    series,
  };
}

/** One stick and a dot per category: a bar chart with less ink. */
function lollipop(c: Ctx): O {
  const t = chartTable(c.spec.data);
  const x = t.series[0] ?? { values: [] };
  const horizontal = c.spec.horizontal !== false;
  const hl = new Set(c.spec.data.highlight ?? []);
  const color = x.color ?? c.colors[0];
  const shown = (j: number) => c.story !== 'points' || c.frame === undefined || j <= c.frame;
  const vals = x.values.map((v, j) => (shown(j) ? v : null));
  const fill = (j: number) => (hl.size && !hl.has(t.cats[j]) ? c.neutral : color);
  const cat = catAxis(c, t.cats, horizontal ? { inverse: true, axisLine: { show: false } } : {});
  const fixed = c.frame !== undefined ? extentOf([x], false) : {};
  const val = valAxis(c, fixed);
  const labels = c.spec.labels !== false;
  return {
    grid: gridBox(c, horizontal ? { right: 44 * c.s } : {}),
    xAxis: horizontal ? val : cat,
    yAxis: horizontal ? cat : val,
    series: [
      {
        type: 'bar', name: x.name ?? 'Value', barWidth: Math.max(2, 2.5 * c.s),
        data: vals.map((v, j) => ({ value: v, itemStyle: { color: fill(j), borderRadius: 2 } })), emphasis: { disabled: true },
      },
      {
        type: 'scatter', name: x.name ?? 'Value', symbolSize: Math.round(13 * c.s), z: 3,
        data: vals.map((v, j) => ({
          value: horizontal ? [v, t.cats[j]] : [t.cats[j], v],
          itemStyle: { color: fill(j), borderColor: c.bg, borderWidth: Math.max(1.5, 2 * c.s), ...shadow(c, fill(j), 0.5) },
        })),
        label: {
          show: labels, position: horizontal ? 'right' : 'top', distance: 7 * c.s, ...labelStyle(c),
          formatter: (p: { dataIndex: number }) => (c.spec.data.labels?.[p.dataIndex] ?? c.fmt(vals[p.dataIndex])),
        },
      },
    ],
  };
}

/** Two points per entity, joined: what changed between two moments. */
function slope(c: Ctx): O {
  const t = chartTable(c.spec.data);
  const a = t.series[0] ?? { name: 'Before', values: [] };
  const b = t.series[1] ?? { name: 'After', values: a.values };
  const ends = [a.name ?? 'Before', b.name ?? 'After'];
  const hl = new Set(c.spec.data.highlight ?? []);
  const fs = r1(11 * c.s);
  const nameW = Math.max(40, ...t.cats.map((n, i) => textW(`${n}  ${c.fmt(a.values[i])}`, fs) * 1.18), ...t.cats.map((n, i) => textW(`${c.fmt(b.values[i])}  ${n}`, fs) * 1.18)) + 14 * c.s;
  const shown = (i: number) => c.frame === undefined || i <= c.frame;
  const all = [...a.values, ...b.values].filter((v): v is number => v !== null);
  const lo = Math.min(...all);
  const hi = Math.max(...all);
  const pad = (hi - lo) * 0.06 || 1;
  return {
    grid: { left: nameW, right: nameW, top: c.top + 28 * c.s, bottom: c.bottom + 8 * c.s, containLabel: false },
    xAxis: {
      type: 'category', data: ends, boundaryGap: false, position: 'top',
      axisLine: { show: false }, axisTick: { show: false },
      axisLabel: { color: c.ink, fontFamily: c.font, fontWeight: 700, fontSize: r1(12 * c.s), margin: 12 * c.s },
      splitLine: { show: true, lineStyle: { color: baseline(c), width: 1.2 } },
    },
    yAxis: { type: 'value', show: false, min: lo - pad, max: hi + pad, scale: true },
    series: t.cats.map((name, i) => {
      const v0 = a.values[i];
      const v1 = b.values[i];
      const up = (v1 ?? 0) >= (v0 ?? 0);
      const key = hl.size ? hl.has(name) : true;
      const color = !key ? c.neutral : hl.size ? c.colors[0] : c.preset === 'editorial' ? (up ? c.colors[0] : c.neutral) : c.colors[i % c.colors.length];
      const lab = (side: 'left' | 'right') => ({
        show: true, position: side, distance: 8 * c.s, fontFamily: c.font, fontSize: fs, fontWeight: key ? 700 : 500, color: key ? c.ink : c.mute,
        formatter: side === 'left' ? `${name}  ${c.fmt(v0)}` : `${c.fmt(v1)}  ${name}`,
      });
      return {
        type: 'line', name, color, z: key ? 3 : 2,
        data: shown(i) ? [{ value: v0, label: lab('left') }, { value: v1, label: lab('right') }] : [null, null],
        symbol: 'circle', symbolSize: Math.round(8 * c.s),
        lineStyle: { width: Math.max(2, (key ? 2.8 : 1.6) * c.s), ...shadow(c, color, 0.5) },
        itemStyle: { borderColor: c.bg, borderWidth: Math.max(1.5, 2 * c.s) },
        labelLayout: { hideOverlap: true, moveOverlap: 'shiftY' },
      };
    }),
  };
}

/** Actual against target on qualitative bands: one row per measure. */
function bullet(c: Ctx): O {
  const t = chartTable(c.spec.data);
  const actual = t.series[0]?.values ?? [];
  const goal = t.series[1]?.values ?? t.cats.map(() => c.spec.data.target ?? null);
  const shown = (j: number) => c.story !== 'points' || c.frame === undefined || j <= c.frame;
  const max = niceMax(Math.max(1, ...actual.map((v) => v ?? 0), ...goal.map((v) => v ?? 0)) * 1.08);
  const rows = t.cats.length || 1;
  const plotH = c.env.height - c.top - c.bottom - 30 * c.s;
  const band = Math.max(10, Math.min(46 * c.s, (plotH / rows) * 0.62));
  const shades = [0.1, 0.17, 0.26].map((k) => (isHex(c.ink) && isHex(c.bg) ? mix(c.bg, c.ink, c.env.dark ? k * 1.1 : k * 0.9) : c.grid));
  const cuts = [0.6, 0.85, 1].map((k) => max * k);
  const cat = catAxis(c, t.cats, { inverse: true, axisLine: { show: false }, axisLabel: axisLabel(c, { color: c.ink, fontWeight: 600 }) });
  const hidden = { ...cat, show: false };
  return {
    grid: gridBox(c, { right: 54 * c.s }),
    xAxis: valAxis(c, { max, splitNumber: 4, splitLine: { show: false } }),
    yAxis: [cat, hidden],
    series: [
      ...cuts.map((v, k) => ({
        type: 'bar', stack: 'bands', silent: true, barWidth: band, name: `band${k}`,
        data: t.cats.map(() => v - (k ? cuts[k - 1] : 0)),
        itemStyle: { color: shades[k], borderRadius: k === 2 ? [0, 3, 3, 0] : k === 0 ? [3, 0, 0, 3] : 0 }, animation: false,
        // the actual value reads at the end of the row, clear of the marks
        ...(k === 2 ? {
          label: {
            show: c.spec.labels !== false, position: 'right', distance: 8 * c.s, ...labelStyle(c, { color: c.ink, fontWeight: 700 }),
            formatter: (p: { dataIndex: number }) => (shown(p.dataIndex) ? (c.spec.data.labels?.[p.dataIndex] ?? c.fmt(actual[p.dataIndex])) : ''),
          },
        } : {}),
      })),
      {
        type: 'bar', name: t.series[0]?.name ?? 'Actual', yAxisIndex: 1, barWidth: Math.max(4, band * 0.36), z: 3,
        data: actual.map((v, j) => ({ value: shown(j) ? v : null, itemStyle: { color: barFill(c, c.colors[0], true), borderRadius: [0, 2, 2, 0], ...shadow(c, c.colors[0], 0.5) } })),
      },
      {
        type: 'scatter', name: t.series[1]?.name ?? 'Target', yAxisIndex: 0, z: 4, symbol: 'rect',
        symbolSize: [Math.max(2.5, 3 * c.s), band * 0.82],
        data: goal.map((v, j) => (v === null || !shown(j) ? null : [v, t.cats[j]])),
        itemStyle: { color: c.ink },
      },
    ],
  };
}

/** A headline number, its change and its trend. */
function kpi(c: Ctx): O {
  const t = chartTable(c.spec.data);
  const vals = (t.series[0]?.values ?? []).filter((v): v is number => v !== null);
  const last = c.spec.data.value ?? vals.at(-1) ?? 0;
  const prev = vals.length > 1 ? vals.at(-2)! : undefined;
  const goal = c.spec.data.target;
  const vs = goal ?? prev;
  const delta = vs !== undefined && vs !== 0 ? ((last - vs) / Math.abs(vs)) * 100 : undefined;
  const up = (delta ?? 0) >= 0;
  const good = c.env.dark ? (up ? '#34D399' : '#F87171') : (up ? '#15803D' : '#B91C1C');
  const H = c.env.height;
  const big = Math.round(Math.max(22, Math.min(H * 0.24, c.env.width * 0.16)));
  const label = c.heading || t.series[0]?.name || '';
  const top = 10 * c.s;
  const color = c.colors[0];
  const titles: O[] = [];
  if (label) titles.push({ text: label, left: 12 * c.s, top, textStyle: { color: c.mute, fontSize: Math.round(12.5 * c.s), fontWeight: 600, fontFamily: c.font } });
  const numTop = top + (label ? 22 * c.s : 0);
  titles.push({
    text: c.spec.data.labels?.[0] ?? c.fmt(last), left: 12 * c.s, top: numTop,
    textStyle: { color: c.ink, fontSize: big, fontWeight: 800, fontFamily: c.font, letterSpacing: -0.5 },
  });
  if (delta !== undefined && Number.isFinite(delta)) {
    titles.push({
      text: `${up ? '▲' : '▼'} ${pct(Math.abs(delta))}`, subtext: goal !== undefined ? `vs target ${c.fmt(goal)}` : c.spec.subtitle ?? 'vs previous',
      left: 14 * c.s + textW(c.fmt(last), big) * 1.02 + 10 * c.s, top: numTop + big * 0.18, itemGap: 2 * c.s,
      textStyle: { color: good, fontSize: Math.round(Math.max(13 * c.s, big * 0.3)), fontWeight: 700, fontFamily: c.font },
      subtextStyle: { color: c.mute, fontSize: Math.round(Math.max(10.5 * c.s, big * 0.22)), fontFamily: c.font },
    });
  }
  const sparkTop = numTop + big + 14 * c.s;
  const shown = c.frame === undefined ? vals : vals.slice(0, c.frame + 1);
  return {
    title: titles,
    grid: { left: 12 * c.s, right: 14 * c.s, top: sparkTop, bottom: 10 * c.s, containLabel: false },
    xAxis: { type: 'category', show: false, boundaryGap: false, data: vals.map((_, i) => String(i)) },
    yAxis: { type: 'value', show: false, scale: true },
    series: vals.length > 1 && sparkTop < H - 24 ? [{
      type: 'line', data: shown.map((v, i) => (i === vals.length - 1 ? { value: v, symbol: 'circle', symbolSize: Math.round(8 * c.s) } : v)),
      symbol: 'none', smooth: 0.3, lineStyle: { width: Math.max(2, 2.4 * c.s), color, ...shadow(c, color, 0.5) },
      itemStyle: { color, borderColor: c.bg, borderWidth: 2 },
      areaStyle: { color: { type: 'linear', x: 0, y: 0, x2: 0, y2: 1, colorStops: [{ offset: 0, color: rgba(color, 0.28) }, { offset: 1, color: rgba(color, 0) }] } },
      ...(goal !== undefined ? { markLine: { silent: true, symbol: 'none', lineStyle: { color: c.mute, type: [3, 3], width: 1 }, label: { show: false }, data: [{ yAxis: goal }] } } : {}),
    }] : [],
  };
}

// ───────────────────────────────────────────────── radial and the rest

function pie(c: Ctx, donut: boolean): O {
  const t = chartTable(c.spec.data);
  const vals = t.series[0]?.values ?? [];
  const hl = new Set(c.spec.data.highlight ?? []);
  const rows = t.cats.map((name, i) => ({ name, value: vals[i] ?? 0 })).filter((d) => (d.value ?? 0) > 0);
  const shown = (j: number) => c.story !== 'points' || c.frame === undefined || j <= c.frame;
  const data = rows.map((d, j) => {
    const muted = hl.size > 0 && !hl.has(d.name);
    const color = c.colors[j % c.colors.length];
    return {
      ...d,
      ...(hl.has(d.name) ? { selected: true } : {}),
      itemStyle: { color: muted ? (isHex(color) && isHex(c.bg) ? mix(color, c.bg, 0.62) : c.neutral) : color, ...(shown(j) ? {} : { opacity: 0 }) },
      ...(shown(j) ? {} : { label: { show: false }, labelLine: { show: false } }),
    };
  });
  const showLabels = c.spec.labels !== false;
  const W = c.env.width - (c.legend === 'right' ? 140 * c.s : 0);
  const H = c.env.height - c.top - c.bottom;
  const cx = W / 2;
  const cy = c.top + H / 2;
  const r = Math.max(20, Math.min(W * (showLabels ? 0.32 : 0.44), H * (showLabels ? 0.39 : 0.47)));
  const out: O = {
    series: [{
      type: 'pie', data, center: [cx, cy],
      radius: donut ? [r * 0.64, r] : [0, r],
      avoidLabelOverlap: true, minShowLabelAngle: 3, selectedMode: hl.size ? 'multiple' : false, selectedOffset: 8 * c.s,
      itemStyle: {
        borderColor: c.bg, borderWidth: Math.max(1.5, 2 * c.s), borderRadius: donut ? Math.round((c.preset === 'bold' ? 7 : 5) * c.s) : Math.round(3 * c.s),
        ...(c.look.shadow ? { shadowBlur: 14 * c.s, shadowColor: c.env.dark ? 'rgba(0,0,0,0.45)' : 'rgba(15,23,42,0.16)', shadowOffsetY: 4 * c.s } : {}),
      },
      label: showLabels ? {
        show: true, color: c.ink, fontFamily: c.font, fontSize: Math.round(11.5 * c.s),
        formatter: (p: { name: string; percent: number }) => `{n|${p.name}}\n{p|${pct(p.percent)}}`,
        rich: {
          n: { color: c.mute, fontSize: Math.round(11 * c.s), fontFamily: c.font, lineHeight: 15 * c.s },
          p: { color: c.ink, fontSize: Math.round(12.5 * c.s), fontWeight: 700, fontFamily: c.font, lineHeight: 16 * c.s },
        },
      } : { show: false },
      labelLine: { show: showLabels, length: 8 * c.s, length2: 10 * c.s, smooth: 0.3, lineStyle: { color: baseline(c), width: 1.2 } },
      labelLayout: { hideOverlap: true },
    }],
  };
  if (donut) {
    const total = rows.reduce((a, d) => a + (d.value ?? 0), 0);
    out.title = [{
      text: c.fmt(total), subtext: t.series[0]?.name ?? 'Total',
      left: cx, top: cy - 4 * c.s, textAlign: 'center', textVerticalAlign: 'middle', itemGap: 2 * c.s,
      textStyle: { color: c.ink, fontSize: Math.round(Math.max(14, r * 0.27)), fontWeight: 800, fontFamily: c.font },
      subtextStyle: { color: c.mute, fontSize: Math.round(Math.max(10, r * 0.1)), fontFamily: c.font },
    }];
  }
  return out;
}

function scatter(c: Ctx): O {
  const pts = chartPoints(c.spec.data);
  const groups = [...new Set(pts.map((p) => p.group ?? ''))];
  const sizes = pts.map((p) => p.size).filter((v): v is number => v !== undefined);
  const smax = Math.max(1, ...sizes.map(Math.abs));
  const size = (v?: number) => (v === undefined ? 10 * c.s : 6 * c.s + Math.sqrt(Math.abs(v) / smax) * 30 * c.s);
  const { header } = c.spec.data.rows?.length ? splitRows(c.spec.data.rows) : { header: [] as string[] };
  const named = c.spec.data.rows?.length && pts.some((p) => p.name !== undefined) ? 1 : 0;
  const hl = new Set(c.spec.data.highlight ?? []);
  return {
    grid: gridBox(c, { right: 24 * c.s, top: c.top + 26 * c.s, bottom: c.bottom + 22 * c.s }),
    xAxis: valAxis(c, { scale: true, name: header[named] ?? '', nameLocation: 'middle', nameGap: 26 * c.s, nameTextStyle: { color: c.mute, fontSize: Math.round(11 * c.s) }, splitLine: splitLine(c) }),
    yAxis: valAxis(c, { scale: true, name: header[named + 1] ?? '', nameTextStyle: { color: c.mute, fontSize: Math.round(11 * c.s), align: 'left' } }),
    series: groups.map((g, i) => ({
      type: 'scatter', name: g || 'Points',
      data: pts.filter((p) => (p.group ?? '') === g).map((p) => ({
        value: [p.x, p.y], symbolSize: size(p.size), name: p.name,
        ...(hl.size && p.name !== undefined ? (hl.has(p.name)
          ? { label: { show: true, formatter: p.name, position: 'top', color: c.ink, fontWeight: 700, fontFamily: c.font, fontSize: r1(11 * c.s) } }
          : { itemStyle: { color: c.neutral } }) : {}),
      })),
      itemStyle: { opacity: 0.84, borderColor: c.bg, borderWidth: 1, ...shadow(c, c.colors[i % c.colors.length], 0.4) },
      color: c.colors[i % c.colors.length],
      labelLayout: { hideOverlap: true },
    })),
  };
}

function radar(c: Ctx): O {
  const t = chartTable(c.spec.data);
  const max = niceMax(Math.max(0, ...t.series.flatMap((x) => x.values.map((v) => v ?? 0))));
  const W = c.env.width - (c.legend === 'right' ? 140 * c.s : 0);
  const H = c.env.height - c.top - c.bottom;
  const shownSeries = (i: number) => c.story !== 'series' || c.frame === undefined || i <= c.frame;
  return {
    radar: {
      indicator: t.cats.map((name) => ({ name, max })),
      center: [W / 2, c.top + H / 2 + 4 * c.s], radius: Math.max(20, Math.min(W * 0.34, H * 0.4)),
      shape: 'polygon', splitNumber: 4,
      axisName: { color: c.mute, fontSize: Math.round(11 * c.s), fontFamily: c.font },
      axisLine: { lineStyle: { color: c.grid } },
      splitLine: { lineStyle: { color: c.grid } },
      splitArea: { areaStyle: { color: [rgba(isHex(c.grid) ? c.grid : '#E2E8F0', 0.0), rgba(isHex(c.grid) ? c.grid : '#E2E8F0', 0.35)] } },
    },
    series: [{
      type: 'radar', symbol: 'circle', symbolSize: Math.round(5 * c.s),
      data: t.series.map((x, i) => ({
        name: x.name ?? `Series ${i + 1}`, value: x.values.map((v) => v ?? 0),
        lineStyle: { width: Math.max(1.8, 2.2 * c.s), ...(shownSeries(i) ? {} : { opacity: 0 }) },
        areaStyle: { opacity: shownSeries(i) ? (t.series.length > 2 ? 0.1 : 0.2) : 0 },
        itemStyle: { borderColor: c.bg, borderWidth: 1.5, ...(shownSeries(i) ? {} : { opacity: 0 }) },
      })),
    }],
  };
}

function funnel(c: Ctx): O {
  const t = chartTable(c.spec.data);
  const vals = t.series[0]?.values ?? [];
  const data = t.cats.map((name, i) => ({ name, value: vals[i] ?? 0 })).sort((a, b) => b.value - a.value);
  const base = c.colors[0];
  const shades = data.map((_, i) => (isHex(base) && isHex(c.bg) ? mix(base, c.bg, Math.min(0.62, (i / Math.max(1, data.length - 1)) * 0.62)) : c.colors[i % c.colors.length]));
  const top = data[0]?.value || 1;
  const shown = (j: number) => c.story !== 'points' || c.frame === undefined || j <= c.frame;
  return {
    series: [{
      type: 'funnel', left: '8%', right: '8%', top: c.top + 4 * c.s, bottom: c.bottom + 4 * c.s,
      sort: 'descending', gap: Math.max(2, 3 * c.s), minSize: '22%', maxSize: '100%',
      data: data.map((d, i) => ({
        ...d,
        itemStyle: { color: shades[i], borderWidth: 0, borderRadius: Math.round(3 * c.s), ...(shown(i) ? {} : { opacity: 0 }) },
        label: shown(i) ? { color: inkOn(shades[i]) } : { show: false },
      })),
      label: {
        show: c.spec.labels !== false, position: 'inside', fontFamily: c.font, fontSize: Math.round(11.5 * c.s), fontWeight: 600,
        formatter: (p: { name: string; value: number; dataIndex: number }) => `${p.name}  ${c.fmt(p.value)}${p.dataIndex > 0 ? `  ·  ${pct((p.value / top) * 100)}` : ''}`,
      },
    }],
  };
}

function gauge(c: Ctx): O {
  const d = c.spec.data;
  const t = chartTable(d);
  const value = d.value ?? d.values?.[0] ?? t.series[0]?.values[0] ?? 0;
  const min = d.min ?? 0;
  const max = d.max ?? (value !== null && value > 100 ? niceMax(value * 1.2) : 100);
  const H = c.env.height - c.top - c.bottom;
  const r = Math.max(24, Math.min(c.env.width * 0.42, H * 0.56));
  const w = Math.max(8, r * (c.preset === 'minimal' ? 0.1 : c.preset === 'bold' ? 0.2 : 0.16));
  const name = t.cats[0] && t.cats[0] !== '1' ? t.cats[0] : t.series[0]?.name ?? '';
  // a target is a notch in the track
  const goal = d.target !== undefined && max > min ? Math.max(0, Math.min(1, (d.target - min) / (max - min))) : undefined;
  const track: [number, string][] = goal !== undefined
    ? [[Math.max(0, goal - 0.006), c.grid], [Math.min(1, goal + 0.006), c.ink], [1, c.grid]]
    : [[1, c.grid]];
  const color = c.colors[0];
  return {
    series: [{
      type: 'gauge', startAngle: 215, endAngle: -35, min, max,
      center: [c.env.width / 2, c.top + H * 0.56], radius: r,
      progress: {
        show: true, width: w, roundCap: true,
        itemStyle: {
          color: c.look.gradient && isHex(color) ? { type: 'linear', x: 0, y: 1, x2: 1, y2: 0, colorStops: [{ offset: 0, color: mix(color, '#FFFFFF', 0.3) }, { offset: 1, color }] } : color,
          ...shadow(c, color, 0.6),
        },
      },
      axisLine: { roundCap: true, lineStyle: { width: w, color: track } },
      axisTick: { show: false }, splitLine: { show: false }, pointer: { show: false },
      axisLabel: { show: false }, anchor: { show: false },
      title: { show: !!name, offsetCenter: [0, '42%'], color: c.mute, fontSize: Math.round(Math.max(11, r * 0.11)), fontFamily: c.font },
      detail: {
        valueAnimation: c.moving, offsetCenter: [0, '4%'], color: c.ink, fontWeight: 800, fontFamily: c.font,
        fontSize: Math.round(Math.max(16, r * 0.3)), formatter: (v: number) => c.fmt(v),
      },
      data: [{ value, name }],
    }],
  };
}

function heatmap(c: Ctx): O {
  const t = chartTable(c.spec.data);
  const xs = t.series.map((x, i) => x.name ?? `${i + 1}`);
  const data: number[][] = [];
  let lo = Infinity;
  let hi = -Infinity;
  t.series.forEach((x, i) => x.values.forEach((v, j) => {
    if (v === null) return;
    data.push([i, j, v]);
    lo = Math.min(lo, v); hi = Math.max(hi, v);
  }));
  const base = c.colors[0];
  const light = isHex(base) && isHex(c.bg) ? mix(base, c.bg, 0.88) : c.bg;
  const mid = isHex(base) && isHex(c.bg) ? mix(base, c.bg, 0.45) : base;
  const cells = data.length;
  return {
    grid: gridBox(c, { bottom: c.bottom + 34 * c.s }),
    xAxis: { ...catAxis(c, xs), axisLine: { show: false }, splitArea: { show: false } },
    yAxis: { ...catAxis(c, t.cats, { inverse: true }), axisLine: { show: false } },
    visualMap: {
      min: Number.isFinite(lo) ? lo : 0, max: Number.isFinite(hi) ? hi : 1, calculable: false, orient: 'horizontal', left: 'center', bottom: c.bottom - 4 * c.s,
      itemWidth: 10 * c.s, itemHeight: Math.min(180, c.env.width * 0.4), text: [c.fmtAxis(hi), c.fmtAxis(lo)],
      textStyle: { color: c.mute, fontSize: Math.round(10.5 * c.s), fontFamily: c.font }, inRange: { color: [light, mid, base] },
    },
    series: [{
      type: 'heatmap',
      data: data.map((v) => ({ value: v, label: { color: hi > lo && (v[2] - lo) / (hi - lo) > 0.55 ? '#FFFFFF' : c.ink } })),
      itemStyle: { borderColor: c.bg, borderWidth: Math.max(1.5, 2 * c.s), borderRadius: Math.round(3 * c.s) },
      label: {
        show: c.spec.labels ?? cells <= 84, fontFamily: c.font, fontSize: Math.round(10.5 * c.s), fontWeight: 600,
        formatter: (p: { value: number[] }) => c.fmtAxis(p.value[2]),
        color: c.ink,
      },
    }],
  };
}

/** Label inks for a tile or slice: white on a deep fill, navy on a light one (cyan, amber on a dark theme). */
function tileLabel(color: string): O {
  const dark = inkOn(color) !== '#FFFFFF';
  return { color: dark ? '#0B1F3A' : '#FFFFFF', rich: { v: { color: dark ? 'rgba(11,31,58,0.72)' : 'rgba(255,255,255,0.82)' } } };
}

/** The label override for a whole branch (children inherit their top-level colour). */
function inkBranch(n: O, label: O): O {
  const kids = Array.isArray(n.children) ? (n.children as O[]).map((k) => inkBranch(k, label)) : undefined;
  return { ...n, label, upperLabel: { color: label.color }, ...(kids ? { children: kids } : {}) };
}

function treeColours(c: Ctx, nodes: ReturnType<typeof chartTree>, framed = false): O[] {
  return nodes.map((n, i) => {
    const color = c.colors[i % c.colors.length];
    const kids = (n as unknown as O).children as O[] | undefined;
    if (framed && kids?.length && isHex(color) && isHex(c.bg)) {
      // a treemap's tiles: shades of the group's colour toward the ground, each labelled in the ink it needs
      // the largest tile keeps the full colour, smaller ones fade toward the ground
      const size = (k: O): number => (typeof k.value === 'number' ? k.value : 0);
      const rank = kids.map((k) => kids.filter((o) => size(o) > size(k)).length);
      const shades = rank.map((r) => mix(color, c.bg, kids.length > 1 ? (r / (kids.length - 1)) * 0.38 : 0));
      return {
        ...n, label: tileLabel(color), upperLabel: { color: tileLabel(color).color },
        itemStyle: { color, borderColor: color },
        children: kids.map((k, j) => ({ ...inkBranch(k, tileLabel(shades[j])), itemStyle: { color: shades[j] } })),
      };
    }
    return { ...inkBranch(n as unknown as O, tileLabel(color)), itemStyle: framed ? { color, borderColor: color } : { color } };
  });
}

function treemap(c: Ctx): O {
  const tree = chartTree(c.spec.data);
  const deep = tree.some((n) => n.children?.length);
  return {
    series: [{
      type: 'treemap', data: treeColours(c, tree, deep), roam: false, nodeClick: false,
      breadcrumb: { show: false }, left: 4 * c.s, right: 4 * c.s, top: c.top + 2 * c.s, bottom: c.bottom,
      itemStyle: { borderColor: c.bg, borderWidth: Math.max(1, 2 * c.s), gapWidth: Math.max(1, 2 * c.s), borderRadius: Math.round(c.look.radius * c.s) },
      label: {
        show: true, color: '#FFFFFF', fontFamily: c.font, fontSize: Math.round(11.5 * c.s), fontWeight: 600, overflow: 'truncate',
        formatter: (p: { name: string; value: number }) => `${p.name}\n{v|${c.fmt(p.value)}}`,
        rich: { v: { color: 'rgba(255,255,255,0.82)', fontSize: Math.round(10.5 * c.s), fontWeight: 500, fontFamily: c.font, padding: [3 * c.s, 0, 0, 0] } },
      },
      upperLabel: deep ? { show: true, height: Math.round(20 * c.s), color: '#FFFFFF', fontFamily: c.font, fontWeight: 700, fontSize: Math.round(11 * c.s) } : { show: false },
      levels: deep
        ? [
          { itemStyle: { borderWidth: Math.max(2, 2.5 * c.s), gapWidth: Math.max(1, 1.5 * c.s) }, upperLabel: { show: true } },
          { itemStyle: { borderWidth: 0, gapWidth: 0, borderColor: c.bg }, upperLabel: { show: false } },
        ]
        : [{ itemStyle: { gapWidth: Math.max(1, 2 * c.s) } }],
    }],
  };
}

function sunburst(c: Ctx): O {
  const tree = chartTree(c.spec.data);
  const H = c.env.height - c.top - c.bottom;
  const r = Math.max(24, Math.min(c.env.width * 0.46, H * 0.48));
  return {
    series: [{
      type: 'sunburst', data: treeColours(c, tree), radius: [r * 0.16, r], center: [c.env.width / 2, c.top + H / 2], sort: undefined,
      itemStyle: { borderColor: c.bg, borderWidth: Math.max(1.5, 2 * c.s), borderRadius: Math.round(3 * c.s) },
      label: { rotate: 'radial', color: '#FFFFFF', fontFamily: c.font, fontSize: Math.round(10.5 * c.s), fontWeight: 600, minAngle: 9, overflow: 'truncate' },
      levels: [{}, { itemStyle: {} }, { itemStyle: { opacity: 0.86 } }, { itemStyle: { opacity: 0.72 } }],
    }],
  };
}

function sankey(c: Ctx): O {
  const links = chartLinks(c.spec.data);
  const names: string[] = [];
  for (const l of links) for (const k of [l.source, l.target]) if (!names.includes(k)) names.push(k);
  const longest = Math.max(40, ...names.map((n) => textW(n, 11.5 * c.s)));
  return {
    series: [{
      type: 'sankey', left: 6 * c.s, right: Math.min(c.env.width * 0.3, longest + 14 * c.s), top: c.top + 4 * c.s, bottom: c.bottom + 4 * c.s,
      nodeWidth: Math.round(12 * c.s), nodeGap: Math.round(12 * c.s), layoutIterations: 32, draggable: false,
      data: names.map((name, i) => ({ name, itemStyle: { color: c.colors[i % c.colors.length], borderWidth: 0 } })),
      links: links.filter((l) => l.source !== l.target),
      lineStyle: { color: 'gradient', curveness: 0.5, opacity: c.preset === 'bold' ? 0.42 : 0.32 },
      itemStyle: { borderRadius: 2 },
      emphasis: { focus: 'adjacency' },
      label: { color: c.ink, fontFamily: c.font, fontSize: Math.round(11.5 * c.s), fontWeight: 600 },
    }],
  };
}

function candlestick(c: Ctx): O {
  const rows = c.spec.data.rows ?? [];
  const { header, body } = rows.length ? splitRows(rows) : { header: [] as string[], body: [] as (string | number | null)[][] };
  const idx = (k: string, d: number) => { const i = header.findIndex((h) => h.toLowerCase() === k); return i >= 0 ? i : d; };
  const [o, cl, lo, hi] = [idx('open', 1), idx('close', 2), idx('low', 3), idx('high', 4)];
  const cats = body.map((r) => String(r[0] ?? ''));
  const up = c.env.dark ? '#34D399' : '#16A34A';
  const down = c.env.dark ? '#F87171' : '#DC2626';
  return {
    grid: gridBox(c),
    xAxis: catAxis(c, cats, { boundaryGap: true }),
    yAxis: valAxis(c, { scale: true }),
    series: [{
      type: 'candlestick', barMaxWidth: Math.round(16 * c.s),
      data: body.map((r) => [toNum(r[o]) ?? 0, toNum(r[cl]) ?? 0, toNum(r[lo]) ?? 0, toNum(r[hi]) ?? 0]),
      itemStyle: { color: up, color0: down, borderColor: up, borderColor0: down, borderWidth: 1.2 },
    }],
  };
}

const TOTAL = /^(total|sub-?total|net|end|ending|closing|result|final)\b/i;

function waterfall(c: Ctx): O {
  const t = chartTable(c.spec.data);
  const vals = t.series[0]?.values ?? [];
  const horizontal = c.spec.horizontal === true;
  const up = c.env.dark ? '#34D399' : '#16A34A';
  const down = c.env.dark ? '#F87171' : '#DC2626';
  const helper: (number | string)[] = [];
  const bars: O[] = [];
  const shown = (j: number) => c.story !== 'points' || c.frame === undefined || j <= c.frame;
  let run = 0;
  t.cats.forEach((cat, i) => {
    const v = vals[i];
    const total = i > 0 && (v === null || v === undefined || (TOTAL.test(cat) && Math.abs(v - run) < 1e-9));
    if (i === 0 || total) {
      if (i === 0) run = v ?? 0;
      helper.push(0);
      bars.push({ value: shown(i) ? run : null, itemStyle: { color: barFill(c, c.colors[0], horizontal) }, label: { formatter: c.fmt(run) } });
      return;
    }
    const d = v ?? 0;
    helper.push(d >= 0 ? run : run + d);
    bars.push({ value: shown(i) ? Math.abs(d) : null, itemStyle: { color: barFill(c, d >= 0 ? up : down, horizontal) }, label: { formatter: (d >= 0 ? '+' : '') + c.fmt(d) } });
    run += d;
  });
  const radius = Math.round(Math.min(5, (c.look.radius * 0.9) * c.s));
  const cat = catAxis(c, t.cats, horizontal ? { inverse: true } : {});
  const val = valAxis(c);
  return {
    grid: gridBox(c),
    xAxis: horizontal ? val : cat,
    yAxis: horizontal ? cat : val,
    series: [
      { type: 'bar', stack: 'wf', data: helper, itemStyle: { color: 'transparent', borderColor: 'transparent' }, emphasis: { disabled: true }, silent: true, barCategoryGap: '30%', animation: false },
      {
        type: 'bar', stack: 'wf', name: t.series[0]?.name ?? 'Change', data: bars, barMaxWidth: Math.round(48 * c.s),
        itemStyle: { borderRadius: radius },
        label: { show: c.spec.labels !== false, position: horizontal ? 'right' : 'top', distance: 5 * c.s, ...labelStyle(c), color: c.ink },
      },
    ],
  };
}

const BUILDERS: Record<ChartType, (c: Ctx) => O> = {
  bar: (c) => cartesian(c, 'bar'),
  line: (c) => cartesian(c, 'line'),
  area: (c) => cartesian(c, 'area'),
  combo: (c) => cartesian(c, 'combo'),
  pie: (c) => pie(c, false),
  donut: (c) => pie(c, true),
  scatter, radar, funnel, gauge, heatmap, treemap, sunburst, sankey, candlestick, waterfall,
  lollipop, slope, bullet, kpi,
};

// ───────────────────────────────────────────────── annotations

const CARTESIAN = new Set<ChartType>(['bar', 'line', 'area', 'combo', 'lollipop', 'waterfall', 'scatter', 'candlestick']);

/**
 * Target lines, average lines, max / min pins, callouts and bands, as ECharts
 * mark lines, mark points and mark areas on the series they talk about. A pin
 * is a small chip in the strong ink, so the one number the title talks about
 * is the one the eye lands on. `data.highlight` on a line chart pins those
 * categories too.
 */
function annotate(c: Ctx, o: O): void {
  const list = [...(c.spec.annotations ?? [])];
  const series = (o.series as O[] | undefined) ?? [];
  if (!series.length) return;
  const t = chartTable(c.spec.data);
  if ((c.type === 'line' || c.type === 'area') && c.spec.data.highlight?.length) {
    for (const at of c.spec.data.highlight) if (t.cats.includes(at)) list.push({ kind: 'point', at });
  }
  if (!list.length || !CARTESIAN.has(c.type)) return;
  const horizontal = (c.spec.horizontal === true && ['bar', 'combo', 'waterfall'].includes(c.type)) || (c.type === 'lollipop' && c.spec.horizontal !== false);
  const valKey = horizontal ? 'xAxis' : 'yAxis';
  const catKey = horizontal ? 'yAxis' : 'xAxis';
  // the series an annotation reads: by name or index, else the first one that carries data
  const drawn = series.filter((x) => x.silent !== true && x.stack !== 'wf' || x.name !== undefined && x.stack === 'wf' && x.silent !== true);
  const pick = (a: ChartAnnotation): { s: O; i: number } => {
    const named = typeof a.series === 'string' ? t.series.findIndex((x) => x.name === a.series) : typeof a.series === 'number' ? a.series : 0;
    const i = Math.max(0, Math.min(t.series.length - 1, named < 0 ? 0 : named));
    const target = c.type === 'lollipop' ? series[1] : c.type === 'waterfall' ? series[1] : drawn[i] ?? series[0];
    return { s: target, i };
  };
  const chip = (text: string, color: string): O => ({
    show: true, formatter: text, position: 'top', distance: 8 * c.s,
    backgroundColor: c.ink, color: c.bg, padding: [3 * c.s, 7 * c.s], borderRadius: 4 * c.s,
    fontFamily: c.font, fontSize: r1(11 * c.s), fontWeight: 700,
    ...(color !== c.ink ? { borderColor: color, borderWidth: 0 } : {}),
  });
  const lineInk = isHex(c.ink) ? rgba(c.ink, 0.62) : c.ink;
  const add = (s: O, key: 'markLine' | 'markPoint' | 'markArea', base: O, item: unknown) => {
    const cur = (s[key] as O | undefined) ?? { ...base, data: [] };
    (cur.data as unknown[]).push(item);
    s[key] = cur;
  };
  const valueAt = (i: number, at: string): number | null => {
    const j = t.cats.indexOf(at);
    if (j < 0) return null;
    const x = t.series[i];
    if (!x) return null;
    if (c.spec.stacked === true) return t.series.slice(0, i + 1).reduce((a, y) => a + (y.values[j] ?? 0), 0);
    return x.values[j] ?? null;
  };
  // the pin carries the number: the point's own value label steps aside
  const unlabel = (s: O, at: string) => {
    const j = t.cats.indexOf(at);
    const data = s.data as unknown[] | undefined;
    if (j < 0 || !Array.isArray(data) || j >= data.length || (s.type !== 'bar' && s.type !== 'line')) return;
    const d = data[j];
    data[j] = isPlain(d) ? { ...d, label: { show: false } } : { value: d, label: { show: false } };
  };
  const lineBase: O = { silent: true, symbol: 'none', animation: c.moving, animationDuration: 600 };
  const pointBase: O = { silent: true, animation: c.moving, animationDuration: 500, symbol: 'circle', symbolSize: Math.round(10 * c.s) };
  // a pin's chip stands above its point: the plot leaves it room under the title
  const grid = o.grid as O | undefined;
  if (grid && typeof grid.top === 'number' && list.some((a) => ['max', 'point', 'callout'].includes(a.kind)) && !horizontal) grid.top += 20 * c.s;
  // a story step does not annotate what it has not shown yet
  const seriesShown = (i: number) => c.story !== 'series' || c.frame === undefined || i <= c.frame;
  const pointShown = (at: string | undefined) => c.story !== 'points' || c.frame === undefined || (at !== undefined && t.cats.indexOf(at) <= c.frame);
  for (const a of list) {
    const { s, i } = pick(a);
    if (!seriesShown(i) && a.kind !== 'target' && a.kind !== 'band') continue;
    const color = a.color ?? c.colors[i % c.colors.length];
    switch (a.kind) {
      case 'target': {
        if (a.value === undefined) break;
        add(s, 'markLine', lineBase, {
          [valKey]: a.value,
          lineStyle: { color: a.color ?? lineInk, type: [5 * c.s, 4 * c.s], width: Math.max(1.2, 1.4 * c.s) },
          label: {
            show: true, position: horizontal ? 'insideEndTop' : 'insideEndTop', formatter: a.label ?? `Target ${c.fmt(a.value)}`,
            color: c.ink, fontFamily: c.font, fontSize: r1(10.5 * c.s), fontWeight: 700,
            backgroundColor: c.bg, padding: [1, 4], borderRadius: 3,
          },
        });
        break;
      }
      case 'average': {
        add(s, 'markLine', lineBase, {
          type: 'average', name: 'Average',
          lineStyle: { color: lineInk, type: [2 * c.s, 3 * c.s], width: 1.2 },
          label: { show: true, position: 'insideEndTop', formatter: (p: { value: number }) => a.label ?? `Avg ${c.fmt(p.value)}`, color: c.mute, fontFamily: c.font, fontSize: r1(10.5 * c.s), fontWeight: 600 },
        });
        break;
      }
      case 'max': case 'min': {
        if (c.type === 'scatter' || c.type === 'candlestick') break;
        const x = t.series[i]?.values ?? [];
        let j = -1;
        x.forEach((v, k) => { if (v !== null && (j < 0 || (a.kind === 'max' ? v > (x[j] ?? -Infinity) : v < (x[j] ?? Infinity)))) j = k; });
        if (j < 0) break;
        const at = t.cats[j];
        const v = valueAt(i, at);
        if (v === null || !pointShown(at)) break;
        unlabel(s, at);
        add(s, 'markPoint', pointBase, {
          coord: horizontal ? [v, at] : [at, v],
          itemStyle: { color, borderColor: c.bg, borderWidth: Math.max(1.5, 2 * c.s) },
          label: chip(a.label ?? `${a.kind === 'max' ? 'Peak' : 'Low'} ${c.fmt(x[j])}`, color),
        });
        break;
      }
      case 'point': case 'callout': {
        if (c.type === 'scatter' || c.type === 'candlestick') break;
        const x = t.series[i]?.values ?? [];
        let at = a.at;
        if (at === undefined || !t.cats.includes(at)) {
          let j = -1;
          x.forEach((v, k) => { if (v !== null && (j < 0 || v > (x[j] ?? -Infinity))) j = k; });
          at = t.cats[j];
        }
        if (at === undefined || !pointShown(at)) break;
        const v = valueAt(i, at);
        if (v === null) break;
        const text = a.label ?? c.fmt(x[t.cats.indexOf(at)]);
        if (a.kind === 'point') unlabel(s, at);
        add(s, 'markPoint', pointBase, {
          coord: horizontal ? [v, at] : [at, v],
          ...(a.kind === 'callout' ? { symbolSize: Math.round(8 * c.s) } : {}),
          itemStyle: { color, borderColor: c.bg, borderWidth: Math.max(1.5, 2 * c.s) },
          label: a.kind === 'callout'
            ? { ...chip(text, color), backgroundColor: c.bg, color: c.ink, borderColor: c.ink, borderWidth: 1.2, fontWeight: 600, padding: [4 * c.s, 8 * c.s], distance: 10 * c.s, lineHeight: 15 * c.s,
              // a long sentence wraps; a short one keeps its own width
              ...(textW(text, 11 * c.s) > Math.min(200 * c.s, c.env.width * 0.4) ? { width: Math.min(200 * c.s, c.env.width * 0.4), overflow: 'break' } : {}) }
            : chip(text, color),
        });
        break;
      }
      case 'band': {
        const fill = a.color ? rgba(a.color, 0.12) : isHex(c.ink) ? rgba(c.ink, c.env.dark ? 0.1 : 0.05) : c.grid;
        const label = { show: !!a.label, formatter: a.label ?? '', position: 'insideTopLeft', color: c.mute, fontFamily: c.font, fontSize: r1(10.5 * c.s), fontWeight: 600 };
        if (a.at !== undefined) {
          add(s, 'markArea', { silent: true }, [{ [catKey]: a.at, itemStyle: { color: fill }, label }, { [catKey]: a.toAt ?? t.cats.at(-1) }]);
        } else if (a.value !== undefined) {
          add(s, 'markArea', { silent: true }, [{ [valKey]: a.value, itemStyle: { color: fill }, label }, { [valKey]: a.to ?? a.value }]);
        }
        break;
      }
    }
  }
}

// ───────────────────────────────────────────────── motion

/**
 * The entry on an option: duration, easing, a stagger by point or by series,
 * the type's natural entry (bars grow, lines draw, slices sweep). In a story
 * frame the steps already shown hold still and only the new one enters.
 */
function applyMotion(c: Ctx, o: O): void {
  const tm = chartTiming(c.spec);
  const series = (o.series as O[] | undefined) ?? [];
  const n = Math.max(1, chartTable(c.spec.data).cats.length);
  const per = tm.stagger === 'points' ? Math.min(110, (tm.duration * 0.7) / n) : 0;
  const perSeries = tm.stagger === 'series' ? Math.min(420, tm.duration * 0.45) : 0;
  const fade = tm.entry === 'fade';
  o.animation = true;
  o.animationDuration = fade ? 0 : tm.duration;
  o.animationEasing = tm.easing;
  o.animationDurationUpdate = 650;
  o.animationEasingUpdate = 'cubicInOut';
  o.animationThreshold = 4000;
  const frame = c.frame;
  series.forEach((s, si) => {
    if (s.animation === false) return;
    if (s.type === 'pie') s.animationType = tm.entry === 'rise' || tm.entry === 'fade' ? 'scale' : 'expansion';
    if (s.type === 'pie' || s.type === 'funnel') s.animationTypeUpdate = 'transition';
    if (fade) { s.animation = false; return; }
    // a story frame: earlier steps hold still, the step itself enters
    if (frame !== undefined && c.story === 'series' && s.type !== 'radar') {
      const step = c.type === 'slope' ? si : si;
      if (step < frame) { s.animation = false; return; }
      s.animationDelay = tm.delay;
      return;
    }
    if (frame !== undefined && c.story === 'points') {
      s.animationDuration = (idx: number) => (idx === frame ? tm.duration : 0);
      s.animationDelay = tm.delay;
      return;
    }
    const base = tm.delay + si * perSeries;
    s.animationDelay = per ? (idx: number) => base + idx * per : base;
  });
}
