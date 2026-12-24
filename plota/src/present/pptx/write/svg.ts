/**
 * SVG → DrawingML geometry.
 *
 * Two uses: a shape outline (`engine/shapes.shapePath` gives every Plota
 * shape as an SVG path, so any kind PowerPoint has no preset for still
 * becomes an editable custom-geometry shape), and SVG pictures (icons, the
 * converter's vector graphics), which become native vector shapes when they
 * are made of plain paths with flat fills and strokes — editable, recolourable
 * and crisp in every viewer, no raster fallback needed. An SVG that uses
 * anything else (text, filters, gradients on strokes, clip paths) is reported
 * as not convertible and goes out as a picture instead.
 */
import { type El, parse } from '../xml.ts';
import { esc, int, parseColor, type Rgba } from './xml.ts';

export type PCmd = { k: 'M' | 'L'; p: [number, number] } | { k: 'C'; p: [number, number, number, number, number, number] } | { k: 'Z' };

type Mat = [number, number, number, number, number, number];
const IDENT: Mat = [1, 0, 0, 1, 0, 0];
const mul = (m: Mat, n: Mat): Mat => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
];
const ap = (m: Mat, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

// ───────────────────────────────────────────── path data

const NUM = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g;

/** Arc (endpoint form) → cubic Béziers. */
function arcToCubics(x1: number, y1: number, rx: number, ry: number, phiDeg: number, large: boolean, sweep: boolean, x2: number, y2: number): number[][] {
  if (rx === 0 || ry === 0 || (x1 === x2 && y1 === y2)) return [[x1, y1, x2, y2, x2, y2]];
  const phi = (phiDeg * Math.PI) / 180;
  const cos = Math.cos(phi); const sin = Math.sin(phi);
  const dx = (x1 - x2) / 2; const dy = (y1 - y2) / 2;
  const x1p = cos * dx + sin * dy; const y1p = -sin * dx + cos * dy;
  rx = Math.abs(rx); ry = Math.abs(ry);
  const lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lam > 1) { rx *= Math.sqrt(lam); ry *= Math.sqrt(lam); }
  const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
  let co = Math.sqrt(Math.max(0, num / den));
  if (large === sweep) co = -co;
  const cxp = (co * rx * y1p) / ry; const cyp = (-co * ry * x1p) / rx;
  const cx = cos * cxp - sin * cyp + (x1 + x2) / 2;
  const cy = sin * cxp + cos * cyp + (y1 + y2) / 2;
  const angle = (ux: number, uy: number, vx: number, vy: number): number => {
    const a = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    return a;
  };
  const t1 = angle(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let dt = angle((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (!sweep && dt > 0) dt -= 2 * Math.PI;
  else if (sweep && dt < 0) dt += 2 * Math.PI;
  const n = Math.max(1, Math.ceil(Math.abs(dt) / (Math.PI / 2) - 1e-9));
  const step = dt / n;
  const k = (4 / 3) * Math.tan(step / 4);
  const out: number[][] = [];
  let t = t1;
  const pt = (a: number): [number, number] => {
    const ex = rx * Math.cos(a); const ey = ry * Math.sin(a);
    return [cos * ex - sin * ey + cx, sin * ex + cos * ey + cy];
  };
  const dpt = (a: number): [number, number] => {
    const ex = -rx * Math.sin(a); const ey = ry * Math.cos(a);
    return [cos * ex - sin * ey, sin * ex + cos * ey];
  };
  for (let i = 0; i < n; i++) {
    const a0 = t; const a1 = t + step;
    const p0 = pt(a0); const p1 = pt(a1); const d0 = dpt(a0); const d1 = dpt(a1);
    out.push([p0[0] + k * d0[0], p0[1] + k * d0[1], p1[0] - k * d1[0], p1[1] - k * d1[1], p1[0], p1[1]]);
    t = a1;
  }
  return out;
}

/** SVG path data → absolute M / L / C / Z commands (Q, S, T, H, V and A converted). */
export function parsePath(d: string): PCmd[] {
  const out: PCmd[] = [];
  const re = /([MmLlHhVvCcSsQqTtAaZz])([^MmLlHhVvCcSsQqTtAaZz]*)/g;
  let x = 0; let y = 0; let sx = 0; let sy = 0;
  let lcx = 0; let lcy = 0; let lq: [number, number] | undefined; let prev = '';
  let m: RegExpExecArray | null;
  while ((m = re.exec(d))) {
    const c = m[1];
    const rel = c === c.toLowerCase() && c !== 'z' && c !== 'Z' ? true : false;
    const C = c.toUpperCase();
    let nums: number[];
    if (C === 'A') {
      // flags can be written without separators ("a1 1 0 01.5.5")
      nums = [];
      const s = m[2];
      let i = 0;
      let idx = 0;
      const numRe = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;
      while (i < s.length) {
        const ch = s[i];
        if (ch === ' ' || ch === ',' || ch === '\n' || ch === '\t' || ch === '\r') { i++; continue; }
        const slot = idx % 7;
        if ((slot === 3 || slot === 4) && (ch === '0' || ch === '1')) { nums.push(Number(ch)); i++; idx++; continue; }
        numRe.lastIndex = i;
        const mm = numRe.exec(s);
        if (!mm) break;
        nums.push(Number(mm[0]));
        i = numRe.lastIndex;
        idx++;
      }
    } else {
      nums = (m[2].match(NUM) ?? []).map(Number);
    }
    const ox = (): number => (rel ? x : 0);
    const oy = (): number => (rel ? y : 0);
    if (C === 'Z') {
      out.push({ k: 'Z' });
      x = sx; y = sy; prev = 'Z';
      continue;
    }
    let i = 0;
    const take = (n: number): boolean => i + n <= nums.length;
    let first = true;
    while (take(C === 'H' || C === 'V' ? 1 : C === 'A' ? 7 : C === 'C' ? 6 : C === 'S' || C === 'Q' ? 4 : 2)) {
      switch (C) {
        case 'M': {
          const nx = nums[i] + ox(); const ny = nums[i + 1] + oy(); i += 2;
          if (first) { out.push({ k: 'M', p: [nx, ny] }); sx = nx; sy = ny; } else out.push({ k: 'L', p: [nx, ny] });
          x = nx; y = ny; break;
        }
        case 'L': { x = nums[i] + ox(); y = nums[i + 1] + oy(); i += 2; out.push({ k: 'L', p: [x, y] }); break; }
        case 'H': { x = nums[i] + ox(); i += 1; out.push({ k: 'L', p: [x, y] }); break; }
        case 'V': { y = nums[i] + oy(); i += 1; out.push({ k: 'L', p: [x, y] }); break; }
        case 'C': {
          const p = [nums[i] + ox(), nums[i + 1] + oy(), nums[i + 2] + ox(), nums[i + 3] + oy(), nums[i + 4] + ox(), nums[i + 5] + oy()] as [number, number, number, number, number, number];
          i += 6; out.push({ k: 'C', p }); lcx = p[2]; lcy = p[3]; x = p[4]; y = p[5]; break;
        }
        case 'S': {
          const [c1x, c1y] = prev === 'C' || prev === 'S' ? [2 * x - lcx, 2 * y - lcy] : [x, y];
          const p = [c1x, c1y, nums[i] + ox(), nums[i + 1] + oy(), nums[i + 2] + ox(), nums[i + 3] + oy()] as [number, number, number, number, number, number];
          i += 4; out.push({ k: 'C', p }); lcx = p[2]; lcy = p[3]; x = p[4]; y = p[5]; break;
        }
        case 'Q': case 'T': {
          let qx: number; let qy: number; let ex: number; let ey: number;
          if (C === 'Q') { qx = nums[i] + ox(); qy = nums[i + 1] + oy(); ex = nums[i + 2] + ox(); ey = nums[i + 3] + oy(); i += 4; }
          else { [qx, qy] = lq && (prev === 'Q' || prev === 'T') ? [2 * x - lq[0], 2 * y - lq[1]] : [x, y]; ex = nums[i] + ox(); ey = nums[i + 1] + oy(); i += 2; }
          out.push({ k: 'C', p: [x + (2 / 3) * (qx - x), y + (2 / 3) * (qy - y), ex + (2 / 3) * (qx - ex), ey + (2 / 3) * (qy - ey), ex, ey] });
          lq = [qx, qy]; x = ex; y = ey; break;
        }
        case 'A': {
          const [rx, ry, rot, la, sw, ex0, ey0] = nums.slice(i, i + 7);
          i += 7;
          const ex = ex0 + ox(); const ey = ey0 + oy();
          for (const c3 of arcToCubics(x, y, rx, ry, rot, !!la, !!sw, ex, ey)) out.push({ k: 'C', p: c3 as [number, number, number, number, number, number] });
          x = ex; y = ey; break;
        }
        default: i = nums.length;
      }
      prev = C === 'M' ? 'L' : C;
      first = false;
    }
    if (C !== 'C' && C !== 'S') { /* reflection only after curves */ }
    if (C !== 'Q' && C !== 'T') lq = undefined;
  }
  return out;
}

export function bounds(cmds: PCmd[]): [number, number, number, number] | undefined {
  let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
  for (const c of cmds) {
    if (c.k === 'Z') continue;
    for (let i = 0; i < c.p.length; i += 2) {
      x0 = Math.min(x0, c.p[i]); x1 = Math.max(x1, c.p[i]); y0 = Math.min(y0, c.p[i + 1]); y1 = Math.max(y1, c.p[i + 1]);
    }
  }
  return Number.isFinite(x0) ? [x0, y0, x1 - x0, y1 - y0] : undefined;
}

export function mapCmds(cmds: PCmd[], f: (x: number, y: number) => [number, number]): PCmd[] {
  return cmds.map((c) => {
    if (c.k === 'Z') return c;
    if (c.k === 'C') {
      const a = f(c.p[0], c.p[1]); const b = f(c.p[2], c.p[3]); const e = f(c.p[4], c.p[5]);
      return { k: 'C', p: [a[0], a[1], b[0], b[1], e[0], e[1]] };
    }
    return { k: c.k, p: f(c.p[0], c.p[1]) };
  });
}

/**
 * `<a:custGeom>` for commands already in the shape's own EMU space (0…w, 0…h).
 * `fill:false` draws the outline only (an open polyline).
 */
export function custGeom(paths: { cmds: PCmd[]; fill?: boolean; stroke?: boolean }[], w: number, h: number): string {
  const W = Math.max(1, int(w)); const H = Math.max(1, int(h));
  const pt = (x: number, y: number): string => `<a:pt x="${int(x)}" y="${int(y)}"/>`;
  const body = paths.map((p) => {
    let s = '';
    let open = false;
    for (const c of p.cmds) {
      if (c.k === 'M') { s += `<a:moveTo>${pt(c.p[0], c.p[1])}</a:moveTo>`; open = true; }
      else if (c.k === 'L') { if (!open) { s += `<a:moveTo>${pt(c.p[0], c.p[1])}</a:moveTo>`; open = true; } else s += `<a:lnTo>${pt(c.p[0], c.p[1])}</a:lnTo>`; }
      else if (c.k === 'C') s += `<a:cubicBezTo>${pt(c.p[0], c.p[1])}${pt(c.p[2], c.p[3])}${pt(c.p[4], c.p[5])}</a:cubicBezTo>`;
      else s += '<a:close/>';
    }
    return `<a:path w="${W}" h="${H}"${p.fill === false ? ' fill="none"' : ''}${p.stroke === false ? ' stroke="0"' : ''}>${s}</a:path>`;
  }).join('');
  return `<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="0" t="0" r="r" b="b"/><a:pathLst>${body}</a:pathLst></a:custGeom>`;
}

// ───────────────────────────────────────────── SVG documents

export interface VecShape {
  /** commands in the SVG's viewport units (after its transforms) */
  cmds: PCmd[];
  fill?: Rgba;
  stroke?: Rgba;
  /** viewport units */
  strokeWidth: number;
  cap?: 'butt' | 'round' | 'square';
  join?: 'miter' | 'round' | 'bevel';
  dash?: number[];
}

export interface SvgPicture {
  /** the image an SVG wraps (the converter's cropped / mirrored pictures) */
  src: string;
  /** crop fractions of the source */
  crop: { l: number; t: number; r: number; b: number };
  flipH: boolean; flipV: boolean;
  opacity: number;
}

export type SvgAnalysis =
  | { kind: 'vector'; shapes: VecShape[]; vb: [number, number, number, number] }
  | { kind: 'picture'; pic: SvgPicture; vb: [number, number, number, number] }
  | { kind: 'other'; why: string };

function parseTransform(t: string | undefined): Mat {
  if (!t) return IDENT;
  let m = IDENT;
  const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g;
  let x: RegExpExecArray | null;
  while ((x = re.exec(t))) {
    const v = (x[2].match(NUM) ?? []).map(Number);
    let n: Mat = IDENT;
    switch (x[1]) {
      case 'matrix': if (v.length === 6) n = v as Mat; break;
      case 'translate': n = [1, 0, 0, 1, v[0] ?? 0, v[1] ?? 0]; break;
      case 'scale': n = [v[0] ?? 1, 0, 0, v[1] ?? v[0] ?? 1, 0, 0]; break;
      case 'rotate': {
        const r = ((v[0] ?? 0) * Math.PI) / 180;
        const c = Math.cos(r); const s = Math.sin(r);
        const cx = v[1] ?? 0; const cy = v[2] ?? 0;
        n = mul(mul([1, 0, 0, 1, cx, cy], [c, s, -s, c, 0, 0]), [1, 0, 0, 1, -cx, -cy]);
        break;
      }
      case 'skewX': n = [1, 0, Math.tan(((v[0] ?? 0) * Math.PI) / 180), 1, 0, 0]; break;
      case 'skewY': n = [1, Math.tan(((v[0] ?? 0) * Math.PI) / 180), 0, 1, 0, 0]; break;
      default: break;
    }
    m = mul(m, n);
  }
  return m;
}

function styleMap(el: El): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of ['fill', 'stroke', 'stroke-width', 'opacity', 'fill-opacity', 'stroke-opacity', 'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray', 'fill-rule', 'display', 'visibility', 'color']) {
    if (el.a[k] !== undefined) out[k] = el.a[k];
  }
  for (const decl of (el.a.style ?? '').split(';')) {
    const i = decl.indexOf(':');
    if (i > 0) out[decl.slice(0, i).trim()] = decl.slice(i + 1).trim();
  }
  return out;
}

const SHAPE_TAGS = new Set(['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon']);
const SKIP_TAGS = new Set(['title', 'desc', 'metadata', 'defs', 'style']);

function elementCmds(el: El): PCmd[] | undefined {
  const n = (k: string, d = 0): number => { const v = parseFloat(el.a[k] ?? ''); return Number.isFinite(v) ? v : d; };
  switch (el.n) {
    case 'path': return parsePath(el.a.d ?? '');
    case 'rect': {
      const x = n('x'); const y = n('y'); const w = n('width'); const h = n('height');
      if (w <= 0 || h <= 0) return [];
      let rx = el.a.rx !== undefined ? n('rx') : el.a.ry !== undefined ? n('ry') : 0;
      let ry = el.a.ry !== undefined ? n('ry') : rx;
      rx = Math.min(rx, w / 2); ry = Math.min(ry, h / 2);
      if (!rx || !ry) return [{ k: 'M', p: [x, y] }, { k: 'L', p: [x + w, y] }, { k: 'L', p: [x + w, y + h] }, { k: 'L', p: [x, y + h] }, { k: 'Z' }];
      return parsePath(`M${x + rx},${y}H${x + w - rx}A${rx},${ry} 0 0 1 ${x + w},${y + ry}V${y + h - ry}A${rx},${ry} 0 0 1 ${x + w - rx},${y + h}H${x + rx}A${rx},${ry} 0 0 1 ${x},${y + h - ry}V${y + ry}A${rx},${ry} 0 0 1 ${x + rx},${y}Z`);
    }
    case 'circle': case 'ellipse': {
      const cx = n('cx'); const cy = n('cy');
      const rx = el.n === 'circle' ? n('r') : n('rx'); const ry = el.n === 'circle' ? n('r') : n('ry');
      if (rx <= 0 || ry <= 0) return [];
      return parsePath(`M${cx - rx},${cy}A${rx},${ry} 0 1 0 ${cx + rx},${cy}A${rx},${ry} 0 1 0 ${cx - rx},${cy}Z`);
    }
    case 'line': return [{ k: 'M', p: [n('x1'), n('y1')] }, { k: 'L', p: [n('x2'), n('y2')] }];
    case 'polyline': case 'polygon': {
      const v = (el.a.points?.match(NUM) ?? []).map(Number);
      const out: PCmd[] = [];
      for (let i = 0; i + 1 < v.length; i += 2) out.push({ k: i ? 'L' : 'M', p: [v[i], v[i + 1]] });
      if (el.n === 'polygon' && out.length) out.push({ k: 'Z' });
      return out;
    }
    default: return undefined;
  }
}

function attrNum(v: string | undefined, d: number): number {
  const x = parseFloat(v ?? '');
  return Number.isFinite(x) ? x : d;
}

/**
 * Read an SVG: plain vector shapes, one wrapped picture, or neither. Inherited
 * paint (fill, stroke, widths, opacity, `currentColor`) is resolved; transforms
 * are applied to the coordinates.
 */
export function analyseSvg(text: string): SvgAnalysis {
  if (text.length > 400_000) return { kind: 'other', why: 'large SVG' };
  const doc = parse(text);
  const root = doc.c.find((e) => e.n === 'svg' || e.n.endsWith(':svg'));
  if (!root) return { kind: 'other', why: 'no <svg> root' };
  const vbv = (root.a.viewBox ?? '').match(NUM)?.map(Number);
  const W = attrNum(root.a.width, vbv?.[2] ?? 0); const H = attrNum(root.a.height, vbv?.[3] ?? 0);
  const vb: [number, number, number, number] = vbv && vbv.length === 4 ? [vbv[0], vbv[1], vbv[2], vbv[3]] : [0, 0, W || 24, H || 24];
  if (vb[2] <= 0 || vb[3] <= 0) return { kind: 'other', why: 'empty viewBox' };

  // one <image> (optionally in a mirroring group, with an opacity): a cropped picture
  const images: { el: El; m: Mat; op: number }[] = [];
  const shapes: VecShape[] = [];
  let why = '';
  const walk = (el: El, m: Mat, inh: Record<string, string>, op: number): void => {
    if (why) return;
    const tag = el.n.includes(':') ? el.n.slice(el.n.indexOf(':') + 1) : el.n;
    if (SKIP_TAGS.has(tag)) return;
    const st = { ...inh, ...styleMap(el) };
    delete st.opacity;
    const own = styleMap(el);
    if (own.display === 'none' || own.visibility === 'hidden') return;
    const o = op * attrNum(own.opacity, 1);
    const mm = mul(m, parseTransform(el.a.transform));
    if (el.a.filter || el.a['clip-path'] || el.a.mask) { why = 'filters, clips or masks'; return; }
    if (tag === 'svg' || tag === 'g' || tag === 'a') {
      for (const c of el.c) walk(c, mm, st, o);
      return;
    }
    if (tag === 'image') { images.push({ el, m: mm, op: o }); return; }
    if (tag === 'use' || tag === 'text' || tag === 'foreignObject' || tag === 'pattern' || tag === 'symbol') { why = `<${tag}>`; return; }
    if (!SHAPE_TAGS.has(tag)) return;
    const cmds = elementCmds({ ...el, n: tag });
    if (!cmds || !cmds.length) return;
    const cur = st.color ?? '#000000';
    const paint = (v: string | undefined, def: string | undefined): Rgba | undefined | 'bad' => {
      const s = (v ?? def)?.trim();
      if (!s || s === 'none') return undefined;
      if (s.startsWith('url(')) return 'bad';
      return parseColor(s === 'currentColor' ? cur : s) ?? 'bad';
    };
    const fill = paint(st.fill, '#000000');
    const stroke = paint(st.stroke, undefined);
    if (fill === 'bad' || stroke === 'bad') { why = 'gradient or unknown paint'; return; }
    const fo = attrNum(st['fill-opacity'], 1) * o;
    const so = attrNum(st['stroke-opacity'], 1) * o;
    const scale = Math.sqrt(Math.abs(mm[0] * mm[3] - mm[1] * mm[2])) || 1;
    const sw = attrNum(st['stroke-width'], 1) * scale;
    const dash = st['stroke-dasharray'] && st['stroke-dasharray'] !== 'none'
      ? (st['stroke-dasharray'].match(NUM) ?? []).map((v) => Number(v) * scale) : undefined;
    const isLine = tag === 'line' || tag === 'polyline';
    shapes.push({
      cmds: mapCmds(cmds, (x, y) => ap(mm, x, y)),
      ...(fill && !isLine ? { fill: { hex: fill.hex, a: fill.a * fo } } : {}),
      ...(stroke && sw > 0 ? { stroke: { hex: stroke.hex, a: stroke.a * so } } : {}),
      strokeWidth: sw,
      ...(st['stroke-linecap'] ? { cap: st['stroke-linecap'] as VecShape['cap'] } : {}),
      ...(st['stroke-linejoin'] ? { join: (st['stroke-linejoin'] === 'miter-clip' || st['stroke-linejoin'] === 'arcs' ? 'miter' : st['stroke-linejoin']) as VecShape['join'] } : {}),
      ...(dash?.length ? { dash } : {}),
    });
  };
  walk(root, IDENT, {}, 1);
  if (why) return { kind: 'other', why };
  if (images.length === 1 && !shapes.length) {
    const { el, m, op } = images[0];
    const href = el.a.href ?? el.a['xlink:href'] ?? '';
    if (!href.startsWith('data:image/')) return { kind: 'other', why: 'linked image' };
    if (Math.abs(m[1]) > 1e-9 || Math.abs(m[2]) > 1e-9) return { kind: 'other', why: 'rotated image' };
    const x = attrNum(el.a.x, 0); const y = attrNum(el.a.y, 0); const w = attrNum(el.a.width, 0); const h = attrNum(el.a.height, 0);
    if (w <= 0 || h <= 0) return { kind: 'other', why: 'empty image' };
    const [ax, ay] = ap(m, x, y); const [bx, by] = ap(m, x + w, y + h);
    const flipH = bx < ax; const flipV = by < ay;
    const ix0 = Math.min(ax, bx); const iy0 = Math.min(ay, by); const iw = Math.abs(bx - ax); const ih = Math.abs(by - ay);
    // the crop is in the source's own space: a mirrored picture keeps the mirrored side
    let l = (vb[0] - ix0) / iw; let r = (ix0 + iw - (vb[0] + vb[2])) / iw;
    let t = (vb[1] - iy0) / ih; let b = (iy0 + ih - (vb[1] + vb[3])) / ih;
    if (flipH) [l, r] = [r, l];
    if (flipV) [t, b] = [b, t];
    return { kind: 'picture', vb, pic: { src: href, crop: { l, t, r, b }, flipH, flipV, opacity: op * attrNum(el.a.opacity, 1) } };
  }
  if (images.length) return { kind: 'other', why: 'pictures mixed with shapes' };
  if (!shapes.length) return { kind: 'other', why: 'nothing drawn' };
  if (shapes.length > 400) return { kind: 'other', why: 'too many shapes' };
  return { kind: 'vector', shapes, vb };
}

/** A `<a:ln>` for an SVG stroke (width already in EMU). */
export function vecLine(s: VecShape, wEmu: number): string {
  if (!s.stroke) return '<a:ln><a:noFill/></a:ln>';
  const cap = s.cap === 'round' ? ' cap="rnd"' : s.cap === 'square' ? ' cap="sq"' : '';
  const join = s.join === 'round' ? '<a:round/>' : s.join === 'bevel' ? '<a:bevel/>' : '<a:miter lim="800000"/>';
  const a = Math.round(Math.max(0, Math.min(1, s.stroke.a)) * 100000);
  const clr = `<a:srgbClr val="${esc(s.stroke.hex)}"${a < 100000 ? `><a:alpha val="${a}"/></a:srgbClr>` : '/>'}`;
  const dash = s.dash?.length && s.strokeWidth > 0
    ? `<a:custDash>${pairs(s.dash).map(([d, sp]) => `<a:ds d="${int((d / s.strokeWidth) * 100000)}" sp="${int((sp / s.strokeWidth) * 100000)}"/>`).join('')}</a:custDash>` : '';
  return `<a:ln w="${Math.max(0, int(wEmu))}"${cap}><a:solidFill>${clr}</a:solidFill>${dash}${join}</a:ln>`;
}

function pairs(v: number[]): [number, number][] {
  const list = v.length % 2 ? [...v, ...v] : v;
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < list.length; i += 2) out.push([Math.max(0.01, list[i]), Math.max(0.01, list[i + 1])]);
  return out;
}
