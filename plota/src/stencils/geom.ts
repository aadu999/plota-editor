/**
 * Pure geometry helpers for the stencil libraries.
 *
 * Every path produced here uses **absolute** commands only (M/L/H/V/C/Q/A/Z).
 * That is a deliberate constraint: `tests/stencils.test.mjs` walks the emitted
 * path data with a small parser and asserts the outline is non-degenerate at
 * both 80×48 and 600×400, which is only tractable when the current point is
 * always explicit.
 *
 * Nothing here reads the document or the DOM.
 */
import type { Rect } from '../engine/types.ts';
import { textWidth } from '../style/interMetrics.ts';

/** two decimals is plenty for screen geometry and keeps the SVG small */
export const n2 = (v: number): number => Math.round((Number.isFinite(v) ? v : 0) * 100) / 100;

export const clamp = (v: number, lo: number, hi: number): number =>
  Math.min(Math.max(lo, Math.min(hi, v)), Math.max(lo, hi));

/** width / height that can never be zero — every helper divides by these */
export const safeW = (r: Rect): number => Math.max(1, r.w || 0);
export const safeH = (r: Rect): number => Math.max(1, r.h || 0);

/** proportional inset with an absolute floor and ceiling */
export const inset = (r: Rect, px: number, py = px): Rect => ({
  x: r.x + px, y: r.y + py,
  w: Math.max(1, safeW(r) - 2 * px),
  h: Math.max(1, safeH(r) - 2 * py),
});

/** a padding that scales with the node but never eats a small one alive */
export const softPad = (r: Rect, frac = 0.08, lo = 3, hi = 16): { x: number; y: number } => ({
  x: clamp(safeW(r) * frac, Math.min(lo, safeW(r) * 0.2), hi),
  y: clamp(safeH(r) * frac, Math.min(lo, safeH(r) * 0.2), hi),
});

export const rectPath = (r: Rect): string => {
  const { x, y } = r; const w = safeW(r), h = safeH(r);
  return `M${n2(x)},${n2(y)} L${n2(x + w)},${n2(y)} L${n2(x + w)},${n2(y + h)} L${n2(x)},${n2(y + h)} Z`;
};

export const rrPath = (r: Rect, rad: number): string => {
  const w = safeW(r), h = safeH(r), { x, y } = r;
  const k = clamp(rad, 0, Math.min(w / 2, h / 2));
  if (k <= 0.01) return rectPath(r);
  const a = (ex: number, ey: number) => `A${n2(k)},${n2(k)} 0 0 1 ${n2(ex)},${n2(ey)}`;
  return `M${n2(x + k)},${n2(y)} L${n2(x + w - k)},${n2(y)} ${a(x + w, y + k)} ` +
         `L${n2(x + w)},${n2(y + h - k)} ${a(x + w - k, y + h)} ` +
         `L${n2(x + k)},${n2(y + h)} ${a(x, y + h - k)} ` +
         `L${n2(x)},${n2(y + k)} ${a(x + k, y)} Z`;
};

/** which corners of a rounded rectangle are actually rounded */
export interface Corners { tl?: boolean; tr?: boolean; br?: boolean; bl?: boolean }

/** every corner rounded — the default a plain `rrPath` implies */
export const ALL_CORNERS: Corners = { tl: true, tr: true, br: true, bl: true };

/**
 * A rounded rectangle with per-corner control.
 *
 * The document's joined grids (`.flow`, `.panel > .lane`) are square cells
 * inside a container with `overflow:hidden` and a 14 px radius, so the four
 * cells at the corners of the grid — and only those — are clipped round. An
 * SVG has no such clip, so the corner cells carry the rounding themselves.
 */
export const rrPathCorners = (r: Rect, rad: number, c: Corners): string => {
  const w = safeW(r), h = safeH(r), { x, y } = r;
  const k = clamp(rad, 0, Math.min(w / 2, h / 2));
  if (k <= 0.01) return rectPath(r);
  const a = (ex: number, ey: number) => `A${n2(k)},${n2(k)} 0 0 1 ${n2(ex)},${n2(ey)}`;
  const p: string[] = [];
  p.push(`M${n2(c.tl ? x + k : x)},${n2(y)}`);
  p.push(`L${n2(c.tr ? x + w - k : x + w)},${n2(y)}`);
  if (c.tr) p.push(a(x + w, y + k));
  p.push(`L${n2(x + w)},${n2(c.br ? y + h - k : y + h)}`);
  if (c.br) p.push(a(x + w - k, y + h));
  p.push(`L${n2(c.bl ? x + k : x)},${n2(y + h)}`);
  if (c.bl) p.push(a(x, y + h - k));
  p.push(`L${n2(x)},${n2(c.tl ? y + k : y)}`);
  if (c.tl) p.push(a(x + k, y));
  p.push('Z');
  return p.join(' ');
};

/** `"tl,br"` → `{ tl: true, br: true }`; an empty string means no rounding. */
export const parseCorners = (s: string | undefined): Corners => {
  const out: Corners = {};
  for (const part of String(s ?? '').toLowerCase().split(/[\s,]+/)) {
    if (part === 'tl' || part === 'tr' || part === 'br' || part === 'bl') out[part] = true;
    if (part === 'all') return { ...ALL_CORNERS };
    if (part === 'top') { out.tl = true; out.tr = true; }
    if (part === 'bottom') { out.bl = true; out.br = true; }
  }
  return out;
};

export const polyPath = (pts: Array<[number, number]>, close = true): string => {
  if (!pts.length) return '';
  const [h, ...rest] = pts;
  return `M${n2(h[0])},${n2(h[1])} ` + rest.map((p) => `L${n2(p[0])},${n2(p[1])}`).join(' ') + (close ? ' Z' : '');
};

export const linePath = (x1: number, y1: number, x2: number, y2: number): string =>
  `M${n2(x1)},${n2(y1)} L${n2(x2)},${n2(y2)}`;

/** ellipse as two absolute arcs — closed and non-degenerate for any rx/ry > 0 */
export const ellipsePath = (cx: number, cy: number, rx: number, ry: number): string => {
  const a = Math.max(0.5, rx), b = Math.max(0.5, ry);
  return `M${n2(cx - a)},${n2(cy)} A${n2(a)},${n2(b)} 0 0 1 ${n2(cx + a)},${n2(cy)} ` +
         `A${n2(a)},${n2(b)} 0 0 1 ${n2(cx - a)},${n2(cy)} Z`;
};

export const circlePath = (cx: number, cy: number, rad: number): string => ellipsePath(cx, cy, rad, rad);

export const ellipseIn = (r: Rect): string =>
  ellipsePath(r.x + safeW(r) / 2, r.y + safeH(r) / 2, safeW(r) / 2, safeH(r) / 2);

/** the largest circle centred in `r`, scaled by `k` */
export const circleIn = (r: Rect, k = 1): string => {
  const w = safeW(r), h = safeH(r);
  return circlePath(r.x + w / 2, r.y + h / 2, (Math.min(w, h) / 2) * k);
};

export const diamondIn = (r: Rect): string => {
  const w = safeW(r), h = safeH(r), { x, y } = r;
  return polyPath([[x + w / 2, y], [x + w, y + h / 2], [x + w / 2, y + h], [x, y + h / 2]]);
};

/** cylinder body (absolute arcs), lid drawn separately by `cylinderLid` */
export const cylinderPath = (r: Rect, lidFrac = 0.18): string => {
  const w = safeW(r), h = safeH(r), { x, y } = r;
  const ry = clamp(h * lidFrac, 3, h / 2.2);
  const rx = w / 2;
  return `M${n2(x)},${n2(y + ry)} A${n2(rx)},${n2(ry)} 0 0 1 ${n2(x + w)},${n2(y + ry)} ` +
         `L${n2(x + w)},${n2(y + h - ry)} A${n2(rx)},${n2(ry)} 0 0 1 ${n2(x)},${n2(y + h - ry)} Z`;
};

export const cylinderLid = (r: Rect, lidFrac = 0.18): string => {
  const w = safeW(r), h = safeH(r), { x, y } = r;
  const ry = clamp(h * lidFrac, 3, h / 2.2);
  return `M${n2(x)},${n2(y + ry)} A${n2(w / 2)},${n2(ry)} 0 0 0 ${n2(x + w)},${n2(y + ry)}`;
};

/** XML-escape user text that goes into a `decor()` string */
export const esc = (s: unknown): string =>
  String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** a `<text>` element for decorations. The decor group is `fill:none`, so the
 *  fill has to be explicit on every glyph we draw. */
export function decorText(
  x: number, y: number, s: string,
  o: { size?: number; anchor?: 'start' | 'middle' | 'end'; fill?: string; weight?: number; italic?: boolean } = {},
): string {
  const t = esc(s);
  if (!t) return '';
  return `<text x="${n2(x)}" y="${n2(y)}" font-size="${n2(o.size ?? 11)}" ` +
    `text-anchor="${o.anchor ?? 'start'}" fill="${o.fill ?? 'currentColor'}" stroke="none" ` +
    `font-weight="${o.weight ?? 500}"${o.italic ? ' font-style="italic"' : ''} ` +
    `font-family="'Inter Display', Inter, system-ui, sans-serif">${t}</text>`;
}

/** a stroked sub-path inside a decor group */
export const decorPath = (d: string, o: { fill?: string; width?: number; dash?: string; opacity?: number } = {}): string =>
  !d ? '' : `<path d="${d}" fill="${o.fill ?? 'none'}"${o.width ? ` stroke-width="${n2(o.width)}"` : ''}` +
    `${o.dash ? ` stroke-dasharray="${o.dash}"` : ''}${o.opacity !== undefined ? ` opacity="${o.opacity}"` : ''}/>`;

/** clip a string of text to roughly `w` px at `size` px, adding an ellipsis */
export function fitLabel(s: string, w: number, size: number, weight = 400): string {
  // measured in the face it is drawn in (`style/interMetrics.ts`): a flat
  // 0.55 em per character let capitals and digits run past the cell
  const t = String(s ?? '');
  if (textWidth(t, size, weight) <= w) return t;
  const chars = [...t];
  let n = chars.length - 1;
  while (n > 1 && textWidth(chars.slice(0, n).join('') + '…', size, weight) > w) n--;
  return chars.slice(0, Math.max(1, n)).join('') + '…';
}

/** caption band under a glyph-style stencil (same idea as the `icon` kind) */
export const captionBelow = (r: Rect): Rect =>
  ({ x: r.x - safeW(r) * 0.35, y: r.y + safeH(r) + 2, w: safeW(r) * 1.7, h: 26 });
