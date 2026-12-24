/**
 * Deterministic text metrics.
 *
 * Every exporter has to decide where a line breaks *without* a DOM. Widths come
 * from the real Inter advance tables in `style/interMetrics.ts`; the `K_*`
 * means below survive only for the character-count wrapper `wrapChars`, which
 * works in characters rather than pixels.
 */
import { MEAN_BOLD, MEAN_REGULAR, textWidth } from '../style/interMetrics.ts';

export const K_REGULAR = MEAN_REGULAR;
export const K_BOLD = MEAN_BOLD;

export const kFor = (weight = 400): number => (weight >= 600 ? K_BOLD : K_REGULAR);

/**
 * A *sizing* estimate, in px: real Inter Display advances on two faces only —
 * 600 and heavier measured as 700, lighter as 400. Shapes are sized with it
 * before the preset is known (Classic draws a label at 700, Technical at 500),
 * so a box fits either; the layout was tuned on these numbers (QUALITY-6 kept
 * them: measured per face, 13 of 79 review drawings moved and swimlane got
 * worse by +2.1 for nothing a reader sees).
 */
export function estimateTextWidth(text: string, fontPx: number, weight = 400): number {
  return textWidth(text, fontPx, weight >= 600);
}

/** The width `text` is *drawn* at, in px: the bundled face for `weight` (`interMetrics.faceWeight`). */
export function drawnTextWidth(text: string, fontPx: number, weight = 400): number {
  return textWidth(text, fontPx, weight);
}

/** Characters that fit in `widthPx` at `fontPx`. Always at least 6. */
export function fitChars(widthPx: number, fontPx: number, weight = 400): number {
  return Math.max(6, Math.round(widthPx / (fontPx * kFor(weight))));
}

/**
 * Split into break-able chunks: whitespace-separated words, further split
 * after an internal hyphen (mirrors Python `textwrap`'s `break_on_hyphens`).
 */
function chunk(text: string): string[] {
  const out: string[] = [];
  for (const word of text.split(/\s+/)) {
    if (!word) continue;
    let buf = '';
    for (let i = 0; i < word.length; i++) {
      buf += word[i];
      const prev = word[i - 1] ?? '';
      const next = word[i + 1] ?? '';
      const isHyphenBreak =
        word[i] === '-' && /[a-zA-Z0-9]/.test(prev) && /[a-zA-Z]/.test(next) && prev !== '-';
      if (isHyphenBreak) { out.push(buf); buf = ''; }
    }
    if (buf) out.push(buf);
    // mark the end of a real word so the joiner knows to insert a space
    out.push(' ');
  }
  if (out[out.length - 1] === ' ') out.pop();
  return out;
}

/**
 * Greedy wrap to `n` characters — the same algorithm as Python `textwrap.wrap`
 * (drop surrounding whitespace, break words that are longer than a line).
 */
export function wrapChars(text: string, n: number): string[] {
  const chunks = chunk(text ?? '');
  const lines: string[] = [];
  let line = '';
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i];
    if (c === ' ') { if (line) line += ' '; continue; }
    if (!line.trim() && c.length > n) {
      // oversized word: hard-break it
      let rest = c;
      while (rest.length > n) { lines.push(rest.slice(0, n)); rest = rest.slice(n); }
      line = rest;
      continue;
    }
    if ((line + c).trimEnd().length > n && line.trim()) {
      lines.push(line.trimEnd());
      line = '';
      if (c.length > n) {
        let rest = c;
        while (rest.length > n) { lines.push(rest.slice(0, n)); rest = rest.slice(n); }
        line = rest;
      } else line = c;
      continue;
    }
    line += c;
  }
  if (line.trim()) lines.push(line.trimEnd());
  return lines.length ? lines : [''];
}

/** Wrap `text` so each line fits `widthPx` at `fontPx`. */
export function wrapText(text: string, widthPx: number, fontPx: number, weight = 400): string[] {
  if (!text) return [];
  return wrapChars(text, fitChars(widthPx, fontPx, weight));
}

/** Line height used for a primary label (matches the A9 figures: 15.5 → 19). */
export const titleLineHeight = (fontPx: number): number => Math.round(fontPx * 1.2258 * 10) / 10;
/** Line height used for secondary/body text (12.6 → 16.4). */
export const bodyLineHeight = (fontPx: number): number => Math.round(fontPx * 1.3016 * 10) / 10;

/**
 * Characters XML 1.0 cannot hold at all, escaped or not: C0 controls other than
 * tab, line feed and carriage return, U+FFFE/U+FFFF, and a surrogate half with no
 * partner. One in a label made the whole export unreadable to every XML parser
 * (a browser shows an error page instead of the drawing) — LAYOUT-ROBUST-1.
 */
const XML_INVALID = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** XML/HTML text escape (also escapes quotes so it is safe in attributes). */
export function esc(s: unknown): string {
  return String(s ?? '')
    .replace(XML_INVALID, (c) => (c.charCodeAt(0) >= 0xD800 && c.charCodeAt(0) <= 0xDFFF ? '�' : ''))
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Trim numbers for compact, stable output. */
export function num(v: number, dp = 1): string {
  if (!Number.isFinite(v)) return '0';
  const s = v.toFixed(dp);
  return s.replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1');
}
