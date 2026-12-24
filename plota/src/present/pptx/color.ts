/**
 * DrawingML colours: `srgbClr`, `schemeClr`, `prstClr`, `sysClr`, `scrgbClr`
 * and `hslClr`, through the master's colour map, with the modifiers
 * PowerPoint writes inside them (lumMod, lumOff, satMod, hueMod, tint, shade,
 * alpha, alphaMod, alphaOff, comp, inv, gray).
 */
import { type El, num } from './xml.ts';

export interface Rgba { c: string; a: number }

export interface ColorCtx {
  /** theme slots: dk1 lt1 dk2 lt2 accent1-6 hlink folHlink */
  scheme: Record<string, string>;
  /** bg1 → lt1, tx1 → dk1, … (the master's clrMap, or a slide's override) */
  map: Record<string, string>;
  /** the colour `phClr` stands for (inside a style matrix entry) */
  ph?: Rgba;
}

export const DEFAULT_MAP: Record<string, string> = {
  bg1: 'lt1', tx1: 'dk1', bg2: 'lt2', tx2: 'dk2',
  accent1: 'accent1', accent2: 'accent2', accent3: 'accent3', accent4: 'accent4', accent5: 'accent5', accent6: 'accent6',
  hlink: 'hlink', folHlink: 'folHlink',
};

const PRESET: Record<string, string> = {
  black: '000000', white: 'FFFFFF', red: 'FF0000', green: '008000', blue: '0000FF', yellow: 'FFFF00', cyan: '00FFFF',
  magenta: 'FF00FF', gray: '808080', grey: '808080', dkGray: 'A9A9A9', ltGray: 'D3D3D3', navy: '000080', orange: 'FFA500',
  purple: '800080', teal: '008080', silver: 'C0C0C0', maroon: '800000', olive: '808000', lime: '00FF00', aqua: '00FFFF',
  darkBlue: '00008B', darkRed: '8B0000', darkGreen: '006400', lightGray: 'D3D3D3', darkGray: 'A9A9A9', gold: 'FFD700',
  brown: 'A52A2A', pink: 'FFC0CB', indigo: '4B0082', violet: 'EE82EE', tan: 'D2B48C', beige: 'F5F5DC',
};

const SYS: Record<string, string> = { window: 'FFFFFF', windowText: '000000', btnFace: 'F0F0F0', highlight: '0078D7', grayText: '6D6D6D' };

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

export function hexToRgb(hex: string): [number, number, number] {
  let h = hex.replace(/^#/, '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const n = parseInt(h.slice(0, 6), 16) || 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export const rgbToHex = (r: number, g: number, b: number): string =>
  '#' + [r, g, b].map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('').toUpperCase();

function toHsl(r0: number, g0: number, b0: number): [number, number, number] {
  const r = r0 / 255; const g = g0 / 255; const b = b0 / 255;
  const max = Math.max(r, g, b); const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}

function fromHsl(h0: number, s: number, l: number): [number, number, number] {
  const h = (((h0 % 360) + 360) % 360) / 360;
  if (s === 0) return [l * 255, l * 255, l * 255];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const ch = (t0: number): number => {
    let t = t0;
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [ch(h + 1 / 3) * 255, ch(h) * 255, ch(h - 1 / 3) * 255];
}

const COLOR_TAGS = new Set(['a:srgbClr', 'a:schemeClr', 'a:prstClr', 'a:sysClr', 'a:scrgbClr', 'a:hslClr']);

/** The colour element inside a holder (`a:solidFill`, `a:gs`, `a:fillRef`, …). */
export const colorChild = (holder: El | undefined): El | undefined => holder?.c.find((c) => COLOR_TAGS.has(c.n));

/** Resolve one colour element. */
export function resolveColor(el: El | undefined, ctx: ColorCtx): Rgba | undefined {
  if (!el) return undefined;
  let base: Rgba | undefined;
  switch (el.n) {
    case 'a:srgbClr': base = el.a.val ? { c: `#${el.a.val}`, a: 1 } : undefined; break;
    case 'a:sysClr': base = { c: `#${el.a.lastClr ?? SYS[el.a.val ?? ''] ?? '000000'}`, a: 1 }; break;
    case 'a:prstClr': base = { c: `#${PRESET[el.a.val ?? ''] ?? '000000'}`, a: 1 }; break;
    case 'a:schemeClr': {
      const v = el.a.val ?? '';
      if (v === 'phClr') { base = ctx.ph ? { ...ctx.ph } : { c: '#000000', a: 1 }; break; }
      const slot = ctx.map[v] ?? DEFAULT_MAP[v] ?? v;
      const hex = ctx.scheme[slot];
      base = hex ? { c: hex, a: 1 } : undefined;
      break;
    }
    case 'a:scrgbClr': {
      const lin = (k: string): number => {
        const x = clamp01(num(el, k, 0) / 100000);
        return (x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055) * 255;
      };
      base = { c: rgbToHex(lin('r'), lin('g'), lin('b')), a: 1 };
      break;
    }
    case 'a:hslClr': {
      const [r, g, b] = fromHsl(num(el, 'hue', 0) / 60000, clamp01(num(el, 'sat', 0) / 100000), clamp01(num(el, 'lum', 0) / 100000));
      base = { c: rgbToHex(r, g, b), a: 1 };
      break;
    }
    default: return undefined;
  }
  if (!base || !/^#[0-9a-fA-F]{6}$/.test(base.c)) return undefined;
  return applyMods(base, el);
}

/** The colour a holder (`a:solidFill`, `a:buClr`, …) carries. */
export const colorOf = (holder: El | undefined, ctx: ColorCtx): Rgba | undefined => resolveColor(colorChild(holder), ctx);

const toLinear = (c: number): number => { const s = c / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
const toSrgb = (l: number): number => { const v = Math.min(1, Math.max(0, l)); return 255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055); };

function applyMods(base: Rgba, el: El): Rgba {
  let [r, g, b] = hexToRgb(base.c);
  let a = base.a;
  for (const m of el.c) {
    const v = num(m, 'val', 0) / 100000;
    switch (m.n) {
      case 'a:lumMod': case 'a:lumOff': case 'a:satMod': case 'a:satOff': case 'a:hueMod': case 'a:hueOff': case 'a:sat': case 'a:lum': case 'a:hue': {
        let [h, s, l] = toHsl(r, g, b);
        if (m.n === 'a:lumMod') l *= v;
        else if (m.n === 'a:lumOff') l += v;
        else if (m.n === 'a:lum') l = v;
        else if (m.n === 'a:satMod') s *= v;
        else if (m.n === 'a:satOff') s += v;
        else if (m.n === 'a:sat') s = v;
        else if (m.n === 'a:hueMod') h *= v;
        else if (m.n === 'a:hueOff') h += num(m, 'val', 0) / 60000;
        else h = num(m, 'val', 0) / 60000;
        [r, g, b] = fromHsl(h, clamp01(s), clamp01(l));
        break;
      }
      // tint and shade work on linear light (scRGB), as PowerPoint applies them
      case 'a:tint': [r, g, b] = [r, g, b].map((c) => toSrgb(1 - (1 - toLinear(c)) * v)) as [number, number, number]; break;
      case 'a:shade': [r, g, b] = [r, g, b].map((c) => toSrgb(toLinear(c) * v)) as [number, number, number]; break;
      case 'a:alpha': a = clamp01(v); break;
      case 'a:alphaMod': a = clamp01(a * v); break;
      case 'a:alphaOff': a = clamp01(a + v); break;
      case 'a:comp': { const [h, s, l] = toHsl(r, g, b); [r, g, b] = fromHsl(h + 180, s, l); break; }
      case 'a:inv': r = 255 - r; g = 255 - g; b = 255 - b; break;
      case 'a:gray': { const y = 0.299 * r + 0.587 * g + 0.114 * b; r = y; g = y; b = y; break; }
      case 'a:red': r = clamp01(v) * 255; break;
      case 'a:green': g = clamp01(v) * 255; break;
      case 'a:blue': b = clamp01(v) * 255; break;
      default: break;
    }
  }
  return { c: rgbToHex(r, g, b), a: Math.round(a * 1000) / 1000 };
}

/** `#RRGGBB` → relative luminance, for the light/dark decisions. */
export function luminance(hex: string): number {
  const c = hexToRgb(hex).map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
