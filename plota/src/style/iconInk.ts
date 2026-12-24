/**
 * Where an icon's ink actually is, inside the square it is drawn into.
 *
 * A service tile draws its glyph "contain" in a square (`iconTileIconBox`),
 * and most marks do not fill it: Kafka is a narrow column, Docker's whale
 * leaves a band above it. Anchored on the square, connectors stopped 8–14 px
 * short of what the reader sees (the audit's D3, `80-defect-audit.md`). This
 * reads the bounds of the SVG's own shapes — path, rect, circle, ellipse, line,
 * polyline, polygon — with half the stroke width added, as a fraction of the
 * drawn square. Anything it cannot read exactly (a transform, a `<use>`, a
 * raster, an external file) returns null, and the caller keeps the square.
 *
 * Pure string arithmetic on the data URI, no DOM, so the router can use it.
 */
import { flattenPath } from '../engine/pathFlatten.ts';

/** Ink bounds as fractions (0–1) of the square the icon is drawn into. */
export interface InkBox { x: number; y: number; w: number; h: number }

const memo = new Map<string, InkBox | null>();

const num = (s: string | undefined): number | undefined => {
  if (s === undefined) return undefined;
  const v = parseFloat(s);
  return Number.isFinite(v) ? v : undefined;
};
const attr = (tag: string, name: string): string | undefined =>
  new RegExp(`\\s${name}\\s*=\\s*"([^"]*)"`).exec(tag)?.[1]
  ?? new RegExp(`\\s${name}\\s*=\\s*'([^']*)'`).exec(tag)?.[1];

function svgText(src: string): string | null {
  const m = /^data:image\/svg\+xml(;[^,]*)?,(.*)$/s.exec(src);
  if (!m) return null;
  try {
    return (m[1] ?? '').includes('base64')
      ? (typeof atob === 'function' ? atob(m[2]) : Buffer.from(m[2], 'base64').toString('utf8'))
      : decodeURIComponent(m[2]);
  } catch {
    return null;
  }
}

function measure(src: string): InkBox | null {
  const svg = svgText(src);
  if (!svg) return null;
  if (/\stransform\s*=|<use[\s>]|<image[\s>]|<text[\s>]|<mask[\s>]|<clipPath[\s>]/.test(svg)) return null;
  const root = /<svg\b[^>]*>/.exec(svg)?.[0];
  if (!root) return null;
  const vb = attr(root, 'viewBox')?.trim().split(/[\s,]+/).map(Number);
  if (!vb || vb.length !== 4 || vb.some((v) => !Number.isFinite(v)) || vb[2] <= 0 || vb[3] <= 0) return null;
  const [vx, vy, vw, vh] = vb;
  const rootStroke = attr(root, 'stroke');
  const rootWidth = num(attr(root, 'stroke-width')) ?? 1;

  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const add = (x: number, y: number, pad: number) => {
    x0 = Math.min(x0, x - pad); y0 = Math.min(y0, y - pad);
    x1 = Math.max(x1, x + pad); y1 = Math.max(y1, y + pad);
  };
  const tags = svg.match(/<(path|rect|circle|ellipse|line|polyline|polygon)\b[^>]*>/g) ?? [];
  for (const tag of tags) {
    const stroke = attr(tag, 'stroke') ?? rootStroke;
    const pad = stroke && stroke !== 'none' ? (num(attr(tag, 'stroke-width')) ?? rootWidth) / 2 : 0;
    if (tag.startsWith('<path')) {
      const d = attr(tag, 'd');
      if (!d) continue;
      for (const sub of flattenPath(d, 0.05)) for (const p of sub.points) add(p.x, p.y, pad);
    } else if (tag.startsWith('<rect')) {
      const x = num(attr(tag, 'x')) ?? 0, y = num(attr(tag, 'y')) ?? 0;
      const w = num(attr(tag, 'width')), h = num(attr(tag, 'height'));
      if (w === undefined || h === undefined) return null;
      add(x, y, pad); add(x + w, y + h, pad);
    } else if (tag.startsWith('<circle') || tag.startsWith('<ellipse')) {
      const cx = num(attr(tag, 'cx')) ?? 0, cy = num(attr(tag, 'cy')) ?? 0;
      const rx = num(attr(tag, 'r')) ?? num(attr(tag, 'rx')), ry = num(attr(tag, 'r')) ?? num(attr(tag, 'ry'));
      if (rx === undefined || ry === undefined) return null;
      add(cx - rx, cy - ry, pad); add(cx + rx, cy + ry, pad);
    } else if (tag.startsWith('<line')) {
      add(num(attr(tag, 'x1')) ?? 0, num(attr(tag, 'y1')) ?? 0, pad);
      add(num(attr(tag, 'x2')) ?? 0, num(attr(tag, 'y2')) ?? 0, pad);
    } else {
      const pts = (attr(tag, 'points') ?? '').trim().split(/[\s,]+/).map(Number);
      for (let i = 0; i + 1 < pts.length; i += 2) add(pts[i], pts[i + 1], pad);
    }
  }
  if (!Number.isFinite(x0) || x1 <= x0 || y1 <= y0) return null;
  // "contain": the viewBox is scaled to the square's side and centred in it
  const side = Math.max(vw, vh);
  const ox = (side - vw) / 2 - vx, oy = (side - vh) / 2 - vy;
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  const fx0 = clamp((x0 + ox) / side), fy0 = clamp((y0 + oy) / side);
  const fx1 = clamp((x1 + ox) / side), fy1 = clamp((y1 + oy) / side);
  return { x: fx0, y: fy0, w: fx1 - fx0, h: fy1 - fy0 };
}

/** The icon's ink box, or null when it cannot be read exactly. Memoised. */
export function iconInkBox(src: string | undefined): InkBox | null {
  if (!src) return null;
  if (memo.has(src)) return memo.get(src)!;
  let box: InkBox | null = null;
  try { box = measure(src); } catch { box = null; }
  if (memo.size > 500) memo.clear();
  memo.set(src, box);
  return box;
}
