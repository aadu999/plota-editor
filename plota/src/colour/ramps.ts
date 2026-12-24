/**
 * Colour ramps derived from the active theme.
 *
 * Nothing in this file invents a hue. Every ramp starts from colours the theme
 * already declares — `theme.palette` and the semantic families behind it — and
 * varies them in OKLCh. That is the whole reason a generated palette looks
 * like it belongs to the document rather than like a chart library was bolted
 * on: switch to Ultraviolet and "Colour by role" comes out violet.
 *
 * Three kinds of scale, because there are three kinds of data:
 *
 *   • **sequential** — ordered data with one end (a count, a rank, a depth).
 *     One hue, stepped in lightness.
 *   • **diverging** — ordered data with a meaningful middle (a variance, a
 *     delta, a score around a target). Two hues meeting at a pale pivot.
 *   • **categorical** — unordered classes. Hue does the work, and the members
 *     are chosen by a search that maximises the *worst* separation across
 *     normal vision and all three dichromacies, so the scale is colour-blind
 *     safe by construction rather than by inspection.
 *
 * The one structural subtlety is the **dead band**. Text has to clear WCAG AA
 * on its own fill, and the dark canvas remaps surfaces above HSL L 0.72 and
 * ink below HSL L 0.5. Between "too dark for black text" and "too light for
 * white text" there is a range of lightness that no ink can legally sit on. A
 * naive ramp walks straight through it. These ramps step *over* it: the light
 * half stays above it with dark ink, the strong half below it with white ink,
 * and the ordering stays monotone either way.
 */
import type { Theme } from '../engine/types';
import {
  hexToOklch, oklchToHex, hslLightness, contrast, AA, isHex, mix, deltaE, worstDeltaE,
  luminance as luminanceOf,
} from './space';
import {
  inkFor, furnitureFor, darkSafe, DARK_SURFACE_MIN_L, MIN_SEQUENTIAL_DE,
} from './guardrails';

export type ScaleKind = 'sequential' | 'diverging' | 'categorical';

/** A fill and everything that must travel with it. */
export interface Swatch {
  fill: string;
  ink: string;
  stroke: string;
  /** optional caption for legends and previews */
  label?: string;
}

// ───────────────────────────────────────────── the theme's own colours
export interface ThemeColours {
  primary: string; info: string; success: string; warning: string; danger: string;
  accent2: string; neutral: string; deep: string; bright: string;
  paper: string; ink: string; inkOnDark: string;
}

/**
 * Read a theme's palette as named roles.
 *
 * `theme.palette` is a nine-colour series in a fixed order — every built-in
 * theme is generated from the reference theme, so the order is a contract, not
 * a coincidence. Reading it by position keeps this feature working for a theme
 * imported from a brand palette, which has the same nine slots and no other
 * metadata.
 */
export function themeColours(theme: Theme): ThemeColours {
  const p = theme.palette ?? [];
  const at = (i: number, fallback: string): string => (isHex(p[i]) ? p[i].toUpperCase() : fallback);
  return {
    primary: at(0, '#0F4C81'),
    info: at(1, '#0E4C6B'),
    success: at(2, '#15803D'),
    warning: at(3, '#B45309'),
    danger: at(4, '#B91C1C'),
    accent2: at(5, '#6D28D9'),
    neutral: at(6, '#4B5C6E'),
    deep: at(7, '#0B1F3A'),
    bright: at(8, '#5EDCF5'),
    paper: isHex(theme.canvasBg) ? theme.canvasBg.toUpperCase() : '#FFFFFF',
    ...themeInks(theme),
  };
}

/**
 * A theme's two inks: the one it writes on light surfaces and the one it
 * writes on dark ones.
 *
 * Not read off a single node — on a dark theme like Midnight the process box
 * is dark and its `color` is the *light* ink, so "the theme's ink" taken from
 * one key is whichever ink that key happened to need. Both are wanted here
 * regardless of which way round the theme is, so the whole node table is
 * scanned and the extremes taken. A generated tint needs to know what dark ink
 * is available even in a theme that never uses one.
 */
function themeInks(theme: Theme): { ink: string; inkOnDark: string } {
  const seen: string[] = [];
  for (const s of Object.values(theme.node ?? {})) {
    for (const c of [s?.color, s?.bodyColor]) if (c && isHex(c)) seen.push(c.toUpperCase());
  }
  const byLum = seen.slice().sort((a, b) => luminanceOf(a) - luminanceOf(b));
  const darkest = byLum[0];
  const lightest = byLum[byLum.length - 1];
  return {
    ink: darkest && luminanceOf(darkest) < 0.18 ? darkest : '#0B1F3A',
    inkOnDark: lightest && luminanceOf(lightest) > 0.6 ? lightest : '#FFFFFF',
  };
}

/** Wrap a fill in the ink and border that belong with it. */
export function swatchOf(fill: string, tc: ThemeColours, label?: string): Swatch {
  const ink = inkFor(fill, { ink: tc.ink, paper: tc.inkOnDark });
  const { stroke } = furnitureFor(fill, tc.paper);
  return label === undefined ? { fill, ink, stroke } : { fill, ink, stroke, label };
}

// ───────────────────────────────────────────── the dead band
/** A little above the dark-canvas surface threshold, so rounding cannot cross it. */
const LIGHT_MIN_HSL = DARK_SURFACE_MIN_L + 0.015;

/**
 * The OKLab lightness range a hue can occupy as a *light tint carrying dark
 * text*: light enough that dark mode dims it, dark enough to still be a
 * colour. Found by bisection because the mapping from OKLab L to HSL L depends
 * on hue and chroma and has no closed form worth writing down.
 */
function lightSpan(h: number, C: number, ink: string): [number, number] {
  const ok = (L: number): boolean => {
    const c = oklchToHex({ L, C, h });
    return hslLightness(c) >= LIGHT_MIN_HSL && contrast(ink, c) >= AA;
  };
  let lo = 0.5, hi = 0.99;
  if (!ok(hi)) return [0.94, 0.99];
  for (let i = 0; i < 22; i++) {
    const mid = (lo + hi) / 2;
    if (ok(mid)) hi = mid; else lo = mid;
  }
  return [Math.min(hi + 0.005, 0.965), 0.985];
}

/**
 * The OKLab lightness range a hue can occupy as a *strong fill carrying light
 * text*: dark enough that white clears AA, not so dark it is black.
 */
function strongSpan(h: number, C: number, paper: string): [number, number] {
  const ok = (L: number): boolean => {
    const c = oklchToHex({ L, C, h });
    return hslLightness(c) < DARK_SURFACE_MIN_L && contrast(paper, c) >= AA;
  };
  let lo = 0.2, hi = 0.9;
  if (!ok(lo)) return [0.30, 0.46];
  for (let i = 0; i < 22; i++) {
    const mid = (lo + hi) / 2;
    if (ok(mid)) lo = mid; else hi = mid;
  }
  return [0.34, Math.max(0.40, lo - 0.005)];
}

/** A light tint of a hue that dark text can sit on. `t` 0 = palest, 1 = deepest tint. */
export function tintOf(seed: string, t: number, tc: ThemeColours): string {
  const lch = hexToOklch(seed);
  if (!lch) return seed;
  const C = Math.min(lch.C, 0.075) * (0.45 + 0.55 * t);
  const [deepest, palest] = lightSpan(lch.h, C, tc.ink);
  return oklchToHex({ L: palest + (deepest - palest) * t, C, h: lch.h });
}

/** A strong fill of a hue that light text can sit on. `t` 0 = lightest, 1 = deepest. */
export function shadeOf(seed: string, t: number, tc: ThemeColours): string {
  const lch = hexToOklch(seed);
  if (!lch) return seed;
  const C = Math.max(0.045, Math.min(lch.C, 0.19));
  const [lo, hi] = strongSpan(lch.h, C, tc.inkOnDark);
  return oklchToHex({ L: hi - (hi - lo) * t, C, h: lch.h });
}

// ───────────────────────────────────────────── sequential
/**
 * How far apart consecutive steps of an `n`-step sequential ramp can be held.
 *
 * The band a tint may occupy is bounded on both sides — pale enough that dark
 * ink clears AA, dark enough that the dark canvas still dims it — and so is
 * the band a strong fill may occupy. Those two bands have a finite perceptual
 * length, so a nine-step scale simply cannot hold the same step size as a
 * three-step one. Rather than pretend otherwise, the guarantee is published as
 * a function of the count, exactly as `categoricalFloor` is; the numbers are
 * the measured worst case over every built-in theme, rounded down.
 */
export function sequentialFloor(n: number): number {
  if (n <= 2) return 18;
  if (n <= 3) return 15;
  if (n <= 5) return 8.5;
  if (n <= 7) return MIN_SEQUENTIAL_DE;
  if (n <= 9) return 4.2;
  if (n <= 12) return 3.2;
  return 2.2;
}

/** Samples per band. Fine enough that the placement is not visibly quantised. */
const BAND_SAMPLES = 192;

/**
 * Take `k` colours from an ordered candidate list, as far apart as they can be.
 *
 * Binary-searches the largest spacing `d` for which a greedy walk still finds
 * `k` candidates, then walks it once more at that spacing. Greedy-earliest is
 * optimal for max–min selection on a monotone path, so this is the best `k`
 * steps the band admits, not merely a good guess — which matters, because the
 * number it achieves is the number `sequentialFloor` promises.
 */
function spreadPick(cands: string[], k: number): string[] {
  if (k <= 0) return [];
  if (k === 1) return [cands[Math.floor(cands.length / 2)]];
  const walk = (d: number): string[] => {
    const out = [cands[0]];
    for (const c of cands) if (deltaE(c, out[out.length - 1]) >= d) out.push(c);
    return out;
  };
  let lo = 0, hi = 60;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (walk(mid).length >= k) lo = mid; else hi = mid;
  }
  return walk(lo).slice(0, k);
}

/** The spacing `spreadPick` would achieve for `k` — Infinity when k < 2. */
function spreadGap(cands: string[], k: number): number {
  if (k <= 1) return Infinity;
  const picked = spreadPick(cands, k);
  if (picked.length < k) return 0;
  let m = Infinity;
  for (let i = 1; i < picked.length; i++) m = Math.min(m, deltaE(picked[i], picked[i - 1]));
  return m;
}

/** Memoised ramps — see the note in `sequentialRamp`. */
const seqCache = new Map<string, Swatch[]>();

/**
 * `n` ordered steps in one hue, palest first.
 *
 * The steps are split across the dead band: some are tints carrying dark ink,
 * the rest strong fills carrying light ink. Lightness still falls monotonically
 * across the join, so the scale reads as ordered even though the ink flips
 * partway — which is what every ColorBrewer sequential scale does, and for the
 * same reason.
 *
 * Where the join falls is *measured*, not assumed. A hue whose tint band is
 * roomy and whose strong band is cramped should spend more of the ramp above
 * the join, and the reverse for a hue like the greyscale theme's, where nearly
 * all the perceptual room is below it. Splitting down the middle regardless —
 * which is what this did first — collapsed steps to ΔE 4 on half the themes.
 */
export function sequentialRamp(seed: string, n: number, tc: ThemeColours): Swatch[] {
  const count = Math.max(1, Math.min(24, Math.round(n)));
  // the max–min search is a few thousand ΔE evaluations; a ramp is asked for
  // once per render of every legend, panel and preview that shows it
  const ck = `${seed}|${count}|${tc.ink}|${tc.inkOnDark}|${tc.paper}`;
  const hit = seqCache.get(ck);
  if (hit) return hit;
  if (count === 1) return [swatchOf(tintOf(seed, 0.6, tc), tc)];
  const at = (f: (t: number) => string): string[] =>
    Array.from({ length: BAND_SAMPLES }, (_, i) => f(i / (BAND_SAMPLES - 1)));
  const tints = at((t) => tintOf(seed, t, tc));
  const shades = at((t) => shadeOf(seed, t, tc));

  // choose the join: the split whose worse half is best off, preferring a
  // balanced ramp when two splits tie
  const centre = Math.ceil(count / 2);
  let bestK = centre, bestScore = -1, bestBias = Infinity;
  for (let kl = 1; kl < count; kl++) {
    const score = Math.min(spreadGap(tints, kl), spreadGap(shades, count - kl));
    const bias = Math.abs(kl - centre);
    if (score > bestScore + 1e-9 || (Math.abs(score - bestScore) <= 1e-9 && bias < bestBias)) {
      bestScore = score; bestBias = bias; bestK = kl;
    }
  }
  const fills = [...spreadPick(tints, bestK), ...spreadPick(shades, count - bestK)];
  const out = fills.map((c) => swatchOf(c, tc));
  if (seqCache.size > 512) seqCache.clear();
  seqCache.set(ck, out);
  return out;
}

// ───────────────────────────────────────────── diverging
/**
 * `n` steps running from one hue through a near-neutral pivot to another.
 *
 * Used when the data has a middle that means something — "on target", "no
 * change", "zero". Both arms are built by the same sequential machinery so the
 * two sides are lightness-symmetric about the pivot, which is what stops a
 * diverging scale from silently implying that one side is more important.
 */
/** How far apart the two deep ends of a diverging scale must stay under CVD. */
const DIVERGING_END_DE = 21;

/** The deepest fill an arm grown from `seed` will reach. */
const armEnd = (seed: string, tc: ThemeColours): string =>
  shadeOf(seed, 1, tc);

/**
 * A high seed whose deep end a colour-blind reader can tell from the low one.
 *
 * A diverging scale says "these two directions are opposite"; if its ends
 * collapse, it says nothing at all. Two theme roles often *do* collapse —
 * red/green is the classic, and an achromatic theme's `danger` and `info` are
 * the same grey — so when the seeds the caller offered cannot carry the scale,
 * the hue is rotated away until it can. Deterministic: the rotations are tried
 * in a fixed order and the first that clears the floor wins, with the best of
 * a bad set as the fallback.
 */
function separableHigh(low: string, high: string, tc: ThemeColours): string {
  const end = armEnd(low, tc);
  if (worstDeltaE(end, armEnd(high, tc)) >= DIVERGING_END_DE) return high;
  const base = hexToOklch(low);
  if (!base) return high;
  let best = high, bestD = worstDeltaE(end, armEnd(high, tc));
  // fan out from the complement, so the replacement is still the hue a reader
  // would expect on the other side of the pivot whenever that hue works
  for (let step = 0; step <= 12; step++) {
    for (const turn of step === 0 ? [180] : [180 + step * 15, 180 - step * 15]) {
      for (const C of [0.16, 0.13, 0.19]) {
        const cand = oklchToHex({ L: 0.5, C, h: ((base.h + turn) % 360 + 360) % 360 });
        const d = worstDeltaE(end, armEnd(cand, tc));
        if (d >= DIVERGING_END_DE) return cand;
        if (d > bestD) { best = cand; bestD = d; }
      }
    }
  }
  return best;
}

/**
 * `n` steps running from one hue through a near-neutral pivot to another.
 *
 * Used when the data has a middle that means something — "on target", "no
 * change", "zero". Both arms are built by the same sequential machinery so the
 * two sides are lightness-symmetric about the pivot, which is what stops a
 * diverging scale from silently implying that one side is more important.
 */
export function divergingRamp(low: string, high: string, n: number, tc: ThemeColours): Swatch[] {
  const count = Math.max(3, Math.min(24, Math.round(n)));
  const half = Math.floor(count / 2);
  const odd = count % 2 === 1;
  const top = separableHigh(low, high, tc);
  const arm = (seed: string): string[] => {
    const a = sequentialRamp(seed, half + 1, tc).map((s) => s.fill);
    return a.slice(a.length - half);      // drop the palest, the pivot covers it
  };
  const lowArm = arm(low).reverse();      // deepest → nearest the pivot
  const highArm = arm(top);               // nearest the pivot → deepest
  const pivot = mix(tintOf(low, 0, tc), tintOf(top, 0, tc), 0.5);
  const fills = odd ? [...lowArm, pivot, ...highArm] : [...lowArm, ...highArm];
  return fills.map((c) => swatchOf(c, tc));
}

// ───────────────────────────────────────────── categorical
/**
 * Candidate fills for a categorical scale.
 *
 * Two lightness classes per hue, because hue alone is not enough: two hues a
 * dichromat cannot separate are often separable by lightness, and a scale that
 * varies both survives being photocopied as well as being colour-blind. The
 * hue wheel is anchored on the theme's primary so the first class out of the
 * search is the theme's own colour.
 */
function categoricalCandidates(tc: ThemeColours): string[] {
  const base = hexToOklch(tc.primary)?.h ?? 250;
  const out: string[] = [];
  for (let i = 0; i < 24; i++) {
    const h = (base + i * 15) % 360;
    const strong = oklchToHex({ L: 0.5, C: 0.17, h });
    const soft = oklchToHex({ L: 0.7, C: 0.10, h });
    out.push(shadeOf(strong, 0.75, tc), shadeOf(strong, 0.15, tc));
    out.push(tintOf(soft, 1, tc), tintOf(soft, 0.35, tc));
  }
  return [...new Set(out)];
}

/** Memoised worst-case CVD distance — the search asks for the same pair often. */
const wdCache = new Map<string, number>();
function wd(a: string, b: string): number {
  const k = a < b ? a + b : b + a;
  let v = wdCache.get(k);
  if (v === undefined) { v = worstDeltaE(a, b); wdCache.set(k, v); }
  return v;
}

/** The set's weakest link: the smallest worst-case distance between any pair. */
function setFloor(set: string[]): number {
  let m = Infinity;
  for (let i = 0; i < set.length; i++) {
    for (let j = i + 1; j < set.length; j++) m = Math.min(m, wd(set[i], set[j]));
  }
  return m;
}

/**
 * The separation a categorical scale of `n` classes is held to.
 *
 * It has to fall with `n`, and pretending otherwise would just mean the
 * guarantee was set at whatever twelve classes can manage. These numbers are
 * not aspirations — they are the measured floors this search actually achieves
 * across all nine built-in themes, rounded down, and `tests/colourRamps.test.mjs`
 * asserts them. Above twelve classes colour has stopped being a way to encode a
 * category at all and the UI says so rather than pretending.
 */
export function categoricalFloor(n: number): number {
  if (n <= 2) return 40;
  if (n <= 3) return 24;
  if (n <= 4) return 20;
  if (n <= 6) return 14;
  if (n <= 8) return 11;
  if (n <= 10) return 9;
  if (n <= 12) return 7;
  return 5;
}

/**
 * `n` classes chosen so the *worst* pair, across normal vision and all three
 * dichromacies, is as separated as possible.
 *
 * Two phases. First a farthest-point greedy walk seeded with the theme's own
 * primary, which gets most of the way there and puts the theme's colour first.
 * Then a bounded local search that tries swapping each class for every other
 * candidate and keeps a swap only when it lifts the *floor* of the whole set —
 * greedy alone leaves 20-30 % on the table at eight classes, and it is exactly
 * the eight-class case where a palette stops being obviously safe.
 *
 * Deterministic: same theme and same `n`, same answer, every time — so a
 * re-run of "Colour by kind" does not reshuffle a diagram someone has already
 * read.
 */
export function categoricalRamp(n: number, tc: ThemeColours): Swatch[] {
  const count = Math.max(1, Math.min(20, Math.round(n)));
  const pool = categoricalCandidates(tc);
  const chosen: string[] = [shadeOf(tc.primary, 0.4, tc)];

  while (chosen.length < count) {
    let best = '', bestScore = -Infinity;
    for (const c of pool) {
      if (chosen.includes(c)) continue;
      let m = Infinity;
      for (const s of chosen) m = Math.min(m, wd(c, s));
      // ties broken by plain ΔE, so the result cannot depend on pool order
      const score = m * 1000 + Math.min(...chosen.map((s) => deltaE(c, s)));
      if (score > bestScore) { bestScore = score; best = c; }
    }
    if (!best) break;
    chosen.push(best);
  }

  if (chosen.length > 2) {
    const work = chosen.slice();
    for (let pass = 0; pass < 6; pass++) {
      let improved = false;
      for (let i = 1; i < work.length; i++) {          // index 0 is the theme's own colour
        const trial = work.slice();
        let bestC = work[i], bestScore = setFloor(work);
        for (const c of pool) {
          if (work.includes(c)) continue;
          trial[i] = c;
          const sc = setFloor(trial);
          if (sc > bestScore + 1e-9) { bestScore = sc; bestC = c; }
        }
        if (bestC !== work[i]) { work[i] = bestC; improved = true; }
      }
      if (!improved) break;
    }
    chosen.splice(0, chosen.length, ...work);
  }

  return chosen.slice(0, count).map((c) => swatchOf(c, tc));
}

// ───────────────────────────────────────────── semantics
/**
 * The four colours that are *reserved*.
 *
 * Green, amber and red mean something in a diagram. Spending them on "the
 * third box in a row" is the single fastest way to make a diagram lie, so
 * every generator in this feature draws decoration from the categorical and
 * sequential ramps and takes these only when the node genuinely has that
 * meaning.
 */
export type Semantic = 'neutral' | 'success' | 'warning' | 'danger' | 'info' | 'accent';

export function semanticSwatch(kind: Semantic, tc: ThemeColours, strength: 'tint' | 'strong' = 'strong'): Swatch {
  const seed = kind === 'success' ? tc.success
    : kind === 'warning' ? tc.warning
      : kind === 'danger' ? tc.danger
        : kind === 'info' ? tc.info
          : kind === 'accent' ? tc.accent2
            : tc.neutral;
  return swatchOf(strength === 'tint' ? tintOf(seed, 0.75, tc) : shadeOf(seed, 0.4, tc), tc);
}

// ───────────────────────────────────────────── scale choice
export interface ScaleChoice {
  kind: ScaleKind;
  /** why, in one line, for the preview UI */
  reason: string;
  /** distinct values in the order the ramp should be applied to them */
  domain: string[];
  /** numeric bounds, when the data is numeric */
  min?: number;
  max?: number;
  /** the midpoint a diverging scale pivots on */
  pivot?: number;
}

/** Words that mean "this string is really an ordinal", lowest first. */
const ORDINAL_SETS: string[][] = [
  ['none', 'low', 'medium', 'high', 'critical'],
  ['low', 'medium', 'high'],
  ['xs', 's', 'm', 'l', 'xl'],
  ['p4', 'p3', 'p2', 'p1', 'p0'],
  ['t4', 't3', 't2', 't1'],
  ['cold', 'warm', 'hot'],
  ['draft', 'review', 'approved', 'published'],
  ['todo', 'doing', 'blocked', 'done'],
  ['never', 'rarely', 'sometimes', 'often', 'always'],
  ['red', 'amber', 'green'],
];

const numeric = (v: string): number => {
  const m = /^-?\d+(\.\d+)?$/.exec(v.trim().replace(/[,%£$€\s]/g, ''));
  return m ? Number(m[0]) : NaN;
};

/**
 * Pick the right kind of scale from the data itself.
 *
 * The rules, in order, and each one is there because getting it wrong produces
 * a specific, recognisable kind of bad diagram:
 *
 *   • all-numeric and straddling zero → **diverging** about zero. A sequential
 *     ramp over −40…+40 hides the sign, which is the only thing anyone cares
 *     about in that data.
 *   • all-numeric otherwise → **sequential**. Categorical colours over a
 *     continuous measure invent classes that are not there.
 *   • a recognised ordinal vocabulary (low/medium/high, P1…P4) →
 *     **sequential**, ordered by the vocabulary rather than alphabetically,
 *     because "High" sorting before "Low" is how ordered data ends up with a
 *     random ramp.
 *   • anything else → **categorical**, values in first-seen order so a
 *     re-run does not reshuffle the diagram.
 */
export function chooseScale(values: Array<string | number | boolean>): ScaleChoice {
  const raw = values.map((v) => (typeof v === 'boolean' ? (v ? 'true' : 'false') : String(v)))
    .map((v) => v.trim()).filter((v) => v !== '');
  const uniq: string[] = [];
  for (const v of raw) if (!uniq.includes(v)) uniq.push(v);
  if (!uniq.length) return { kind: 'categorical', reason: 'no values', domain: [] };

  const nums = uniq.map(numeric);
  if (nums.every((n) => Number.isFinite(n))) {
    const min = Math.min(...nums), max = Math.max(...nums);
    const sorted = [...uniq].sort((a, b) => numeric(a) - numeric(b));
    if (min < 0 && max > 0) {
      return {
        kind: 'diverging', domain: sorted, min, max, pivot: 0,
        reason: `numbers from ${min} to ${max}, crossing zero — diverging about 0`,
      };
    }
    return {
      kind: 'sequential', domain: sorted, min, max,
      reason: `numbers from ${min} to ${max} — sequential`,
    };
  }

  const lower = uniq.map((v) => v.toLowerCase());
  for (const set of ORDINAL_SETS) {
    if (lower.length >= 2 && lower.every((v) => set.includes(v))) {
      const domain = [...uniq].sort((a, b) => set.indexOf(a.toLowerCase()) - set.indexOf(b.toLowerCase()));
      return { kind: 'sequential', domain, reason: `ordered values (${set.join(' → ')}) — sequential` };
    }
  }

  const bools = new Set(lower);
  if (bools.size === 2 && [['true', 'false'], ['yes', 'no'], ['on', 'off']]
    .some((p) => p.every((x) => bools.has(x)))) {
    return { kind: 'categorical', domain: uniq, reason: 'two states — categorical' };
  }

  return {
    kind: 'categorical', domain: uniq,
    reason: `${uniq.length} distinct value${uniq.length === 1 ? '' : 's'}, no order — categorical`,
  };
}

/** Build the ramp a `ScaleChoice` asks for, sized to its domain. */
export function rampFor(choice: ScaleChoice, tc: ThemeColours): Swatch[] {
  const n = Math.max(1, choice.domain.length);
  if (choice.kind === 'sequential') return sequentialRamp(tc.primary, n, tc);
  if (choice.kind === 'diverging') return divergingRamp(tc.danger, tc.info, Math.max(3, n), tc);
  return categoricalRamp(n, tc);
}

/** True when every swatch in a set is legal to put on a document. */
export const rampIsSafe = (ramp: Swatch[]): boolean =>
  ramp.every((s) => contrast(s.ink, s.fill) >= AA && darkSafe(s.ink, s.fill));

/** The measured CVD floor of a categorical ramp — reported in the UI, asserted in tests. */
export const rampFloor = (ramp: Swatch[]): number => {
  const m = setFloor(ramp.map((s) => s.fill));
  return Number.isFinite(m) ? m : Infinity;
};
