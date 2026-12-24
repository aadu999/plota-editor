/**
 * Built-in themes.
 *
 * A theme in this app is not an accent colour: it is a value for *every* key
 * the renderer can ask for — around sixty node kinds, eight connector kinds,
 * the canvas ground, the grid and the nine-colour accent series that planes,
 * lanes and conditional formatting draw from. A theme that is missing a key
 * renders a hole, so no theme here is written out by hand. Each one is derived
 * from the reference theme by `buildTheme`, which cannot produce a partial
 * result.
 *
 * `buildTheme` is a *semantic* recolour, not a hue rotation. Every colour in
 * the reference theme is classified twice — by hue family (primary, info,
 * success, warning, danger, accent2, neutral) and by tone (paper → ink) — and
 * the theme supplies one mid colour per family from which the whole tonal ramp
 * is generated. So "the amber a decision node is outlined in" and "the amber a
 * retry connector is drawn in" stay the same colour as each other in every
 * theme, and a tint stays a tint.
 *
 * Two properties are enforced structurally rather than hoped for, and both are
 * asserted in `tests/themes.test.mjs`:
 *
 * - **Readability.** After the recolour, every text-bearing shape kind is run
 *   through `harmonise`, which swaps in the theme's ink or its paper if the
 *   label or the body copy would land under WCAG AA (4.5:1) on its own fill.
 * - **Dark-canvas safety.** The view-level dark canvas
 *   (`src/view/darkCanvas.ts`) dims fills lighter than L 0.72 and lifts text
 *   darker than L 0.5. A fill between those two thresholds would keep its
 *   bright daylight colour while its dark label was flipped to white — so the
 *   ramp never produces a fill in that band. Light fills stay light enough to
 *   be dimmed; strong fills stay dark enough to be left alone.
 */
import type { Doc, EdgeStyle, NodeStyle, Theme } from '../engine/types';
import { THEME } from '../engine/theme';
import { applySemanticEdges, semanticEdgesOn } from '../engine/semanticEdges.ts';
import {
  STENCIL_TITLE_KINDS, STENCIL_TITLE_WEIGHT, TECHNICAL_ID, TECHNICAL_THEME, firm, frameCapsOf, presetOf, remapFrameHues, remapSectionHues, setFrameCaps, technicalise, type StylePreset,
} from '../engine/themeTechnical';
import { useEditor } from '../engine/store';
import { listNamedStyles } from './namedStyles';

// ───────────────────────────────────────────────── colour maths
export interface HSL { h: number; s: number; l: number }

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

export function hexToRgb(c: string): [number, number, number] | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec((c ?? '').trim());
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].split('').map((x) => x + x).join('') : m[1];
  const v = parseInt(h, 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

const hex2 = (n: number): string => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');
export const rgbToHex = (r: number, g: number, b: number): string => `#${hex2(r)}${hex2(g)}${hex2(b)}`.toUpperCase();

export function rgbToHsl(r: number, g: number, b: number): HSL {
  const rn = r / 255, gn = g / 255, bn = b / 255;
  const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0));
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return { h: h * 60, s, l };
}

export function hslToHex({ h, s, l }: HSL): string {
  const hh = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
  const m = l - c / 2;
  const seg = Math.floor(hh / 60) % 6;
  const [r, g, b] = [
    [c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x],
  ][seg];
  return rgbToHex((r + m) * 255, (g + m) * 255, (b + m) * 255);
}

export const hexToHsl = (c: string): HSL | null => {
  const rgb = hexToRgb(c);
  return rgb ? rgbToHsl(...rgb) : null;
};

/** WCAG relative luminance. */
export function relativeLuminance(c: string): number {
  const rgb = hexToRgb(c);
  if (!rgb) return 0;
  const [r, g, b] = rgb.map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio between two opaque colours, 1…21. */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a), lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** WCAG AA for body text. */
export const AA = 4.5;

// ───────────────────────────────────────────────── classification
export type Family = 'primary' | 'info' | 'success' | 'warning' | 'danger' | 'accent2' | 'neutral';
export type Tone = 'paper' | 'tint0' | 'tint1' | 'tint2' | 'mid' | 'deep' | 'ink';
export type Role = 'fill' | 'stroke' | 'text';

/** Which colour family a reference colour belongs to. */
export function familyOf(hsl: HSL): Family {
  if (hsl.s < 0.16) return 'neutral';
  const h = ((hsl.h % 360) + 360) % 360;
  if (h < 20 || h >= 330) return 'danger';
  if (h < 70) return 'warning';
  if (h < 160) return 'success';
  if (h < 200) return 'info';
  if (h < 258) return 'primary';
  return 'accent2';
}

/** How light a reference colour is, in the seven steps the ramp defines. */
export function toneOf(hsl: HSL): Tone {
  if (hsl.l >= 0.98) return 'paper';
  if (hsl.l >= 0.93) return 'tint0';
  if (hsl.l >= 0.82) return 'tint1';
  if (hsl.l >= 0.55) return 'tint2';
  if (hsl.l >= 0.33) return 'mid';
  if (hsl.l >= 0.20) return 'deep';
  return 'ink';
}

// ───────────────────────────────────────────────── the spec a theme provides
export interface ThemeSpec {
  id: string;
  name: string;
  /** one line for the picker */
  blurb: string;
  /** true for themes built on a dark ground */
  dark?: boolean;
  canvasBg: string;
  gridColor: string;
  /** the ink that reads on the theme's light surfaces */
  ink: string;
  /** the ink that reads on the theme's saturated / dark surfaces */
  inkOnDark: string;
  /** one saturated mid colour per family — the whole ramp comes from these */
  families: Record<Family, string>;
  /** the accent series planes, lanes and conditional formatting draw from */
  palette: string[];
}

/**
 * The tonal ramp for one family.
 *
 * Lightness targets are fixed by the theme, not by the source colour, which is
 * what keeps a tint a tint. The `mid` and `deep` clamps are the dark-canvas
 * guarantee: a fill is never left between L 0.5 and L 0.72.
 */
function ramp(mid: string, tone: Tone, role: Role, dark: boolean, neutralHue: number): string {
  const base = hexToHsl(mid) ?? { h: neutralHue, s: 0.5, l: 0.4 };
  const h = base.h;
  const sat = (lo: number, hi: number): number => clamp(base.s, lo, hi);

  if (!dark) {
    switch (tone) {
      case 'paper': return hslToHex({ h, s: sat(0.02, 0.30), l: 0.985 });
      case 'tint0': return hslToHex({ h, s: sat(0.30, 0.90), l: 0.940 });
      case 'tint1': return hslToHex({ h, s: sat(0.26, 0.72), l: 0.870 });
      case 'tint2': return hslToHex({ h, s: sat(0.24, 0.62), l: 0.760 });
      case 'mid': return hslToHex({ h, s: sat(0.45, 1.00), l: clamp(base.l, 0.32, 0.46) });
      case 'deep': return hslToHex({ h, s: sat(0.45, 1.00), l: clamp(base.l * 0.78, 0.22, 0.34) });
      default: return hslToHex({ h, s: sat(0.30, 0.80), l: 0.15 });
    }
  }

  // Dark ground. A light source colour means "surface" when it is a fill and
  // "ink" when it is text, so the role has to be honoured here.
  if (role === 'text') {
    switch (tone) {
      case 'paper': return hslToHex({ h, s: sat(0.04, 0.18), l: 0.96 });
      case 'tint0': return hslToHex({ h, s: sat(0.08, 0.28), l: 0.92 });
      case 'tint1': return hslToHex({ h, s: sat(0.10, 0.32), l: 0.86 });
      case 'tint2': return hslToHex({ h, s: sat(0.20, 0.50), l: 0.76 });
      case 'mid': return hslToHex({ h, s: sat(0.55, 1.00), l: 0.66 });
      default: return hslToHex({ h, s: sat(0.08, 0.30), l: 0.91 });
    }
  }
  if (role === 'stroke') {
    switch (tone) {
      case 'paper': case 'tint0': return hslToHex({ h, s: sat(0.10, 0.30), l: 0.26 });
      case 'tint1': return hslToHex({ h, s: sat(0.12, 0.34), l: 0.30 });
      case 'tint2': return hslToHex({ h, s: sat(0.20, 0.45), l: 0.38 });
      case 'mid': return hslToHex({ h, s: sat(0.55, 1.00), l: 0.58 });
      case 'deep': return hslToHex({ h, s: sat(0.55, 1.00), l: 0.55 });
      default: return hslToHex({ h, s: sat(0.40, 0.90), l: 0.48 });
    }
  }
  switch (tone) {
    case 'paper': return hslToHex({ h, s: sat(0.10, 0.26), l: 0.105 });
    case 'tint0': return hslToHex({ h, s: sat(0.12, 0.30), l: 0.145 });
    case 'tint1': return hslToHex({ h, s: sat(0.14, 0.34), l: 0.190 });
    case 'tint2': return hslToHex({ h, s: sat(0.18, 0.40), l: 0.280 });
    // 0.30 is the ceiling, not a taste: a saturated fill lighter than this
    // leaves white under 4.5:1 on it, and the theme is then forced to put dark
    // ink on a fill the dark canvas will not dim — the one pair the dark
    // canvas breaks. Verified in tests/themes.test.mjs.
    case 'mid': return hslToHex({ h, s: sat(0.45, 0.95), l: 0.300 });
    case 'deep': return hslToHex({ h, s: sat(0.45, 0.95), l: 0.280 });
    default: return hslToHex({ h, s: sat(0.45, 0.95), l: 0.240 });
  }
}

/** The shape kinds whose labels a reader actually has to read. */
export const TEXT_KINDS = [
  'process', 'card', 'rect', 'start', 'end', 'stop', 'decision', 'gate', 'data', 'store',
  'database', 'document', 'note', 'actor', 'lane', 'plane', 'group', 'component', 'queue',
  'cloud', 'ellipse', 'triangle',
];

/**
 * The two thresholds `src/view/darkCanvas.ts` remaps at. A fill at or above
 * SURFACE_MIN_L is dimmed to a dark surface; ink at or below INK_MAX_L is
 * lifted to a light one. Both must move, or neither.
 */
const DARK_SURFACE_MIN_L = 0.72;
const DARK_INK_MAX_L = 0.5;

/**
 * True when the dark canvas would move this ink and this fill together.
 *
 * Dark ink on a *dark* fill is the failure this catches: the fill is left
 * alone (it is already dark) while the ink is lifted to near-white, so a pair
 * that cleared AA in daylight ends up as pale text on a mid-tone ground.
 */
function darkCanvasConsistent(fg: string, bg: string): boolean {
  const ink = hexToHsl(fg);
  const surface = hexToHsl(bg);
  if (!ink || !surface) return true;
  return (ink.l <= DARK_INK_MAX_L) === (surface.l >= DARK_SURFACE_MIN_L);
}

/**
 * Pick an ink that reads on `bg`, preferring `want`.
 *
 * Two tests, in order: WCAG AA on the fill, and dark-canvas consistency. A
 * colour that passes AA but not the second test is still replaced — it would
 * be readable in daylight and unreadable the instant the user hits Alt+D.
 * Only if nothing satisfies both does the highest-contrast AA candidate win.
 */
function readable(want: string | undefined, bg: string, ink: string, paper: string): string | undefined {
  if (!want || want === 'none' || !hexToRgb(bg)) return want;
  const byContrast = (a: string, b: string): number => contrastRatio(b, bg) - contrastRatio(a, bg);
  const legible = [want, ink, paper, '#000000', '#FFFFFF']
    .filter((c) => c && c !== 'none' && contrastRatio(c, bg) >= AA);
  if (!legible.length) {
    // nothing reads at all: take the better of plain black and plain white
    return contrastRatio('#000000', bg) >= contrastRatio('#FFFFFF', bg) ? '#000000' : '#FFFFFF';
  }
  const safe = legible.filter((c) => darkCanvasConsistent(c, bg));
  const pool = safe.length ? safe : legible;
  return pool.includes(want) ? want : pool.sort(byContrast)[0];
}

/** Build a complete theme from a spec. Never returns a partial result. */
export function buildTheme(spec: ThemeSpec): Theme {
  const dark = !!spec.dark;
  const neutralHue = hexToHsl(spec.families.neutral)?.h ?? 210;

  const convert = (c: string | undefined, role: Role): string | undefined => {
    if (!c || c === 'none' || c === 'transparent') return c;
    const hsl = hexToHsl(c);
    if (!hsl) return c;                       // gradients, url(), named colours
    return ramp(spec.families[familyOf(hsl)], toneOf(hsl), role, dark, neutralHue);
  };

  const node: Record<string, NodeStyle> = {};
  for (const [k, s] of Object.entries(THEME.node)) {
    node[k] = {
      ...s,
      fill: convert(s.fill, 'fill'),
      stroke: convert(s.stroke, 'stroke'),
      color: convert(s.color, 'text'),
      bodyColor: convert(s.bodyColor, 'text'),
    };
  }
  const edge: Record<string, EdgeStyle> = {};
  for (const [k, s] of Object.entries(THEME.edge)) {
    edge[k] = { ...s, stroke: convert(s.stroke, 'stroke'), color: convert(s.color, 'text') };
  }

  // Readability pass: every kind that carries words, on the ground they are
  // drawn on — its own fill, or the canvas when it has none. The ramp maps
  // the reference body ink to the palette's mid tone, which in the brighter
  // palettes is under AA (3.3:1 for flowchart body lines and free text in
  // Emerald Tide); this is where that is caught. Figure-kit kinds paint their
  // own inks, and a mark drawn in its text colour (a junction dot) has none.
  for (const [k, s] of Object.entries(node)) {
    if (k.startsWith('fig') || (s.color && s.color === s.fill)) continue;
    const ground = s.fill && hexToRgb(s.fill) ? s.fill : spec.canvasBg;
    s.color = readable(s.color, ground, spec.ink, spec.inkOnDark);
    s.bodyColor = readable(s.bodyColor, ground, spec.ink, spec.inkOnDark);
  }
  // Connectors: a caption reads at AA on the canvas, and the faint `thin` and
  // `async` lines — the pale tint in these palettes, 1.4–2.2:1 — still clear
  // the 3:1 a graphic needs (WCAG 1.4.11), moved toward the default line.
  for (const [k, s] of Object.entries(edge)) {
    if (s.color && s.color !== 'none') s.color = readable(s.color, spec.canvasBg, spec.ink, spec.inkOnDark);
    if (k === 'thin' || k === 'async') s.stroke = firm(s.stroke, edge.default?.stroke, spec.canvasBg, 3);
  }

  return {
    id: spec.id,
    name: spec.name,
    canvasBg: spec.canvasBg,
    gridColor: spec.gridColor,
    palette: [...spec.palette],
    node,
    edge,
  };
}

// ───────────────────────────────────────────────── the vibrant set
/**
 * Five themes a general user would actually pick, and the reasoning behind
 * each: one warm, one aquatic, one electric, one botanical, one dark. Each
 * names seven families, so each is a whole palette and not a tinted accent.
 */
export const THEME_SPECS: ThemeSpec[] = [
  {
    id: 'citrus-pop',
    name: 'Citrus Pop',
    blurb: 'Warm cream ground, tangerine and lime — bright without shouting',
    canvasBg: '#FFFAF2',
    gridColor: '#F4E3CE',
    ink: '#3D1A05',
    inkOnDark: '#FFF7ED',
    families: {
      primary: '#DD4B0B',   // tangerine
      info: '#0E7490',      // deep teal, the cool counterweight
      success: '#4D7C0F',   // lime
      warning: '#A16207',   // mustard
      danger: '#BE123C',    // rose
      accent2: '#A21CAF',   // fuchsia
      neutral: '#57534E',   // warm stone
    },
    palette: ['#DD4B0B', '#A16207', '#4D7C0F', '#0E7490', '#A21CAF', '#BE123C', '#57534E', '#7C2D12', '#F59E0B'],
  },
  {
    id: 'coral-reef',
    name: 'Coral Reef',
    blurb: 'Aqua and coral on a pale lagoon ground',
    canvasBg: '#F3FCFD',
    gridColor: '#D3EEF3',
    ink: '#06333F',
    inkOnDark: '#ECFEFF',
    families: {
      primary: '#0E7490',   // lagoon
      info: '#0D9488',      // teal
      success: '#047857',   // sea green
      warning: '#C2410C',   // coral
      danger: '#BE123C',    // deep coral red
      accent2: '#7E22CE',   // urchin purple
      neutral: '#475569',   // slate
    },
    palette: ['#0E7490', '#0D9488', '#047857', '#C2410C', '#BE123C', '#7E22CE', '#475569', '#0F172A', '#22D3EE'],
  },
  {
    id: 'ultraviolet',
    name: 'Ultraviolet',
    blurb: 'Electric violet and magenta on cool white',
    canvasBg: '#FBF8FF',
    gridColor: '#E7DEFA',
    ink: '#2A0B5E',
    inkOnDark: '#F5F3FF',
    families: {
      primary: '#6D28D9',   // violet
      info: '#0369A1',      // electric blue
      success: '#0F766E',   // jade
      warning: '#B45309',   // amber
      danger: '#BE185D',    // magenta
      accent2: '#A21CAF',   // fuchsia
      neutral: '#4B4A63',   // cool grey
    },
    palette: ['#6D28D9', '#A21CAF', '#BE185D', '#0369A1', '#0F766E', '#B45309', '#4B4A63', '#2A0B5E', '#8B5CF6'],
  },
  {
    id: 'emerald-tide',
    name: 'Emerald Tide',
    blurb: 'Emerald, jade and lime with a mint ground',
    canvasBg: '#F4FDF8',
    gridColor: '#D2F0E1',
    ink: '#053024',
    inkOnDark: '#ECFDF5',
    families: {
      primary: '#047857',   // emerald
      info: '#0E7490',      // deep aqua
      success: '#4D7C0F',   // lime
      warning: '#A16207',   // ochre
      danger: '#B91C1C',    // brick
      accent2: '#6D28D9',   // iris
      neutral: '#41544C',   // green-grey
    },
    palette: ['#047857', '#4D7C0F', '#0E7490', '#A16207', '#B91C1C', '#6D28D9', '#41544C', '#053024', '#34D399'],
  },
  {
    id: 'neon-noir',
    name: 'Neon Noir',
    blurb: 'Cyan, lime and magenta on near-black — for screens and slides',
    dark: true,
    canvasBg: '#0A0A14',
    gridColor: '#1C1C33',
    ink: '#0A0A14',
    inkOnDark: '#EAEDFB',
    families: {
      primary: '#22D3EE',   // neon cyan
      info: '#38BDF8',      // sky
      success: '#4ADE80',   // neon lime
      warning: '#FBBF24',   // amber
      danger: '#FB7185',    // hot rose
      accent2: '#E879F9',   // magenta
      neutral: '#94A3B8',   // cool grey
    },
    palette: ['#22D3EE', '#E879F9', '#4ADE80', '#FBBF24', '#FB7185', '#38BDF8', '#94A3B8', '#EAEDFB', '#A78BFA'],
  },
];

/** One-line descriptions, for the picker. */
export const THEME_BLURBS: Record<string, string> = Object.fromEntries(
  THEME_SPECS.map((s) => [s.id, s.blurb]),
);

export const VIBRANT_THEMES: Theme[] = THEME_SPECS.map(buildTheme);

// ───────────────────────────────────────────────── the original three
/** Whole-theme recolour by a plain per-colour function. */
function mapTheme(base: Theme, id: string, name: string, bg: string, grid: string,
                  palette: string[], fn: (c: string | undefined, role: Role) => string | undefined): Theme {
  const node: Record<string, NodeStyle> = {};
  for (const [k, s] of Object.entries(base.node)) {
    node[k] = {
      ...s,
      fill: fn(s.fill, 'fill'),
      stroke: fn(s.stroke, 'stroke'),
      color: fn(s.color, 'text'),
      bodyColor: fn(s.bodyColor, 'text'),
    };
  }
  const edge: Record<string, EdgeStyle> = {};
  for (const [k, s] of Object.entries(base.edge)) {
    edge[k] = { ...s, stroke: fn(s.stroke, 'stroke'), color: fn(s.color, 'text') };
  }
  return { id, name, canvasBg: bg, gridColor: grid, palette, node, edge };
}

const luma = (c: string): number => hexToHsl(c)?.l ?? 0.5;

const greyOf = (c: string): string => {
  if (!c || c === 'none') return c;
  const rgb = hexToRgb(c);
  if (!rgb) return c;
  const g = Math.round(clamp((0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255, 0, 1) * 255);
  return rgbToHex(g, g, g);
};

/** Ink-on-paper: pure black outlines and text, white fills, no shadows. */
export const HIGH_CONTRAST: Theme = (() => {
  const t = mapTheme(THEME, 'high-contrast', 'High contrast', '#FFFFFF', '#D0D0D0',
    ['#000000', '#003C82', '#7A0000', '#00504B', '#4B0082', '#5A4600', '#333333', '#000000', '#0060A8'],
    (c, role) => {
      if (!c || c === 'none') return c;
      if (role === 'fill') return luma(c) > 0.55 ? '#FFFFFF' : '#000000';
      return '#000000';
    });
  for (const s of Object.values(t.node)) {
    s.shadow = false;
    s.strokeWidth = Math.max(2, s.strokeWidth ?? 1.6);
    if (s.fill === '#000000') { s.color = '#FFFFFF'; s.bodyColor = '#FFFFFF'; }
  }
  for (const s of Object.values(t.edge)) s.strokeWidth = Math.max(2.2, s.strokeWidth ?? 2);
  return t;
})();

/** Neutral greyscale — print-safe, keeps the tonal hierarchy. */
export const GREYSCALE: Theme = mapTheme(
  THEME, 'greyscale', 'Neutral grey', '#FAFAFA', '#E8E8E8',
  ['#2E2E2E', '#4A4A4A', '#666666', '#8A8A8A', '#A8A8A8', '#C4C4C4', '#5A5A5A', '#1A1A1A', '#DADADA'],
  (c) => (c && c !== 'none' ? greyOf(c) : c),
);

/** Cool dark surface for presentations. */
export const MIDNIGHT: Theme = (() => {
  const t = mapTheme(THEME, 'midnight', 'Midnight', '#0C1420', '#1B2635',
    ['#5EDCF5', '#7FB2E5', '#6EE7A8', '#F5C065', '#F58F8F', '#B79BF0', '#9AA9B8', '#E6EDF5', '#5EDCF5'],
    (c, role) => {
      if (!c || c === 'none') return c;
      const l = luma(c);
      if (role === 'fill') return l > 0.8 ? '#16202E' : l > 0.4 ? '#1C2A3B' : '#111B27';
      if (role === 'text') return l < 0.5 ? '#E6EDF5' : '#AFC2D6';
      return l < 0.4 ? '#4E6C8C' : '#5A7A9C';
    });
  for (const s of Object.values(t.node)) s.shadow = false;
  return t;
})();

export const BUILT_IN_THEMES: Theme[] = [THEME, ...VIBRANT_THEMES, HIGH_CONTRAST, GREYSCALE, MIDNIGHT];

export const themeById = (id: string): Theme | undefined =>
  BUILT_IN_THEMES.find((t) => t.id === id);

// ───────────────────────────────────────────────── style presets (M15)
/**
 * The two style presets, for the picker. Every palette above is written in
 * Classic structure; Technical is `technicalise` over it
 * (`engine/themeTechnical.ts`), so palette and preset are chosen separately.
 */
export const STYLE_PRESETS: { id: StylePreset; name: string; blurb: string }[] = [
  { id: 'technical', name: 'Technical',
    blurb: 'Hairline lines, 13 px medium type, no shadows, small upper-case frame titles — calm, for dense diagrams' },
  { id: 'classic', name: 'Classic',
    blurb: 'Heavier lines, 15.5 px bold type and shadows — the original look' },
];

/** Which built-in palette a theme is drawn from (the Technical reference is the reference palette). */
export const paletteIdOf = (t: Theme): string => (t.id === TECHNICAL_ID ? THEME.id : t.id);

/** The structural properties a style preset owns; everything else is colour. */
const NODE_STRUCTURE = ['strokeWidth', 'radius', 'shadow', 'fontSize', 'fontWeight', 'bodySize',
  'letterSpacing', 'textCase'] as const;
const EDGE_STRUCTURE = ['strokeWidth', 'fontSize', 'fontWeight'] as const;

const sameStyle = (a: object | undefined, b: object | undefined): boolean =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

function restructure<T extends object>(from: T, ref: T | undefined, keys: readonly string[]): T {
  const out = { ...from } as Record<string, unknown>;
  const r = (ref ?? {}) as Record<string, unknown>;
  for (const k of keys) {
    if (r[k] === undefined) delete out[k];
    else out[k] = r[k];
  }
  return out as T;
}

/**
 * `theme` redrawn in another style preset, keeping its palette.
 *
 * Per style key: a key still exactly as the preset drew it is swapped for the
 * other preset's value — so Technical → Classic on an untouched reference
 * theme gives back `THEME` itself, byte for byte. A key the user changed keeps
 * their colours and only has its structure (weights, sizes, radius, shadow,
 * frame-title case) moved across.
 */
export function withPreset(theme: Theme, to: StylePreset): Theme {
  if (presetOf(theme) === to) return theme;
  // the small-capitals frame-title option is the user's, not the preset's:
  // it survives the switch
  const out = presetSwap(frameCapsOf(theme) ? setFrameCaps(theme, false) : theme, to);
  return frameCapsOf(theme) ? setFrameCaps(out, true) : out;
}

function presetSwap(theme: Theme, to: StylePreset): Theme {
  const base = themeById(paletteIdOf(theme));
  if (to === 'technical') {
    const classicView = base ?? theme;
    const tech = technicalise(classicView);
    const ownTech = technicalise(theme);
    const node: Record<string, NodeStyle> = {};
    for (const [k, s] of Object.entries(theme.node)) {
      node[k] = base && sameStyle(s, base.node[k]) ? tech.node[k] : ownTech.node[k];
    }
    // the stencil name bands Technical titles at 600 (`technicalise`)
    for (const k of STENCIL_TITLE_KINDS) {
      if (!node[k] && node.process) node[k] = { ...node.process, fontWeight: STENCIL_TITLE_WEIGHT };
    }
    const edge: Record<string, EdgeStyle> = {};
    for (const [k, s] of Object.entries(theme.edge)) {
      edge[k] = base && sameStyle(s, base.edge[k]) ? tech.edge[k] : ownTech.edge[k];
    }
    const ref = theme.id === THEME.id;
    return {
      ...theme, node, edge, palette: [...theme.palette], preset: 'technical',
      id: ref ? TECHNICAL_ID : theme.id, name: ref ? TECHNICAL_THEME.name : theme.name,
    };
  }
  const ref = base ?? THEME;
  const tech = base ? technicalise(base) : undefined;
  const node: Record<string, NodeStyle> = {};
  for (const [k, s] of Object.entries(theme.node)) {
    // a Technical-only stencil title entry goes: Classic draws them as `process`
    if ((STENCIL_TITLE_KINDS as readonly string[]).includes(k) && !ref.node[k] && !THEME.node[k]) continue;
    node[k] = base && tech && sameStyle(s, tech.node[k]) && base.node[k]
      ? base.node[k] : restructure(s, ref.node[k] ?? THEME.node[k], NODE_STRUCTURE);
  }
  const edge: Record<string, EdgeStyle> = {};
  for (const [k, s] of Object.entries(theme.edge)) {
    edge[k] = base && tech && sameStyle(s, tech.edge[k]) && base.edge[k]
      ? base.edge[k] : restructure(s, ref.edge[k] ?? THEME.edge[k], EDGE_STRUCTURE);
  }
  const { preset: _drop, ...rest } = theme;
  void _drop;
  const wasRef = theme.id === TECHNICAL_ID;
  return {
    ...rest, node, edge, palette: [...theme.palette],
    id: wasRef ? THEME.id : theme.id, name: wasRef ? THEME.name : theme.name,
  };
}

/**
 * Switch the document between style presets. One history entry, so it can be
 * tried and undone; named styles are carried across exactly as `applyTheme`
 * carries them, and connectors the Mermaid importer tinted by section move to
 * the new preset's tint.
 */
export function applyStylePreset(to: StylePreset): void {
  const doc = useEditor.getState().doc;
  if (presetOf(doc.theme) === to) return;
  const name = STYLE_PRESETS.find((p) => p.id === to)?.name ?? to;
  // the committed theme is passed in: `withPreset` compares whole style
  // objects, which it must not do against an immer draft
  const committed = doc.theme;
  useEditor.getState().mutate(`Style · ${name}`, (d) => restyleDoc(d, to, committed));
}

/**
 * The document-side half of `applyStylePreset`, as a plain function so the
 * tests and the review tooling can restyle a document without a store.
 * `committed` is the theme to read from (defaults to `d.theme`).
 */
export function restyleDoc(d: Doc, to: StylePreset, committed: Theme = d.theme): void {
  const from = presetOf(committed);
  if (from === to) return;
  const next = structuredClone(withPreset(committed, to));
  for (const e of listNamedStyles(d)) {
    if (e.target === 'node' && d.theme.node[e.key]) next.node[e.key] = { ...d.theme.node[e.key] };
    if (e.target === 'edge' && d.theme.edge[e.key]) next.edge[e.key] = { ...d.theme.edge[e.key] };
  }
  d.theme = next;
  remapSectionHues(d.edges, from, to);
  remapFrameHues(d.nodes, committed, next);
}

/**
 * Swap the document theme, carrying the document's named styles across so a
 * theme change never destroys the user's own style library. One history entry,
 * so a theme is something you can try and then undo. The palette changes; the
 * style preset the document is drawn in does not.
 */
export function applyTheme(id: string): void {
  const picked = themeById(id);
  if (!picked) return;
  const preset = presetOf(useEditor.getState().doc.theme);
  const next = preset === 'technical' ? withPreset(picked, 'technical') : picked;
  useEditor.getState().mutate(`Theme · ${picked.name}`, (d) => {
    const keep = listNamedStyles(d);
    const node = { ...structuredClone(next.node) };
    const edge = { ...structuredClone(next.edge) };
    for (const e of keep) {
      if (e.target === 'node' && d.theme.node[e.key]) node[e.key] = { ...d.theme.node[e.key] };
      if (e.target === 'edge' && d.theme.edge[e.key]) edge[e.key] = { ...d.theme.edge[e.key] };
    }
    d.theme = {
      ...structuredClone(next),
      node, edge,
      palette: [...next.palette],
    };
  });
}

/** Put the document back on the reference palette (in the style preset it is drawn in). */
export const resetTheme = (): void => applyTheme(THEME.id);

/**
 * Connectors drawn by what they mean (Technical preset option): returns,
 * retries and asynchronous calls dashed, API and external calls in the link
 * colour, the headline path in the accent. One undo step; turning it off puts
 * every connector back on the key it had. See `engine/semanticEdges.ts`.
 */
export function applySemanticEdgeStyle(on: boolean): void {
  const doc = useEditor.getState().doc;
  if (semanticEdgesOn(doc.theme) === on) return;
  useEditor.getState().mutate(on ? 'Connectors · by meaning' : 'Connectors · as drawn', (d) => {
    applySemanticEdges(d, on);
  });
}

/**
 * Frame titles in small upper-case letter-spaced capitals, or as written —
 * one undo step. See `setFrameCaps` for the numbers and the trade.
 */
export function applyFrameCaps(on: boolean): void {
  const doc = useEditor.getState().doc;
  if (frameCapsOf(doc.theme) === on) return;
  const next = structuredClone(setFrameCaps(doc.theme, on));
  useEditor.getState().mutate(on ? 'Frame titles · small capitals' : 'Frame titles · as written', (d) => {
    d.theme.node.group = next.node.group;
    if (next.node.plane) d.theme.node.plane = next.node.plane;
  });
}
