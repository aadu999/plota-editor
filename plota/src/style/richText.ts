/**
 * A tiny inline-markup subset for node labels.
 *
 *   **bold**   *italic*   _underline_   ~~strike~~   `code`   [text](url)
 *
 * The parser is pure and dependency free so both renderers (canvas and SVG
 * export) and the unit tests can share it. Text with no markup characters
 * round-trips byte for byte: `serializeRuns(parseRich(s)) === s`.
 *
 * Rules that matter:
 *  - `\` escapes the next character, so `\*not italic\*` is literal.
 *  - Code spans are literal: nothing inside a backtick pair is parsed.
 *  - `_` only opens/closes at a word boundary, so `snake_case_names` survive.
 *  - An unmatched delimiter is literal text, never a parse error.
 *  - Emphasis nests (`**bold and *both* **`), links may contain emphasis,
 *    links never nest.
 */

import { MEAN_BOLD, MEAN_REGULAR, faceWeight, glyphCount, textWidth, type Weight } from './interMetrics.ts';

export interface RichRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  code?: boolean;
  /** hyperlink target; rendered in the accent colour and as `<a>` on export */
  href?: string;
  /**
   * measured at the monospace advance, drawn in the label's own font: set by
   * `labelGeometry` when that font is monospaced (a code slide), never parsed
   */
  mono?: boolean;
}

type Marks = Omit<RichRun, 'text'>;

/** characters that have to be escaped to survive a parse/serialise round trip */
const SPECIAL = /[\\*_~`[\]]/g;

export const escapeRich = (s: string): string => s.replace(SPECIAL, (c) => '\\' + c);

const WORDISH = /[A-Za-z0-9]/;

function sameMarks(a: Marks, b: Marks): boolean {
  return !!a.bold === !!b.bold && !!a.italic === !!b.italic
    && !!a.underline === !!b.underline && !!a.strike === !!b.strike
    && !!a.code === !!b.code && (a.href ?? '') === (b.href ?? '');
}

/**
 * Index of the next unescaped `tok` that can legally close a span.
 * A closer may not follow whitespace; when `word` is set (the `_` rule) it may
 * also not sit inside a word.
 */
function findClose(src: string, tok: string, from: number, word: boolean): number {
  for (let i = from; i <= src.length - tok.length; i++) {
    if (src[i] === '\\') { i++; continue; }
    if (!src.startsWith(tok, i)) continue;
    const prev = src[i - 1] ?? '';
    if (prev === '' || /\s/.test(prev)) continue;
    if (word && WORDISH.test(src[i + tok.length] ?? '')) continue;
    return i;
  }
  return -1;
}

export function safeHref(url: string | undefined): string | undefined {
  if (!url) return undefined;
  const trimmed = url.trim();
  return /^(https?:|mailto:|#)/i.test(trimmed) ? trimmed : undefined;
}

/** `[label](url)` starting at `i`, or null */
function matchLink(src: string, i: number): { label: string; url: string; end: number } | null {
  let depth = 0;
  let close = -1;
  for (let j = i; j < src.length; j++) {
    if (src[j] === '\\') { j++; continue; }
    if (src[j] === '[') depth++;
    else if (src[j] === ']') { depth--; if (depth === 0) { close = j; break; } }
  }
  if (close < 0 || src[close + 1] !== '(') return null;
  const end = src.indexOf(')', close + 2);
  if (end < 0) return null;
  const url = src.slice(close + 2, end).trim();
  if (!url) return null;
  return { label: src.slice(i + 1, close), url, end: end + 1 };
}

const TOKENS: { tok: string; key: keyof Marks; boundary: boolean }[] = [
  { tok: '**', key: 'bold', boundary: false },
  { tok: '~~', key: 'strike', boundary: false },
  { tok: '*', key: 'italic', boundary: false },
  { tok: '_', key: 'underline', boundary: true },
];

function parseInto(src: string, marks: Marks, out: RichRun[]): void {
  let buf = '';
  const flush = () => { if (buf) { out.push({ text: buf, ...marks }); buf = ''; } };

  let i = 0;
  while (i < src.length) {
    const c = src[i];

    if (c === '\\' && i + 1 < src.length) { buf += src[i + 1]; i += 2; continue; }

    if (c === '`') {
      const end = findClose(src, '`', i + 1, false);
      if (end > i + 1) {
        flush();
        out.push({ text: src.slice(i + 1, end).replace(/\\(.)/g, '$1'), ...marks, code: true });
        i = end + 1;
        continue;
      }
    }

    if (c === '[' && !marks.href) {
      const link = matchLink(src, i);
      if (link) {
        flush();
        const safe = safeHref(link.url);
        parseInto(link.label, safe ? { ...marks, href: safe } : marks, out);
        i = link.end;
        continue;
      }
    }

    let matched = false;
    for (const { tok, key, boundary } of TOKENS) {
      if (!src.startsWith(tok, i) || marks[key]) continue;
      // an opener must be followed by real text
      const next = src[i + tok.length] ?? '';
      if (next === '' || /\s/.test(next)) continue;
      // `_` additionally may not open inside a word, so snake_case survives
      if (boundary && WORDISH.test(src[i - 1] ?? '')) continue;
      const end = findClose(src, tok, i + tok.length, boundary);
      if (end < 0 || end === i + tok.length) continue;
      flush();
      parseInto(src.slice(i + tok.length, end), { ...marks, [key]: true }, out);
      i = end + tok.length;
      matched = true;
      break;
    }
    if (matched) continue;

    buf += c;
    i++;
  }
  flush();
}

/** Parse markup into styled runs. Never throws; unmatched markers stay literal. */
export function parseRich(src: string | undefined): RichRun[] {
  if (!src) return [];
  const raw: RichRun[] = [];
  parseInto(src, {}, raw);
  // merge neighbours that carry identical formatting
  const out: RichRun[] = [];
  for (const r of raw) {
    const last = out[out.length - 1];
    if (last && sameMarks(last, r)) last.text += r.text;
    else out.push({ ...r });
  }
  return out.filter((r) => r.text.length > 0);
}

/** The text a reader sees, with all markup removed. */
export const plainText = (src: string | undefined): string =>
  parseRich(src).map((r) => r.text).join('');

/** True when `src` contains anything the parser would treat as markup. */
export function hasMarkup(src: string | undefined): boolean {
  if (!src) return false;
  if (!/[\\*_~`[]/.test(src)) return false;
  const runs = parseRich(src);
  return runs.some((r) => r.bold || r.italic || r.underline || r.strike || r.code || r.href)
    || plainText(src) !== src;
}

/** Runs back to markup. Inverse of `parseRich` for anything it produced. */
export function serializeRuns(runs: RichRun[]): string {
  let out = '';
  for (const r of runs) {
    let body = r.code ? '`' + r.text.replace(/`/g, '\\`') + '`' : escapeRich(r.text);
    if (!r.code) {
      if (r.underline) body = '_' + body + '_';
      if (r.italic) body = '*' + body + '*';
      if (r.strike) body = '~~' + body + '~~';
      if (r.bold) body = '**' + body + '**';
    }
    if (r.href) body = '[' + body + '](' + r.href + ')';
    out += body;
  }
  return out;
}

/** Wrap `marker` around `sel` inside `src`, or unwrap it when already there. */
export function toggleMarkup(
  src: string, start: number, end: number, marker: string,
): { text: string; start: number; end: number } {
  const sel = src.slice(start, end);
  const before = src.slice(0, start);
  const after = src.slice(end);
  const n = marker.length;
  if (sel.startsWith(marker) && sel.endsWith(marker) && sel.length >= n * 2) {
    const inner = sel.slice(n, sel.length - n);
    return { text: before + inner + after, start, end: start + inner.length };
  }
  if (before.endsWith(marker) && after.startsWith(marker)) {
    return {
      text: before.slice(0, -n) + sel + after.slice(n),
      start: start - n,
      end: end - n,
    };
  }
  const body = sel || 'text';
  return { text: before + marker + body + marker + after, start: start + n, end: start + n + body.length };
}

/** Insert a `[label](url)` link over the selection. */
export function insertLink(
  src: string, start: number, end: number, url = 'https://',
): { text: string; start: number; end: number } {
  const label = src.slice(start, end) || 'link';
  const text = src.slice(0, start) + '[' + label + '](' + url + ')' + src.slice(end);
  const at = start + label.length + 3;
  return { text, start: at, end: at + url.length };
}

// ───────────────────────────────────────────────── metrics
/**
 * Mean advance, in em. Kept because a few callers still want one number for a
 * whole string; everything that decides a line break goes through
 * `measureRuns`, which uses the real per-character table in `interMetrics.ts`.
 */
export const CW_REGULAR = MEAN_REGULAR;
export const CW_BOLD = MEAN_BOLD;
export const CW_CODE = 0.6;

export function runAdvance(run: RichRun, baseBold: Weight): number {
  if (run.code || run.mono) return CW_CODE;
  return run.bold || faceWeight(baseBold) >= 600 ? CW_BOLD : CW_REGULAR;
}

/** True width of one run, in px. */
export function runWidth(run: RichRun, fontPx: number, baseBold: Weight, letterSpacing = 0): number {
  // a **bold** run is drawn at 700 or the base weight, whichever is heavier
  // (`labelGeometry`); anything else in the base weight
  const bold: Weight = run.bold ? Math.max(700, faceWeight(baseBold)) : baseBold;
  if (run.code || run.mono) return glyphCount(run.text) * (fontPx * CW_CODE + letterSpacing);
  return textWidth(run.text, fontPx, bold, letterSpacing);
}

/** Width in px of a line of runs. */
export function measureRuns(
  runs: RichRun[], fontPx: number, baseBold: Weight, letterSpacing = 0,
): number {
  let w = 0;
  for (const r of runs) w += runWidth(r, fontPx, baseBold, letterSpacing);
  return w;
}

/**
 * Split runs into word tokens, keeping each word's formatting.
 *
 * A run of whitespace that contains a newline is a HARD break: the wrapper
 * must start a new line there rather than treating it as an ordinary gap.
 * Attribute lists on an ERD entity, UML class members and any multi-line body
 * depend on this — without it `\n` was just more whitespace and the whole
 * block re-flowed into a greedy paragraph.
 */
export function tokenise(runs: RichRun[]): { run: RichRun; space: boolean; br: number }[] {
  const out: { run: RichRun; space: boolean; br: number }[] = [];
  let pendingBr = 0;
  for (const r of runs) {
    // a no-break space (U+00A0) is part of its word: never a break, never collapsed, so
    // indentation written as no-break spaces (code on a slide) survives the wrap
    const parts = r.text.split(/([^\S\u00A0]+)/).filter((p) => p !== '');
    for (const p of parts) {
      if (/^[^\S\u00A0]+$/.test(p)) {
        const nl = (p.match(/\n/g) ?? []).length;
        if (!out.length) { pendingBr += nl; continue; }
        const last = out[out.length - 1];
        if (nl) last.br += nl; else last.space = true;
      } else {
        out.push({ run: { ...r, text: p }, space: false, br: 0 });
        if (pendingBr) { pendingBr = 0; }
      }
    }
  }
  return out;
}

/**
 * Greedy word wrap over styled runs. Returns lines, each a run list with
 * adjacent same-format runs merged so the renderer emits few tspans.
 */
export function wrapRuns(
  runs: RichRun[], widthPx: number, fontPx: number, baseBold: Weight, letterSpacing = 0,
): RichRun[][] {
  const words = tokenise(runs);
  if (!words.length) return [];
  const lines: RichRun[][] = [];
  let line: RichRun[] = [];
  let w = 0;
  const limit = Math.max(fontPx * 2, widthPx);
  for (let i = 0; i < words.length; i++) {
    const { run, space, br } = words[i];
    const ww = measureRuns([run], fontPx, baseBold, letterSpacing);
    if (line.length && w + ww > limit) { lines.push(line); line = []; w = 0; }
    line.push(run);
    w += ww;
    if (br) {
      // hard newline — close this line (and emit any blank lines the author
      // actually typed) rather than letting the greedy wrap swallow it
      lines.push(line); line = []; w = 0;
      for (let k = 1; k < br; k++) lines.push([]);
      continue;
    }
    if (space && i < words.length - 1) {
      // the gap between words stays unformatted, so an underline or a link
      // colour never bleeds past the word it belongs to
      // (a monospaced label's gap is a monospace cell, like its words)
      const gap: RichRun = run.mono ? { text: ' ', mono: true } : { text: ' ' };
      line.push(gap);
      w += runWidth(gap, fontPx, baseBold, letterSpacing);
    }
  }
  if (line.length) lines.push(line);
  return lines.map(mergeRuns);
}

export function mergeRuns(runs: RichRun[]): RichRun[] {
  const out: RichRun[] = [];
  for (const r of runs) {
    const last = out[out.length - 1];
    if (last && sameMarks(last, r)) last.text += r.text;
    else out.push({ ...r });
  }
  return out;
}

/** `textCase` applied to a run list (rendering only — the source is untouched). */
export type TextCase = 'none' | 'upper' | 'lower' | 'title';

export function applyTextCase(runs: RichRun[], mode: TextCase | undefined): RichRun[] {
  if (!mode || mode === 'none') return runs;
  return runs.map((r) => ({
    ...r,
    text: mode === 'upper' ? r.text.toUpperCase()
      : mode === 'lower' ? r.text.toLowerCase()
      : r.text.replace(/\b\p{L}/gu, (c) => c.toUpperCase()),
  }));
}
