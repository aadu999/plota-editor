/**
 * One Plota page → one PowerPoint slide (`p:sld`).
 *
 * Every node becomes the most native thing PowerPoint has for it:
 *   text holders and labels → text boxes / shape text with real runs
 *   rect, rounded rect, ellipse, diamond, triangle → preset geometry
 *   every other outline → custom geometry traced from the same path the
 *     renderer draws (`engine/shapes.shapePath`), with its text
 *   pictures → `p:pic` (crop, opacity, flip); SVG pictures → native vector
 *     shapes when they are plain paths, else an SVG picture with a PNG fallback
 *   charts → native charts with an embedded workbook
 *   tables → `a:tbl` (the table stencil, and decks' and imported tables)
 *   connectors → connector shapes with arrowheads and dashes, labels as text
 * The page's coordinate system is mapped onto the slide by `Frame`.
 */
import type { DEdge, DNode, Doc, NodeStyle, Rect, Theme } from '../../../engine/types';
import { THEME } from '../../../engine/theme.ts';
import { SHAPES, shapePath } from '../../../engine/shapes.ts';
import { labelGeometry, type LabelGeom } from '../../../style/labelGeometry.ts';
import { applyTextCase, parseRich } from '../../../style/richText.ts';
import { borderSegments } from '../../../style/borderGeometry.ts';
import { edgeChipPaint, edgeLabelChip, edgeLabelWeight, EDGE_LABEL_LH } from '../../../style/edgeLabelGeometry.ts';
import { labelSpotFor } from '../../../routing/labels.ts';
import { backdropFor, fillAlpha, groundUnder } from '../../../colour/transparency.ts';
import { edgeGeometry, resolveExportOptions, setExportSmartRoute, visibleParts } from '../../../io/exportSvg.ts';
import { edgesOnTop, splitEdgeLayers } from '../../../view/edgeLayers.ts';
import { indexDoc } from '../../../stencils/nodeContext.ts';
import { readTable } from '../../../stencils/table.ts';
import { resolveBadgeLayout } from '../../../engine/badge.ts';
import { iconTileIconBox } from '../../../style/iconTileGeometry.ts';
import { analyseSvg, bounds, custGeom, mapCmds, parsePath, type PCmd, type VecShape, vecLine } from './svg.ts';
import { BASELINE_IN_LINE, firstFamily, paragraph, type ParaIn, type RunCtx, splitParagraphs, txBody } from './text.ts';
import { ang, dataUri, esc, int, parseColor, REL, Rels, type Rgba, solidFill, srgb, xfrm } from './xml.ts';
import type { PackageBuilder } from './package.ts';
import type { BuildPlan } from '../../motion/build.ts';
import { chartTable } from '../../../chart/data.ts';

/** Where the page's slide area lands on the PowerPoint slide. */
export interface Frame {
  /** the slide area in page px */
  x: number; y: number; w: number; h: number;
  /** EMU per page px */
  epx: number;
  /** EMU offset of the area's top-left on the slide */
  ox: number; oy: number;
}

export interface SlideStats {
  shapes: number; text: number; pictures: number; vectors: number; charts: number; chartPictures: number;
  tables: number; connectors: number; placeholders: number; dropped: string[];
}

export const emptyStats = (): SlideStats => ({ shapes: 0, text: 0, pictures: 0, vectors: 0, charts: 0, chartPictures: 0, tables: 0, connectors: 0, placeholders: 0, dropped: [] });

export interface SlideInput {
  doc: Doc;
  frame: Frame;
  /** nodes not to draw (template graphics the layout draws itself) */
  skip?: Set<string>;
  /** placeholder groups: drawn as real placeholders, in place of the first member */
  placeholders?: Map<string, PlaceholderOut>;
  /** hide the layout's and master's graphics on this slide */
  hideMasterShapes?: boolean;
  /** shape names by node / connector id (`!!…`, so PowerPoint's Morph pairs them across slides) */
  names?: Map<string, string>;
}

export interface PlaceholderOut {
  type: string; idx?: string; name: string;
  /** holder nodes, in reading order */
  nodes: DNode[];
}

// ───────────────────────────────────────────── styles

function nodeStyle(theme: Theme, n: DNode): NodeStyle {
  const key = n.styleKey ?? n.kind;
  const t = theme.node[key] ?? theme.node[n.kind] ?? theme.node.process ?? THEME.node[n.kind] ?? THEME.node.process;
  return { ...(THEME.node[n.kind] ?? {}), ...t, ...(n.style ?? {}) };
}

function edgeStyle(theme: Theme, e: DEdge): NonNullable<DEdge['style']> {
  const t = theme.edge[e.styleKey ?? 'default'] ?? theme.edge.default ?? THEME.edge.default;
  return { ...THEME.edge.default, ...t, ...(e.style ?? {}) };
}

/** Preset geometry where it is the very outline Plota draws; the rest is traced. */
const PRESET: Partial<Record<DNode['kind'], string>> = {
  ellipse: 'ellipse', decision: 'diamond', triangle: 'triangle', smallCircle: 'ellipse', doubleCircle: 'ellipse', junction: 'ellipse',
};
const ROUNDABLE = new Set(['rect', 'process', 'card', 'image', 'chart', 'table', 'text']);
const CONTAINER = new Set(['group', 'lane', 'plane', 'fragment']);

const NO_LINE = '<a:ln><a:noFill/></a:ln>';

function dashOf(s: string | undefined): string {
  return s === 'dashed' ? '<a:prstDash val="dash"/>' : s === 'dotted' ? '<a:prstDash val="sysDot"/>' : '';
}

/** Arrowhead → `a:headEnd` / `a:tailEnd` type. */
function endType(h: string | undefined): string | undefined {
  switch (h) {
    case 'arrow': case 'triangle': case 'generalization': return 'triangle';
    case 'open': return 'arrow';
    case 'diamond': case 'aggregation': case 'composition': return 'diamond';
    case 'circle': return 'oval';
    case 'crowOne': case 'crowMany': case 'crowZeroOne': case 'crowOneMany': case 'crowZeroMany': return 'arrow';
    case 'bar': return 'none';
    default: return undefined;
  }
}

// ───────────────────────────────────────────── the writer

export class SlideWriter {
  readonly rels = new Rels();
  readonly stats: SlideStats = emptyStats();
  private readonly out: string[] = [];
  private nextId = 2;
  private readonly theme: Theme;
  private readonly doc: Doc;
  private readonly f: Frame;
  private readonly pkg: PackageBuilder;
  private readonly runCtx: RunCtx;
  /** slide background (from the slide frame), when the page has one */
  bg?: string;

  constructor(pkg: PackageBuilder, input: SlideInput) {
    this.pkg = pkg;
    this.doc = input.doc;
    this.f = input.frame;
    this.theme = input.doc.theme ?? THEME;
    this.runCtx = {
      sz: (px) => Math.round((px * this.f.epx) / 12700 * 100),
      emu: (px) => px * this.f.epx,
      link: (url) => (/^(https?:|mailto:)/i.test(url.trim()) ? this.rels.add(REL.hyperlink, url.trim(), true) : undefined),
    };
  }

  // coordinates
  X(px: number): number { return (px - this.f.x) * this.f.epx + this.f.ox; }
  Y(px: number): number { return (px - this.f.y) * this.f.epx + this.f.oy; }
  L(px: number): number { return px * this.f.epx; }
  get ptPerPx(): number { return this.f.epx / 12700; }

  private id(): number { return this.nextId++; }

  private nv(tag: 'p:nvSpPr' | 'p:nvPicPr' | 'p:nvCxnSpPr' | 'p:nvGraphicFramePr' | 'p:nvGrpSpPr', name: string, inner: string, descr?: string): string {
    const id = this.id();
    return `<${tag}><p:cNvPr id="${id}" name="${esc(name)} ${id}"${descr ? ` descr="${esc(descr)}"` : ''}/>${inner}<p:nvPr/></${tag}>`;
  }

  /** The slide's shapes so far. */
  shapes(): string { return this.out.join(''); }

  /** Charts that enter with an effect when the slide shows (spec.animation set). */
  private entrances: { id: number; filter: string; preset: number; subtype: number; dur: number; delay: number }[] = [];

  /**
   * The slide's `p:timing`: each animated chart enters after the previous,
   * starting on its own; then the slide's click builds (`present.build`), one
   * click per group, and a story chart's further series one click each.
   */
  timing(plan?: BuildPlan | null): string {
    if (!plan) return entranceTiming(this.entrances, []);
    const built = new Set<number>();
    const clicks: Click[] = [];
    const later: Click[] = [];
    for (const g of plan.groups) {
      const shapes: { id: number; sp: boolean }[] = [];
      const charts: { id: number }[] = [];
      for (const id of [...g.nodes, ...g.edges]) {
        const n = this.doc.nodes[id];
        const story = n?.kind === 'chart' && n.chart?.animation && typeof n.chart.animation === 'object' && n.chart.animation.story === 'series';
        let series = 0;
        if (story) { try { series = chartTable(n.chart!.data).series.length; } catch { /* not a table */ } }
        for (const sp of this.spids.get(id) ?? []) {
          if (built.has(sp.id)) continue;
          built.add(sp.id);
          // a story chart builds series by series: its frame and first series now, the rest on later clicks
          if (series > 1 && this.charted.has(sp.id)) {
            charts.push({ id: sp.id });
            for (let k = 1; k < series; k++) later.push({ shapes: [], chartSteps: [{ id: sp.id, series: k }] });
          } else shapes.push(sp);
        }
      }
      if (shapes.length || charts.length) clicks.push({ shapes, chartSteps: charts.flatMap((c) => [{ id: c.id, series: -3 }, { id: c.id, series: 0 }]) });
    }
    return entranceTiming(this.entrances.filter((e) => !built.has(e.id)), [...clicks, ...later], plan.effect);
  }

  /** shape ids of native charts (their series can build one by one) */
  private readonly charted = new Set<number>();

  // ───────────────────────────── the page

  /** Emit `draw`, then give the first shape it wrote the name `name` (a morph pair's `!!name`). */
  private named(name: string | undefined, draw: () => void, id?: string): void {
    const from = this.out.length;
    draw();
    if (id) this.track(id, from);
    if (!name || this.out.length === from) return;
    this.out[from] = this.out[from].replace(/(<p:cNvPr id="\d+" name=")[^"]*"/, `$1${esc(name)}"`);
  }

  /** The shape ids each node and connector wrote (`out` entries since `from`), for its build. */
  readonly spids = new Map<string, { id: number; sp: boolean }[]>();
  private track(id: string, from: number): void {
    const list = this.spids.get(id) ?? [];
    for (let k = from; k < this.out.length; k++) {
      const m = /<p:cNvPr id="(\d+)"/.exec(this.out[k]);
      if (m) list.push({ id: +m[1], sp: this.out[k].startsWith('<p:sp>') || this.out[k].startsWith('<p:sp ') });
    }
    if (list.length) this.spids.set(id, list);
  }

  write(input: SlideInput): void {
    const doc = this.doc;
    const names = input.names;
    indexDoc(doc);
    const o = resolveExportOptions(doc, {});
    setExportSmartRoute(o.smartRoute !== false);
    const { nodes, edges } = visibleParts(doc);
    const layers = splitEdgeLayers(edges, edgesOnTop(doc));
    const ph = input.placeholders ?? new Map<string, PlaceholderOut>();
    const phMembers = new Set<string>();
    for (const p of ph.values()) for (const n of p.nodes) phMembers.add(n.id);
    for (const e of layers.under) this.named(names?.get(e.id), () => this.edge(e), e.id);
    const tables = this.prepareTables(nodes.filter((n) => !input.skip?.has(n.id)));
    let frameSeen = false;
    for (const n of nodes) {
      if (input.skip?.has(n.id)) continue;
      if (tables.members.has(n.id)) {
        const xml = tables.at.get(n.id);
        if (xml) { const from = this.out.length; this.out.push(xml); this.track(n.id, from); }
        continue;
      }
      const p = ph.get(n.id);
      if (p) { this.placeholder(p); continue; }
      if (phMembers.has(n.id)) continue;
      const role = (n.meta as { role?: string } | undefined)?.role;
      // the slide frame is the slide's background
      if (role === 'slide-frame' && !frameSeen) {
        frameSeen = true;
        const fill = parseColor(n.style?.fill);
        if (fill) this.bg = `#${fill.hex}`;
        continue;
      }
      try { this.named(names?.get(n.id), () => this.node(n), n.id); } catch (err) { this.stats.dropped.push(`${n.id} (${n.kind}): ${(err as Error).message}`); }
    }
    // a native table is one frame: every cell builds with it (PowerPoint animates a table whole)
    for (const [id, first] of tables.owner) if (id !== first && this.spids.has(first)) this.spids.set(id, this.spids.get(first)!);
    for (const e of layers.over) this.named(names?.get(e.id), () => this.edge(e), e.id);
    for (const e of edges) { const from = this.out.length; this.edgeLabel(e); this.track(e.id, from); }
  }

  // ───────────────────────────── nodes

  private node(n: DNode): void {
    const st = nodeStyle(this.theme, n);
    const op = st.opacity ?? 1;
    if (op <= 0.001) return;
    if (n.kind === 'junction' && (n.w <= 4 || st.opacity === 0)) return;
    if (n.kind === 'chart') { this.chart(n, st); return; }
    if (n.kind === 'table') { this.tableNode(n, st); return; }
    if (n.kind === 'image' || n.kind === 'icon' || n.kind === 'cloudTile') {
      const box = n.kind === 'cloudTile' ? iconTileIconBox(n) : n.kind === 'icon' ? { x: n.x + 4, y: n.y + 4, w: Math.max(4, n.w - 8), h: Math.max(4, n.h - 8) } : { x: n.x, y: n.y, w: n.w, h: n.h };
      const src = this.imageSrc(n);
      const drawn = src ? this.picture(n, src, box, n.image?.fit ?? 'contain', op) : false;
      if (!drawn && n.kind === 'image' && !src) this.shape(n, st, true);
      if (n.text || n.body) this.label(n, st, { detached: true });
      this.extras(n, st);
      return;
    }
    this.shape(n, st, false);
    const src = this.imageSrc(n);
    if (src && st.iconOnly) this.picture(n, src, { x: n.x, y: n.y, w: n.w, h: n.h }, n.image?.fit ?? 'contain', op);
    else if (src) {
      const cont = CONTAINER.has(n.kind);
      const sz = cont ? 28 : 20;
      this.picture(n, src, { x: n.x + (cont ? 2 : 12), y: n.y + 2 + (cont ? 0 : 10), w: sz, h: sz }, 'contain', op);
    }
    this.extras(n, st);
  }

  /** Badge, flag and per-side borders. */
  private extras(n: DNode, st: NodeStyle): void {
    const d = shapePath(n.kind, { x: n.x, y: n.y, w: n.w, h: n.h }, st.radius);
    for (const b of borderSegments(st, { x: n.x, y: n.y, w: n.w, h: n.h }, d)) {
      const cmds = parsePath(b.d);
      const c = parseColor(b.color);
      if (cmds.length && c) this.vector([{ cmds, stroke: c, strokeWidth: b.width, cap: 'butt', ...(b.dash ? { dash: b.dash.split(/[\s,]+/).map(Number) } : {}) }], 1, 'Border', n.rotation, { x: n.x, y: n.y, w: n.w, h: n.h });
    }
    if (n.badge) {
      const b = resolveBadgeLayout(n);
      if (b) {
        const fill = parseColor(b.fill) ?? { hex: '0F4C81', a: 1 };
        const ink = parseColor(b.textColor) ?? { hex: 'FFFFFF', a: 1 };
        const box = b.kind === 'circle' ? { x: b.cx - b.r, y: b.cy - b.r, w: 2 * b.r, h: 2 * b.r } : { x: b.x, y: b.y, w: b.w, h: b.h };
        const para = paragraph({ runs: [{ text: b.text }], size: b.fontSize, bold: (b.fontWeight ?? 700) >= 600, color: ink, align: 'ctr', font: firstFamily(st.fontFamily) }, this.runCtx);
        this.out.push(`<p:sp>${this.nv('p:nvSpPr', 'Badge', '<p:cNvSpPr/>')}<p:spPr>${xfrm(this.X(box.x), this.Y(box.y), this.L(box.w), this.L(box.h))}<a:prstGeom prst="${b.kind === 'circle' ? 'ellipse' : 'roundRect'}"><a:avLst/></a:prstGeom>${solidFill(fill)}${NO_LINE}</p:spPr>${txBody('p:txBody', { l: 0, t: 0, r: 0, b: 0, anchor: 'ctr', wrap: false }, [para])}</p:sp>`);
        this.stats.shapes++;
      }
    }
    if (n.flag) {
      const label = `⚠ ${n.flag.text}`;
      const w = label.length * 5.9 + 14;
      const box = { x: n.x + 10, y: n.y + n.h - 24, w, h: 17 };
      const fill = n.flag.critical ? { hex: 'FDE8E8', a: 1 } : { hex: 'FFF4DB', a: 1 };
      const ink = n.flag.critical ? { hex: 'B42318', a: 1 } : { hex: '8A5A00', a: 1 };
      const para = paragraph({ runs: [{ text: label }], size: 10, bold: true, color: ink, align: 'ctr' }, this.runCtx);
      this.out.push(`<p:sp>${this.nv('p:nvSpPr', 'Flag', '<p:cNvSpPr/>')}<p:spPr>${xfrm(this.X(box.x), this.Y(box.y), this.L(box.w), this.L(box.h))}<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val 24000"/></a:avLst></a:prstGeom>${solidFill(fill)}${NO_LINE}</p:spPr>${txBody('p:txBody', { l: 0, t: 0, r: 0, b: 0, anchor: 'ctr', wrap: false }, [para])}</p:sp>`);
    }
  }

  /** Fill (solid, gradient, none) for a node style. */
  private fillXml(st: NodeStyle, op: number): string {
    const g = st.fillGradient;
    const fo = (st.fillOpacity ?? 1) * op;
    if (g && g.stops?.length) {
      const stops = [...g.stops].sort((a, b) => a.offset - b.offset).map((s) => {
        const c = parseColor(s.color) ?? { hex: 'FFFFFF', a: 1 };
        return `<a:gs pos="${int(Math.max(0, Math.min(1, s.offset)) * 100000)}">${srgb(c.hex, c.a * (s.opacity ?? 1) * fo)}</a:gs>`;
      }).join('');
      if (g.type === 'radial') {
        const cx = g.cx ?? 0.5; const cy = g.cy ?? 0.5;
        return `<a:gradFill rotWithShape="1"><a:gsLst>${stops}</a:gsLst><a:path path="circle"><a:fillToRect l="${int(cx * 100000)}" t="${int(cy * 100000)}" r="${int((1 - cx) * 100000)}" b="${int((1 - cy) * 100000)}"/></a:path></a:gradFill>`;
      }
      return `<a:gradFill rotWithShape="1"><a:gsLst>${stops}</a:gsLst><a:lin ang="${ang(g.angle ?? 0)}" scaled="0"/></a:gradFill>`;
    }
    const fill = parseColor(st.fill === undefined ? undefined : st.fill) ?? (st.fill?.startsWith('url(') ? parseColor(st.fillFlat) : undefined);
    if (!fill || fo <= 0) return '<a:noFill/>';
    return solidFill(fill, fo);
  }

  private lineXml(st: NodeStyle, op: number): string {
    const c = parseColor(st.stroke);
    const w = st.strokeWidth ?? 1.6;
    if (!c || w <= 0) return NO_LINE;
    return `<a:ln w="${int(this.L(w))}">${solidFill(c, op)}${dashOf(st.strokeStyle)}<a:round/></a:ln>`;
  }

  private shadowXml(st: NodeStyle): string {
    if (!st.shadow) return '';
    return `<a:effectLst><a:outerShdw blurRad="${int(this.L(10))}" dist="${int(this.L(3))}" dir="5400000" algn="t" rotWithShape="0">${srgb('0B1F3A', 0.14)}</a:outerShdw></a:effectLst>`;
  }

  /** The node's outline as geometry, in its own EMU box. */
  private geometry(n: DNode, st: NodeStyle): { xml: string; none: boolean } {
    const r: Rect = { x: n.x, y: n.y, w: n.w, h: n.h };
    const kind = n.kind;
    if (PRESET[kind]) return { xml: `<a:prstGeom prst="${PRESET[kind]}"><a:avLst/></a:prstGeom>`, none: false };
    const d = shapePath(kind, r, st.radius);
    if (!d) return { xml: '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>', none: true };
    const rad = st.radius ?? 0;
    if (ROUNDABLE.has(kind) && (rad <= 0.5 || /^M[^A-Za-z]*(?:[HhVvLl][^A-Za-z]*){3,4}[Zz]?$/.test(d.trim()))) {
      return { xml: '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>', none: false };
    }
    if (ROUNDABLE.has(kind) && rad > 0) {
      const adj = Math.min(50000, int((rad / Math.max(1, Math.min(n.w, n.h))) * 100000));
      // only when the traced path is the plain rounded rectangle
      const cmds = parsePath(d);
      const bb = bounds(cmds);
      if (bb && Math.abs(bb[2] - n.w) < 0.6 && Math.abs(bb[3] - n.h) < 0.6 && cmds.filter((c) => c.k === 'M').length === 1) {
        return { xml: `<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val ${adj}"/></a:avLst></a:prstGeom>`, none: false };
      }
    }
    const cmds = parsePath(d);
    if (!cmds.length) return { xml: '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>', none: true };
    // split into sub-paths: an open one is stroked only
    const subs: { cmds: PCmd[]; fill?: boolean }[] = [];
    for (const c of cmds) {
      if (c.k === 'M' || !subs.length) subs.push({ cmds: [] });
      subs[subs.length - 1].cmds.push(c);
    }
    for (const s of subs) if (!s.cmds.some((c) => c.k === 'Z')) s.fill = false;
    const ex = this.L(n.w); const ey = this.L(n.h);
    const local = subs.map((s) => ({ cmds: mapCmds(s.cmds, (x, y) => [((x - n.x) / Math.max(n.w, 0.001)) * ex, ((y - n.y) / Math.max(n.h, 0.001)) * ey]), fill: s.fill }));
    return { xml: custGeom(local, ex, ey), none: false };
  }

  /** A shape with its label inside (or a text box when it draws no outline). */
  private shape(n: DNode, st: NodeStyle, placeholderLook: boolean): void {
    const op = st.opacity ?? 1;
    const geo = this.geometry(n, st);
    const fill = placeholderLook ? solidFill({ hex: 'E8EBF0', a: 1 }) : geo.none ? '<a:noFill/>' : this.fillXml(st, op);
    const line = geo.none ? NO_LINE : this.lineXml(st, op);
    const hasText = !!((n.text ?? '').trim() || (n.body ?? '').trim()) && n.kind !== 'lane' && n.kind !== 'fragment';
    const painted = !fill.startsWith('<a:noFill') || !line.startsWith(NO_LINE);
    if (!painted && !hasText && n.kind !== 'lane' && n.kind !== 'fragment') return;
    let tx = '';
    let detached = false;
    if (hasText) {
      const t = this.textFor(n, st);
      if (t?.inside) tx = t.xml;
      else if (t) detached = true;
    }
    const isTextBox = !painted && !!tx;
    const rot = n.rotation ? { rot: n.rotation } : {};
    const name = isTextBox ? 'TextBox' : n.kind === 'rect' || n.kind === 'process' ? 'Rectangle' : n.kind[0].toUpperCase() + n.kind.slice(1);
    const descr = (n.meta as { pptx?: string } | undefined)?.pptx;
    const decor = this.decor(n, st);
    if (painted || tx) {
      this.out.push(`<p:sp>${this.nv('p:nvSpPr', name, isTextBox ? '<p:cNvSpPr txBox="1"/>' : '<p:cNvSpPr/>', descr)}<p:spPr>${xfrm(this.X(n.x), this.Y(n.y), this.L(n.w), this.L(n.h), rot)}${geo.xml}${fill}${line}${this.shadowXml(st)}</p:spPr>${tx || txBody('p:txBody', { l: 0, t: 0, r: 0, b: 0, anchor: 'ctr', wrap: true }, [])}</p:sp>`);
      if (isTextBox) this.stats.text++; else this.stats.shapes++;
    }
    if (decor) this.out.push(decor);
    if (n.kind === 'lane' || n.kind === 'fragment') this.frameLabel(n, st);
    else if (detached) this.label(n, st, { detached: true });
  }

  /** A shape's decoration (the bars of a subroutine, a cylinder's lid…), as vectors. */
  private decor(n: DNode, st: NodeStyle): string {
    const fn = SHAPES[n.kind]?.decor;
    if (!fn) return '';
    let inner = '';
    try { inner = fn({ x: n.x, y: n.y, w: n.w, h: n.h }); } catch { return ''; }
    if (!inner || !inner.trim()) return '';
    const stroke = st.stroke && st.stroke !== 'none' ? st.stroke : '#0B1F3A';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><g fill="none" stroke="${stroke}" stroke-width="${st.strokeWidth ?? 1.6}" color="${stroke}">${inner}</g></svg>`;
    const a = analyseSvg(svg);
    if (a.kind !== 'vector') return '';
    const before = this.out.length;
    this.vector(a.shapes, st.opacity ?? 1, 'Decoration', n.rotation, { x: n.x, y: n.y, w: n.w, h: n.h });
    const xml = this.out.splice(before).join('');
    return xml;
  }

  /** A lane's or a fragment's title, as a text box in the corner. */
  private frameLabel(n: DNode, st: NodeStyle): void {
    if (!n.text) return;
    const ink = parseColor(st.color) ?? { hex: '0B1F3A', a: 1 };
    const size = n.kind === 'lane' ? 12 : 11;
    const box = n.kind === 'lane' ? { x: n.x + 16, y: n.y + n.h / 2 - 9, w: Math.min(145, Math.max(90, n.w * 0.14)) - 20, h: 18 } : { x: n.x + 6, y: n.y + 2, w: Math.max(40, n.w - 12), h: 18 };
    const para = paragraph({ runs: parseRich(n.text), size, bold: true, color: ink, align: 'l', font: firstFamily(st.fontFamily) }, this.runCtx);
    this.out.push(`<p:sp>${this.nv('p:nvSpPr', 'Label', '<p:cNvSpPr txBox="1"/>')}<p:spPr>${xfrm(this.X(box.x), this.Y(box.y), this.L(box.w), this.L(box.h))}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>${txBody('p:txBody', { l: 0, t: 0, r: 0, b: 0, anchor: 'ctr', wrap: false }, [para])}</p:sp>`);
    this.stats.text++;
  }

  // ───────────────────────────── text

  /**
   * The label's paragraphs and body properties. `inside` when the text box is
   * the node's own box (insets carry the placement); otherwise the caller
   * draws it as its own text box (`label`).
   */
  private textFor(n: DNode, st: NodeStyle): { xml: string; inside: boolean; box: Rect; g: LabelGeom; paras: string[]; anchor: 't' | 'ctr' | 'b'; wrap: boolean } | undefined {
    const g = labelGeometry(n, st, {
      canvasBg: this.theme.canvasBg,
      ground: fillAlpha(st) < 1 ? backdropFor(this.doc, n) : undefined,
      explicitColour: n.style?.color !== undefined,
    });
    if (!g.titleLines.length && !g.bodyLines.length) return undefined;
    const op = st.opacity ?? 1;
    const tcase = st.textCase ?? 'none';
    const caps = tcase === 'upper';
    const titleRuns = applyTextCase(parseRich(n.text), caps ? 'none' : tcase);
    const bodyRuns = st.bodyInDecor || st.bodyColor === 'none' ? [] : applyTextCase(parseRich(n.body), caps ? 'none' : tcase);
    const align = g.anchor === 'start' ? 'l' : g.anchor === 'end' ? 'r' : 'ctr';
    const font = firstFamily(st.fontFamily) ?? 'Inter Display';
    const tcol = parseColor(g.colour) ?? { hex: '0B1F3A', a: 1 };
    const bcol = parseColor(g.bodyColour) ?? { hex: '4B5C6E', a: 1 };
    const bold = (st.fontWeight ?? 700) >= 600;
    const ls = g.letterSpacing || 0;
    const titleParas = titleRuns.length ? splitParagraphs(titleRuns) : [];
    const bodyParas = bodyRuns.length ? splitParagraphs(bodyRuns) : [];
    const paras: string[] = [];
    const nT = g.titleLines.length;
    const top = g.titleLines.length ? g.titleY - BASELINE_IN_LINE * g.titleLH : g.bodyY - BASELINE_IN_LINE * g.bodyLH;
    titleParas.forEach((runs) => {
      paras.push(paragraph({ runs, size: g.titleSize, bold, color: { hex: tcol.hex, a: tcol.a * op }, font, pitch: g.titleLH, align, ls, caps }, this.runCtx));
    });
    bodyParas.forEach((runs, i) => {
      const before = i === 0 && nT ? Math.max(0, g.bodyY - BASELINE_IN_LINE * g.bodyLH - (top + nT * g.titleLH)) : 0;
      paras.push(paragraph({ runs, size: g.bodySize, bold: false, color: { hex: bcol.hex, a: bcol.a * op }, font, pitch: g.bodyLH, before, align, ls, caps }, this.runCtx));
    });
    const blockH = nT * g.titleLH + (g.bodyLines.length ? g.bodyLines.length * g.bodyLH + Math.max(0, g.bodyY - BASELINE_IN_LINE * g.bodyLH - (top + nT * g.titleLH)) : 0);
    // a little slack so a face a hair wider than Plota's metrics does not wrap a line more
    const slack = Math.min(6, Math.max(2, g.box.w * 0.02));
    let bx = g.box.x; let bw = g.box.w + slack;
    if (align === 'ctr') bx -= slack / 2; else if (align === 'r') bx -= slack;
    const paraCount = titleParas.length + bodyParas.length;
    const lines = g.titleLines.length + g.bodyLines.length;
    const wrap = lines > paraCount;
    const valign = st.valign ?? 'middle';
    const anchor: 't' | 'ctr' | 'b' = g.layout.placement !== 'inside' ? 't' : valign === 'top' ? 't' : valign === 'bottom' ? 'b' : 'ctr';
    const inside = g.layout.placement === 'inside'
      && bx >= n.x - 0.5 && bx + bw <= n.x + n.w + 0.5 && top >= n.y - 1 && top + blockH <= n.y + n.h + 1;
    let ins = { l: 0, t: 0, r: 0, b: 0 };
    let box: Rect = { x: bx, y: top, w: bw, h: blockH };
    if (inside) {
      const l = bx - n.x; const r = n.x + n.w - (bx + bw);
      if (anchor === 't') ins = { l, r, t: top - n.y, b: 0 };
      else if (anchor === 'b') ins = { l, r, t: 0, b: n.y + n.h - (top + blockH) };
      else {
        const c = top + blockH / 2;
        const half = Math.min(c - n.y, n.y + n.h - c);
        ins = { l, r, t: c - half - n.y, b: n.y + n.h - (c + half) };
      }
      box = { x: n.x, y: n.y, w: n.w, h: n.h };
    }
    const bp = { l: this.L(Math.max(0, ins.l)), t: this.L(Math.max(0, ins.t)), r: this.L(Math.max(0, ins.r)), b: this.L(Math.max(0, ins.b)), anchor: inside ? anchor : 't' as const, wrap };
    return { xml: txBody('p:txBody', bp, paras), inside, box, g, paras, anchor: inside ? anchor : 't', wrap };
  }

  /** A label as its own text box (outside the shape, an icon caption, a chip). */
  private label(n: DNode, st: NodeStyle, _o: { detached: boolean }): void {
    const t = this.textFor(n, st);
    if (!t) return;
    const box = t.inside ? t.box : t.box;
    const chip = t.g.chip;
    if (chip) {
      const c = parseColor(this.theme.canvasBg) ?? { hex: 'FFFFFF', a: 1 };
      this.out.push(`<p:sp>${this.nv('p:nvSpPr', 'Label chip', '<p:cNvSpPr/>')}<p:spPr>${xfrm(this.X(chip.x), this.Y(chip.y), this.L(chip.w), this.L(chip.h))}<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val 16000"/></a:avLst></a:prstGeom>${solidFill(c, 0.96)}${NO_LINE}</p:spPr></p:sp>`);
    }
    const bp = { l: 0, t: 0, r: 0, b: 0, anchor: 't' as const, wrap: t.wrap };
    this.out.push(`<p:sp>${this.nv('p:nvSpPr', 'TextBox', '<p:cNvSpPr txBox="1"/>')}<p:spPr>${xfrm(this.X(box.x), this.Y(box.y), this.L(box.w), this.L(Math.max(box.h, 4)), n.rotation ? { rot: n.rotation } : {})}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>${txBody('p:txBody', bp, t.paras)}</p:sp>`);
    this.stats.text++;
  }

  // ───────────────────────────── placeholders (template round trip)

  private placeholder(p: PlaceholderOut): void {
    const xs = [...new Set(p.nodes.map((n) => Math.round(n.x)))].sort((a, b) => a - b);
    const paras: string[] = [];
    for (const n of p.nodes) {
      const st = nodeStyle(this.theme, n);
      const lvl = Math.max(0, xs.indexOf(Math.round(n.x)));
      const runs = parseRich(n.text);
      for (const pr of splitParagraphs(runs)) {
        const sz = Math.max(100, this.runCtx.sz(st.fontSize ?? 18));
        const body = pr.map((r) => `<a:r><a:rPr lang="en-US" sz="${sz}"${r.bold ? ' b="1"' : ''}${r.italic ? ' i="1"' : ''} dirty="0"/><a:t>${esc(r.text)}</a:t></a:r>`).join('');
        const inner = p.type === 'sldNum' && /^\s*\d+\s*$/.test(pr.map((r) => r.text).join(''))
          ? `<a:fld id="{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}" type="slidenum"><a:rPr lang="en-US" dirty="0"/><a:t>${esc(pr.map((r) => r.text).join('').trim())}</a:t></a:fld>`
          : body;
        paras.push(`<a:p>${lvl ? `<a:pPr lvl="${Math.min(8, lvl)}"/>` : ''}${inner}</a:p>`);
      }
    }
    const typeAttr = p.type && p.type !== 'obj' ? ` type="${esc(p.type)}"` : '';
    const idxAttr = p.idx !== undefined && p.idx !== '' ? ` idx="${esc(p.idx)}"` : '';
    const id = this.id();
    this.out.push(`<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${esc(p.name || p.type)} ${id}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph${typeAttr}${idxAttr}/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>${paras.join('') || '<a:p><a:endParaRPr lang="en-US"/></a:p>'}</p:txBody></p:sp>`);
    this.stats.placeholders++;
  }

  // ───────────────────────────── pictures

  private imageSrc(n: DNode): string | undefined {
    const im = n.image;
    if (!im?.src) return undefined;
    if (!im.src.startsWith('asset:') && !im.assetId) return im.src;
    const id = im.assetId ?? im.src.slice(6);
    const table = (this.doc.meta?.assets ?? {}) as Record<string, { src?: string }>;
    return table[id]?.src ?? (im.src.startsWith('asset:') ? undefined : im.src);
  }

  /** Native vector shapes for an SVG's plain paths, mapped into `box`. */
  private vector(shapes: VecShape[], op: number, name: string, rotation: number | undefined, box: Rect, map?: (x: number, y: number) => [number, number]): void {
    const parts: string[] = [];
    const cx = box.x + box.w / 2; const cy = box.y + box.h / 2;
    const rot = rotation ? (rotation * Math.PI) / 180 : 0;
    const turn = (x: number, y: number): [number, number] => {
      if (!rot) return [x, y];
      const dx = x - cx; const dy = y - cy;
      return [cx + dx * Math.cos(rot) - dy * Math.sin(rot), cy + dx * Math.sin(rot) + dy * Math.cos(rot)];
    };
    for (const s of shapes) {
      const pts = map ? mapCmds(s.cmds, map) : s.cmds;
      const page = mapCmds(pts, turn);
      const bb = bounds(page);
      if (!bb) continue;
      const pad = 0.01;
      const w = Math.max(bb[2], pad); const h = Math.max(bb[3], pad);
      const ex = this.L(w); const ey = this.L(h);
      const local = mapCmds(page, (x, y) => [((x - bb[0]) / w) * ex, ((y - bb[1]) / h) * ey]);
      const closed = local.some((c) => c.k === 'Z');
      const fill = s.fill && closed ? solidFill(s.fill, op) : s.fill && !s.stroke ? solidFill(s.fill, op) : '<a:noFill/>';
      const scale = map ? Math.hypot(map(1, 0)[0] - map(0, 0)[0], map(1, 0)[1] - map(0, 0)[1]) : 1;
      const line = s.stroke ? vecLine({ ...s, stroke: { hex: s.stroke.hex, a: s.stroke.a * op } }, this.L(s.strokeWidth * scale)) : NO_LINE;
      const geom = custGeom([{ cmds: local, fill: !!s.fill }], ex, ey);
      parts.push(`<p:sp>${this.nv('p:nvSpPr', 'Freeform', '<p:cNvSpPr/>')}<p:spPr>${xfrm(this.X(bb[0]), this.Y(bb[1]), ex, ey)}${geom}${fill}${line}</p:spPr></p:sp>`);
    }
    if (!parts.length) return;
    if (parts.length === 1) { this.out.push(parts[0]); this.stats.vectors++; return; }
    const x = this.X(box.x); const y = this.Y(box.y); const w = this.L(box.w); const h = this.L(box.h);
    const grp = `<p:grpSpPr><a:xfrm><a:off x="${int(x)}" y="${int(y)}"/><a:ext cx="${int(w)}" cy="${int(h)}"/><a:chOff x="${int(x)}" y="${int(y)}"/><a:chExt cx="${int(w)}" cy="${int(h)}"/></a:xfrm></p:grpSpPr>`;
    this.out.push(`<p:grpSp>${this.nv('p:nvGrpSpPr', name, '<p:cNvGrpSpPr/>')}${grp}${parts.join('')}</p:grpSp>`);
    this.stats.vectors++;
  }

  /**
   * A picture in `box`, fitted the way the renderer fits it. Returns false
   * when nothing could be placed.
   */
  private picture(n: DNode, src: string, box: Rect, fit: 'contain' | 'cover' | 'fill', op: number): boolean {
    const du = src.startsWith('data:') ? dataUri(src) : undefined;
    if (du?.mime === 'image/svg+xml') {
      const text = new TextDecoder().decode(du.bytes);
      const a = analyseSvg(text);
      if (a.kind === 'picture') {
        // the converter's cropped / mirrored picture: the original picture with a crop
        return this.bitmap(n, a.pic.src, box, 'fill', op * a.pic.opacity, { crop: a.pic.crop, flipH: a.pic.flipH, flipV: a.pic.flipV });
      }
      if (a.kind === 'vector') {
        const [vx, vy, vw, vh] = a.vb;
        let sx = box.w / vw; let sy = box.h / vh;
        let ox = box.x; let oy = box.y;
        if (fit !== 'fill' && !/preserveAspectRatio\s*=\s*["']none/.test(text.slice(0, 600))) {
          const k = fit === 'cover' ? Math.max(sx, sy) : Math.min(sx, sy);
          ox += (box.w - vw * k) / 2; oy += (box.h - vh * k) / 2; sx = k; sy = k;
        }
        this.vector(a.shapes, op, n.image?.alt || 'Graphic', n.rotation, box, (x, y) => [ox + (x - vx) * sx, oy + (y - vy) * sy]);
        return true;
      }
    }
    return this.bitmap(n, src, box, fit, op);
  }

  private bitmap(n: DNode, src: string, box: Rect, fit: 'contain' | 'cover' | 'fill', op: number, o: { crop?: { l: number; t: number; r: number; b: number }; flipH?: boolean; flipV?: boolean } = {}): boolean {
    const media = this.pkg.media(src);
    if (!media) { this.stats.dropped.push(`${n.id}: picture ${src.slice(0, 40)}… could not be embedded`); return false; }
    let b = { ...box };
    let crop = o.crop;
    const nat = media.size ?? (n.image?.naturalW && n.image?.naturalH ? [n.image.naturalW, n.image.naturalH] as [number, number] : undefined);
    if (nat && fit !== 'fill' && !crop) {
      const ar = nat[0] / nat[1]; const br = box.w / box.h;
      if (fit === 'contain') {
        if (ar > br) { const h = box.w / ar; b = { x: box.x, y: box.y + (box.h - h) / 2, w: box.w, h }; }
        else { const w = box.h * ar; b = { x: box.x + (box.w - w) / 2, y: box.y, w, h: box.h }; }
      } else if (Math.abs(ar - br) > 0.001) {
        if (ar > br) { const k = (1 - br / ar) / 2; crop = { l: k, r: k, t: 0, b: 0 }; }
        else { const k = (1 - ar / br) / 2; crop = { l: 0, r: 0, t: k, b: k }; }
      }
    }
    const rid = this.rels.add(REL.image, `../media/${media.name}`);
    const svgRid = media.svg ? this.rels.add(REL.image, `../media/${media.svg}`) : undefined;
    const alpha = op < 1 ? `<a:alphaModFix amt="${int(op * 100000)}"/>` : '';
    const ext = svgRid ? `<a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}"><asvg:svgBlip xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/SVG/main" r:embed="${svgRid}"/></a:ext></a:extLst>` : '';
    const src2 = crop && (crop.l || crop.t || crop.r || crop.b)
      ? `<a:srcRect l="${int(crop.l * 100000)}" t="${int(crop.t * 100000)}" r="${int(crop.r * 100000)}" b="${int(crop.b * 100000)}"/>` : '';
    const rot = { rot: n.rotation, flipH: o.flipH, flipV: o.flipV };
    this.out.push(`<p:pic>${this.nv('p:nvPicPr', 'Picture', '<p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr>', n.image?.alt)}<p:blipFill><a:blip r:embed="${rid}">${alpha}${ext}</a:blip>${src2}<a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${xfrm(this.X(b.x), this.Y(b.y), this.L(b.w), this.L(b.h), rot)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`);
    this.stats.pictures++;
    return true;
  }

  // ───────────────────────────── charts

  private chart(n: DNode, st: NodeStyle): void {
    const part = this.pkg.chart(n, this.theme, this.ptPerPx);
    const rot = n.rotation ? { rot: n.rotation } : {};
    if (part) {
      const rid = this.rels.add(REL.chart, `../charts/${part}`);
      // the frame's shape id, for the entrance effect (`timing`)
      const a = n.chart?.animation;
      if (a && typeof a === 'object' && a.entry !== 'none') this.entrances.push({ id: this.nextId, ...entranceOf(n) });
      this.charted.add(this.nextId);
      this.out.push(`<p:graphicFrame>${this.nv('p:nvGraphicFramePr', 'Chart', '<p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr>')}${xfrm(this.X(n.x), this.Y(n.y), this.L(n.w), this.L(n.h), { ...rot, tag: 'p:xfrm' })}<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="${rid}"/></a:graphicData></a:graphic></p:graphicFrame>`);
      this.stats.charts++;
      return;
    }
    // a chart PowerPoint cannot express: a picture of it
    const svg = this.pkg.chartSvg(n, this.theme);
    if (svg) {
      const ok = this.bitmap(n, `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`, { x: n.x, y: n.y, w: n.w, h: n.h }, 'fill', st.opacity ?? 1);
      if (ok) { this.stats.chartPictures++; return; }
    }
    this.stats.dropped.push(`${n.id}: chart could not be exported`);
  }

  // ───────────────────────────── tables

  private tableXml(cols: number[], rows: { h: number; cells: { text?: DNode; fill?: Rgba; bottom?: { c: Rgba; w: number } }[] }[], box: Rect, name: string): string {
    const grid = cols.map((w) => `<a:gridCol w="${int(this.L(w))}"/>`).join('');
    const ln = (tag: string, b?: { c: Rgba; w: number }): string => (b ? `<a:${tag} w="${int(this.L(b.w))}">${solidFill(b.c)}</a:${tag}>` : `<a:${tag} w="0"><a:noFill/></a:${tag}>`);
    const trs = rows.map((r) => `<a:tr h="${int(this.L(r.h))}">${r.cells.map((c) => {
      let tx = '<a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="en-US" dirty="0"/></a:p></a:txBody>';
      let mar = { l: 12, r: 12, t: 7, b: 7 };
      let anchor = 'ctr';
      if (c.text) {
        const st = nodeStyle(this.theme, c.text);
        const font = firstFamily(st.fontFamily);
        const tcase = st.textCase ?? 'none';
        const runs = applyTextCase(parseRich(c.text.text), tcase === 'upper' ? 'none' : tcase);
        const color = parseColor(st.color) ?? { hex: '0B1F3A', a: 1 };
        const size = st.fontSize ?? 12;
        const pitch = size * 1.22 * (st.lineHeight ?? 1);
        const align = st.align === 'center' ? 'ctr' : st.align === 'right' ? 'r' : 'l';
        const paras = splitParagraphs(runs).map((pr) => paragraph({ runs: pr, size, bold: (st.fontWeight ?? 400) >= 600, color, font, pitch, align, ls: st.letterSpacing, caps: tcase === 'upper' }, this.runCtx));
        tx = `<a:txBody><a:bodyPr/><a:lstStyle/>${paras.join('')}</a:txBody>`;
        anchor = st.valign === 'top' ? 't' : st.valign === 'bottom' ? 'b' : 'ctr';
        mar = { l: 12, r: 12, t: 4, b: 4 };
      }
      const fill = c.fill ? solidFill(c.fill) : '<a:noFill/>';
      return `<a:tc>${tx}<a:tcPr marL="${int(this.L(mar.l))}" marR="${int(this.L(mar.r))}" marT="${int(this.L(mar.t))}" marB="${int(this.L(mar.b))}" anchor="${anchor}">${ln('lnL')}${ln('lnR')}${ln('lnT')}${ln('lnB', c.bottom)}${fill}</a:tcPr></a:tc>`;
    }).join('')}</a:tr>`).join('');
    this.stats.tables++;
    return `<p:graphicFrame>${this.nv('p:nvGraphicFramePr', name, '<p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr>')}${xfrm(this.X(box.x), this.Y(box.y), this.L(box.w), this.L(box.h), { tag: 'p:xfrm' })}<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1" bandRow="1"/><a:tblGrid>${grid}</a:tblGrid>${trs}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
  }

  /** The table stencil (`meta.table`). */
  private tableNode(n: DNode, st: NodeStyle): void {
    const m = readTable(n);
    const cols = m.colW.map((f) => f * n.w);
    const rh = n.h / m.rows;
    const head = parseColor(st.stroke) ?? { hex: '0F4C81', a: 1 };
    const line = parseColor(st.stroke) ?? { hex: 'CBD5E1', a: 1 };
    const font = st.fontFamily;
    const rows = m.cells.map((row, ri) => ({
      h: rh,
      cells: row.map((text) => ({
        text: { id: `${n.id}-c`, kind: 'rect', x: 0, y: 0, w: 0, h: 0, text, style: { fontSize: Math.min(13, (st.fontSize ?? 13)), fontWeight: m.header && ri === 0 ? 700 : 400, color: m.header && ri === 0 ? '#FFFFFF' : st.color ?? '#0B1F3A', fontFamily: font, align: 'left', valign: 'middle' } } as DNode,
        fill: m.header && ri === 0 ? head : ri % 2 === 0 ? { hex: 'F5F7FA', a: 1 } : { hex: 'FFFFFF', a: 1 },
        bottom: { c: line, w: 1 },
      })),
    }));
    this.out.push(this.tableXml(cols, rows, { x: n.x, y: n.y, w: n.w, h: n.h }, 'Table'));
  }

  /**
   * Tables drawn as cells (decks' `table` layout, imported PowerPoint tables):
   * cell rectangles tagged `table-cell`, their text `table-text` and row
   * rules `table-rule`, grouped into the grid they tile. Returns the table
   * frames keyed by the first member in paint order, and every member.
   */
  private prepareTables(nodes: DNode[]): { at: Map<string, string>; members: Set<string>; owner: Map<string, string> } {
    const at = new Map<string, string>();
    const members = new Set<string>();
    const role = (n: DNode): string | undefined => (n.meta as { role?: string } | undefined)?.role;
    const cells = nodes.filter((n) => role(n) === 'table-cell' && !n.rotation);
    const owner = new Map<string, string>();
    if (!cells.length) return { at, members, owner };
    const texts = nodes.filter((n) => role(n) === 'table-text' && !n.rotation);
    const rules = nodes.filter((n) => role(n) === 'table-rule');
    const order = new Map(nodes.map((n, i) => [n.id, i]));
    const groups: DNode[][] = [];
    const touch = (a: DNode, b: DNode): boolean => a.x <= b.x + b.w + 1 && b.x <= a.x + a.w + 1 && a.y <= b.y + b.h + 1 && b.y <= a.y + a.h + 1;
    for (const c of cells) {
      const hit = groups.filter((g) => g.some((x) => touch(x, c)));
      if (!hit.length) groups.push([c]);
      else {
        hit[0].push(c);
        for (const g of hit.slice(1)) { hit[0].push(...g); groups.splice(groups.indexOf(g), 1); }
      }
    }
    const used = new Set<string>();
    const merge = (v: number[]): number[] => v.filter((x, i) => i === 0 || x - v[i - 1] > 1.5);
    for (const g of groups) {
      if (g.length < 2) continue;
      const X = merge([...new Set(g.flatMap((c) => [c.x, c.x + c.w]))].sort((a, b) => a - b));
      const Y = merge([...new Set(g.flatMap((c) => [c.y, c.y + c.h]))].sort((a, b) => a - b));
      const nc = X.length - 1; const nr = Y.length - 1;
      const slot = (v: number, list: number[]): number => list.findIndex((x) => Math.abs(x - v) <= 1.5);
      const grid: (DNode | undefined)[][] = Array.from({ length: nr }, () => Array<DNode | undefined>(nc).fill(undefined));
      let ok = nc >= 1 && nr >= 1 && nc * nr === g.length;
      for (const c of ok ? g : []) {
        const ci = slot(c.x, X); const ri = slot(c.y, Y);
        if (ci < 0 || ri < 0 || slot(c.x + c.w, X) !== ci + 1 || slot(c.y + c.h, Y) !== ri + 1 || grid[ri][ci]) { ok = false; break; }
        grid[ri][ci] = c;
      }
      if (!ok) continue;
      const box = { x: X[0], y: Y[0], w: X[nc] - X[0], h: Y[nr] - Y[0] };
      const inside = (t: DNode, c: DNode): boolean => { const cx = t.x + t.w / 2; const cy = t.y + t.h / 2; return cx >= c.x && cx <= c.x + c.w && cy >= c.y && cy <= c.y + c.h; };
      const mine: string[] = g.map((c) => c.id);
      const rows = grid.map((row, ri) => ({
        h: Y[ri + 1] - Y[ri],
        cells: row.map((c) => {
          const t = texts.find((x) => !used.has(x.id) && inside(x, c!));
          if (t) { used.add(t.id); mine.push(t.id); }
          const rule = rules.find((r) => Math.abs(r.y + r.h - Y[ri + 1]) < 2.5 && r.x <= c!.x + 1 && r.x + r.w >= c!.x + c!.w - 1);
          return { text: t, fill: parseColor(c!.style?.fill), ...(rule ? { bottom: { c: parseColor(rule.style?.fill) ?? { hex: 'E2E8F0', a: 1 }, w: Math.max(0.75, rule.h) } } : {}) };
        }),
      }));
      for (const r of rules) {
        if (!used.has(r.id) && r.y >= box.y - 1 && r.y + r.h <= box.y + box.h + 2 && r.x >= box.x - 1 && r.x + r.w <= box.x + box.w + 1) { used.add(r.id); mine.push(r.id); }
      }
      const first = mine.reduce((a, b) => ((order.get(a) ?? 0) <= (order.get(b) ?? 0) ? a : b));
      at.set(first, this.tableXml(X.slice(1).map((x, i) => x - X[i]), rows, box, 'Table'));
      for (const id of mine) { members.add(id); owner.set(id, first); }
    }
    return { at, members, owner };
  }

  // ───────────────────────────── connectors

  private edge(e: DEdge): void {
    const st = edgeStyle(this.theme, e);
    const routed = edgeGeometry(e, this.doc.nodes, Object.values(this.doc.edges));
    if (!routed.d && !routed.points?.length) return;
    const cmds = routed.d ? parsePath(routed.d) : routed.points.map((p, i) => ({ k: i ? 'L' : 'M', p: [p.x, p.y] }) as PCmd);
    const bb = bounds(cmds);
    if (!bb) return;
    const c = parseColor(st.stroke) ?? { hex: '456079', a: 1 };
    const w = st.strokeWidth ?? 2;
    const op = st.opacity ?? 1;
    const head = endType(st.start); const tail = endType(st.end);
    // Plota's heads are ~8 px whatever the width: a thin line takes PowerPoint's large head
    const sz = w < 2.5 ? 'lg' : 'med';
    const ends = `${head && head !== 'none' ? `<a:headEnd type="${head}" w="${sz}" len="${sz}"/>` : ''}${tail && tail !== 'none' ? `<a:tailEnd type="${tail}" w="${sz}" len="${sz}"/>` : ''}`;
    const ln = `<a:ln w="${int(this.L(w))}" cap="flat">${solidFill(c, op)}${dashOf(st.strokeStyle)}<a:round/>${ends}</a:ln>`;
    const minW = 0.01;
    const W = Math.max(bb[2], minW); const H = Math.max(bb[3], minW);
    const ex = this.L(W); const ey = this.L(H);
    const straight = cmds.length === 2 && cmds[1].k === 'L';
    let geom: string; let flip = {};
    if (straight) {
      const [x1, y1] = (cmds[0] as { p: [number, number] }).p; const [x2, y2] = (cmds[1] as { p: [number, number] }).p;
      flip = { flipH: x2 < x1, flipV: y2 < y1 };
      geom = '<a:prstGeom prst="line"><a:avLst/></a:prstGeom>';
    } else {
      const local = mapCmds(cmds, (x, y) => [((x - bb[0]) / W) * ex, ((y - bb[1]) / H) * ey]);
      geom = custGeom([{ cmds: local, fill: false }], ex, ey);
    }
    // a bent or curved route is a freeform (viewers redraw a connector shape's geometry as their own elbow)
    this.out.push(straight
      ? `<p:cxnSp>${this.nv('p:nvCxnSpPr', 'Connector', '<p:cNvCxnSpPr/>')}<p:spPr>${xfrm(this.X(bb[0]), this.Y(bb[1]), ex, ey, flip)}${geom}<a:noFill/>${ln}</p:spPr></p:cxnSp>`
      : `<p:sp>${this.nv('p:nvSpPr', 'Connector', '<p:cNvSpPr/>')}<p:spPr>${xfrm(this.X(bb[0]), this.Y(bb[1]), ex, ey, flip)}${geom}<a:noFill/>${ln}</p:spPr></p:sp>`);
    this.stats.connectors++;
  }

  private edgeLabel(e: DEdge): void {
    if (!e.label) return;
    const st = edgeStyle(this.theme, e);
    const edges = Object.values(this.doc.edges);
    const routed = edgeGeometry(e, this.doc.nodes, edges);
    if (!routed.d) return;
    const fs = st.fontSize ?? 11.5;
    const weight = edgeLabelWeight(st);
    let spot: { t: number; dx?: number; dy?: number };
    try {
      spot = labelSpotFor(e, {
        edges, nodes: this.doc.nodes,
        points: (x) => edgeGeometry(x, this.doc.nodes, edges).points,
        metrics: (x) => { const xs = edgeStyle(this.theme, x); return { fs: xs.fontSize ?? 11.5, weight: edgeLabelWeight(xs) }; },
        theme: this.theme,
      });
    } catch { spot = { t: e.labelPos ?? 0.5 }; }
    const chip = edgeLabelChip(routed.points, spot.t, e.label, fs, weight, spot as { dx: number; dy: number });
    const around = groundUnder(this.doc, chip.rect);
    const paint = edgeChipPaint(st, around);
    const fill = paint ? parseColor(paint.fill) : undefined;
    const ink = parseColor(st.color) ?? { hex: '334155', a: 1 };
    const paras = chip.lines.map((l) => paragraph({ runs: [{ text: l }], size: fs, bold: weight >= 600, color: ink, align: 'ctr', pitch: EDGE_LABEL_LH, font: 'Inter Display' }, this.runCtx));
    const r = chip.rect;
    this.out.push(`<p:sp>${this.nv('p:nvSpPr', 'Connector label', '<p:cNvSpPr txBox="1"/>')}<p:spPr>${xfrm(this.X(r.x), this.Y(r.y), this.L(r.w), this.L(r.h))}<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val ${int(Math.min(50000, (3 / Math.max(1, Math.min(r.w, r.h))) * 100000))}"/></a:avLst></a:prstGeom>${fill ? solidFill(fill, paint!.opacity) : '<a:noFill/>'}${NO_LINE}</p:spPr>${txBody('p:txBody', { l: 0, t: 0, r: 0, b: 0, anchor: 'ctr', wrap: false }, paras)}</p:sp>`);
    this.stats.text++;
  }
}

export type { ParaIn };

/**
 * A chart's PowerPoint entrance, from its spec: bars and columns wipe up from
 * their baseline (sideways for horizontal bars), lines and areas wipe from the
 * left (as they draw), pies and donuts turn in with a wheel, `fade` / `rise`
 * fade. Duration and delay follow the spec.
 */
function entranceOf(n: DNode): { filter: string; preset: number; subtype: number; dur: number; delay: number } {
  const spec: Partial<NonNullable<DNode['chart']>> = n.chart ?? {};
  const a = (spec.animation || {}) as { entry?: string; duration?: number | string; delay?: number };
  const type = spec.type ?? 'bar';
  const dur = typeof a.duration === 'number' ? a.duration : a.duration === 'fast' ? 520 : a.duration === 'slow' ? 1400 : 900;
  const delay = a.delay ?? 0;
  if (a.entry === 'fade' || a.entry === 'rise') return { filter: 'fade', preset: 10, subtype: 0, dur, delay };
  if (type === 'pie' || type === 'donut') return { filter: 'wheel(1)', preset: 21, subtype: 1, dur, delay };
  if (type === 'line' || type === 'area' || type === 'scatter' || type === 'combo') return { filter: 'wipe(right)', preset: 22, subtype: 8, dur, delay };
  if (spec.horizontal === true) return { filter: 'wipe(right)', preset: 22, subtype: 8, dur, delay };
  return { filter: 'wipe(up)', preset: 22, subtype: 4, dur, delay };
}

/** One click of a slide's builds: whole shapes, and steps of a chart built by series (`-3`: its frame, grid and legend). */
interface Click { shapes: { id: number; sp: boolean }[]; chartSteps: { id: number; series: number }[] }

/**
 * An entrance effect as PowerPoint writes it: `appear` (preset 1), `fade` (10),
 * `fly` in from the bottom (2, subtype 4), `zoom` (53, subtype 16: grows from
 * its centre as it fades in). `tgt` is the target (a shape, or a chart's
 * series), `node` the effect's role in its click (the first is the
 * `clickEffect`, the rest play `withEffect`).
 */
function effectXml(effect: string, tgt: string, ids: () => number, node: 'clickEffect' | 'withEffect' | 'afterEffect'): string {
  const preset = effect === 'appear' ? [1, 0] : effect === 'fly' ? [2, 4] : effect === 'zoom' ? [53, 16] : [10, 0];
  const dur = effect === 'fly' ? 600 : 500;
  const set = `<p:set><p:cBhvr><p:cTn id="${ids()}" dur="1" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst></p:cTn>${tgt}<p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val="visible"/></p:to></p:set>`;
  const anim = (attr: string, from: string, to: string): string => `<p:anim calcmode="lin" valueType="num"><p:cBhvr additive="base"><p:cTn id="${ids()}" dur="${dur}" fill="hold"/>${tgt}<p:attrNameLst><p:attrName>${attr}</p:attrName></p:attrNameLst></p:cBhvr>`
    + `<p:tavLst><p:tav tm="0"><p:val><p:strVal val="${from}"/></p:val></p:tav><p:tav tm="100000"><p:val><p:strVal val="${to}"/></p:val></p:tav></p:tavLst></p:anim>`;
  let body = set;
  if (effect === 'fade') body += `<p:animEffect transition="in" filter="fade"><p:cBhvr><p:cTn id="${ids()}" dur="${dur}"/>${tgt}</p:cBhvr></p:animEffect>`;
  else if (effect === 'fly') body += anim('ppt_x', '#ppt_x', '#ppt_x') + anim('ppt_y', '1+#ppt_h/2', '#ppt_y');
  else if (effect === 'zoom') body += anim('ppt_w', '0', '#ppt_w') + anim('ppt_h', '0', '#ppt_h') + `<p:animEffect transition="in" filter="fade"><p:cBhvr><p:cTn id="${ids()}" dur="${dur}"/>${tgt}</p:cBhvr></p:animEffect>`;
  return `<p:par><p:cTn id="${ids()}" presetID="${preset[0]}" presetClass="entr" presetSubtype="${preset[1]}" fill="hold" grpId="0" nodeType="${node}"><p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst>${body}</p:childTnLst></p:cTn></p:par>`;
}

function entranceTiming(list: { id: number; filter: string; preset: number; subtype: number; dur: number; delay: number }[], clicks: Click[], effect = 'fade'): string {
  if (!list.length && !clicks.length) return '';
  let ctn = 3;
  let at = 0;
  const effects = list.map((e) => {
    const start = at + e.delay;
    at = start + e.dur;
    const par = ++ctn; const eff = ++ctn; const set = ++ctn; const anim = ++ctn;
    const tgt = `<p:tgtEl><p:spTgt spid="${e.id}"/></p:tgtEl>`;
    return `<p:par><p:cTn id="${par}" fill="hold"><p:stCondLst><p:cond delay="${Math.round(start)}"/></p:stCondLst><p:childTnLst>`
      + `<p:par><p:cTn id="${eff}" presetID="${e.preset}" presetClass="entr" presetSubtype="${e.subtype}" fill="hold" grpId="0" nodeType="afterEffect"><p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst>`
      + `<p:set><p:cBhvr><p:cTn id="${set}" dur="1" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst></p:cTn>${tgt}<p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val="visible"/></p:to></p:set>`
      + `<p:animEffect transition="in" filter="${e.filter}"><p:cBhvr><p:cTn id="${anim}" dur="${Math.round(e.dur)}"/>${tgt}</p:cBhvr></p:animEffect>`
      + '</p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn></p:par>';
  });
  const ids = () => ++ctn;
  const start = list.length
    ? '<p:par><p:cTn id="3" fill="hold"><p:stCondLst><p:cond delay="indefinite"/><p:cond evt="onBegin" delay="0"><p:tn val="2"/></p:cond></p:stCondLst><p:childTnLst>' + effects.join('') + '</p:childTnLst></p:cTn></p:par>'
    : '';
  // each click: an outer par waiting for the click, an inner par holding the group's effects together
  const onClick = clicks.map((c) => {
    const outer = ids(); const inner = ids();
    let first = true;
    const one = (tgt: string): string => { const x = effectXml(effect, tgt, ids, first ? 'clickEffect' : 'withEffect'); first = false; return x; };
    const body = c.shapes.map((sp) => one(`<p:tgtEl><p:spTgt spid="${sp.id}"/></p:tgtEl>`)).join('')
      + c.chartSteps.map((st) => one(`<p:tgtEl><p:spTgt spid="${st.id}"><p:graphicEl><a:chart seriesIdx="${st.series}" categoryIdx="-3" bldStep="${st.series < 0 ? 'gridLegend' : 'series'}"/></p:graphicEl></p:spTgt></p:tgtEl>`)).join('');
    return `<p:par><p:cTn id="${outer}" fill="hold"><p:stCondLst><p:cond delay="indefinite"/></p:stCondLst><p:childTnLst>`
      + `<p:par><p:cTn id="${inner}" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst>${body}</p:childTnLst></p:cTn></p:par>`
      + '</p:childTnLst></p:cTn></p:par>';
  });
  const shapes = clicks.flatMap((c) => c.shapes);
  const charts = [...new Set(clicks.flatMap((c) => c.chartSteps.map((s) => s.id)))];
  const bld = [
    ...list.map((e) => `<p:bldGraphic spid="${e.id}" grpId="0"><p:bldAsOne/></p:bldGraphic>`),
    ...shapes.filter((sp) => sp.sp).map((sp) => `<p:bldP spid="${sp.id}" grpId="0" animBg="1"/>`),
    ...charts.map((id) => `<p:bldGraphic spid="${id}" grpId="0"><p:bldSub><a:bldChart bld="series"/></p:bldSub></p:bldGraphic>`),
  ];
  return '<p:timing><p:tnLst><p:par><p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst>'
    + '<p:seq concurrent="1" nextAc="seek"><p:cTn id="2" dur="indefinite" nodeType="mainSeq"><p:childTnLst>'
    + start + onClick.join('')
    + '</p:childTnLst></p:cTn>'
    + '<p:prevCondLst><p:cond evt="onPrev" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:prevCondLst>'
    + '<p:nextCondLst><p:cond evt="onNext" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:nextCondLst></p:seq>'
    + '</p:childTnLst></p:cTn></p:par></p:tnLst>'
    + (bld.length ? `<p:bldLst>${bld.join('')}</p:bldLst>` : '') + '</p:timing>';
}
