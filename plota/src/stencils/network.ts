/**
 * Network / infrastructure stencils.
 *
 * These are glyphs: the outline is the device, and the label sits in a caption
 * band under the shape (the same treatment the built-in `icon` kind uses), so
 * a rack of eight boxes stays legible. Every detail is proportional, so the
 * glyph survives both a 46×30 palette thumbnail and a 600×400 blow-up.
 */
import type { Rect } from '../engine/types.ts';
import type { ShapeDef } from '../engine/shapes.ts';
import {
  captionBelow, clamp, cylinderLid, cylinderPath, decorPath, ellipsePath,
  linePath, n2, polyPath, rrPath, safeH, safeW,
} from './geom.ts';

const F = (r: Rect, fx: number, fy: number): [number, number] => [r.x + safeW(r) * fx, r.y + safeH(r) * fy];
const line = (r: Rect, x1: number, y1: number, x2: number, y2: number): string => {
  const a = F(r, x1, y1), b = F(r, x2, y2);
  return linePath(a[0], a[1], b[0], b[1]);
};
const box = (r: Rect, x: number, y: number, w: number, h: number, rad = 0): string => {
  const p = F(r, x, y);
  return rrPath({ x: p[0], y: p[1], w: Math.max(0.5, safeW(r) * w), h: Math.max(0.5, safeH(r) * h) }, rad);
};
const dot = (r: Rect, x: number, y: number, k = 0.03): string => {
  const p = F(r, x, y);
  return `<circle cx="${n2(p[0])}" cy="${n2(p[1])}" r="${n2(Math.max(0.6, Math.min(safeW(r), safeH(r)) * k))}" fill="currentColor" stroke="none"/>`;
};
/** a small arrow head at (x,y) pointing along (dx,dy), sized to the node */
const head = (r: Rect, x: number, y: number, dx: number, dy: number): string => {
  const p = F(r, x, y);
  const s = Math.min(safeW(r), safeH(r)) * 0.09;
  const nx = -dy, ny = dx;
  return polyPath([
    [p[0], p[1]],
    [p[0] - dx * s + nx * s * 0.55, p[1] - dy * s + ny * s * 0.55],
    [p[0] - dx * s - nx * s * 0.55, p[1] - dy * s - ny * s * 0.55],
  ]);
};

const glyph = (label: string, size: [number, number], path: (r: Rect) => string, decor?: (r: Rect) => string): ShapeDef => ({
  label, group: 'arch', size, path, decor, inset: captionBelow,
});

const cloudPath = (r: Rect): string => {
  const w = safeW(r), h = safeH(r), x = r.x, y = r.y;
  const P = (fx: number, fy: number): string => `${n2(x + w * fx)},${n2(y + h * fy)}`;
  return `M${P(0.18, 0.86)} C${P(0.02, 0.86)} ${P(0.02, 0.54)} ${P(0.20, 0.54)} ` +
         `C${P(0.17, 0.26)} ${P(0.44, 0.14)} ${P(0.53, 0.33)} ` +
         `C${P(0.63, 0.14)} ${P(0.88, 0.22)} ${P(0.84, 0.50)} ` +
         `C${P(1.0, 0.54)} ${P(0.99, 0.86)} ${P(0.84, 0.86)} Z`;
};

export const NETWORK_SHAPES: Record<string, ShapeDef> = {
  netServer: glyph('Server', [96, 108],
    (r) => rrPath(r, clamp(Math.min(safeW(r), safeH(r)) * 0.08, 2, 8)),
    (r) => decorPath([line(r, 0, 0.3, 1, 0.3), line(r, 0, 0.6, 1, 0.6)].join(' '), { width: 1 }) +
      dot(r, 0.16, 0.15) + dot(r, 0.16, 0.45) + dot(r, 0.16, 0.75) +
      decorPath([line(r, 0.32, 0.15, 0.84, 0.15), line(r, 0.32, 0.45, 0.84, 0.45), line(r, 0.32, 0.75, 0.84, 0.75)].join(' '), { width: 1, opacity: 0.5 })),

  netRack: glyph('Rack', [104, 150],
    (r) => rrPath(r, clamp(Math.min(safeW(r), safeH(r)) * 0.05, 2, 7)),
    (r) => {
      const d: string[] = [];
      for (let i = 1; i < 6; i++) d.push(line(r, 0.08, i / 6, 0.92, i / 6));
      d.push(line(r, 0.08, 0, 0.08, 1), line(r, 0.92, 0, 0.92, 1));
      return decorPath(d.join(' '), { width: 1 }) + dot(r, 0.16, 1 / 12, 0.022) + dot(r, 0.16, 3 / 12, 0.022) + dot(r, 0.16, 5 / 12, 0.022);
    }),

  netRouter: glyph('Router', [110, 90],
    (r) => rrPath(r, Math.min(safeW(r), safeH(r)) * 0.45),
    (r) => decorPath([
      line(r, 0.28, 0.5, 0.72, 0.5), line(r, 0.5, 0.28, 0.5, 0.72),
    ].join(' '), { width: 1.1 }) +
      decorPath([head(r, 0.78, 0.5, 1, 0), head(r, 0.22, 0.5, -1, 0), head(r, 0.5, 0.22, 0, -1), head(r, 0.5, 0.78, 0, 1)].join(' '), { fill: 'currentColor', width: 0.5 })),

  netSwitch: glyph('Switch', [116, 80],
    (r) => rrPath(r, clamp(Math.min(safeW(r), safeH(r)) * 0.12, 2, 9)),
    (r) => decorPath([line(r, 0.22, 0.35, 0.7, 0.35), line(r, 0.78, 0.65, 0.3, 0.65)].join(' '), { width: 1.1 }) +
      decorPath([head(r, 0.78, 0.35, 1, 0), head(r, 0.22, 0.65, -1, 0)].join(' '), { fill: 'currentColor', width: 0.5 })),

  netFirewall: glyph('Firewall', [110, 92],
    (r) => rrPath(r, 2),
    (r) => {
      const d: string[] = [line(r, 0, 1 / 3, 1, 1 / 3), line(r, 0, 2 / 3, 1, 2 / 3)];
      d.push(line(r, 0.5, 0, 0.5, 1 / 3));
      d.push(line(r, 0.25, 1 / 3, 0.25, 2 / 3), line(r, 0.75, 1 / 3, 0.75, 2 / 3));
      d.push(line(r, 0.5, 2 / 3, 0.5, 1));
      return decorPath(d.join(' '), { width: 1 });
    }),

  netLoadBalancer: glyph('Load balancer', [116, 96],
    (r) => rrPath(r, clamp(Math.min(safeW(r), safeH(r)) * 0.1, 2, 9)),
    (r) => decorPath([
      line(r, 0.14, 0.5, 0.42, 0.5),
      line(r, 0.42, 0.5, 0.72, 0.22), line(r, 0.42, 0.5, 0.72, 0.5), line(r, 0.42, 0.5, 0.72, 0.78),
    ].join(' '), { width: 1.1 }) +
      decorPath([head(r, 0.82, 0.2, 0.75, -0.66), head(r, 0.84, 0.5, 1, 0), head(r, 0.82, 0.8, 0.75, 0.66)].join(' '), { fill: 'currentColor', width: 0.5 })),

  netStorage: glyph('Storage', [104, 112],
    (r) => cylinderPath(r, 0.14),
    (r) => decorPath(cylinderLid(r, 0.14), { width: 1.1 }) +
      decorPath([
        `M${n2(r.x)},${n2(r.y + safeH(r) * 0.46)} A${n2(safeW(r) / 2)},${n2(safeH(r) * 0.14)} 0 0 0 ${n2(r.x + safeW(r))},${n2(r.y + safeH(r) * 0.46)}`,
        `M${n2(r.x)},${n2(r.y + safeH(r) * 0.7)} A${n2(safeW(r) / 2)},${n2(safeH(r) * 0.14)} 0 0 0 ${n2(r.x + safeW(r))},${n2(r.y + safeH(r) * 0.7)}`,
      ].join(' '), { width: 1, opacity: 0.6 })),

  netVm: glyph('Virtual machine', [112, 96],
    (r) => rrPath(r, clamp(Math.min(safeW(r), safeH(r)) * 0.1, 2, 9)),
    (r) => decorPath(box(r, 0.14, 0.16, 0.72, 0.5, 2), { width: 1, dash: '4 3' }) +
      decorPath([line(r, 0.34, 0.82, 0.66, 0.82), line(r, 0.5, 0.66, 0.5, 0.82)].join(' '), { width: 1 })),

  netContainer: glyph('Container', [104, 92],
    (r) => rrPath(r, clamp(Math.min(safeW(r), safeH(r)) * 0.07, 2, 7)),
    (r) => decorPath([
      line(r, 0, 0.26, 1, 0.26),
      line(r, 0.3, 0.26, 0.3, 1), line(r, 0.55, 0.26, 0.55, 1), line(r, 0.8, 0.26, 0.8, 1),
    ].join(' '), { width: 1 })),

  netCluster: glyph('Cluster', [128, 104],
    (r) => rrPath(r, clamp(Math.min(safeW(r), safeH(r)) * 0.08, 2, 9)),
    (r) => decorPath([
      box(r, 0.08, 0.12, 0.34, 0.34, 2), box(r, 0.56, 0.12, 0.34, 0.34, 2),
      box(r, 0.08, 0.56, 0.34, 0.34, 2), box(r, 0.56, 0.56, 0.34, 0.34, 2),
    ].join(' '), { width: 1 }) +
      decorPath([line(r, 0.42, 0.29, 0.56, 0.29), line(r, 0.42, 0.73, 0.56, 0.73), line(r, 0.25, 0.46, 0.25, 0.56), line(r, 0.73, 0.46, 0.73, 0.56)].join(' '), { width: 1, opacity: 0.6 })),

  netCloud: glyph('Internet cloud', [150, 100], cloudPath,
    (r) => decorPath(ellipsePath(r.x + safeW(r) * 0.5, r.y + safeH(r) * 0.58, safeW(r) * 0.16, safeH(r) * 0.16), { width: 1, opacity: 0.45 }) +
      decorPath([line(r, 0.34, 0.58, 0.66, 0.58), line(r, 0.5, 0.42, 0.5, 0.74)].join(' '), { width: 1, opacity: 0.45 })),

  netMobile: glyph('Mobile', [64, 108],
    (r) => rrPath(r, clamp(Math.min(safeW(r), safeH(r)) * 0.18, 3, 12)),
    (r) => decorPath(box(r, 0.12, 0.14, 0.76, 0.66, 1), { width: 1 }) +
      decorPath(line(r, 0.38, 0.9, 0.62, 0.9), { width: 1.4 })),

  netLaptop: glyph('Laptop', [132, 96],
    (r) => rrPath({ x: r.x + safeW(r) * 0.12, y: r.y, w: safeW(r) * 0.76, h: safeH(r) * 0.72 }, clamp(Math.min(safeW(r), safeH(r)) * 0.05, 1.5, 6)),
    (r) => decorPath(polyPath([
      F(r, 0.02, 1), F(r, 0.98, 1), F(r, 0.88, 0.78), F(r, 0.12, 0.78),
    ]), { width: 1 }) +
      decorPath(box(r, 0.18, 0.08, 0.64, 0.56, 1), { width: 1, opacity: 0.55 })),

  netPrinter: glyph('Printer', [116, 96],
    (r) => rrPath({ x: r.x, y: r.y + safeH(r) * 0.34, w: safeW(r), h: safeH(r) * 0.5 }, clamp(Math.min(safeW(r), safeH(r)) * 0.06, 1.5, 7)),
    (r) => decorPath(box(r, 0.2, 0.04, 0.6, 0.3), { width: 1 }) +
      decorPath(box(r, 0.2, 0.7, 0.6, 0.26), { width: 1 }) +
      dot(r, 0.86, 0.44, 0.025)),
};
