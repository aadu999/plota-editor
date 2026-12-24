/**
 * Document palette extraction and brand palette import.
 *
 * Two directions across the same boundary:
 *
 *   • **out** — "what colours is this diagram actually made of?" Answered by
 *     clustering the fills the document paints, weighted by the *area* each
 *     covers rather than the number of shapes, because a single large plane
 *     defines a diagram's colour far more than nine small chips do.
 *   • **in** — "use these five colours." A brand palette arrives as whatever
 *     someone had to hand: a list of hexes, a CSS custom-property block, a
 *     Figma-style JSON dump. It is parsed leniently, sorted into the seven
 *     semantic families the theme system already understands, and handed to
 *     `buildTheme`, which is what guarantees the imported palette comes out as
 *     a *complete, AA-checked* theme rather than five loose swatches.
 */
import type { Doc, DNode, Theme } from '../engine/types';
import { rgbToOklab, oklabToRgb, parseHex, toHex, deltaE, isHex, hexToOklch, oklchToHex, luminance } from './space';
import { effectiveFill } from './gradient';

// ───────────────────────────────────────────── extraction
export interface PaletteEntry {
  colour: string;
  /** share of coloured area this colour covers, 0…1 */
  weight: number;
  nodeIds: string[];
}

const nodesOf = (doc: Doc): DNode[] =>
  (doc.order?.length ? doc.order : Object.keys(doc.nodes ?? {}))
    .map((id) => doc.nodes?.[id]).filter((n): n is DNode => !!n);

/**
 * The `n` colours a document is really made of.
 *
 * k-means in OKLab, seeded deterministically by area so the same document
 * always yields the same palette in the same order. OKLab rather than RGB
 * because the centroid of two RGB colours is frequently a colour that looks
 * like neither of them, and a palette entry nobody recognises is useless.
 */
export function extractPalette(doc: Doc, n = 5): PaletteEntry[] {
  const samples: Array<{ c: string; w: number; id: string }> = [];
  for (const node of nodesOf(doc)) {
    const base = doc.theme?.node?.[node.styleKey ?? node.kind] ?? {};
    const fill = effectiveFill({ ...base, ...(node.style ?? {}) }, doc.theme?.canvasBg ?? '#FFFFFF');
    if (!fill) continue;
    samples.push({ c: fill, w: Math.max(1, node.w * node.h), id: node.id });
  }
  if (!samples.length) return [];

  const total = samples.reduce((a, s) => a + s.w, 0);
  const distinct: Array<{ c: string; w: number }> = [];
  for (const s of samples) {
    const hit = distinct.find((d) => d.c === s.c);
    if (hit) hit.w += s.w; else distinct.push({ c: s.c, w: s.w });
  }
  distinct.sort((a, b) => b.w - a.w);
  const k = Math.max(1, Math.min(n, distinct.length));

  // seed with the k heaviest colours that are not already near a seed
  const seeds: string[] = [];
  for (const d of distinct) {
    if (seeds.length >= k) break;
    if (seeds.every((s) => deltaE(s, d.c) > 8)) seeds.push(d.c);
  }
  while (seeds.length < k) seeds.push(distinct[seeds.length].c);

  let centres = seeds.slice();
  for (let iter = 0; iter < 12; iter++) {
    const sums = centres.map(() => ({ L: 0, a: 0, b: 0, w: 0 }));
    for (const s of samples) {
      let best = 0, bd = Infinity;
      centres.forEach((c, i) => { const d = deltaE(c, s.c); if (d < bd) { bd = d; best = i; } });
      const lab = rgbToOklab(parseHex(s.c) as [number, number, number]);
      sums[best].L += lab.L * s.w; sums[best].a += lab.a * s.w; sums[best].b += lab.b * s.w;
      sums[best].w += s.w;
    }
    const next = centres.map((c, i) => (sums[i].w
      ? toHex(oklabToRgb({ L: sums[i].L / sums[i].w, a: sums[i].a / sums[i].w, b: sums[i].b / sums[i].w }))
      : c));
    if (next.every((c, i) => c === centres[i])) { centres = next; break; }
    centres = next;
  }

  const out: PaletteEntry[] = centres.map((c) => ({ colour: c, weight: 0, nodeIds: [] }));
  for (const s of samples) {
    let best = 0, bd = Infinity;
    centres.forEach((c, i) => { const d = deltaE(c, s.c); if (d < bd) { bd = d; best = i; } });
    out[best].weight += s.w / total;
    out[best].nodeIds.push(s.id);
  }
  return out.filter((e) => e.nodeIds.length).sort((a, b) => b.weight - a.weight);
}

// ───────────────────────────────────────────── brand import
/**
 * Pull every colour out of whatever was pasted.
 *
 * Deliberately lenient — the input is a copy-paste from a brand book, a
 * stylesheet or a design-token JSON, and rejecting it for being the wrong
 * shape would just mean the feature never gets used. Order is preserved and
 * near-duplicates are dropped, because brand palettes routinely list the same
 * colour twice under two names.
 */
export function parseBrandPalette(text: string): string[] {
  const out: string[] = [];
  const add = (hex: string): void => {
    const c = parseHex(hex);
    if (!c) return;
    const h = toHex(c);
    if (!out.some((e) => deltaE(e, h) < 2)) out.push(h);
  };
  for (const m of text.matchAll(/#[0-9a-f]{3}(?:[0-9a-f]{3})?\b/gi)) add(m[0]);
  for (const m of text.matchAll(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/gi)) {
    add(toHex([Number(m[1]), Number(m[2]), Number(m[3])]));
  }
  return out;
}

/**
 * Sort an arbitrary palette into the seven families a theme spec needs.
 *
 * Each family is claimed by the input colour closest to its canonical hue,
 * with the "closest" measured in hue *and* chroma so a near-grey never wins a
 * chromatic family. Families nothing claims keep the reference theme's own
 * colour, which is why a two-colour brand palette still produces a whole
 * theme instead of a hole where danger red should be.
 */
export interface BrandFamilies {
  primary: string; info: string; success: string; warning: string;
  danger: string; accent2: string; neutral: string;
  /** which families actually came from the input, for the confirmation UI */
  claimed: string[];
}

const CANON: Array<[keyof Omit<BrandFamilies, 'claimed'>, number]> = [
  ['danger', 25], ['warning', 70], ['success', 145], ['info', 200],
  ['primary', 255], ['accent2', 310],
];

export function brandFamilies(colours: string[], fallback: BrandFamilies): BrandFamilies {
  const usable = colours.filter(isHex).map((c) => toHex(parseHex(c) as [number, number, number]));
  const chromatic = usable.filter((c) => (hexToOklch(c)?.C ?? 0) >= 0.045);
  const greys = usable.filter((c) => (hexToOklch(c)?.C ?? 0) < 0.045);

  const out: BrandFamilies = { ...fallback, claimed: [] };
  const taken = new Set<string>();
  for (const [family, hue] of CANON) {
    let best = '', bd = Infinity;
    for (const c of chromatic) {
      if (taken.has(c)) continue;
      const lch = hexToOklch(c);
      if (!lch) continue;
      const dh = Math.min(Math.abs(lch.h - hue), 360 - Math.abs(lch.h - hue));
      if (dh < bd) { bd = dh; best = c; }
    }
    // 55° is about where "this is the brand's blue" stops being true
    if (best && bd <= 55) {
      taken.add(best);
      out[family] = normaliseFamily(best);
      out.claimed.push(family);
    }
  }
  // the brand's own primary wins outright if nothing claimed primary
  if (!out.claimed.includes('primary') && chromatic.length) {
    out.primary = normaliseFamily(chromatic[0]);
    out.claimed.push('primary');
  }
  if (greys.length) {
    out.neutral = normaliseFamily(greys.sort((a, b) => Math.abs(luminance(a) - 0.18) - Math.abs(luminance(b) - 0.18))[0]);
    out.claimed.push('neutral');
  }
  return out;
}

/**
 * A theme family is a *mid* colour: `buildTheme` generates the whole tonal ramp
 * from it, and it can only do that if what it is handed is genuinely a mid
 * tone. A brand's near-black navy or pastel pink is pulled back into range
 * here, keeping its hue, so importing a palette of pastels does not produce a
 * theme where every tint is white.
 */
function normaliseFamily(c: string): string {
  const lch = hexToOklch(c);
  if (!lch) return c;
  const L = Math.min(0.62, Math.max(0.38, lch.L));
  const C = Math.max(0.05, lch.C);
  return oklchToHex({ L, C, h: lch.h });
}

/** The nine-slot accent series a `Theme.palette` carries, in its fixed order. */
export const paletteFromFamilies = (f: BrandFamilies, deep: string, bright: string): string[] =>
  [f.primary, f.info, f.success, f.warning, f.danger, f.accent2, f.neutral, deep, bright];

/** Read a theme back into the family shape, for use as the import fallback. */
export function familiesOfTheme(theme: Theme): BrandFamilies {
  const p = theme.palette ?? [];
  const at = (i: number, d: string): string => (isHex(p[i]) ? p[i] : d);
  return {
    primary: at(0, '#0F4C81'), info: at(1, '#0E4C6B'), success: at(2, '#15803D'),
    warning: at(3, '#B45309'), danger: at(4, '#B91C1C'), accent2: at(5, '#6D28D9'),
    neutral: at(6, '#4B5C6E'), claimed: [],
  };
}
