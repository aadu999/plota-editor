/**
 * Colour maths for the paint strip.
 *
 * Everything here is pure and browser-free so `tests/paintStrip.test.mjs` can
 * assert that the swatches a user sees really are *derived from the document
 * theme* rather than hard-coded: change `doc.theme.palette` and the strip
 * changes with it.
 *
 * The rules:
 *   • the **stroke** row is the theme palette, verbatim — those colours were
 *     chosen to be readable as outlines and label ink;
 *   • the **fill** row is the same palette mixed towards paper, because a
 *     saturated fill behind dark label text is unreadable. `FILL_TINT` is the
 *     mix; white leads the row because "white box" is the commonest fill of
 *     all.
 *
 * Every swatch also needs a *spoken* name — `menuitemradio` with only a colour
 * behind it is a button that reads as nothing. `colourName` turns a hex into
 * something a screen reader can say ("Mist blue", "Amber"), preferring an
 * exact match from the reference palette and falling back to hue/lightness.
 */

export type Rgb = [number, number, number];

export function hexToRgb(hex: string): Rgb | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1];
  const v = parseInt(h, 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

const clamp255 = (n: number): number => Math.max(0, Math.min(255, Math.round(n)));

export const rgbToHex = ([r, g, b]: Rgb): string =>
  '#' + [r, g, b].map((c) => clamp255(c).toString(16).padStart(2, '0')).join('').toUpperCase();

/** Normalise anything a colour input or a theme might hand us to `#RRGGBB`. */
export function normaliseHex(value: string | undefined): string {
  if (!value) return '';
  const rgb = hexToRgb(value);
  return rgb ? rgbToHex(rgb) : value.trim().toLowerCase();
}

/** Linear mix of two colours. `t = 0` is `a`, `t = 1` is `b`. */
export function mixHex(a: string, b: string, t: number): string {
  const x = hexToRgb(a);
  const y = hexToRgb(b);
  if (!x || !y) return a;
  const k = Math.max(0, Math.min(1, t));
  return rgbToHex([
    x[0] + (y[0] - x[0]) * k,
    x[1] + (y[1] - x[1]) * k,
    x[2] + (y[2] - x[2]) * k,
  ]);
}

/** How far a palette colour is mixed towards paper to become a fill. */
export const FILL_TINT = 0.82;

/** Relative luminance, 0 (black) → 1 (white). */
export function luminance(hex: string): number {
  const rgb = hexToRgb(hex);
  if (!rgb) return 0.5;
  return (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255;
}

export const isLight = (hex: string): boolean => luminance(hex) > 0.62;

function hue(hex: string): number {
  const rgb = hexToRgb(hex);
  if (!rgb) return 0;
  const [r, g, b] = rgb.map((c) => c / 255) as Rgb;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d === 0) return -1; // grey
  let h: number;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h *= 60;
  return h < 0 ? h + 360 : h;
}

function saturation(hex: string): number {
  const rgb = hexToRgb(hex);
  if (!rgb) return 0;
  const [r, g, b] = rgb.map((c) => c / 255) as Rgb;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max === 0) return 0;
  return (max - min) / max;
}

/** Names for the colours the reference theme actually ships. */
const KNOWN: Record<string, string> = {
  '#FFFFFF': 'White',
  '#000000': 'Black',
  '#0F4C81': 'Deep blue',
  '#0B1F3A': 'Navy',
  '#123A63': 'Ocean blue',
  '#0E4C6B': 'Petrol',
  '#0E7490': 'Teal',
  '#5EDCF5': 'Cyan',
  '#15803D': 'Green',
  '#B45309': 'Amber',
  '#B91C1C': 'Red',
  '#6D28D9': 'Violet',
  '#4B5C6E': 'Slate',
  '#456079': 'Steel',
};

const HUE_NAMES: { upTo: number; name: string }[] = [
  { upTo: 14, name: 'Red' },
  { upTo: 42, name: 'Orange' },
  { upTo: 66, name: 'Amber' },
  { upTo: 95, name: 'Lime' },
  { upTo: 155, name: 'Green' },
  { upTo: 185, name: 'Teal' },
  { upTo: 205, name: 'Cyan' },
  { upTo: 250, name: 'Blue' },
  { upTo: 285, name: 'Indigo' },
  { upTo: 320, name: 'Violet' },
  { upTo: 345, name: 'Pink' },
  { upTo: 361, name: 'Red' },
];

/** A speakable name for any colour. Never empty. */
export function colourName(hex: string): string {
  const norm = normaliseHex(hex);
  if (!norm) return 'Colour';
  if (norm === 'none' || norm === 'transparent') return 'No colour';
  const known = KNOWN[norm.toUpperCase()];
  if (known) return known;
  const h = hue(norm);
  const l = luminance(norm);
  const s = saturation(norm);
  if (h < 0 || s < 0.04) {
    if (l > 0.93) return 'White';
    if (l > 0.7) return 'Light grey';
    if (l > 0.4) return 'Grey';
    if (l > 0.12) return 'Dark grey';
    return 'Black';
  }
  const base = HUE_NAMES.find((r) => h < r.upTo)?.name ?? 'Blue';
  if (l > 0.86) return `Pale ${base.toLowerCase()}`;
  if (l > 0.66) return `Light ${base.toLowerCase()}`;
  if (l < 0.2) return `Deep ${base.toLowerCase()}`;
  return base;
}

export interface PaletteEntry { name: string; value: string }

/** Paper the fills are tinted towards — light canvases use white. */
const PAPER = '#FFFFFF';

interface ThemeLike { palette?: string[]; canvasBg?: string }

const dedupe = (list: PaletteEntry[]): PaletteEntry[] => {
  const seen = new Set<string>();
  return list.filter((e) => {
    const k = e.value.toUpperCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
};

/** How many colour cells the strip shows per row, before the two chips. */
export const STRIP_COLUMNS = 10;

/**
 * Fill swatches for a theme: white, then the palette tinted towards paper.
 * Capped at `STRIP_COLUMNS - 2` so the transparent and custom chips always fit
 * on the same visual row.
 */
export function fillPalette(theme: ThemeLike | undefined): PaletteEntry[] {
  const raw = (theme?.palette ?? []).filter((c) => typeof c === 'string' && hexToRgb(c));
  const tinted = raw.map((c) => ({ name: `${colourName(c)} tint`, value: mixHex(c, PAPER, FILL_TINT) }));
  return dedupe([{ name: 'White', value: PAPER }, ...tinted]).slice(0, STRIP_COLUMNS - 2);
}

/** Stroke swatches: the theme palette as authored. */
export function strokePalette(theme: ThemeLike | undefined): PaletteEntry[] {
  const raw = (theme?.palette ?? []).filter((c) => typeof c === 'string' && hexToRgb(c));
  return dedupe(raw.map((c) => ({ name: colourName(c), value: normaliseHex(c) }))).slice(0, STRIP_COLUMNS - 2);
}
