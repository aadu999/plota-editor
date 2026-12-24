/**
 * The slide layouts. Each one draws a slide from its spec with the `Kit`
 * components; `LAYOUTS` maps a layout name to its function and to whether
 * the slide is dark by default. `catalog.ts` says when to use each one.
 */
import type {
  AgendaSlide, ArchitectureSlide, BulletsSlide, ChartSlide, ClosingSlide, CodeSlide, ComparisonSlide, CardsSlide,
  CoverSlide, DashboardSlide, DiagramSlide, ImageSlide, KpisSlide, LayoutName, MatrixSlide, MetricSlide, NoteItem, ProcessSlide,
  QuoteSlide, RoadmapSlide, SectionSlide, SequenceSlide, SlideSpec, StatementSlide, StepsSlide, TableSlide, TeamSlide,
  TimelineSlide, TradeoffSlide,
} from './types.ts';
import type { DEdge, DNode, Doc } from '../engine/types';
import { mermaidToDoc } from '../io/mermaid.ts';
import type { ChartSpec } from '../chart/types.ts';
import { chartTable, normalizeChartSpec } from '../chart/data.ts';
import { CW, GRID, Kit, STAGE, type TableCell, calloutGeometry, cardGeometry, ladder, pad2 } from './kit.ts';
import { FRAME_KINDS, sidePath, type Box } from './page.ts';
import { choosePath, type Area, type Pt } from './links.ts';
import { lineWidth, textHeight } from './measure.ts';
import { SLIDE_H as SH, SLIDE_W as SW, lineHeightFor } from './workarounds.ts';

/** Report a content problem on the slide being drawn. */
function specIssue(k: Kit, message: string, code: 'SPEC' | 'OVERFLOW' = 'SPEC'): void {
  k.p.ctx.issues.push({ page: k.p.ctx.pageNo, code, severity: 'error', message });
}

/** The theme's decoration for dark title slides, kept inside the right half of the slide. */
function motif(k: Kit): void {
  const { p, t } = k;
  const da = t.darkAccent;
  switch (t.motif ?? 'rings') {
    case 'none': return;
    case 'grid':
      for (let i = 0; i <= 8; i++) p.rect(720 + i * 60, 80, 1, 560, { fill: da, opacity: 0.18 });
      for (let i = 0; i <= 8; i++) p.rect(720, 80 + i * 70, 480, 1, { fill: da, opacity: 0.18 });
      p.rect(900, 220, 180, 180, { fill: da, opacity: 0.22, radius: t.radius });
      p.rect(960, 290, 180, 180, { fill: 'none', stroke: da, sw: 2, opacity: 0.6, radius: t.radius });
      return;
    case 'bars':
      [300, 420, 220, 520, 360].forEach((h, i) => p.rect(760 + i * 92, 640 - h, 56, h, { fill: da, opacity: Math.round((0.2 + i * 0.12) * 100) / 100 }));
      return;
    case 'arc':
      for (let i = 0; i < 3; i++) {
        const d = 560 - i * 150;
        p.ellipse(1240 - d, 680 - d, d, d, { fill: i === 2 ? da : t.darkSurface, opacity: i === 2 ? 0.85 : 0.5 + i * 0.2 });
      }
      return;
    default:
      for (let i = 0; i < 6; i++) {   // abstract geometric field
        p.ellipse(760 + i * 60, 120 + i * 40, 520 - i * 70, 520 - i * 70,
          { fill: 'none', stroke: da, sw: 1, opacity: Math.round((0.5 - i * 0.07) * 100) / 100 });
      }
  }
}

/**
 * Bullets at the largest size from `max` down to `min` that fits above
 * `bottom`; an OVERFLOW error when even `min` does not. `spread` opens the
 * gaps with the spare height (up to two lines' worth) and `center` sets the
 * list a little above the middle of what is left, so a short list never
 * huddles at the top. Returns the list's bottom edge.
 */
function fitBullets(k: Kit, x: number, y: number, w: number, items: string[], bottom: number, max = 20, min: number = STAGE.body, on?: string, spread = false, center = false): number {
  const tw = w - 24;
  const lo = Math.min(min, max);
  const text = (sz: number): number => items.reduce((a, it) => a + textHeight(String(it), tw, sz, 1.4), 0);
  const need = (sz: number): number => text(sz) + sz * 0.9 * (items.length - 1);
  const size = ladder(k.fs(max), lo, (sz) => y + need(sz) <= bottom);
  if (y + need(size) > bottom + 1) specIssue(k, `${items.length} points need ${Math.round(need(size))} px in ${Math.round(bottom - y)} px at ${size} px: cut words or split the slide`, 'OVERFLOW');
  const gap = spread && items.length > 1
    ? Math.max(size * 0.9, Math.min(size * 2.2, (bottom - y - text(size)) / (items.length - 1) * 0.6))
    : size * 0.9;
  const used = text(size) + gap * (items.length - 1);
  const { p, t } = k;
  let yy = center ? y + Math.max(0, (bottom - y - used) * 0.42) : y;
  const d = Math.max(7, Math.round(size * 0.4));
  for (const it of items) {
    p.rect(x, yy + size * 0.7 - d / 2, d, d, { fill: k.accent('accent'), radius: 2 });
    const h = textHeight(String(it), tw, size, 1.4);
    p.text(x + 24, yy, tw, h, String(it), { size, color: t.text, leading: 1.4, on });
    yy += h + gap;
  }
  return yy - gap;
}

/** Width of a call-to-action label. */

/** bottom of the content area, with or without a takeaway bar */
const bottomOf = (s: { takeaway?: string }, withBar = 596, without = 650): number => (s.takeaway ? withBar : without);

/** Height a card's content needs (the measure `Kit.card` lays it out with). */
function cardNeed(it: { title?: string; body?: string; icon?: string; tag?: string }, w: number, ts: number, bs: number, style: string, num: number | undefined, k: Kit): number {
  const g = cardGeometry(k, ts, style);
  const inner = w - 2 * g.pad - (style === 'accent' ? 4 : 0);
  let h = 2 * g.pad + g.top + (it.icon ? g.icon + g.iconGap : num !== undefined ? g.num + g.iconGap : 0);
  const tag = it.tag && !it.icon && num === undefined ? lineWidth(it.tag.toUpperCase(), 12, { weight: 700, ls: 0.6 }) + 32 : 0;
  if (it.title) h += textHeight(it.title, inner - tag, ts, 1.25, { weight: 800 }) + (it.body ? g.titleGap : 0);
  if (it.body) h += textHeight(it.body, inner, bs, 1.45);
  return Math.ceil(h);
}

function takeaway(k: Kit, s: { takeaway?: string; takeaway_color?: string }): void {
  if (s.takeaway) k.takeaway(s.takeaway, s.takeaway_color ?? 'primary');
}

function cover(k: Kit, s: CoverSlide): void {
  const { p, t } = k;
  const da = t.darkAccent;
  if (s.image && p.image(s.image, 640, 0, 640, SH)) p.rect(640, 0, 640, SH, { fill: t.darkBg, opacity: 0.35 });
  else motif(k);
  p.rect(0, 0, 12, SH, { fill: da });
  // title, subtitle and byline stacked as set, the block a little above the middle
  const title = s.title ?? '';
  const ts = ladder(56, 36, (z) => textHeight(title, 560, z, 1.08, { weight: 900, ls: -1 }) <= 250);
  const th = Math.min(250, textHeight(title, 560, ts, 1.08, { weight: 900, ls: -1 }));
  const sub = s.subtitle ?? '';
  const ss = sub ? ladder(21, STAGE.body, (z) => textHeight(sub, 540, z, 1.35) <= 110) : 21;
  const sh = sub ? Math.min(110, textHeight(sub, 540, ss, 1.35)) : 0;
  const by = s.byline ?? '';
  const bh = by ? Math.min(80, textHeight(by, 520, 15, 1.5)) : 0;
  const block = 34 + th + (sh ? 26 + sh : 0) + 40 + (bh ? 24 + bh : 0);
  let y = Math.max(70, (SH - block) * 0.45);
  p.text(80, y, 520, 20, s.kicker ?? '', { size: 14, weight: 700, color: da, caps: true, ls: 2, leading: 1.2, fit: STAGE.caption });
  y += 34;
  p.text(80, y, 560, th, title, { size: ts, weight: t.titleWeight ?? 900, color: t.darkInk, leading: 1.08, fit: 36, ls: -1, font: t.fontHead });
  y += th;
  if (sh) { p.text(80, y + 26, 540, sh, sub, { size: ss, color: t.darkText, leading: 1.35, fit: STAGE.body }); y += 26 + sh; }
  p.rect(80, y + 36, 64, 4, { fill: da });
  y += 40;
  if (bh) p.text(80, y + 24, 520, bh, by, { size: 15, color: t.darkMute, leading: 1.5, fit: STAGE.caption });
}

function section(k: Kit, s: SectionSlide): void {
  const { p, t } = k;
  const da = t.darkAccent;
  p.rect(0, 0, 12, SH, { fill: da });
  const all = s.points ?? [];
  if (all.length > 8) specIssue(k, `section: ${all.length} points, at most 8 fit beside the title: cut ${all.length - 8} or move them to a bullets slide`, 'OVERFLOW');
  const pts = all.slice(0, 8);
  const lw = pts.length ? 600 : 1000;
  const title = s.title ?? '';
  const ts = ladder(48, 32, (z) => textHeight(title, lw, z, 1.1, { weight: 900, ls: -0.8 }) <= 170);
  const th = Math.min(170, textHeight(title, lw, ts, 1.1, { weight: 900, ls: -0.8 }));
  const sub = s.subtitle ?? '';
  const ss = sub ? ladder(20, STAGE.body, (z) => textHeight(sub, lw - 20, z, 1.4) <= 120) : 20;
  const sh = sub ? Math.min(120, textHeight(sub, lw - 20, ss, 1.4)) : 0;
  const block = 140 + 16 + th + (sh ? 18 + sh : 0);
  const mid = SH / 2;
  let y = mid - block / 2;
  p.text(80, y, 400, 140, pad2(s.number), { size: 128, weight: 900, color: da, leading: 1.0, ls: -4 });
  y += 156;
  p.text(80, y, lw, th, title, { size: ts, weight: 900, color: t.darkInk, leading: 1.1, fit: 32, ls: -0.8 });
  y += th + 18;
  if (sh) p.text(80, y, lw - 20, sh, sub, { size: ss, color: t.darkText, leading: 1.4, fit: STAGE.body });
  if (pts.length) {
    const x = 790;
    const w = SW - 80 - x - 36;
    const room = 470;
    const gapOf = (z: number): number => Math.max(z * 0.8, Math.min(z * 1.6, (room - pts.reduce((a, it) => a + textHeight(it, w, z, 1.35), 0)) / Math.max(1, pts.length - 1)));
    const size = ladder(20, STAGE.body, (z) => pts.reduce((a, it) => a + textHeight(it, w, z, 1.35), 0) + z * 0.8 * (pts.length - 1) <= room);
    const gap = gapOf(size);
    const hs = pts.map((it) => textHeight(it, w, size, 1.35));
    const used = hs.reduce((a, v) => a + v, 0) + gap * (pts.length - 1);
    let yy = mid - used / 2;
    p.rect(x - 30, yy - 8, 1, used + 16, { fill: t.darkLine });
    pts.forEach((it, i) => {
      p.text(x, yy + (size - 14) * 0.35, 32, 20, pad2(i + 1), { size: 14, weight: 800, color: da, leading: 1.3 });
      p.text(x + 36, yy, w, hs[i], it, { size, color: t.darkText, leading: 1.35, fit: STAGE.body });
      yy += hs[i] + gap;
    });
  }
}

function agenda(k: Kit, s: AgendaSlide): void {
  const { p, t } = k;
  k.chrome(s.kicker ?? 'Agenda', s.title ?? 'Agenda', s.subtitle);
  const items = s.items;
  const n = items.length;
  const cols = n <= 5 ? 1 : 2;
  const per = cols === 1 ? n : Math.ceil(n / 2);
  const w = cols === 1 ? CW : (CW - 32) / 2;
  const top = 160;
  const bottom = 650;
  const rh = Math.min(cols === 1 ? 124 : 112, (bottom - top) / per);
  const ts = Math.max(16, Math.min(24, Math.round(rh * 0.19)));
  const ds = rh >= 80 ? 17 : STAGE.body;
  const nw = Math.round(Math.min(80, rh * 0.75));
  const y0 = top + (bottom - top - per * rh) * 0.45;
  items.forEach((it, i) => {
    const c = Math.floor(i / per);
    const r = i % per;
    const x = GRID.left + c * (w + 32);
    const y = y0 + r * rh;
    const cut = it.indexOf(' | ');
    const title = cut >= 0 ? it.slice(0, cut) : it;
    const desc = cut >= 0 ? it.slice(cut + 3) : '';
    const bh = rh - 12;
    p.rect(x, y, w, bh, { fill: t.surface, radius: t.radius });
    p.rect(x, y, nw, bh, {
      fill: t.primary, radius: t.radius, text: pad2(i + 1),
      tstyle: { fontSize: Math.round(nw * 0.32), fontWeight: 900, color: t.onAccent, align: 'center', valign: 'middle', padding: 0, lineHeight: lineHeightFor(1), fontFamily: t.fontHead },
    });
    const page = s.pages?.[i];
    const tw = w - nw - 20 - (page ? 76 : 24);
    const th = Math.ceil(ts * 1.3);
    const dh = desc ? Math.min(bh - th - 18, textHeight(desc, tw, ds, 1.35)) : 0;
    const ty = y + (bh - th - (desc ? dh + 4 : 0)) / 2;
    p.text(x + nw + 20, ty, tw, th, title, { size: ts, weight: 800, color: t.ink, leading: 1.3, fit: STAGE.body, on: t.surface });
    if (desc) p.text(x + nw + 20, ty + th + 4, tw, dh, desc, { size: ds, color: t.mute, leading: 1.35, fit: STAGE.dense, on: t.surface });
    if (page) {
      p.text(x + w - 72, y, 56, bh, `p.${page}`, {
        size: 14, weight: 700, color: k.ta('accent'), align: 'right', valign: 'middle', leading: 1.2, on: t.surface,
      });
    }
  });
}

function statement(k: Kit, s: StatementSlide): void {
  const { p, t } = k;
  k.chrome(s.kicker, undefined, undefined, s.badge);
  const w = 1000;
  const top = 130;
  const bottom = 640;
  const sup = s.support ?? '';
  const ss = sup ? ladder(22, STAGE.body, (z) => textHeight(sup, 900, z, 1.5) <= 150) : 22;
  const sh = sup ? Math.min(150, textHeight(sup, 900, ss, 1.5)) : 0;
  const room = bottom - top - (sh ? sh + 40 : 0);
  const size = ladder(56, 26, (z) => textHeight(s.statement, w, z, 1.16, { weight: 900, ls: -0.8 }) <= Math.min(room, 330));
  const h = Math.min(room, 330, textHeight(s.statement, w, size, 1.16, { weight: 900, ls: -0.8 }));
  const block = h + (sh ? 40 + sh : 0);
  const y = top + (bottom - top - block) * 0.45;
  p.rect(GRID.left, y + 6, 8, block - 6, { fill: t.accents.accent });
  p.text(GRID.left + 40, y, w, h, s.statement, { size, weight: 900, color: t.ink, leading: 1.16, fit: 26, ls: -0.8 });
  if (sh) p.text(GRID.left + 40, y + h + 40, 900, sh, sup, { size: ss, color: t.mute, leading: 1.5, fit: STAGE.body });
}

function kpis(k: Kit, s: KpisSlide): void {
  k.chrome(s.kicker, s.title, s.subtitle, s.badge);
  const n = s.items.length;
  const gap = k.sp(24);
  const w = (CW - gap * (n - 1)) / n;
  const top = 160;
  const bottom = bottomOf(s);
  const pts = s.points ?? [];
  const ps = pts.length ? ladder(k.fs(20), STAGE.body, (z) => bulletsNeed(pts, CW, z) <= (bottom - top) * 0.4) : 0;
  const ph = pts.length ? bulletsNeed(pts, CW, ps) : 0;
  const avail = bottom - top - (pts.length ? ph + k.sp(36) : 0);
  const g0 = k.kpiGeometry();
  const tileNeed = (vs: number): number => {
    const g = k.kpiGeometry(0, vs);
    const note = Math.max(0, ...s.items.map((it) => (it.note ? textHeight(it.note, w - 2 * g.pad, g.ns, 1.4) + 4 : -4)));
    return Math.ceil(g.ny + note + g.pad);
  };
  // the value as large as the narrowest tile and the height allow
  const cap = k.fs(n <= 2 ? 104 : n === 3 ? 88 : n === 4 ? 68 : 56);
  const vs = ladder(cap, Math.min(28, g0.vs), (z) => tileNeed(z) <= avail
    && s.items.every((it) => lineWidth(String(it.value), z, { weight: 900, ls: -1 }) <= w - 2 * g0.pad));
  const need = tileNeed(vs);
  const h = Math.min(avail, Math.max(need + 40, Math.min(avail * 0.62, need * 1.45, w * 0.8)));
  const block = h + (pts.length ? k.sp(36) + ph : 0);
  const y = top + Math.max(0, (bottom - top - block) * 0.45);
  s.items.forEach((it, i) => k.kpi(GRID.left + i * (w + gap), y, w, h, String(it.value), it.label, it.note, it.color ?? 'primary', vs));
  if (pts.length) fitBullets(k, GRID.left, y + h + k.sp(36), CW, pts, y + h + k.sp(36) + ph + 1, ps, STAGE.body);
  takeaway(k, s);
}

function cards(k: Kit, s: CardsSlide): void {
  k.chrome(s.kicker, s.title, s.subtitle, s.badge);
  const n = s.items.length;
  const cols = s.cols || (n <= 4 ? n : [5, 6, 9].includes(n) ? 3 : 4);
  const rows = Math.ceil(n / cols);
  const top = 160;
  const bottom = bottomOf(s, 598, 650);
  const gap = 24;
  const w = (CW - gap * (cols - 1)) / cols;
  const style = s.style ?? k.t.cardStyle ?? 'accent';
  const cellH = (bottom - top - gap * (rows - 1)) / rows;
  const num = (i: number): number | undefined => (s.numbered ? i + 1 : undefined);
  const rowNeed = (r: number, ts: number, bs: number): number => Math.max(...s.items.slice(r * cols, r * cols + cols).map((it, j) => cardNeed(it, w, ts, bs, style, num(r * cols + j), k)));
  const need = (ts: number, bs: number): number => Math.max(...Array.from({ length: rows }, (_, r) => rowNeed(r, ts, bs)));
  const f = gridFit(k, w, cellH, need, STAGE.body, { titlesOnly: s.items.every((it) => !it.body), minFrac: rows === 1 ? (n <= 2 ? 0.42 : 0.5) : 0 });
  const y0 = top + (bottom - top - rows * f.h - gap * (rows - 1)) * 0.45;
  s.items.forEach((it, i) => {
    const r = Math.floor(i / cols);
    const c = i % cols;
    // spare height goes between the icon and the title: every title in a row on one line
    // (a card without an icon centres its text block instead, the row still sharing one title line)
    const spare = Math.max(0, f.h - rowNeed(r, f.ts, f.bs));
    const lift = it.icon || s.numbered ? spare : Math.round(spare * 0.45);
    k.card(GRID.left + c * (w + gap), y0 + r * (f.h + gap), w, f.h, {
      title: it.title, body: it.body, icon: it.icon, color: it.color ?? s.color ?? 'primary', tag: it.tag,
      style, number: num(i), titleSize: f.ts, bodySize: f.bs, lift,
    });
  });
  takeaway(k, s);
}

function process(k: Kit, s: ProcessSlide): void {
  const { p, t } = k;
  k.chrome(s.kicker, s.title, s.subtitle, s.badge);
  const n = s.steps.length;
  const gap = n > 5 ? 30 : 40;
  const w = (CW - gap * (n - 1)) / n;
  const top = 160;
  const bottom = bottomOf(s);
  const laneH = s.lane ? 34 : 0;
  const note = s.note ?? '';
  const ns = note ? ladder(k.fs(18), STAGE.body, (z) => textHeight(note, CW, z, 1.45) <= 90) : 0;
  const nh = note ? Math.min(90, textHeight(note, CW, ns, 1.45)) : 0;
  const avail = bottom - top - laneH - (nh ? nh + 28 : 0);
  const num = (i: number): number | undefined => (s.steps[i].icon ? undefined : i + 1);
  const need = (ts: number, bs: number): number => Math.max(...s.steps.map((st, i) => cardNeed(st, w, ts, bs, 'top', num(i), k)));
  const f = gridFit(k, w, avail, need, n >= 5 ? STAGE.dense : STAGE.body, { titlesOnly: s.steps.every((st) => !st.body), minFrac: 0.5 });
  const block = laneH + f.h + (nh ? nh + 28 : 0);
  const y = top + Math.max(0, (bottom - top - block) * 0.45) + laneH;
  s.steps.forEach((st, i) => {
    const x = GRID.left + i * (w + gap);
    k.card(x, y, w, f.h, {
      title: st.title, body: st.body, icon: st.icon, color: st.color ?? s.color ?? 'primary', tag: st.tag, style: 'top',
      number: num(i), titleSize: f.ts, bodySize: f.bs, bodyMin: n >= 5 ? STAGE.dense : STAGE.body, lift: Math.max(0, f.h - f.need),
    });
    if (i < n - 1) p.arrow([[x + w + 5, y + f.h / 2], [x + w + gap - 5, y + f.h / 2]], { color: t.mute, width: 1.8 });
  });
  if (s.lane) p.text(GRID.left, y - laneH, CW, 20, s.lane, { size: 13, weight: 700, color: t.mute, caps: true, ls: 1, leading: 1.2, fit: STAGE.caption });
  if (note) p.text(GRID.left, y + f.h + 28, CW, nh, note, { size: ns, color: t.text, leading: 1.45, fit: STAGE.body });
  takeaway(k, s);
}

/** The numbered notes panel beside a diagram. */
function notesPanel(k: Kit, notes: NoteItem[], x: number, w: number, top: number, bottom: number, numbered: boolean): void {
  const { p, t } = k;
  const gap = 12;
  const hh = (bottom - top - gap * (notes.length - 1)) / notes.length;
  const tx = numbered ? 52 : 20;
  const tw = w - tx - 16;
  // one size for the panel: the largest at which every note fits its box
  const fits = (ts: number, bs: number): boolean => notes.every((it) => 16 + textHeight(it.title, tw, ts, 1.3, { weight: 800 }) + 4 + (it.body ? textHeight(it.body, tw, bs, 1.4) : 0) + 12 <= hh);
  const pairs: [number, number][] = [[18, 16], [17, 15.5], [16, 15], [16, 14.5], [15, 14]];
  const [ts, bs] = pairs.find(([a, b]) => fits(k.fs(a), k.fs(b))) ?? [15, 14];
  let y = top;
  notes.forEach((it, i) => {
    const c = it.color ?? 'primary';
    p.rect(x, y, w, hh, { fill: t.bg, stroke: t.line, sw: 1, radius: t.radius });
    p.rect(x, y, 4, hh, { fill: k.accent(c) });
    if (numbered) k.num(x + 16, y + 14, it.n ?? i + 1, c, 26);
    const th = Math.min(hh - 28, textHeight(it.title, tw, k.fs(ts), 1.3, { weight: 800 }));
    p.text(x + tx, y + 16, tw, th, it.title, { size: k.fs(ts), weight: 800, color: t.ink, leading: 1.3, fit: STAGE.dense });
    if (it.body) p.text(x + tx, y + 20 + th, tw, hh - 32 - th, it.body, { size: k.fs(bs), color: t.text, leading: 1.4, fit: STAGE.dense });
    y += hh + gap;
  });
}

/** Free layout on a 12 × 6 grid: zones and nodes use `[col, row, colspan, rowspan]`. */
/**
 * A box's morph id on the shapes just drawn for it (its body, then its text
 * and icon holders, in order), so a morph pairs it with the box of the same
 * id on the next slide whatever its title says.
 */
function tagMorph(nodes: Record<string, DNode>, before: Set<string>, id: unknown): void {
  if (typeof id !== 'string' || !id) return;
  let k = 0;
  for (const [nid, n] of Object.entries(nodes)) {
    if (before.has(nid)) continue;
    n.meta = { ...(n.meta ?? {}), morphId: k === 0 ? id : `${id}#${k}` };
    k++;
  }
}

function architecture(k: Kit, s: ArchitectureSlide): void {
  const { p, t } = k;
  k.chrome(s.kicker, s.title, s.subtitle, s.badge);
  const right = s.notes?.length ? s.notes : undefined;
  const areaW = right ? 760 : CW;
  const top = 160;
  const bottom = bottomOf(s);
  const cw = areaW / 12;
  const rh = (bottom - top) / 6;
  const box = ([c, r, cs, rs]: number[], inset = 10): Box =>
    [GRID.left + c * cw + inset, top + r * rh + inset, cs * cw - 2 * inset, rs * rh - 2 * inset];
  for (const z of s.zones ?? []) {
    const [x, y, w, h] = box(z.at, 4);
    k.zone(x, y, w, h, z.label, z.color ?? 'primary', z.dashed ?? true);
  }
  const boxes = new Map<string, Box>();
  for (const nd of s.nodes) {
    const [x, y0, w, h] = box(nd.at, nd.inset ?? 16);
    const bh = Math.min(h, nd.h ?? 58);
    const y = y0 + (h - bh) / 2;
    const before = new Set(Object.keys(p.nodes));
    boxes.set(nd.id, k.node(x, y, w, bh, nd.title, nd.sub, nd.icon, nd.color ?? 'primary', nd.variant ?? 'light'));
    tagMorph(p.nodes, before, nd.morph_id ?? nd.morphId);
    if (nd.marker !== undefined && nd.marker !== '' && nd.marker !== 0) k.num(x + w - 13, y - 13, nd.marker, nd.marker_color ?? 'red', 24);
  }
  const areaOf = new Map([...boxes].map(([id, [x, y, w, h]]): [string, Area] => [id, { x, y, w, h }]));
  const drawn: { from: string; to: string; pts: Pt[] }[] = [];
  for (const ln of s.links ?? []) {
    const a = boxes.get(ln.from);
    const b = boxes.get(ln.to);
    if (!a || !b) {
      p.ctx.issues.push({ page: p.ctx.pageNo, code: 'SPEC', severity: 'error', message: `link ${ln.from} → ${ln.to} names a node that does not exist` });
      continue;
    }
    const sides = ln.sides ?? 'ew';
    // the stated sides stand while the path crosses nothing; otherwise the sides that do not
    const pts = choosePath(areaOf.get(ln.from)!, areaOf.get(ln.to)!, sidePath(a, b, sides[0], sides[1]), sides, {
      boxes: [...areaOf.values()],
      labelled: !!ln.label,
      labels: p.solids.filter((q) => q.kind === 'label'),
      drawn: drawn.map((d) => ({ pts: d.pts, fan: d.from === ln.from || d.to === ln.to })),
      area: { x: GRID.left - 24, y: top - 14, w: areaW + 48, h: bottom - top + 24 },
    });
    drawn.push({ from: ln.from, to: ln.to, pts });
    p.arrow(pts, {
      color: ln.color ? k.accent(ln.color) : t.ink, dashed: ln.dashed ?? false, label: ln.label,
      width: ln.width ?? 1.5, start: ln.both ?? false,
    });
  }
  if (right) notesPanel(k, right, GRID.left + areaW + 32, CW - areaW - 32, top, bottom, true);
  takeaway(k, s);
}

function sequence(k: Kit, s: SequenceSlide): void {
  const { p, t } = k;
  k.chrome(s.kicker, s.title, s.subtitle, s.badge);
  const parts = s.participants;
  const n = parts.length;
  const notes = s.notes?.length ? s.notes : undefined;
  const areaW = notes ? 800 : CW;
  const top = 160;
  const bottom = bottomOf(s);
  const gap = 16;
  const w = (areaW - gap * (n - 1)) / n;
  const msgs = s.messages;
  const hh = 48;
  const step = Math.min(96, (bottom - top - hh - 40) / Math.max(msgs.length, 1));
  const used = hh + 48 + step * Math.max(msgs.length - 1, 0) + 40;
  // a short exchange sits a little above the middle of the area, not stuck under the title
  const y0 = notes ? top : top + Math.max(0, (bottom - top - used) * 0.4);
  const end = notes ? bottom : y0 + used;
  const xs: number[] = [];
  parts.forEach((pa, i) => {
    const x = GRID.left + i * (w + gap);
    const before = new Set(Object.keys(p.nodes));
    k.node(x, y0, w, hh, pa.name, undefined, pa.icon, pa.color ?? 'primary', pa.variant ?? 'dark');
    tagMorph(p.nodes, before, pa.morph_id ?? pa.morphId);
    xs.push(x + w / 2);
    p.lifeline(x + w / 2, y0 + hh + 4, end);
  });
  const idx = new Map(parts.map((pa, i) => [pa.name, i]));
  const ls = step >= 72 ? 16 : 14;
  let y = y0 + hh + 36 + Math.min(12, step * 0.25);
  const lh = Math.ceil(ls * 1.3);
  msgs.forEach((m, j) => {
    const ia = idx.get(m.from);
    const ib = idx.get(m.to);
    if (ia === undefined || ib === undefined) {
      p.ctx.issues.push({ page: p.ctx.pageNo, code: 'SPEC', severity: 'error', message: `message "${m.label}" names a participant that does not exist` });
      y += step;
      return;
    }
    const a = xs[ia];
    const b = xs[ib];
    const c = m.color ? k.accent(m.color) : t.ink;
    const mono = m.mono ?? true;
    // a label takes two lines when the gap between the lifelines is narrow and the step allows
    const rows = step >= 2 * lh + 14 ? 2 : 1;
    if (a === b) {
      p.arrow([[a, y - 8], [a + 34, y - 8], [a + 34, y + 4], [a + 3, y + 4]], { color: c, width: 1.4 });
      p.text(a + 42, y - lh + 2, Math.min(320, SW - GRID.right - a - 42), lh, m.label, { size: ls, color: t.ink, mono, leading: 1.3, fit: STAGE.caption });
    } else {
      p.arrow([[a, y], [b + (b > a ? -3 : 3), y]], { color: c, width: 1.5, dashed: m.reply ?? false });
      const bw = Math.abs(b - a) - 20;
      const one = lineWidth(m.label, ls, { mono }) <= bw;
      const lines = one ? 1 : rows;
      p.text(Math.min(a, b) + 10, y - 5 - lines * lh, bw, lines * lh, m.label, {
        size: ls, color: t.ink, mono, leading: 1.3, align: b > a ? 'left' : 'right', valign: 'bottom', fit: STAGE.caption,
      });
    }
    if (s.numbered ?? true) k.num(a !== b ? Math.min(a, b) - 30 : a - 30, y - 12, j + 1, m.marker_color ?? 'primary', 24);
    y += step;
  });
  if (notes) notesPanel(k, notes, GRID.left + areaW + 32, CW - areaW - 32, top, bottom, false);
  takeaway(k, s);
}

function table(k: Kit, s: TableSlide): void {
  k.chrome(s.kicker, s.title, s.subtitle, s.badge);
  // a row is a list of cells, or {cells, status}; a cell is text or {text, status}
  const raw = s.rows as unknown[];
  const status: (string | undefined)[] = [undefined];
  const body: TableCell[][] = raw.map((r) => {
    if (Array.isArray(r)) { status.push(undefined); return r as TableCell[]; }
    const o = (r ?? {}) as { cells?: TableCell[]; values?: TableCell[]; status?: string };
    status.push(o.status);
    return o.cells ?? o.values ?? [];
  });
  const rows: TableCell[][] = [s.header, ...body];
  const rel = s.widths?.length === s.header.length ? s.widths : s.header.map(() => 1);
  const total = rel.reduce((a, v) => a + v, 0);
  const widths = rel.map((w) => (CW * w) / total);
  k.table(GRID.left, 160, widths, rows, { maxY: bottomOf(s), size: s.size, fill: true, status });
  takeaway(k, s);
}

function timeline(k: Kit, s: TimelineSlide): void {
  const { p, t } = k;
  k.chrome(s.kicker, s.title, s.subtitle, s.badge);
  const ev = s.events;
  const n = ev.length;
  const top = 160;
  const bottom = bottomOf(s);
  const y0 = Math.round((top + bottom) / 2);
  const x0 = GRID.left + 20;
  const x1 = SW - GRID.right - 20;
  const step = n > 1 ? (x1 - x0) / (n - 1) : 0;
  // boxes alternate above and below: neighbours on one side are two steps apart
  const w = n > 1 ? Math.max(150, Math.min(k.sp(400), (2 * step + 4) / 1.5 - 8)) : 400;
  const stem = 34;
  const bhMax = Math.floor(y0 - top - stem - 6);
  const pad = 18;
  const iw = w - 2 * pad;
  const need = (ts: number, bs: number): number => Math.max(...ev.map((e) => {
    const ds = Math.max(STAGE.caption, Math.round(ts * 0.62));
    return pad + Math.ceil(ds * 1.35) + 6 + textHeight(e.title, iw, ts, 1.25, { weight: 800 }) + (e.body ? 6 + textHeight(e.body, iw, bs, 1.4) : 0) + pad;
  }));
  const pairs: [number, number][] = [[24, 18], [22, 18], [21, 17], [20, 17], [19, 16], [18, 16], [17, 15], [16, 14]];
  const [ts, bs] = (pairs.find(([a, b]) => need(k.fs(a), k.fs(b)) <= bhMax) ?? pairs[pairs.length - 1]).map((v) => k.fs(v));
  const ds = Math.max(STAGE.caption, Math.round(ts * 0.62));
  const bh = Math.min(bhMax, need(ts, bs) + 8);
  p.rect(x0, y0 - 2, x1 - x0, 4, { fill: t.line, radius: 2 });
  ev.forEach((e, i) => {
    const x = x0 + i * step;
    const c = k.accent(e.color ?? 'primary');
    const dot = k.graphicInk(e.color ?? 'primary', t.bg, 'timeline marker');
    p.ellipse(x - 10, y0 - 10, 20, 20, { fill: t.bg, stroke: dot, sw: 4 });
    const up = i % 2 === 0;
    const bx = Math.min(Math.max(x - w / 2, GRID.left), SW - GRID.right - w);
    const by = up ? y0 - stem - 6 - bh : y0 + stem + 6;
    p.rect(x - 0.75, up ? by + bh : y0 + 10, 1.5, stem - 4 + 6, { fill: c });
    p.rect(bx, by, w, bh, { fill: t.bg, stroke: t.line, sw: 1, radius: t.radius, shadow: true });
    p.rect(bx, by, w, 4, { fill: c });
    const dh = Math.ceil(ds * 1.35);
    p.text(bx + pad, by + pad, iw, dh, e.date, { size: ds, weight: 800, color: k.ta(e.color ?? 'primary'), caps: true, ls: 0.8, leading: 1.2, fit: STAGE.caption });
    const th = textHeight(e.title, iw, ts, 1.25, { weight: 800 });
    p.text(bx + pad, by + pad + dh + 6, iw, th, e.title, { size: ts, weight: 800, color: t.ink, leading: 1.25, fit: STAGE.body });
    if (e.body) p.text(bx + pad, by + pad + dh + 12 + th, iw, bh - 2 * pad - dh - 12 - th, e.body, { size: bs, color: t.text, leading: 1.4, fit: STAGE.dense });
  });
  takeaway(k, s);
}

function comparison(k: Kit, s: ComparisonSlide): void {
  const { p, t } = k;
  k.chrome(s.kicker, s.title, s.subtitle, s.badge);
  const w = (CW - 72) / 2;
  const top = 160;
  const bottom = bottomOf(s);
  // neutral by default (a grey "from", the brand colour "to"); `tone: "good-bad"` judges red against green
  const judged = s.tone === 'good-bad';
  const sides = [s.left, s.right];
  const iw = w - 48 - 40;
  const room = bottom - top - 186;
  const size = ladder(k.fs(21), STAGE.body, (z) => sides.every((sd) => sd.items.reduce((a, it) => a + textHeight(it, iw, z, 1.4), 0) + z * 0.8 * (sd.items.length - 1) <= room));
  // panels as tall as their items plus air (two short lists never become two empty slabs), centred
  const listH = (sd: typeof sides[number]): number => sd.items.reduce((a, it) => a + textHeight(it, iw, size, 1.4), 0) + size * 1.6 * (sd.items.length - 1);
  const ph = Math.min(bottom - top, Math.max(124 + Math.max(...sides.map(listH)) + 48, (bottom - top) * 0.6));
  const py = top + (bottom - top - ph) * 0.45;
  sides.forEach((side, i) => {
    const x = GRID.left + i * (w + 72);
    const c = side.color ?? (judged ? (i === 0 ? 'red' : 'green') : (i === 0 ? 'mute' : 'primary'));
    const tint = k.tint(c);
    p.rect(x, py, w, ph, { fill: tint, radius: t.radius });
    k.pill(x + 28, py + 24, side.label, c);
    p.text(x + 28, py + 62, w - 56, 40, side.title, { size: k.fs(26), weight: 900, color: t.ink, leading: 1.2, fit: 18, on: tint });
    const hs = side.items.map((it) => textHeight(it, iw, size, 1.4));
    const used = hs.reduce((a, v) => a + v, 0);
    const gap = side.items.length > 1 ? Math.max(size * 0.8, Math.min(size * 1.6, (ph - 172 - used) / (side.items.length - 1))) : 0;
    let yy = py + 124;
    side.items.forEach((it, j) => {
      const icon = side.icon ?? (judged ? (i === 0 ? 'times' : 'check') : undefined);
      const m = Math.round(size * 1.45);
      if (icon) k.iconTile(x + 28, yy + (size * 1.4 - m) / 2, icon, c, m, false);
      else p.ellipse(x + 28 + m / 2 - 5, yy + size * 0.7 - 5, 10, 10, { fill: k.graphicInk(c, tint, 'comparison marker') });
      p.text(x + 28 + 40, yy, iw, hs[j], it, { size, color: t.text, leading: 1.4, on: tint });
      yy += hs[j] + gap;
    });
    if (yy - gap > py + ph - 12) specIssue(k, `comparison ${i ? 'right' : 'left'}: items need ${Math.round(yy - gap - py - ph + 12)} px more: cut words or items`, 'OVERFLOW');
  });
  const cx = GRID.left + w + 36;
  const cy = py + ph / 2;
  p.ellipse(cx - 24, cy - 24, 48, 48, { fill: t.primary });
  p.icon('arrowright', cx - 11, cy - 11, 22, t.onAccent);
  takeaway(k, s);
}

/** A slide chart spec → a validated `ChartSpec`, or a SPEC issue. */
function slideChart(k: Kit, raw: unknown, title?: string): ChartSpec | undefined {
  const spec = normalizeChartSpec(raw);
  if (!spec || !chartTable(spec.data).series.length && !spec.data.links?.length && !spec.data.tree?.length
    && !spec.data.points?.length && spec.data.value === undefined && !spec.data.rows?.length) {
    specIssue(k, `chart${title ? ` "${title}"` : ''}: no data (give data.categories + data.series, data.rows, data.links, data.tree or data.value)`);
    return undefined;
  }
  return spec;
}

/**
 * A real data chart (`src/chart`, drawn by ECharts) on a surface panel, with
 * an optional insight panel. The original spec — `data[{label,value,display,
 * highlight}]` — still works: it becomes horizontal bars, the highlight in
 * the accent and the rest in the theme's neutral, the value labels as given.
 */
function chart(k: Kit, s: ChartSlide): void {
  const { p, t } = k;
  k.chrome(s.kicker, s.title, s.subtitle, s.badge);
  const bottom = bottomOf(s);
  const aw = s.insight ? 760 : CW;
  let spec: ChartSpec | undefined;
  if (s.chart) spec = slideChart(k, s.chart);
  else if (Array.isArray(s.data) && s.data.length) {
    const d = s.data;
    spec = {
      type: 'bar', horizontal: true, legend: false, labels: true,
      palette: [k.accent(s.color ?? 'accent')],
      data: {
        categories: d.map((x) => String(x.label)),
        values: d.map((x) => Number(x.value) || 0),
        ...(d.some((x) => x.display) ? { labels: d.map((x) => x.display ?? '') } : {}),
        ...(d.some((x) => x.highlight) ? { highlight: d.filter((x) => x.highlight).map((x) => String(x.label)) } : {}),
      },
    };
  }
  let top = 160;
  if (s.axis) {
    p.text(GRID.left, 160, 600, 18, s.axis, { size: 13, weight: 700, color: t.mute, caps: true, ls: 0.8, leading: 1.2, fit: STAGE.caption });
    top = 188;
  }
  // stage type: axis and value labels at 14 px and up (11 px × 1.3)
  if (spec) p.chart(GRID.left, top, aw, bottom - top, { ...spec, fontScale: Math.round((spec.fontScale ?? 1.3) * k.ts * 100) / 100 });
  if (s.insight) {
    const x = GRID.left + 760 + 32;
    const w = CW - 760 - 32;
    const ins = s.insight;
    p.rect(x, 160, w, bottom - 160, { fill: t.surface, radius: t.radius });
    const vs = k.fs(56);
    const ls = k.fs(19);
    const vh = Math.round(vs * 1.2);
    const lh = Math.min(90, textHeight(ins.label, w - 56, ls, 1.3, { weight: 800 }));
    const body = ins.body ?? '';
    const bs = body ? ladder(k.fs(18), STAGE.body, (z) => textHeight(body, w - 56, z, 1.5) <= bottom - 160 - 96 - vh - lh) : 16;
    const bh = body ? Math.min(bottom - 160 - 96 - vh - lh, textHeight(body, w - 56, bs, 1.5)) : 0;
    const block = vh + 10 + lh + (bh ? 18 + bh : 0);
    const y = 160 + Math.max(32, (bottom - 160 - block) * 0.4);
    p.rect(x + 28, y - 14, 36, 4, { fill: k.accent(s.color ?? 'accent') });
    p.text(x + 28, y, w - 56, vh, ins.value, { size: vs, weight: 900, color: k.ta(s.color ?? 'accent'), leading: 1.1, fit: 30, ls: -1, on: t.surface });
    p.text(x + 28, y + vh + 10, w - 56, lh, ins.label, { size: ls, weight: 800, color: t.ink, leading: 1.3, fit: STAGE.body, on: t.surface });
    if (bh) p.text(x + 28, y + vh + 28 + lh, w - 56, bh, body, { size: bs, color: t.text, leading: 1.5, fit: STAGE.body, on: t.surface });
  }
  takeaway(k, s);
}

/** Two to four chart cards under an optional row of KPI tiles. */
function dashboard(k: Kit, s: DashboardSlide): void {
  const { p, t } = k;
  k.chrome(s.kicker, s.title, s.subtitle, s.badge);
  const bottom = bottomOf(s);
  const gap = 20;
  const surf = p.dark ? t.darkSurface : t.surface;
  const tile = p.dark ? t.darkSurface : t.bg;
  let y = 160;
  const kpis = (s.kpis ?? []).slice(0, 4);
  if ((s.kpis ?? []).length > 4) specIssue(k, `dashboard: ${s.kpis!.length} KPIs, at most 4 are drawn`, 'SPEC');
  if (kpis.length) {
    const kw = (CW - gap * (kpis.length - 1)) / kpis.length;
    const vs = k.fs(34);
    const ls = k.fs(15);
    const vh = Math.round(vs * 1.22);
    const lh = Math.ceil(ls * 1.35);
    const kh = 30 + vh + lh + 16;
    kpis.forEach((it, i) => {
      const x = GRID.left + i * (kw + gap);
      p.rect(x, y, kw, kh, { fill: tile, stroke: p.dark ? t.darkLine : t.line, sw: 1, radius: t.radius });
      p.rect(x + 20, y + 18, 28, 4, { fill: k.accent(it.color ?? 'accent') });
      p.text(x + 20, y + 28, kw - 40, vh, it.value, { size: vs, weight: 900, color: p.dark ? t.darkInk : t.ink, leading: 1.15, fit: 22, ls: -0.6, on: tile });
      p.text(x + 20, y + 28 + vh, kw - 40, lh, it.label, { size: ls, weight: 700, color: p.dark ? t.darkMute : t.mute, leading: 1.3, fit: STAGE.caption, on: tile });
    });
    y += kh + gap;
  }
  const charts = (s.charts ?? []).slice(0, 4);
  if ((s.charts ?? []).length > 4) specIssue(k, `dashboard: ${s.charts.length} charts, at most 4 are drawn`);
  const n = charts.length;
  const cols = n === 4 ? 2 : Math.max(1, n);
  const rows = n === 4 ? 2 : 1;
  const cw = (CW - gap * (cols - 1)) / cols;
  const ch = (bottom - y - gap * (rows - 1)) / rows;
  charts.forEach((c, i) => {
    const x = GRID.left + (i % cols) * (cw + gap);
    const yy = y + Math.floor(i / cols) * (ch + gap);
    p.rect(x, yy, cw, ch, { fill: surf, radius: t.radius });
    const spec = slideChart(k, c, c.title);
    // chart labels at 12 px and up on a crowded dashboard, larger with two charts
    const fsc = spec?.fontScale ?? (n > 2 ? 1.12 : 1.22);
    if (spec) p.chart(x + 8, yy + 6, cw - 16, ch - 12, { ...spec, fontScale: Math.round(fsc * k.ts * 100) / 100 }, surf);
  });
  takeaway(k, s);
}

/** Likelihood × impact heat map (top row = highest likelihood). */
function matrix(k: Kit, s: MatrixSlide): void {
  const { p, t } = k;
  k.chrome(s.kicker, s.title, s.subtitle, s.badge);
  const R = s.rows;
  const C = s.cols;
  const bottom = bottomOf(s);
  const ls = k.fs(14);
  const rlw = Math.min(150, Math.max(80, ...R.map((r) => Math.min(150, lineWidth(r, ls, { weight: 700 }) + 8))));
  const gx = GRID.left + rlw + 12;
  const gy = 168;
  const g = 6;
  const cell = Math.min(118, (bottom - gy - 70) / R.length - g, (620 - rlw) / C.length - g) * (k.ts > 1 ? 1 : 1);
  const heat = t.heat;
  R.forEach((rl, ri) => {
    p.text(GRID.left, gy + ri * (cell + g), rlw, cell, rl, { size: ls, weight: 700, color: t.mute, align: 'right', valign: 'middle', leading: 1.2, fit: STAGE.caption });
    C.forEach((_, ci) => {
      const score = R.length - 1 - ri + ci;
      const lvl = Math.min(heat.length - 1, Math.floor((score * heat.length) / (R.length + C.length - 1)));
      p.rect(gx + ci * (cell + g), gy + ri * (cell + g), cell, cell, { fill: heat[lvl], radius: 8 });
    });
  });
  const ch = Math.ceil(ls * 1.3) * 2;
  C.forEach((cl, ci) => {
    p.text(gx + ci * (cell + g) - 2, gy + R.length * (cell + g) + 4, cell + 4, ch, cl, { size: ls, weight: 700, color: t.mute, align: 'center', leading: 1.2, fit: STAGE.caption });
  });
  p.text(gx, gy + R.length * (cell + g) + 8 + ch, C.length * (cell + g), 18, s.x_label ?? 'Impact →', {
    size: 13, color: t.mute, align: 'center', caps: true, ls: 1, leading: 1.2, fit: STAGE.caption,
  });
  const d = Math.round(Math.min(30, Math.max(24, cell * 0.28)));
  const slots = new Map<string, number>();
  for (const it of s.items) {
    const ri = R.indexOf(it.row);
    const ci = C.indexOf(it.col);
    if (ri < 0 || ci < 0) {
      p.ctx.issues.push({ page: p.ctx.pageNo, code: 'SPEC', severity: 'error', message: `matrix item ${it.id} names a row or column that does not exist` });
      continue;
    }
    const key = `${ri},${ci}`;
    const kx = slots.get(key) ?? 0;
    slots.set(key, kx + 1);
    const per = Math.max(1, Math.floor((cell - 12) / (d + 4)));
    k.num(gx + ci * (cell + g) + 8 + (kx % per) * (d + 4), gy + ri * (cell + g) + 8 + Math.floor(kx / per) * (d + 4), it.id, it.color ?? 'ink', d);
  }
  // the list on the right: one size for every label, the rows spread over the grid's height
  const x = gx + C.length * (cell + g) + 48;
  const w = SW - GRID.right - x;
  const dl = 28;
  const tw = w - dl - 14;
  const gridH = R.length * (cell + g) - g;
  const size = ladder(k.fs(20), STAGE.body, (z) => s.items.reduce((a, it) => a + Math.max(dl, textHeight(it.label, tw, z, 1.35)), 0) + 12 * (s.items.length - 1) <= Math.max(gridH, bottom - gy));
  const hs = s.items.map((it) => Math.max(dl, textHeight(it.label, tw, size, 1.35)));
  const used = hs.reduce((a, v) => a + v, 0);
  const gap = s.items.length > 1 ? Math.max(12, Math.min(size * 1.4, (gridH - used) / (s.items.length - 1))) : 0;
  let y = gy + Math.max(0, (gridH - used - gap * (s.items.length - 1)) / 2);
  s.items.forEach((it, i) => {
    k.num(x, y + (Math.min(hs[i], size * 1.35) - dl) / 2, it.id, it.color ?? 'ink', dl);
    p.text(x + dl + 14, y, tw, hs[i], it.label, { size, color: t.text, leading: 1.35, fit: STAGE.body });
    y += hs[i] + gap;
  });
  takeaway(k, s);
}

function quote(k: Kit, s: QuoteSlide): void {
  const { p, t } = k;
  const size = ladder(44, 24, (z) => textHeight(s.quote, 1040, z, 1.3, { weight: 800 }) <= 300);
  const qh = Math.min(300, textHeight(s.quote, 1040, size, 1.3, { weight: 800 }));
  const block = 64 + 24 + qh + 36 + 3 + 20 + (s.author ? 26 : 0) + (s.role ? 24 : 0);
  let y = Math.max(60, (SH - block) * 0.45);
  p.icon('quote', 120, y, 64, t.darkAccent);
  y += 88;
  p.text(120, y, 1040, qh, s.quote, { size, weight: 800, color: t.darkInk, leading: 1.3, fit: 24 });
  y += qh + 36;
  p.rect(120, y, 56, 3, { fill: t.darkAccent });
  y += 20;
  if (s.author) { p.text(120, y, 900, 24, s.author, { size: 19, weight: 700, color: t.darkInk, leading: 1.25, fit: STAGE.body }); y += 28; }
  if (s.role) p.text(120, y, 900, 22, s.role, { size: 16, color: t.darkMute, leading: 1.3, fit: STAGE.dense });
}

function code(k: Kit, s: CodeSlide): void {
  const { p } = k;
  k.chrome(s.kicker, s.title, s.subtitle, s.badge);
  const top = 160;
  const bottom = bottomOf(s);
  const w = s.notes?.length ? 720 : CW;
  const head = s.file ? 44 : 20;
  const lines = String(s.code).split('\n');
  const tw = w - 48;
  const fitsAt = (z: number): boolean => textHeight(s.code, tw, z, 1.45, { mono: true }) <= bottom - top - head - 16
    && lines.every((l) => lineWidth(l, z, { mono: true }) <= tw);
  // short code sets larger (to 22 px); a given size is the start, never below 14 px
  const size = ladder(k.fs(s.size ?? (lines.length <= 12 ? 22 : 16)), STAGE.dense, fitsAt);
  const need = textHeight(s.code, tw, size, 1.45, { mono: true }) + head + 22;
  const h = Math.min(bottom - top, Math.max(need, Math.min(bottom - top, need + 60, (bottom - top) * 0.62)));
  const y = top + (bottom - top - h) * 0.4;
  const long = lines.find((l) => lineWidth(l, STAGE.dense, { mono: true }) > tw);
  if (long) specIssue(k, `code line of ${long.length} chars runs out of the box at ${STAGE.dense} px: wrap it (about ${Math.floor(tw / (STAGE.dense * 0.6))} chars fit)`, 'OVERFLOW');
  k.code(GRID.left, y, w, h, s.code, s.file, size);
  if (s.notes?.length) {
    const nx = GRID.left + w + 36;
    fitBullets(k, nx, y + 12, CW - w - 36, s.notes, Math.max(y + h, Math.min(bottom, y + 12 + bulletsNeed(s.notes, CW - w - 36, 18))), 18, STAGE.body, undefined, true);
  }
  void p;
  takeaway(k, s);
}

function closing(k: Kit, s: ClosingSlide): void {
  const { p, t } = k;
  p.rect(0, 0, 12, SH, { fill: t.darkAccent });
  const items = (s.items ?? []).slice(0, 4);
  if ((s.items ?? []).length > 4) specIssue(k, `closing: ${s.items!.length} items, at most 4 are drawn`, 'OVERFLOW');
  const title = s.title ?? '';
  const ts = ladder(items.length ? 52 : 64, 34, (z) => textHeight(title, 1000, z, 1.1, { weight: 900, ls: -1 }) <= (items.length ? 150 : 250));
  const th = Math.min(items.length ? 150 : 250, textHeight(title, 1000, ts, 1.1, { weight: 900, ls: -1 }));
  const n = Math.max(items.length, 1);
  const w = (1120 - 24 * (n - 1)) / n;
  const iw = w - 48;
  const cts = Math.max(18, Math.min(24, Math.round(w / 14)));
  const cbs = Math.max(STAGE.body, Math.min(19, Math.round(w / 18)));
  const ch = items.length ? Math.max(120, Math.min(200, Math.max(...items.map((it) => 28 + textHeight(it.title, iw, cts, 1.3, { weight: 800 }) + (it.body ? 8 + textHeight(it.body, iw, cbs, 1.4) : 0) + 24)))) : 0;
  const ctaH = s.cta ? 52 : 0;
  // title, ask and next steps stacked with even spacing, the block a little above the middle
  const block = th + (ctaH ? 36 + ctaH : 0) + (ch ? 48 + ch : 0);
  let y = Math.max(70, (620 - block) * 0.5);
  p.text(80, y, 1000, th, title, { size: ts, weight: t.titleWeight ?? 900, color: t.darkInk, leading: 1.1, fit: 34, ls: -1, font: t.fontHead });
  y += th;
  if (s.cta) {
    y += 36;
    const cw = Math.min(1120, lineWidth(s.cta, 19, { weight: 800 }) + 64);
    p.rect(80, y, cw, ctaH, {
      fill: t.darkAccent, radius: ctaH / 2, text: s.cta,
      tstyle: { fontSize: 19, fontWeight: 800, color: t.darkBg, align: 'center', valign: 'middle', padding: 0, lineHeight: lineHeightFor(1), fontFamily: t.fontHead },
    });
    y += ctaH;
  }
  if (items.length) {
    y += 48;
    items.forEach((it, i) => {
      const x = 80 + i * (w + 24);
      p.rect(x, y, w, ch, { fill: t.darkSurface, stroke: t.darkLine, sw: 1, radius: t.radius });
      p.rect(x, y, w, 4, { fill: t.darkAccent });
      const hh = textHeight(it.title, iw, cts, 1.3, { weight: 800 });
      p.text(x + 24, y + 26, iw, hh, it.title, { size: cts, weight: 800, color: t.darkInk, leading: 1.3, fit: STAGE.body, on: t.darkSurface });
      if (it.body) p.text(x + 24, y + 34 + hh, iw, ch - 58 - hh, it.body, { size: cbs, color: t.darkText, leading: 1.4, fit: STAGE.body, on: t.darkSurface });
    });
  }
  p.text(80, 644, 1000, 20, s.byline ?? '', { size: 14, color: t.darkMute, leading: 1.3, fit: STAGE.caption });
}


// ───────────────────────────────────────────────────────── added layouts

/** One number carries the slide: the value huge, its label and context, optional progress and facts. */
function metric(k: Kit, s: MetricSlide): void {
  const { p, t } = k;
  k.chrome(s.kicker, s.title, s.subtitle, s.badge);
  const top = 160;
  const bottom = bottomOf(s);
  const pts = s.points ?? [];
  const side = pts.length ? 560 : CW;
  const color = s.color ?? 'accent';
  const alone = !s.body && !pts.length && s.progress === undefined;
  const vw = side - 32;
  const vs = ladder(alone ? 176 : 136, 64, (z) => lineWidth(String(s.value), z, { weight: 900, ls: -4 }) <= vw);
  const vh = Math.round(vs * 1.12);
  const ls = alone ? 30 : 26;
  const lh = Math.min(100, textHeight(s.label, vw, ls, 1.25, { weight: 800 }));
  const body = s.body ?? '';
  const prog = s.progress !== undefined ? 56 : 0;
  const roomBody = bottom - top - vh - lh - 28 - prog - 8;
  const bs = body ? ladder(20, STAGE.body, (z) => textHeight(body, vw, z, 1.5) <= roomBody) : 0;
  const bh = body ? Math.min(roomBody, textHeight(body, vw, bs, 1.5)) : 0;
  const block = vh + 8 + lh + (bh ? 22 + bh : 0) + prog;
  let y = top + Math.max(0, (bottom - top - block) * (alone ? 0.42 : 0.35));
  p.rect(GRID.left, y + vs * 0.16, 6, vs * 0.86, { fill: k.accent(color) });
  p.text(GRID.left + 32, y, vw, vh, s.value, { size: vs, weight: 900, color: k.ta(color), leading: 1.1, fit: 64, ls: -4, font: t.fontHead });
  y += vh + 8;
  p.text(GRID.left + 32, y, vw, lh, s.label, { size: ls, weight: 800, color: t.ink, leading: 1.25, fit: 18 });
  y += lh;
  if (bh) { p.text(GRID.left + 32, y + 22, vw, bh, body, { size: bs, color: t.text, leading: 1.5, fit: STAGE.body }); y += 22 + bh; }
  if (s.progress !== undefined) k.progress(GRID.left + 32, y + 36, vw, s.progress, { color, h: 14 });
  if (pts.length) {
    const x = GRID.left + side + 48;
    const w = CW - side - 48;
    p.rect(x, top, w, bottom - top, { fill: t.surface, radius: t.radius });
    fitBullets(k, x + 32, top + 36, w - 64, pts, bottom - 36, pts.length <= 3 ? 22 : 20, STAGE.body, t.surface, true, true);
  }
  takeaway(k, s);
}

/** A title and a short list of points; an optional callout on the right. */
function bullets(k: Kit, s: BulletsSlide): void {
  k.chrome(s.kicker, s.title, s.subtitle, s.badge);
  const top = 172;
  const bottom = bottomOf(s) - 16;
  const n = s.points.length;
  const w = s.callout ? 700 : CW - 80;
  const max = n <= 3 ? 30 : n <= 5 ? 26 : 22;
  if (!s.callout) {
    fitBullets(k, GRID.left, top, w, s.points, bottom, max, STAGE.body, undefined, true, true);
  } else {
    // the list and the callout share a top and are balanced around the middle of the area
    const c = s.callout;
    const x = GRID.left + 740;
    const cw = CW - 740;
    const size = ladder(k.fs(max), STAGE.body, (z) => bulletsNeed(s.points, w, z) <= bottom - top);
    const ln = bulletsNeed(s.points, w, size);
    const g = calloutGeometry(cw, c.title, c.body, c.body && c.body.length < 90 ? 18 : STAGE.body);
    const spread = Math.min(bottom - top, Math.max(ln * 1.25, g.need));
    const ch = Math.min(bottom - top, Math.max(g.need, Math.min(spread, g.need + 120)));
    const y = top + Math.max(0, (bottom - top - Math.max(spread, ch)) * 0.4);
    fitBullets(k, GRID.left, y, w, s.points, y + spread, size, STAGE.body, undefined, true);
    k.callout(x, y, cw, ch, { ...c, size: g.bs });
  }
  takeaway(k, s);
}

/** Numbered steps down the slide: marker and connector on the left, title, then the detail. */
function steps(k: Kit, s: StepsSlide): void {
  const { p, t } = k;
  k.chrome(s.kicker, s.title, s.subtitle, s.badge);
  const n = s.steps.length;
  const top = 160;
  const bottom = bottomOf(s);
  const rmax = (bottom - top) / n;
  const d0 = Math.min(52, Math.max(30, rmax - 22));
  const titleW = 330;
  const bodyX = GRID.left + d0 + 28 + titleW + 28;
  const bodyW = SW - GRID.right - bodyX;
  const rowNeed = (ts: number, bs: number): number => Math.max(...s.steps.map((st) => Math.max(
    textHeight(st.title, titleW, ts, 1.25, { weight: 800 }), st.body ? textHeight(st.body, bodyW, bs, 1.45) : 0))) + 24;
  const pairs: [number, number][] = [[26, 20], [24, 19], [22, 18], [21, 17], [20, 17], [19, 16], [18, 16]];
  const [ts, bs] = (pairs.find(([a, b]) => rowNeed(k.fs(a), k.fs(b)) <= rmax) ?? pairs[pairs.length - 1]).map((v) => k.fs(v));
  // rows as tall as the content plus air, never taller than 132 px: a short list is centred, not stretched
  const rh = Math.min(rmax, Math.max(rowNeed(ts, bs) + 16, Math.min(132, rmax)));
  const d = Math.min(d0, rh - 22);
  const y0 = top + (bottom - top - n * rh) * 0.42;
  const cx = GRID.left + d / 2;
  if (n > 1) p.rect(cx - 1, y0 + rh / 2, 2, rh * (n - 1), { fill: t.line });
  s.steps.forEach((st, i) => {
    const y = y0 + i * rh;
    const color = st.color ?? s.color ?? 'primary';
    if (st.icon) k.iconTile(GRID.left, y + (rh - d) / 2, st.icon, color, d, false);
    else k.num(GRID.left, y + (rh - d) / 2, i + 1, color, d);
    p.text(GRID.left + d + 28, y + 6, titleW, rh - 12, st.title, { size: ts, weight: 800, color: t.ink, valign: 'middle', leading: 1.25, fit: STAGE.body });
    p.text(bodyX, y + 6, bodyW, rh - 12, st.body ?? '', { size: bs, color: t.text, valign: 'middle', leading: 1.45, fit: STAGE.body });
    if (i < n - 1) p.rect(GRID.left + d + 28, y + rh - 0.5, CW - d - 28, 1, { fill: t.line });
  });
  takeaway(k, s);
}

const STATUS_COLOR: Record<string, string> = { done: 'green', now: 'accent', next: 'blue', later: 'mute' };

/** Phases across, lanes down: each item is a small card in its (lane, phase) cell. */
function roadmap(k: Kit, s: RoadmapSlide): void {
  const { p, t } = k;
  k.chrome(s.kicker, s.title, s.subtitle, s.badge);
  const P = s.phases;
  const L = s.lanes;
  const bottom = bottomOf(s);
  const labelW = 180;
  const x0 = GRID.left + labelW;
  const gap = 8;
  const cw = (CW - labelW - gap * (P.length - 1)) / P.length;
  const hy = 160;
  const top = hy + 48;
  const rh = (bottom - top - gap * (L.length - 1)) / L.length;
  P.forEach((ph, j) => {
    const x = x0 + j * (cw + gap);
    p.rect(x, hy, cw, 36, {
      fill: k.accent('primary'), radius: t.radius, text: ph.toUpperCase(),
      tstyle: { fontSize: k.fs(13), fontWeight: 700, letterSpacing: 0.8, color: t.onAccent, align: 'center', valign: 'middle', padding: 0, lineHeight: lineHeightFor(1), fontFamily: t.fontBody },
    });
  });
  const cells = new Map<string, RoadmapSlide['items']>();
  for (const it of s.items) {
    const li = L.indexOf(it.lane);
    const pi = P.indexOf(it.phase);
    if (li < 0 || pi < 0) { specIssue(k, `roadmap item "${it.title}" names a lane or phase that does not exist`); continue; }
    const key = `${li},${pi}`;
    cells.set(key, [...(cells.get(key) ?? []), it]);
  }
  const most = Math.max(1, ...[...cells.values()].map((v) => v.length));
  const ih0 = Math.min(k.sp(56), (rh - 14 - 8 * (most - 1)) / most);
  // one size for every item: the largest at which each title fits its card
  const size = ladder(k.fs(17), STAGE.dense, (z) => s.items.every((it) => textHeight(it.title, cw - 34, z, 1.2, { weight: 700 }) <= ih0 - 8));
  L.forEach((ln, i) => {
    const y = top + i * (rh + gap);
    const band = i % 2 === 0 ? t.surface : t.bg;
    p.rect(GRID.left, y, CW, rh, { fill: band, radius: t.radius });
    p.text(GRID.left + 18, y, labelW - 30, rh, ln, {
      size: k.fs(17), weight: 800, color: t.ink, valign: 'middle', leading: 1.25, fit: STAGE.dense, on: band,
    });
    P.forEach((_, j) => {
      const items = cells.get(`${i},${j}`) ?? [];
      if (!items.length) return;
      const x = x0 + j * (cw + gap);
      const ih = ih0;
      if (ih < 28) specIssue(k, `roadmap cell ${ln} / ${P[j]} holds ${items.length} items: too many for the row`, 'OVERFLOW');
      const used = items.length * ih + (items.length - 1) * 8;
      items.forEach((it, m) => {
        const yy = y + (rh - used) / 2 + m * (ih + 8);
        const c = it.color ?? STATUS_COLOR[it.status ?? ''] ?? 'accent';
        p.rect(x + 6, yy, cw - 12, ih, { fill: t.bg, stroke: t.line, sw: 1, radius: Math.min(t.radius, 6), shadow: true });
        p.rect(x + 6, yy, 5, ih, { fill: k.graphicInk(c, t.bg, 'roadmap status') });
        p.text(x + 22, yy, cw - 34, ih, it.title, { size, weight: 700, color: t.ink, valign: 'middle', leading: 1.2, fit: STAGE.dense, on: t.bg });
      });
    });
  });
  takeaway(k, s);
}

/** Pros against cons, then the verdict. */
function tradeoff(k: Kit, s: TradeoffSlide): void {
  const { p, t } = k;
  k.chrome(s.kicker, s.title, s.subtitle, s.badge ?? s.option);
  const bottom = bottomOf(s);
  const top = 160;
  const w = (CW - 32) / 2;
  const kind = s.verdict_color === 'red' ? 'danger' : s.verdict_color === 'amber' ? 'warning' : 'success';
  const vg = s.verdict ? calloutGeometry(CW, 'Verdict', s.verdict, 18) : undefined;
  const vh = vg ? Math.min(160, Math.max(100, vg.need)) : 0;
  const pb = bottom - (vh ? vh + 20 : 0);
  const iw = w - 80;
  const room = pb - top - 104;
  const fits = (z: number): boolean => [s.pros, s.cons].every((l) => l.reduce((a, it) => a + textHeight(it, iw, z, 1.4), 0) + z * 0.8 * (l.length - 1) <= room);
  const size = ladder(k.fs(21), STAGE.body, fits);
  ([['Pros', s.pros, 'green', 'check'], ['Cons', s.cons, 'red', 'times']] as const).forEach(([label, items, c, icon], i) => {
    const x = GRID.left + i * (w + 32);
    p.rect(x, top, w, pb - top, { fill: t.bg, stroke: t.line, sw: 1, radius: t.radius });
    p.rect(x, top, w, 5, { fill: k.accent(c) });
    k.iconTile(x + 28, top + 26, icon, c, 38, false);
    p.text(x + 78, top + 26, w - 100, 38, label, { size: 22, weight: 900, color: t.ink, valign: 'middle', leading: 1.2 });
    const hs = items.map((it) => textHeight(it, iw, size, 1.4));
    const used = hs.reduce((a, v) => a + v, 0);
    const gap = items.length > 1 ? Math.max(size * 0.8, Math.min(size * 1.6, (room - used) / (items.length - 1) * 0.5)) : 0;
    let y = top + 88;
    items.forEach((it, j) => {
      p.ellipse(x + 30, y + size * 0.7 - 5, 10, 10, { fill: k.graphicInk(c, t.bg, 'marker') });
      p.text(x + 52, y, iw, hs[j], it, { size, color: t.text, leading: 1.4 });
      y += hs[j] + gap;
    });
    if (y - gap > pb - 14) specIssue(k, `${label.toLowerCase()} need ${Math.round(y - gap - pb + 14)} px more: cut words or items`, 'OVERFLOW');
  });
  if (s.verdict) k.callout(GRID.left, bottom - vh, CW, vh, { title: 'Verdict', body: s.verdict, kind, icon: 'gavel', color: s.verdict_color, size: 18 });
  takeaway(k, s);
}

/** People: avatar (initials or a photo), name, role and one line each. */
function team(k: Kit, s: TeamSlide): void {
  const { p, t } = k;
  k.chrome(s.kicker, s.title, s.subtitle, s.badge);
  const n = s.people.length;
  const cols = n <= 4 ? n : Math.ceil(n / 2);
  const rows = Math.ceil(n / cols);
  const gap = 24;
  const top = 160;
  const bottom = bottomOf(s);
  const w = (CW - gap * (cols - 1)) / cols;
  const cellH = (bottom - top - gap * (rows - 1)) / rows;
  const ns = k.fs(w > 300 ? 24 : 21);
  const nh = Math.ceil(ns * 1.3);
  const rs = k.fs(13);
  const rhh = Math.ceil(rs * 1.4);
  const bs = k.fs(w > 300 ? 18 : STAGE.body);
  const bodyMax = Math.max(0, ...s.people.map((pe) => (pe.body ? textHeight(pe.body, w - 48, bs, 1.45) : 0)));
  const fixed = 16 + nh + 6 + rhh + (bodyMax ? 14 + bodyMax : 0);
  const d = Math.round(Math.min(rows > 1 ? 96 : 132, Math.max(56, cellH - fixed - 64), w * 0.42));
  const block = d + fixed;
  // cards as tall as their block plus air (a pair of people never turns into two slabs)
  const h = Math.min(cellH, Math.max(block + 72, Math.min(cellH, block * 1.35)));
  const y0 = top + (bottom - top - rows * h - gap * (rows - 1)) * 0.45;
  s.people.forEach((pe, i) => {
    const x = GRID.left + (i % cols) * (w + gap);
    const y = y0 + Math.floor(i / cols) * (h + gap);
    const color = pe.color ?? 'primary';
    p.rect(x, y, w, h, { fill: t.bg, stroke: t.line, sw: 1, radius: t.radius, shadow: true });
    p.rect(x, y, w, 5, { fill: k.accent(color) });
    let yy = y + Math.max(24, (h - block) / 2);
    const ax = x + (w - d) / 2;
    if (!(pe.image && p.image(pe.image, ax, yy, d, d))) k.avatar(ax, yy, d, pe.name, color, pe.initials);
    yy += d + 16;
    p.text(x + 16, yy, w - 32, nh, pe.name, { size: ns, weight: 800, color: t.ink, align: 'center', leading: 1.25, fit: STAGE.body });
    yy += nh + 6;
    if (pe.role) p.text(x + 16, yy, w - 32, rhh, pe.role, { size: rs, weight: 700, color: k.ta('accent'), align: 'center', caps: true, ls: 0.8, leading: 1.25, fit: STAGE.caption });
    yy += rhh + 14;
    if (pe.body) p.text(x + 24, yy, w - 48, Math.max(y + h - 18 - yy, bodyMax), pe.body, { size: bs, color: t.text, align: 'center', leading: 1.45, fit: STAGE.body });
  });
  takeaway(k, s);
}

/** A picture (or a labelled placeholder frame) beside a caption panel. */
function image(k: Kit, s: ImageSlide): void {
  const { p, t } = k;
  k.chrome(s.kicker, s.title, s.subtitle, s.badge);
  const bottom = bottomOf(s);
  const iw = 720;
  const right = s.side === 'right';
  const ix = right ? SW - GRID.right - iw : GRID.left;
  const tx = right ? GRID.left : GRID.left + iw + 36;
  const tw = CW - iw - 36;
  p.rect(ix, 160, iw, bottom - 160, { fill: t.surface, stroke: t.line, sw: 1, radius: t.radius });
  if (!(s.image && p.image(s.image, ix + 1, 161, iw - 2, bottom - 162))) {
    k.iconTile(ix + iw / 2 - 32, 160 + (bottom - 160) / 2 - 52, 'eye', 'mute', 64);
    p.text(ix + 40, 160 + (bottom - 160) / 2 + 24, iw - 80, 20, 'Image: set "image" to a file or a data URI', {
      size: 14, color: t.mute, align: 'center', leading: 1.3, on: t.surface,
    });
  }
  let y = 172;
  if (s.caption) {
    const h = Math.min(textHeight(s.caption, tw, 24, 1.25, { weight: 800 }), 130);
    p.text(tx, y, tw, h, s.caption, { size: 24, weight: 800, color: t.ink, leading: 1.25, fit: 18 });
    y += h + 14;
    p.rect(tx, y, 48, 3, { fill: k.accent('accent') });
    y += 20;
  }
  if (s.body) {
    const h = Math.min(textHeight(s.body, tw, 17, 1.5), bottom - y - (s.points?.length ? 120 : 0));
    p.text(tx, y, tw, h, s.body, { size: 17, color: t.text, leading: 1.5, fit: STAGE.body });
    y += h + 16;
  }
  if (s.points?.length) fitBullets(k, tx, y, tw, s.points, bottom, 18, STAGE.body, undefined, true);
  takeaway(k, s);
}


type EmbedSource = Pick<Doc, 'nodes' | 'edges'> & { order?: string[]; meta?: Doc['meta'] };

/** A real Plota diagram (Mermaid, or a diagram's nodes and edges), fitted and painted in the deck theme. */
function diagram(k: Kit, s: DiagramSlide): void {
  const { p, t } = k;
  k.chrome(s.kicker, s.title, s.subtitle, s.badge);
  const bottom = bottomOf(s);
  const notes = s.points?.length ? s.points : undefined;
  const aw = notes ? 800 : CW;
  p.rect(GRID.left, 160, aw, bottom - 160, { fill: t.surface, radius: t.radius });
  let src: EmbedSource | undefined;
  if (typeof s.mermaid === 'string' && s.mermaid.trim()) {
    const r = mermaidToDoc(s.mermaid);
    if (r.ok) src = r.doc;
    else specIssue(k, `mermaid: ${r.error}`);
  } else if (s.diagram && typeof s.diagram === 'object') {
    const d = s.diagram as Partial<Doc> & { pages?: { doc: Doc }[] };
    const doc = d.nodes ? d : d.pages?.[0]?.doc;
    if (doc?.nodes) src = { nodes: doc.nodes, edges: doc.edges ?? {}, order: doc.order, meta: doc.meta };
    else specIssue(k, 'diagram: expected a diagram document with "nodes" (or a file with "pages")');
  } else specIssue(k, 'diagram slide needs "mermaid" (source text) or "diagram" (a document)');
  if (src) {
    const paint = s.restyle !== false;
    const line = k.accent(t.textAccents ? 'accent' : 'primary');
    const scale = p.embed(src, [GRID.left + 24, 184, aw - 48, bottom - 208], {
      maxScale: 1.25,
      restyle: paint ? (n: DNode) => {
        const st = n.style ?? (n.style = {});
        if (n.kind === 'image' || n.kind === 'junction') return;
        if (FRAME_KINDS.has(n.kind)) {
          Object.assign(st, { fill: k.tint('accent'), stroke: k.accent('accent'), color: k.ta('accent'), fontFamily: t.fontBody });
        } else {
          Object.assign(st, { fill: t.bg, stroke: line, color: t.ink, bodyColor: t.mute, fontFamily: t.fontBody });
        }
      } : undefined,
      restyleEdge: paint ? (e: DEdge) => {
        Object.assign(e.style ??= {}, { stroke: t.mute, color: t.text, labelFill: t.surface, labelFillOpacity: 1, opacity: 1 });
      } : undefined,
    });
    if (scale && scale < 0.55) {
      p.ctx.issues.push({ page: p.ctx.pageNo, code: 'TINY', severity: 'warning', message: `diagram drawn at ${Math.round(scale * 100)}%: split it or use fewer nodes` });
    }
  }
  if (notes) {
    const x = GRID.left + aw + 32;
    const w = CW - aw - 32;
    p.rect(x, 160, w, bottom - 160, { fill: t.bg, stroke: t.line, sw: 1, radius: t.radius });
    p.rect(x, 160, 4, bottom - 160, { fill: k.accent('accent') });
    fitBullets(k, x + 24, 184, w - 44, notes, bottom - 20, 18, STAGE.dense, t.bg, true);
  }
  takeaway(k, s);
}

/** Height a list of points takes at `size` (the measure `fitBullets` lays it out with, without spreading). */
function bulletsNeed(items: string[], w: number, size: number): number {
  return items.reduce((a, it) => a + textHeight(String(it), w - 24, size, 1.4), 0) + size * 0.9 * (items.length - 1);
}

/** Title and body sizes for cards, largest first: the optical-fill ladder. */
const CARD_SIZES: [number, number][] = [[28, 21], [26, 20], [24, 19], [22, 18], [21, 17], [20, 17], [19, 16], [18, 16]];

/**
 * Lay out a grid of cards over the content band: the largest type that fits
 * (capped by the column width, so narrow cards never get billboard titles),
 * card height grown to the content plus breathing room up to the cell, and
 * the group centred a little above the middle. `need(ts, bs)` is the tallest
 * card's content at those sizes.
 */
function gridFit(k: Kit, w: number, cellH: number, need: (ts: number, bs: number) => number, floor: number = STAGE.body, o: { titlesOnly?: boolean; minFrac?: number } = {}): { ts: number; bs: number; h: number; need: number } {
  // titles alone may set larger: there is no body to balance
  const cap = (w < 200 ? 19 : w < 260 ? 21 : w < 340 ? 24 : w < 480 ? 26 : 28) + (o.titlesOnly ? 4 : 0);
  const sizes: [number, number][] = o.titlesOnly ? [[32, 21], [30, 21], ...CARD_SIZES] : CARD_SIZES;
  const ladderTs = sizes.filter(([ts]) => ts <= cap).map(([ts, bs]) => [k.fs(ts), k.fs(bs)] as [number, number]);
  ladderTs.push([k.fs(Math.max(16, floor + 2)), k.fs(floor)]);
  let pick = ladderTs[ladderTs.length - 1];
  for (const [ts, bs] of ladderTs) if (need(ts, bs) <= cellH) { pick = [ts, bs]; break; }
  const n = need(pick[0], pick[1]);
  // breathing room: a third of the content, at least 28 px, at most 140 px; never past the cell
  const h = Math.min(cellH, n + Math.max(28, Math.min(140, n * 0.35)));
  // a single row keeps some presence: at least `minFrac` of the band, so short cards read as a deliberate row
  return { ts: pick[0], bs: pick[1], h: Math.max(h, Math.min(cellH, n), cellH * (o.minFrac ?? 0)), need: n };
}

type LayoutFn = (k: Kit, s: never) => void;

/** layout → [draw, dark by default] */
export const LAYOUTS: Record<LayoutName, [LayoutFn, boolean]> = {
  cover: [cover, true], section: [section, true], agenda: [agenda, false], statement: [statement, false],
  kpis: [kpis, false], cards: [cards, false], process: [process, false], architecture: [architecture, false],
  sequence: [sequence, false], table: [table, false], timeline: [timeline, false], comparison: [comparison, false],
  chart: [chart, false], dashboard: [dashboard, false], matrix: [matrix, false], quote: [quote, true], code: [code, false], closing: [closing, true],
  metric: [metric, false], bullets: [bullets, false], steps: [steps, false], roadmap: [roadmap, false],
  tradeoff: [tradeoff, false], team: [team, false], image: [image, false], diagram: [diagram, false],
};

export const LAYOUT_NAMES = Object.keys(LAYOUTS) as LayoutName[];

export function drawSlide(k: Kit, s: SlideSpec): void {
  (LAYOUTS[s.layout][0] as (k: Kit, s: SlideSpec) => void)(k, s);
}
