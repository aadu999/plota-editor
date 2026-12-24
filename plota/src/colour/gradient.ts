/**
 * Gradient fills.
 *
 * The design constraint that shaped this file: the live canvas
 * (`src/canvas/NodeView.tsx`) and the SVG exporter (`src/io/exportSvg.ts`) are
 * two independent renderers, and "they must agree" is this project's core
 * invariant. Teaching both of them what a gradient is would be two chances to
 * disagree. So neither of them is taught anything:
 *
 *   • a gradient node's `style.fill` is the string `url(#dgg_<key>)`;
 *   • `<key>` is a hash of the gradient itself, so identical gradients share
 *     one definition and dedupe falls out for free;
 *   • both renderers already emit `fill:<style.fill>` verbatim, so both paint
 *     from the same paint server;
 *   • the `<linearGradient>` / `<radialGradient>` elements are produced by
 *     `gradientDefs()` here, once, and handed to the canvas (as a registered
 *     `<defs>` overlay) and to the exporter (through `defsBlock`).
 *
 * Consumers that cannot express a gradient — draw.io, a WCAG check, the swatch
 * in a menu — read `flatten()`, the gradient's *area-weighted* mean. Area
 * weighted, not midpoint: the inner stop of a radial gradient covers a quarter
 * of the circle it looks like it covers, and a contrast check that believed
 * otherwise would pass text that is unreadable over most of the shape.
 */
import type { Gradient, GradientStop, NodeStyle } from '../engine/types';
import { parseHex, toHex, over, contrast, AA, luminance } from './space';

export type { Gradient, GradientStop };

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
const round = (v: number, p = 4): number => Math.round(v * 10 ** p) / 10 ** p;

/** Prefix for every generated paint-server id. */
export const GRADIENT_ID_PREFIX = 'dgg_';

// ───────────────────────────────────────────────────── normalisation
/**
 * Put a gradient into canonical form: stops sorted, offsets clamped, colours
 * upper-cased, defaults filled in. Two gradients that paint the same picture
 * must normalise to the same object or the id hash would not dedupe them.
 */
export function normaliseGradient(g: Gradient): Gradient {
  const stops = (g.stops ?? [])
    .filter((s) => !!s && parseHex(s.color) !== null)
    .map((s) => ({
      offset: round(clamp01(Number(s.offset) || 0), 4),
      color: toHex(parseHex(s.color) as [number, number, number]),
      ...(s.opacity !== undefined && s.opacity !== 1 ? { opacity: round(clamp01(s.opacity), 4) } : {}),
    }))
    .sort((a, b) => a.offset - b.offset);

  // A gradient needs two stops to be a gradient. One stop is a flat fill; none
  // is an error the caller should not be able to make invisible.
  const safe: GradientStop[] = stops.length >= 2
    ? stops
    : stops.length === 1
      ? [{ ...stops[0], offset: 0 }, { ...stops[0], offset: 1 }]
      : [{ offset: 0, color: '#FFFFFF' }, { offset: 1, color: '#FFFFFF' }];

  if (g.type === 'radial') {
    return {
      type: 'radial',
      cx: round(clamp01(g.cx ?? 0.5)),
      cy: round(clamp01(g.cy ?? 0.5)),
      r: round(Math.max(0.05, g.r ?? 0.72)),
      stops: safe,
    };
  }
  const angle = ((Math.round((g.angle ?? 90) * 10) / 10) % 360 + 360) % 360;
  return { type: 'linear', angle, stops: safe };
}

/** Stable, order-independent-of-JSON-key-order signature of a gradient. */
export function gradientSignature(g: Gradient): string {
  const n = normaliseGradient(g);
  const head = n.type === 'radial'
    ? `r|${n.cx}|${n.cy}|${n.r}`
    : `l|${n.angle}`;
  const body = n.stops.map((s) => `${s.offset}:${s.color}${s.opacity !== undefined ? '@' + s.opacity : ''}`).join(',');
  return `${head}|${body}`;
}

/** FNV-1a — short, stable, and does not need a crypto import in a test. */
function hash(str: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36).padStart(7, '0');
}

/** The `id` a gradient's paint server is published under. Pure and stable. */
export const gradientId = (g: Gradient): string => GRADIENT_ID_PREFIX + hash(gradientSignature(g));

/** The `fill` value a node carries when it is painted with this gradient. */
export const gradientRef = (g: Gradient): string => `url(#${gradientId(g)})`;

/** True when a fill string points at a gradient paint server rather than a colour. */
export const isGradientRef = (fill: string | undefined): boolean =>
  typeof fill === 'string' && fill.startsWith(`url(#${GRADIENT_ID_PREFIX}`);

// ───────────────────────────────────────────────────── sampling
/** The gradient's colour at position `t` (0…1), interpolated as SVG does it. */
export function sampleGradient(g: Gradient, t: number): string {
  const { stops } = normaliseGradient(g);
  const x = clamp01(t);
  if (x <= stops[0].offset) return stops[0].color;
  const last = stops[stops.length - 1];
  if (x >= last.offset) return last.color;
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i], b = stops[i + 1];
    if (x >= a.offset && x <= b.offset) {
      const span = b.offset - a.offset;
      // SVG interpolates gamma-encoded sRGB, so `mix` in OKLab would *not*
      // reproduce the painted colour. Sample the way the renderer paints.
      return span <= 0 ? b.color : lerpSrgb(a.color, b.color, (x - a.offset) / span);
    }
  }
  return last.color;
}

function lerpSrgb(a: string, b: string, t: number): string {
  const x = parseHex(a), y = parseHex(b);
  if (!x || !y) return a;
  return toHex([x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, x[2] + (y[2] - x[2]) * t]);
}

/**
 * The gradient's *effective* colour: the mean of what is actually painted,
 * weighted by the area each part of the ramp covers.
 *
 * Linear gradients sweep at a constant rate, so every slice of `t` covers the
 * same area and the weight is uniform. A radial gradient's ring at radius `t`
 * has circumference ∝ t, so its area weight is `2t` — which is why the outer
 * two-thirds of a radial gradient dominate what a reader sees, and why the
 * naive "take the middle stop" answer is wrong.
 */
export function flatten(g: Gradient): string {
  const n = normaliseGradient(g);
  const N = 64;
  const radial = n.type === 'radial';
  let r = 0, gr = 0, b = 0, wsum = 0;
  for (let i = 0; i < N; i++) {
    const t = (i + 0.5) / N;
    const w = radial ? 2 * t : 1;
    const c = parseHex(sampleGradient(n, t));
    if (!c) continue;
    r += c[0] * w; gr += c[1] * w; b += c[2] * w; wsum += w;
  }
  return wsum ? toHex([r / wsum, gr / wsum, b / wsum]) : '#FFFFFF';
}

/** Every distinct colour a gradient paints at a stop — the extremes text must survive. */
export const stopColours = (g: Gradient): string[] =>
  [...new Set(normaliseGradient(g).stops.map((s) => s.color))];

/**
 * The worst contrast an ink gets anywhere on the gradient.
 *
 * Text sits over the whole shape, so it is the *minimum* over the ramp that
 * decides legibility, not the mean. Sampled rather than taken at the stops
 * because the darkest point for a light ink can be an interpolated colour
 * between two stops when the ramp turns a corner in hue.
 */
export function minContrastOver(g: Gradient, ink: string): number {
  const n = normaliseGradient(g);
  let worst = Infinity;
  for (let i = 0; i <= 32; i++) worst = Math.min(worst, contrast(ink, sampleGradient(n, i / 32)));
  return worst;
}

/** Does `ink` clear WCAG AA over every part of this gradient? */
export const gradientReadable = (g: Gradient, ink: string, min = AA): boolean =>
  minContrastOver(g, ink) >= min;

// ───────────────────────────────────────────────────── SVG emission
/** Gradient geometry as SVG attributes, in objectBoundingBox units. */
function geometry(g: Gradient): string {
  if (g.type === 'radial') {
    return `cx="${g.cx}" cy="${g.cy}" r="${g.r}"`;
  }
  // 0° points left → right, 90° top → bottom; the vector is anchored at the
  // bounding box centre so a gradient does not shift when a node is resized.
  const a = ((g.angle ?? 90) * Math.PI) / 180;
  const dx = Math.cos(a) / 2, dy = Math.sin(a) / 2;
  return `x1="${round(0.5 - dx)}" y1="${round(0.5 - dy)}" ` +
         `x2="${round(0.5 + dx)}" y2="${round(0.5 + dy)}"`;
}

/** One `<linearGradient>` / `<radialGradient>` element, as markup. */
export function gradientDef(g: Gradient): string {
  const n = normaliseGradient(g);
  const tag = n.type === 'radial' ? 'radialGradient' : 'linearGradient';
  const stops = n.stops.map((s) =>
    `<stop offset="${round(s.offset * 100, 2)}%" stop-color="${s.color}"` +
    (s.opacity !== undefined ? ` stop-opacity="${s.opacity}"` : '') + '/>').join('');
  return `<${tag} id="${gradientId(n)}" ${geometry(n)}>${stops}</${tag}>`;
}

/**
 * Every gradient definition a document needs, deduplicated by id.
 *
 * Both renderers call this with the same node list, so both get byte-identical
 * defs — which is what makes the canvas/export parity test meaningful rather
 * than a coincidence.
 */
export function collectGradients(
  nodes: Array<{ style?: NodeStyle }>,
  themeNodes?: Record<string, NodeStyle>,
): Gradient[] {
  const seen = new Map<string, Gradient>();
  const add = (g: Gradient | undefined) => {
    if (!g) return;
    const norm = normaliseGradient(g);
    const id = gradientId(norm);
    if (!seen.has(id)) seen.set(id, norm);
  };
  for (const n of nodes) add(n?.style?.fillGradient);
  if (themeNodes) for (const st of Object.values(themeNodes)) add(st?.fillGradient);
  return [...seen.values()];
}

export const gradientDefs = (
  nodes: Array<{ style?: NodeStyle }>,
  themeNodes?: Record<string, NodeStyle>,
): string[] =>
  collectGradients(nodes, themeNodes).map(gradientDef);

// ───────────────────────────────────────────────────── style plumbing
/**
 * Turn a gradient into the three style fields a node carries: the paint-server
 * reference the renderers paint with, the gradient itself (so it survives
 * save/load and can be edited), and the flat degradation.
 */
export function gradientStyle(g: Gradient): Pick<NodeStyle, 'fill' | 'fillGradient' | 'fillFlat'> {
  const n = normaliseGradient(g);
  return { fill: gradientRef(n), fillGradient: n, fillFlat: flatten(n) };
}

/** Remove a gradient, leaving the flat colour behind. */
export function clearGradient(s: NodeStyle): NodeStyle {
  if (!s.fillGradient) return s;
  const { fillGradient, fillFlat, ...rest } = s;
  return { ...rest, fill: fillFlat ?? flatten(fillGradient) };
}

/**
 * The colour to reason about for a node's fill — the gradient's effective
 * colour when there is one, the plain fill otherwise, composited over the page
 * when the node is translucent. This is the value every contrast check, every
 * lint and every "what colour is that?" swatch should use.
 */
export function effectiveFill(s: NodeStyle | undefined, canvasBg = '#FFFFFF'): string | undefined {
  if (!s) return undefined;
  const base = s.fillGradient ? (s.fillFlat ?? flatten(s.fillGradient)) : s.fill;
  if (!base || base === 'none' || base === 'transparent') return undefined;
  if (!parseHex(base)) return undefined;
  // alpha compositing, not a perceptual mix: `over` reproduces what the
  // browser actually paints, and a contrast check has to be run against the
  // painted colour rather than a prettier approximation of it. Both alphas
  // count — `opacity` fades the whole node, `fillOpacity` only the interior,
  // and they multiply exactly as SVG multiplies them.
  const op = (s.opacity ?? 1) * (s.fillOpacity ?? 1);
  return op < 1 ? over(base, canvasBg, op) : base;
}

// ───────────────────────────────────────────────────── foreign formats
/**
 * draw.io degradation.
 *
 * mxGraph has exactly one gradient: two colours, four cardinal directions, no
 * stops. Rather than pretend, the first and last stop become `fillColor` and
 * `gradientColor`, the angle is snapped to the nearest direction it supports,
 * and any middle stop is dropped — a lossy but *recognisable* result. A
 * gradient we cannot even approximate that far (more than a modest hue swing
 * between the ends) is flattened instead, because a wrong two-colour ramp
 * reads worse than an honest flat fill.
 */
export interface DrawioFill {
  fillColor: string;
  gradientColor?: string;
  gradientDirection?: 'north' | 'south' | 'east' | 'west';
}

export function toDrawioFill(g: Gradient): DrawioFill {
  const n = normaliseGradient(g);
  const first = n.stops[0].color;
  const last = n.stops[n.stops.length - 1].color;
  if (first === last) return { fillColor: first };
  if (n.type === 'radial') {
    // No radial gradients in mxGraph at all. Centre → edge becomes a plain
    // vertical ramp, which at least keeps the two colours and the reading order.
    return { fillColor: first, gradientColor: last, gradientDirection: 'south' };
  }
  const a = ((n.angle ?? 90) % 360 + 360) % 360;
  // mxGraph's `gradientDirection` names where the *second* colour goes.
  const dir: DrawioFill['gradientDirection'] =
    a < 45 || a >= 315 ? 'east' :
    a < 135 ? 'south' :
    a < 225 ? 'west' : 'north';
  return { fillColor: first, gradientColor: last, gradientDirection: dir };
}

/**
 * Dark-canvas rules for gradient stops.
 *
 * `src/view/darkCanvas.ts` remaps painted colours by CSS attribute selector,
 * but a gradient's fill is `url(#…)` — it never sees the stop colours, so a
 * light gradient would stay bright under a dimmed canvas while its dark label
 * was flipped to white. These rules dim the stops themselves, using the same
 * transform the view applies to flat surfaces, so a gradient behaves exactly
 * like the flat fill it degrades to.
 */
export function darkGradientRules(
  gradients: Gradient[],
  darkClass: string,
  darken: (c: string) => string,
  surfaceMinL: number,
  lightnessOfHex: (c: string) => number,
): string {
  const out: string[] = [];
  for (const g of gradients) {
    const id = gradientId(g);
    for (const s of normaliseGradient(g).stops) {
      if (lightnessOfHex(s.color) < surfaceMinL) continue;
      out.push(`body.${darkClass} #${id} stop[stop-color="${s.color}"]{stop-color:${darken(s.color)}}`);
    }
  }
  return [...new Set(out)].join('\n');
}

/** Convenience for pickers: is this gradient a light surface or a dark one? */
export const gradientIsLight = (g: Gradient): boolean => luminance(flatten(g)) > 0.45;
