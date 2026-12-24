/**
 * Chart node → SVG fragment, shared by the canvas (`canvas/NodeView.tsx`),
 * the SVG exporter (and through it PNG, PDF, the HTML page and decks), the
 * MCP server and the CLI.
 *
 * ECharts is loaded lazily (`loadCharts`); until it is, `chartMarkup` returns
 * a light placeholder and says so (`ready: false`), and the canvas re-renders
 * when the library arrives. Every export entry point awaits
 * `ensureChartsReady(doc)` first, which costs nothing for a document with no
 * chart in it.
 *
 * Rendering is server-side (`renderToSVGString`), cached by the chart's
 * inputs and size, so moving a chart never re-renders it. The fragment is
 * drawn in the node's own coordinates (0,0 → w,h); the caller translates it.
 * ECharts' class names, hover CSS and `zr*` ids are stripped or made unique
 * per node, so any number of charts can share one SVG document.
 */
import type { DNode, Doc, Theme } from '../engine/types.ts';
import type { ChartSpec } from './types.ts';
import type { ChartEnv, ChartMotion } from './compile.ts';
import { SAMPLE_CHART } from './data.ts';
import { CHART_FONT } from './format.ts';
import { scrubbedChartNode } from '../io/markupSafe.ts';

type Lib = typeof import('./echartsLib.ts');

let lib: Lib | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

/** Load ECharts (once). Resolves when charts can be drawn. */
export function loadCharts(): Promise<void> {
  if (lib) return Promise.resolve();
  loading ??= import('./echartsLib.ts').then((m) => {
    lib = m;
    for (const fn of [...listeners]) fn();
  }, (e) => { loading = null; throw e; });
  return loading;
}

export const chartsReady = (): boolean => lib !== null;

/** Called once when ECharts has loaded; returns an unsubscribe. */
export function onChartsReady(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

const hasChart = (d: Pick<Doc, 'nodes'> | undefined): boolean =>
  !!d && Object.values(d.nodes ?? {}).some((n) => n?.kind === 'chart');

/** Does this document (or any page of this file) draw a chart? */
export function docHasCharts(d: Pick<Doc, 'nodes'> | { pages: { doc: Pick<Doc, 'nodes'> }[] } | undefined): boolean {
  if (!d) return false;
  if ('pages' in d && Array.isArray(d.pages)) return d.pages.some((p) => hasChart(p.doc));
  return hasChart(d as Pick<Doc, 'nodes'>);
}

/** Await before a synchronous export: loads ECharts only when the document needs it. */
export async function ensureChartsReady(d?: Parameters<typeof docHasCharts>[0]): Promise<void> {
  if (lib || (d !== undefined && !docHasCharts(d))) return;
  await loadCharts();
}

// ───────────────────────────────────────────────── cache

const CACHE_MAX = 300;
const cache = new Map<string, string>();
const ID = '\u0001';

function hash(s: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ s.length;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x5bd1e995);
  }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}

/**
 * The entry keyframes of an animated render, kept: the class rules that run an
 * animation and their @keyframes. Hover rules (cursor, highlight fills) go —
 * the canvas and the page draw their own hover.
 */
function motionCss(css: string): string {
  const body = css.replace(/<!\[CDATA\[|\]\]>/g, '');
  const keep: string[] = [];
  for (const m of body.matchAll(/(@keyframes\s+[\w-]+\s*\{(?:[^{}]*\{[^{}]*\})*\s*\}|[^{}@]+\{[^{}]*\})/g)) {
    const rule = m[1].trim();
    if (rule.startsWith('@keyframes') || (/animation\s*:/.test(rule) && !/:hover/.test(rule))) keep.push(rule.replace(/\s*\n\s*/g, ''));
  }
  return keep.join('');
}

/** ECharts' SVG document → a fragment: no wrapper, no background, no CSS, ids made placeholders. */
export function cleanSsrSvg(svg: string, motion = false): string {
  const open = svg.indexOf('>', svg.indexOf('<svg'));
  const close = svg.lastIndexOf('</svg>');
  let s = svg.slice(open + 1, close < 0 ? undefined : close);
  let css = '';
  if (motion) {
    for (const m of s.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)) css += motionCss(m[1]);
    // only the classes an animation rule names survive
    const used = new Set([...css.matchAll(/\.(zr\d+-cls-\d+)/g)].map((m) => m[1]));
    s = s.replace(/ class="([^"]*)"/g, (_, cls: string) => {
      const kept = cls.split(/\s+/).filter((k) => used.has(k));
      return kept.length ? ` class="${kept.join(' ')}"` : '';
    });
  }
  s = s.replace(/<style[\s\S]*?<\/style>/g, '')
    .replace(/^\s*<rect width="[\d.]+" height="[\d.]+" x="0" y="0" fill="none"><\/rect>/, '')
    .replace(motion ? /(?!)/g : / class="[^"]*"/g, '')
    .replace(/ pointer-events="visible"/g, '')
    .replace(/ ecmeta_ssr_type="[^"]*"/g, '')
    .replace(motion ? /(?!)/g : / ecmeta_silent="[^"]*"/g, '')
    .replace(/ ecmeta_series_index=/g, ' data-si=')
    .replace(/ ecmeta_data_index=/g, ' data-di=')
    // `central` is not understood by every rasteriser (librsvg); dy is
    .replace(/ dominant-baseline="central"/g, ' dy="0.35em"')
    .replace(/zr\d+-/g, ID)
    .replace(/\n/g, '');
  return css ? `<style>${css.replace(/zr\d+-/g, ID)}</style>${s}` : s;
}

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** What a chart shows before ECharts has loaded (or when its option fails). */
function placeholder(env: Pick<ChartEnv, 'grid' | 'mute' | 'font'>, w: number, h: number, note: string): string {
  const bars = [0.45, 0.7, 0.55, 0.9, 0.65];
  const bw = w / (bars.length * 2 + 1);
  const base = h * 0.82;
  const out = bars.map((k, i) => {
    const bh = Math.max(2, (h * 0.6) * k);
    return `<rect x="${(bw * (1 + i * 2)).toFixed(1)}" y="${(base - bh).toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="${Math.min(4, bw / 4).toFixed(1)}" fill="${env.grid}"/>`;
  });
  out.push(`<text x="${(w / 2).toFixed(1)}" y="${(h * 0.12 + 10).toFixed(1)}" text-anchor="middle" font-size="11" font-family="${esc(env.font).replace(/"/g, "'")}" fill="${env.mute}">${esc(note)}</text>`);
  return out.join('');
}

export interface ChartMarkup {
  /** SVG fragment in node coordinates (0,0 → w,h) */
  svg: string;
  /** false: ECharts is not loaded yet and this is the placeholder */
  ready: boolean;
  error?: string;
}

/** The spec a node draws: its own, or the sample a fresh chart starts as. */
export const chartSpecOf = (n: Pick<DNode, 'chart'>): ChartSpec => n.chart ?? SAMPLE_CHART;

/**
 * Render a spec at a size in an environment. `idPrefix` makes gradient and
 * clip ids unique within the document the fragment joins.
 */
export function renderChart(spec: ChartSpec, env: ChartEnv, idPrefix: string, title?: string, motion?: ChartMotion): ChartMarkup {
  const w = Math.max(40, Math.round(env.width));
  const h = Math.max(30, Math.round(env.height));
  const e = { ...env, width: w, height: h };
  if (!lib) return { svg: placeholder(e, w, h, 'Loading chart…'), ready: false };
  const moving = !!motion && spec.animation !== false;
  const key = hash(JSON.stringify([spec, e, title ?? '', moving ? motion : 0]));
  let body = cache.get(key);
  if (body === undefined) {
    try {
      const option = lib.compileChart(spec, e, title, moving ? motion : undefined);
      if (moving) {
        // ECharts writes no keyframes for rounded bars: they grow by our own CSS
        const grow = barGrowth(option);
        body = entryWrap(applyGrowth(cleanSsrSvg(lib.renderOptionAnimated(option, w, h), true), grow).replace(/ ecmeta_silent="[^"]*"/g, ''), spec);
      } else body = cleanSsrSvg(lib.renderOption(option, w, h));
    } catch (err) {
      const msg = (err as Error).message ?? String(err);
      return { svg: placeholder(e, w, h, `Chart could not be drawn: ${msg.slice(0, 80)}`), ready: true, error: msg };
    }
    cache.set(key, body);
    if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
  } else {
    // most recently used last
    cache.delete(key);
    cache.set(key, body);
  }
  const pre = idPrefix.replace(/[^\w-]/g, '_');
  return { svg: body.split(ID).join(`${pre}-`), ready: true };
}

const BEZIER: Record<string, string> = {
  linear: 'linear', cubicOut: 'cubic-bezier(0.33,1,0.68,1)', quinticOut: 'cubic-bezier(0.22,1,0.36,1)',
  sinusoidalInOut: 'cubic-bezier(0.37,0,0.63,1)', cubicInOut: 'cubic-bezier(0.65,0,0.35,1)',
};

interface Growth { horizontal: boolean; easing: string; items: Map<string, { dur: number; delay: number; neg: boolean }> }

/**
 * The bars of a moving option, taken out of ECharts' hands (`animation:false`
 * on the series) and listed with the duration, delay and direction each grows
 * with. Bars a story step already showed stay still.
 */
function barGrowth(option: Record<string, unknown>): Growth {
  const series = (option.series as Record<string, unknown>[] | undefined) ?? [];
  const y = option.yAxis as { type?: string } | { type?: string }[] | undefined;
  const horizontal = (Array.isArray(y) ? y[0]?.type : y?.type) === 'category';
  const ease = String(option.animationEasing ?? 'cubicOut');
  const g: Growth = { horizontal, easing: ease.startsWith('cubic-bezier') ? ease : BEZIER[ease] ?? BEZIER.cubicOut, items: new Map() };
  series.forEach((sr, si) => {
    if (sr.type !== 'bar') return;
    const still = sr.animation === false || option.animation === false;
    sr.animation = false;
    if (still) return;
    const data = (sr.data as unknown[] | undefined) ?? [];
    data.forEach((d, di) => {
      const v = typeof d === 'object' && d !== null && !Array.isArray(d) ? (d as { value?: unknown }).value : d;
      if (typeof v !== 'number') return;
      const at = (k: unknown, fb: number): number => (typeof k === 'function' ? Number((k as (i: number) => number)(di)) : typeof k === 'number' ? k : fb);
      const dur = at(sr.animationDuration, at(option.animationDuration, 900));
      if (dur <= 0) return;
      g.items.set(`${si}:${di}`, { dur, delay: at(sr.animationDelay, 0), neg: v < 0 });
    });
  });
  return g;
}

/** Each bar path grows from its baseline (`transform-box: fill-box`), with its own delay. */
function applyGrowth(svg: string, g: Growth): string {
  if (!g.items.size) return svg;
  const name = `${ID}grow`;
  const out = svg.replace(/<path\b([^>]*?) data-si="(\d+)" data-di="(\d+)"([^>]*)>/g, (m, a: string, si: string, di: string, b: string) => {
    const it = g.items.get(`${si}:${di}`);
    // a legend icon carries its series' index too, but sits where it is placed (transform)
    if (!it || /\btransform=|ecmeta_silent/.test(a + b)) return m;
    const origin = g.horizontal ? (it.neg ? '100% 50%' : '0 50%') : (it.neg ? '50% 0' : '50% 100%');
    const style = `transform-box:fill-box;transform-origin:${origin};animation:${name}${g.horizontal ? 'h' : 'v'} ${Math.round(it.dur)}ms ${g.easing} ${Math.round(it.delay)}ms both`;
    return `<path${a} data-si="${si}" data-di="${di}"${b} style="${style}">`;
  });
  return `<style>@keyframes ${name}v{from{transform:scaleY(0)}}@keyframes ${name}h{from{transform:scaleX(0)}}</style>${out}`;
}

/**
 * A fade or a rise is the whole chart's, not a mark's: a wrapper with its own
 * keyframes (named per node, like ECharts' own).
 */
function entryWrap(svg: string, spec: ChartSpec): string {
  const tm = lib!.chartTiming(spec);
  if (tm.entry !== 'fade' && tm.entry !== 'rise') return svg;
  const name = `${ID}in`;
  const from = tm.entry === 'rise' ? 'opacity:0;transform:translateY(14px)' : 'opacity:0';
  const dur = tm.entry === 'fade' ? Math.max(300, tm.duration) : Math.max(300, tm.duration * 0.8);
  return `<style>@keyframes ${name}{from{${from}}to{opacity:1;transform:none}}.${name}{animation:${name} ${dur}ms cubic-bezier(0.33,1,0.68,1) ${tm.delay}ms both}</style><g class="${name}">${svg}</g>`;
}

/** A chart node's fragment in a document theme. */
export function chartMarkup(n: Pick<DNode, 'id' | 'w' | 'h' | 'chart' | 'text' | 'style'>, theme: Theme | undefined, ground?: string, motion?: ChartMotion): ChartMarkup {
  // ECharts' SVG writer does not escape attribute values: fonts/colours/options made safe first
  n = scrubbedChartNode(n);
  // A chart has no plate of its own: its inks are chosen against what it is drawn on — the
  // frame behind it (`backdropFor`) when the caller says, else the page — exactly as a
  // see-through shape's label is (`labelGeometry`'s ground). The canvas and every export
  // pass the same ground, so they draw the same chart.
  if (ground && theme && ground !== theme.canvasBg) theme = { ...theme, canvasBg: ground };
  if (!lib) {
    // the compiler loads with ECharts: until then, quiet bars in the canvas' own greys
    const bg = n.style?.fill && /^#[0-9a-f]{6}$/i.test(n.style.fill) ? n.style.fill : theme?.canvasBg ?? '#FFFFFF';
    const dark = /^#[0-9a-f]{6}$/i.test(bg) && parseInt(bg.slice(1, 3), 16) + parseInt(bg.slice(3, 5), 16) + parseInt(bg.slice(5, 7), 16) < 3 * 90;
    const w = Math.max(40, Math.round(n.w));
    const h = Math.max(30, Math.round(n.h));
    const env = { grid: dark ? '#26303D' : '#E6EAF0', mute: dark ? '#8D9BB0' : '#5B6B80', font: CHART_FONT };
    return { svg: placeholder(env, w, h, 'Loading chart…'), ready: false };
  }
  const env = lib.chartEnv(theme, n.w, n.h, n.style);
  // the node's own text is the title the editor edits; `spec.title` is the fallback
  const spec = chartSpecOf(n);
  return renderChart(n.text ? { ...spec, title: n.text } : spec, env, `ch-${n.id}`, undefined, motion);
}

/** Steps of a node's story reveal (1 without one). Needs ECharts loaded (else 1). */
export function chartSteps(n: Pick<DNode, 'chart'>): number {
  return lib ? lib.chartStorySteps(chartSpecOf(n)) : 1;
}

/** Does the chart move where motion plays (not `animation:false`)? */
export const chartMoves = (n: Pick<DNode, 'chart'>): boolean => chartSpecOf(n).animation !== false;

/**
 * A node's animated markup: the entry, or one fragment per story step. The
 * frames share the node's id prefix; the caller shows one at a time.
 */
export function chartMotionFrames(n: Pick<DNode, 'id' | 'w' | 'h' | 'chart' | 'text' | 'style'>, theme: Theme | undefined, ground?: string): string[] {
  const steps = chartSteps(n);
  if (steps <= 1) return [chartMarkup(n, theme, ground, {}).svg];
  return Array.from({ length: steps }, (_, k) => chartMarkup(n, theme, ground, { frame: k }).svg.split(`ch-${n.id}-`).join(`ch-${n.id}-f${k}-`));
}

/** The loaded library (live charts on the canvas); null until `loadCharts` resolves. */
export const chartLib = (): Lib | null => lib;

/** Drop every cached render (tests). */
export function clearChartCache(): void { cache.clear(); }
