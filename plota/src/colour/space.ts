/**
 * Colour space maths.
 *
 * Everything in this file is pure, browser-free and dependency-free so the
 * tests can assert the *numbers* — contrast ratios, perceptual distances,
 * colour-blind separation — rather than eyeballing swatches.
 *
 * Three spaces are used, each for the one job it is right for:
 *
 *   • **sRGB / hex** — what the document stores and what SVG paints.
 *   • **OKLab / OKLCh** — used for every *generative* operation (ramps, tints,
 *     shades, mixing). Its lightness axis is perceptually uniform, so a ramp
 *     built by stepping L reads as evenly spaced, which an HSL ramp does not.
 *   • **CIELAB + ΔE2000** — used for every *discrimination* test ("are these
 *     two swatches tellable apart?"). ΔE2000 is the standard answer to that
 *     question and it is what the guardrails measure.
 *
 * WCAG contrast lives here too, computed from sRGB exactly as the spec says.
 */

// ───────────────────────────────────────────────────────── sRGB
export type Rgb = [number, number, number];

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const clamp01 = (v: number): number => clamp(v, 0, 1);

/** `#rgb` / `#rrggbb` → 0…255 triple, or null when the value is not a hex colour. */
export function parseHex(c: string | undefined): Rgb | null {
  if (!c) return null;
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c.trim());
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].split('').map((x) => x + x).join('') : m[1];
  const v = parseInt(h, 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

const hex2 = (n: number): string => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');

export const toHex = ([r, g, b]: Rgb): string => `#${hex2(r)}${hex2(g)}${hex2(b)}`.toUpperCase();

/** True when the string is something we can do colour maths on. */
export const isHex = (c: string | undefined): boolean => parseHex(c) !== null;

const srgbToLinear = (v: number): number => {
  const s = v / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const linearToSrgb = (v: number): number => {
  const s = clamp01(v);
  return 255 * (s <= 0.0031308 ? s * 12.92 : 1.055 * s ** (1 / 2.4) - 0.055);
};

export const toLinear = ([r, g, b]: Rgb): Rgb => [srgbToLinear(r), srgbToLinear(g), srgbToLinear(b)];
export const fromLinear = ([r, g, b]: Rgb): Rgb => [linearToSrgb(r), linearToSrgb(g), linearToSrgb(b)];

// ───────────────────────────────────────────────────────── WCAG
/** WCAG relative luminance of a hex colour. Unknown colours read as black. */
export function luminance(c: string | undefined): number {
  const rgb = parseHex(c);
  if (!rgb) return 0;
  const [r, g, b] = toLinear(rgb);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio, 1…21. */
export function contrast(a: string | undefined, b: string | undefined): number {
  const la = luminance(a), lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** WCAG AA for body text, and AA for large/bold text. */
export const AA = 4.5;
export const AA_LARGE = 3;

// ───────────────────────────────────────────────────────── OKLab / OKLCh
export interface Oklab { L: number; a: number; b: number }
export interface Oklch { L: number; C: number; h: number }

export function rgbToOklab(rgb: Rgb): Oklab {
  const [r, g, b] = toLinear(rgb);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return {
    L: 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
  };
}

export function oklabToRgb({ L, a, b }: Oklab): Rgb {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b;
  const l = l_ ** 3, m = m_ ** 3, s = s_ ** 3;
  return fromLinear([
    +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
  ]);
}

export const oklabToOklch = ({ L, a, b }: Oklab): Oklch => ({
  L,
  C: Math.hypot(a, b),
  h: ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360,
});

export const oklchToOklab = ({ L, C, h }: Oklch): Oklab => ({
  L,
  a: C * Math.cos((h * Math.PI) / 180),
  b: C * Math.sin((h * Math.PI) / 180),
});

export function hexToOklch(c: string): Oklch | null {
  const rgb = parseHex(c);
  return rgb ? oklabToOklch(rgbToOklab(rgb)) : null;
}

/**
 * OKLCh → hex, gamut-mapped.
 *
 * An OKLCh triple can name a colour sRGB cannot show. Naively clipping the
 * channels shifts the hue (a clipped blue turns purple), which would break the
 * "one family, one hue" promise the theme system makes. Instead chroma is
 * reduced by bisection until the colour fits, which keeps L and h exactly.
 */
export function oklchToHex(c: Oklch): string {
  const inGamut = (C: number): boolean => {
    const [r, g, b] = oklabToRgbRaw(oklchToOklab({ ...c, C }));
    return r >= -0.0008 && r <= 1.0008 && g >= -0.0008 && g <= 1.0008 && b >= -0.0008 && b <= 1.0008;
  };
  if (inGamut(c.C)) return toHex(oklabToRgb(oklchToOklab(c)));
  let lo = 0, hi = c.C;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (inGamut(mid)) lo = mid; else hi = mid;
  }
  return toHex(oklabToRgb(oklchToOklab({ ...c, C: lo })));
}

/** linear-light rgb without the clamp, so the gamut test can see the overshoot */
function oklabToRgbRaw({ L, a, b }: Oklab): Rgb {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b;
  const l = l_ ** 3, m = m_ ** 3, s = s_ ** 3;
  return [
    +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
  ];
}

/** Perceptual lightness, 0…1. The axis every ramp in this feature steps along. */
export const lightnessOf = (c: string): number => hexToOklch(c)?.L ?? 0.5;
export const chromaOf = (c: string): number => hexToOklch(c)?.C ?? 0;
export const hueOf = (c: string): number => hexToOklch(c)?.h ?? 0;

/** Set the OKLab lightness of a colour, keeping hue and (gamut permitting) chroma. */
export function withLightness(c: string, L: number): string {
  const lch = hexToOklch(c);
  if (!lch) return c;
  return oklchToHex({ ...lch, L: clamp01(L) });
}

/** Scale a colour's chroma. `k = 0` is grey, `k = 1` unchanged. */
export function withChroma(c: string, k: number): string {
  const lch = hexToOklch(c);
  if (!lch) return c;
  return oklchToHex({ ...lch, C: Math.max(0, lch.C * k) });
}

/** Perceptual mix in OKLab. `t = 0` is `a`, `t = 1` is `b`. */
export function mix(a: string, b: string, t: number): string {
  const x = parseHex(a), y = parseHex(b);
  if (!x || !y) return a;
  const k = clamp01(t);
  const la = rgbToOklab(x), lb = rgbToOklab(y);
  return toHex(oklabToRgb({
    L: la.L + (lb.L - la.L) * k,
    a: la.a + (lb.a - la.a) * k,
    b: la.b + (lb.b - la.b) * k,
  }));
}

/**
 * Composite a translucent colour over an opaque one — what the eye actually
 * sees, and therefore what a contrast check has to be run against when a node
 * carries `style.opacity`.
 */
export function over(fg: string, bg: string, alpha: number): string {
  const f = parseHex(fg), b = parseHex(bg);
  if (!f || !b) return fg;
  const a = clamp01(alpha);
  return toHex([
    f[0] * a + b[0] * (1 - a),
    f[1] * a + b[1] * (1 - a),
    f[2] * a + b[2] * (1 - a),
  ]);
}

// ───────────────────────────────────────────────────────── CIELAB + ΔE2000
export interface Lab { L: number; a: number; b: number }

/** D65 white point. */
const WX = 95.047, WY = 100.0, WZ = 108.883;

export function rgbToLab(rgb: Rgb): Lab {
  const [r, g, b] = toLinear(rgb);
  const x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) * 100;
  const y = (0.2126729 * r + 0.7151522 * g + 0.0721750 * b) * 100;
  const z = (0.0193339 * r + 0.1191920 * g + 0.9503041 * b) * 100;
  const f = (t: number): number => (t > 216 / 24389 ? Math.cbrt(t) : (841 / 108) * t + 4 / 29);
  const fx = f(x / WX), fy = f(y / WY), fz = f(z / WZ);
  return { L: 116 * fy - 16, a: 500 * (fx - fy), b: 200 * (fy - fz) };
}

export const hexToLab = (c: string): Lab | null => {
  const rgb = parseHex(c);
  return rgb ? rgbToLab(rgb) : null;
};

const deg = (r: number): number => (r * 180) / Math.PI;
const rad = (d: number): number => (d * Math.PI) / 180;

/**
 * CIEDE2000 colour difference.
 *
 * The number the guardrails are written against: below about 2 two colours are
 * a match, below ~10 they are "the same colour, slightly off", and it takes
 * roughly 20+ before two adjacent swatches read as *deliberately* different at
 * diagram scale. Those thresholds are what `guardrails.ts` enforces.
 */
export function deltaE(c1: string, c2: string): number {
  const A = hexToLab(c1), B = hexToLab(c2);
  if (!A || !B) return 0;
  const kL = 1, kC = 1, kH = 1;
  const C1 = Math.hypot(A.a, A.b), C2 = Math.hypot(B.a, B.b);
  const Cb = (C1 + C2) / 2;
  const G = 0.5 * (1 - Math.sqrt(Cb ** 7 / (Cb ** 7 + 25 ** 7)));
  const a1p = (1 + G) * A.a, a2p = (1 + G) * B.a;
  const C1p = Math.hypot(a1p, A.b), C2p = Math.hypot(a2p, B.b);
  const h1p = C1p === 0 ? 0 : (deg(Math.atan2(A.b, a1p)) + 360) % 360;
  const h2p = C2p === 0 ? 0 : (deg(Math.atan2(B.b, a2p)) + 360) % 360;

  const dLp = B.L - A.L;
  const dCp = C2p - C1p;
  let dhp = 0;
  if (C1p * C2p !== 0) {
    dhp = h2p - h1p;
    if (dhp > 180) dhp -= 360;
    else if (dhp < -180) dhp += 360;
  }
  const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin(rad(dhp / 2));

  const Lbp = (A.L + B.L) / 2;
  const Cbp = (C1p + C2p) / 2;
  let hbp = h1p + h2p;
  if (C1p * C2p !== 0) {
    if (Math.abs(h1p - h2p) > 180) hbp += h1p + h2p < 360 ? 360 : -360;
    hbp /= 2;
  }
  const T = 1 - 0.17 * Math.cos(rad(hbp - 30)) + 0.24 * Math.cos(rad(2 * hbp))
    + 0.32 * Math.cos(rad(3 * hbp + 6)) - 0.20 * Math.cos(rad(4 * hbp - 63));
  const dTheta = 30 * Math.exp(-(((hbp - 275) / 25) ** 2));
  const Rc = 2 * Math.sqrt(Cbp ** 7 / (Cbp ** 7 + 25 ** 7));
  const Sl = 1 + (0.015 * (Lbp - 50) ** 2) / Math.sqrt(20 + (Lbp - 50) ** 2);
  const Sc = 1 + 0.045 * Cbp;
  const Sh = 1 + 0.015 * Cbp * T;
  const Rt = -Math.sin(rad(2 * dTheta)) * Rc;

  return Math.sqrt(
    (dLp / (kL * Sl)) ** 2 +
    (dCp / (kC * Sc)) ** 2 +
    (dHp / (kH * Sh)) ** 2 +
    Rt * (dCp / (kC * Sc)) * (dHp / (kH * Sh)),
  );
}

// ───────────────────────────────────────────────────────── colour vision
export type Cvd = 'deuteranopia' | 'protanopia' | 'tritanopia';
export const CVD_KINDS: Cvd[] = ['deuteranopia', 'protanopia', 'tritanopia'];

export const CVD_LABEL: Record<Cvd, string> = {
  deuteranopia: 'Deuteranopia (green-blind, ~6% of men)',
  protanopia: 'Protanopia (red-blind, ~2% of men)',
  tritanopia: 'Tritanopia (blue-blind, rare)',
};

/**
 * Machado, Oliveira & Fernandes (2009) severity-1.0 matrices, applied in
 * linear-light RGB. Chosen over a plain LMS projection because these are the
 * matrices browsers and design tools use, so the simulation toggle in the app
 * matches what a reviewer will see in any other checker.
 */
const CVD_MATRIX: Record<Cvd, number[]> = {
  protanopia: [
    0.152286, 1.052583, -0.204868,
    0.114503, 0.786281, 0.099216,
    -0.003882, -0.048116, 1.051998,
  ],
  deuteranopia: [
    0.367322, 0.860646, -0.227968,
    0.280085, 0.672501, 0.047413,
    -0.011820, 0.042940, 0.968881,
  ],
  tritanopia: [
    1.255528, -0.076749, -0.178779,
    -0.078411, 0.930809, 0.147602,
    0.004733, 0.691367, 0.303900,
  ],
};

/** The CSS/SVG `feColorMatrix` row-major values for a simulation. */
export function cvdMatrixValues(kind: Cvd): string {
  const m = CVD_MATRIX[kind];
  return [
    m[0], m[1], m[2], 0, 0,
    m[3], m[4], m[5], 0, 0,
    m[6], m[7], m[8], 0, 0,
    0, 0, 0, 1, 0,
  ].map((v) => (Math.round(v * 1e6) / 1e6).toString()).join(' ');
}

/** How a colour looks to someone with the given colour-vision deficiency. */
export function simulateCvd(c: string, kind: Cvd): string {
  const rgb = parseHex(c);
  if (!rgb) return c;
  const [r, g, b] = toLinear(rgb);
  const m = CVD_MATRIX[kind];
  return toHex(fromLinear([
    m[0] * r + m[1] * g + m[2] * b,
    m[3] * r + m[4] * g + m[5] * b,
    m[6] * r + m[7] * g + m[8] * b,
  ]));
}

/**
 * The worst-case perceptual distance between two colours across normal vision
 * and all three dichromacies. A categorical ramp is only safe if *this* number
 * stays high between every pair — a red/green pair with ΔE 40 in normal vision
 * can collapse to ΔE 3 under deuteranopia.
 */
export function worstDeltaE(a: string, b: string): number {
  let worst = deltaE(a, b);
  for (const k of CVD_KINDS) worst = Math.min(worst, deltaE(simulateCvd(a, k), simulateCvd(b, k)));
  return worst;
}

// ───────────────────────────────────────────────────────── HSL lightness
/**
 * HSL lightness, `(max + min) / 2`.
 *
 * Deliberately *not* the OKLab lightness used for generating ramps. The
 * dark-canvas remap in `src/view/darkCanvas.ts` thresholds on this exact
 * quantity, so every guardrail that predicts what dark mode will do has to
 * measure the same thing the view measures, or it would be checking a
 * different question from the one that matters.
 */
export function hslLightness(c: string | undefined): number {
  const rgb = parseHex(c);
  if (!rgb) return 0.5;
  const [r, g, b] = rgb.map((v) => v / 255);
  return (Math.max(r, g, b) + Math.min(r, g, b)) / 2;
}

/** HSL saturation, matching `hslLightness`'s conventions. */
export function hslSaturation(c: string | undefined): number {
  const rgb = parseHex(c);
  if (!rgb) return 0;
  const [r, g, b] = rgb.map((v) => v / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  if (max === min) return 0;
  const l = (max + min) / 2;
  return l > 0.5 ? (max - min) / (2 - max - min) : (max - min) / (max + min);
}
