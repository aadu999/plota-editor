/**
 * `dialect: figure` — program → document.
 *
 * The generic builder in `build.ts` materialises the shapes and connectors; this
 * module gives them their figure-kit kind, style and metadata, then stacks the
 * page with `layoutFigure`. Keeping it separate is what lets the figure dialect
 * add vocabulary without touching how flowcharts, sequences or ERDs are built.
 */
import type { DNode, Doc, ShapeKind } from '../engine/types';
import type { Attr, GroupStmt, NodeStmt, Stmt } from './ast.ts';
import { attrOf } from './ast.ts';
import { FIG } from '../stencils/figkit.ts';
import type { FigTableModel } from '../stencils/figkit.ts';
import {
  FIGURE_LINK_DOWN, FIGURE_LINK_WORDS, FIGURE_PACK_ROWS, FIGURE_ROW_DEFAULTS,
  FIGURE_STYLE_KEY, FIGURE_WORDS, figureNodeStyle, layoutFigure,
} from './figure.ts';
import type { FigBlock, FigContainer } from './figure.ts';
import { FIG_ACCENTS, FIG_INK } from '../stencils/figkit.ts';

/** `meta.figX` as a string — the kit's own reader, kept local to this module. */
const metaStr = (n: DNode, key: string): string => {
  const v = (n.meta as Record<string, unknown> | undefined)?.[key];
  return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';
};
import type { ArrowHead, DEdge, EdgeStyle, PortSide } from '../engine/types';

/** Kinds whose caption is furniture — never fall back to the declaration id. */
const FURNITURE = new Set<ShapeKind>([
  'figChevron', 'figArrow', 'figTable', 'figFlow', 'figLifeline',
]);

/** `[attr: …]` → the `meta.figX` key the kit reads it back out of. */
const FIG_META: Array<[string, string]> = [
  ['loc', 'figLoc'],
  ['flag', 'figFlag'],
  ['flagtone', 'figFlagTone'],
  ['edge', 'figEdge'],
  ['mintitle', 'figMinTitle'],
  ['dir', 'figDir'],
  ['from', 'figFrom'],
  ['to', 'figTo'],
  ['sep', 'figSep'],
  ['corners', 'figCorners'],
  ['rule', 'figRule'],
  ['line', 'figLine'],
  ['head', 'figHead'],
  ['tail', 'figTail'],
  ['routing', 'figRouting'],
  ['port', 'figPort'],
  ['ports', 'figPort'],
  ['width', 'figWidth'],
  ['waypoints', 'figWaypoints'],
  ['z', 'figZ'],
];

/**
 * A sequence needs one dashed lifeline per actor. They are pure furniture, so
 * the stacker synthesises them the way the banner and the footnote are
 * synthesised — real, selectable nodes, but never written in the source.
 */
function addLifelines(b: FigBlock, doc: Doc, byId: Map<string, DNode>): void {
  const actors = b.children.filter((c) => c.kind === 'figActor');
  if (!actors.length || b.children.some((c) => c.kind === 'figLifeline')) return;
  const line: DNode[] = actors.map((_a, i) => ({
    id: `${b.node.id}__ll${i}`, kind: 'figLifeline',
    x: 0, y: 0, w: 10, h: 10, text: '',
    styleKey: 'figLifeline', layer: b.node.layer ?? 'base',
    parent: b.node.id,
    meta: { figRole: 'lifeline', dslIndex: -1 },
  }));
  // immediately above the panel and below the messages, so a lifeline is
  // never painted over the panel's white fill nor over an arrowhead
  const at = doc.order.indexOf(b.node.id);
  doc.order.splice(at < 0 ? 0 : at + 1, 0, ...line.map((l) => l.id));
  for (const l of line) { doc.nodes[l.id] = l; byId.set(l.id, l); }
  b.children = [...actors, ...line, ...b.children.filter((c) => c.kind !== 'figActor')];
}

/** The figure word a declaration used, if any. */
export const figWordOf = (attrs: Attr[]): string =>
  (attrOf(attrs, 'fig') ?? '').toLowerCase();

/** Kind a figure-dialect declaration resolves to. */
export function figureKind(word: string, fallback: ShapeKind): ShapeKind {
  return FIGURE_WORDS[word] ?? fallback;
}

/**
 * Column widths. Fractions (`0.22 0.44 0.34`) are used as written; a `230px`
 * token is an absolute width — which is how `kit.matrix(widths=[…])` states
 * them — and is converted against the 982 px text column, with whatever is
 * left shared by the columns that gave no width.
 */
const numList = (raw: string | undefined, total = FIG.BODY_W): number[] | undefined => {
  if (!raw) return undefined;
  const toks = raw.split(/[\s,]+/).filter(Boolean);
  if (!toks.length) return undefined;
  if (toks.some((t) => /px$/i.test(t))) {
    const px = toks.map((t) => (/px$/i.test(t) ? Number(t.replace(/px$/i, '')) : NaN));
    const known = px.filter((v) => Number.isFinite(v)).reduce((a, b) => a + b, 0);
    const rest = Math.max(1, total - known);
    const auto = px.filter((v) => !Number.isFinite(v)).length;
    const out = px.map((v) => (Number.isFinite(v) ? v : rest / Math.max(1, auto)) / total);
    return out.every((v) => v > 0) ? out : undefined;
  }
  const v = toks.map(Number).filter((x) => Number.isFinite(x) && x > 0);
  return v.length ? v : undefined;
};

const numAttr = (attrs: Attr[], key: string): number | undefined => {
  const raw = attrOf(attrs, key);
  if (raw === undefined) return undefined;
  const v = Number(raw);
  return Number.isFinite(v) ? v : undefined;
};

/** `A | B | C` → `['A', 'B', 'C']` */
export const splitCells = (s: string): string[] => s.split('|').map((c) => c.trim());

/**
 * A `figTable` model from the declaration's raw `{ … }` block: the first line is
 * the header, every later line a row, cells separated by `|`.
 */
export function tableModelFrom(n: NodeStmt): FigTableModel | undefined {
  const lines = (n.fields ?? []).map((f) => f.raw.trim()).filter(Boolean);
  if (!lines.length) return undefined;
  const header = splitCells(lines[0]);
  const rows = lines.slice(1).map(splitCells);
  const cols = Math.max(header.length, ...rows.map((r) => r.length), 1);
  const colW = numList(attrOf(n.attrs, 'colw'));
  const sum = colW?.reduce((a, b) => a + b, 0) ?? 0;
  return {
    cols,
    colW: colW && colW.length === cols && sum > 0
      ? colW.map((v) => v / sum)
      : Array.from({ length: cols }, () => 1 / cols),
    header: Array.from({ length: cols }, (_, i) => header[i] ?? ''),
    rows: rows.map((r) => Array.from({ length: cols }, (_, i) => r[i] ?? '')),
    keyColumn: attrOf(n.attrs, 'keycolumn') !== 'false',
  };
}

/** Apply the figure kit's kind, style key, style and metadata to one node. */
export function applyFigureNode(stmt: NodeStmt, node: DNode): void {
  const word = figWordOf(stmt.attrs);
  if (word) node.kind = figureKind(word, node.kind);
  // A connector slot is not a shape. It borrows the glyph shape's geometry —
  // `figArrow` in a row, `figChevron` between two stacked blocks — purely so
  // the stacker reserves the same space the document leaves for the arrow,
  // and `materialiseFigureEdges` then turns it into a real bound `DEdge`.
  const isLink = FIGURE_LINK_WORDS.has(word);
  if (isLink) {
    const dir = (attrOf(stmt.attrs, 'dir') ?? 'right').toLowerCase();
    node.kind = FIGURE_LINK_DOWN.has(dir) ? 'figChevron' : 'figArrow';
  }
  const accent = attrOf(stmt.attrs, 'accent');
  const tone = attrOf(stmt.attrs, 'tone');
  node.styleKey = attrOf(stmt.attrs, 'style') ?? FIGURE_STYLE_KEY[word] ?? node.kind;
  const st = figureNodeStyle(node.kind, accent, tone ? { tone } : {});
  if (st) node.style = { ...st, ...(node.style ?? {}) };

  const meta = { ...(node.meta ?? {}) } as Record<string, unknown>;
  const tag = attrOf(stmt.attrs, 'tag');
  const kicker = attrOf(stmt.attrs, 'kicker');
  const badge = attrOf(stmt.attrs, 'badge');
  const num = attrOf(stmt.attrs, 'num');
  if (tag) meta.figTag = tag;
  if (kicker) meta.figKicker = kicker;
  if (badge) { meta.figBadge = badge; delete node.badge; }
  if (num) meta.figNum = num;
  if (accent) meta.figAccent = accent;
  if (word) meta.figWord = word;
  if (isLink) meta.figLink = '1';
  if (tone) meta.figTone = tone;
  // the figure-kit metadata every primitive reads out of `nodeContext`
  for (const [attr, key] of FIG_META) {
    const v = attrOf(stmt.attrs, attr);
    if (v !== undefined && v !== '') meta[key] = v;
  }
  // `case` is Figure 29's variant of the phase card: an accent edge, a word
  // badge and a shorter title block
  if (word === 'case') {
    if (meta.figEdge === undefined) meta.figEdge = '4';
    if (meta.figMinTitle === undefined) meta.figMinTitle = '32';
  }
  if (node.kind === 'figTable') {
    const m = tableModelFrom(stmt);
    if (m) meta.figTable = m;
    node.body = undefined;
  }
  node.meta = meta;
  // a callout heading is set in small caps by the document
  if (node.kind === 'figCallout' && node.text) node.text = node.text.toUpperCase();
  // pure furniture: a derived label (the declaration's own id) would print
  if (!stmt.label && FURNITURE.has(node.kind)) node.text = '';
}

/** Apply the container kind / style to a `plane`, `row` or `lane` group. */
export function applyFigureGroup(stmt: GroupStmt, node: DNode): FigContainer {
  const container = (attrOf(stmt.attrs, 'container') ?? 'row') as FigContainer;
  const accent = attrOf(stmt.attrs, 'accent');
  if (container === 'plane') {
    node.kind = 'figPlane';
    node.styleKey = 'figPlane';
  } else if (container === 'lane') {
    node.kind = 'figLaneHead';
    node.styleKey = 'figLaneHead';
  } else if (container === 'flow' || container === 'panel'
    || container === 'lanes' || container === 'sequence') {
    // all four of the document's rounded-panel compositions are the same
    // white 14 px panel; only the way they lay their children out differs
    node.kind = 'figFlow';
    node.styleKey = 'figFlow';
    node.text = '';
  } else {
    node.kind = 'group';
    node.styleKey = 'figRow';
    node.style = { ...(node.style ?? {}), fill: 'none', stroke: 'none' };
    node.text = '';
  }
  const st = figureNodeStyle(node.kind, accent);
  if (st) node.style = { ...st, ...(node.style ?? {}) };

  // A container's label is upper-cased by its theme style, which is right for
  // most planes and wrong wherever the document keeps a proper name's casing
  // ("Plota — Data Transfer Module", "MobG → Cloud"). `textcase:` opts out.
  const tcase = attrOf(stmt.attrs, 'textcase');
  if (tcase === 'none' || tcase === 'upper' || tcase === 'lower' || tcase === 'title') {
    node.style = { ...(node.style ?? {}), textCase: tcase };
  }
  // A lane header's second line — `lane { … }` had no way to reach `body`.
  const sub = attrOf(stmt.attrs, 'sub');
  if (sub !== undefined) node.body = sub;
  const meta = { ...(node.meta ?? {}) } as Record<string, unknown>;
  meta.figContainer = container;
  const gword = attrOf(stmt.attrs, 'figword');
  if (gword) meta.figWord = gword;
  const tag = attrOf(stmt.attrs, 'tag');
  if (tag) meta.figTag = tag;
  if (accent) meta.figAccent = accent;
  node.meta = meta;
  node.style = { ...(node.style ?? {}), align: 'left', valign: 'top' };
  return container;
}

export interface FigureBuildInput {
  doc: Doc;
  byId: Map<string, DNode>;
  /** top-level statements in declaration order */
  body: Stmt[];
  /** DSL id → child ids, in declaration order */
  childrenOf: Map<string, string[]>;
  kicker?: string;
  badge?: string;
  note?: string;
}

/**
 * Stack the page and synthesise the two pieces of chrome the document always
 * has — the banner and the footnote — as real, editable nodes rather than
 * exporter-only decoration.
 */
export function layoutFigureDoc(input: FigureBuildInput): void {
  const { doc, byId, childrenOf } = input;
  const blocks: FigBlock[] = [];

  const hasBanner = [...byId.values()].some((n) => n.kind === 'figBanner');
  if (!hasBanner) {
    const banner: DNode = {
      id: '__banner', kind: 'figBanner',
      x: 0, y: 0, w: FIG.PAGE_W, h: FIG.BANNER_H,
      text: doc.title ?? '',
      styleKey: 'figBanner', layer: 'base',
      meta: {
        figWord: 'banner', dslIndex: -1,
        ...(input.kicker ? { figKicker: input.kicker } : {}),
        ...(input.badge ? { figBadge: input.badge } : {}),
      },
    };
    doc.nodes[banner.id] = banner;
    doc.order.unshift(banner.id);
    byId.set(banner.id, banner);
    blocks.push({ node: banner, children: [], kind: 'leaf' });
  }

  /**
   * One container statement → a `FigBlock`. A `lanes { lane { … } … }` stack
   * nests, so a group whose children are themselves groups keeps them as
   * nested blocks rather than flattening them into child nodes.
   */
  const blockOf = (s: Stmt & { type: 'group' }): FigBlock | null => {
    const n = byId.get(s.id);
    if (!n) return null;
    const container = (n.meta as Record<string, unknown> | undefined)?.figContainer;
    const word = String((n.meta as Record<string, unknown> | undefined)?.figWord ?? '');
    const kind: FigBlock['kind'] = typeof container === 'string'
      ? (container as FigContainer) : 'row';
    const kids = (childrenOf.get(s.id) ?? [])
      .map((k) => byId.get(k)).filter((k): k is DNode => !!k);
    const nested = s.children
      .filter((c): c is Stmt & { type: 'group' } => c.type === 'group')
      .map(blockOf).filter((b): b is FigBlock => !!b);
    const defaults = FIGURE_ROW_DEFAULTS[word] ?? {};
    const cols = numAttr(s.attrs, 'cols') ?? defaults.cols;
    const gap = numAttr(s.attrs, 'gap') ?? defaults.gap;
    const colW = numList(attrOf(s.attrs, 'colw'));
    const pack = attrOf(s.attrs, 'pack') !== undefined
      ? attrOf(s.attrs, 'pack') !== 'false'
      : FIGURE_PACK_ROWS.has(word);
    return {
      node: n,
      children: kids.filter((k) => !nested.some((b) => b.node.id === k.id)),
      ...(nested.length ? { blocks: nested } : {}),
      kind,
      ...(cols !== undefined ? { cols: Math.max(1, Math.round(cols)) } : {}),
      ...(colW ? { colW } : {}),
      ...(gap !== undefined ? { gap } : {}),
      ...(pack ? { pack: true } : {}),
      ...(numAttr(s.attrs, 'headw') !== undefined ? { headW: numAttr(s.attrs, 'headw') } : {}),
      ...(numAttr(s.attrs, 'msgh') !== undefined ? { msgH: numAttr(s.attrs, 'msgh') } : {}),
      ...(numAttr(s.attrs, 'gapbefore') !== undefined
        ? { gapBefore: numAttr(s.attrs, 'gapbefore') } : {}),
    };
  };

  const gapOf = (attrs: Attr[]): { gapBefore?: number } => {
    const g = numAttr(attrs, 'gap');
    return g !== undefined ? { gapBefore: g } : {};
  };

  const walk = (list: Stmt[]): void => {
    for (const s of list) {
      if (s.type === 'node') {
        const n = byId.get(s.id);
        if (n && !n.parent) blocks.push({ node: n, children: [], kind: 'leaf', ...gapOf(s.attrs) });
      } else if (s.type === 'group') {
        const b = blockOf(s);
        if (b) blocks.push(b);
      }
    }
  };
  walk(input.body);
  for (const b of blocks) if (b.kind === 'sequence') addLifelines(b, doc, byId);

  const hasNote = [...byId.values()].some((n) => n.kind === 'figNote');
  if (!hasNote && input.note) {
    const note: DNode = {
      id: '__note', kind: 'figNote',
      x: FIG.GUTTER, y: 0, w: FIG.BODY_W, h: 30,
      text: input.note, styleKey: 'figNote', layer: 'base',
      meta: { figWord: 'note', dslIndex: 9999 },
    };
    doc.nodes[note.id] = note;
    doc.order.push(note.id);
    byId.set(note.id, note);
    blocks.push({ node: note, children: [], kind: 'leaf' });
  }

  const h = layoutFigure(blocks, FIG.PAGE_W);
  // the stacker has reserved every arrow's slot — now make them real
  materialiseFigureEdges(doc, byId, blocks);
  doc.width = FIG.PAGE_W;
  doc.height = h;
  doc.banner = false;
  doc.note = '';
  doc.exportOptions = { ...(doc.exportOptions ?? {}), includeHeader: false, includeFooter: false } as Doc['exportOptions'];
}

// ───────────────────────────────────────────── real connectors
/**
 * Turn the connector slots the stacker reserved into real `DEdge`s.
 *
 * The document draws its arrows as glyphs — `→` / `↔` between two state pills,
 * `▼` between two stacked blocks — so the rebuild used to emit a positioned
 * *shape* for each one. A shape is not a connector: it cannot be re-routed, it
 * does not follow the boxes it joins and it never appears in the connector
 * tooling. A `connector` slot keeps the glyph's geometry (that is the whole
 * point of laying it out first) and is then replaced by an edge **bound to the
 * shapes on either side of it**, so dragging either one re-routes the arrow.
 */

const LINK_INK = FIG_INK.chevron;

type Side = PortSide;

const linkOf = (n: DNode): boolean => metaStr(n, 'figLink') === '1';

const headAttr = (raw: string, fallback: ArrowHead): ArrowHead =>
  (raw ? (raw as ArrowHead) : fallback);

/** One connector slot → one bound edge. Returns null when it has no neighbours. */
function edgeForSlot(slot: DNode, before: DNode | undefined, after: DNode | undefined): DEdge | null {
  const dir = (metaStr(slot, 'figDir') || (slot.kind === 'figChevron' ? 'down' : 'right')).toLowerCase();
  const down = FIGURE_LINK_DOWN.has(dir);
  const rev = dir === 'left' || dir === 'up';
  const a = rev ? after : before;
  const b = rev ? before : after;
  if (!a || !b) return null;
  const aPort: Side = down ? (rev ? 'n' : 's') : (rev ? 'w' : 'e');
  const bPort: Side = down ? (rev ? 's' : 'n') : (rev ? 'e' : 'w');
  const both = dir === 'both';
  const style: EdgeStyle = {
    stroke: slot.style?.stroke ?? LINK_INK,
    strokeWidth: Number(metaStr(slot, 'figWidth')) || (down ? 1.6 : 1.5),
    end: headAttr(metaStr(slot, 'figHead'), down ? 'triangle' : 'arrow'),
    start: both ? headAttr(metaStr(slot, 'figTail'), 'arrow') : 'none',
  };
  const routing = (metaStr(slot, 'figRouting') || 'straight') as DEdge['routing'];
  const wp = parsePoints(metaStr(slot, 'figWaypoints'));
  return {
    id: `e_${slot.id}`,
    from: { node: a.id, port: aPort },
    to: { node: b.id, port: bPort },
    routing,
    ...(wp.length ? { waypoints: wp } : {}),
    ...(slot.text ? { label: slot.text } : {}),
    styleKey: 'figLink',
    style,
    layer: slot.layer ?? 'base',
    // the document's arrows sit on top of the white panel they cross
    z: Number(metaStr(slot, 'figZ')) || 1,
    meta: {
      dsl: true, figSlot: dir, figSlotAfter: before?.id ?? '',
      figWord: metaStr(slot, 'figWord') || 'connector',
      figSlotId: slot.id,
      ...(slot.parent ? { figSlotParent: slot.parent } : {}),
      ...(typeof slot.meta?.dslIndex === 'number' ? { dslIndex: slot.meta.dslIndex } : {}),
    },
  };
}

const parsePoints = (raw: string): Array<{ x: number; y: number }> => {
  if (!raw) return [];
  return raw.split(/\s+/).map((tok) => {
    const [x, y] = tok.split(',').map(Number);
    return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
  }).filter((p): p is { x: number; y: number } => !!p);
};

/** Drop a node from the document entirely — it was scaffolding, not content. */
function removeNode(doc: Doc, byId: Map<string, DNode>, id: string): void {
  delete doc.nodes[id];
  const at = doc.order.indexOf(id);
  if (at >= 0) doc.order.splice(at, 1);
  byId.delete(id);
}

/** Every sibling list a connector slot can appear in. */
function siblingLists(blocks: FigBlock[]): DNode[][] {
  const out: DNode[][] = [blocks.map((b) => b.node)];
  const walk = (list: FigBlock[]): void => {
    for (const b of list) {
      if (b.children.length) out.push(b.children);
      if (b.blocks) walk(b.blocks);
    }
  };
  walk(blocks);
  return out;
}

export function materialiseFigureEdges(doc: Doc, byId: Map<string, DNode>, blocks: FigBlock[]): void {
  const dead: string[] = [];
  for (const list of siblingLists(blocks)) {
    for (let i = 0; i < list.length; i++) {
      const slot = list[i];
      if (!linkOf(slot)) continue;
      const e = edgeForSlot(slot, list[i - 1], list[i + 1]);
      if (!e) continue;
      doc.edges[e.id] = e;
      dead.push(slot.id);
    }
  }
  for (const id of dead) removeNode(doc, byId, id);
  for (const b of blocks) if (b.kind === 'sequence') sequenceEdges(doc, b);
}

/**
 * Sequence messages, bound to the lifelines.
 *
 * A message is a connector between two lifelines, so that is what it becomes:
 * `routing: 'straight'` with the row's y in the waypoints, which is the one
 * shape `routeEdge` reads x from the attached node and y from the waypoint —
 * exactly right for a lifeline, whose port sits in the middle of a very tall
 * shape. Dragging a lifeline slides its end of every message with it.
 *
 * The caption and its number chip stay on the `figMsg` node: an edge label is
 * drawn as a single centred line by `canvas/EdgeView` and as a wrapped chip
 * with a background plate by `io/exportSvg`, and neither is the document's
 * two-line centred caption with a navy numeral pill in front of it. Moving the
 * caption onto the edge would break canvas/export parity *and* the page. So the
 * node keeps the text and gives up the rule and the arrowhead (`line: edge`),
 * which the connector now owns.
 */
function sequenceEdges(doc: Doc, b: FigBlock): void {
  const lifelines = b.children.filter((c) => c.kind === 'figLifeline');
  const msgs = b.children.filter((c) => c.kind === 'figMsg');
  if (!lifelines.length) return;
  msgs.forEach((m, i) => {
    const from = Math.max(0, Math.min(lifelines.length - 1, Number(metaStr(m, 'figFrom')) || 0));
    const to = Math.max(0, Math.min(lifelines.length - 1, Number(metaStr(m, 'figTo')) || 0));
    const a = lifelines[from];
    const z = lifelines[to];
    if (!a || !z) return;
    const self = from === to;
    const mirror = metaStr(m, 'figSelf') === 'left';
    const y = m.y + m.h / 2;
    const ink = m.style?.stroke ?? FIG_ACCENTS.blue.ink;
    const waypoints = self
      ? [
        { x: 0, y: m.y + 13 },
        { x: mirror ? m.x : m.x + m.w, y: m.y + 13 },
        { x: mirror ? m.x : m.x + m.w, y: m.y + m.h - 13 },
        { x: 0, y: m.y + m.h - 13 },
      ]
      : [{ x: 0, y }, { x: 0, y }];
    const e: DEdge = {
      id: `e_${m.id}`,
      from: { node: a.id, port: self ? 'e' : (to >= from ? 'e' : 'w') },
      to: { node: z.id, port: self ? 'e' : (to >= from ? 'w' : 'e') },
      routing: 'straight',
      waypoints,
      styleKey: 'figMsgLink',
      style: { stroke: ink, strokeWidth: 2, end: 'triangle', start: 'none' },
      layer: b.node.layer ?? 'base',
      z: 1,
      meta: {
        dsl: true, figMsg: m.id, figSeq: i + 1,
        figSelf: self ? (mirror ? 'left' : 'right') : '',
      },
    };
    doc.edges[e.id] = e;
    m.meta = { ...(m.meta ?? {}), figLine: 'edge' };
  });
}
