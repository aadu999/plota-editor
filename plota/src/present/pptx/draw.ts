/**
 * The drawing side of the converter: affine transforms, and the Plota
 * primitives a DrawingML shape becomes — a native rect / ellipse / image
 * node when it can be one (editable, crisp), an SVG picture of its exact
 * outline otherwise, text holders on top.
 *
 * Everything is clipped to the slide: a Plota page grows to fit content that
 * sticks out of it, so a bleed (a photo past the slide edge, an off-slide
 * group) is cut at the edge, the way PowerPoint shows it.
 */
import type { DNode, NodeStyle, Gradient } from '../../engine/types';
import { gradientStyle } from '../../colour/gradient.ts';
import type { Page } from '../page.ts';
import { r1 } from '../page.ts';
import { PAGE_BORDER, SLIDE_H, SLIDE_W } from '../workarounds.ts';
import type { Cmd } from './geom.ts';
import type { Holder } from './text.ts';

// ───────────────────────────────────────────── affine

/** [a, b, c, d, e, f]: x' = a·x + c·y + e, y' = b·x + d·y + f */
export type Mat = [number, number, number, number, number, number];

export const IDENT: Mat = [1, 0, 0, 1, 0, 0];

export function mul(m: Mat, n: Mat): Mat {
  return [
    m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

export const apply = (m: Mat, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
export const translate = (x: number, y: number): Mat => [1, 0, 0, 1, x, y];
export const scale = (sx: number, sy: number): Mat => [sx, 0, 0, sy, 0, 0];
export function rotateAbout(deg: number, cx: number, cy: number): Mat {
  const r = (deg * Math.PI) / 180;
  const c = Math.cos(r); const s = Math.sin(r);
  return mul(translate(cx, cy), mul([c, s, -s, c, 0, 0], translate(-cx, -cy)));
}

/** Rotation (degrees), scale and mirroring of a matrix. */
export function decompose(m: Mat): { rot: number; sx: number; sy: number; flip: boolean } {
  const det = m[0] * m[3] - m[1] * m[2];
  const sx = Math.hypot(m[0], m[1]);
  const flip = det < 0;
  const sy = Math.abs(det) / (sx || 1);
  let rot = (Math.atan2(m[1], m[0]) * 180) / Math.PI;
  if (Math.abs(rot) < 0.01) rot = 0;
  return { rot, sx, sy, flip };
}

/** Is the matrix only scale and translation (axis-aligned, positive scale)? */
export const axisAligned = (m: Mat): boolean => Math.abs(m[1]) < 1e-9 && Math.abs(m[2]) < 1e-9 && m[0] > 0 && m[3] > 0;

export function transformCmds(cmds: Cmd[], m: Mat): Cmd[] {
  return cmds.map((c) => {
    if (c.k === 'Z') return c;
    if (c.k === 'C') {
      const [a, b] = apply(m, c.p[0], c.p[1]);
      const [cc, d] = apply(m, c.p[2], c.p[3]);
      const [x, y] = apply(m, c.p[4], c.p[5]);
      return { k: 'C', p: [a, b, cc, d, x, y] };
    }
    const [x, y] = apply(m, c.p[0], c.p[1]);
    return { k: c.k, p: [x, y] };
  });
}

export function cmdsBounds(list: Cmd[][]): [number, number, number, number] | undefined {
  let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
  for (const cmds of list) {
    for (const c of cmds) {
      if (c.k === 'Z') continue;
      for (let i = 0; i < c.p.length; i += 2) {
        x0 = Math.min(x0, c.p[i]); x1 = Math.max(x1, c.p[i]);
        y0 = Math.min(y0, c.p[i + 1]); y1 = Math.max(y1, c.p[i + 1]);
      }
    }
  }
  return Number.isFinite(x0) ? [x0, y0, x1 - x0, y1 - y0] : undefined;
}

const f2 = (v: number): string => String(Math.round(v * 100) / 100);

export function cmdsToD(cmds: Cmd[], ox = 0, oy = 0): string {
  return cmds.map((c) => {
    if (c.k === 'Z') return 'Z';
    const pts: string[] = [];
    for (let i = 0; i < c.p.length; i += 2) pts.push(`${f2(c.p[i] - ox)} ${f2(c.p[i + 1] - oy)}`);
    return c.k + pts.join(' ');
  }).join('');
}

// ───────────────────────────────────────────── paint

export interface Stop { pos: number; c: string; a: number }

export type Fill =
  | { k: 'none' }
  | { k: 'solid'; c: string; a: number }
  | { k: 'grad'; stops: Stop[]; angle: number; radial?: { cx: number; cy: number } }
  | { k: 'pic'; src?: string; crop?: Crop; alpha: number; missing?: string; fx?: PicFx };

/** Picture recolouring PowerPoint applies on the blip. */
export interface PicFx { biLevel?: number; bright?: number; contrast?: number; gray?: boolean; duotone?: [string, string] }

function fxFilter(fx: PicFx): string {
  const parts: string[] = [];
  if (fx.gray || fx.biLevel !== undefined) parts.push('<feColorMatrix type="saturate" values="0"/>');
  if (fx.biLevel !== undefined) {
    const n = 50;
    const tv = Array.from({ length: n }, (_, i) => ((i + 0.5) / n >= fx.biLevel! ? 1 : 0)).join(' ');
    parts.push(`<feComponentTransfer><feFuncR type="discrete" tableValues="${tv}"/><feFuncG type="discrete" tableValues="${tv}"/><feFuncB type="discrete" tableValues="${tv}"/></feComponentTransfer>`);
  }
  if (fx.bright || fx.contrast) {
    const slope = 1 + (fx.contrast ?? 0);
    const icpt = (fx.bright ?? 0) + (1 - slope) / 2;
    const f = `type="linear" slope="${f2(slope)}" intercept="${f2(icpt)}"`;
    parts.push(`<feComponentTransfer><feFuncR ${f}/><feFuncG ${f}/><feFuncB ${f}/></feComponentTransfer>`);
  }
  return `<filter id="fx" color-interpolation-filters="sRGB">${parts.join('')}</filter>`;
}

const hasFx = (fx: PicFx | undefined): fx is PicFx => !!fx && (fx.gray || fx.biLevel !== undefined || !!fx.bright || !!fx.contrast);

export interface Crop { l: number; t: number; r: number; b: number }

/** An outer shadow (slide px): offset, blur (standard deviation), colour and alpha. */
export interface Shadow { dx: number; dy: number; blur: number; c: string; a: number }

export interface Line {
  c: string; a: number;
  /** px */
  w: number;
  dash?: string;
  head?: string; tail?: string;
  /** a gradient outline keeps its first stop's colour */
}

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

const DASH: Record<string, number[]> = {
  dash: [4, 3], sysDash: [3, 1], dot: [1, 1], sysDot: [1, 1], dashDot: [4, 3, 1, 3], lgDash: [8, 3],
  lgDashDot: [8, 3, 1, 3], lgDashDotDot: [8, 3, 1, 3, 1, 3], sysDashDot: [3, 1, 1, 1], sysDashDotDot: [3, 1, 1, 1, 1, 1],
};

export const isDashed = (l: Line | undefined): boolean => !!l?.dash && l.dash !== 'solid';

// ───────────────────────────────────────────── the page writer

export interface ClipBox { x: number; y: number; w: number; h: number }

const SLIDE: ClipBox = { x: 0, y: 0, w: SLIDE_W, h: SLIDE_H };

function intersect(a: ClipBox, b: ClipBox): ClipBox | undefined {
  const x = Math.max(a.x, b.x); const y = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w); const y2 = Math.min(a.y + a.h, b.y + b.h);
  return x2 - x > 0.05 && y2 - y > 0.05 ? { x, y, w: x2 - x, h: y2 - y } : undefined;
}

export interface NodeTag { name?: string; ph?: string; phIdx?: string; role?: string }

/** Writes converted shapes onto a `Page`, tagging every node with where it came from. */
export class Writer {
  readonly pg: Page;
  private svgN = 0;
  private gradN = 0;
  /** ids added since the last `mark()` */
  private markAt = 0;

  constructor(pg: Page) { this.pg = pg; }

  mark(): void { this.markAt = this.pg.order.length; }
  sinceMark(): string[] { return this.pg.order.slice(this.markAt); }

  private tag(id: string | undefined, t: NodeTag): void {
    if (!id) return;
    const n = this.pg.nodes[id];
    const meta: Record<string, unknown> = { ...(n.meta ?? {}) };
    if (t.role) meta.role = t.role;
    if (t.name) meta.pptx = t.name;
    if (t.ph) { meta.ph = t.ph; if (t.phIdx !== undefined) meta.phIdx = t.phIdx; }
    n.meta = meta;
  }

  /** Native rect / ellipse with a solid or gradient fill. */
  shape(kind: 'rect' | 'ellipse', box: ClipBox, fill: Fill, line: Line | undefined, o: { radius?: number; rotation?: number; tag: NodeTag; shadow?: Shadow }): string | undefined {
    let b: ClipBox | undefined = box;
    if (!o.rotation && kind === 'rect') {
      b = intersect(box, SLIDE);
      if (!b) return undefined;
    }
    // a native shape takes the renderer's soft shadow when PowerPoint draws one
    const style: NodeStyle = { fill: 'none', stroke: 'none', strokeWidth: 0, radius: o.radius ?? 0, shadow: !!o.shadow && o.shadow.a > 0.05 };
    if (fill.k === 'solid') {
      style.fill = fill.c;
      if (fill.a < 1) style.fillOpacity = fill.a;
    } else if (fill.k === 'grad') {
      const g: Gradient = fill.radial
        ? { type: 'radial', cx: fill.radial.cx, cy: fill.radial.cy, r: 0.72, stops: fill.stops.map((s) => ({ offset: s.pos, color: s.c, ...(s.a < 1 ? { opacity: s.a } : {}) })) }
        : { type: 'linear', angle: fill.angle, stops: fill.stops.map((s) => ({ offset: s.pos, color: s.c, ...(s.a < 1 ? { opacity: s.a } : {}) })) };
      Object.assign(style, gradientStyle(g));
    }
    if (line && line.a > 0 && line.w > 0) {
      style.stroke = line.c;
      style.strokeWidth = r1(Math.max(0.5, line.w));
    }
    const id = this.pg.rect(b.x, b.y, b.w, b.h, { kind, tstyle: style, dashed: isDashed(line) });
    const n = this.pg.nodes[id];
    n.style = { ...style };
    if (o.rotation) n.rotation = r1(o.rotation);
    this.tag(id, { role: 'shape', ...o.tag });
    return id;
  }

  /** A thin rect standing for an axis-aligned line. */
  hline(x1: number, y1: number, x2: number, y2: number, line: Line, tag: NodeTag): string | undefined {
    const w = Math.max(0.75, line.w);
    const box: ClipBox = Math.abs(y1 - y2) < 0.01
      ? { x: Math.min(x1, x2), y: y1 - w / 2, w: Math.max(Math.abs(x2 - x1), 0.75), h: w }
      : { x: x1 - w / 2, y: Math.min(y1, y2), w, h: Math.max(Math.abs(y2 - y1), 0.75) };
    return this.shape('rect', box, { k: 'solid', c: line.c, a: line.a }, undefined, { tag: { role: 'line', ...tag } });
  }

  /** Paths (slide px) as one SVG picture. */
  svg(paths: { cmds: Cmd[]; fill: Fill; line?: Line; shade?: number; nonzero?: boolean }[], tag: NodeTag, opacity = 1, shadow?: Shadow): string | undefined {
    const sh = shadow && shadow.a > 0.02 ? shadow : undefined;
    const pad = Math.max(0, ...paths.map((p) => (p.line ? p.line.w / 2 + (p.line.head || p.line.tail ? p.line.w * 3 : 0) : 0)))
      + 0.5 + (sh ? Math.max(Math.abs(sh.dx), Math.abs(sh.dy)) + sh.blur * 2.5 : 0);
    const bb = cmdsBounds(paths.map((p) => p.cmds));
    if (!bb) return undefined;
    const raw: ClipBox = { x: bb[0] - pad, y: bb[1] - pad, w: bb[2] + 2 * pad, h: bb[3] + 2 * pad };
    const vb = intersect(raw, SLIDE);
    if (!vb) return undefined;
    const defs: string[] = [];
    const body: string[] = [];
    for (const p of paths) {
      let fillAttr = 'none';
      let fillOp = 1;
      if (p.fill.k === 'solid') { fillAttr = p.fill.c; fillOp = p.fill.a; }
      else if (p.fill.k === 'grad') {
        const id = `g${++this.gradN}`;
        const pb = cmdsBounds([p.cmds]) ?? bb;
        const stops = p.fill.stops.map((s) => `<stop offset="${f2(s.pos)}" stop-color="${s.c}"${s.a < 1 ? ` stop-opacity="${f2(s.a)}"` : ''}/>`).join('');
        if (p.fill.radial) {
          defs.push(`<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${f2(pb[0] + pb[2] * p.fill.radial.cx - vb.x)}" cy="${f2(pb[1] + pb[3] * p.fill.radial.cy - vb.y)}" r="${f2(Math.hypot(pb[2], pb[3]) / 2)}">${stops}</radialGradient>`);
        } else {
          const a = (p.fill.angle * Math.PI) / 180;
          const dx = Math.cos(a); const dy = Math.sin(a);
          const cx = pb[0] + pb[2] / 2 - vb.x; const cy = pb[1] + pb[3] / 2 - vb.y;
          const L = Math.abs(pb[2] * dx) + Math.abs(pb[3] * dy);
          defs.push(`<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${f2(cx - (dx * L) / 2)}" y1="${f2(cy - (dy * L) / 2)}" x2="${f2(cx + (dx * L) / 2)}" y2="${f2(cy + (dy * L) / 2)}">${stops}</linearGradient>`);
        }
        fillAttr = `url(#${id})`;
      } else if (p.fill.k === 'pic' && p.fill.src) {
        const id = `p${++this.gradN}`;
        const pb = cmdsBounds([p.cmds]) ?? bb;
        defs.push(`<clipPath id="${id}"><path d="${cmdsToD(p.cmds, vb.x, vb.y)}"/></clipPath>`);
        body.push(`<image href="${esc(p.fill.src)}" x="${f2(pb[0] - vb.x)}" y="${f2(pb[1] - vb.y)}" width="${f2(pb[2])}" height="${f2(pb[3])}" preserveAspectRatio="xMidYMid slice" clip-path="url(#${id})"${p.fill.alpha < 1 ? ` opacity="${f2(p.fill.alpha)}"` : ''}/>`);
      }
      if (p.shade && fillAttr !== 'none' && p.fill.k === 'solid') {
        fillAttr = shadeHex(fillAttr, p.shade);
      }
      const d = cmdsToD(p.cmds, vb.x, vb.y);
      let strokeAttr = '';
      if (p.line && p.line.a > 0 && p.line.w > 0) {
        const dash = p.line.dash && DASH[p.line.dash] ? ` stroke-dasharray="${DASH[p.line.dash].map((v) => f2(v * p.line!.w)).join(' ')}"` : '';
        strokeAttr = ` stroke="${p.line.c}" stroke-width="${f2(p.line.w)}"${p.line.a < 1 ? ` stroke-opacity="${f2(p.line.a)}"` : ''}${dash} stroke-linejoin="round"`;
      }
      if (fillAttr === 'none' && !strokeAttr) continue;
      body.push(`<path d="${d}" fill="${fillAttr}"${fillOp < 1 ? ` fill-opacity="${f2(fillOp)}"` : ''}${strokeAttr} fill-rule="${p.nonzero ? 'nonzero' : 'evenodd'}"/>`);
      if (p.line && p.line.a > 0) {
        for (const [end, kind] of [['head', p.line.head], ['tail', p.line.tail]] as const) {
          if (!kind || kind === 'none') continue;
          const tri = arrowHead(p.cmds, end, p.line.w, kind);
          if (tri) body.push(`<path d="${cmdsToD(tri, vb.x, vb.y)}" fill="${p.line.c}"${p.line.a < 1 ? ` fill-opacity="${f2(p.line.a)}"` : ''}/>`);
        }
      }
    }
    if (!body.length) return undefined;
    if (sh) defs.push(`<filter id="sh" x="-50%" y="-50%" width="200%" height="200%"><feDropShadow dx="${f2(sh.dx)}" dy="${f2(sh.dy)}" stdDeviation="${f2(sh.blur)}" flood-color="${sh.c}" flood-opacity="${f2(sh.a)}"/></filter>`);
    const open = (opacity < 1 ? `<g opacity="${f2(opacity)}">` : '') + (sh ? '<g filter="url(#sh)">' : '');
    const close = (sh ? '</g>' : '') + (opacity < 1 ? '</g>' : '');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${f2(vb.w)} ${f2(vb.h)}" width="${f2(vb.w)}" height="${f2(vb.h)}" preserveAspectRatio="none">${defs.length ? `<defs>${defs.join('')}</defs>` : ''}${open}${body.join('')}${close}</svg>`;
    this.svgN++;
    return this.picture(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`, vb, 'fill', { role: 'graphic', ...tag });
  }

  /** An image node (data URI), clipped to the slide, optionally cropped. */
  picture(src: string, box: ClipBox, fit: 'fill' | 'cover' | 'contain', tag: NodeTag, o: { crop?: Crop; rotation?: number; opacity?: number; natural?: [number, number]; fx?: PicFx; flip?: { h: boolean; v: boolean } } = {}): string | undefined {
    let crop = o.crop;
    let b = box;
    if (!o.rotation) {
      const c = intersect(box, SLIDE);
      if (!c) return undefined;
      if (c.w < box.w - 0.5 || c.h < box.h - 0.5) {
        // cut the picture at the slide edge: extend the crop by the part outside
        // (the crop is in the source picture's space: a mirrored picture cuts the other side)
        const base = crop ?? { l: 0, t: 0, r: 0, b: 0 };
        const vw = 1 - base.l - base.r; const vh = 1 - base.t - base.b;
        const cl = ((c.x - box.x) / box.w) * vw; const cr = ((box.x + box.w - c.x - c.w) / box.w) * vw;
        const ct = ((c.y - box.y) / box.h) * vh; const cb = ((box.y + box.h - c.y - c.h) / box.h) * vh;
        const fh = !!o.flip?.h; const fv = !!o.flip?.v;
        crop = { l: base.l + (fh ? cr : cl), r: base.r + (fh ? cl : cr), t: base.t + (fv ? cb : ct), b: base.b + (fv ? ct : cb) };
        b = c;
      }
    }
    let final = src;
    let mode = fit;
    const fx = hasFx(o.fx) ? o.fx : undefined;
    const flip = o.flip && (o.flip.h || o.flip.v) ? o.flip : undefined;
    if (fx || flip || (crop && (Math.abs(crop.l) + Math.abs(crop.t) + Math.abs(crop.r) + Math.abs(crop.b)) > 0.0005)) {
      crop = crop ?? { l: 0, t: 0, r: 0, b: 0 };
      // a cropped picture: an SVG that shows the kept part, stretched to the box
      const vw = 1 - crop.l - crop.r; const vh = 1 - crop.t - crop.b;
      if (vw <= 0 || vh <= 0) return undefined;
      const W = Math.max(1, Math.round(b.w)); const H = Math.max(1, Math.round(b.h));
      const iw = W / vw; const ih = H / vh;
      const mirror = flip ? `<g transform="translate(${flip.h ? W : 0} ${flip.v ? H : 0}) scale(${flip.h ? -1 : 1} ${flip.v ? -1 : 1})">` : '';
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" preserveAspectRatio="none">${fx ? `<defs>${fxFilter(fx)}</defs>` : ''}${mirror}<image href="${esc(src)}" x="${f2(-crop.l * iw)}" y="${f2(-crop.t * ih)}" width="${f2(iw)}" height="${f2(ih)}" preserveAspectRatio="none"${fx ? ' filter="url(#fx)"' : ''}/>${mirror ? '</g>' : ''}</svg>`;
      final = `data:image/svg+xml;base64,${b64(svg)}`;
      mode = 'fill';
    }
    const id = this.pg.rect(b.x, b.y, b.w, b.h, { kind: 'image' });
    const n = this.pg.nodes[id] as DNode;
    const aid = assetId(final);
    const mime = /^data:([^;,]+)/.exec(final)?.[1] ?? 'image/png';
    this.pg.assets[aid] = { id: aid, src: final, w: Math.round(o.natural?.[0] ?? b.w), h: Math.round(o.natural?.[1] ?? b.h), name: tag.name ?? 'picture', mime };
    n.styleKey = 'image';
    n.style = { fill: 'none', stroke: 'none', shadow: false, ...(o.opacity !== undefined && o.opacity < 1 ? { opacity: r1(o.opacity * 100) / 100 } : {}) };
    n.image = { src: `asset:${aid}`, assetId: aid, fit: mode, alt: tag.name ?? 'picture', naturalW: Math.round(o.natural?.[0] ?? b.w), naturalH: Math.round(o.natural?.[1] ?? b.h) };
    if (o.rotation) n.rotation = r1(o.rotation);
    this.tag(id, { role: 'image', ...tag });
    return id;
  }

  /** One text holder; `rotation` turns it about `pivot` (the shape's centre). */
  holder(h: Holder, tag: NodeTag, o: { rotation?: number; pivot?: [number, number]; on?: string; lint?: boolean } = {}): string | undefined {
    if (!h.text.trim()) return undefined;
    let x = h.x; let y = h.y;
    if (o.rotation && o.pivot) {
      const cx = h.x + h.w / 2; const cy = h.y + h.h / 2;
      const r = (o.rotation * Math.PI) / 180;
      const dx = cx - o.pivot[0]; const dy = cy - o.pivot[1];
      x = o.pivot[0] + dx * Math.cos(r) - dy * Math.sin(r) - h.w / 2;
      y = o.pivot[1] + dx * Math.sin(r) + dy * Math.cos(r) - h.h / 2;
    }
    // text stays where PowerPoint puts it: a box off the slide is not shown at
    // all, one that crosses the edge is cut there (below, its box is trimmed so
    // the page does not grow; the slide frame clips what PowerPoint clips)
    if (y > SLIDE_H - 1 || y + h.h < 1 || x > SLIDE_W - 1 || x + h.w < 1) return undefined;
    const id = this.pg.text(x, y, Math.min(h.w, SLIDE_W), h.h, h.text, {
      size: h.size, weight: h.weight, color: h.color, align: h.align, valign: 'top', leading: h.leading,
      font: h.font, ...(h.ls ? { ls: r1(h.ls) } : {}), caps: h.caps, ...(o.on ? { on: o.on } : {}),
    });
    // bullets and template furniture (footers, numbers) are the template's design, not the lint's business
    if (id && (h.bullet || o.lint === false)) this.pg.texts.pop();
    // the lint measures the box the text sets in, not the holder sized for the renderer's wrap
    else if (id && h.ink && !o.rotation) {
      const rec = this.pg.texts[this.pg.texts.length - 1];
      if (rec) {
        // measured on the slide: a template box that runs past the edge is the template's design
        rec.x = Math.max(0, h.ink.x); rec.w = Math.max(4, Math.min(SLIDE_W, h.ink.x + h.ink.w) - rec.x);
      }
    }
    if (!id) return undefined;
    const n = this.pg.nodes[id];
    if (h.markup) n.text = h.markup;
    if (h.alpha < 1) n.style = { ...(n.style ?? {}), opacity: Math.round(h.alpha * 100) / 100 };
    if (o.rotation) n.rotation = r1(o.rotation);
    // never let a holder push past the page border
    if (n.x + n.w > SLIDE_W + PAGE_BORDER) n.w = r1(Math.max(4, SLIDE_W + PAGE_BORDER - n.x));
    if (n.y + n.h > SLIDE_H + PAGE_BORDER) n.h = r1(Math.max(4, SLIDE_H + PAGE_BORDER - n.y));
    this.tag(id, { role: tag.ph ? 'placeholder' : 'text', ...tag });
    return id;
  }
}

function shadeHex(hex: string, k: number): string {
  const n = parseInt(hex.slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => (k < 0 ? v * (1 + k) : v + (255 - v) * k));
  return '#' + ch.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('').toUpperCase();
}

function arrowHead(cmds: Cmd[], end: 'head' | 'tail', w: number, kind: string): Cmd[] | undefined {
  const pts: [number, number][] = [];
  for (const c of cmds) {
    if (c.k === 'Z') continue;
    for (let i = 0; i < c.p.length; i += 2) pts.push([c.p[i], c.p[i + 1]]);
  }
  if (pts.length < 2) return undefined;
  const [tip, from] = end === 'head' ? [pts[0], pts[1]] : [pts[pts.length - 1], pts[pts.length - 2]];
  const dx = tip[0] - from[0]; const dy = tip[1] - from[1];
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len; const uy = dy / len;
  const L = Math.max(6, w * 3); const W = Math.max(4, w * 2.2);
  const bx = tip[0] - ux * L; const by = tip[1] - uy * L;
  if (kind === 'oval') {
    const r = W / 2;
    return [
      { k: 'M', p: [tip[0] + r, tip[1]] },
      { k: 'C', p: [tip[0] + r, tip[1] + r * 0.55, tip[0] + r * 0.55, tip[1] + r, tip[0], tip[1] + r] },
      { k: 'C', p: [tip[0] - r * 0.55, tip[1] + r, tip[0] - r, tip[1] + r * 0.55, tip[0] - r, tip[1]] },
      { k: 'C', p: [tip[0] - r, tip[1] - r * 0.55, tip[0] - r * 0.55, tip[1] - r, tip[0], tip[1] - r] },
      { k: 'C', p: [tip[0] + r * 0.55, tip[1] - r, tip[0] + r, tip[1] - r * 0.55, tip[0] + r, tip[1]] },
      { k: 'Z' },
    ];
  }
  return [
    { k: 'M', p: [tip[0], tip[1]] },
    { k: 'L', p: [bx - uy * W, by + ux * W] },
    { k: 'L', p: [bx + uy * W, by - ux * W] },
    { k: 'Z' },
  ];
}

export function b64(s: string): string {
  const bytes = new TextEncoder().encode(s);
  return bytesToBase64(bytes);
}

export function bytesToBase64(bytes: Uint8Array): string {
  const B = (globalThis as { Buffer?: { from(b: Uint8Array): { toString(enc: string): string } } }).Buffer;
  if (B) return B.from(bytes).toString('base64');
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** A short stable id for an asset: FNV-1a over a sample of the data. */
export function assetId(src: string): string {
  let h = 0x811C9DC5;
  const step = Math.max(1, Math.floor(src.length / 4096));
  for (let i = 0; i < src.length; i += step) { h ^= src.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  h ^= src.length;
  h = Math.imul(h, 0x01000193);
  return `px_${(h >>> 0).toString(36)}`;
}
