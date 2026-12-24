/**
 * Theme-aware slide components: chrome (kicker, title, footer), cards, KPI
 * tiles, pills, tables, code windows, zones and diagram nodes. Everything is
 * in slide coordinates (0..1280 × 0..720) on a 12-column grid.
 */
import type { NodeStyle } from '../engine/types';
import type { AccentRole, CardStyle, DeckTheme } from './types.ts';
import { Page, type Box } from './page.ts';
import { lineWidth, textHeight, wrapLines } from './measure.ts';
import { SLIDE_W, lineHeightFor } from './workarounds.ts';
import { contrast } from './lint.ts';

/**
 * Stage type: the smallest sizes text may take on a 1280 × 720 slide seen
 * from the back of a room. Prose (card bodies, points, statements) never
 * shrinks below `body`; dense structured text (table cells, side-panel notes,
 * timeline and roadmap entries) below `dense`; labels, captions and the
 * footer below `caption`. Text that does not fit at its floor is an OVERFLOW,
 * never a silent shrink.
 */
export const STAGE = { body: 16, dense: 14, caption: 12 } as const;

/** Status colours for table rows and cells. */
export const STATUS_ROLE: Record<string, string> = { green: 'green', amber: 'amber', red: 'red', grey: 'mute', gray: 'mute' };

/** The largest size from `max` down to `min` (half-pixel steps) for which `fits` holds, else `min`. */
export function ladder(max: number, min: number, fits: (size: number) => boolean): number {
  for (let s = max; s >= min; s -= 0.5) if (fits(s)) return s;
  return min;
}

export const GRID = { left: 64, right: 64, top: 40, gutter: 24, cols: 12 } as const;
/** content width */
export const CW = SLIDE_W - GRID.left - GRID.right;
export const COLW = (CW - GRID.gutter * (GRID.cols - 1)) / GRID.cols;

/** x and width of a column span on the 12-column grid (`c` is 0-based). */
export function col(c: number, span = 1): [number, number] {
  return [GRID.left + c * (COLW + GRID.gutter), span * COLW + (span - 1) * GRID.gutter];
}

export const pad2 = (n: unknown): string => String(Math.trunc(Number(n) || 0)).padStart(2, '0');

/** Width of a capitals label with tracking, the way pills and zone tabs size themselves. */
const capsWidth = (s: string, size: number, ls: number): number => lineWidth(s.toUpperCase(), size, { weight: 700, ls });

/** Where a card's parts sit for a title size: padding, icon tile, number disc and the gaps. */
export function cardGeometry(k: Kit, titleSize: number, style: string): { pad: number; icon: number; num: number; iconGap: number; titleGap: number; top: number } {
  const grow = Math.max(0, titleSize / k.ts - 19);
  const pad = k.sp(22 + grow * 1.5);
  return {
    pad, icon: Math.round(k.sp(44 + grow * 3)), num: Math.round(k.sp(32 + grow * 2)), iconGap: k.sp(16 + grow), titleGap: Math.round(8 + grow),
    top: style === 'top' ? 4 : 0,
  };
}

/** A table cell: its text, or the text with a status chip. */
export type TableCell = string | number | { text?: string | number; status?: string };

/** Where a callout's text sits for its width and content (title and body sizes, the title's height). */
export function calloutGeometry(w: number, title: string, body?: string, size?: number): { tx: number; tw: number; ts: number; bs: number; th: number; need: number } {
  const tx = 74;
  const tw = w - tx - 22;
  const bs = size ?? STAGE.body;
  const ts = Math.max(18, bs + 2);
  const th = textHeight(title, tw, ts, 1.25, { weight: 800 });
  const bh = body ? textHeight(body, tw, bs, 1.45) : 0;
  return { tx, tw, ts, bs, th, need: Math.max(80, th + (body ? bh + 8 : 0) + 54) };
}

export class Kit {
  readonly p: Page;
  readonly t: DeckTheme;
  /**
   * Type scale. 1 on the engine's own themes; on an imported template the
   * builder raises it so the content sets near the template's body size
   * (`pptx/template.ts`), and the components grow their boxes with it.
   */
  ts = 1;
  /** order ids of the takeaway bar (a template slide pins it to the content area's foot) */
  readonly takeawayIds: string[] = [];

  constructor(p: Page) {
    this.p = p;
    this.t = p.t;
  }

  /** A font size on the type scale (half-pixel steps). */
  fs(n: number): number { return this.ts === 1 ? n : Math.round(n * this.ts * 2) / 2; }

  /** A gap or padding on the type scale (spacing grows at half the rate of the type). */
  sp(n: number): number { return this.ts === 1 ? n : Math.round(n * (1 + (this.ts - 1) * 0.5) * 10) / 10; }

  /** A colour role (or a literal colour) as a fill colour. */
  accent(name?: string): string {
    if (!name) return this.t.primary;
    return this.t.accents[name as AccentRole] ?? name;
  }

  tint(name?: string): string { return this.t.tints[(name ?? '') as AccentRole] ?? this.t.surface; }

  /** An accent used as text on the slide background (lighter variants on dark themes). */
  ta(name?: string): string {
    return this.t.textAccents?.[(name || 'primary') as AccentRole] ?? this.accent(name);
  }

  private chipStyle(size: number, weight: number, color: string, font: string, ls?: number): NodeStyle {
    return {
      fontSize: size, fontWeight: weight, color, align: 'center', valign: 'middle', padding: 0,
      ...(ls ? { letterSpacing: ls } : {}), lineHeight: lineHeightFor(1), fontFamily: font,
    };
  }

  pill(x: number, y: number, s: string, color = 'primary', o: { filled?: boolean; h?: number; size?: number; w?: number } = {}): number {
    const filled = o.filled ?? this.t.brand?.elements.badge.filled ?? true;
    const h = o.h ?? 26;
    const size = o.size ?? 12;
    const c = this.accent(color);
    const w = o.w ?? capsWidth(s, size, 0.6) + 26;
    this.p.rect(x, y, w, h, {
      fill: filled ? c : this.t.bg, stroke: c, sw: 1.2, radius: h / 2, text: s.toUpperCase(),
      tstyle: this.chipStyle(size, 700, filled ? this.t.onAccent : this.ta(color), this.t.fontBody, 0.6),
    });
    return w;
  }

  num(x: number, y: number, n: unknown, color = 'primary', d = 26): void {
    this.p.ellipse(x, y, d, d, {
      fill: this.accent(color), text: String(n),
      tstyle: this.chipStyle(Math.max(12, Math.round(d * 0.5 * 2) / 2), 800, this.t.onAccent, this.t.fontHead),
    });
  }

  /**
   * A colour for a graphic (an icon, a marker) drawn on `on`: the accent, else
   * its text variant, else the ink, whichever first reaches 3:1 (WCAG 1.4.11
   * for graphics). A pair that still falls short is a CONTRAST warning.
   */
  graphicInk(color: string, on: string, what = 'icon'): string {
    const hex = (v: string): boolean => /^#[0-9a-f]{6}$/i.test(v);
    const tries = [this.accent(color), this.ta(color), this.p.dark ? this.t.darkInk : this.t.ink];
    if (!hex(on)) return tries[0];
    for (const c of tries) if (!hex(c) || contrast(c, on) >= 3) return c;
    const best = tries.filter(hex).sort((a, b) => contrast(b, on) - contrast(a, on))[0];
    this.p.ctx.issues.push({
      page: this.p.ctx.pageNo, code: 'CONTRAST', severity: 'warning',
      message: `${what} ${contrast(best, on).toFixed(2)}:1 on ${on} (graphics need 3:1)`, text: color,
    });
    return best;
  }

  iconTile(x: number, y: number, name: string, color = 'primary', size = 40, soft = true, on?: string): void {
    const c = this.accent(color);
    if (this.t.brand?.elements.icon.style === 'plain') {
      this.p.icon(name, x + size * 0.1, y + size * 0.1, size * 0.8, this.graphicInk(color, on ?? this.p.ground, `icon "${name}"`));
      return;
    }
    const fill = soft ? this.tint(color) : c;
    this.p.rect(x, y, size, size, { fill, radius: size * 0.28 });
    const g = size * 0.52;
    const ink = soft ? this.graphicInk(color, fill, `icon "${name}"`) : this.t.onAccent;
    if (!soft && /^#[0-9a-f]{6}$/i.test(c) && contrast(ink, c) < 3) {
      this.p.ctx.issues.push({ page: this.p.ctx.pageNo, code: 'CONTRAST', severity: 'warning', message: `icon "${name}" ${contrast(ink, c).toFixed(2)}:1 on ${c} (graphics need 3:1)`, text: color });
    }
    this.p.icon(name, x + (size - g) / 2, y + (size - g) / 2, g, ink);
  }

  chrome(kicker?: string, title?: string, subtitle?: string, badge?: string, badgeColor = 'accent'): void {
    const { p, t } = this;
    const b = t.brand;
    const L = b?.spacing.margin.left ?? GRID.left;
    const R = b?.spacing.margin.right ?? GRID.right;
    const W = SLIDE_W - L - R;
    const bar = b?.chrome.headerBar;
    if (t.topRule !== false) {
      const h = bar?.height ?? 6;
      p.rect(0, 0, SLIDE_W, h, { fill: bar?.color ?? t.primary });
      p.rect(L, 0, 180, h, { fill: bar?.accent ?? t.accents.accent });
    }
    const ct = b?.chrome.title;
    const ty = ct?.y ?? 62;
    if (kicker) {
      p.rect(L, ty - 18, 8, 8, { fill: t.accents.accent });
      p.text(L + 16, ty - 24, 700, 18, kicker, { size: 13, weight: 700, color: this.ta('accent'), ls: 1.2, caps: true, leading: 1.2, fit: STAGE.caption });
    }
    if (badge) this.pill(SLIDE_W - R - Math.min(capsWidth(badge, 12, 0.6) + 26, 520), ty - 28, badge, badgeColor, { filled: b?.elements.badge.filled, w: Math.min(capsWidth(badge, 12, 0.6) + 26, 520) });
    const tsize = ct?.size ?? 30;
    if (title) {
      p.text(ct?.x ?? L, ty, W - ((ct?.x ?? L) - L), ct ? Math.round(tsize * 1.47) : 44, title, {
        size: tsize, weight: ct?.weight ?? t.titleWeight ?? 900, color: ct?.color ?? t.ink, leading: 1.15, fit: Math.min(22, tsize), ls: -0.3,
        font: t.fontHead, align: ct?.align ?? 'left', caps: ct?.caps,
      });
    }
    if (subtitle) p.text(L, ty + tsize * 1.6, W, 24, subtitle, { size: Math.max(b?.fonts.sizes.subtitle ?? 17, 15), color: t.mute, leading: 1.3, fit: 14 });
    const foot = b?.chrome.footer;
    const footer = foot?.show === false ? undefined : (p.ctx.footer ?? foot?.text);
    const fsize = Math.max(foot?.size ?? 12, STAGE.caption);
    p.rect(L, 668, W, b?.elements.divider.width ?? 1, { fill: b?.elements.divider.color ?? t.line });
    const date = b?.chrome.date;
    const footLine = [footer, date].filter(Boolean).join('  ·  ');
    if (footLine) p.text(L, 676, 900, Math.ceil(fsize * 1.25), footLine, { size: fsize, color: foot?.color ?? t.mute, ls: 0.6, caps: true, leading: 1.2, fit: STAGE.caption });
    if (b?.chrome.disclaimer) p.text(L, 696, W - 200, 18, b.chrome.disclaimer, { size: STAGE.caption, color: t.mute, leading: 1.2, fit: 10 });
    const lh = b?.logos.height ?? 26;
    const place = b?.logos.placement ?? 'footer-right';
    if (t.logo?.startsWith('data:') && place !== 'none') {
      const lw = lh * 120 / 26;
      const lx = place.endsWith('left') ? L : SLIDE_W - R - (b?.chrome.slideNumbers === false ? 0 : 76) - lw;
      const ly = place.startsWith('top') ? Math.max(8, ty - lh - 26) : 672 + (26 - lh) / 2;
      if (place === 'footer-left' && footLine) p.image(t.logo, lx, ly, lw, lh, 'contain');
      else p.image(t.logo, lx, ly, lw, lh, 'contain');
    }
    if (b?.chrome.slideNumbers !== false) p.text(SLIDE_W - R - 60, 676, 60, 16, pad2(p.ctx.pageNo), { size: 12, weight: 800, color: t.ink, align: 'right', leading: 1.2 });
  }

  card(x: number, y: number, w: number, h: number, o: {
    title?: string; body?: string; icon?: string; color?: string; tag?: string; style?: CardStyle;
    number?: number; titleSize?: number; bodySize?: number;
    /** extra space between the icon (or number) and the title, so titles share a baseline across a row */
    lift?: number; bodyMin?: number;
  }): void {
    const { p, t } = this;
    const color = o.color ?? 'primary';
    const style = o.style ?? 'accent';
    const titleSize = o.titleSize ?? this.fs(19);
    const bodySize = o.bodySize ?? this.fs(STAGE.body);
    const c = this.accent(color);
    const fill = style === 'soft' ? this.tint(color) : style === 'solid' ? c : t.bg;
    const stroke = style === 'soft' || style === 'solid' ? null : t.line;
    p.rect(x, y, w, h, { fill, stroke, sw: 1, radius: t.radius, shadow: style === 'accent' || style === 'top' });
    if (style === 'accent') p.rect(x, y, 5, h, { fill: c });
    if (style === 'top') p.rect(x, y, w, 5, { fill: c });
    const g = cardGeometry(this, titleSize, style);
    const pad = g.pad;
    const cx = x + pad + (style === 'accent' ? 4 : 0);
    let cy = y + pad + (style === 'top' ? 4 : 0);
    const ink = style === 'solid' ? t.onAccent : t.ink;
    const txt = style === 'solid' ? t.onAccent : t.text;
    if (o.icon) {
      this.iconTile(cx, cy, o.icon, color, g.icon, style !== 'solid', fill);
      cy += g.icon + g.iconGap + (o.lift ?? 0);
    } else if (o.number !== undefined) {
      this.num(cx, cy, o.number, color, g.num);
      cy += g.num + g.iconGap + (o.lift ?? 0);
    } else cy += o.lift ?? 0;
    let tw = x + w - pad - cx;
    if (o.tag) {
      const pw = Math.min(capsWidth(o.tag, 12, 0.6) + 24, w - 2 * pad);
      this.pill(x + w - pad - pw, y + pad, o.tag, color, { filled: false, h: 24, size: 12, w: pw });
      if (!o.icon && o.number === undefined) tw -= pw + 8;
    }
    if (o.title) {
      const th = textHeight(o.title, tw, titleSize, 1.25, { weight: 800 });
      p.text(cx, cy, tw, th, o.title, { size: titleSize, weight: 800, color: ink, leading: 1.25, on: fill });
      cy += th + g.titleGap;
    }
    if (o.body) {
      p.text(cx, cy, x + w - pad - cx, y + h - pad - cy, o.body, {
        size: bodySize, color: txt, leading: 1.45, fit: Math.min(bodySize, o.bodyMin ?? STAGE.body), on: fill,
      });
    }
  }

  kpi(x: number, y: number, w: number, h: number, value: string, label: string, note?: string, color = 'primary', vs?: number): void {
    const { p, t } = this;
    const g = this.kpiGeometry(h, vs);
    const nh = note ? textHeight(note, w - 2 * g.pad, g.ns, 1.4) : 0;
    // the block (rule, value, label, note) sits in the middle of a tile taller than it needs
    const dy = Math.max(0, Math.round((h - (g.ny + (note ? nh : -4) + g.pad)) / 2));
    p.rect(x, y, w, h, { fill: t.bg, stroke: t.line, sw: 1, radius: t.radius, shadow: true });
    p.rect(x + g.pad, y + dy + g.pad, 32, 4, { fill: this.accent(color) });
    p.text(x + g.pad, y + dy + g.vy, w - 2 * g.pad, g.vh, value, { size: g.vs, weight: 900, color: t.ink, leading: 1.1, fit: Math.min(g.vs, 28), ls: -1 });
    p.text(x + g.pad, y + dy + g.ly, w - 2 * g.pad, g.lh, label, { size: g.ls, weight: 700, color: t.ink, leading: 1.3, fit: STAGE.dense });
    if (note) p.text(x + g.pad, y + dy + g.ny, w - 2 * g.pad, Math.max(h - dy - g.ny - g.pad, nh), note, { size: g.ns, color: t.mute, leading: 1.4, fit: STAGE.dense });
  }

  /** Where a KPI tile's parts sit (offsets from its top) on the current type scale; `vs` sets the value size. */
  kpiGeometry(h = 0, vs0?: number): { pad: number; vs: number; ls: number; ns: number; vy: number; vh: number; ly: number; lh: number; ny: number; noteH: number } {
    const pad = this.sp(22);
    const vs = vs0 ?? this.fs(48);
    const ls = Math.max(this.fs(17), Math.min(this.fs(22), Math.round(vs * 0.26)));
    const ns = this.fs(15);
    const vy = pad + this.sp(16);
    const vh = Math.round(vs * 1.16);
    const ly = vy + vh + 6;
    const lh = Math.ceil(ls * 1.3);
    const ny = ly + lh + 6;
    return { pad, vs, ls, ns, vy, vh, ly, lh, ny, noteH: h - ny - pad };
  }

  takeaway(s: string, color = 'primary', y = 616, icon = 'bolt'): void {
    const { p, t } = this;
    const c = this.accent(color);
    const n0 = p.order.length;
    const size = this.fs(16);
    const bh = Math.round(44 + (size - 16) * 1.6);
    const y0 = y + 38 - bh;
    const ih = this.sp(18);
    p.rect(GRID.left, y0, CW, bh, { fill: c, radius: t.radius });
    p.icon(icon, GRID.left + 16, y0 + (bh - ih) / 2, ih, t.onAccent);
    const th = Math.round(size * 1.385);
    p.text(GRID.left + 28 + ih, y0 + Math.round((bh - th) / 2) + 1, CW - 44 - ih, th, s, { size, weight: 700, color: t.onAccent, leading: 1.25, fit: STAGE.dense, on: c });
    this.takeawayIds.push(...p.order.slice(n0));
  }

  bullets(x: number, y0: number, w: number, items: string[], o: { size?: number; gap?: number; color?: string; leading?: number } = {}): number {
    const { p, t } = this;
    const size = this.fs(o.size ?? 17);
    const gap = this.sp(o.gap ?? 10);
    const leading = o.leading ?? 1.45;
    let y = y0;
    for (const it of items) {
      p.rect(x, y + size * 0.55, 6, 6, { fill: this.accent(o.color ?? 'accent'), radius: 1 });
      const s = String(it);
      const h = textHeight(s, w - 18, size, leading);
      p.text(x + 18, y, w - 18, h, s, { size, color: t.text, leading });
      y += h + gap;
    }
    return y;
  }

  /**
   * Returns the bottom edge, or `undefined` when the rows do not fit above `maxY`.
   * A cell is text or `{text, status}` (a status chip); `o.status` gives a row its
   * status (a bar in the status colour down its left edge). Columns are widened
   * so their longest word fits (words never break mid-word unless no width or
   * size down to `STAGE.dense` makes room: then a warning). Without `o.size`
   * the type grows (to 20 px) while the rows still fit.
   */
  table(x: number, y0: number, widths0: number[], rows: TableCell[][], o: {
    header?: boolean; size?: number; zebra?: boolean; maxY?: number; emphCol?: number; fill?: boolean;
    status?: (string | undefined)[];
  } = {}): number | undefined {
    const { p, t } = this;
    const header = o.header ?? true;
    const zebra = o.zebra ?? true;
    const maxY = o.maxY ?? 600;
    const text = (c: TableCell): string => (c && typeof c === 'object' ? String(c.text ?? '') : String(c ?? ''));
    const stat = (c: TableCell): string | undefined => (c && typeof c === 'object' && c.status ? String(c.status) : undefined);
    const ncol = widths0.length;
    const total = widths0.reduce((a, v) => a + v, 0);
    const floor = this.fs(STAGE.dense);
    const meas = (ri: number, ci: number, fs: number) => {
      const hd = header && ri === 0;
      return { size: fs - (hd ? 1.5 : 0), m: { weight: hd || ci === 0 ? 700 : 400, ls: hd ? 0.4 : 0 }, s: hd ? text(rows[ri][ci]).toUpperCase() : text(rows[ri][ci]) };
    };
    const chipPad = (ri: number, ci: number): number => (stat(rows[ri][ci]) && !(header && ri === 0) ? 44 : 0);
    /** columns widened so their longest word fits; `ok` false when no share of the width can */
    const layout = (fs: number): { w: number[]; ok: boolean; bad?: string } => {
      const minw = widths0.map((_, ci) => Math.max(40, ...rows.map((r, ri) => {
        if (ci >= r.length) return 0;
        const q = meas(ri, ci, fs);
        return Math.max(0, ...q.s.split(/\s+/).map((wd) => lineWidth(wd, q.size, q.m))) + 26 + chipPad(ri, ci);
      })));
      const need = minw.reduce((a, v) => a + v, 0);
      if (need > total + 0.5) {
        const ci = minw.findIndex((m, i) => m > widths0[i]);
        const ri = rows.findIndex((r) => text(r[ci] ?? '').split(/\s+/).some((wd) => lineWidth(wd, meas(0, ci, fs).size, meas(0, ci, fs).m) + 26 > widths0[ci]));
        return { w: widths0, ok: false, bad: text(rows[Math.max(0, ri)]?.[Math.max(0, ci)] ?? '') };
      }
      const w = [...widths0];
      for (let it = 0; it < ncol * 2; it++) {
        const short = w.map((v, i) => minw[i] - v).map((d) => Math.max(0, d));
        const deficit = short.reduce((a, v) => a + v, 0);
        if (deficit < 0.5) break;
        const slack = w.map((v, i) => (short[i] > 0 ? 0 : Math.max(0, v - minw[i])));
        const ss = slack.reduce((a, v) => a + v, 0);
        if (ss <= 0) break;
        w.forEach((v, i) => { w[i] = short[i] > 0 ? minw[i] : v - (slack[i] / ss) * Math.min(deficit, ss); });
      }
      return { w, ok: true };
    };
    const heights = (fs: number, w: number[]): number[] => rows.map((row, ri) => {
      const lines = Math.max(1, ...row.map((_, ci) => {
        const q = meas(ri, ci, fs);
        return wrapLines(q.s, w[ci] - 24 - chipPad(ri, ci), q.size, q.m).length;
      }));
      return Math.max(this.sp(36) + (fs - 16) * 1.2, lines * fs * 1.35 + 20);
    });
    const fits = (fs: number): boolean => {
      const l = layout(fs);
      return l.ok && y0 + heights(fs, l.w).reduce((a, v) => a + v, 0) + 12 <= maxY;
    };
    const top = o.size !== undefined ? Math.max(this.fs(o.size), floor) : this.fs(20);
    const prefer = o.size !== undefined ? top : this.fs(STAGE.body);
    // the largest size that fits; past the preferred size only while the table stays under 3/4 of the area
    let size = ladder(top, floor, (fs) => fits(fs) && (fs <= prefer || y0 + heights(fs, layout(fs).w).reduce((a, v) => a + v, 0) <= y0 + (maxY - y0) * 0.75));
    if (!fits(size)) size = ladder(prefer, floor, (fs) => layout(fs).ok) ;
    const lay = layout(size);
    if (!lay.ok) {
      p.ctx.issues.push({
        page: p.ctx.pageNo, code: 'OVERFLOW', severity: 'warning',
        message: `table: ${ncol} columns are too narrow for their longest words at ${size} px (words break mid-word): fewer columns, shorter words or set widths`, text: lay.bad,
      });
    }
    const widths = lay.w;
    let hs = heights(size, widths);
    let y = y0;
    const spare = maxY - y - 12 - hs.reduce((s, v) => s + v, 0);
    if (spare < 0) {
      p.ctx.issues.push({
        page: p.ctx.pageNo, code: 'OVERFLOW', severity: 'error',
        message: `table needs ${Math.round(-spare)} px more than the content area at ${size} px: split it or cut rows`,
      });
      return undefined;
    }
    if (o.fill && hs.length > 1) {
      const add = Math.min(spare / (hs.length - 1), 26);
      hs = [hs[0], ...hs.slice(1).map((h) => h + add)];
    }
    const tb = t.brand?.elements.table;
    rows.forEach((row, ri) => {
      const hd = header && ri === 0;
      const fs = size - (hd ? 1.5 : 0);
      const rh = hs[ri];
      let cx = x;
      row.forEach((c, ci) => {
        const wd = widths[ci] ?? 0;
        const fill = hd ? (tb?.headerFill ?? t.primary) : (tb ? tb.banding : zebra) && ri % 2 === 0 ? t.surface : t.bg;
        // tagged so the PowerPoint export writes a native table (`pptx/write`)
        p.rect(cx, y, wd, rh, { fill, role: 'table-cell' });
        const colC = hd ? (tb?.headerText ?? t.onAccent) : ci === 0 || ci === o.emphCol ? t.ink : t.text;
        const st = hd ? undefined : stat(c);
        const role = STATUS_ROLE[st ?? ''] ?? (st ? st : undefined);
        if (role) {
          // a status chip: tinted pill, a dot in the status colour, the word in ink
          const s = text(c);
          const d = Math.round(fs * 0.5);
          const room = wd - 20 - (12 + d + 8) - 14;
          const lines = wrapLines(s, room, fs, { weight: 600 });
          const tw = Math.min(room, Math.max(...lines.map((l) => lineWidth(l, fs, { weight: 600 }))) + 4);
          const ch = Math.round(lines.length * fs * 1.3 + 10);
          const cw = 12 + d + 8 + tw + 12;
          const cy = y + (rh - ch) / 2;
          const tint = this.tint(role);
          p.rect(cx + 10, cy, cw, ch, { fill: tint, radius: Math.min(ch / 2, 14) });
          p.ellipse(cx + 22, cy + (fs * 1.3 + 10) / 2 - d / 2, d, d, { fill: this.graphicInk(role, tint, 'status dot') });
          p.text(cx + 30 + d, cy + 5, tw, ch - 10, s, { size: fs, weight: 600, color: t.ink, leading: 1.3, on: tint });
        } else {
          p.text(cx + 12, y + 8, wd - 24, rh - 16, text(c), {
            size: fs, weight: hd || ci === 0 ? 700 : 400, color: colC, valign: 'middle', leading: 1.35,
            caps: hd, ls: hd ? 0.4 : 0, on: fill, role: 'table-text',
          });
        }
        cx += wd;
      });
      if (!hd) p.rect(x, y + rh - 1, widths.reduce((s, v) => s + v, 0), 1, { fill: t.line, role: 'table-rule' });
      const rs = o.status?.[ri];
      const rrole = rs ? STATUS_ROLE[rs] ?? rs : undefined;
      if (rrole && !hd) p.rect(x, y, 5, rh - 1, { fill: this.graphicInk(rrole, ri % 2 === 0 ? t.surface : t.bg, 'row status') });
      y += rh;
    });
    return y;
  }

  code(x: number, y: number, w: number, h: number, s: string, title?: string, size = 16, min = STAGE.dense): void {
    const { p, t } = this;
    p.rect(x, y, w, h, { fill: t.codeBg, radius: t.radius });
    let oy = y + 20;
    if (title) {
      ['#FF5F57', '#FEBC2E', '#28C840'].forEach((c, i) => p.ellipse(x + 18 + i * 18, y + 16, 10, 10, { fill: c }));
      p.text(x + 80, y + 11, w - 96, 20, title, { size: 13, color: t.codeMute, mono: true, leading: 1.3, fit: STAGE.caption, on: t.codeBg });
      oy = y + 44;
    }
    p.text(x + 24, oy, w - 48, y + h - oy - 16, s, { size, color: t.codeText, mono: true, leading: 1.45, fit: Math.min(size, min), on: t.codeBg });
  }

  zone(x: number, y: number, w: number, h: number, label: string, color = 'primary', dashed = true): void {
    const { p, t } = this;
    const c = this.accent(color);
    p.rect(x, y, w, h, { fill: this.tint(color), stroke: c, sw: 1.2, radius: t.radius, dashed, opacity: 1 });
    const lw = capsWidth(label, 12, 0.8) + 22;
    p.rect(x + 12, y - 12, lw, 24, {
      fill: c, radius: 5, text: label.toUpperCase(), tstyle: this.chipStyle(12, 700, t.onAccent, t.fontBody, 0.8),
    });
    p.solids.push({ x: x + 12, y: y - 12, w: lw, h: 24, s: label, kind: 'label' });
  }

  /** Architecture box: light (white + border), dark (filled) or soft (tinted). */
  node(x: number, y: number, w: number, h: number, title: string, sub?: string, icon?: string,
    color = 'primary', variant: 'light' | 'dark' | 'soft' = 'light'): Box {
    const { p, t } = this;
    const c = this.accent(color);
    const fill = variant === 'dark' ? c : variant === 'soft' ? this.tint(color) : t.bg;
    p.rect(x, y, w, h, {
      fill, stroke: c, sw: variant === 'light' ? 1.4 : variant === 'soft' ? 1 : 0, radius: t.radius, shadow: variant !== 'soft',
    });
    p.solids.push({ x, y, w, h, s: title, kind: 'box' });
    const ink = variant === 'dark' ? t.onAccent : t.ink;
    let ox = x + 14;
    if (icon) {
      const is = Math.min(26, h - 12);
      p.icon(icon, ox, y + (h - is) / 2, is, variant === 'dark' ? t.onAccent : this.graphicInk(color, fill, `icon "${icon}"`));
      ox += is + 10;
    }
    const tw = x + w - 10 - ox;
    if (sub) {
      const ts = this.fs(15);
      const ss = this.fs(12.5);
      const th = Math.ceil(ts * 1.27);
      const sh = Math.ceil(ss * 1.32);
      const top = y + (h - th - sh - 1) / 2;
      p.text(ox, top, tw, th, title, { size: ts, weight: 800, color: ink, leading: 1.25, fit: STAGE.caption, on: fill });
      p.text(ox, top + th + 1, tw, sh, sub, {
        size: ss, color: variant === 'dark' ? t.onAccent : t.mute, leading: 1.3, fit: STAGE.caption, on: fill,
      });
    } else {
      p.text(ox, y, tw, h, title, { size: this.fs(15), weight: 800, color: ink, valign: 'middle', leading: 1.25, fit: STAGE.caption, on: fill });
    }
    return [x, y, w, h];
  }
  // ───────────────────────────── slide assets: badges, callouts, progress, dividers, avatars, chips

  /** Status badge: a coloured dot and an ink label in a tinted pill. Returns its width. */
  badge(x: number, y: number, label: string, color = 'accent', h = 22): number {
    const { p, t } = this;
    const size = 12;
    h = Math.max(h, 26);
    const w = capsWidth(label, size, 0.6) + 36;
    const fill = this.tint(color);
    p.rect(x, y, w, h, { fill, radius: h / 2 });
    p.ellipse(x + 10, y + h / 2 - 4, 8, 8, { fill: this.accent(color) });
    p.text(x + 24, y, w - 30, h, label, { size, weight: 700, color: t.ink, caps: true, ls: 0.6, valign: 'middle', leading: 1.2, on: fill });
    return w;
  }

  /** Callout box: tinted panel, accent bar and icon, a title and a body. `kind` picks colour and icon. */
  callout(x: number, y: number, w: number, h: number, o: {
    title: string; body?: string; kind?: 'info' | 'success' | 'warning' | 'danger'; icon?: string; color?: string; size?: number;
  }): void {
    const { p, t } = this;
    const KIND = { info: ['blue', 'info'], success: ['green', 'check'], warning: ['amber', 'warn'], danger: ['red', 'warn'] } as const;
    const [kc, ki] = KIND[o.kind ?? 'info'];
    const color = o.color ?? kc;
    const fill = this.tint(color);
    p.rect(x, y, w, h, { fill, radius: t.radius });
    p.rect(x, y, 5, h, { fill: this.accent(color) });
    const g = calloutGeometry(w, o.title, o.body, o.size);
    this.iconTile(x + 22, y + 22, o.icon ?? ki, color, 36, false);
    p.text(x + g.tx, y + 24, g.tw, g.th, o.title, { size: g.ts, weight: 800, color: t.ink, leading: 1.25, on: fill });
    if (o.body) p.text(x + g.tx, y + 32 + g.th, g.tw, h - 54 - g.th, o.body, { size: g.bs, color: t.text, leading: 1.45, fit: STAGE.body, on: fill });
  }

  /** Progress bar with a label on the left and the percentage on the right; `value` is 0..100. */
  progress(x: number, y: number, w: number, value: number, o: { label?: string; color?: string; h?: number; on?: string } = {}): number {
    const { p, t } = this;
    const v = Math.max(0, Math.min(100, Number(value) || 0));
    const h = o.h ?? 10;
    let yy = y;
    if (o.label) {
      p.text(x, yy, w - 70, 22, o.label, { size: 16, weight: 700, color: t.ink, leading: 1.3, fit: STAGE.dense, on: o.on });
      p.text(x + w - 70, yy, 70, 22, `${Math.round(v)}%`, { size: 16, weight: 800, color: t.ink, align: 'right', leading: 1.3, on: o.on });
      yy += 30;
    }
    p.rect(x, yy, w, h, { fill: t.line, radius: h / 2 });
    if (v > 0) p.rect(x, yy, Math.max(h, (w * v) / 100), h, { fill: this.accent(o.color ?? 'accent'), radius: h / 2 });
    return yy + h;
  }

  /** Section divider inside a slide: a hairline, with an optional capitals label on its left. */
  divider(x: number, y: number, w: number, label?: string, color = 'accent'): void {
    const { p, t } = this;
    const dv = t.brand?.elements.divider;
    const line = dv?.color ?? t.line;
    const dw = dv?.width ?? 1;
    if (!label) { p.rect(x, y, w, dw, { fill: line }); return; }
    const lw = capsWidth(label, 12, 1) + 4;
    p.text(x, y - 9, lw, 18, label, { size: 12, weight: 700, color: this.ta(color), caps: true, ls: 1, leading: 1.2 });
    p.rect(x + lw + 12, y, w - lw - 12, dw, { fill: line });
  }

  /** Round avatar with initials (or the first letters of `name`). */
  avatar(x: number, y: number, d: number, name: string, color = 'primary', initials?: string): void {
    const ini = (initials ?? name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('')).toUpperCase().slice(0, 3);
    this.p.ellipse(x, y, d, d, {
      fill: this.accent(color), text: ini, tstyle: this.chipStyle(d * 0.36, 800, this.t.onAccent, this.t.fontHead),
    });
  }

  /** Icon chip: an icon and a short label in an outlined pill. Returns its width. */
  chip(x: number, y: number, icon: string, label: string, color = 'accent', h = 28): number {
    const { p, t } = this;
    h = Math.max(h, 32);
    const w = lineWidth(label, 14, { weight: 700 }) + 52;
    p.rect(x, y, w, h, { fill: t.bg, stroke: t.line, sw: 1, radius: h / 2 });
    p.icon(icon, x + 11, y + (h - 18) / 2, 18, this.graphicInk(color, t.bg));
    p.text(x + 36, y, w - 42, h, label, { size: 14, weight: 700, color: t.ink, valign: 'middle', leading: 1.2 });
    return w;
  }
}
