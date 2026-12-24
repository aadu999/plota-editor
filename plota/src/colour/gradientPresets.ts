/**
 * Building gradients that are safe to put on a document.
 *
 * A gradient is the easiest way to make a diagram look expensive and the
 * easiest way to make one unreadable, and the difference is entirely whether
 * the ramp stays inside one *legibility band*. Text sits over the whole shape,
 * so the ink has to clear AA against the darkest and the lightest point of the
 * ramp at once; and the dark canvas dims surfaces above HSL L 0.72, so a ramp
 * that straddles that line has half of itself dimmed and half not.
 *
 * Every generator here therefore picks a band first — a *tint* band, above the
 * dark-canvas threshold and carrying dark ink, or a *strong* band, below it and
 * carrying light ink — and builds the whole ramp inside it. The result is
 * quieter than a gradient that runs from pale to black, and it is the only kind
 * that survives both a contrast checker and Alt+D.
 */
import type { Gradient } from '../engine/types';
import { hexToOklch, oklchToHex, hslLightness, contrast, AA } from './space';
import { inkFor, DARK_SURFACE_MIN_L } from './guardrails';
import { gradientStyle, minContrastOver, normaliseGradient } from './gradient';
import type { ThemeColours, Swatch } from './ramps';
import { furnitureFor } from './guardrails';

export type GradientPreset = 'sheen' | 'depth' | 'spotlight' | 'edge';

export const GRADIENT_PRESETS: Array<{ id: GradientPreset; label: string; hint: string }> = [
  { id: 'sheen', label: 'Sheen', hint: 'A soft top-to-bottom lift — the default card treatment' },
  { id: 'depth', label: 'Depth', hint: 'A stronger diagonal, for hero shapes' },
  { id: 'spotlight', label: 'Spotlight', hint: 'A radial lift from the centre' },
  { id: 'edge', label: 'Edge', hint: 'Left-to-right, for banner and lane headers' },
];

/** How far apart the two ends of a preset sit, in OKLab lightness. */
const SPREAD: Record<GradientPreset, number> = {
  sheen: 0.055, depth: 0.10, spotlight: 0.085, edge: 0.075,
};

/**
 * A gradient built around `base`, guaranteed to stay in one legibility band.
 *
 * The band is chosen from `base` itself: a light colour makes a tint gradient,
 * a strong one makes a strong gradient. Both ends are then clamped back inside
 * the band, so asking for a spread wider than the band allows narrows the
 * gradient rather than breaking it.
 */
export function buildGradient(base: string, preset: GradientPreset = 'sheen'): Gradient {
  const lch = hexToOklch(base);
  if (!lch) return normaliseGradient({ type: 'linear', angle: 90, stops: [{ offset: 0, color: base }, { offset: 1, color: base }] });

  const tintBand = hslLightness(base) >= DARK_SURFACE_MIN_L;
  const spread = SPREAD[preset] ?? SPREAD.sheen;
  const clampToBand = (L: number): string => {
    let c = oklchToHex({ ...lch, L: Math.min(0.985, Math.max(0.16, L)) });
    // walk back towards the base until the band is respected again
    for (let i = 0; i < 30 && (hslLightness(c) >= DARK_SURFACE_MIN_L) !== tintBand; i++) {
      const step = (L > lch.L ? -1 : 1) * 0.01 * (i + 1);
      c = oklchToHex({ ...lch, L: Math.min(0.985, Math.max(0.16, L + step)) });
    }
    return c;
  };

  const hi = clampToBand(lch.L + spread / 2);
  const lo = clampToBand(lch.L - spread / 2);

  if (preset === 'spotlight') {
    return normaliseGradient({
      type: 'radial', cx: 0.5, cy: 0.38, r: 0.85,
      stops: [{ offset: 0, color: hi }, { offset: 1, color: lo }],
    });
  }
  const angle = preset === 'edge' ? 0 : preset === 'depth' ? 125 : 90;
  return normaliseGradient({
    type: 'linear', angle,
    stops: [{ offset: 0, color: hi }, { offset: 1, color: lo }],
  });
}

/**
 * A gradient plus the ink and border that go with it — the unit anything
 * applying a gradient to a node should be handed.
 *
 * The ink is chosen against the *whole* ramp (`inkFor` sees the gradient, not a
 * stop), and if nothing clears AA the ramp is tightened around its own mean
 * until something does. That loop is the reason a gradient in this app can be
 * applied blind: the worst it can do is come out flatter than asked for.
 */
export interface GradientSwatch extends Swatch {
  gradient: Gradient;
}

export function gradientSwatch(base: string, tc: ThemeColours, preset: GradientPreset = 'sheen'): GradientSwatch {
  let g = buildGradient(base, preset);
  let ink = inkFor(g, { ink: tc.ink, paper: tc.inkOnDark });
  for (let i = 0; i < 6 && minContrastOver(g, ink) < AA; i++) {
    g = tighten(g);
    ink = inkFor(g, { ink: tc.ink, paper: tc.inkOnDark });
  }
  const { stroke } = furnitureFor(base, tc.paper);
  return { fill: base, ink, stroke, gradient: g };
}

/** Pull a gradient's stops halfway towards each other — the safety valve. */
function tighten(g: Gradient): Gradient {
  const n = normaliseGradient(g);
  const mid = n.stops.length >= 2 ? n.stops[Math.floor(n.stops.length / 2)].color : n.stops[0].color;
  const lchMid = hexToOklch(mid);
  if (!lchMid) return n;
  return normaliseGradient({
    ...n,
    stops: n.stops.map((s) => {
      const l = hexToOklch(s.color);
      return l ? { ...s, color: oklchToHex({ ...l, L: (l.L + lchMid.L) / 2 }) } : s;
    }),
  });
}

/** The three style fields plus ink/border, ready to `Object.assign` onto a node. */
export function gradientNodeStyle(base: string, tc: ThemeColours, preset: GradientPreset = 'sheen'): {
  fill: string; fillGradient: Gradient; fillFlat: string;
  color: string; bodyColor: string; stroke: string;
} {
  const sw = gradientSwatch(base, tc, preset);
  return {
    ...gradientStyle(sw.gradient),
    color: sw.ink,
    bodyColor: sw.ink,
    stroke: sw.stroke,
  } as ReturnType<typeof gradientNodeStyle>;
}

/** Does this gradient/ink pair clear AA everywhere on the ramp? */
export const gradientPairOk = (g: Gradient, ink: string): boolean => minContrastOver(g, ink) >= AA;

/** Handy for tests and the inspector: the contrast at the worst point. */
export const gradientWorstContrast = (g: Gradient, ink: string): number => minContrastOver(g, ink);

export { contrast };
