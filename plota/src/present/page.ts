/**
 * One slide as a Plota page: raw primitives in slide coordinates (0..1280,
 * 0..720), offset onto the page border, plus the record of every text holder
 * the linter checks. The renderer workarounds come from `workarounds.ts`.
 */
import type { ChartSpec } from '../chart/types.ts';
import type { DEdge, DNode, Doc, NodeStyle, PortSide } from '../engine/types';
import { THEME } from '../engine/theme.ts';
import { brandChartPalette, brandFromTheme } from './brand.ts';
import type { DeckTheme, LintIssue } from './types.ts';
import { textHeight, lineWidth } from './measure.ts';
import { routedPolylines } from '../routing/render.ts';
import { edgeLabelChipRect } from '../style/edgeLabelGeometry.ts';
import { between, crosses, overlaps, seatedRoute } from './links.ts';
import {
  ANCHOR_SIZE, HOLDER_STYLE, LABEL_PAD, PAGE_BORDER as M, PAGE_H, PAGE_W, SLIDE_EXPORT_OPTIONS, SLIDE_H, SLIDE_W,
  connectorRouting, escapeText, holderBox, lineHeightFor, styleKeyFor,
} from './workarounds.ts';
import ICONS from './icons.json' with { type: 'json' };

export const ICON_SVGS = ICONS as Record<string, string>;
export const ICON_NAMES = Object.keys(ICON_SVGS).sort();

/** 0.1 px precision, so the output is stable and small. */
export const r1 = (v: number): number => Math.round(v * 10) / 10;

export interface TextRecord {
  x: number; y: number; w: number; h: number;
  need: number; size: number; s: string; color: string; on?: string;
  /** the whole text as drawn (caps applied, tabs expanded), its weight, tracking and face: for the word and code-line checks */
  full?: string; weight?: number; ls?: number; mono?: boolean; role?: string;
  align?: 'left' | 'center' | 'right'; valign?: 'top' | 'middle' | 'bottom';
}

/** A box or a label the slide's connectors must keep clear of (lint: LINKBOX, LINKTEXT). */
export interface Solid { x: number; y: number; w: number; h: number; s: string; kind: 'box' | 'label' }

const rgbOf = (hex: string): [number, number, number] => {
  const h = hex.replace(/^#/, '');
  const f = h.length === 3 ? h.split('').map((c) => c + c).join('') : h.slice(0, 6);
  return [0, 2, 4].map((i) => parseInt(f.slice(i, i + 2), 16) || 0) as [number, number, number];
};
/**
 * A chart palette with look-alikes moved to the back: a theme whose accent,
 * primary and teal are three blues (ocean) drew a two-series line chart in two
 * blues nobody could tell apart. A colour within `near` (RGB distance) of an
 * earlier one waits until the distinct ones are used.
 */
export function distinctFirst(colors: string[], near = 60): string[] {
  const keep: string[] = [];
  const late: string[] = [];
  for (const c of colors) {
    if (!/^#[0-9a-f]{3,8}$/i.test(c)) { keep.push(c); continue; }
    const [r, g, b] = rgbOf(c);
    const close = keep.some((d) => /^#/.test(d) && Math.hypot(...rgbOf(d).map((v, i) => v - [r, g, b][i])) < near);
    (close ? late : keep).push(c);
  }
  return [...keep, ...late];
}

/** Tabs to spaces at stops of `n` columns, line by line, so code keeps its indentation. */
export function expandTabs(s: string, n = 4): string {
  if (!s.includes('\t')) return s;
  return s.split('\n').map((line) => {
    let out = '';
    for (const ch of line) out += ch === '\t' ? ' '.repeat(n - (out.length % n)) : ch;
    return out;
  }).join('\n');
}

export interface TextOpts {
  size?: number; color?: string; weight?: number;
  align?: 'left' | 'center' | 'right'; valign?: 'top' | 'middle' | 'bottom';
  leading?: number; mono?: boolean; ls?: number; caps?: boolean;
  /** shrink the font in 0.5 px steps down to this size until the text fits */
  fit?: number; font?: string; role?: string;
  /** the fill the text sits on, for the contrast check (default: the slide) */
  on?: string;
}

export interface RectOpts {
  fill?: string | null; stroke?: string | null; sw?: number; radius?: number; shadow?: boolean;
  dashed?: boolean; opacity?: number; locked?: boolean; role?: string; kind?: DNode['kind'];
  text?: string; tstyle?: NodeStyle;
}

export interface ArrowOpts {
  color?: string; width?: number; dashed?: boolean; end?: boolean; start?: boolean;
  label?: string; labelSeg?: number; labelSize?: number; labelColor?: string; labelBold?: boolean;
}

export type Box = [number, number, number, number];
type Pt = [number, number];

/** Kinds that hold other shapes: a connector may run inside them. */
export const FRAME_KINDS: ReadonlySet<string> = new Set(['group', 'lane', 'fragment', 'container', 'zone', 'boundary', 'pool', 'bpmnPool', 'bpmnLane']);
/** An embedded connector and the route it has at the diagram's own size, scaled. */
interface Seat { e: DEdge; from: DEdge['from']; to: DEdge['to']; pts: Pt[] }

/** Kinds whose outline runs inside their box. */
const POINTED_KINDS: ReadonlySet<string> = new Set(['decision', 'gate', 'diamond', 'ellipse', 'circle', 'triangle', 'hexagon', 'bpmnGateway']);

export interface Asset { id: string; src: string; w: number; h: number; name: string; mime: string }

export interface PageContext {
  theme: DeckTheme;
  footer?: string;
  pageNo: number;
  /** turns an `image` field into a data URI; absent = only data URIs are accepted */
  loadImage?: (ref: string) => string | undefined;
  issues: LintIssue[];
}

/** The path between two boxes' stated sides: straight when they line up, else an elbow half way. */
export function sidePath(a: Box, b: Box, sideA: string, sideB: string): Pt[] {
  const pt = ([x, y, w, h]: Box, s: string): Pt => (
    s === 'e' ? [x + w, y + h / 2] : s === 'w' ? [x, y + h / 2] : s === 'n' ? [x + w / 2, y] : [x + w / 2, y + h]);
  const p = pt(a, sideA);
  const q = pt(b, sideB);
  if (Math.abs(p[0] - q[0]) < 0.6 || Math.abs(p[1] - q[1]) < 0.6) return [p, q];
  const ew = (s: string) => s === 'e' || s === 'w';
  if (ew(sideA) && ew(sideB)) {
    const mx = (p[0] + q[0]) / 2;
    return [p, [mx, p[1]], [mx, q[1]], q];
  }
  if (!ew(sideA) && !ew(sideB)) {
    const my = (p[1] + q[1]) / 2;
    return [p, [p[0], my], [q[0], my], q];
  }
  return ew(sideA) ? [p, [q[0], p[1]], q] : [p, [p[0], q[1]], q];
}

export class Page {
  readonly ctx: PageContext;
  readonly t: DeckTheme;
  readonly title: string;
  readonly dark: boolean;
  readonly nodes: Record<string, DNode> = {};
  readonly edges: Record<string, DEdge> = {};
  readonly order: string[] = [];
  readonly assets: Record<string, Asset> = {};
  readonly texts: TextRecord[] = [];
  /** the boxes and labels connectors keep clear of, in slide coordinates */
  readonly solids: Solid[] = [];
  /** what the presenter says on this slide (`Doc.speakerNotes`) */
  speakerNotes?: string;
  private n = 0;
  private e = 0;
  private readonly junc = new Map<string, string>();

  constructor(ctx: PageContext, title: string, dark = false) {
    this.ctx = ctx;
    this.t = ctx.theme;
    this.title = title;
    this.dark = dark;
    const t = this.t;
    this.rect(0, 0, SLIDE_W, SLIDE_H, {
      fill: dark ? t.darkBg : t.bg, stroke: dark ? null : t.frame, sw: dark ? 0 : 1,
      shadow: true, locked: true, role: 'slide-frame',
    });
    // a brand background imported from a PowerPoint master
    const bgImage = dark ? t.darkBgImage : t.bgImage;
    if (bgImage?.startsWith('data:')) {
      const id = this.image(bgImage, 0, 0, SLIDE_W, SLIDE_H, 'cover');
      if (id) this.nodes[id].locked = true;
      if (dark) this.rect(0, 0, SLIDE_W, SLIDE_H, { fill: t.darkBg, opacity: 0.55, locked: true, role: 'slide-scrim' });
    }
  }

  /** The slide background colour. */
  get ground(): string { return this.dark ? this.t.darkBg : this.t.bg; }

  // ───────────────────────────── raw nodes
  private add(node: Omit<DNode, 'id'> & { id?: string }, role?: string): string {
    this.n++;
    const id = node.id ?? `n${this.n}`;
    const out = {
      ...node, id,
      x: r1(node.x + M), y: r1(node.y + M), w: r1(node.w), h: r1(node.h),
      text: node.text ?? '', layer: 'base',
    } as DNode;
    if (role) out.meta = { ...(out.meta ?? {}), role };
    this.nodes[id] = out;
    this.order.push(id);
    return id;
  }

  rect(x: number, y: number, w: number, h: number, o: RectOpts = {}): string {
    const kind = o.kind ?? 'rect';
    const st: NodeStyle = {
      fill: o.fill || 'none', stroke: o.stroke || 'none', strokeWidth: o.stroke ? (o.sw ?? 0) : 0,
      // a theme can turn floating shadows off; the slide frame keeps its own
      radius: o.radius ?? 0, shadow: Boolean(o.shadow) && (this.t.shadow !== false || o.role === 'slide-frame'),
    };
    if (o.opacity !== undefined) st.opacity = o.opacity;
    if (o.tstyle) Object.assign(st, o.tstyle);
    const node: Omit<DNode, 'id'> = { kind, x, y, w, h, styleKey: styleKeyFor(kind, Boolean(o.dashed)), style: st };
    if (o.text) node.text = escapeText(o.text);
    if (o.locked) node.locked = true;
    return this.add(node, o.role);
  }

  ellipse(x: number, y: number, w: number, h: number, o: RectOpts = {}): string {
    return this.rect(x, y, w, h, { ...o, kind: 'ellipse' });
  }

  /** Text holder, measured; `fit` shrinks it to fit its box. */
  text(x: number, y: number, w: number, h: number, s: unknown, o: TextOpts = {}): string | undefined {
    if (s === undefined || s === null || s === '') return undefined;
    let str = String(s);
    const t = this.t;
    if (o.caps) str = str.toUpperCase();
    if (o.mono) str = expandTabs(str);
    let size = o.size ?? 13;
    const weight = o.weight ?? 400;
    const leading = o.leading ?? 1.3;
    const align = o.align ?? 'left';
    const valign = o.valign ?? 'top';
    const color = o.color ?? (this.dark ? t.darkText : t.text);
    const m = { weight, mono: o.mono, ls: o.ls ?? 0 };
    if (o.fit) {
      while (size > o.fit && textHeight(str, w, size, leading, m) > h + 0.5) size -= 0.5;
    }
    const need = textHeight(str, w, size, leading, m);
    this.texts.push({ x, y, w, h, need, size, s: str.slice(0, 60), color, on: o.on, full: str, weight, ls: o.ls ?? 0, align, valign, ...(o.mono ? { mono: true } : {}), ...(o.role ? { role: o.role } : {}) });
    const st: NodeStyle = {
      ...HOLDER_STYLE,
      fontSize: r1(size), fontWeight: weight, color, align, valign, lineHeight: lineHeightFor(leading),
      fontFamily: o.font ?? (o.mono ? t.fontMono : weight >= 800 ? t.fontHead : t.fontBody),
    };
    if (o.ls) st.letterSpacing = o.ls;
    if (o.caps) st.textCase = 'upper';
    const b = holderBox(x, y, w, h, size, align, valign);
    return this.add({ kind: 'rect', ...b, styleKey: 'rect', text: escapeText(str), style: st }, o.role ?? 'text');
  }

  /** A single-colour icon from the bundled set, as its own image node. */
  icon(name: string, x: number, y: number, size: number, color: string): string | undefined {
    const svg0 = ICON_SVGS[name];
    if (!svg0) {
      this.ctx.issues.push({
        page: this.ctx.pageNo, code: 'ICON', severity: 'warning',
        message: `unknown icon "${name}" (left out)`, text: name,
      });
      return undefined;
    }
    let svg = svg0.split('currentColor').join(color);
    if (!svg.includes('xmlns=')) svg = svg.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ');
    const aid = `as_${name}_${color.replace(/^#/, '')}`;
    this.assets[aid] = {
      id: aid, src: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg), w: 24, h: 24, name, mime: 'image/svg+xml',
    };
    return this.add({
      kind: 'image', x, y, w: size, h: size, styleKey: 'image',
      style: { fill: 'none', stroke: 'none', shadow: false },
      image: { src: `asset:${aid}`, assetId: aid, fit: 'contain', alt: name, naturalW: 24, naturalH: 24 },
    }, 'icon');
  }

  /** An embedded picture: `ref` is a data URI, or whatever the context's `loadImage` resolves. */
  image(ref: string, x: number, y: number, w: number, h: number, fit: 'cover' | 'contain' = 'cover'): string | undefined {
    const src = ref.startsWith('data:') ? ref : this.ctx.loadImage?.(ref);
    if (!src) {
      this.ctx.issues.push({
        page: this.ctx.pageNo, code: 'SPEC', severity: 'warning',
        message: `image "${ref.slice(0, 60)}" could not be read (left out)`,
      });
      return undefined;
    }
    const mime = /^data:([^;,]+)/.exec(src)?.[1] ?? 'image/png';
    const aid = `as_img${Object.keys(this.assets).length + 1}`;
    this.assets[aid] = { id: aid, src, w: Math.round(w), h: Math.round(h), name: 'image', mime };
    return this.add({
      kind: 'image', x, y, w, h, styleKey: 'image',
      style: { fill: 'none', stroke: 'none', shadow: false },
      image: { src: `asset:${aid}`, assetId: aid, fit, alt: 'image', naturalW: Math.round(w), naturalH: Math.round(h) },
    }, 'image');
  }

  /**
   * Copy a finished diagram's nodes and edges onto the slide, fitted into
   * `box` (slide coordinates) and centred. Ids are prefixed so they never meet
   * the slide's own; the diagram's assets (icons) come along. Returns the
   * scale used, or 0 when the diagram has no nodes.
   */
  embed(src: Pick<Doc, 'nodes' | 'edges'> & { order?: string[]; meta?: Doc['meta'] }, box: Box,
    o: { maxScale?: number; restyle?: (n: DNode) => void; restyleEdge?: (e: DEdge) => void } = {}): number {
    const ids = (src.order?.length ? src.order : Object.keys(src.nodes)).filter((id) => src.nodes[id]);
    if (!ids.length) return 0;
    let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
    for (const id of ids) {
      const n = src.nodes[id];
      x0 = Math.min(x0, n.x); y0 = Math.min(y0, n.y); x1 = Math.max(x1, n.x + n.w); y1 = Math.max(y1, n.y + n.h);
    }
    for (const e of Object.values(src.edges)) {
      for (const w of e.waypoints ?? []) { x0 = Math.min(x0, w.x); y0 = Math.min(y0, w.y); x1 = Math.max(x1, w.x); y1 = Math.max(y1, w.y); }
    }
    const [bx, by, bw, bh] = box;
    const k = Math.min(o.maxScale ?? 1.2, bw / Math.max(x1 - x0, 1), bh / Math.max(y1 - y0, 1));
    const ox = bx + (bw - (x1 - x0) * k) / 2;
    const oy = by + (bh - (y1 - y0) * k) / 2;
    const X = (v: number): number => r1(ox + (v - x0) * k + M);
    const Y = (v: number): number => r1(oy + (v - y0) * k + M);
    const pre = 'd_';
    const frames = new Set(ids.filter((id) => FRAME_KINDS.has(src.nodes[id].kind)
      || ids.some((c) => src.nodes[c].parent === id)));
    const scaleFont = (st: Record<string, unknown> | undefined, key: string): void => {
      if (st && typeof st[key] === 'number') st[key] = r1((st[key] as number) * k);
    };
    const nodeFont = (n: DNode): number | undefined => {
      const base = THEME.node[n.styleKey ?? n.kind] as NodeStyle | undefined;
      return n.style?.fontSize ?? base?.fontSize;
    };
    for (const id of ids) {
      const n = structuredClone(src.nodes[id]);
      const fs = nodeFont(n);
      n.id = pre + id;
      n.x = X(n.x); n.y = Y(n.y); n.w = r1(n.w * k); n.h = r1(n.h * k);
      if (n.parent) n.parent = pre + n.parent;
      n.layer = 'base';
      n.style = { ...(n.style ?? {}) };
      if (fs !== undefined) n.style.fontSize = r1(fs * k);
      scaleFont(n.style as Record<string, unknown>, 'bodySize');
      o.restyle?.(n);
      this.nodes[n.id] = n;
      this.order.push(n.id);
      if (n.hidden || n.kind === 'junction' || n.kind === 'lifeline') continue;
      if (frames.has(id)) continue;
      // a diamond's or an ellipse's connectors meet it inside its box: the part no line may touch is its middle
      const f = POINTED_KINDS.has(n.kind) ? 0.25 : 0;
      this.solids.push({ x: n.x - M + n.w * f, y: n.y - M + n.h * f, w: n.w * (1 - 2 * f), h: n.h * (1 - 2 * f), s: n.text ?? '', kind: 'box' });
    }
    // the routes the diagram has at its own size: the router's clearances are fixed in pixels, so
    // routing the shrunk copy afresh looped connectors round, and through, boxes that are clear at 100 %
    const natural = routedPolylines(Object.values(src.edges), src.nodes, Object.values(src.nodes), true);
    const seated: Seat[] = [];
    for (const e0 of Object.values(src.edges)) {
      const fa = e0.from.node;
      const fb = e0.to.node;
      if (!fa || !fb || !src.nodes[fa] || !src.nodes[fb]) continue;
      const e = structuredClone(e0);
      e.id = `${pre}${e0.id}`;
      e.from = { ...e.from, node: pre + fa };
      e.to = { ...e.to, node: pre + fb };
      e.layer = 'base';
      if (e.waypoints) e.waypoints = e.waypoints.map((w) => ({ ...w, x: X(w.x), y: Y(w.y) }));
      // slides export with smart routing off (hand-placed connectors stay put),
      // so an embedded diagram's free connectors ask for it themselves: without
      // it a connector ran straight through the box between its two ends
      else if ((e.routing ?? 'orthogonal') === 'orthogonal' || e.routing === 'smart') {
        e.routing = 'smart';
        const at = (id: string) => ({ x: this.nodes[pre + id].x - M, y: this.nodes[pre + id].y - M, w: this.nodes[pre + id].w, h: this.nodes[pre + id].h });
        const r = seatedRoute((natural[e0.id] ?? []).map((q): Pt => [X(q.x) - M, Y(q.y) - M]), at(fa), at(fb));
        if (r) seated.push({ e, from: { node: e.from.node, port: r.sides[0] }, to: { node: e.to.node, port: r.sides[1] }, pts: r.pts });
      }
      const st = { ...(THEME.edge[e.styleKey ?? 'default'] ?? {}), ...(e.style ?? {}) } as Record<string, unknown>;
      e.style = { ...(e.style ?? {}) };
      if (typeof st.fontSize === 'number') (e.style as Record<string, unknown>).fontSize = r1((st.fontSize as number) * Math.max(k, 0.85));
      o.restyleEdge?.(e);
      this.edges[e.id] = e;
    }
    if (seated.length) this.seats.push(seated);
    const assets = (src.meta as { assets?: Record<string, Asset> } | undefined)?.assets;
    if (assets) Object.assign(this.assets, assets);
    return k;
  }

  /**
   * A data chart (`src/chart`), painted in the deck theme: the theme's
   * accents as the palette, its inks and lines, its body font. `on` is the
   * fill the chart sits on (the slide by default). Charts draw no text
   * holders, so slide lint and text fitting never see them.
   */
  chart(x: number, y: number, w: number, h: number, spec: ChartSpec, on?: string): string {
    const t = this.t;
    const d = this.dark;
    const a = t.accents;
    const palette = distinctFirst([a.accent, a.primary === a.ink ? a.blue : a.primary, a.teal, a.amber, a.violet, a.red, a.green, a.blue]
      .filter((c, i, all) => c && all.indexOf(c) === i));
    // `palette: 'brand'` is the kit's chart series (a template's, or the theme's own);
    // a branded deck (a template or a --brand kit) uses it by default on light slides
    const brand = t.brand ? brandChartPalette(t.brand) : brandFromTheme(t).colors.chart;
    const auto = d && t.textAccents ? Object.values(t.textAccents).filter((c, i, all) => all.indexOf(c) === i).slice(1)
      : t.brand ? brand : palette;
    const full: ChartSpec = {
      font: t.fontBody,
      ...spec,
      palette: spec.palette === 'brand' ? brand : spec.palette ?? auto,
      colors: {
        text: d ? t.darkInk : t.ink, axis: d ? t.darkMute : t.mute, grid: d ? t.darkLine : t.line,
        background: on ?? this.ground, neutral: t.chartNeutral,
        ...(spec.colors ?? {}),
      },
    };
    return this.add({
      kind: 'chart', x, y, w, h, styleKey: 'chart', text: '', chart: full,
      style: { fill: 'none', stroke: 'none', strokeWidth: 0, shadow: false },
    }, 'chart');
  }

  lifeline(x: number, y1: number, y2: number, color?: string): string {
    return this.add({
      kind: 'lifeline', x: x - 1, y: y1, w: 2, h: y2 - y1, styleKey: 'lifeline',
      style: { stroke: color ?? this.t.line, strokeWidth: 1, strokeStyle: 'dashed', fill: 'none', shadow: false },
    });
  }

  // ───────────────────────────── connectors
  private anchor(x: number, y: number): string {
    const key = `${Math.round(x)},${Math.round(y)}`;
    let id = this.junc.get(key);
    if (!id) {
      const half = ANCHOR_SIZE / 2;
      id = this.add({
        kind: 'junction', x: x - half, y: y - half, w: ANCHOR_SIZE, h: ANCHOR_SIZE, styleKey: 'junction',
        style: { fill: 'none', stroke: 'none', strokeWidth: 0, shadow: false, opacity: 0 },
      });
      this.junc.set(key, id);
    }
    return id;
  }

  /** An arrow through `pts` (slide coordinates); bends must be horizontal/vertical. */
  arrow(ptsIn: Pt[], o: ArrowOpts = {}): string {
    const t = this.t;
    const color = o.color ?? t.ink;
    const pts = ptsIn.map(([a, b]) => [Number(a), Number(b)] as Pt);
    const st: NonNullable<DEdge['style']> = {
      stroke: color, strokeWidth: o.width ?? 1.5, end: o.end === false ? 'none' : 'arrow', start: o.start ? 'arrow' : 'none',
    };
    if (o.dashed) st.strokeStyle = 'dashed';
    const a = this.anchor(...pts[0]);
    const b = this.anchor(...pts[pts.length - 1]);
    const from: DEdge['from'] = { node: a };
    const to: DEdge['to'] = { node: b };
    const axis = pts.length > 2 && pts.every((p, i) => i === 0
      || Math.abs(p[0] - pts[i - 1][0]) < 0.6 || Math.abs(p[1] - pts[i - 1][1]) < 0.6);
    if (pts.length > 2 && !axis) throw new Error(`bent arrows must use horizontal/vertical segments: ${JSON.stringify(pts)}`);
    const port = (p: Pt, q: Pt): PortSide => (Math.abs(q[0] - p[0]) >= Math.abs(q[1] - p[1])
      ? (q[0] > p[0] ? 'e' : 'w') : (q[1] > p[1] ? 's' : 'n'));
    const opposite: Record<string, PortSide> = { e: 'w', w: 'e', n: 's', s: 'n' };
    if (axis) {
      from.port = port(pts[0], pts[1]);
      to.port = opposite[port(pts[pts.length - 2], pts[pts.length - 1])];
    }
    this.e++;
    const ed: DEdge = {
      id: `e${this.e}`, from, to, routing: connectorRouting(pts.length, axis), styleKey: 'default', layer: 'base', style: st,
    };
    if (pts.length > 2) ed.waypoints = pts.slice(1, -1).map(([x, y]) => ({ x: r1(x + M), y: r1(y + M) }));
    if (o.label) {
      const segs = pts.slice(0, -1).map((p, i) => Math.hypot(pts[i + 1][0] - p[0], pts[i + 1][1] - p[1]));
      const li = o.labelSeg ?? segs.reduce((best, s, i) => (s > segs[best] ? i : best), 0);
      const size = o.labelSize ?? 12;
      const weight = o.labelBold ? 700 : 400;
      const need = lineWidth(o.label, size, { weight }) + LABEL_PAD;
      const [ax, ay] = pts[li];
      const [bx, by] = pts[li + 1];
      if (segs[li] < need) {
        // too short for an on-line label: a holder beside the segment
        const lc = o.labelColor ?? t.mute;
        if (Math.abs(ay - by) < 0.6) {
          this.text((ax + bx) / 2 - need / 2, ay - size * 1.3 - 4, need, size * 1.3, o.label,
            { size, color: lc, weight, align: 'center', leading: 1.3 });
        } else {
          this.text(ax + 8, (ay + by) / 2 - size * 0.65, need, size * 1.3, o.label, { size, color: lc, weight, leading: 1.3 });
        }
        this.edges[ed.id] = ed;
        return ed.id;
      }
      const total = segs.reduce((s, v) => s + v, 0);
      ed.label = escapeText(o.label);
      ed.labelPos = Math.round(((segs.slice(0, li).reduce((s, v) => s + v, 0) + segs[li] / 2) / total) * 1000) / 1000;
      ed.labelPos = this.clearLabelPos(pts, ed.labelPos, o.label, size, weight);
      Object.assign(st, {
        color: o.labelColor ?? t.mute, fontSize: size, fontWeight: weight, labelFill: this.ground, labelFillOpacity: 1,
      });
    }
    this.edges[ed.id] = ed;
    return ed.id;
  }

  /** embedded diagrams whose routing is still to be chosen (`settle`) */
  private seats: Seat[][] = [];

  /**
   * Choose how each embedded diagram is routed, once the whole slide is drawn: live, as long as that
   * is as clean (a box dragged later takes its connectors along), else the diagram's own routes.
   */
  settle(): void {
    for (const seated of this.seats.splice(0)) {
      const faults = this.faults();
      if (!faults) continue;
      const live = seated.map(({ e }) => ({ from: e.from, to: e.to, routing: e.routing }));
      for (const { e, from, to, pts } of seated) {
        Object.assign(e, { from, to, routing: connectorRouting(pts.length, true) });
        if (pts.length > 2) e.waypoints = pts.slice(1, -1).map(([x, y]) => ({ x: r1(x + M), y: r1(y + M) }));
      }
      if (this.faults() >= faults) seated.forEach(({ e }, i) => { Object.assign(e, live[i]); delete e.waypoints; });
    }
  }

  /** Connectors through boxes or off the slide (weighted) and crossings: what an embedded diagram's two routings are compared on. */
  private faults(): number {
    const paths = this.paths();
    const all = Object.values(this.edges).filter((e) => paths[e.id]);
    let c = 0;
    all.forEach((e, i) => {
      const pts = paths[e.id];
      for (const q of this.solids) if (crosses(pts, q, 3)) c += 10;
      if (pts.some(([x, y]) => x < 0 || y < 0 || x > SLIDE_W || y > SLIDE_H)) c += 10;
      for (const o of all.slice(i + 1)) {
        const m = between(pts, paths[o.id]);
        c += m.crossings;
        // one line for a connector in and one out reads as a single two-way connector
        if (m.shared > 6 && (e.from.node === o.to.node || e.to.node === o.from.node)) c += 2;
      }
    });
    return c;
  }

  /** Where along the path a label's chip clears the boxes and labels: `t` when it does there, else the nearest place that does. */
  private clearLabelPos(pts: Pt[], t: number, label: string, size: number, weight: number): number {
    const at = pts.map(([x, y]) => ({ x, y }));
    const hits = (u: number): boolean => {
      const r = edgeLabelChipRect(at, u, label, size, weight);
      return this.solids.some((q) => overlaps(r, q, 0));
    };
    if (!this.solids.length || !hits(t)) return t;
    for (let d = 0.02; d < 0.9; d += 0.02) for (const u of [t - d, t + d]) if (u > 0.06 && u < 0.94 && !hits(u)) return Math.round(u * 1000) / 1000;
    return t;
  }

  /** Every connector's drawn path, in slide coordinates, routed as the canvas and the export draw it. */
  paths(): Record<string, Pt[]> {
    const edges = Object.values(this.edges);
    if (!edges.length) return {};
    const routed = routedPolylines(edges, this.nodes, Object.values(this.nodes), SLIDE_EXPORT_OPTIONS.smartRoute !== false);
    return Object.fromEntries(Object.entries(routed).map(([id, pts]) => [id, pts.map((q): Pt => [q.x - M, q.y - M])]));
  }

  /** Connect two boxes by side: a straight or an elbow path. */
  link(a: Box, b: Box, sideA = 'e', sideB = 'w', o: ArrowOpts = {}): string {
    return this.arrow(sidePath(a, b, sideA, sideB), o);
  }

  // ───────────────────────────── output
  doc(idx: number): Doc {
    this.settle();
    const d: Doc = {
      id: `p${String(idx).padStart(2, '0')}`, version: 1, title: this.title, banner: false,
      width: PAGE_W, height: PAGE_H,
      nodes: this.nodes, edges: this.edges, order: this.order,
      layers: [{ id: 'base', name: 'Base', visible: true, locked: false }],
      theme: THEME,
      exportOptions: { ...SLIDE_EXPORT_OPTIONS },
    };
    if (Object.keys(this.assets).length) d.meta = { assets: this.assets };
    if (this.speakerNotes) d.speakerNotes = this.speakerNotes;
    return d;
  }
}
