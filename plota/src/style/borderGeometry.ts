/**
 * Per-side ("accent edge") borders — PURE module, one copy of the arithmetic.
 *
 * ## The defect this fixes
 *
 * Reported as: *"adding a side border to a shape and all is not present but in
 * the bundled figures it has been used"*. Measured, that is exactly right:
 *
 *  - `NodeStyle` (src/engine/types.ts) carried only a **uniform** outline —
 *    `stroke`, `strokeWidth`, `strokeStyle`. Nothing anywhere in
 *    `src/engine/types.ts` or `src/engine/shapes.ts` could say "left edge only".
 *  - Yet the house style depends on one. `figCallout` is documented in
 *    `types.ts` as "tinted callout with an accent left edge", and
 *    `calloutDecor` in `src/stencils/figkit.ts` draws it by **hard-wiring**
 *       `figLine(r.x + 0.5, r.y + rad, r.x + 0.5, r.y + h - rad, { width: 1 })`
 *    into that one stencil. `phaseCardDecor` hard-wires a second, different
 *    copy (`figRect({ x: r.x, y: r.y + RADIUS/2, w: g.edge, … })`).
 *  - Grepped across all 31 bundled figures: **zero** thin bar nodes (nothing
 *    with w ≤ 6 and h ≥ 20, or h ≤ 6 and w ≥ 20). The figures do not fake the
 *    accent with a spare rectangle — they simply cannot have one at all
 *    unless they happen to be one of those two kit primitives, at that one
 *    fixed width, on that one fixed side.
 *
 * So the capability was genuinely missing: a `process`, a `rect`, a `figCard`
 * or a `group` had no way to carry the document's signature coloured edge.
 *
 * ## Why this is a module and not two blocks of arithmetic
 *
 * `src/canvas/NodeView.tsx` (what you see) and `src/io/exportSvg.ts` (what you
 * get) are two separate renderers, and the project's core invariant is that
 * they agree pixel for pixel. They manage it by sharing pure geometry —
 * `labelGeometry`, `edgeLabelGeometry`, `iconTileGeometry`. This module is the
 * same contract for the accent edge: it hands back the **finished `d` string**
 * and the finished stroke attributes, so neither renderer performs a single
 * sum of its own and neither can round a number differently.
 *
 * That mattered here more than usual. The existing outline dash patterns are
 * already *not* shared, and are already inconsistent: `NodeView` writes a fixed
 * `'6 4'` for `dashed`, while `exportSvg`'s `dash()` writes a width-scaled
 * `(w*3.5) (w*2.2)` — at the default 1.6 px stroke that is `'5.6 3.5'`, a real
 * canvas/export divergence that predates this file. Rather than inherit it,
 * `borderSegments` emits its own dash string once and both renderers paste it.
 *
 * `tests/borderParity.test.mjs` renders every side combination through both
 * paths and asserts zero mismatches.
 *
 * ## The degradation rule for non-rectangular shapes
 *
 * "The left border" is only meaningful when the outline actually **has** a left
 * side. A diamond's left is a point; an ellipse's is a tangent; a cylinder's is
 * a curve. Drawing a straight bar down the bounding box there would paint ink
 * where there is no outline — visibly wrong, and worse than nothing.
 *
 * The rule, therefore: **per-side borders are drawn only on an axis-aligned
 * (optionally rounded) rectangle, and are silently ignored on every other
 * outline.** Nothing is faked and nothing is half-drawn.
 *
 * Crucially the test for "is this a rectangle" is not a hand-kept list of shape
 * kinds — such a list rots the moment a stencil is added. It is a measurement
 * of the outline the shape *actually drew*: `rectOutline()` parses the very
 * `d` string the renderer is about to paint and accepts it only if it is four
 * axis-aligned straight runs, one per side, plus zero or four equal circular
 * corner arcs. Any shape that draws itself as a rounded rect gets side borders
 * for free — `process`, `rect`, `card`, `group`, `figCard`, `figCallout`,
 * `cloudTile`, `bpmnTask`, … — and any shape that does not, never will.
 *
 * Parsing the outline also yields the corner radius **for free and exactly**:
 * the bar is shortened by the radius the outline really used, rather than by a
 * radius this module guessed from `style.radius` and the shape's private
 * default. That is why a 1 px left border on a `figCallout` reproduces
 * `calloutDecor`'s hand-written line to the character — asserted in the test.
 */
import type { NodeStyle, LineStyle, Rect, BorderSide, BorderSideKey, NodeBorders } from '../engine/types';
import { BORDER_SIDES } from '../engine/types';

export type { BorderSide, BorderSideKey, NodeBorders };
export { BORDER_SIDES };

/** A finished, ready-to-paint accent bar. Both renderers consume this verbatim. */
export interface BorderSegment {
  side: BorderSideKey;
  /** SVG path data, already formatted — neither renderer re-derives it */
  d: string;
  color: string;
  width: number;
  /** `stroke-dasharray`, or undefined for a solid bar */
  dash?: string;
}

/** The outline this module recognised: an axis-aligned rect and its radius. */
export interface RectOutline {
  rect: Rect;
  /** corner radius actually drawn by the outline, 0 for a square corner */
  radius: number;
}

/** Default stroke width, the same number both renderers already fall back to. */
export const BORDER_DEFAULT_WIDTH = 1.6;
/** Default ink when neither the side nor the node names a colour. */
export const BORDER_DEFAULT_COLOR = '#0B1F3A';

const EPS = 0.02;
/** 2 dp, matching `src/stencils/geom.ts`'s `n2` so a bar and a `figLine` agree. */
const n2 = (v: number): number => Math.round((Number.isFinite(v) ? v : 0) * 100) / 100;

/**
 * Dash pattern for an accent bar.
 *
 * Owned here rather than borrowed from either renderer, because the two
 * renderers' existing outline patterns disagree (see the header). Scaled by the
 * bar's own width so a 3 px dashed accent does not read as a dotted one.
 */
function dashFor(style: LineStyle | undefined, w: number): string | undefined {
  if (style === 'dashed') return `${n2(w * 3.5)} ${n2(w * 2.2)}`;
  if (style === 'dotted') return `${n2(w * 0.9)} ${n2(w * 2)}`;
  return undefined;
}

// ───────────────────────────────────────────── outline recognition

interface Straight { x1: number; y1: number; x2: number; y2: number }

/**
 * Parse an SVG path into straight runs and circular arcs, or return null.
 *
 * Deliberately strict: absolute `M L H V A Z` only. A relative command (the
 * `ellipse` kind writes lowercase `a`), a bezier, or anything unexpected makes
 * the whole outline unrecognised — which is the safe answer, because an
 * unrecognised outline simply gets no side borders.
 */
function parseOutline(d: string): { lines: Straight[]; arcs: number[] } | null {
  const tokens = d.match(/[A-Za-z]|-?\d*\.?\d+(?:[eE][-+]?\d+)?/g);
  if (!tokens) return null;
  const lines: Straight[] = [];
  const arcs: number[] = [];
  let i = 0;
  let cx = 0, cy = 0, sx = 0, sy = 0;
  let started = false;
  const numArg = (): number | null => {
    const t = tokens[i++];
    if (t === undefined || /[A-Za-z]/.test(t)) return null;
    const v = Number(t);
    return Number.isFinite(v) ? v : null;
  };
  while (i < tokens.length) {
    const cmd = tokens[i++];
    if (!cmd || !/^[A-Z]$/.test(cmd)) return null;
    if (cmd === 'M') {
      const x = numArg(), y = numArg();
      if (x === null || y === null) return null;
      cx = sx = x; cy = sy = y; started = true;
    } else if (cmd === 'L') {
      const x = numArg(), y = numArg();
      if (x === null || y === null || !started) return null;
      lines.push({ x1: cx, y1: cy, x2: x, y2: y }); cx = x; cy = y;
    } else if (cmd === 'H') {
      const x = numArg();
      if (x === null || !started) return null;
      lines.push({ x1: cx, y1: cy, x2: x, y2: cy }); cx = x;
    } else if (cmd === 'V') {
      const y = numArg();
      if (y === null || !started) return null;
      lines.push({ x1: cx, y1: cy, x2: cx, y2: y }); cy = y;
    } else if (cmd === 'A') {
      const rx = numArg(), ry = numArg(), rot = numArg();
      const large = numArg(), sweep = numArg(), x = numArg(), y = numArg();
      if (rx === null || ry === null || rot === null || large === null
        || sweep === null || x === null || y === null || !started) return null;
      // a corner is a quarter of a *circle*, swept the short way
      if (Math.abs(rx - ry) > EPS || large !== 0) return null;
      arcs.push(rx); cx = x; cy = y;
    } else if (cmd === 'Z') {
      if (!started) return null;
      // the closing run is a real side of the box (that is how `rectPath`
      // draws its left edge), so it counts like any other straight
      if (Math.abs(cx - sx) > EPS || Math.abs(cy - sy) > EPS) {
        lines.push({ x1: cx, y1: cy, x2: sx, y2: sy });
      }
      cx = sx; cy = sy;
    } else return null;
  }
  return { lines, arcs };
}

/**
 * Is this outline an axis-aligned, optionally rounded rectangle occupying
 * exactly `r`? Returns the radius it drew, or null.
 *
 * Accepts every rounded-rect spelling the codebase actually emits:
 *   - `src/engine/shapes.ts` `rr()`      — `M H A V A H A V A Z` (4 arcs even
 *                                          at radius 0, where they are r=0)
 *   - `src/stencils/geom.ts` `rrPath()`  — `M L A L A L A L A Z`
 *   - `src/stencils/geom.ts` `rectPath()`— `M L L L Z`, no arcs
 */
export function rectOutline(d: string, r: Rect): RectOutline | null {
  if (!d) return null;
  const parsed = parseOutline(d);
  if (!parsed) return null;
  const { lines, arcs } = parsed;
  if (lines.length !== 4) return null;
  if (arcs.length !== 0 && arcs.length !== 4) return null;
  const k = arcs.length ? arcs[0] : 0;
  for (const a of arcs) if (Math.abs(a - k) > EPS) return null;
  // the rect the *renderer* was given, not one inferred from the path: if the
  // outline does not sit on it, this is not the node's box and we bail
  const x0 = r.x, y0 = r.y;
  const x1 = r.x + Math.max(1, r.w || 0), y1 = r.y + Math.max(1, r.h || 0);
  const on = (v: number, t: number) => Math.abs(v - t) <= EPS;
  const seen = new Set<BorderSideKey>();
  for (const ln of lines) {
    const horiz = Math.abs(ln.y1 - ln.y2) <= EPS;
    const vert = Math.abs(ln.x1 - ln.x2) <= EPS;
    if (horiz === vert) return null;           // diagonal, or a zero-length run
    if (horiz) {
      if (on(ln.y1, y0)) seen.add('top');
      else if (on(ln.y1, y1)) seen.add('bottom');
      else return null;
    } else {
      if (on(ln.x1, x0)) seen.add('left');
      else if (on(ln.x1, x1)) seen.add('right');
      else return null;
    }
  }
  if (seen.size !== 4) return null;
  const maxK = Math.min(Math.max(1, r.w || 0) / 2, Math.max(1, r.h || 0) / 2);
  return { rect: r, radius: Math.max(0, Math.min(k, maxK)) };
}

// ───────────────────────────────────────────── the segments

/**
 * The accent bars for one node, ready to paint — or `[]` when there are none.
 *
 * Geometry, stated once so both renderers inherit it:
 *  - the bar runs **inside** the outline, its centre-line half its own width in
 *    from that edge, so a 3 px accent sits wholly within the shape and a 1 px
 *    one lands on `x + 0.5` — byte-identical to the hand-written left edge
 *    `calloutDecor` has always drawn on a `figCallout`.
 *  - it stops short of both corners by the outline's real radius, so it never
 *    cuts across the curve.
 *  - a bar shorter than nothing (a tiny node, a huge radius) is dropped rather
 *    than drawn backwards.
 *
 * @param style  the *resolved* node style (theme merged with the node override)
 * @param r      the node rect, exactly as passed to `shapePath`
 * @param d      the outline path the renderer is about to draw — passing the
 *               real string, not the kind, is what guarantees the bar matches
 *               the outline and keeps this module free of shape knowledge
 */
export function borderSegments(style: NodeStyle | undefined, r: Rect, d: string): BorderSegment[] {
  const borders = style?.borders;
  if (!borders) return [];
  const box = rectOutline(d, r);
  if (!box) return [];                        // honest degradation — see header
  const { radius } = box;
  const w = Math.max(1, r.w || 0), h = Math.max(1, r.h || 0);
  const out: BorderSegment[] = [];
  for (const side of BORDER_SIDES) {
    const b = borders[side];
    if (!b) continue;
    const width = b.width ?? style?.strokeWidth ?? BORDER_DEFAULT_WIDTH;
    if (!Number.isFinite(width) || width <= 0) continue;
    const off = width / 2;
    let x1: number, y1: number, x2: number, y2: number;
    if (side === 'top' || side === 'bottom') {
      const y = side === 'top' ? r.y + off : r.y + h - off;
      x1 = r.x + radius; x2 = r.x + w - radius; y1 = y; y2 = y;
    } else {
      const x = side === 'left' ? r.x + off : r.x + w - off;
      y1 = r.y + radius; y2 = r.y + h - radius; x1 = x; x2 = x;
    }
    if (x2 - x1 < -EPS || y2 - y1 < -EPS) continue;
    out.push({
      side,
      d: `M${n2(x1)},${n2(y1)} L${n2(x2)},${n2(y2)}`,
      color: b.color ?? style?.stroke ?? BORDER_DEFAULT_COLOR,
      width: n2(width),
      dash: dashFor(b.style, width),
    });
  }
  return out;
}

/**
 * Validate a persisted `borders` block. Returns undefined when there is
 * nothing usable, so a document without the property round-trips byte-for-byte
 * and one that was hand-edited into nonsense cannot make either renderer emit
 * `NaN` into a path.
 *
 * Lives here, beside the geometry it feeds, so `src/io/serialize.ts` has one
 * call and no second opinion about what a border is.
 */
export function cleanBorders(raw: unknown): NodeBorders | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const src = raw as Record<string, unknown>;
  const out: NodeBorders = {};
  let any = false;
  for (const side of BORDER_SIDES) {
    const v = src[side];
    if (typeof v !== 'object' || v === null || Array.isArray(v)) continue;
    const o = v as Record<string, unknown>;
    const side_: BorderSide = {};
    if (typeof o.width === 'number' && Number.isFinite(o.width) && o.width > 0) {
      side_.width = Math.min(o.width, 200);
    }
    if (typeof o.color === 'string' && o.color.trim()) side_.color = o.color;
    if (o.style === 'solid' || o.style === 'dashed' || o.style === 'dotted') {
      side_.style = o.style;
    }
    out[side] = side_;
    any = true;
  }
  return any ? out : undefined;
}
