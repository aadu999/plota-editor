/**
 * The rules every generated colour has to pass before it reaches a document.
 *
 * Colour is where diagram tools get ugly, and it gets ugly in four specific,
 * *measurable* ways. Each has a predicate here, each predicate is pure, and
 * each is asserted over every ramp this feature can produce in
 * `tests/colourGuardrails.test.mjs`:
 *
 * 1. **Contrast.** Label ink clears WCAG AA (4.5:1) on its own fill — over the
 *    *whole* fill when that fill is a gradient, not just at a convenient stop.
 * 2. **Dark-canvas consistency.** `src/view/darkCanvas.ts` dims surfaces above
 *    HSL L 0.72 and lifts ink below HSL L 0.5. A fill and its ink must fall on
 *    matching sides of those thresholds, or Alt+D turns a readable shape into
 *    white-on-white. This is the same predicate `style/themes.ts` enforces on
 *    the built-in themes; it is restated here so generated colour is held to
 *    the identical standard.
 * 3. **Separation.** Two shapes a reader is meant to tell apart must differ by
 *    enough CIEDE2000 to actually be tellable apart at diagram scale.
 * 4. **Colour vision.** (3) must still hold under deuteranopia, protanopia and
 *    tritanopia — which is a far stronger constraint, and the one that rules
 *    out most naive "spin the hue wheel" palettes.
 */
import {
  AA, contrast, deltaE, hslLightness, luminance, withLightness, hexToOklch,
  oklchToHex, worstDeltaE, isHex, mix, over,
} from './space';
import type { Gradient } from '../engine/types';
import { minContrastOver, stopColours } from './gradient';
import { clampOpacity, isNoFill } from './transparency';

/** Mirrors `darkCanvas.ts`. Fills above this are dimmed in dark mode. */
export const DARK_SURFACE_MIN_L = 0.72;
/** Mirrors `darkCanvas.ts`. Ink below this is lifted in dark mode. */
export const DARK_INK_MAX_L = 0.5;

/**
 * Two shapes are "clearly different" at this ΔE2000 and above.
 *
 * 12 is chosen from what the eye does at diagram scale rather than from a
 * standard: below ~10 two fills read as the same colour printed twice, and a
 * categorical scale whose classes are not *obviously* different has failed at
 * its only job. The same number is used as the CVD floor, because a palette
 * that separates only for trichromats is not a palette that separates.
 */
export const MIN_CATEGORICAL_DE = 12;
/**
 * Steps of an ordered ramp are allowed to be closer than categories — that
 * they blend into one another is the point — but consecutive steps still have
 * to be distinguishable when they sit side by side in a legend.
 */
export const MIN_SEQUENTIAL_DE = 5;
/** Below this two colours are "the same colour, slightly off" — the lint threshold. */
export const NEAR_DUPLICATE_DE = 6;

// ───────────────────────────────────────────────────── predicates
/** WCAG AA, on a flat fill or over the whole of a gradient. */
export function readableOn(ink: string, fill: string | Gradient, min = AA): boolean {
  return typeof fill === 'string' ? contrast(ink, fill) >= min : minContrastOver(fill, ink) >= min;
}

/**
 * Will this ink/fill pair still read once the canvas goes dark?
 *
 * True when the two are remapped together or left alone together. A gradient
 * is judged by every one of its stops, since `colour/gradient.ts` dims stops
 * individually and one stop landing on the wrong side of the threshold is
 * enough to break the shape.
 */
export function darkSafe(ink: string, fill: string | Gradient): boolean {
  const surfaces = typeof fill === 'string' ? [fill] : stopColours(fill);
  const inkDark = hslLightness(ink) <= DARK_INK_MAX_L;
  return surfaces.every((s) => (hslLightness(s) >= DARK_SURFACE_MIN_L) === inkDark);
}

/** Both of the above — the bar a generated fill/ink pair must clear. */
export const pairOk = (ink: string, fill: string | Gradient, min = AA): boolean =>
  readableOn(ink, fill, min) && darkSafe(ink, fill);

/**
 * The fill a contrast check should actually be run against.
 *
 * A see-through fill does not put its own colour behind the label — it puts
 * whatever is behind the shape there, or a blend of the two. Compositing first
 * is the only honest input to `readableOn`/`darkSafe`: judging `fill: 'none'`
 * as a colour makes `luminance()` answer 0, i.e. *black*, and `inkFor` then
 * hands back white text for a shape that is sitting on white paper.
 */
export function seenFill(
  fill: string | Gradient, behind = '#FFFFFF', alpha = 1,
): string | Gradient {
  if (typeof fill !== 'string') return fill;
  const a = clampOpacity(alpha);
  if (isNoFill(fill) || a <= 0) return behind;
  if (!isHex(fill)) return fill;
  return a >= 1 ? fill : over(fill, behind, a);
}

// ───────────────────────────────────────────────────── ink selection
/**
 * The ink to put on a fill.
 *
 * Candidates are tried in preference order — the caller's wish first, then the
 * theme's own ink and paper, then plain black and white — and the first that
 * satisfies *both* contrast and dark-canvas consistency wins. Only if nothing
 * satisfies both does the best-contrast AA candidate win, and only if nothing
 * even reaches AA does it fall back to whichever of black and white is further
 * away. That ordering is what keeps a generated palette looking like the theme
 * instead of looking like a contrast checker.
 */
export function inkFor(
  fill: string | Gradient,
  opts: {
    want?: string; ink?: string; paper?: string; min?: number;
    /** the opaque colour behind the shape — the page, or a container's fill */
    behind?: string;
    /** the fill's own alpha, 0…1; `fill: 'none'` implies 0 whatever this says */
    alpha?: number;
  } = {},
): string {
  const min = opts.min ?? AA;
  fill = seenFill(fill, opts.behind, opts.alpha);
  const cands = [opts.want, opts.ink, opts.paper, '#0B1F3A', '#FFFFFF', '#000000']
    .filter((c): c is string => !!c && c !== 'none' && isHex(c));
  const legible = cands.filter((c) => readableOn(c, fill, min));
  const safe = legible.filter((c) => darkSafe(c, fill));
  if (safe.length) return safe[0];
  if (legible.length) {
    const flat = typeof fill === 'string' ? fill : stopColours(fill)[0];
    return legible.sort((a, b) => contrast(b, flat) - contrast(a, flat))[0];
  }
  const flat = typeof fill === 'string' ? fill : stopColours(fill)[0];
  return contrast('#000000', flat) >= contrast('#FFFFFF', flat) ? '#000000' : '#FFFFFF';
}

/**
 * Nudge a fill until some ink can legally sit on it.
 *
 * Rather than give up on a colour the generator wanted, walk its OKLab
 * lightness away from the mid-tones — which is where every unreadable colour
 * lives — keeping hue and chroma. `toward` says which way: 'light' produces a
 * tint for dark text, 'dark' a strong fill for white text, and 'auto' picks
 * whichever direction the colour is already closer to. The walk is bounded, so
 * this is a repair, not a search.
 */
export function repairFill(
  fill: string,
  ink: string,
  toward: 'light' | 'dark' | 'auto' = 'auto',
  min = AA,
): string {
  if (!isHex(fill)) return fill;
  if (pairOk(ink, fill, min)) return fill;
  const lch = hexToOklch(fill);
  if (!lch) return fill;
  const dir = toward === 'auto' ? (luminance(ink) > 0.4 ? 'dark' : 'light') : toward;
  const step = dir === 'light' ? 0.02 : -0.02;
  let best = fill, bestScore = -Infinity;
  for (let i = 1; i <= 40; i++) {
    const L = lch.L + step * i;
    if (L <= 0.04 || L >= 0.99) break;
    const c = oklchToHex({ ...lch, L });
    if (pairOk(ink, c, min)) return c;
    const score = Math.min(contrast(ink, c), 21) + (darkSafe(ink, c) ? 5 : 0);
    if (score > bestScore) { bestScore = score; best = c; }
  }
  return best;
}

/**
 * The two colours a fill implies for its own furniture.
 *
 * A border and a shadow are not independent design decisions — a shape whose
 * outline was picked separately from its fill is the single commonest way a
 * diagram looks amateur. The border is the fill pushed towards its own ink
 * (same hue, darker, still clearly related); the shadow is the fill's hue at
 * very low lightness, so a coloured card casts a shadow tinted by itself
 * rather than a generic grey smudge.
 */
export function furnitureFor(fill: string, canvasBg = '#FFFFFF'): { stroke: string; shadow: string } {
  const lch = hexToOklch(fill);
  if (!lch) return { stroke: '#94A3B8', shadow: 'rgba(11,31,58,0.13)' };
  const light = hslLightness(fill) >= 0.62;
  // A light fill needs a border darker than itself; a strong fill needs one
  // that reads as an edge without turning black, so it goes *slightly* darker
  // and slightly more saturated instead.
  const stroke = light
    ? oklchToHex({ L: Math.max(0.42, lch.L - 0.30), C: Math.min(0.16, lch.C * 1.9 + 0.02), h: lch.h })
    : oklchToHex({ L: Math.max(0.22, lch.L - 0.12), C: Math.min(0.2, lch.C * 1.05), h: lch.h });
  // the shadow is tinted by the fill, then pulled a little towards the page so
  // it reads as a shadow *on this ground* rather than a black hole
  const shadow = mix(oklchToHex({ L: 0.22, C: Math.min(0.08, lch.C * 0.5), h: lch.h }), canvasBg, 0.12);
  return { stroke, shadow };
}

// ───────────────────────────────────────────────────── set-level checks
export interface SeparationReport {
  ok: boolean;
  /** the smallest CIEDE2000 between any two members, in normal vision */
  minDeltaE: number;
  /** the smallest across normal vision and all three dichromacies */
  minCvdDeltaE: number;
  worstPair: [string, string];
}

/** Measure how well a set of colours separates, including under CVD. */
export function separation(colours: string[], floor = MIN_CATEGORICAL_DE): SeparationReport {
  let minDE = Infinity, minCvd = Infinity;
  let worst: [string, string] = [colours[0] ?? '#000000', colours[1] ?? '#FFFFFF'];
  for (let i = 0; i < colours.length; i++) {
    for (let j = i + 1; j < colours.length; j++) {
      minDE = Math.min(minDE, deltaE(colours[i], colours[j]));
      const w = worstDeltaE(colours[i], colours[j]);
      if (w < minCvd) { minCvd = w; worst = [colours[i], colours[j]]; }
    }
  }
  if (!Number.isFinite(minDE)) { minDE = Infinity; minCvd = Infinity; }
  return { ok: minCvd >= floor, minDeltaE: minDE, minCvdDeltaE: minCvd, worstPair: worst };
}

/**
 * Grey a fill out for a legend or a preview without losing its identity —
 * used by the "before" side of a preview so the change is what the eye reads.
 */
export const desaturateTo = (c: string, l: number): string => withLightness(c, l);
