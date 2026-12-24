/**
 * Pure label/text utilities shared by the analyser, the outline parser, the
 * relabelling tools and `suggest.ts`. No model, no store, no DOM.
 */
import type { DNode } from '../engine/types';

export const norm = (s: string): string =>
  (s ?? '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

export const tokens = (s: string): string[] => norm(s).split(' ').filter(Boolean);

/** Dice coefficient over word tokens + character bigrams. 0..1, no model needed. */
export function lexicalSimilarity(a: string, b: string): number {
  const ta = new Set(tokens(a));
  const tb = new Set(tokens(b));
  if (!ta.size || !tb.size) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  const word = (2 * inter) / (ta.size + tb.size);

  const grams = (s: string): Set<string> => {
    const n = norm(s).replace(/ /g, '');
    const out = new Set<string>();
    for (let i = 0; i < n.length - 1; i++) out.add(n.slice(i, i + 2));
    return out;
  };
  const ga = grams(a);
  const gb = grams(b);
  let gi = 0;
  for (const g of ga) if (gb.has(g)) gi++;
  const char = ga.size && gb.size ? (2 * gi) / (ga.size + gb.size) : 0;

  return 0.6 * word + 0.4 * char;
}

/** Node label + body, collapsed to one line. */
export const labelOf = (n: DNode | undefined): string =>
  [n?.text ?? '', n?.body ?? ''].join(' ').replace(/\s+/g, ' ').trim();

export const shorten = (s: string, n = 28): string =>
  s.length <= n ? s : s.slice(0, n - 1).trimEnd() + '…';

const SMALL = new Set(['a', 'an', 'and', 'as', 'at', 'but', 'by', 'for', 'in', 'of', 'on', 'or', 'the', 'to', 'up', 'via', 'with']);

/** A name with a capital inside it is written that way on purpose: CloudFront, PostgreSQL, iPhone. */
const isName = (w: string): boolean => /[a-z][A-Z]|[A-Z]{2}[a-z]/.test(w);

/** "validate the CERTIFICATE" → "Validate the Certificate" (acronyms preserved). */
export function toTitleCase(s: string): string {
  const words = s.trim().split(/\s+/);
  return words
    .map((w, i) => {
      if (/^[A-Z0-9][A-Z0-9._-]*$/.test(w) && w.length <= 5 && /[A-Z]/.test(w)) return w;   // acronym
      if (isName(w)) return w;
      const lower = w.toLowerCase();
      if (i > 0 && i < words.length - 1 && SMALL.has(lower)) return lower;
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(' ');
}

/** "Validate The Certificate" → "Validate the certificate". */
export function toSentenceCase(s: string): string {
  const words = s.trim().split(/\s+/);
  return words
    .map((w, i) => {
      if (/^[A-Z0-9][A-Z0-9._-]*$/.test(w) && w.length <= 5 && /[A-Z]/.test(w)) return w;   // acronym
      if (isName(w)) return w;
      const lower = w.toLowerCase();
      return i === 0 ? lower.charAt(0).toUpperCase() + lower.slice(1) : lower;
    })
    .join(' ');
}

export type CaseStyle = 'title' | 'sentence' | 'upper' | 'lower' | 'mixed';

/** Classify a label's capitalisation so a whole diagram can be made consistent. */
export function caseStyleOf(s: string): CaseStyle {
  const t = s.trim();
  if (!t) return 'mixed';
  const letters = t.replace(/[^A-Za-z]/g, '');
  if (!letters) return 'mixed';
  if (letters === letters.toUpperCase()) return 'upper';
  if (letters === letters.toLowerCase()) return 'lower';
  const words = t.split(/\s+/).filter((w) => /[A-Za-z]/.test(w));
  const significant = words.filter((w, i) => i === 0 || !SMALL.has(w.toLowerCase()));
  const capped = significant.filter((w) => /^[A-Z]/.test(w)).length;
  if (capped === significant.length && significant.length > 1) return 'title';
  if (/^[A-Z]/.test(t) && capped <= 1) return 'sentence';
  return 'mixed';
}

export const applyCase = (s: string, style: CaseStyle): string => {
  switch (style) {
    case 'title': return toTitleCase(s);
    case 'sentence': return toSentenceCase(s);
    case 'upper': return s.toUpperCase();
    case 'lower': return s.toLowerCase();
    default: return s;
  }
};

/** Strip a trailing full stop / semicolon (but never a question mark). */
export const stripTrailingPunctuation = (s: string): string => s.replace(/\s*[.;,]+\s*$/, '');

/**
 * Shorten a label to at most `max` words without losing its head: drops
 * articles and filler first, then truncates.
 */
export function shortenLabel(s: string, maxWords = 5): string {
  const words = stripTrailingPunctuation(s.trim()).split(/\s+/);
  if (words.length <= maxWords) return words.join(' ');
  const filler = new Set(['the', 'a', 'an', 'that', 'which', 'then', 'this', 'all', 'any', 'and']);
  const kept = words.filter((w, i) => i === 0 || !filler.has(w.toLowerCase()));
  return kept.slice(0, maxWords).join(' ');
}

/** Rough width of a label in px at a given font size — good enough for fit checks. */
export const textWidth = (s: string, fontSize = 15.5): number => s.length * fontSize * 0.52;

// ───────────────────────────────────────────────── colour
/** '#rgb' / '#rrggbb' / 'rgb(...)' → [r,g,b] 0..255, or null. */
export function parseColor(c: string | undefined): [number, number, number] | null {
  if (!c) return null;
  const s = c.trim().toLowerCase();
  if (s === 'none' || s === 'transparent') return null;
  let m = /^#([0-9a-f]{3})$/.exec(s);
  if (m) return [parseInt(m[1][0] + m[1][0], 16), parseInt(m[1][1] + m[1][1], 16), parseInt(m[1][2] + m[1][2], 16)];
  m = /^#([0-9a-f]{6})$/.exec(s);
  if (m) return [parseInt(m[1].slice(0, 2), 16), parseInt(m[1].slice(2, 4), 16), parseInt(m[1].slice(4, 6), 16)];
  m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/.exec(s);
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3])];
  const named: Record<string, [number, number, number]> = {
    white: [255, 255, 255], black: [0, 0, 0], red: [255, 0, 0], green: [0, 128, 0], blue: [0, 0, 255],
  };
  return named[s] ?? null;
}

const channel = (v: number): number => {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

export function luminance(rgb: [number, number, number]): number {
  return 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);
}

/** WCAG contrast ratio, 1..21. Returns null when either colour is unreadable. */
export function contrastRatio(a: string | undefined, b: string | undefined): number | null {
  const ca = parseColor(a);
  const cb = parseColor(b);
  if (!ca || !cb) return null;
  const la = luminance(ca);
  const lb = luminance(cb);
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

/** Whichever of near-black / near-white reads better on `bg`. */
export function readableTextColor(bg: string | undefined): string {
  const dark = contrastRatio('#0B1F3A', bg) ?? 0;
  const light = contrastRatio('#FFFFFF', bg) ?? 0;
  return light > dark ? '#FFFFFF' : '#0B1F3A';
}
