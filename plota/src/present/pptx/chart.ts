/**
 * Charts (`c:chartSpace`) as editable Plota shapes: column / bar charts are
 * native rects with text labels, line and area series and pie / doughnut
 * slices are vector pictures with text labels. The numbers come from the
 * chart's own caches, so nothing needs the embedded workbook. Other chart
 * types become a labelled frame.
 *
 * The chart XML is followed where it says something about the look:
 *   - legend: position (t, b, l, r, tr), overlay, deleted entries, manual layout;
 *   - plot area: manual layout (inner or outer);
 *   - data labels: showVal / showPercent / showCatName / showSerName, the
 *     separator, the position (outEnd, inEnd, ctr, inBase, bestFit; t, b, l, r
 *     for lines), deleted points, the number format (own or the cache's);
 *   - axes: min / max / majorUnit (else Office-like automatic scaling), the
 *     number format, deleted axes and hidden tick labels, titles, gridlines,
 *     orientation of the category axis, axis lines;
 *   - bars: gap width and overlap as PowerPoint sizes them;
 *   - colours: series and point fills (scheme colours through the theme),
 *     varyColors, and Office's automatic colours past the sixth series.
 */
import type { ColorCtx } from './color.ts';
import { colorOf } from './color.ts';
import { type El, find, kid, kids, num } from './xml.ts';
import type { Writer, Fill, Line } from './draw.ts';
import type { Cmd } from './geom.ts';
import { type FontScheme, type RunStyle, DEFAULT_RUN, mergeRun, weightOf } from './text.ts';
import { textWidth } from '../../style/interMetrics.ts';

type LabelPos = 'outEnd' | 'inEnd' | 'ctr' | 'inBase' | 'bestFit' | 't' | 'b' | 'l' | 'r';

interface Labels {
  val: boolean; pct: boolean; cat: boolean; ser: boolean;
  pos?: LabelPos;
  style: RunStyle;
  /** an own number format (sourceLinked="0") */
  code?: string;
  sep: string;
  /** points whose label is deleted */
  off: Set<number>;
  /** per-point position overrides */
  at: Map<number, LabelPos>;
}

interface Series {
  name: string; cats: string[]; vals: number[]; fill?: Fill; line?: Line; pts: Map<number, Fill>;
  /** the value cache's format code */
  code?: string;
  lbl?: Labels;
  marker?: { symbol: string; size: number; fill?: Fill; line?: Line };
  smooth: boolean;
}

export interface ChartCtx { cc: ColorCtx; fonts: FontScheme; k: number; notes: Set<string>; name: string }

interface Box { x: number; y: number; w: number; h: number }

const ACCENTS = ['accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6'];

function strCache(el: El | undefined): string[] {
  const cache = find(el, 'c:strCache') ?? find(el, 'c:numCache');
  const out: string[] = [];
  const code = kid(cache, 'c:formatCode')?.t;
  const numeric = cache?.n === 'c:numCache';
  for (const pt of kids(cache, 'c:pt')) {
    const t = kid(pt, 'c:v')?.t ?? '';
    out[num(pt, 'idx', 0)] = numeric && t !== '' && Number.isFinite(Number(t)) ? formatNumber(Number(t), kid(pt, 'c:formatCode')?.t ?? code) : t;
  }
  // a literal string (c:tx/c:v) instead of a reference
  if (!cache && kid(el, 'c:v')) out[0] = kid(el, 'c:v')!.t ?? '';
  return out;
}

function numCache(el: El | undefined): { vals: number[]; code?: string } {
  const cache = find(el, 'c:numCache') ?? find(el, 'c:numLit');
  const n = num(kid(cache, 'c:ptCount'), 'val', 0);
  const vals: number[] = new Array(n).fill(NaN);
  for (const pt of kids(cache, 'c:pt')) vals[num(pt, 'idx', 0)] = Number(kid(pt, 'c:v')?.t);
  const code = kid(cache, 'c:formatCode')?.t;
  return { vals, ...(code ? { code } : {}) };
}

function spFill(spPr: El | undefined, cc: ColorCtx): Fill | undefined {
  if (!spPr) return undefined;
  if (kid(spPr, 'a:noFill')) return { k: 'none' };
  const s = kid(spPr, 'a:solidFill');
  if (s) { const c = colorOf(s, cc); if (c) return { k: 'solid', c: c.c, a: c.a }; }
  const g = kid(spPr, 'a:gradFill');
  if (g) { const c = colorOf(kid(kid(g, 'a:gsLst'), 'a:gs'), cc); if (c) return { k: 'solid', c: c.c, a: c.a }; }
  return undefined;
}

function spLine(spPr: El | undefined, cc: ColorCtx, k: number): Line | undefined {
  const ln = kid(spPr, 'a:ln');
  if (!ln || kid(ln, 'a:noFill')) return undefined;
  const c = colorOf(kid(ln, 'a:solidFill'), cc);
  if (!c) return undefined;
  return { c: c.c, a: c.a, w: Math.max(0.75, num(ln, 'w', 9525) * k) };
}

function txStyle(txPr: El | undefined, base: RunStyle, ctx: ChartCtx): RunStyle {
  const p = kid(txPr, 'a:p');
  return mergeRun(base, kid(kid(p, 'a:pPr'), 'a:defRPr'), ctx.cc, ctx.fonts);
}

function richText(rich: El | undefined): string {
  return rich ? kids(rich, 'a:p').map((p) => kids(p, 'a:r').map((r) => kid(r, 'a:t')?.t ?? '').join('')).filter(Boolean).join(' ') : '';
}

const hexRgb = (c: string): [number, number, number] => {
  const h = c.replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
};
const rgbHex = (r: number, g: number, b: number): string =>
  '#' + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('').toUpperCase();

/**
 * Office's automatic series colour: accents 1–6, then the same accents darker
 * (60 %), lighter (80 % + 20 %), darker again (80 %) …
 */
export function autoColor(scheme: Record<string, string>, i: number): string {
  const base = scheme[ACCENTS[i % 6]] ?? ['#4472C4', '#ED7D31', '#A5A5A5', '#FFC000', '#5B9BD5', '#70AD47'][i % 6];
  const round = Math.floor(i / 6);
  if (!round || !/^#[0-9a-f]{6}$/i.test(base)) return base;
  const [r, g, b] = hexRgb(base);
  const steps: [number, number][] = [[0.6, 0], [0.8, 0.2], [0.8, 0], [0.6, 0.4], [0.5, 0]];
  const [mod, off] = steps[(round - 1) % steps.length];
  return rgbHex(r * mod + 255 * off, g * mod + 255 * off, b * mod + 255 * off);
}

// ───────────────────────────────────────────── number formats

/** Group the integer digits of `s` in threes. */
const group = (s: string): string => s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/**
 * A number as an Excel format code shows it (the common codes: General, 0,
 * 0.0, #,##0.00, 0%, 0.0%, currency prefixes and suffixes, quoted literals,
 * `[$€-…]` currency tokens, a negative section).
 */
export function formatNumber(v: number, code?: string): string {
  if (!Number.isFinite(v)) return '';
  const general = (x: number): string => {
    if (x === 0) return '0';
    const a = Math.abs(x);
    if (a >= 1e11 || a < 1e-9) return x.toExponential(4).replace(/\.?0+e/, 'E').replace('E+', 'E+');
    return String(Number(x.toPrecision(10)));
  };
  if (!code || /^general$/i.test(code.trim()) || code === '@') return general(v);
  const sections = code.split(';');
  let sec = sections[0];
  let x = v;
  if (v < 0 && sections[1] !== undefined && sections[1] !== '') { sec = sections[1]; x = -v; }
  else if (v === 0 && sections[2] !== undefined && sections[2] !== '') sec = sections[2];
  // colours, conditions; [$€-40C] → €
  sec = sec.replace(/\[\$([^\]-]*)(?:-[^\]]*)?\]/g, (_, s: string) => `"${s}"`).replace(/\[[^\]]*\]/g, '');
  // split literals from the numeric pattern
  let pre = ''; let post = ''; let pat = '';
  const lit = (s: string): void => { if (pat) post += s; else pre += s; };
  for (let i = 0; i < sec.length; i++) {
    const ch = sec[i];
    if (ch === '"') { const j = sec.indexOf('"', i + 1); lit(sec.slice(i + 1, j < 0 ? undefined : j)); i = j < 0 ? sec.length : j; }
    else if (ch === '\\') { lit(sec[i + 1] ?? ''); i++; }
    else if (ch === '_') { lit(' '); i++; }
    else if (ch === '*') i++;
    else if (/[0#?.,]/.test(ch) && !post) pat += ch;
    else if (ch === '%') { if (pat) post += '%'; else pre += '%'; }
    else lit(ch);
  }
  if (!pat) return (pre + post) || general(v);
  const pct = (pre + post).includes('%');
  if (pct) x *= 100;
  // trailing commas scale by 1000 each
  let p = pat;
  while (p.endsWith(',')) { x /= 1000; p = p.slice(0, -1); }
  const [ip, fp = ''] = p.split('.');
  const dec = (fp.match(/[0#?]/g) ?? []).length;
  const minDec = (fp.match(/0/g) ?? []).length;
  let s = Math.abs(x).toFixed(dec);
  if (dec > minDec && s.includes('.')) {
    // optional decimals (#) drop their trailing zeros
    let [a, b] = s.split('.');
    while (b.length > minDec && b.endsWith('0')) b = b.slice(0, -1);
    s = b ? `${a}.${b}` : a;
  }
  let [a, b] = s.split('.');
  const minInt = (ip.match(/0/g) ?? []).length;
  if (a === '0' && minInt === 0) a = '';
  a = a.padStart(minInt, '0');
  if (ip.includes(',')) a = group(a);
  s = b !== undefined ? `${a}.${b}` : a;
  if (!s) s = '0';
  const neg = v < 0 && sections.length < 2 && Number(s.replace(/[^\d.]/g, '')) !== 0;
  return (neg ? '-' : '') + pre + s + post;
}

// ───────────────────────────────────────────── axis scaling

/**
 * The value axis as Office scales it: the major unit is 1, 2 or 5 × 10ⁿ giving
 * at most about `maxTicks` intervals, the ends are multiples of it, the top
 * clears the largest value by 5 % of the range, and zero is kept in a range
 * that is all one sign. Fixed `min` / `max` / `major` win.
 */
export function axisScale(dmin: number, dmax: number, o: { min?: number; max?: number; major?: number; maxTicks?: number } = {}): { min: number; max: number; step: number } {
  let lo = Math.min(dmin, dmax); let hi = Math.max(dmin, dmax);
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) { lo = 0; hi = 1; }
  if (lo > 0 && o.min === undefined) lo = 0;
  if (hi < 0 && o.max === undefined) hi = 0;
  if (o.min !== undefined) lo = o.min;
  if (o.max !== undefined) hi = o.max;
  if (hi === lo) hi = lo + 1;
  const range = hi - lo;
  const padHi = o.max === undefined && hi > 0 ? hi + range * 0.05 : hi;
  const padLo = o.min === undefined && lo < 0 ? lo - range * 0.05 : lo;
  let step = o.major;
  if (!step || step <= 0) {
    const maxTicks = o.maxTicks ?? 6;
    const span = padHi - padLo;
    const p = 10 ** Math.floor(Math.log10(span / maxTicks));
    step = [1, 2, 5, 10, 20, 50].map((m) => m * p).find((s) => span / s <= maxTicks + 1e-9) ?? 10 * p;
  }
  const min = o.min ?? Math.floor(padLo / step + 1e-9) * step;
  let max = o.max ?? Math.ceil(padHi / step - 1e-9) * step;
  if (max <= min) max = min + step;
  return { min: clean(min), max: clean(max), step: clean(step) };
}

const clean = (v: number): number => Number(v.toPrecision(12));

// ───────────────────────────────────────────── data labels

const POS = new Set<LabelPos>(['outEnd', 'inEnd', 'ctr', 'inBase', 'bestFit', 't', 'b', 'l', 'r']);

function readLabels(dl: El | undefined, base: RunStyle, ctx: ChartCtx): Labels | undefined {
  if (!dl) return undefined;
  if (kid(dl, 'c:delete')?.a.val === '1' || kid(dl, 'c:delete')?.a.val === 'true') return undefined;
  const on = (n: string): boolean => { const v = kid(dl, n)?.a.val; return v === '1' || v === 'true'; };
  const nf = kid(dl, 'c:numFmt');
  const pos = kid(dl, 'c:dLblPos')?.a.val as LabelPos | undefined;
  const off = new Set<number>();
  const at = new Map<number, LabelPos>();
  for (const d of kids(dl, 'c:dLbl')) {
    const idx = num(kid(d, 'c:idx'), 'val', -1);
    const del = kid(d, 'c:delete')?.a.val;
    if (del === '1' || del === 'true') off.add(idx);
    else if (kid(d, 'c:showVal')?.a.val === '0' && kid(d, 'c:showPercent')?.a.val !== '1' && kid(d, 'c:showCatName')?.a.val !== '1') off.add(idx);
    const p = kid(d, 'c:dLblPos')?.a.val as LabelPos | undefined;
    if (p && POS.has(p)) at.set(idx, p);
  }
  return {
    val: on('c:showVal'), pct: on('c:showPercent'), cat: on('c:showCatName'), ser: on('c:showSerName'),
    ...(pos && POS.has(pos) ? { pos } : {}),
    style: txStyle(kid(dl, 'c:txPr'), base, ctx),
    ...(nf && nf.a.sourceLinked !== '1' && nf.a.formatCode ? { code: nf.a.formatCode } : {}),
    sep: kid(dl, 'c:separator')?.t ?? ', ',
    off, at,
  };
}

const anyLabel = (l: Labels | undefined): boolean => !!l && (l.val || l.pct || l.cat || l.ser);

function labelText(s: Series, l: Labels, i: number, cat: string, total?: number): string {
  const v = s.vals[i];
  const parts: string[] = [];
  if (l.ser) parts.push(s.name);
  if (l.cat) parts.push(cat);
  if (l.val) parts.push(formatNumber(v, l.code ?? s.code));
  if (l.pct && total) parts.push(formatNumber(v / total, l.code && /%/.test(l.code) ? l.code : '0%'));
  return parts.filter((p) => p !== '').join(l.sep);
}

// ───────────────────────────────────────────── layout

function manual(el: El | undefined, box: Box): (Box & { inner: boolean }) | undefined {
  const m = kid(kid(el, 'c:layout'), 'c:manualLayout');
  if (!m) return undefined;
  const x = num(kid(m, 'c:x'), 'val'); const y = num(kid(m, 'c:y'), 'val');
  const w = num(kid(m, 'c:w'), 'val'); const h = num(kid(m, 'c:h'), 'val');
  if (x === undefined || y === undefined || w === undefined || h === undefined) return undefined;
  if (kid(m, 'c:xMode')?.a.val === 'factor' || kid(m, 'c:yMode')?.a.val === 'factor') return undefined;
  if (w <= 0 || h <= 0) return undefined;
  return { x: box.x + x * box.w, y: box.y + y * box.h, w: w * box.w, h: h * box.h, inner: kid(m, 'c:layoutTarget')?.a.val === 'inner' };
}

export function drawChart(root: El, frame: Box, w: Writer, ctx: ChartCtx): void {
  const cs = kid(root, 'c:chartSpace');
  const chart = kid(cs, 'c:chart');
  const plot = kid(chart, 'c:plotArea');
  const ptPx = 12700 * ctx.k;
  const baseRun: RunStyle = txStyle(kid(cs, 'c:txPr'), { ...DEFAULT_RUN, size: 10, font: ctx.fonts.minor, color: '#595959' }, ctx);
  const tag = { name: ctx.name, role: 'chart' };
  const px = (st: RunStyle): number => st.size * ptPx;
  const tw = (s: string, st: RunStyle): number => textWidth(s, px(st), weightOf(st) as Parameters<typeof textWidth>[2], 0) * 1.04;
  const label = (x: number, y: number, wd: number, s: string, st: RunStyle, align: 'left' | 'center' | 'right' = 'center', rotation?: number): void => {
    if (!s) return;
    const size = px(st);
    w.holder({
      x, y, w: wd, h: size * 1.2, text: s, size, weight: weightOf(st), color: st.color, alpha: st.alpha, font: st.font,
      align, leading: 1.2, ls: 0, caps: false, level: 1,
    }, tag, rotation ? { rotation, pivot: [x + wd / 2, y + size * 0.6] } : {});
  };
  /** a label centred on (cx, cy), as wide as its text */
  const labelAt = (cx: number, cy: number, s: string, st: RunStyle, align: 'left' | 'center' | 'right' = 'center'): void => {
    if (!s) return;
    const wd = tw(s, st) + 6;
    const x = align === 'left' ? cx : align === 'right' ? cx - wd : cx - wd / 2;
    label(x, cy - px(st) * 0.6, wd, s, st, align);
  };
  // chart background
  const bgFill = spFill(kid(cs, 'c:spPr'), ctx.cc);
  if (bgFill && bgFill.k !== 'none') w.shape('rect', frame, bgFill, spLine(kid(cs, 'c:spPr'), ctx.cc, ctx.k), { tag });

  // the chart area's inner edge (Office keeps about 7 pt clear)
  const pad = Math.min(9, frame.w * 0.03, frame.h * 0.03);
  let box: Box = { x: frame.x + pad, y: frame.y + pad, w: frame.w - 2 * pad, h: frame.h - 2 * pad };
  let top = box.y;
  let bottom = box.y + box.h;
  // title
  const title = kid(chart, 'c:title');
  const autoDel = kid(chart, 'c:autoTitleDeleted')?.a.val;
  if (title && autoDel !== '1' && autoDel !== 'true') {
    const t = find(title, 'c:rich');
    const st = txStyle(t, txStyle(kid(title, 'c:txPr'), { ...baseRun, size: 14 }, ctx), ctx);
    const text = richText(t);
    if (text) {
      const at = manual(title, frame);
      if (at) labelAt(at.x + tw(text, st) / 2, at.y + px(st) * 0.6, text, st);
      else label(box.x, top, box.w, text, st);
      if (!at && kid(title, 'c:overlay')?.a.val !== '1') top += px(st) * 1.5;
    }
  }
  const types = plot?.c.filter((c) => /Chart$/.test(c.n)) ?? [];
  if (!types.length) return;
  const type = types[0];
  const pie = type.n === 'c:pieChart' || type.n === 'c:doughnutChart' || type.n === 'c:pie3DChart' || type.n === 'c:ofPieChart';
  const typeLbl = kid(type, 'c:dLbls');
  const series: Series[] = kids(type, 'c:ser').map((s, i) => {
    const pts = new Map<number, Fill>();
    for (const dp of kids(s, 'c:dPt')) {
      const f = spFill(kid(dp, 'c:spPr'), ctx.cc);
      if (f) pts.set(num(kid(dp, 'c:idx'), 'val', 0), f);
    }
    const idx = num(kid(s, 'c:idx'), 'val', i);
    const fill = spFill(kid(s, 'c:spPr'), ctx.cc);
    const v = numCache(kid(s, 'c:val'));
    const mk = kid(s, 'c:marker');
    const sym = kid(mk, 'c:symbol')?.a.val;
    const lineMarkers = type.n === 'c:lineChart' && kid(type, 'c:marker')?.a.val !== '0';
    const col = autoColor(ctx.cc.scheme, idx);
    const line = spLine(kid(s, 'c:spPr'), ctx.cc, ctx.k);
    return {
      name: strCache(kid(s, 'c:tx'))[0] ?? `Series ${i + 1}`,
      cats: strCache(kid(s, 'c:cat')),
      vals: v.vals,
      ...(v.code ? { code: v.code } : {}),
      fill: fill ?? { k: 'solid', c: col, a: 1 },
      line,
      pts,
      lbl: readLabels(kid(s, 'c:dLbls') ?? typeLbl, baseRun, ctx),
      ...(lineMarkers && sym !== 'none' && (mk || type.n === 'c:lineChart')
        ? { marker: { symbol: sym ?? 'circle', size: num(kid(mk, 'c:size'), 'val', 5), fill: spFill(kid(mk, 'c:spPr'), ctx.cc), line: spLine(kid(mk, 'c:spPr'), ctx.cc, ctx.k) } }
        : {}),
      smooth: kid(s, 'c:smooth')?.a.val === '1',
    };
  });
  if (!series.length) return;
  const cats = series[0].cats.length ? series[0].cats : series[0].vals.map((_, i) => String(i + 1));
  const vary = kid(type, 'c:varyColors')?.a.val !== '0' && kid(type, 'c:varyColors')?.a.val !== 'false';
  const pieFill = (i: number): Fill => series[0].pts.get(i) ?? (vary || !kid(kids(type, 'c:ser')[0], 'c:spPr')
    ? { k: 'solid', c: autoColor(ctx.cc.scheme, i), a: 1 } : series[0].fill!);

  // legend
  const legend = kid(chart, 'c:legend');
  if (legend) {
    const pos = kid(legend, 'c:legendPos')?.a.val ?? 'r';
    const overlay = kid(legend, 'c:overlay')?.a.val === '1';
    const st = txStyle(kid(legend, 'c:txPr'), baseRun, ctx);
    const size = px(st);
    const gone = new Set(kids(legend, 'c:legendEntry').filter((e) => ['1', 'true'].includes(kid(e, 'c:delete')?.a.val ?? '')).map((e) => num(kid(e, 'c:idx'), 'val', -1)));
    const entries = (pie ? cats.map((c, i) => ({ name: c, fill: pieFill(i), line: undefined as Line | undefined }))
      : series.map((s) => ({ name: s.name, fill: s.fill!.k === 'none' && s.line ? { k: 'solid' as const, c: s.line.c, a: s.line.a } : s.fill!, line: type.n === 'c:lineChart' ? s.line : undefined })))
      .filter((_, i) => !gone.has(i));
    const key = size * 0.7;
    const widths = entries.map((e) => tw(e.name, st) + key + size * 0.9);
    const rowH = size * 1.5;
    const at = manual(legend, frame);
    const horizontal = !at && (pos === 'b' || pos === 't');
    const drawEntry = (x: number, y: number, e: typeof entries[number], wd: number): void => {
      if (type.n === 'c:lineChart' && e.line) w.hline(x, y + size * 0.65, x + key * 1.6, y + size * 0.65, { ...e.line, w: Math.max(1.5, e.line.w) }, tag);
      else w.shape('rect', { x, y: y + size * 0.3, w: key, h: key }, e.fill, undefined, { tag });
      const kx = type.n === 'c:lineChart' && e.line ? key * 1.6 + 4 : key + 4;
      label(x + kx, y, wd - kx, e.name, st, 'left');
    };
    if (horizontal) {
      // rows that wrap when the entries are wider than the chart
      const rows: number[][] = [[]];
      let run = 0;
      widths.forEach((wd, i) => {
        if (run + wd > box.w && rows[rows.length - 1].length) { rows.push([]); run = 0; }
        rows[rows.length - 1].push(i); run += wd;
      });
      const hTot = rows.length * rowH;
      let y = pos === 'b' ? bottom + pad * 0.5 - hTot : top;
      for (const r of rows) {
        const total = r.reduce((a, i) => a + widths[i], 0);
        let x = box.x + (box.w - total) / 2;
        for (const i of r) { drawEntry(x, y, entries[i], widths[i]); x += widths[i]; }
        y += rowH;
      }
      if (!overlay) { if (pos === 'b') bottom -= hTot + size * 0.9 - pad * 0.5; else top += hTot + size * 0.4; }
    } else {
      const lw = Math.min(Math.max(0, ...widths), box.w * 0.45);
      const hTot = entries.length * rowH;
      let x: number; let y: number;
      if (at) { x = at.x; y = at.y; }
      else {
        x = pos === 'l' ? box.x : box.x + box.w - lw;
        y = pos === 'tr' ? top : top + (bottom - top) / 2 - hTot / 2;
      }
      for (const e of entries) { drawEntry(x, y, e, lw); y += rowH; }
      if (!overlay && !at) {
        // shrink the plot away from the legend
        if (pos === 'l') box = { ...box, x: box.x + lw + 8, w: box.w - lw - 8 };
        else box = { ...box, w: box.w - lw - 8 };
      }
    }
  }

  const area0: Box = { x: box.x, y: top, w: box.w, h: bottom - top };
  const man = manual(plot, frame);
  if (pie) { drawPie(type, series[0], cats, man ?? area0, w, ctx, baseRun, pieFill, labelAt); return; }
  if (type.n !== 'c:barChart' && type.n !== 'c:lineChart' && type.n !== 'c:areaChart' && type.n !== 'c:bar3DChart') {
    ctx.notes.add(`a ${type.n.replace(/^c:/, '').replace(/Chart$/, '')} chart is shown as a labelled frame`);
    w.shape('rect', area0, { k: 'solid', c: '#F1F3F6', a: 1 }, { c: '#C5CBD4', a: 1, w: 1 }, { tag });
    label(area0.x, area0.y + area0.h / 2 - 8, area0.w, 'Chart', baseRun);
    return;
  }

  // axes
  const catAx = kid(plot, 'c:catAx') ?? kid(plot, 'c:dateAx');
  const valAx = kid(plot, 'c:valAx');
  const deleted = (ax: El | undefined): boolean => !ax || ['1', 'true'].includes(kid(ax, 'c:delete')?.a.val ?? '');
  const catSt = txStyle(kid(catAx, 'c:txPr'), baseRun, ctx);
  const valSt = txStyle(kid(valAx, 'c:txPr'), baseRun, ctx);
  const catLabels = !deleted(catAx) && kid(catAx, 'c:tickLblPos')?.a.val !== 'none';
  const valLabels = !deleted(valAx) && kid(valAx, 'c:tickLblPos')?.a.val !== 'none';
  const horizontal = kid(type, 'c:barDir')?.a.val === 'bar';
  const grouping = kid(type, 'c:grouping')?.a.val ?? 'clustered';
  const stacked = /stacked/i.test(grouping);
  const pct100 = grouping === 'percentStacked';
  const bars = type.n === 'c:barChart' || type.n === 'c:bar3DChart';
  const n = cats.length;
  // the stacked totals (positive and negative apart), or the values
  const totals = cats.map((_, i) => series.reduce((a, s) => a + (Number.isFinite(s.vals[i]) ? Math.abs(s.vals[i]) : 0), 0));
  const valueOf = (s: Series, i: number): number => (pct100 && totals[i] ? s.vals[i] / totals[i] : s.vals[i]);
  let dmax = 0; let dmin = 0;
  if (stacked) {
    for (let i = 0; i < n; i++) {
      let pos = 0; let neg = 0;
      for (const s of series) { const v = valueOf(s, i); if (Number.isFinite(v)) { if (v >= 0) pos += v; else neg += v; } }
      dmax = Math.max(dmax, pos); dmin = Math.min(dmin, neg);
    }
  } else {
    const all = series.flatMap((s) => s.vals.filter(Number.isFinite));
    dmax = Math.max(...all); dmin = Math.min(...all);
  }
  const scaling = kid(valAx, 'c:scaling');
  const fixed = {
    min: num(kid(scaling, 'c:min'), 'val'), max: num(kid(scaling, 'c:max'), 'val'), major: num(kid(valAx, 'c:majorUnit'), 'val'),
  };
  if (pct100) { fixed.max ??= 1; fixed.min ??= dmin < 0 ? -1 : 0; }
  const sc = axisScale(dmin, dmax, { ...(fixed.min !== undefined ? { min: fixed.min } : {}), ...(fixed.max !== undefined ? { max: fixed.max } : {}), ...(fixed.major !== undefined ? { major: fixed.major } : {}) });
  const ticks: number[] = [];
  for (let v = sc.min, i = 0; v <= sc.max + sc.step * 1e-6 && i < 200; v = clean(sc.min + ++i * sc.step)) ticks.push(v);
  const valNf = kid(valAx, 'c:numFmt');
  const valCode = valNf && valNf.a.sourceLinked !== '1' ? valNf.a.formatCode : (pct100 ? '0%' : series[0].code);
  const tickText = ticks.map((v) => formatNumber(v, valCode));
  // axis titles
  const axTitle = (ax: El | undefined): { text: string; st: RunStyle } | undefined => {
    const t = kid(ax, 'c:title');
    if (!t || deleted(ax)) return undefined;
    const rich = find(t, 'c:rich');
    const text = richText(rich);
    return text ? { text, st: txStyle(rich, txStyle(kid(t, 'c:txPr'), { ...baseRun, bold: true }, ctx), ctx) } : undefined;
  };
  const catTitle = axTitle(catAx);
  const valTitle = axTitle(valAx);
  const anyLabels = series.some((s) => anyLabel(s.lbl));
  const lblSize = Math.max(0, ...series.map((s) => (anyLabel(s.lbl) ? px(s.lbl!.style) : 0)));

  // the inner plot rectangle: the chart area less tick labels and titles
  let plotR: Box;
  // horizontal bars: categories down the left, values along the bottom
  const leftSt = horizontal ? catSt : valSt;
  const bottomSt = horizontal ? valSt : catSt;
  const leftOn = horizontal ? catLabels : valLabels;
  const bottomOn = horizontal ? valLabels : catLabels;
  const leftTitle = horizontal ? catTitle : valTitle;
  const bottomTitle = horizontal ? valTitle : catTitle;
  const leftW = leftOn ? Math.min(box.w * 0.35, Math.max(0, ...(horizontal ? cats : tickText).map((s) => tw(s, leftSt))) + 6) : 0;
  if (man?.inner) plotR = man;
  else {
    const a = man ?? area0;
    const lt = leftTitle ? px(leftTitle.st) * 1.5 : 0;
    const bt = bottomTitle ? px(bottomTitle.st) * 1.5 : 0;
    const bl = bottomOn ? px(bottomSt) * 1.5 : 0;
    const tPad = anyLabels && !horizontal ? lblSize * 1.3 : Math.max(4, px(valSt) * 0.6);
    const rPad = anyLabels && horizontal ? Math.max(...series.map((s) => tw(formatNumber(Math.max(...s.vals.filter(Number.isFinite)), s.lbl?.code ?? s.code), s.lbl?.style ?? baseRun))) + 8 : 6;
    plotR = { x: a.x + lt + leftW, y: a.y + tPad, w: a.w - lt - leftW - rPad, h: a.h - tPad - bl - bt };
  }
  if (plotR.w < 4 || plotR.h < 4) return;
  const plotTop = plotR.y; const plotBottom = plotR.y + plotR.h;
  const left = plotR.x; const right = plotR.x + plotR.w;
  const span = sc.max - sc.min || 1;
  const clampV = (v: number): number => Math.max(sc.min, Math.min(sc.max, v));
  const yOf = (v: number): number => plotBottom - ((clampV(v) - sc.min) / span) * (plotBottom - plotTop);
  const xOf = (v: number): number => left + ((clampV(v) - sc.min) / span) * (right - left);
  const base = Math.max(sc.min, Math.min(sc.max, 0));
  // the category order: bars run bottom to top, columns left to right, unless reversed
  const reversed = kid(kid(catAx, 'c:scaling'), 'c:orientation')?.a.val === 'maxMin';
  const order = (i: number): number => (horizontal !== reversed ? n - 1 - i : i);

  // gridlines
  const grid = kid(valAx, 'c:majorGridlines');
  if (grid) {
    const gl = spLine(kid(grid, 'c:spPr'), ctx.cc, ctx.k) ?? { c: '#D9D9D9', a: 1, w: 0.75 };
    for (const v of ticks) {
      if (horizontal) w.hline(xOf(v), plotTop, xOf(v), plotBottom, gl, tag);
      else w.hline(left, yOf(v), right, yOf(v), gl, tag);
    }
  }
  const catGrid = kid(catAx, 'c:majorGridlines');
  if (catGrid) {
    const gl = spLine(kid(catGrid, 'c:spPr'), ctx.cc, ctx.k) ?? { c: '#D9D9D9', a: 1, w: 0.75 };
    for (let i = 0; i <= n; i++) {
      if (horizontal) { const y = plotTop + (i * (plotBottom - plotTop)) / Math.max(1, n); w.hline(left, y, right, y, gl, tag); }
      else { const x = left + (i * (right - left)) / Math.max(1, n); w.hline(x, plotTop, x, plotBottom, gl, tag); }
    }
  }
  // value tick labels
  if (valLabels) {
    ticks.forEach((v, i) => {
      if (horizontal) labelAt(xOf(v), plotBottom + px(valSt) * 0.85, tickText[i], valSt);
      else label(left - leftW - 2, yOf(v) - px(valSt) * 0.6, leftW - 2, tickText[i], valSt, 'right');
    });
  }
  // axis titles: the left one turned a quarter
  if (leftTitle) {
    const wd = plotR.h;
    const cx = (man ?? area0).x + px(leftTitle.st) * 0.6;
    label(cx - wd / 2, plotTop + plotR.h / 2 - px(leftTitle.st) * 0.6, wd, leftTitle.text, leftTitle.st, 'center', -90);
  }
  if (bottomTitle) labelAt(left + plotR.w / 2, plotBottom + (bottomOn ? px(bottomSt) * 1.5 : 0) + px(bottomTitle.st) * 0.75, bottomTitle.text, bottomTitle.st);

  const slotW = (horizontal ? plotR.h : plotR.w) / Math.max(1, n);
  /** a data label for a bar running from v0 to v1 (value space) at cross-position c0..c1 */
  const barLabel = (s: Series, i: number, v: number, v0: number, v1: number, c0: number, c1: number): void => {
    const l = s.lbl;
    if (!anyLabel(l) || l!.off.has(i)) return;
    const text = labelText(s, l!, i, cats[i]);
    if (!text) return;
    const st = l!.style;
    const pos = l!.at.get(i) ?? l!.pos ?? (stacked ? 'ctr' : 'outEnd');
    const neg = v < 0;
    const cc = (c0 + c1) / 2;
    const gap = px(st) * 0.25;
    if (horizontal) {
      const a = xOf(neg ? v1 : v0); const b = xOf(neg ? v0 : v1); // a → b runs from the base to the end
      const end = neg ? Math.min(a, b) : Math.max(a, b); const start = neg ? Math.max(a, b) : Math.min(a, b);
      const wd = tw(text, st);
      const dir = neg ? -1 : 1;
      const x = pos === 'inEnd' ? end - dir * (gap + wd / 2) : pos === 'inBase' ? start + dir * (gap + wd / 2) : pos === 'ctr' ? (a + b) / 2 : end + dir * (gap + wd / 2);
      labelAt(x, cc, text, st);
    } else {
      const yEnd = yOf(v1); const yStart = yOf(v0);
      const h = px(st);
      const dir = neg ? 1 : -1; // up for positive
      const y = pos === 'inEnd' ? yEnd - dir * (gap + h * 0.6) : pos === 'inBase' ? yStart + dir * (gap + h * 0.6) : pos === 'ctr' ? (yEnd + yStart) / 2 : yEnd + dir * (gap + h * 0.6);
      labelAt(cc, y, text, st);
    }
  };

  if (bars) {
    const gap = num(kid(type, 'c:gapWidth'), 'val', 150) / 100;
    const overlap = stacked ? 1 : num(kid(type, 'c:overlap'), 'val', 0) / 100;
    const ns = stacked ? 1 : series.length;
    // PowerPoint: slot = ns bars − (ns − 1) overlaps + one gap, all in bar widths
    const barW = slotW / (ns - (ns - 1) * overlap + gap);
    const groupW = barW * (ns - (ns - 1) * overlap);
    const pending: (() => void)[] = [];
    cats.forEach((_, ci) => {
      const g0 = (horizontal ? plotTop : left) + order(ci) * slotW + (slotW - groupW) / 2;
      let accP = 0; let accN = 0;
      series.forEach((s, si) => {
        const v = valueOf(s, ci);
        if (!Number.isFinite(v)) return;
        // horizontal bars stack their series upward too: the first series at the bottom of a group
        const k = horizontal ? ns - 1 - si : si;
        const c0 = stacked ? g0 : g0 + k * barW * (1 - overlap);
        let v0 = base; let v1 = v;
        if (stacked) { if (v >= 0) { v0 = accP; v1 = accP + v; accP = v1; } else { v0 = accN; v1 = accN + v; accN = v1; } }
        const f = s.pts.get(ci) ?? s.fill!;
        if (horizontal) {
          const x0 = xOf(Math.min(v0, v1)); const x1 = xOf(Math.max(v0, v1));
          w.shape('rect', { x: x0, y: c0, w: Math.max(0.5, x1 - x0), h: barW }, f, s.line, { tag });
        } else {
          const y0 = yOf(Math.max(v0, v1)); const y1 = yOf(Math.min(v0, v1));
          w.shape('rect', { x: c0, y: y0, w: barW, h: Math.max(0.5, y1 - y0) }, f, s.line, { tag });
        }
        pending.push(() => barLabel(s, ci, s.vals[ci], v0, v1, c0, c0 + barW));
      });
    });
    // labels over every bar
    for (const p of pending) p();
  } else {
    // line / area
    const area = type.n === 'c:areaChart';
    const xs = (i: number): number => left + order(i) * slotW + (area && kid(valAx, 'c:crossBetween')?.a.val === 'midCat' ? 0 : slotW / 2);
    const acc = cats.map(() => 0);
    series.forEach((s) => {
      const vals = cats.map((_, i) => { const v = valueOf(s, i); return Number.isFinite(v) ? v : 0; });
      const lows = stacked ? [...acc] : cats.map(() => base);
      const highs = stacked ? vals.map((v, i) => acc[i] + v) : vals;
      if (stacked) highs.forEach((v, i) => { acc[i] = v; });
      const pts: [number, number][] = highs.map((v, i) => [xs(i), yOf(v)]);
      if (!pts.length) return;
      const col = s.line?.c ?? (s.fill?.k === 'solid' ? s.fill.c : '#4472C4');
      const cmds = s.smooth && !area ? smoothPath(pts) : pts.map((p, i) => ({ k: i ? 'L' : 'M', p }) as Cmd);
      if (area) {
        const back = lows.map((v, i) => [xs(i), yOf(v)] as [number, number]).reverse();
        const poly: Cmd[] = [...cmds, ...back.map((p) => ({ k: 'L', p }) as Cmd), { k: 'Z' }];
        w.svg([{ cmds: poly, fill: s.fill ?? { k: 'solid', c: col, a: 1 }, ...(s.line ? { line: s.line } : {}) }], tag);
      } else {
        const noLine = kid(kid(kids(type, 'c:ser')[series.indexOf(s)], 'c:spPr'), 'a:ln') && !s.line;
        if (!noLine) w.svg([{ cmds, fill: { k: 'none' }, line: { c: col, a: s.line?.a ?? 1, w: Math.max(1.5, s.line?.w ?? 2.25) } }], tag);
        if (s.marker) {
          const r = Math.max(2, s.marker.size * ptPx * 0.5);
          const mf = s.marker.fill ?? { k: 'solid' as const, c: col, a: 1 };
          for (const p of pts) w.shape(s.marker.symbol === 'square' || s.marker.symbol === 'diamond' ? 'rect' : 'ellipse', { x: p[0] - r, y: p[1] - r, w: 2 * r, h: 2 * r }, mf, s.marker.line, { tag, ...(s.marker.symbol === 'diamond' ? { rotation: 45 } : {}) });
        }
      }
      if (anyLabel(s.lbl)) {
        const l = s.lbl!;
        vals.forEach((_, i) => {
          if (l.off.has(i) || !Number.isFinite(s.vals[i])) return;
          const text = labelText(s, l, i, cats[i]);
          const st = l.style; const h = px(st); const wd = tw(text, st);
          const [x, y] = pts[i];
          const pos = l.at.get(i) ?? l.pos ?? (area ? 'ctr' : 'r');
          const g = h * 0.35 + (s.marker ? s.marker.size * ptPx * 0.5 : 2);
          if (area || pos === 'ctr') labelAt(x, area ? (y + yOf(lows[i])) / 2 : y, text, st);
          else if (pos === 't') labelAt(x, y - g - h * 0.5, text, st);
          else if (pos === 'b') labelAt(x, y + g + h * 0.5, text, st);
          else if (pos === 'l') labelAt(x - g - wd / 2, y, text, st);
          else labelAt(x + g + wd / 2, y, text, st);
        });
      }
    });
  }
  // category labels
  if (catLabels) {
    cats.forEach((c, ci) => {
      const at = order(ci) * slotW;
      if (horizontal) label(left - leftW - 2, plotTop + at + slotW / 2 - px(catSt) * 0.6, leftW - 2, c, catSt, 'right');
      else label(left + at, plotBottom + px(catSt) * 0.3, slotW, c, catSt);
    });
  }
  // axis lines (drawn last: over the bars' base, as Office does)
  const catLine = spLine(kid(catAx, 'c:spPr'), ctx.cc, ctx.k);
  if (catLine && !deleted(catAx)) {
    if (horizontal) w.hline(xOf(base), plotTop, xOf(base), plotBottom, catLine, tag);
    else w.hline(left, yOf(base), right, yOf(base), catLine, tag);
  }
  const valLine = spLine(kid(valAx, 'c:spPr'), ctx.cc, ctx.k);
  if (valLine && !deleted(valAx)) {
    if (horizontal) w.hline(left, plotBottom, right, plotBottom, valLine, tag);
    else w.hline(left, plotTop, left, plotBottom, valLine, tag);
  }
}

/** A Catmull-Rom curve through the points, as cubic Béziers (PowerPoint's smoothed line). */
function smoothPath(p: [number, number][]): Cmd[] {
  const out: Cmd[] = [{ k: 'M', p: p[0] }];
  for (let i = 0; i < p.length - 1; i++) {
    const p0 = p[i - 1] ?? p[i]; const p1 = p[i]; const p2 = p[i + 1]; const p3 = p[i + 2] ?? p2;
    out.push({ k: 'C', p: [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6, p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6, p2[0], p2[1]] } as Cmd);
  }
  return out;
}

function drawPie(
  type: El, s: Series, cats: string[], area: Box, w: Writer, ctx: ChartCtx, baseRun: RunStyle, fillOf: (i: number) => Fill,
  labelAt: (cx: number, cy: number, s: string, st: RunStyle, align?: 'left' | 'center' | 'right') => void,
): void {
  const vals = s.vals.map((v) => (Number.isFinite(v) && v > 0 ? v : 0));
  const total = vals.reduce((a, b) => a + b, 0);
  if (!total) return;
  const l = anyLabel(s.lbl) ? s.lbl! : undefined;
  const st = l?.style ?? baseRun;
  const lh = st.size * 12700 * ctx.k;
  const outside = !!l && (l.pos === 'outEnd' || [...l.at.values()].includes('outEnd'));
  // labels outside the pie take room around it
  const room = outside ? lh * 1.6 + Math.max(...cats.map((c, i) => textWidth(labelText(s, l!, i, c, total), lh, weightOf(st) as Parameters<typeof textWidth>[2], 0))) * 0.5 : 0;
  const r = Math.max(4, Math.min(area.w - 2 * room, area.h - (outside ? lh * 3 : 0)) / 2 - 4);
  const cx = area.x + area.w / 2; const cy = area.y + area.h / 2;
  const hole = type.n === 'c:doughnutChart' ? num(kid(type, 'c:holeSize'), 'val', 50) / 100 : 0;
  const ri = r * hole;
  let a = ((num(kid(type, 'c:firstSliceAng'), 'val', 0) - 90) * Math.PI) / 180;
  const paths: Parameters<Writer['svg']>[0] = [];
  const arc = (rad: number, a0: number, a1: number, cmds: Cmd[], move: boolean): void => {
    const segs = Math.max(1, Math.ceil(Math.abs(a1 - a0) / (Math.PI / 2)));
    const dt = (a1 - a0) / segs;
    const kk = (4 / 3) * Math.tan(dt / 4);
    let t = a0;
    if (move) cmds.push({ k: 'M', p: [cx + rad * Math.cos(t), cy + rad * Math.sin(t)] });
    else cmds.push({ k: 'L', p: [cx + rad * Math.cos(t), cy + rad * Math.sin(t)] });
    for (let i = 0; i < segs; i++) {
      const c1 = Math.cos(t); const s1 = Math.sin(t); const c2 = Math.cos(t + dt); const s2 = Math.sin(t + dt);
      cmds.push({ k: 'C', p: [cx + rad * (c1 - kk * s1), cy + rad * (s1 + kk * c1), cx + rad * (c2 + kk * s2), cy + rad * (s2 - kk * c2), cx + rad * c2, cy + rad * s2] });
      t += dt;
    }
  };
  const ser = kids(type, 'c:ser')[0];
  const mids: { a: number; i: number; sweep: number }[] = [];
  vals.forEach((v, i) => {
    const sweep = (v / total) * Math.PI * 2;
    if (sweep <= 0) return;
    const cmds: Cmd[] = [];
    arc(r, a, a + sweep, cmds, true);
    if (ri > 0) arc(ri, a + sweep, a, cmds, false);
    else cmds.push({ k: 'L', p: [cx, cy] });
    cmds.push({ k: 'Z' });
    const dp = kids(ser, 'c:dPt').find((d) => num(kid(d, 'c:idx'), 'val', -1) === i);
    const edge = spLine(kid(dp, 'c:spPr'), ctx.cc, ctx.k) ?? s.line ?? { c: '#FFFFFF', a: 1, w: 1.5 };
    paths.push({ cmds, fill: fillOf(i), line: edge });
    mids.push({ a: a + sweep / 2, i, sweep });
    a += sweep;
  });
  w.svg(paths, { name: ctx.name, role: 'chart' });
  if (!l) return;
  for (const m of mids) {
    if (l.off.has(m.i)) continue;
    const text = labelText(s, l, m.i, cats[m.i] ?? '', total);
    if (!text) continue;
    const pos = l.at.get(m.i) ?? l.pos ?? 'bestFit';
    const tw = textWidth(text, lh, weightOf(st) as Parameters<typeof textWidth>[2], 0);
    // bestFit: inside when the slice is wide enough for the text, else just outside
    const fits = m.sweep * (ri > 0 ? (r + ri) / 2 : r * 0.65) > tw * 0.9;
    const where = pos === 'bestFit' ? (fits ? 'ctr' : 'outEnd') : pos;
    const ca = Math.cos(m.a); const sa = Math.sin(m.a);
    if (where === 'outEnd') {
      const rr = r + lh * 0.5;
      const x = cx + rr * ca; const y = cy + rr * sa;
      labelAt(x + (ca >= 0 ? tw / 2 + 2 : -tw / 2 - 2) * Math.abs(ca), y + sa * lh * 0.4, text, st);
    } else {
      const rr = where === 'inEnd' ? r - lh * 1.2 : ri > 0 ? (r + ri) / 2 : r * 0.6;
      labelAt(cx + rr * ca, cy + rr * sa, text, st);
    }
  }
}
