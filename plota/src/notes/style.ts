/**
 * Notes and badges — colours per kind and the kind glyphs.
 *
 * Every colour is derived against the page it is drawn on (`theme.canvasBg`),
 * so a kind reads at WCAG AA on every theme and palette: the number on its
 * marker, the kind tag and the body text in the panel all at ≥ 4.5:1, the
 * marker itself and a leader line at ≥ 3:1 against the page (non-text).
 * `tests/notesBadges.test.mjs` checks it on every bundled theme.
 */
import type { NoteKind } from '../engine/types.ts';
import { contrast, luminance, mix, lightnessOf, withLightness, isHex } from '../colour/space.ts';

/** Base hue per kind, as drawn on a light page; a dark page lifts it. */
const BASE_LIGHT: Record<NoteKind, string> = {
  info: '#1D4ED8', warning: '#B45309', risk: '#B91C1C', security: '#6D28D9', cost: '#047857',
  sla: '#0E7490', owner: '#4338CA', version: '#475569', todo: '#A16207', decision: '#BE185D',
};
const BASE_DARK: Record<NoteKind, string> = {
  info: '#60A5FA', warning: '#FBBF24', risk: '#F87171', security: '#A78BFA', cost: '#34D399',
  sla: '#22D3EE', owner: '#818CF8', version: '#94A3B8', todo: '#FACC15', decision: '#F472B6',
};

export interface NoteInks {
  /** marker fill (and the badge pill's) */
  fill: string;
  /** the number / badge text on `fill` */
  onFill: string;
  /** kind tag and glyph in the panel */
  tag: string;
  /** leader line */
  leader: string;
}

export interface PanelInks {
  bg: string;
  border: string;
  title: string;
  body: string;
  muted: string;
  link: string;
  dark: boolean;
}

const AA = 4.5;

/** Step `ink`'s lightness away from `bg` until the pair reaches `min`. */
export function ensureContrast(ink: string, bg: string, min: number): string {
  if (!isHex(ink) || !isHex(bg)) return ink;
  if (contrast(ink, bg) >= min) return ink;
  const darker = luminance(bg) > 0.18;
  let L = lightnessOf(ink);
  for (let i = 0; i < 60; i++) {
    L = darker ? L - 0.02 : L + 0.02;
    if (L <= 0 || L >= 1) break;
    const c = withLightness(ink, L);
    if (contrast(c, bg) >= min) return c;
  }
  return darker ? '#000000' : '#FFFFFF';
}

const pageOf = (canvasBg: string | undefined): string => (isHex(canvasBg) ? canvasBg! : '#FFFFFF');
export const isDarkPage = (canvasBg: string | undefined): boolean => luminance(pageOf(canvasBg)) < 0.18;

const memo = new Map<string, NoteInks>();

/** The inks of one kind on one page. */
export function noteInks(kind: NoteKind, canvasBg: string | undefined): NoteInks {
  const page = pageOf(canvasBg);
  const key = `${kind}|${page}`;
  const hit = memo.get(key);
  if (hit) return hit;
  const dark = isDarkPage(page);
  const base = (dark ? BASE_DARK : BASE_LIGHT)[kind] ?? BASE_LIGHT.info;
  const panel = panelInks(page).bg;
  // the marker reads against the page first (non-text, 3:1), then its number against it (AA)
  const fill = ensureContrast(base, page, 3);
  const white = '#FFFFFF', ink = '#0B1220';
  let onFill = contrast(white, fill) >= contrast(ink, fill) ? white : ink;
  let f = fill;
  if (contrast(onFill, f) < AA) {
    // deepen (or lift) the fill until the number reads; it only moves further from the page
    f = ensureContrast(f, onFill, AA);
    onFill = contrast(white, f) >= contrast(ink, f) ? white : ink;
  }
  const out: NoteInks = {
    fill: f,
    onFill,
    tag: ensureContrast(base, panel, AA),
    leader: ensureContrast(mix(base, page, 0.15), page, 3),
  };
  memo.set(key, out);
  return out;
}

const panelMemo = new Map<string, PanelInks>();

/** The side-notes panel's own inks on a page. */
export function panelInks(canvasBg: string | undefined): PanelInks {
  const page = pageOf(canvasBg);
  const hit = panelMemo.get(page);
  if (hit) return hit;
  const dark = isDarkPage(page);
  const bg = dark ? mix(page, '#FFFFFF', 0.05) : mix(page, '#0F172A', 0.025);
  const out: PanelInks = {
    bg,
    border: dark ? mix(page, '#FFFFFF', 0.16) : mix(page, '#0F172A', 0.12),
    title: ensureContrast(dark ? '#F1F5F9' : '#0F172A', bg, AA),
    body: ensureContrast(dark ? '#CBD5E1' : '#334155', bg, AA),
    muted: ensureContrast(dark ? '#94A3B8' : '#5B6B7F', bg, AA),
    link: ensureContrast(dark ? '#7DD3FC' : '#1D4ED8', bg, AA),
    dark,
  };
  panelMemo.set(page, out);
  return out;
}

// ───────────────────────────────────────────── glyphs

/**
 * Glyphs on a 12 × 12 box, drawn as strokes (1.4 px) unless `fill` says so.
 * A note's `icon` names one of these, or is one or two characters drawn as text.
 */
export interface Glyph { d: string; fill?: boolean; dot?: [number, number] }
export const NOTE_GLYPHS: Record<string, Glyph> = {
  info: { d: 'M6 5.4V9 M6 1A5 5 0 1 1 5.99 1Z', dot: [6, 3.5] },
  warning: { d: 'M6 1.4L11 10.4H1Z M6 4.6V7.2', dot: [6, 8.8] },
  risk: { d: 'M7 0.8L2.4 6.8H5.8L4.8 11.2L9.6 4.8H6.2Z', fill: true },
  security: { d: 'M6 0.9L10.6 2.7V5.9C10.6 8.5 8.6 10.4 6 11.1C3.4 10.4 1.4 8.5 1.4 5.9V2.7Z' },
  cost: { d: 'M8.4 3.4C8 2.6 7.1 2.2 6 2.2C4.6 2.2 3.6 2.9 3.6 3.9C3.6 6.2 8.6 5.2 8.6 7.9C8.6 9 7.5 9.8 6 9.8C4.7 9.8 3.7 9.3 3.3 8.4 M6 0.8V11.2' },
  sla: { d: 'M6 1A5 5 0 1 1 5.99 1Z M6 3.2V6.1L8.1 7.4' },
  owner: { d: 'M6 1.6A2.3 2.3 0 1 1 5.99 1.6Z M1.8 11C1.8 8.4 3.7 7.1 6 7.1C8.3 7.1 10.2 8.4 10.2 11' },
  version: { d: 'M1.4 1.4H6.2L10.6 5.8L5.8 10.6L1.4 6.2Z', dot: [4, 4] },
  todo: { d: 'M2.9 1.4H9.1Q10.6 1.4 10.6 2.9V9.1Q10.6 10.6 9.1 10.6H2.9Q1.4 10.6 1.4 9.1V2.9Q1.4 1.4 2.9 1.4Z M3.7 6.1L5.3 7.7L8.4 4.3' },
  decision: { d: 'M6 0.9L11.1 6L6 11.1L0.9 6Z M4 6L5.4 7.3L8 4.7' },
  lock: { d: 'M2.4 5.4H9.6V10.8H2.4Z M3.9 5.4V3.6C3.9 2.3 4.8 1.4 6 1.4C7.2 1.4 8.1 2.3 8.1 3.6V5.4' },
  globe: { d: 'M6 1A5 5 0 1 1 5.99 1Z M1 6H11 M6 1C4.3 2.8 4.3 9.2 6 11 M6 1C7.7 2.8 7.7 9.2 6 11' },
  database: { d: 'M1.8 2.6C1.8 0.9 10.2 0.9 10.2 2.6V9.4C10.2 11.1 1.8 11.1 1.8 9.4Z M1.8 2.6C1.8 4.3 10.2 4.3 10.2 2.6 M1.8 6C1.8 7.7 10.2 7.7 10.2 6' },
  bolt: { d: 'M7 0.8L2.4 6.8H5.8L4.8 11.2L9.6 4.8H6.2Z', fill: true },
  link: { d: 'M5 7L7 5 M4.2 5.4L2.8 6.8C1.9 7.7 1.9 9.1 2.8 9.9C3.7 10.8 5.1 10.8 5.9 9.9L7.3 8.5 M7.8 6.6L9.2 5.2C10.1 4.3 10.1 2.9 9.2 2.1C8.3 1.2 6.9 1.2 6.1 2.1L4.7 3.5' },
  star: { d: 'M6 0.9L7.5 4.2L11.1 4.6L8.4 7L9.1 10.6L6 8.8L2.9 10.6L3.6 7L0.9 4.6L4.5 4.2Z', fill: true },
  check: { d: 'M2 6.4L4.7 9L10 3.2' },
  clock: { d: 'M6 1A5 5 0 1 1 5.99 1Z M6 3.2V6.1L8.1 7.4' },
  shield: { d: 'M6 0.9L10.6 2.7V5.9C10.6 8.5 8.6 10.4 6 11.1C3.4 10.4 1.4 8.5 1.4 5.9V2.7Z' },
  user: { d: 'M6 1.6A2.3 2.3 0 1 1 5.99 1.6Z M1.8 11C1.8 8.4 3.7 7.1 6 7.1C8.3 7.1 10.2 8.4 10.2 11' },
  tag: { d: 'M1.4 1.4H6.2L10.6 5.8L5.8 10.6L1.4 6.2Z', dot: [4, 4] },
  dollar: { d: 'M8.4 3.4C8 2.6 7.1 2.2 6 2.2C4.6 2.2 3.6 2.9 3.6 3.9C3.6 6.2 8.6 5.2 8.6 7.9C8.6 9 7.5 9.8 6 9.8C4.7 9.8 3.7 9.3 3.3 8.4 M6 0.8V11.2' },
};

/** The glyph a note draws: its `icon` when that names a glyph, else its kind's. */
export function glyphFor(kind: NoteKind, icon?: string): { glyph?: Glyph; text?: string } {
  if (icon) {
    const g = NOTE_GLYPHS[icon.toLowerCase()];
    if (g) return { glyph: g };
    const chars = [...icon.trim()].slice(0, 2).join('');
    if (chars) return { text: chars };
  }
  return { glyph: NOTE_GLYPHS[kind] ?? NOTE_GLYPHS.info };
}
