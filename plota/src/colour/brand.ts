/**
 * Brand palette import.
 *
 * The point of this is not to make a document use five hexes — that is a find
 * and replace. It is to turn five hexes into a *whole theme*: every one of the
 * sixty-odd node kinds, the eight connector kinds, the canvas ground, the grid
 * and the nine-colour accent series, all AA-checked and all dark-canvas safe.
 *
 * That is exactly what `style/themes.ts` already does, and it does it from
 * seven family mid-tones. So the import is a funnel, not a generator: parse
 * whatever was pasted, sort it into the seven families (`extract.ts`), fill the
 * gaps from a base theme, and hand the result to `buildTheme`. Everything the
 * built-in themes guarantee, an imported palette gets for free — including the
 * readability pass, which is why an unusable brand colour comes out adjusted
 * rather than unreadable.
 */
import type { Theme } from '../engine/types';
import { buildTheme, type ThemeSpec, type Family } from '../style/themes';
import { THEME } from '../engine/theme';
import { brandFamilies, familiesOfTheme, parseBrandPalette, paletteFromFamilies } from './extract';
import { luminance, isHex, mix, toHex, parseHex, hexToOklch, oklchToHex } from './space';

export interface BrandImport {
  theme: Theme;
  /** the colours that were understood, in the order they were found */
  colours: string[];
  /** which of the seven families the input actually claimed */
  claimed: string[];
  /** anything the user should know before committing */
  notes: string[];
}

/**
 * Build a theme from pasted brand colours.
 *
 * `base` supplies everything the palette does not — a two-colour brand gets a
 * complete theme, with the missing families taken from the reference theme
 * rather than invented, because a guessed danger red is worse than a familiar
 * one.
 */
export function importBrandPalette(text: string, base: Theme = THEME, name = 'Brand'): BrandImport | null {
  const colours = parseBrandPalette(text);
  if (!colours.length) return null;

  const fams = brandFamilies(colours, familiesOfTheme(base));
  const notes: string[] = [];

  // The page and the grid come from the palette's own neutral so an imported
  // theme does not sit on somebody else's white; a dark brand gets a dark
  // ground and the theme is built in dark mode, which flips the whole ramp.
  const darkest = colours.slice().sort((a, b) => luminance(a) - luminance(b))[0];
  const dark = luminance(darkest) < 0.06 && colours.every((c) => luminance(c) < 0.5);
  const paper = dark ? tone(darkest, 0.14) : '#FFFFFF';
  const canvasBg = dark ? tone(darkest, 0.10) : mix('#FFFFFF', fams.neutral, 0.03);
  const gridColor = dark ? tone(darkest, 0.20) : mix('#FFFFFF', fams.neutral, 0.14);

  if (dark) notes.push('Every colour given is dark, so the theme was built on a dark ground.');
  const missing = (['primary', 'info', 'success', 'warning', 'danger', 'accent2', 'neutral'] as Family[])
    .filter((f) => !fams.claimed.includes(f));
  if (missing.length) {
    notes.push(`No colour matched ${missing.join(', ')} — kept from ${base.name}.`);
  }

  const spec: ThemeSpec = {
    id: `brand-${signature(colours)}`,
    name,
    blurb: `Imported from ${colours.length} brand colour${colours.length === 1 ? '' : 's'}`,
    dark,
    canvasBg,
    gridColor,
    ink: dark ? '#E8EEF6' : pickInk(fams.neutral),
    inkOnDark: dark ? '#F2F6FB' : '#FFFFFF',
    families: {
      primary: fams.primary, info: fams.info, success: fams.success,
      warning: fams.warning, danger: fams.danger, accent2: fams.accent2,
      neutral: fams.neutral,
    },
    palette: paletteFromFamilies(fams, deepOf(fams.primary), brightOf(fams.info)),
  };

  return { theme: buildTheme(spec), colours, claimed: fams.claimed, notes: [...notes, `Page: ${paper}`] };
}

/** A very dark, low-chroma version of a hue — the theme's "deep" slot. */
const deepOf = (c: string): string => {
  const lch = hexToOklch(c);
  return lch ? oklchToHex({ L: 0.26, C: Math.min(0.07, lch.C), h: lch.h }) : '#0B1F3A';
};

/** A bright, high-chroma version — the theme's accent highlight. */
const brightOf = (c: string): string => {
  const lch = hexToOklch(c);
  return lch ? oklchToHex({ L: 0.84, C: Math.min(0.14, lch.C * 1.4 + 0.04), h: lch.h }) : '#5EDCF5';
};

const tone = (c: string, L: number): string => {
  const lch = hexToOklch(c);
  return lch ? oklchToHex({ L, C: Math.min(0.04, lch.C), h: lch.h }) : '#0D141F';
};

/** A near-black tinted by the brand's neutral, so body copy belongs to the brand. */
function pickInk(neutral: string): string {
  const lch = hexToOklch(neutral);
  return lch ? oklchToHex({ L: 0.24, C: Math.min(0.05, lch.C), h: lch.h }) : '#0B1F3A';
}

/** Stable id from the colours, so re-importing the same palette is idempotent. */
function signature(colours: string[]): string {
  let h = 0x811c9dc5;
  for (const c of colours) {
    for (let i = 0; i < c.length; i++) { h ^= c.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  }
  return h.toString(36).slice(0, 6);
}

/** Re-export so the panel has one import for the whole flow. */
export { parseBrandPalette };

/** Normalise anything a colour input hands back. */
export const cleanHex = (v: string): string | null => {
  if (!isHex(v)) return null;
  return toHex(parseHex(v) as [number, number, number]);
};
