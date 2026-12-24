/**
 * Brand kit: everything that makes a deck look like one company's, in one
 * editable JSON object — colour roles, fonts and sizes, logos and where they
 * go, the slide chrome (title, footer, numbers, date, disclaimer, header bar),
 * element tokens (cards, callouts, tables, KPI tiles, badges, dividers,
 * icons, pictures, shadows), the spacing grid, and per-layout overrides.
 *
 * A PowerPoint template import produces one (`brandFromTemplate`); a bundled
 * theme has one too (`brandFromTheme`). The deck builder turns a kit into the
 * engine theme (`themeWithBrand`) and the chrome, cards, tables, badges and
 * dividers read the kit's tokens from `theme.brand`. Agents edit a kit with
 * patch semantics (`patchBrand`): only the keys given change; `null` removes.
 */
import type { AccentRole, CardStyle, DeckTheme, LayoutName } from './types.ts';
import { THEMES, DEFAULT_THEME_ID } from './themes.ts';

export const BRAND_FORMAT = 'plota-brand-kit';

export type LogoPlacement = 'footer-right' | 'footer-left' | 'top-right' | 'top-left' | 'none';

export interface BrandColors {
  primary: string;
  secondary: string;
  /** accent series, most important first */
  accents: string[];
  /** greys from light to dark */
  neutrals: string[];
  text: string;
  heading: string;
  mute: string;
  bg: string;
  surface: string;
  line: string;
  dark: { bg: string; surface: string; text: string; mute: string; accent: string };
  /** the series colours charts use (`palette: 'brand'`) */
  chart: string[];
}

export interface BrandFonts {
  heading: string;
  body: string;
  mono: string;
  /** px on the 1280 × 720 slide */
  sizes: { title: number; subtitle: number; heading: number; body: number; caption: number; footer: number; levels: number[] };
  titleWeight: number;
}

export interface BrandLogo { src: string; w?: number; h?: number }

export interface BrandLogos {
  colour?: BrandLogo;
  white?: BrandLogo;
  small?: BrandLogo;
  placement: LogoPlacement;
  /** px */
  height: number;
  /** draw the logo on cover / closing slides too */
  onCover: boolean;
}

export interface BrandChrome {
  title: { size: number; weight: number; color?: string; x: number; y: number; align: 'left' | 'center'; caps: boolean };
  footer: { show: boolean; text?: string; size: number; color?: string };
  slideNumbers: boolean;
  date?: string;
  /** confidentiality / disclaimer line at the foot of content slides */
  disclaimer?: string;
  headerBar: { show: boolean; color?: string; accent?: string; height: number };
}

export interface BrandElements {
  card: { style: CardStyle; radius: number; shadow: boolean };
  callout: { style: 'tint' | 'outline' | 'solid' };
  table: { headerFill?: string; headerText?: string; banding: boolean; size: number };
  kpi: { style: 'tile' | 'plain'; valueColor?: string };
  badge: { filled: boolean };
  divider: { color?: string; width: number };
  icon: { style: 'tile' | 'plain' };
  image: { radius: number };
  shadows: boolean;
  motif: 'rings' | 'grid' | 'bars' | 'arc' | 'none';
}

export interface BrandSpacing { margin: { left: number; right: number; top: number; bottom: number }; gutter: number; columns: number }

export interface BrandOverride {
  colors?: Partial<BrandColors>;
  fonts?: Partial<BrandFonts>;
  logos?: Partial<BrandLogos>;
  chrome?: Partial<BrandChrome>;
  elements?: Partial<BrandElements>;
  dark?: boolean;
}

export interface BrandKit {
  format: typeof BRAND_FORMAT;
  version: 1;
  id: string;
  name: string;
  colors: BrandColors;
  fonts: BrandFonts;
  logos: BrandLogos;
  chrome: BrandChrome;
  elements: BrandElements;
  spacing: BrandSpacing;
  /** per slide layout: tokens that differ on that layout */
  layouts?: Partial<Record<LayoutName, BrandOverride>>;
  /** where it came from: a template id, a bundled theme id */
  source?: string;
}

// ───────────────────────────────────────────── from a theme

export function brandFromTheme(t: DeckTheme = THEMES[DEFAULT_THEME_ID], name = t.label): BrandKit {
  const a = t.accents;
  return {
    format: BRAND_FORMAT, version: 1, id: `brand-${t.id}`, name, source: t.id,
    colors: {
      primary: t.primary, secondary: a.accent, accents: [a.accent, a.blue, a.teal, a.green, a.amber, a.violet, a.red],
      neutrals: [t.bg, t.surface, t.line, t.mute, t.text, t.ink], text: t.text, heading: t.ink, mute: t.mute,
      bg: t.bg, surface: t.surface, line: t.line,
      dark: { bg: t.darkBg, surface: t.darkSurface, text: t.darkText, mute: t.darkMute, accent: t.darkAccent },
      chart: [t.primary, a.accent, a.blue, a.teal, a.green, a.amber, a.violet, a.red],
    },
    fonts: {
      heading: t.fontHead, body: t.fontBody, mono: t.fontMono,
      sizes: { title: 30, subtitle: 14, heading: 15, body: 13, caption: 11, footer: 9, levels: [18, 15, 13, 12, 11] },
      titleWeight: t.titleWeight ?? 900,
    },
    logos: { ...(t.logo ? { colour: { src: t.logo } } : {}), placement: t.logo ? 'footer-right' : 'none', height: 26, onCover: false },
    chrome: {
      title: { size: 30, weight: t.titleWeight ?? 900, x: 64, y: 62, align: 'left', caps: false },
      footer: { show: true, size: 9 }, slideNumbers: true,
      headerBar: { show: t.topRule !== false, height: 6 },
    },
    elements: {
      card: { style: t.cardStyle ?? 'accent', radius: t.radius, shadow: t.shadow !== false },
      callout: { style: 'tint' }, table: { banding: true, size: 11.5 }, kpi: { style: 'tile' }, badge: { filled: true },
      divider: { width: 1 }, icon: { style: 'tile' }, image: { radius: 0 }, shadows: t.shadow !== false, motif: t.motif ?? 'rings',
    },
    spacing: { margin: { left: 64, right: 64, top: 40, bottom: 52 }, gutter: 24, columns: 12 },
  };
}

// ───────────────────────────────────────────── patching

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Deep merge: objects merge key by key, arrays and scalars replace, `null` removes. */
export function deepPatch<T>(base: T, patch: unknown): T {
  if (!isObj(patch)) return base;
  const out: Record<string, unknown> = isObj(base) ? { ...base } : {};
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete out[k];
    else if (isObj(v) && isObj(out[k])) out[k] = deepPatch(out[k], v);
    else if (v !== undefined) out[k] = v;
  }
  return out as T;
}

const HEX = /^#[0-9a-f]{3}([0-9a-f]{3})?([0-9a-f]{2})?$/i;

/** Problems with a kit (colours that are not #hex, sizes out of range); empty when it is usable. */
export function checkBrand(b: BrandKit): string[] {
  const out: string[] = [];
  const col = (path: string, v: unknown): void => { if (v !== undefined && (typeof v !== 'string' || !HEX.test(v))) out.push(`${path} must be a #hex colour`); };
  for (const k of ['primary', 'secondary', 'text', 'heading', 'mute', 'bg', 'surface', 'line'] as const) col(`colors.${k}`, b.colors?.[k]);
  for (const k of ['accents', 'neutrals', 'chart'] as const) {
    const list = b.colors?.[k];
    if (!Array.isArray(list) || !list.length) out.push(`colors.${k} must be a non-empty list`);
    else list.forEach((c, i) => col(`colors.${k}[${i}]`, c));
  }
  for (const [k, v] of Object.entries(b.colors?.dark ?? {})) col(`colors.dark.${k}`, v);
  const size = (path: string, v: unknown, lo: number, hi: number): void => {
    if (typeof v !== 'number' || !(v >= lo && v <= hi)) out.push(`${path} must be a number from ${lo} to ${hi}`);
  };
  size('fonts.sizes.title', b.fonts?.sizes?.title, 12, 96);
  size('fonts.sizes.body', b.fonts?.sizes?.body, 8, 40);
  size('logos.height', b.logos?.height, 8, 120);
  if (!['footer-right', 'footer-left', 'top-right', 'top-left', 'none'].includes(b.logos?.placement)) out.push('logos.placement must be footer-right | footer-left | top-right | top-left | none');
  for (const [k, v] of Object.entries(b.logos ?? {})) {
    if (isObj(v) && 'src' in v && (typeof v.src !== 'string' || !/^data:image\//.test(v.src))) out.push(`logos.${k}.src must be a data:image/… URI`);
  }
  return out;
}

/** A kit with a patch applied; the id and format stay. Throws with every problem when the result is not usable. */
export function patchBrand(base: BrandKit, patch: unknown): BrandKit {
  const next = deepPatch(base, patch);
  next.format = BRAND_FORMAT;
  next.version = 1;
  if (!next.id) next.id = base.id;
  const problems = checkBrand(next);
  if (problems.length) throw new Error(`invalid brand kit: ${problems.join('; ')}`);
  return next;
}

/** Read a kit from JSON (a whole kit, or a patch over the default). */
export function readBrand(input: unknown, base?: BrandKit): BrandKit {
  let raw = input;
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw); } catch (e) { throw new Error(`brand kit is not valid JSON: ${(e as Error).message}`); }
  }
  if (!isObj(raw)) throw new Error('a brand kit is a JSON object');
  const kit = isObj(raw.brand) ? raw.brand : raw;
  return patchBrand(base ?? brandFromTheme(), kit);
}

// ───────────────────────────────────────────── to the engine

const ROLES: AccentRole[] = ['accent', 'blue', 'teal', 'green', 'amber', 'violet', 'red'];

/** The kit with one layout's overrides applied. */
export function brandForLayout(b: BrandKit, layout: LayoutName): BrandKit {
  const o = b.layouts?.[layout];
  return o ? deepPatch(b, o) : b;
}

/**
 * The engine theme a kit stands for: the kit's colours, fonts, radius,
 * shadow, motif and card style over `base`, with the kit itself attached
 * (`theme.brand`) for the components that read the rest of its tokens.
 */
export function themeWithBrand(base: DeckTheme, b: BrandKit): DeckTheme {
  const c = b.colors;
  const accents = { ...base.accents, primary: c.primary, accent: c.secondary, ink: c.heading, mute: c.mute } as Record<AccentRole, string>;
  c.accents.slice(1).forEach((x, i) => { const r = ROLES[i + 1]; if (r && x) accents[r] = x; });
  const out: DeckTheme = {
    ...base,
    id: base.id.startsWith('brand-') ? base.id : `${base.id}`,
    bg: c.bg, surface: c.surface, line: c.line, ink: c.heading, text: c.text, mute: c.mute, primary: c.primary,
    accents,
    darkBg: c.dark.bg, darkSurface: c.dark.surface, darkText: c.dark.text, darkMute: c.dark.mute, darkAccent: c.dark.accent,
    fontHead: b.fonts.heading, fontBody: b.fonts.body, fontMono: b.fonts.mono,
    radius: b.elements.card.radius, shadow: b.elements.shadows && b.elements.card.shadow,
    cardStyle: b.elements.card.style, motif: b.elements.motif, titleWeight: b.fonts.titleWeight,
    topRule: b.chrome.headerBar.show,
    brand: b,
  };
  const logo = b.logos.placement === 'none' ? undefined : b.logos.colour?.src;
  if (logo) out.logo = logo; else delete out.logo;
  return out;
}

/** The chart palette a kit gives charts (`palette: 'brand'`). */
export const brandChartPalette = (b: BrandKit | undefined): string[] => (b?.colors.chart?.length ? b.colors.chart : brandFromTheme().colors.chart);
