/**
 * DrawingML text: the inheritance chain that decides how a paragraph looks,
 * and the layout that turns paragraphs into Plota text holders.
 *
 * A paragraph at level N takes, lowest first: the master's text style
 * (`p:titleStyle` / `p:bodyStyle` / `p:otherStyle`, or the presentation's
 * `defaultTextStyle` for free shapes), the master placeholder's `a:lstStyle`,
 * the layout placeholder's, the shape's own, then its `a:pPr` and each run's
 * `a:rPr`. Body properties (insets, anchor, wrap, autofit) inherit the same
 * way, attribute by attribute.
 *
 * Every resolved style here is plain JSON (sizes in points, margins in EMU),
 * so a template can store a placeholder's level styles and lay new text out
 * later exactly the way its prompt text was laid out.
 */
import type { RichRun } from '../../style/richText.ts';
import { serializeRuns, wrapRuns } from '../../style/richText.ts';
import { textWidth } from '../../style/interMetrics.ts';
import { fontWidthFactor, fontAscent } from './fontMetrics.ts';
import { HOLDER_BASELINE } from '../workarounds.ts';
import { type ColorCtx, colorOf, resolveColor, colorChild } from './color.ts';
import { type El, kid, kids, num, bool } from './xml.ts';

export interface RunStyle {
  /** points */
  size: number;
  bold: boolean;
  italic: boolean;
  color: string;
  alpha: number;
  /** typeface after theme fonts are resolved */
  font: string;
  caps: boolean;
  /** letter spacing, points */
  spc: number;
  underline?: boolean;
}

export interface BulletStyle {
  char?: string;
  /** auto-number scheme (arabicPeriod, alphaLcParenR, …) */
  auto?: string;
  startAt?: number;
  color?: string;
  sizePct?: number;
  font?: string;
}

export interface ParaStyle {
  align: 'l' | 'ctr' | 'r' | 'just' | 'dist';
  /** EMU */
  marL: number;
  indent: number;
  /** line spacing as a fraction of single (0.9 = 90 %), or in points */
  lnPct?: number;
  lnPts?: number;
  befPct?: number;
  befPts?: number;
  aftPct?: number;
  aftPts?: number;
  bullet?: BulletStyle;
  run: RunStyle;
}

export interface BodyStyle {
  /** EMU */
  lIns: number; tIns: number; rIns: number; bIns: number;
  anchor: 't' | 'ctr' | 'b';
  anchorCtr: boolean;
  wrap: boolean;
  autofit: 'none' | 'norm' | 'shape';
  fontScale: number;
  lnSpcReduction: number;
  vert?: string;
}

export interface Run { text: string; style: RunStyle }
export interface Para { level: number; style: ParaStyle; runs: Run[]; /** size for an empty paragraph */ endSize: number }

export interface FontScheme { major: string; minor: string }

export const DEFAULT_RUN: RunStyle = {
  size: 18, bold: false, italic: false, color: '#000000', alpha: 1, font: 'Calibri', caps: false, spc: 0,
};

export const DEFAULT_BODY: BodyStyle = {
  lIns: 91440, tIns: 45720, rIns: 91440, bIns: 45720, anchor: 't', anchorCtr: false, wrap: true,
  autofit: 'none', fontScale: 1, lnSpcReduction: 0,
};

export function themeFont(face: string | undefined, fonts: FontScheme): string | undefined {
  if (!face) return undefined;
  if (face.startsWith('+mj')) return fonts.major || undefined;
  if (face.startsWith('+mn')) return fonts.minor || undefined;
  return face;
}

// ───────────────────────────────────────────── style merging

/** Merge an `a:defRPr` / `a:rPr` / `a:endParaRPr` onto a run style. */
export function mergeRun(base: RunStyle, rPr: El | undefined, cc: ColorCtx, fonts: FontScheme): RunStyle {
  if (!rPr) return base;
  const out = { ...base };
  const sz = num(rPr, 'sz');
  if (sz !== undefined) out.size = sz / 100;
  const b = bool(rPr.a.b);
  if (b !== undefined) out.bold = b;
  const i = bool(rPr.a.i);
  if (i !== undefined) out.italic = i;
  if (rPr.a.cap) out.caps = rPr.a.cap === 'all' || rPr.a.cap === 'small';
  const spc = num(rPr, 'spc');
  if (spc !== undefined) out.spc = spc / 100;
  if (rPr.a.u) out.underline = rPr.a.u !== 'none';
  const fill = kid(rPr, 'a:solidFill');
  if (fill) {
    const c = colorOf(fill, cc);
    if (c) { out.color = c.c; out.alpha = c.a; }
  } else if (kid(rPr, 'a:noFill')) {
    out.alpha = 0;
  } else {
    const grad = kid(rPr, 'a:gradFill');
    const gs = grad && kid(kid(grad, 'a:gsLst'), 'a:gs');
    const c = gs && colorOf(gs, cc);
    if (c) { out.color = c.c; out.alpha = c.a; }
  }
  const latin = themeFont(kid(rPr, 'a:latin')?.a.typeface, fonts);
  if (latin) out.font = latin;
  return out;
}

/** Merge an `a:lvlNpPr` / `a:pPr` onto a paragraph style. */
export function mergePara(base: ParaStyle, pPr: El | undefined, cc: ColorCtx, fonts: FontScheme): ParaStyle {
  if (!pPr) return base;
  const out: ParaStyle = { ...base, bullet: base.bullet ? { ...base.bullet } : undefined };
  const algn = pPr.a.algn as ParaStyle['align'] | undefined;
  if (algn) out.align = algn;
  const marL = num(pPr, 'marL');
  if (marL !== undefined) out.marL = marL;
  const ind = num(pPr, 'indent');
  if (ind !== undefined) out.indent = ind;
  const spacing = (tag: string): [number | undefined, number | undefined] | undefined => {
    const el = kid(pPr, tag);
    if (!el) return undefined;
    const pct = num(kid(el, 'a:spcPct'), 'val');
    const pts = num(kid(el, 'a:spcPts'), 'val');
    return [pct !== undefined ? pct / 100000 : undefined, pts !== undefined ? pts / 100 : undefined];
  };
  const ln = spacing('a:lnSpc');
  if (ln) { out.lnPct = ln[0]; out.lnPts = ln[1]; }
  const bef = spacing('a:spcBef');
  if (bef) { out.befPct = bef[0]; out.befPts = bef[1]; }
  const aft = spacing('a:spcAft');
  if (aft) { out.aftPct = aft[0]; out.aftPts = aft[1]; }
  // bullets: each property inherits on its own
  let bu = out.bullet ?? {};
  let touched = false;
  if (kid(pPr, 'a:buNone')) { bu = {}; touched = true; out.bullet = undefined; }
  const buChar = kid(pPr, 'a:buChar');
  if (buChar) { bu = { ...bu, char: buChar.a.char ?? '•', auto: undefined }; touched = true; }
  const buAuto = kid(pPr, 'a:buAutoNum');
  if (buAuto) { bu = { ...bu, auto: buAuto.a.type ?? 'arabicPeriod', startAt: num(buAuto, 'startAt', 1), char: undefined }; touched = true; }
  const buClr = kid(pPr, 'a:buClr');
  if (buClr) { const c = colorOf(buClr, cc); if (c) { bu = { ...bu, color: c.c }; touched = true; } }
  if (kid(pPr, 'a:buClrTx')) { bu = { ...bu, color: undefined }; touched = true; }
  const buSz = num(kid(pPr, 'a:buSzPct'), 'val');
  if (buSz !== undefined) { bu = { ...bu, sizePct: buSz / 100000 }; touched = true; }
  if (kid(pPr, 'a:buSzTx')) { bu = { ...bu, sizePct: undefined }; touched = true; }
  const buFont = kid(pPr, 'a:buFont');
  if (buFont) { bu = { ...bu, font: themeFont(buFont.a.typeface, fonts) }; touched = true; }
  if (kid(pPr, 'a:buFontTx')) { bu = { ...bu, font: undefined }; touched = true; }
  if (touched) out.bullet = bu.char || bu.auto ? bu : (kid(pPr, 'a:buNone') ? undefined : (Object.keys(bu).length ? bu : undefined));
  out.run = mergeRun(out.run, kid(pPr, 'a:defRPr'), cc, fonts);
  return out;
}

/** The style of a level, from a chain of list styles (lowest first). */
export function levelStyle(chain: (El | undefined)[], level: number, base: ParaStyle, cc: ColorCtx, fonts: FontScheme): ParaStyle {
  let st = base;
  const tag = `a:lvl${level}pPr`;
  for (const ls of chain) {
    if (!ls) continue;
    // a list style may carry a default paragraph (`a:defPPr`) under its levels
    const def = kid(ls, 'a:defPPr');
    if (def) st = mergePara(st, def, cc, fonts);
    st = mergePara(st, kid(ls, tag), cc, fonts);
  }
  return st;
}

/** Body properties merged attribute by attribute, lowest first. */
export function bodyStyle(chain: (El | undefined)[], scale = 1): BodyStyle {
  const out: BodyStyle = { ...DEFAULT_BODY };
  for (const bp of chain) {
    if (!bp) continue;
    for (const k of ['lIns', 'tIns', 'rIns', 'bIns'] as const) {
      const v = num(bp, k);
      if (v !== undefined) out[k] = v;
    }
    if (bp.a.anchor) out.anchor = bp.a.anchor === 'ctr' ? 'ctr' : bp.a.anchor === 'b' ? 'b' : 't';
    const ac = bool(bp.a.anchorCtr);
    if (ac !== undefined) out.anchorCtr = ac;
    if (bp.a.wrap) out.wrap = bp.a.wrap !== 'none';
    if (bp.a.vert) out.vert = bp.a.vert;
    const norm = kid(bp, 'a:normAutofit');
    if (norm) {
      out.autofit = 'norm';
      out.fontScale = num(norm, 'fontScale', 100000) / 100000;
      out.lnSpcReduction = num(norm, 'lnSpcReduction', 0) / 100000;
    } else if (kid(bp, 'a:spAutoFit')) { out.autofit = 'shape'; out.fontScale = 1; out.lnSpcReduction = 0; }
    else if (kid(bp, 'a:noAutofit')) { out.autofit = 'none'; out.fontScale = 1; out.lnSpcReduction = 0; }
  }
  out.fontScale *= scale;
  return out;
}

/** The paragraphs of a `txBody`, every run fully resolved. */
export function readParagraphs(
  txBody: El | undefined, chain: (El | undefined)[], base: ParaStyle, cc: ColorCtx, fonts: FontScheme,
  fields: { slideNum?: number; today?: number } = {},
): Para[] {
  if (!txBody) return [];
  const own = kid(txBody, 'a:lstStyle');
  const full = [...chain, own];
  const out: Para[] = [];
  for (const p of kids(txBody, 'a:p')) {
    const pPr = kid(p, 'a:pPr');
    const level = Math.min(9, Math.max(1, num(pPr, 'lvl', 0) + 1));
    const st = mergePara(levelStyle(full, level, base, cc, fonts), pPr, cc, fonts);
    const runs: Run[] = [];
    for (const c of p.c) {
      if (c.n === 'a:r' || c.n === 'a:fld') {
        let text = kid(c, 'a:t')?.t ?? '';
        if (c.n === 'a:fld' && c.a.type === 'slidenum' && fields.slideNum !== undefined) text = String(fields.slideNum);
        // a date field shows the day the deck is opened, in its own format
        if (c.n === 'a:fld' && /^datetime/.test(c.a.type ?? '') && fields.today !== undefined) text = dateField(c.a.type!, fields.today);
        runs.push({ text, style: mergeRun(st.run, kid(c, 'a:rPr'), cc, fonts) });
      } else if (c.n === 'a:br') {
        runs.push({ text: '\n', style: mergeRun(st.run, kid(c, 'a:rPr'), cc, fonts) });
      }
    }
    const end = mergeRun(st.run, kid(p, 'a:endParaRPr'), cc, fonts);
    out.push({ level, style: st, runs, endSize: end.size });
  }
  return out;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** PowerPoint's date field formats (datetime1 … datetime13), en-US. */
export function dateField(type: string, now: number): string {
  const d = new Date(now);
  const D = d.getDate(); const M = d.getMonth(); const Y = d.getFullYear();
  const p2 = (n: number): string => String(n).padStart(2, '0');
  const h12 = d.getHours() % 12 || 12; const ap = d.getHours() < 12 ? 'AM' : 'PM';
  switch (type) {
    case 'datetime2': return `${DAYS[d.getDay()]}, ${MONTHS[M]} ${D}, ${Y}`;
    case 'datetime3': return `${D} ${MONTHS[M]} ${Y}`;
    case 'datetime4': return `${MONTHS[M]} ${D}, ${Y}`;
    case 'datetime5': return `${p2(D)}-${MONTHS[M].slice(0, 3)}-${String(Y).slice(2)}`;
    case 'datetime6': return `${MONTHS[M]} ${String(Y).slice(2)}`;
    case 'datetime7': return `${MONTHS[M].slice(0, 3)}-${String(Y).slice(2)}`;
    case 'datetime8': return `${M + 1}/${D}/${Y} ${h12}:${p2(d.getMinutes())} ${ap}`;
    case 'datetime10': return `${d.getHours()}:${p2(d.getMinutes())}`;
    case 'datetime12': return `${h12}:${p2(d.getMinutes())} ${ap}`;
    default: return `${M + 1}/${D}/${Y}`;
  }
}

/** A colour on a text holder that `fontRef` in `p:style` gives a shape's text. */
export function fontRefColor(style: El | undefined, cc: ColorCtx): string | undefined {
  const fr = kid(style, 'a:fontRef');
  return fr ? resolveColor(colorChild(fr), cc)?.c : undefined;
}

// ───────────────────────────────────────────── layout

export interface Holder {
  x: number; y: number; w: number; h: number;
  text: string;
  /** rich markup when runs differ in weight */
  markup?: string;
  /** px */
  size: number;
  weight: number;
  color: string;
  alpha: number;
  font: string;
  align: 'left' | 'center' | 'right';
  /** line pitch as a multiple of the size */
  leading: number;
  /** px */
  ls: number;
  caps: boolean;
  /** the paragraph level (1-based) of the first paragraph in the holder */
  level: number;
  bullet?: boolean;
  /** the box the text sets in (x, width), when the holder is wider or narrower for the font's width */
  ink?: { x: number; w: number };
}

export interface Box { x: number; y: number; w: number; h: number }

/** Line pitch of single spacing, as a multiple of the font size. */
export const SINGLE = 1.2;

export function weightOf(st: RunStyle): number {
  const f = st.font.toLowerCase();
  if (/black|heavy/.test(f)) return 900;
  if (/extra ?bold|ultra ?bold/.test(f)) return 800;
  if (/semi ?bold|demi/.test(f)) return st.bold ? 700 : 600;
  if (st.bold) return 700;
  if (/\bmedium\b/.test(f)) return 500;
  if (/\blight\b/.test(f)) return 300;
  return 400;
}

const AUTO: Record<string, (n: number) => string> = {
  arabic: (n) => String(n),
  alphaLc: (n) => String.fromCharCode(96 + ((n - 1) % 26) + 1),
  alphaUc: (n) => String.fromCharCode(64 + ((n - 1) % 26) + 1),
  romanLc: (n) => roman(n).toLowerCase(),
  romanUc: (n) => roman(n),
};
function roman(n0: number): string {
  let n = n0;
  let s = '';
  for (const [v, r] of [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']] as [number, string][]) {
    while (n >= v) { s += r; n -= v; }
  }
  return s;
}
function autoNumber(scheme: string, n: number): string {
  const m = /^(arabic|alphaLc|alphaUc|romanLc|romanUc)(Period|ParenR|ParenBoth|Plain)?/.exec(scheme);
  const body = (AUTO[m?.[1] ?? 'arabic'] ?? AUTO.arabic)(n);
  const tail = m?.[2] ?? 'Period';
  return tail === 'Period' ? `${body}.` : tail === 'ParenR' ? `${body})` : tail === 'ParenBoth' ? `(${body})` : body;
}

/** Symbol-font bullets drawn with the Unicode glyph they show. */
const SYMBOL_BULLETS: Record<string, string> = {
  '§': '▪', 'Ø': '➢', 'ü': '✓', 'l': '●', 'n': '■', 'q': '❑', 'v': '❖', 'Ü': '➢', 'Ä': '▶', 'o': '○', 'w': '◆', 'u': '◆', '·': '•', '': '▪',
};
export function bulletGlyph(b: BulletStyle): string {
  const ch = b.char ?? '•';
  if (b.font && /wingdings|symbol|webdings/i.test(b.font)) return SYMBOL_BULLETS[ch] ?? '•';
  return ch;
}

export interface LayoutOpts {
  /** px per EMU */
  k: number;
  /** extra font scale (template fitting) */
  scale?: number;
}

interface Block { para: Para; factor: number; size: number; leading: number; before: number; after: number; lines: number; width: number; text: string; markup?: string; weight: number }

const alignOf = (a: ParaStyle['align']): Holder['align'] => (a === 'ctr' ? 'center' : a === 'r' ? 'right' : 'left');

/**
 * Lay paragraphs out in a box (slide px). Consecutive paragraphs that look
 * alike become one holder; a bulleted paragraph gets a holder for its bullet.
 * Returns the holders and the height the text needs.
 */
export function layoutParagraphs(paras: Para[], body: BodyStyle, box: Box, o: LayoutOpts): { holders: Holder[]; need: number; inner: Box } {
  const { k } = o;
  const ptPx = 12700 * k;
  const scale = (o.scale ?? 1) * (body.autofit === 'norm' ? body.fontScale : 1);
  const lnRed = body.autofit === 'norm' ? body.lnSpcReduction : 0;
  const inner: Box = {
    x: box.x + body.lIns * k, y: box.y + body.tIns * k,
    w: Math.max(4, box.w - (body.lIns + body.rIns) * k), h: Math.max(0, box.h - (body.tIns + body.bIns) * k),
  };
  const blocks: Block[] = [];
  paras.forEach((p, i) => {
    const st = p.style;
    const visible = p.runs.filter((r) => r.text !== '');
    const sizePt = (visible.length ? Math.max(...visible.map((r) => r.style.size)) : p.endSize) * scale;
    const size = Math.max(1, sizePt * ptPx);
    const pct = (st.lnPct ?? 1) * (1 - lnRed);
    const leading = st.lnPts !== undefined ? Math.max(0.6, (st.lnPts * ptPx) / size) : SINGLE * pct;
    const before = i === 0 ? 0 : st.befPts !== undefined ? st.befPts * ptPx : (st.befPct ?? 0) * size * SINGLE;
    const after = st.aftPts !== undefined ? st.aftPts * ptPx : (st.aftPct ?? 0) * size * SINGLE;
    const r0 = dominantRun(p) ?? st.run;
    const weight = weightOf(r0);
    const caps = r0.caps;
    const plain = p.runs.map((r) => r.text).join('');
    const shown = caps ? plain.toUpperCase() : plain;
    const rich: RichRun[] = p.runs.map((r) => ({ text: caps ? r.text.toUpperCase() : r.text, ...(weightOf(r.style) > weight + 150 ? { bold: true } : {}) }));
    const mixed = rich.some((r) => r.bold);
    // wrap where the template's font would: Inter at the width scaled by the font's factor
    const factor = fontWidthFactor(r0.font, shown, weight);
    const avail = body.wrap ? Math.max(8, (inner.w - st.marL * k) / factor) : 1e6;
    const ls = r0.spc * ptPx;
    let lines = 1;
    let width = 0;
    if (shown.trim()) {
      const wrapped = shown.split('\n').flatMap((seg) => {
        const w = wrapRuns(mixed ? splitRich(rich, seg) : [{ text: seg }], avail, size, weight, ls);
        return w.length ? w : [[]];
      });
      lines = wrapped.length;
      width = Math.max(...wrapped.map((l) => l.reduce((s, r) => s + textWidth(r.text, size, r.bold ? 700 : weight, ls), 0)));
    }
    let text = plain;
    blocks.push({ para: p, factor, size, leading, before, after, lines, width, text, ...(mixed ? { markup: serializeRuns(rich) } : {}), weight });
    text = '';
  });
  // stack
  let need = 0;
  const tops: number[] = [];
  blocks.forEach((b, i) => {
    need += b.before;
    tops.push(need);
    need += b.lines * b.size * b.leading;
    if (i < blocks.length - 1) need += b.after;
  });
  let y0 = inner.y;
  if (body.anchor === 'ctr') y0 = inner.y + (inner.h - need) / 2;
  else if (body.anchor === 'b') y0 = inner.y + inner.h - need;
  const holders: Holder[] = [];
  const counters2 = new Map<number, { scheme: string; n: number }>();
  let cur: Holder | undefined;
  let curKey = '';
  blocks.forEach((b, i) => {
    const st = b.para.style;
    const r0 = dominantRun(b.para) ?? st.run;
    const x = inner.x + st.marL * k;
    const span0 = Math.max(8, inner.w - st.marL * k);
    const w = body.wrap ? Math.max(8, span0 / b.factor) : Math.max(8, b.width + 2);
    const align = alignOf(st.align);
    const hasText = b.para.runs.some((r) => r.text.trim());
    const bullet = st.bullet && hasText ? st.bullet : undefined;
    const ls = r0.spc * ptPx;
    // PowerPoint puts the first baseline at the line spacing × the font's ascent below the
    // line top; the holder draws it HOLDER_BASELINE × the size below its own top
    const base = y0 + tops[i] + (b.leading / SINGLE) * fontAscent(r0.font) * b.size;
    const y = base - HOLDER_BASELINE * b.size;
    const h = b.lines * b.size * b.leading;
    // a holder narrower or wider than its box keeps the box's alignment line
    const span = inner.w - st.marL * k;
    const hx = align === 'center' ? x + (span - w) / 2 : align === 'right' ? x + span - w : x;
    const key = JSON.stringify([b.size, b.leading, r0.color, r0.alpha, r0.font, b.weight, align, st.marL, r0.caps, ls, !!bullet, b.markup !== undefined]);
    // numbering counts per level and per scheme: a paragraph at a higher level, a plain
    // bullet or another scheme restarts it, the way PowerPoint numbers
    for (const lv of [...counters2.keys()]) if (lv > b.para.level) counters2.delete(lv);
    if (bullet) {
      const was = counters2.get(b.para.level);
      const scheme = bullet.auto ? `${bullet.auto}:${bullet.startAt ?? 1}` : 'char';
      const n = (was && was.scheme === scheme ? was.n : (bullet.startAt ?? 1) - 1) + 1;
      counters2.set(b.para.level, { scheme, n });
      const glyph = bullet.auto ? autoNumber(bullet.auto, n) : bulletGlyph(bullet);
      const bsize = b.size * (bullet.sizePct ?? 1);
      const bx = inner.x + (st.marL + st.indent) * k;
      const bw = Math.max(bsize, -st.indent * k, textWidth(glyph, bsize, 400, 0) + 2);
      holders.push({
        x: bx, y: base - HOLDER_BASELINE * bsize, w: bw, h: bsize * b.leading, text: glyph, size: bsize, weight: 400,
        color: bullet.color ?? r0.color, alpha: r0.alpha, font: r0.font, align: 'left', leading: b.leading, ls: 0, caps: false,
        level: b.para.level, bullet: true,
      });
    } else counters2.delete(b.para.level);
    if (!hasText) { cur = undefined; curKey = ''; return; }
    const before = b.before;
    if (cur && curKey === key && !bullet && before < 0.5 && i > 0 && blocks[i - 1].after < 0.5 && cur.markup === undefined && b.markup === undefined) {
      cur.text += `\n${b.para.runs.map((r) => r.text).join('')}`;
      cur.h = y + h - cur.y;
      cur.w = Math.max(cur.w, w);
      if (cur.ink) cur.ink = inkOf(Math.max(cur.ink.w, b.width * b.factor + 2), align, x, span);
      return;
    }
    cur = {
      x: hx, y, w, h, ink: inkOf(b.width * b.factor + 2, align, x, span),
      text: b.para.runs.map((r) => r.text).join(''), size: b.size, weight: b.weight, color: r0.color, alpha: r0.alpha,
      font: r0.font, align, leading: b.leading, ls, caps: r0.caps, level: b.para.level,
      ...(b.markup !== undefined ? { markup: b.markup } : {}),
    };
    curKey = bullet ? '' : key;
    holders.push(cur);
  });
  return { holders, need, inner };
}

/**
 * The run style a paragraph is drawn in: the one that sets most of its
 * characters (a bold coloured lead-in, "Note:", does not colour the sentence).
 */
function dominantRun(p: Para): RunStyle | undefined {
  const by = new Map<string, { st: RunStyle; n: number }>();
  for (const r of p.runs) {
    if (!r.text.trim()) continue;
    const k = JSON.stringify([r.style.color, r.style.size, r.style.font, r.style.alpha, r.style.caps]);
    const e = by.get(k) ?? { st: r.style, n: 0 };
    e.n += r.text.length;
    if (!by.has(k)) by.set(k, e);
  }
  let best: { st: RunStyle; n: number } | undefined;
  for (const e of by.values()) if (!best || e.n > best.n) best = e;
  return best?.st;
}

/** Where the set text really sits (the lint's box): its widest line, aligned in the box. */
function inkOf(w0: number, align: Holder['align'], x: number, span: number): { x: number; w: number } {
  const w = Math.max(4, Math.min(Math.max(span, 4), w0));
  const ix = align === 'center' ? x + (span - w) / 2 : align === 'right' ? x + span - w : x;
  return { x: ix, w };
}

/** Restrict rich runs to one hard-broken segment (used when a paragraph holds `\n`). */
function splitRich(rich: RichRun[], seg: string): RichRun[] {
  const joined = rich.map((r) => r.text).join('');
  if (joined === seg) return rich;
  // segments are rare in mixed paragraphs: fall back to the plain segment
  return [{ text: seg }];
}

/** A paragraph style with nothing set, for building chains. */
export function baseParaStyle(run: RunStyle = DEFAULT_RUN): ParaStyle {
  return { align: 'l', marL: 0, indent: 0, run };
}
