/**
 * Transparency as a first-class fill.
 *
 * Two kinds, and the document spells them differently on purpose:
 *
 *   • **No fill** — `style.fill === 'none'`. The shape paints no interior at
 *     all; whatever is behind it shows through unchanged.
 *   • **Partial** — `style.fillOpacity`, 0…1, alongside a normal `#RRGGBB`.
 *
 * ### Why a separate property rather than `#RRGGBBAA` / `rgba()`
 *
 * An alpha channel on the colour string is the obvious design and it is the
 * wrong one *here*, for four reasons this codebase can each be measured on:
 *
 *  1. `view/darkCanvas.ts::parseColor` accepts `#rgb`, `#rrggbb` and `rgb()`
 *     and returns null for anything else. An 8-digit hex would silently opt a
 *     shape out of the dark-canvas remap — a light fill would stay light when
 *     the canvas dims. Keeping `fill` a plain hex keeps that remap working and
 *     `fill-opacity` simply rides along on top of the remapped colour.
 *  2. Every colour routine in `colour/` parses with `space.parseHex`, which is
 *     `#rgb`/`#rrggbb` only and whose `luminance()` answers 0 — i.e. *black* —
 *     for anything else. Alpha in the string would poison every contrast,
 *     ΔE and CVD decision in the guardrails and the lint.
 *  3. A gradient fill puts `url(#…)` in `fill`, where an alpha channel cannot
 *     be expressed at all. `fill-opacity` composes with it for free.
 *  4. draw.io has a first-class `fillOpacity` style key (0–100) and no support
 *     for alpha inside `fillColor`, so this is also the shape the one lossy
 *     export format wants.
 *
 * `style.opacity` already exists and is a *different* control: it fades the
 * whole node — border, label and picture included. `fillOpacity` fades only
 * the interior, which is what "see-through container" actually means.
 *
 * Authored alpha is still *accepted* on input (typed hex, pasted CSS, imported
 * files); `normaliseFill` splits it into the two properties at the door.
 */
import type { DNode, Doc, NodeStyle } from '../engine/types';
import { isHex, over, parseHex, toHex } from './space';

/** The one spelling of "no fill" the document stores. */
export const NO_FILL = 'none';

/** Alpha below this rounds to nothing, and is stored as `fill: 'none'`. */
const ALPHA_EPS = 0.005;

export const clampOpacity = (v: number): number =>
  Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1;

/**
 * True for every spelling of "there is no interior here".
 *
 * `undefined` is deliberately *not* one of them — it means "inherit the theme",
 * and the theme may well supply an opaque fill.
 */
export const isNoFill = (v: string | undefined): boolean => {
  if (typeof v !== 'string') return false;
  const s = v.trim().toLowerCase();
  return s === 'none' || s === 'transparent';
};

/** A fill split into the two properties the document stores. */
export interface FillSpec {
  fill: string;
  /** omitted when fully opaque, so an opaque fill writes no extra property */
  fillOpacity?: number;
}

const rgbaAlpha = (s: string): { hex: string; alpha: number } | null => {
  const m = /^rgba?\(([^)]+)\)$/i.exec(s);
  if (!m) return null;
  const parts = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
  if (parts.length < 3 || parts.slice(0, 3).some((n) => !Number.isFinite(n))) return null;
  const a = parts.length > 3 && Number.isFinite(parts[3]) ? clampOpacity(parts[3]) : 1;
  return { hex: toHex([parts[0], parts[1], parts[2]]), alpha: a };
};

/**
 * Normalise anything a human or a file can hand us into `{ fill, fillOpacity }`.
 *
 * Accepts `none`, `transparent`, `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`,
 * `rgb()`, `rgba()` and `url(#…)`; returns null for a string that is not a
 * paint at all, so a half-typed hex in an input box does not wipe the fill.
 * A fully transparent colour collapses to `none` — the two are the same
 * picture and one spelling keeps every downstream test simple.
 */
export function normaliseFill(raw: string): FillSpec | null {
  const s = raw.trim();
  if (!s) return null;
  if (isNoFill(s)) return { fill: NO_FILL };
  if (s.toLowerCase().startsWith('url(')) return { fill: s };

  const hex8 = /^#?([0-9a-f]{4}|[0-9a-f]{8})$/i.exec(s);
  if (hex8) {
    const h = hex8[1];
    const wide = h.length === 8;
    const rgb = `#${wide ? h.slice(0, 6) : h.slice(0, 3)}`;
    const aHex = wide ? h.slice(6) : h.slice(3).repeat(2);
    const alpha = parseInt(aHex, 16) / 255;
    return alpha <= ALPHA_EPS
      ? { fill: NO_FILL }
      : { fill: toHex(parseHex(rgb) as [number, number, number]), ...(alpha < 1 ? { fillOpacity: alpha } : {}) };
  }
  if (isHex(s)) return { fill: toHex(parseHex(s) as [number, number, number]) };

  const rgba = rgbaAlpha(s);
  if (rgba) {
    return rgba.alpha <= ALPHA_EPS
      ? { fill: NO_FILL }
      : { fill: rgba.hex, ...(rgba.alpha < 1 ? { fillOpacity: rgba.alpha } : {}) };
  }
  return null;
}

/**
 * How much of the interior actually lands on the page: 0 for no fill, else
 * `fillOpacity` (default 1). `style.opacity` is not folded in — it fades the
 * label and border too and both renderers apply it to the whole group.
 */
export function fillAlpha(s: NodeStyle | undefined): number {
  if (!s) return 1;
  if (isNoFill(s.fill)) return 0;
  return clampOpacity(s.fillOpacity ?? 1);
}

/**
 * The value to put in the SVG `fill-opacity` attribute, or undefined when the
 * attribute should be left off entirely.
 *
 * Left off for a fully opaque fill (the common case — no attribute churn in
 * the export diff) and for `fill: none` (the fill is already absent, and an
 * attribute on top of it would only confuse a reader of the file).
 */
export function fillOpacityAttr(s: NodeStyle | undefined): number | undefined {
  if (!s || isNoFill(s.fill)) return undefined;
  const a = clampOpacity(s.fillOpacity ?? 1);
  return a < 1 ? a : undefined;
}

/**
 * The colour a reader's eye actually receives where the shape's interior is.
 *
 * This is the honest input to every contrast decision: a see-through shape
 * does not put its own colour behind its label, it puts a *blend* there — and
 * at `fill: none` it puts nothing of its own there at all.
 */
export function paintedFill(s: NodeStyle | undefined, backdrop: string): string {
  const base = s?.fillGradient ? (s.fillFlat ?? s.fill) : s?.fill;
  if (!s || isNoFill(base) || !isHex(base)) return backdrop;
  const a = clampOpacity(s.fillOpacity ?? 1);
  return a >= 1 ? (base as string) : over(base as string, backdrop, a);
}

// ───────────────────────────────────────────────── what is behind a shape
/**
 * Containers, innermost first, cached per document.
 *
 * A "container" here is purely geometric — a node whose rectangle encloses
 * another and which is painted *before* it — because that is exactly what
 * decides which colour a reader sees through the shape on top. Nothing in the
 * model records parentage, and inferring it from geometry is what the canvas
 * itself effectively does by painting in `doc.order`.
 */
interface Container { id: string; area: number; z: number; rect: [number, number, number, number] }
interface Boxes { list: Container[]; index: Map<string, number> }
const containerCache = new WeakMap<Doc, Boxes>();
/**
 * Memo of the answer itself: a document renders many times and this is a pure
 * function of it. Keyed on document *identity*, which is sound because every
 * edit goes through immer and produces a new root — an in-place mutation of a
 * `Doc` would read stale, and nothing in the app does that.
 */
const backdropCache = new WeakMap<Doc, Map<string, string>>();

function containersOf(doc: Doc): Boxes {
  const hit = containerCache.get(doc);
  if (hit) return hit;
  const order = doc.order?.length ? doc.order : Object.keys(doc.nodes ?? {});
  const out: Container[] = [];
  order.forEach((id, z) => {
    const n = doc.nodes?.[id];
    if (!n || n.hidden) return;
    out.push({ id, area: Math.max(0, n.w) * Math.max(0, n.h), z, rect: [n.x, n.y, n.x + n.w, n.y + n.h] });
  });
  // smallest first, so the first enclosing hit is the innermost one — and so
  // the search can start just past the shape's own entry instead of at 0
  out.sort((a, b) => a.area - b.area);
  const boxes: Boxes = { list: out, index: new Map(out.map((c, i) => [c.id, i])) };
  containerCache.set(doc, boxes);
  return boxes;
}

const resolveStyle = (doc: Doc, n: DNode): NodeStyle => ({
  ...(doc.theme?.node?.[n.styleKey ?? n.kind] ?? doc.theme?.node?.process ?? {}),
  ...(n.style ?? {}),
});

/**
 * The opaque colour behind a node: the innermost shape that encloses it and
 * actually paints something, composited down to the page, or the page itself.
 *
 * Recursion is bounded by z-order — a backdrop must be painted earlier than
 * the thing it backs — so a pair of mutually-enclosing rectangles cannot loop.
 */
export function backdropFor(doc: Doc, node: DNode, depth = 4): string {
  const page = doc.theme?.canvasBg ?? '#FFFFFF';
  if (depth <= 0) return page;
  const memo = backdropCache.get(doc) ?? new Map<string, string>();
  if (!backdropCache.has(doc)) backdropCache.set(doc, memo);
  const hit = memo.get(node.id);
  if (hit !== undefined) return hit;

  const { list, index } = containersOf(doc);
  const mine = index.get(node.id);
  const me = mine === undefined ? undefined : list[mine];
  const [x0, y0, x1, y1] = [node.x, node.y, node.x + node.w, node.y + node.h];
  let out = page;
  for (let i = (mine ?? -1) + 1; i < list.length; i++) {
    const c = list[i];
    // a backdrop must be painted earlier than the thing it backs, and must be
    // strictly bigger — which is also what stops the recursion below looping
    if (c.id === node.id || (me && c.z >= me.z) || c.area <= (me?.area ?? 0)) continue;
    const [a, b, cx, cy] = c.rect;
    if (a > x0 || b > y0 || cx < x1 || cy < y1) continue;
    const host = doc.nodes?.[c.id];
    if (!host) continue;
    const st = resolveStyle(doc, host);
    const seen = paintedFill(st, backdropFor(doc, host, depth - 1));
    if (seen !== page || fillAlpha(st) > 0) { out = seen; break; }
  }
  memo.set(node.id, out);
  return out;
}

/** The colour a node's own label sits on, all transparency resolved. */
export const groundFor = (doc: Doc, node: DNode): string =>
  paintedFill(resolveStyle(doc, node), backdropFor(doc, node));

/**
 * The opaque colour behind a free-standing rectangle — a connector label's
 * knock-out chip: the innermost shape that encloses all of it and paints
 * something, composited down to the page, or the page itself.
 *
 * A chip is there to lift its text off the lines it crosses, so it must be
 * painted in what is *around* it. Painted in the page colour, every label
 * inside a tinted section frame sat on a pale patch of its own (VISUAL-1:
 * 166 labels in 28 of the 99 review diagrams). The canvas (`EdgeView`) and
 * the exporter both ask here.
 */
export function groundUnder(doc: Doc, r: { x: number; y: number; w: number; h: number }): string {
  const page = doc.theme?.canvasBg ?? '#FFFFFF';
  const { list } = containersOf(doc);
  const [x0, y0, x1, y1] = [r.x, r.y, r.x + r.w, r.y + r.h];
  for (const c of list) {
    const [a, b, cx, cy] = c.rect;
    if (a > x0 || b > y0 || cx < x1 || cy < y1) continue;
    const host = doc.nodes?.[c.id];
    if (!host) continue;
    const st = resolveStyle(doc, host);
    const seen = paintedFill(st, backdropFor(doc, host));
    if (seen !== page || fillAlpha(st) > 0) return seen;
  }
  return page;
}
