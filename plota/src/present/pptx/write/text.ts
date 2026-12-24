/**
 * Text → DrawingML text bodies. A node's label (title and body, with the
 * inline markup `**b**`, `*i*`, `_u_`, `~~s~~`, `` `code` ``, `[t](url)`)
 * becomes paragraphs of runs with the font, size, weight, colour, tracking,
 * case and an exact line pitch that reproduces Plota's layout; autofit is
 * off, the size Plota solved is written as it is.
 */
import type { RichRun } from '../../../style/richText.ts';
import { esc, int, type Rgba, srgb } from './xml.ts';

/** Where a line's baseline sits inside a line of exact pitch L (PowerPoint and LibreOffice agree). */
export const BASELINE_IN_LINE = 0.8;

export interface RunCtx {
  /** px → hundredths of a point */
  sz(px: number): number;
  /** px → EMU */
  emu(px: number): number;
  /** a hyperlink relationship id on the slide */
  link(url: string): string | undefined;
}

export interface ParaIn {
  runs: RichRun[];
  /** px */
  size: number;
  bold: boolean;
  color: Rgba;
  font?: string;
  /** exact line pitch, px */
  pitch?: number;
  /** space before, px */
  before?: number;
  align: 'l' | 'ctr' | 'r' | 'just';
  /** tracking, px */
  ls?: number;
  caps?: boolean;
  /** 0-based outline level */
  level?: number;
  /** bullets: a character, or an auto-number scheme */
  bullet?: { char?: string; auto?: string; color?: Rgba; indentPx?: number };
}

const MONO = 'Consolas';

/** First family of a CSS font stack, unquoted. */
export function firstFamily(stack: string | undefined): string | undefined {
  if (!stack) return undefined;
  const f = stack.split(',')[0]?.trim().replace(/^["']|["']$/g, '');
  if (!f || /^(serif|sans-serif|monospace|system-ui|-apple-system|ui-monospace|cursive|fantasy)$/i.test(f)) return undefined;
  return f;
}

function rPr(tag: 'a:rPr' | 'a:endParaRPr', p: ParaIn, run: Partial<RichRun>, ctx: RunCtx): string {
  const bold = run.bold || p.bold;
  const attrs = [
    'lang="en-US"',
    `sz="${Math.max(100, Math.min(400000, ctx.sz(p.size)))}"`,
    bold ? 'b="1"' : 'b="0"',
    run.italic ? 'i="1"' : '',
    run.underline || run.href ? 'u="sng"' : '',
    run.strike ? 'strike="sngStrike"' : '',
    p.caps ? 'cap="all"' : '',
    p.ls ? `spc="${int(p.ls * 75)}"` : '',
    'dirty="0"',
  ].filter(Boolean).join(' ');
  const font = run.code ? MONO : p.font;
  const fonts = font ? `<a:latin typeface="${esc(font)}"/><a:ea typeface="${esc(font)}"/><a:cs typeface="${esc(font)}"/>` : '';
  const link = run.href ? ctx.link(run.href) : undefined;
  const fill = `<a:solidFill>${srgb(p.color.hex, p.color.a)}</a:solidFill>`;
  return `<${tag} ${attrs}>${fill}${fonts}${link ? `<a:hlinkClick r:id="${link}"/>` : ''}</${tag}>`;
}

/** One `<a:p>`. */
export function paragraph(p: ParaIn, ctx: RunCtx): string {
  const lvl = p.level ? ` lvl="${Math.min(8, p.level)}"` : '';
  let ppr = '';
  if (p.pitch) ppr += `<a:lnSpc><a:spcPts val="${Math.max(0, Math.min(158400, ctx.sz(p.pitch)))}"/></a:lnSpc>`;
  ppr += `<a:spcBef><a:spcPts val="${Math.max(0, Math.min(158400, ctx.sz(p.before ?? 0)))}"/></a:spcBef><a:spcAft><a:spcPts val="0"/></a:spcAft>`;
  let marInd = '';
  if (p.bullet) {
    const ind = p.bullet.indentPx ?? p.size * 1.1;
    marInd = ` marL="${int(ctx.emu(ind * ((p.level ?? 0) + 1)))}" indent="${int(-ctx.emu(ind))}"`;
    if (p.bullet.color) ppr += `<a:buClr>${srgb(p.bullet.color.hex, p.bullet.color.a)}</a:buClr>`;
    ppr += p.bullet.auto ? `<a:buAutoNum type="${esc(p.bullet.auto)}"/>` : `<a:buChar char="${esc(p.bullet.char ?? '•')}"/>`;
  } else {
    marInd = ' marL="0" indent="0"';
    ppr += '<a:buNone/>';
  }
  const runs = p.runs.filter((r) => r.text !== '');
  const body = runs.map((r) => `<a:r>${rPr('a:rPr', p, r, ctx)}<a:t>${esc(r.text)}</a:t></a:r>`).join('');
  return `<a:p><a:pPr algn="${p.align}"${marInd}${lvl}>${ppr}</a:pPr>${body}${rPr('a:endParaRPr', p, {}, ctx)}</a:p>`;
}

/** Split runs at hard newlines into paragraphs. */
export function splitParagraphs(runs: RichRun[]): RichRun[][] {
  const out: RichRun[][] = [[]];
  for (const r of runs) {
    const parts = r.text.split('\n');
    parts.forEach((t, i) => {
      if (i > 0) out.push([]);
      if (t) out[out.length - 1].push({ ...r, text: t });
    });
  }
  return out;
}

export interface BodyPr {
  /** insets, EMU */
  l: number; t: number; r: number; b: number;
  anchor: 't' | 'ctr' | 'b';
  wrap: boolean;
  /** degrees */
  rot?: number;
  vert?: string;
}

export function bodyPr(b: BodyPr): string {
  return `<a:bodyPr wrap="${b.wrap ? 'square' : 'none'}" lIns="${Math.max(0, int(b.l))}" tIns="${Math.max(0, int(b.t))}" rIns="${Math.max(0, int(b.r))}" bIns="${Math.max(0, int(b.b))}" anchor="${b.anchor}" rtlCol="0"${b.vert ? ` vert="${b.vert}"` : ''}><a:noAutofit/></a:bodyPr>`;
}

export function txBody(tag: 'p:txBody' | 'a:txBody', b: BodyPr | string, paras: string[]): string {
  const bp = typeof b === 'string' ? b : bodyPr(b);
  return `<${tag}>${bp}<a:lstStyle/>${paras.length ? paras.join('') : '<a:p><a:endParaRPr lang="en-US" dirty="0"/></a:p>'}</${tag}>`;
}
