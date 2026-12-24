/**
 * DSL → document.
 *
 * `buildDoc()` turns a parsed program into a complete `Doc`: shapes, records,
 * containers, connectors, crow's-foot cardinality, icons and a mode-specific
 * layout. Pure — it takes a program and returns a document, so the whole thing
 * unit-tests without a store or a browser.
 *
 * Document node ids are the DSL identifiers themselves. That is what makes the
 * round trip cheap: a node the user drags on the canvas still carries the id
 * the source used, so the generator can put the change back on the same line.
 */
import { routedExtent } from '../layout/routedMetrics.ts';
import { roomForLabels, spreadDiamondPorts } from '../io/mermaidFlowchart.ts';
import type { ArrowHead, DEdge, DNode, Doc, EdgeStyle, NodeStyle, PortSide, ShapeKind, Vec } from '../engine/types';
import { defaultSize, shapeInset } from '../engine/shapes.ts';
import { THEME } from '../engine/theme.ts';
import { DEFAULT_THEME, frameHue } from '../engine/themeTechnical.ts';
import { DEFAULT_EXPORT } from '../engine/types.ts';
import { erdEntitySize, erdEntityStyle, formatAttribute } from '../stencils/erd.ts';
import type { ErdMarker } from '../stencils/erd.ts';
import type { EdgeStmt, Field, GroupStmt, NodeStmt, Stmt } from './ast.ts';
import { attrOf } from './ast.ts';
import { gridPack, layerLayout, layoutCloud, layoutErd, layoutSequence } from './layout.ts';
import type { LBox, Placed } from './layout.ts';
import { foldTallFlow } from './fold.ts';
import { decisionFlowInto } from './decisionFlow.ts';
import { resolveColor, resolveShape } from './vocab.ts';
import type { DslMode } from './vocab.ts';
import type { DslProgram } from './ast.ts';
import { resolveIcon } from './icons.ts';
import { applyFigureGroup, applyFigureNode, figWordOf, figureKind, layoutFigureDoc } from './figureBuild.ts';
import { FIGURE_WORDS } from './figure.ts';
import { applyTidyPlan, decidePipelineTidy } from '../layout/tidyPipeline.ts';
import { comparePenalty, evaluateDoc } from '../layout/compiler/objective/index.ts';
import { judgedFanBuses } from '../layout/fanBus.ts';
import { seatGrids } from '../layout/compiler/moves/optimize.ts';
import { MIN_PAGE } from '../io/pageFit.ts';
import { snapCentres, snapFrameEdges } from '../layout/seat.ts';
import { measureRoutedGeometry } from '../layout/routedMetrics.ts';
import { edgeLabelWeight } from '../style/edgeLabelGeometry.ts';

export interface BuildOptions {
  /** default document title when the source declares none */
  title?: string;
  /** resolve an icon word to an inline SVG data URL; omit to skip icons */
  icons?: boolean;
}

interface Collected {
  nodes: NodeStmt[];
  groups: GroupStmt[];
  parentOf: Map<string, string>;
  edges: { stmt: EdgeStmt; group?: string }[];
  order: string[];
  /** declaration index of every shape and container, groups included */
  declIndex: Map<string, number>;
}

/** Flatten the tree into declaration-ordered lists plus a parent index. */
function collect(body: Stmt[]): Collected {
  const c: Collected = { nodes: [], groups: [], parentOf: new Map(), edges: [], order: [], declIndex: new Map() };
  let decl = 0;
  const seen = new Set<string>();
  const walk = (list: Stmt[], parent?: string): void => {
    for (const s of list) {
      if (s.type === 'node') {
        if (seen.has(s.id)) {
          // a repeated declaration extends the first one
          const first = c.nodes.find((n) => n.id === s.id)!;
          first.attrs = [...first.attrs, ...s.attrs];
          if (s.label) first.label = s.label;
          if (s.fields) first.fields = [...(first.fields ?? []), ...s.fields];
          continue;
        }
        seen.add(s.id);
        c.nodes.push(s);
        c.order.push(s.id);
        c.declIndex.set(s.id, decl++);
        if (parent) c.parentOf.set(s.id, parent);
      } else if (s.type === 'group') {
        c.groups.push(s);
        c.declIndex.set(s.id, decl++);
        if (parent) c.parentOf.set(s.id, parent);
        walk(s.children, s.id);
      } else if (s.type === 'edge') {
        c.edges.push({ stmt: s, ...(parent ? { group: parent } : {}) });
      }
    }
  };
  walk(body);

  // shapes only mentioned by a connector are implied
  for (const { stmt, group } of c.edges) {
    for (const e of stmt.ends) {
      if (seen.has(e.id)) continue;
      seen.add(e.id);
      const implied: NodeStmt = {
        type: 'node', id: e.id, raw: e.raw, label: e.raw === e.id ? undefined : e.raw,
        attrs: [], line: stmt.line, span: stmt.span,
      };
      c.nodes.push(implied);
      c.order.push(e.id);
      c.declIndex.set(e.id, decl++);
      if (group) c.parentOf.set(e.id, group);
    }
  }
  return c;
}

// ───────────────────────────────────────────── labels & sizes
/** `user_signup` → `User signup`; an explicit label always wins. */
export function humanise(id: string): string {
  const s = id
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, (_m, a: string, b: string) => `${a} ${b.toLowerCase()}`)
    .trim();
  return s ? s[0].toUpperCase() + s.slice(1) : id;
}

const labelOf = (n: NodeStmt): string => n.label ?? attrOf(n.attrs, 'label') ?? humanise(n.id);

const fieldToLine = (f: Field): string =>
  formatAttribute({ marker: (f.marker as ErdMarker | null) ?? null, name: f.name, type: f.type });

/**
 * The shape a declaration gets when it does not say. Shared with the code
 * generator, which only writes `[shape: …]` when the kind differs from this.
 */
export function baseKind(
  mode: DslMode, o: { label: string; hasFields?: boolean; hasIcon?: boolean },
): ShapeKind {
  if (o.hasFields) return mode === 'flowchart' ? 'umlClass' : 'erdEntity';
  if (mode === 'erd') return 'erdEntity';
  if (mode === 'sequence') return 'actor';
  // An icon in a cloud document is a *service mark*, and the shape it deserves
  // is the tile, not the card. Measured on this file's own sizes: the card gave
  // the glyph a 20x20 badge in a 200x80 box — 400 of 16 000 px2, 2.4 % (the
  // three bundled cloud templates averaged 2.4-2.5 %); the tile's default
  // 148x164 gives it 94.8x94.8 = 8 987 of 24 272 px2, 37 %. Reported three
  // times as "the template still has not used bigger icons": the AI builder
  // already emitted `[shape: cloudTile]` explicitly, but the bundled templates
  // only say `[icon: ...]`, so the default is where the fix has to live — it
  // converts every cloud template at once. Non-cloud modes keep the card.
  if (o.hasIcon) return mode === 'cloud' ? 'cloudTile' : 'card';
  if (mode === 'cloud') return 'component';
  if (/\?$/.test(o.label)) return 'decision';
  return 'process';
}

/** Default shape for a declaration, before `[shape: …]` is applied. */
function inferKind(n: NodeStmt, mode: DslMode, fig = false): ShapeKind {
  if (fig) {
    const word = figWordOf(n.attrs);
    if (word && FIGURE_WORDS[word]) return figureKind(word, 'figCard');
  }
  const explicit = attrOf(n.attrs, 'shape');
  if (explicit) {
    const k = resolveShape(explicit);
    if (k) return k;
  }
  return baseKind(mode, {
    label: labelOf(n), hasFields: !!n.fields?.length, hasIcon: !!attrOf(n.attrs, 'icon'),
  });
}

function nodeSize(kind: ShapeKind, text: string, body: string | undefined, style: NodeStyle | undefined, hasIcon: boolean): [number, number] {
  if (kind === 'erdEntity' || kind === 'erdWeakEntity') {
    return erdEntitySize({ text, body, style }, kind === 'erdWeakEntity');
  }
  const [dw, dh] = defaultSize(kind);
  // A tile is a fixed square-ish plate: its caption wraps and auto-fits inside
  // the band `iconTileLabelBox` reserves, so widening it for a long label only
  // stretches the plate (the glyph square stays 94.8 px, capped by the height)
  // and pushes the row apart. "Application load balancer" would otherwise come
  // out 265 px wide instead of 148.
  if (kind === 'cloudTile') return [dw, dh];
  if (kind === 'umlClass') {
    const rows = (body ?? '').split('\n').filter(Boolean).length;
    return [Math.max(dw, Math.min(320, 40 + text.length * 8)), Math.max(dh, 40 + rows * 18)];
  }
  const extra = hasIcon ? 44 : 0;
  const w = Math.max(dw, Math.min(300, 26 + text.length * 7.8 + extra));
  const rows = (body ?? '').split('\n').filter(Boolean).length;
  return [Math.round(w), rows > 0 ? dh + rows * 15 : dh];
}

// ───────────────────────────────────────────── styles from attributes
/** `40%`, `0.4` and `40` all mean the same thing to a person writing this. */
function parseOpacity(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const t = raw.trim();
  const m = /^([\d.]+)\s*(%?)$/.exec(t);
  if (!m) return undefined;
  const v = Number(m[1]);
  if (!Number.isFinite(v)) return undefined;
  const a = m[2] === '%' || v > 1 ? v / 100 : v;
  return a >= 0 && a < 1 ? Math.round(a * 1000) / 1000 : undefined;
}

function nodeStyleFrom(n: NodeStmt): NodeStyle | undefined {
  const s: NodeStyle = {};
  const fill = attrOf(n.attrs, 'fill') ?? attrOf(n.attrs, 'color');
  const stroke = attrOf(n.attrs, 'stroke');
  if (fill) {
    const c = resolveColor(fill);
    // `color:` reads as the accent — tint the outline and the text, keep the fill light
    if (c) { s.stroke = c; s.color = c; }
  }
  if (stroke) { const c = resolveColor(stroke); if (c) s.stroke = c; }
  const bg = attrOf(n.attrs, 'background') ?? attrOf(n.attrs, 'bg');
  if (bg) { const c = resolveColor(bg); if (c) s.fill = c; }
  // `[opacity: 40%]` / `[opacity: 0.4]` — the *fill's* transparency, not the
  // whole node's, because a see-through container whose title also faded is
  // never what the author meant.
  const fo = parseOpacity(attrOf(n.attrs, 'fill-opacity') ?? attrOf(n.attrs, 'opacity'));
  if (fo !== undefined) s.fillOpacity = fo;
  return Object.keys(s).length ? s : undefined;
}

/** `[ports: e w]`, or `[fromport: e, toport: w]` — a fixed face at each end. */
const SIDES = new Set(['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw', 'c']);
const side = (raw: string | undefined): PortSide | undefined => {
  const v = (raw ?? '').trim().toLowerCase();
  return SIDES.has(v) ? (v as PortSide) : undefined;
};
function portPair(
  pair: string | undefined, from: string | undefined, to: string | undefined, flip: boolean,
): [PortSide | undefined, PortSide | undefined] {
  const toks = (pair ?? '').split(/[\s,]+/).filter(Boolean);
  const a = side(from) ?? side(toks[0]);
  const b = side(to) ?? side(toks[1]);
  return flip ? [b, a] : [a, b];
}

const ROUTINGS = new Set(['orthogonal', 'straight', 'curved', 'elbow']);
const edgeRouting = (raw: string | undefined): DEdge['routing'] | undefined => {
  const v = (raw ?? '').trim().toLowerCase();
  return ROUTINGS.has(v) ? (v as DEdge['routing']) : undefined;
};

/** `[waypoints: "120,300 480,300"]` — points the connector must pass through. */
function parseWaypoints(raw: string | undefined): Vec[] {
  if (!raw) return [];
  return raw.split(/\s+/).map((tok) => {
    const [x, y] = tok.split(',').map(Number);
    return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
  }).filter((p): p is Vec => !!p);
}

const ERD_HEADS: Record<string, [ArrowHead, ArrowHead]> = {
  '>': ['crowMany', 'crowOne'],     // many rows here reference one row there
  '<': ['crowOne', 'crowMany'],     // one row here is referenced by many there
  '<>': ['crowMany', 'crowMany'],
  '-': ['crowOne', 'crowOne'],
  '--': ['crowZeroOne', 'crowZeroOne'],
};

// ───────────────────────────────────────────── the builder
export interface BuildResult {
  doc: Doc;
  /** DSL id → document node id (they are the same today, but callers should not assume) */
  idMap: Record<string, string>;
}

export function buildDoc(prog: DslProgram, opts: BuildOptions = {}): BuildResult {
  const mode = prog.mode;
  const fig = prog.dialect === 'figure';
  const c = collect(prog.body);
  const dir = (prog.directives.find((d) => d.key === 'direction')?.value ?? '').toLowerCase();
  const direction: 'down' | 'right' = dir === 'right' || dir === 'lr' ? 'right' : 'down';
  /** `layout: tidy` — see `tidyInto` */
  const layoutWord = (prog.directives.find((d) => d.key === 'layout')?.value ?? '').trim().toLowerCase();

  const doc: Doc = {
    id: 'dsl_doc', version: 1,
    title: prog.title ?? opts.title ?? 'Untitled diagram',
    kicker: prog.directives.find((d) => d.key === 'kicker')?.value ?? '',
    badge: prog.directives.find((d) => d.key === 'badge')?.value ?? '',
    note: prog.directives.find((d) => d.key === 'note')?.value ?? '',
    banner: false,
    width: 1400, height: 900,
    nodes: {}, edges: {}, order: [],
    layers: [{ id: 'base', name: 'Base', visible: true, locked: false }],
    // a code template starts in the calm Technical style (M15); the figure
    // dialect reproduces a printed document's figures, measured against the
    // reference theme, and stays on it
    theme: fig ? THEME : DEFAULT_THEME,
    exportOptions: { ...DEFAULT_EXPORT, includeHeader: false, includeFooter: false },
    meta: {
      source: 'dsl', dslMode: mode, dslDirection: direction,
      ...(fig ? { dslDialect: 'figure' } : {}),
      ...(layoutWord === 'tidy' && !fig ? { dslLayout: 'tidy' } : {}),
    },
  };
  const idMap: Record<string, string> = {};

  // ── materialise shapes ────────────────────────────────────────
  interface Built { stmt: NodeStmt; node: DNode }
  const built: Built[] = [];
  for (const n of c.nodes) {
    const kind = inferKind(n, mode, fig);
    const text = labelOf(n);
    const bodyAttr = attrOf(n.attrs, 'body');
    const body = n.fields?.length
      ? n.fields.map(fieldToLine).join('\n')
      : bodyAttr;
    const iconWord = attrOf(n.attrs, 'icon');
    const icon = opts.icons === false ? undefined : (iconWord ? resolveIcon(iconWord) : undefined);
    let style = nodeStyleFrom(n);
    if (kind === 'erdEntity' || kind === 'erdWeakEntity') style = erdEntityStyle(style);
    const [w, h] = nodeSize(kind, text, body, style, !!iconWord);
    const node: DNode = {
      id: n.id, kind,
      x: 0, y: 0,
      w: Number(attrOf(n.attrs, 'w') ?? attrOf(n.attrs, 'width') ?? w) || w,
      h: Number(attrOf(n.attrs, 'h') ?? attrOf(n.attrs, 'height') ?? h) || h,
      text,
      ...(body ? { body } : {}),
      ...(attrOf(n.attrs, 'badge') ? { badge: attrOf(n.attrs, 'badge') } : {}),
      ...(icon ? { image: { src: icon.src, fit: 'contain' as const, alt: icon.name, naturalW: 24, naturalH: 24 } } : {}),
      styleKey: attrOf(n.attrs, 'style') ?? kind,
      ...(style ? { style } : {}),
      layer: 'base',
      meta: { dsl: n.id, dslLine: n.line, dslIndex: c.declIndex.get(n.id) ?? 0, ...(iconWord ? { iconWord } : {}) },
    };
    const at = parseAt(attrOf(n.attrs, 'at'));
    if (at) { node.x = at.x; node.y = at.y; node.meta = { ...node.meta, dslPinned: true }; }
    if (fig) applyFigureNode(n, node);
    built.push({ stmt: n, node });
    idMap[n.id] = n.id;
  }
  const byId = new Map(built.map((b) => [b.node.id, b.node]));

  // ── containers ────────────────────────────────────────────────
  /**
   * Give each container its own hue.
   *
   * Every group used to come out `styleKey: 'group'` — the same pale grey —
   * so a cloud architecture with eight tiers rendered as eight identical
   * boxes and you had to read the captions to tell the edge layer from the
   * data layer. Competing tools tint each container and the difference is the
   * most visible thing about their output.
   *
   * The palette is the document theme's own nine accents, cycled in
   * declaration order, applied the way `color:` already applies in
   * `nodeStyleFrom` — tint the outline and the caption, leave the fill light,
   * so a group still reads as a container rather than a filled shape. An
   * explicit `[color: …]`, `[stroke: …]` or `[background: …]` on the group
   * wins, because a stated colour is a decision and this is only a default.
   */
  const palette = (doc.theme ?? THEME).palette ?? THEME.palette;
  let groupHue = 0;
  for (const g of c.groups) {
    const node: DNode = {
      id: g.id,
      kind: (resolveShape(attrOf(g.attrs, 'shape') ?? '') ?? (mode === 'sequence' ? 'fragment' : 'group')) as ShapeKind,
      x: 0, y: 0, w: 320, h: 200,
      text: g.label ?? attrOf(g.attrs, 'label') ?? humanise(g.id),
      styleKey: mode === 'sequence' ? 'fragment' : 'group',
      // the layout reserves a title band at the top of every container, so the
      // caption has to sit in it rather than float in the middle of the box
      style: { align: 'left', valign: 'top' },
      layer: 'base',
      meta: {
        dsl: g.id, dslLine: g.line, dslIndex: c.declIndex.get(g.id) ?? 0, dslGroup: true,
        ...(attrOf(g.attrs, 'icon') ? { iconWord: attrOf(g.attrs, 'icon') } : {}),
      },
    };
    const iconWord = attrOf(g.attrs, 'icon');
    if (iconWord && opts.icons !== false) {
      const ic = resolveIcon(iconWord);
      if (ic) node.image = { src: ic.src, fit: 'contain', alt: ic.name, naturalW: 24, naturalH: 24 };
    }
    const stated = attrOf(g.attrs, 'color') ?? attrOf(g.attrs, 'fill')
      ?? attrOf(g.attrs, 'stroke') ?? attrOf(g.attrs, 'background') ?? attrOf(g.attrs, 'bg');
    if (stated) {
      const explicit = nodeStyleFrom(g as unknown as NodeStmt);
      if (explicit) node.style = { ...node.style, ...explicit };
    } else if (mode !== 'sequence' && palette.length) {
      const hue = palette[groupHue++ % palette.length];
      node.style = { ...node.style, ...frameHue(hue, doc.theme) };
      // a generated default, not something the author typed — `generate.ts`
      // must not write it back into the source, or a round-trip would turn
      // every container's incidental hue into a pinned decision. `dslHue`
      // keeps the hue itself, so a style-preset switch can redraw the tint
      // (`remapFrameHues`)
      node.meta = { ...node.meta, dslAutoHue: true, dslHue: hue };
    }
    if (fig) applyFigureGroup(g, node);
    byId.set(g.id, node);
    idMap[g.id] = g.id;
  }

  // ── connectors ────────────────────────────────────────────────
  interface BuiltEdge { edge: DEdge; stmt: EdgeStmt; a: string; b: string; op: string }
  const edges: BuiltEdge[] = [];
  let eSeq = 0;
  for (const { stmt } of c.edges) {
    for (let i = 0; i < stmt.ops.length; i++) {
      const op = stmt.ops[i];
      const left = stmt.ends[i];
      const right = stmt.ends[i + 1];
      if (!byId.has(left.id) || !byId.has(right.id)) continue;
      const flip = op === '<' && mode !== 'erd';
      const a = flip ? right : left;
      const b = flip ? left : right;
      const style: EdgeStyle = {};
      if (mode === 'erd') {
        const heads = ERD_HEADS[op] ?? ERD_HEADS['-'];
        style.start = heads[0];
        style.end = heads[1];
      } else if (op === '<>') {
        style.start = 'arrow'; style.end = 'arrow';
      } else if (op === '-' || op === '--') {
        style.start = 'none'; style.end = 'none';
      }
      if (op === '--' || attrOf(stmt.attrs, 'dashed') === 'true') style.strokeStyle = 'dashed';
      const colour = resolveColor(attrOf(stmt.attrs, 'color') ?? '');
      if (colour) { style.stroke = colour; style.color = colour; }
      const styleKey = attrOf(stmt.attrs, 'style');
      // an explicit connector may state everything a hand-routed one needs:
      // which face it leaves and lands on, how it routes, the points it must
      // pass through, its arrowheads and whether it paints over the shapes
      const head = attrOf(stmt.attrs, 'head');
      const tail = attrOf(stmt.attrs, 'tail');
      if (head) style.end = head as ArrowHead;
      if (tail) style.start = tail as ArrowHead;
      const widthAttr = Number(attrOf(stmt.attrs, 'width'));
      if (Number.isFinite(widthAttr) && widthAttr > 0) style.strokeWidth = widthAttr;
      const ports = portPair(attrOf(stmt.attrs, 'ports'),
        attrOf(stmt.attrs, 'fromport'), attrOf(stmt.attrs, 'toport'), flip);
      const routing = edgeRouting(attrOf(stmt.attrs, 'routing'))
        ?? (mode === 'sequence' ? 'straight' : 'orthogonal');
      const wpts = parseWaypoints(attrOf(stmt.attrs, 'waypoints'));
      const zAttr = Number(attrOf(stmt.attrs, 'z'));
      // where along the route the label chip sits, 0..1 — the A9 figures park
      // their captions in the gutter between two planes, not at the midpoint
      const posAttr = Number(attrOf(stmt.attrs, 'labelpos'));
      const labelPos = Number.isFinite(posAttr) && posAttr >= 0 && posAttr <= 1
        ? posAttr : undefined;
      const edge: DEdge = {
        id: `e_${a.id}_${b.id}_${eSeq++}`,
        from: { node: a.id, ...(ports[0] ? { port: ports[0] } : {}) },
        to: { node: b.id, ...(ports[1] ? { port: ports[1] } : {}) },
        ...(wpts.length ? { waypoints: wpts } : {}),
        ...(Number.isFinite(zAttr) && zAttr !== 0 ? { z: zAttr } : {}),
        routing,
        ...(stmt.label ? { label: stmt.label } : {}),
        ...(labelPos !== undefined ? { labelPos } : {}),
        styleKey: styleKey ?? (mode === 'sequence' ? 'message' : 'default'),
        ...(Object.keys(style).length ? { style } : {}),
        layer: 'base',
        meta: {
          dsl: true, dslLine: stmt.line, dslOp: op,
          dslFrom: left.raw, dslTo: right.raw,
          ...(a.field ? { fromField: a.field } : {}),
          ...(b.field ? { toField: b.field } : {}),
        },
      };
      edges.push({ edge, stmt, a: a.id, b: b.id, op });
    }
  }

  // ── layout ────────────────────────────────────────────────────
  const boxes: LBox[] = built.map((b) => ({ id: b.node.id, w: b.node.w, h: b.node.h }));
  const links = edges.map((e) => ({ from: e.a, to: e.b }));

  if (fig) {
    // parents first, so the stacker knows what belongs in each container
    for (const [child, parent] of c.parentOf) {
      const n = byId.get(child);
      if (n && byId.has(parent)) n.parent = parent;
    }
    const childrenOf = new Map<string, string[]>();
    for (const [child, parent] of c.parentOf) {
      const list = childrenOf.get(parent) ?? [];
      list.push(child);
      childrenOf.set(parent, list);
    }
    for (const list of childrenOf.values()) {
      list.sort((a, b) => (c.declIndex.get(a) ?? 0) - (c.declIndex.get(b) ?? 0));
    }
    for (const g of c.groups) { const n = byId.get(g.id); if (n) { doc.nodes[n.id] = n; doc.order.push(n.id); } }
    for (const b of built) { doc.nodes[b.node.id] = b.node; doc.order.push(b.node.id); }
    for (const e of edges) doc.edges[e.edge.id] = e.edge;
    layoutFigureDoc({
      doc, byId, body: prog.body, childrenOf,
      kicker: doc.kicker ?? '', badge: doc.badge ?? '', note: doc.note ?? '',
    });
    return { doc, idMap };
  }
  /** a plain top-to-bottom flowchart's placement, for the fold below */
  let columnPlaced: Placed[] | null = null;
  if (mode === 'sequence') {
    layoutSequenceInto(doc, byId, built, c, edges, prog);
  } else if (mode === 'cloud' || (c.groups.length && mode !== 'erd' && mode !== 'flowchart')) {
    layoutCloudInto(byId, built, c, boxes);
  } else {
    const placed = mode === 'erd'
      ? layoutErd(boxes, links, { originX: 70, originY: 90, gapX: 96, gapY: 84 })
      : layerLayout(boxes, links, { originX: 80, originY: 100, direction });
    if (mode === 'flowchart' && direction === 'down' && !c.groups.length) columnPlaced = placed;
    for (const p of placed) {
      const n = byId.get(p.id);
      if (!n) continue;
      n.x = p.x; n.y = p.y;
    }
    // containers wrap whatever ended up inside them
    for (const g of c.groups) wrapGroup(byId, c, g);
  }

  // parents
  for (const [child, parent] of c.parentOf) {
    const n = byId.get(child);
    if (n && byId.has(parent)) n.parent = parent;
  }

  // ── assemble ──────────────────────────────────────────────────
  for (const g of c.groups) {
    const n = byId.get(g.id);
    if (n) { doc.nodes[n.id] = n; doc.order.push(n.id); }
  }
  for (const b of built) { doc.nodes[b.node.id] = b.node; doc.order.push(b.node.id); }
  for (const e of edges) doc.edges[e.edge.id] = e.edge;

  // Frames are opaque, and connectors paint under shapes by default: every
  // connector between two shapes of one frame disappeared under it, leaving
  // its label floating ("REST" and "enqueue" in the AWS template). The same
  // rule as a Mermaid chart with subgraphs (`mermaidFlowchart.ts`).
  if (c.groups.length && !fig) doc.edgesOnTop = true;

  // A cloud drawing's own layout flows its tiles into bands in declaration order and never reads
  // the connectors (`layoutCloud`): a service feeding seven others came out as one long row with
  // the connectors stacked over its top. With no `layout:` of its own and nothing pinned it is
  // offered to Tidy, which takes it only when the routed drawing is better (`tidyInto`).
  const cloudTidy = mode === 'cloud' && !layoutWord && !fig && edges.length > 0
    && !built.some((b) => attrOf(b.stmt.attrs, 'at') !== undefined)
    && !c.groups.some((g) => attrOf(g.attrs, 'at') !== undefined)
    && !edges.some(({ stmt }) => attrOf(stmt.attrs, 'waypoints') !== undefined);
  if (layoutWord === 'tidy') tidyInto(doc, edges);
  else if (cloudTidy) cloudTidyInto(doc, edges);
  // A tall column folds into two (D7b, `fold.ts`). Not when the source pins
  // a shape or routes a connector by hand: those coordinates were written
  // against the column, and moving half the drawing under them breaks them.
  else if (columnPlaced
    && !built.some((b) => attrOf(b.stmt.attrs, 'at') !== undefined)
    && !edges.some(({ stmt }) => attrOf(stmt.attrs, 'waypoints') !== undefined)) {
    foldTallFlow(doc, columnPlaced);
  }
  // The decision conventions a pasted chart gets (M22, M23): south branch
  // aligned, outcomes on the decision's row, sinks on one row — each judged on
  // the routed drawing against the one above (`decisionFlow.ts`). A plain
  // flowchart only: frames, pins and hand-routed connectors keep the mode layout.
  if (mode === 'flowchart' && !fig && !c.groups.length && layoutWord !== 'tidy'
    && !built.some((b) => attrOf(b.stmt.attrs, 'at') !== undefined)
    && !edges.some(({ stmt }) => attrOf(stmt.attrs, 'waypoints') !== undefined)) {
    decisionFlowInto(doc, direction, (e, w) => !!e[w].port && !e[w].soft);
  }

  // explicit `[at: x y]` overrides whatever the layout decided — the tidy pass
  // included, which is why it runs first: it lays out from the mode layout,
  // not from the pins, so moving one shape by hand does not shift the rest
  for (const b of built) {
    const at = parseAt(attrOf(b.stmt.attrs, 'at'));
    if (at) { b.node.x = at.x; b.node.y = at.y; }
  }
  for (const g of c.groups) {
    const at = parseAt(attrOf(g.attrs, 'at'));
    const n = byId.get(g.id);
    if (at && n) { n.x = at.x; n.y = at.y; n.meta = { ...(n.meta ?? {}), dslPinned: true }; }
  }

  // One branch per vertex of a decision, as a pasted Mermaid chart gets: the
  // code templates drew "Yes" and "No" off one apex, slid down its faces (7 of
  // the audit's 14 D11 left). A port the author stated keeps its vertex; the
  // ones given here are soft, so the generator leaves them out of the code.
  if (!fig) {
    const before = new Map(Object.values(doc.edges).map((e) => [e.id, [e.from.port, e.to.port]]));
    spreadDiamondPorts(doc.nodes, doc.edges, (e, w) => !!e[w].port && !e[w].soft);
    for (const e of Object.values(doc.edges)) {
      const [f, t] = before.get(e.id) ?? [];
      if (e.from.port !== f) e.from = { ...e.from, soft: true };
      if (e.to.port !== t) e.to = { ...e.to, soft: true };
    }
  }

  // Near-miss alignment (D13, M16): shapes 0.5–10 px off a shared row or
  // column, and frames 0.5–40 px off a shared top or left, put on one line —
  // the same pass a Mermaid import finishes with. A `layout: tidy` document
  // has had it already; a shape or frame the author pinned does not move.
  if (!fig && mode !== 'sequence' && layoutWord !== 'tidy') {
    const pinned = new Set([
      ...built.filter((b) => attrOf(b.stmt.attrs, 'at') !== undefined).map((b) => b.node.id),
      ...c.groups.filter((g) => attrOf(g.attrs, 'at') !== undefined).map((g) => g.id),
    ]);
    alignNearMisses(doc, pinned);
  }


  const pageFit = (): void => {
    const all = Object.values(doc.nodes);
    if (!all.length) return;
    // The drawing plus its margin, with no floor (D7a): a 900 × 600 minimum
    // put the 420 px-wide CI/CD column on a 900 px page, 42 % of it used.
    // ... and of everything drawn: a connector routed round the outside, or
    // its label, runs past the outermost shape (microservices-queue's "read
    // through" was cut off at the page edge), as `docOfFlowIR` already does
    const far = fig ? { x: 0, y: 0 } : routedExtent(doc);
    doc.width = Math.max(MIN_PAGE, Math.round(Math.max(...all.map((n) => n.x + n.w), far.x) + 80));
    doc.height = Math.max(MIN_PAGE, Math.round(Math.max(...all.map((n) => n.y + n.h), far.y) + 80));
  };
  pageFit();
  // a short connector label between facing shapes gets the gap it needs to stay on one
  // line, judged as a pasted chart's is (`roomForLabels`); not where the author pins
  // shapes or routes by hand
  if (!fig && mode !== 'sequence'
    && !built.some((b) => attrOf(b.stmt.attrs, 'at') !== undefined)
    && !c.groups.some((g) => attrOf(g.attrs, 'at') !== undefined)
    && !edges.some(({ stmt }) => attrOf(stmt.attrs, 'waypoints') !== undefined)) {
    const st = doc.theme.edge?.default ?? {};
    const roomed = roomForLabels(doc, direction === 'right' ? 'LR' : 'TD', { fontSize: st.fontSize ?? 11.5, fontWeight: edgeLabelWeight(st) });
    if (roomed !== doc) { doc.nodes = roomed.nodes; pageFit(); }
  }
  // a small grid section seated against the shape that feeds it (`seatGrids`), judged on the drawing
  // as it ships with every named icon drawn, so `icons: false` lays it out the same; not where the
  // author pins shapes or routes by hand
  if (!fig && mode !== 'sequence' && c.groups.length && layoutWord !== 'tidy' && !cloudTidy
    && !built.some((b) => attrOf(b.stmt.attrs, 'at') !== undefined)
    && !c.groups.some((g) => attrOf(g.attrs, 'at') !== undefined)
    && !edges.some(({ stmt }) => attrOf(stmt.attrs, 'waypoints') !== undefined)) {
    const judged = { ...doc, nodes: withIconsDrawn(doc.nodes) };
    const seated = seatGrids(judged, direction === 'right' ? 'LR' : 'TD');
    if (seated !== judged) {
      for (const [id, n] of Object.entries(seated.nodes)) Object.assign(doc.nodes[id], { x: n.x, y: n.y, w: n.w, h: n.h });
      pageFit();
    }
  }
  // a fan drawn as a bus where that strikes and confuses nothing more (`layout/fanBus.ts`)
  if (!fig && mode !== 'sequence') {
    const bused = judgedFanBuses(doc, (d) => evaluateDoc(d).penalty);
    if (bused !== doc) { doc.edges = bused.edges; pageFit(); }
  }
  return { doc, idMap };
}

/**
 * `layout: tidy` — lay the document out through the pipeline the Tidy button
 * and a Mermaid paste use (`layout/tidyPipeline.ts`), on top of the mode's own
 * layout, and keep the result exactly when Tidy itself would: when it has fewer
 * routed crossings and overlaps as drawn (P9), or as few and shorter.
 *
 * It exists so a document can *ship* tidy without carrying its coordinates.
 * The bundled templates are the reason: five of them were rearranged by the
 * first Tidy a new user pressed — a demo tidied into something else. With the
 * directive the compiled document is the drawing Tidy would leave, so Tidy on
 * it says "Already tidy", and it stays so when the router or the pipeline
 * change, because nothing is baked.
 *
 * Geometry only, as with Tidy: shapes, frames and the connectors' soft ports.
 * A connector whose source states its faces or waypoints keeps them, and the
 * caller applies `[at: …]` pins afterwards, so every explicit statement in the
 * source still wins. A sequence, a figure or anything else the pipeline skips
 * keeps the mode layout.
 */
function tidyInto(doc: Doc, edges: { edge: DEdge; stmt: EdgeStmt }[]): void {
  const decision = decidePipelineTidy(doc);
  if ('skip' in decision || !decision.apply) return;
  const stated = new Set(edges.filter(({ stmt }) =>
    ['ports', 'fromport', 'toport', 'waypoints'].some((k) => attrOf(stmt.attrs, k) !== undefined))
    .map(({ edge }) => edge.id));
  for (const id of stated) decision.plan.edges.delete(id);
  applyTidyPlan(doc, decision.plan);
}

/** Nodes with every named icon's picture drawn (judging must not depend on whether pictures load). */
function withIconsDrawn(nodes: Doc['nodes']): Doc['nodes'] {
  const out: Doc['nodes'] = {};
  for (const [id, n] of Object.entries(nodes)) {
    const word = n.meta?.iconWord;
    const ic = typeof word === 'string' ? resolveIcon(word) : undefined;
    out[id] = ic ? { ...n, image: { src: ic.src, fit: 'contain', alt: ic.name, naturalW: 24, naturalH: 24 } } : n;
  }
  return out;
}

/**
 * A cloud drawing offered to Tidy: the tidied arrangement is taken when the review prefers it
 * (`comparePenalty`, each on a page fitted to it) — the band layout can have no crossing and
 * still read badly (seven connectors stacked over a row of tiles), which Tidy's own conflict
 * count would keep.
 */
function cloudTidyInto(doc: Doc, edges: { edge: DEdge; stmt: EdgeStmt }[]): void {
  const decision = decidePipelineTidy(doc);
  if ('skip' in decision) return;
  const stated = new Set(edges.filter(({ stmt }) =>
    ['ports', 'fromport', 'toport'].some((k) => attrOf(stmt.attrs, k) !== undefined))
    .map(({ edge }) => edge.id));
  for (const id of stated) decision.plan.edges.delete(id);
  const fitted = (d: Doc): Doc => {
    const all = Object.values(d.nodes);
    const far = routedExtent(d);
    // judged with every named icon drawn, whether or not this build loads the pictures: the
    // arrangement must not depend on it (`icons: false` lays out the same document)
    const nodes = withIconsDrawn(d.nodes);
    return {
      ...d,
      nodes,
      width: Math.round(Math.max(...all.map((n) => n.x + n.w), far.x) + 80),
      height: Math.round(Math.max(...all.map((n) => n.y + n.h), far.y) + 80),
    };
  };
  const trial = structuredClone(doc);
  applyTidyPlan(trial, decision.plan);
  if (comparePenalty(evaluateDoc(fitted(trial)).penalty, evaluateDoc(fitted(doc)).penalty) < 0) applyTidyPlan(doc, decision.plan);
}

/** `at: 320 180` or `at: 320,180` → an absolute pin. */
export function parseAt(raw: string | undefined): { x: number; y: number } | undefined {
  if (!raw) return undefined;
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)\s*$/.exec(raw);
  if (!m) return undefined;
  return { x: Math.round(Number(m[1])), y: Math.round(Number(m[2])) };
}

/** Grow a container so it wraps its members, leaving room for the title band. */
function wrapGroup(byId: Map<string, DNode>, c: Collected, g: GroupStmt): void {
  const kids = [...c.parentOf.entries()].filter(([, p]) => p === g.id).map(([k]) => byId.get(k))
    .filter((n): n is DNode => !!n);
  const node = byId.get(g.id);
  if (!node || !kids.length) return;
  const pad = 24;
  const head = 26;
  const x1 = Math.min(...kids.map((k) => k.x)) - pad;
  const y1 = Math.min(...kids.map((k) => k.y)) - pad - head;
  const x2 = Math.max(...kids.map((k) => k.x + k.w)) + pad;
  const y2 = Math.max(...kids.map((k) => k.y + k.h)) + pad;
  node.x = Math.round(x1); node.y = Math.round(y1);
  node.w = Math.round(x2 - x1); node.h = Math.round(y2 - y1);
}

function layoutCloudInto(
  byId: Map<string, DNode>,
  built: { node: DNode }[],
  c: Collected,
  boxes: LBox[],
): void {
  const boxById = new Map(boxes.map((b) => [b.id, b]));
  const declared = [...c.declIndex.entries()].sort((a, b) => a[1] - b[1]).map(([k]) => k);
  // a group inside a group is one box of its parent, sized from its own members'
  // grid (innermost first) the way `layoutCloud` sizes a top-level container.
  // Wrapping its members afterwards, as before, left them where nothing had placed
  // them: a subnet frame drawn over its VPC's other services (`tests/frameCover.test.mjs`)
  const PAD = 26, HEAD = 26;
  const depthOf = (id: string): number => { let d = 0; const seen = new Set<string>(); for (let p = c.parentOf.get(id); p && !seen.has(p); p = c.parentOf.get(p)) { seen.add(p); d++; } return d; };
  const nested = new Map<string, { box: LBox; inner: { id: string; x: number; y: number }[] }>();
  for (const g of c.groups.filter((x) => c.parentOf.has(x.id)).sort((a, b) => depthOf(b.id) - depthOf(a.id))) {
    const kids = declared.filter((k) => c.parentOf.get(k) === g.id)
      .map((k) => boxById.get(k) ?? nested.get(k)?.box).filter((b): b is LBox => !!b);
    const inner = gridPack(kids, { originX: 0, originY: 0, gapX: 38, gapY: 34, columns: Math.max(1, Math.ceil(Math.sqrt(Math.max(1, kids.length)))) });
    const w = inner.length ? Math.max(...inner.map((p) => p.x + p.w)) : 140;
    const h = inner.length ? Math.max(...inner.map((p) => p.y + p.h)) : 80;
    nested.set(g.id, { box: { id: g.id, w: Math.max(w + PAD * 2, 180), h: h + PAD * 2 + HEAD }, inner });
  }
  const boxOf = (k: string): LBox | undefined => boxById.get(k) ?? nested.get(k)?.box;
  // containers and loose shapes flow in the order the source declared them,
  // which is what makes the generated code lay out the same way twice
  const items = [...c.declIndex.entries()]
    .sort((a, b) => a[1] - b[1])
    .map(([id]) => id)
    .filter((id) => !c.parentOf.has(id))
    .map((id) => {
      const g = c.groups.find((x) => x.id === id);
      if (g) {
        return {
          id: g.id, label: g.label,
          children: [...c.declIndex.entries()].sort((a, b) => a[1] - b[1])
            .map(([k]) => k).filter((k) => c.parentOf.get(k) === g.id)
            .map((k) => boxOf(k)).filter((b): b is LBox => !!b),
        };
      }
      return boxById.get(id);
    })
    .filter((x): x is NonNullable<typeof x> => !!x);
  void built;
  const out = layoutCloud(items, { originX: 70, originY: 100 });
  for (const g of out.groups) {
    const n = byId.get(g.id);
    if (!n) continue;
    n.x = g.x; n.y = g.y; n.w = g.w; n.h = g.h;
  }
  for (const p of out.nodes) {
    const n = byId.get(p.id);
    if (!n) continue;
    n.x = p.x; n.y = p.y;
  }
  // nested groups, outermost first: the box their parent placed, their members inside it
  for (const g of c.groups.filter((x) => nested.has(x.id)).sort((a, b) => depthOf(a.id) - depthOf(b.id))) {
    const n = byId.get(g.id);
    const at = nested.get(g.id)!;
    if (!n) continue;
    n.w = at.box.w; n.h = at.box.h;
    for (const p of at.inner) {
      const k = byId.get(p.id);
      if (!k) continue;
      k.x = Math.round(n.x + PAD + p.x); k.y = Math.round(n.y + PAD + HEAD + p.y);
    }
  }
}

function layoutSequenceInto(
  doc: Doc,
  byId: Map<string, DNode>,
  built: { node: DNode }[],
  c: Collected,
  edges: { edge: DEdge; a: string; b: string }[],
  _prog: DslProgram,
): void {
  // a head whose caption is drawn under it (a person) needs its lifeline below the caption
  const captionOf = (n: DNode): number => { const b = shapeInset(n.kind, n); return b.y >= n.y + n.h - 0.5 ? b.h : 0; };
  const actors = built.map((b) => ({ id: b.node.id, w: b.node.w, h: b.node.h, caption: captionOf(b.node) }));
  if (!actors.length) return;
  const L = layoutSequence(actors, edges.map((e) => ({ from: e.a, to: e.b })));
  const cx = new Map(L.actors.map((a) => [a.id, a.cx]));
  for (const a of L.actors) {
    const n = byId.get(a.id);
    if (!n) continue;
    n.x = a.x; n.y = a.y;
  }
  // dashed lifelines below each actor
  for (const l of L.lifelines) {
    const id = `${l.id}__life`;
    doc.nodes[id] = {
      id, kind: 'lifeline', x: l.x, y: l.y, w: l.w, h: l.h,
      styleKey: 'lifeline', layer: 'base', locked: true,
      meta: { dslLifelineOf: l.id },
    };
    doc.order.push(id);
  }
  // messages become straight runs between the two lifelines at their own row
  edges.forEach((e, i) => {
    const y = L.messageY[i] ?? (L.messageY[L.messageY.length - 1] ?? 200) + 40;
    const xa = cx.get(e.a);
    const xb = cx.get(e.b);
    if (xa === undefined || xb === undefined) return;
    if (e.a === e.b) {
      const loop: Vec[] = [{ x: xa + 74, y }, { x: xa + 74, y: y + 26 }];
      e.edge.from = { point: { x: xa, y } };
      e.edge.to = { point: { x: xa, y: y + 26 } };
      e.edge.waypoints = loop;
      e.edge.routing = 'orthogonal';
    } else {
      e.edge.from = { point: { x: xa, y } };
      e.edge.to = { point: { x: xb, y } };
    }
    e.edge.labelPos = 0.5;
  });
  // fragments span the messages declared inside them
  const msgGroup = new Map<string, number[]>();
  c.edges.forEach(({ group }, i) => {
    if (!group) return;
    const list = msgGroup.get(group) ?? [];
    list.push(i);
    msgGroup.set(group, list);
  });
  for (const g of c.groups) {
    const n = byId.get(g.id);
    if (!n) continue;
    const rows = msgGroup.get(g.id) ?? [];
    const ys = rows.map((i) => L.messageY[i]).filter((v) => v !== undefined);
    const x1 = Math.min(...L.actors.map((a) => a.x)) - 26;
    const x2 = Math.max(...L.actors.map((a) => a.x + a.w)) + 26;
    n.x = Math.round(x1);
    n.w = Math.round(x2 - x1);
    n.y = Math.round((ys.length ? Math.min(...ys) : 200) - 36);
    n.h = Math.round((ys.length ? Math.max(...ys) - Math.min(...ys) : 60) + 66);
  }
}

/** All the pieces at once: a program in, a document out. */
export const programToDoc = (prog: DslProgram, opts?: BuildOptions): Doc => buildDoc(prog, opts).doc;

/** Sizes used by the generator to decide whether a node was moved by hand. */
export { gridPack };

/**
 * Snap a code document's near-miss alignments (`layout/seat.ts`: siblings
 * and frame edges — not the two ends of a connector, which on the AWS
 * template put a label nearer another line), kept only
 * if the drawing as the canvas routes it (P9) has no more crossings or shared
 * tracks, no more bends and at most 5 % more connector length. Frames grow
 * to the shared edge; they are not moved, so nothing inside them moves.
 */
function alignNearMisses(doc: Doc, pinned: ReadonlySet<string>): void {
  const nodes = Object.values(doc.nodes).filter((n) => !n.hidden);
  const frames = new Set(nodes.filter((n) => n.parent && doc.nodes[n.parent]).map((n) => n.parent!));
  const placed = new Map(nodes.map((n) => [n.id, { id: n.id, x: n.x, y: n.y, w: n.w, h: n.h }]));
  const inp = {
    placed, parent: (id: string) => doc.nodes[id]?.parent, isFrame: (id: string) => frames.has(id),
    pad: 24, head: 26, fixed: (id: string) => pinned.has(id),
  };
  let next = snapCentres(inp);
  if (frames.size) next = snapFrameEdges({ ...inp, placed: next });
  const moved = [...next.values()].filter((p) => {
    const n = doc.nodes[p.id];
    return n.x !== p.x || n.y !== p.y || n.w !== p.w || n.h !== p.h;
  });
  if (!moved.length) return;
  const trial: Doc = { ...doc, nodes: { ...doc.nodes } };
  for (const p of moved) trial.nodes[p.id] = { ...doc.nodes[p.id], x: p.x, y: p.y, w: p.w, h: p.h };
  const a = measureRoutedGeometry(doc), b = measureRoutedGeometry(trial);
  if (b.crossings + b.overlaps > a.crossings + a.overlaps || b.bends > a.bends || b.length > 1.05 * a.length) return;
  for (const p of moved) Object.assign(doc.nodes[p.id], { x: p.x, y: p.y, w: p.w, h: p.h });
}
