/**
 * Document → DSL.
 *
 * Two generators share one emitter:
 *
 *   `docToCode(doc)`      canonical source — one shape per line, containers
 *                         nested, connectors after the shapes they join.
 *   `regenerate(doc,src)` a *line splice* over source the user already wrote:
 *                         statements the document still agrees with are left
 *                         byte-for-byte alone, changed ones are rewritten in
 *                         place, deleted ones are removed and anything new is
 *                         appended. Comments, blank lines, the author's own
 *                         ordering and even lines the parser could not read
 *                         all survive.
 *
 * Positions are normally implicit — the layout decides them. A node that has
 * been dragged away from where the layout would have put it gets an explicit
 * `[at: x y]`, and keeps it from then on, so the round trip is stable.
 */
import type { DEdge, DNode, Doc, ShapeKind } from '../engine/types';
import type { DslMode } from './vocab.ts';
import { COLOR_WORDS, SHAPE_WORD } from './vocab.ts';
import { baseKind, buildDoc, humanise } from './build.ts';
import { parse } from './parse.ts';
import { slugify } from './ast.ts';
import type { EdgeStmt, GroupStmt, NodeStmt, Stmt } from './ast.ts';

export interface GenerateOptions {
  mode?: DslMode;
  /**
   *  auto   — pin only shapes that sit somewhere the layout would not put them
   *  never  — never write `at:`
   *  always — write `at:` on everything (a faithful snapshot)
   */
  positions?: 'auto' | 'never' | 'always';
  /** emit the `title:` / `mode:` header (default true) */
  header?: boolean;
}

const CONTAINER_KINDS = new Set<ShapeKind>([
  'group', 'lane', 'plane', 'fragment', 'figPlane', 'figLaneHead', 'figFlow',
]);

/** Nodes the figure dialect synthesises from directives, never from a line. */
const SYNTHETIC = new Set(['__banner', '__note']);

const isFigureDoc = (doc: Doc): boolean => doc.meta?.dslDialect === 'figure';

const metaWord = (n: DNode, key: string): string => {
  const v = (n.meta as Record<string, unknown> | undefined)?.[key];
  return typeof v === 'string' ? v : '';
};

const isContainer = (n: DNode): boolean =>
  CONTAINER_KINDS.has(n.kind) || n.meta?.dslGroup === true;

const isHelper = (n: DNode): boolean =>
  n.kind === 'lifeline' || typeof n.meta?.dslLifelineOf === 'string' || SYNTHETIC.has(n.id)
  // a sequence's dashed lifelines are synthesised from its actors, never written
  || n.meta?.figRole === 'lifeline';

/** Guess the mode of a document that did not come from the DSL. */
export function inferDocMode(doc: Doc): DslMode {
  const declared = doc.meta?.dslMode;
  if (typeof declared === 'string' && ['flowchart', 'sequence', 'erd', 'cloud'].includes(declared)) {
    return declared as DslMode;
  }
  const kinds = Object.values(doc.nodes).map((n) => n.kind);
  if (kinds.some((k) => k === 'lifeline')) return 'sequence';
  if (kinds.some((k) => k === 'erdEntity' || k === 'erdWeakEntity')) return 'erd';
  const icons = Object.values(doc.nodes).filter((n) => n.image).length;
  if (icons >= 2 || (icons >= 1 && kinds.includes('group'))) return 'cloud';
  return 'flowchart';
}

// ───────────────────────────────────────────── identifiers
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Stable DSL identifier for every node, unique within the document. */
export function identsFor(doc: Doc): Map<string, string> {
  const out = new Map<string, string>();
  const used = new Set<string>();
  const take = (want: string): string => {
    let id = IDENT.test(want) ? want : slugify(want);
    if (!IDENT.test(id)) id = 'n';
    let k = id;
    let i = 2;
    while (used.has(k)) k = `${id}_${i++}`;
    used.add(k);
    return k;
  };
  const claim = (n: DNode): void => {
    if (out.has(n.id) || isHelper(n)) return;
    // a hand-written id is the best name; a machine-minted one (`n_ai3f2`,
    // `ico_9xk`) says nothing, so the label is slugified instead
    const minted = /^(n|e|g|ico|img|doc|grp)_([a-z0-9]{4,}|\d+)$/i.test(n.id);
    const want = typeof n.meta?.dsl === 'string' ? n.meta.dsl
      : (!minted && IDENT.test(n.id)) ? n.id
        : (n.text || n.id);
    out.set(n.id, take(want));
  };
  for (const id of doc.order) { const n = doc.nodes[id]; if (n) claim(n); }
  for (const n of Object.values(doc.nodes)) claim(n);
  return out;
}

const quote = (s: string): string => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

const needsQuote = (s: string): boolean =>
  s === '' || s !== s.trim() || /[[\]{}:,"'#><]/.test(s) || s.includes('//');

const attrValue = (v: string): string => (needsQuote(v) || v.includes(' ') ? quote(v) : v);

const colourWord = (hex: string): string => {
  const found = Object.entries(COLOR_WORDS).find(([, v]) => v.toLowerCase() === hex.toLowerCase());
  return found ? found[0] : hex;
};

// ───────────────────────────────────────────── one shape line
interface EmitCtx {
  doc: Doc;
  mode: DslMode;
  /** the A9 figure dialect is on — emit its words instead of `shape:` */
  fig?: boolean;
  ident: Map<string, string>;
  pinned: Set<string>;
  /**
   * DSL ids whose source line spelled the label out even though it could be
   * derived from the id. The canonical printer drops those; the preserving
   * one keeps them, so regenerating an untouched file is a no-op.
   */
  explicitLabels?: Set<string>;
}

/** The record body of an entity/class node, one line per attribute. */
function recordLines(n: DNode): string[] {
  if (n.kind !== 'erdEntity' && n.kind !== 'erdWeakEntity' && n.kind !== 'umlClass') return [];
  return String(n.body ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
}

/**
 * `[accent: …, tag: …]` — the attributes the figure dialect owns.
 *
 * Everything the stacker derives (a cell's corners and separators, a message's
 * direction and number, a lane's rule) is deliberately *not* emitted: it is
 * solved again from the container on the way back in, and printing it would
 * make the round trip depend on the layout instead of on the source.
 */
const FIG_ATTR_META: Array<[string, string]> = [
  ['tag', 'figTag'],
  ['num', 'figNum'],
  ['tone', 'figTone'],
  ['loc', 'figLoc'],
  ['flag', 'figFlag'],
  ['flagtone', 'figFlagTone'],
  ['edge', 'figEdge'],
  ['mintitle', 'figMinTitle'],
  ['from', 'figFrom'],
  ['to', 'figTo'],
  ['kicker', 'figKicker'],
  ['badge', 'figBadge'],
];

function figureAttrs(n: DNode): string[] {
  const attrs: string[] = [];
  const accent = metaWord(n, 'figAccent');
  const word = metaWord(n, 'figWord');
  if (accent) attrs.push(`accent: ${accent}`);
  for (const [attr, key] of FIG_ATTR_META) {
    // `case` implies its own edge and title floor — do not print them back
    if (word === 'case' && (attr === 'edge' || attr === 'mintitle')) continue;
    const v = metaWord(n, key);
    if (v) attrs.push(`${attr}: ${attrValue(v)}`);
  }
  // a glyph arrow's direction is the author's, not the stacker's
  if (n.kind === 'figArrow' && metaWord(n, 'figDir')) {
    attrs.push(`dir: ${metaWord(n, 'figDir')}`);
  }
  if (n.body) attrs.push(`body: ${attrValue(n.body)}`);
  return attrs;
}

function nodeAttrs(ctx: EmitCtx, n: DNode): string[] {
  if (ctx.fig) return figureAttrs(n);
  const attrs: string[] = [];
  const label = n.text ?? '';
  const iconWord = typeof n.meta?.iconWord === 'string' ? n.meta.iconWord : undefined;
  const fields = recordLines(n);
  const container = isContainer(n);
  const want = container
    ? (ctx.mode === 'sequence' ? 'fragment' : 'group')
    : baseKind(ctx.mode, { label, hasFields: fields.length > 0, hasIcon: !!iconWord });
  if (iconWord) attrs.push(`icon: ${attrValue(iconWord)}`);
  if (n.kind !== want) attrs.push(`shape: ${SHAPE_WORD[n.kind] ?? n.kind}`);
  if (n.styleKey && n.styleKey !== n.kind) attrs.push(`style: ${n.styleKey}`);
  if (n.badge) attrs.push(`badge: ${attrValue(n.badge)}`);
  // `dslAutoHue` marks a container tint this builder chose, not one the author
  // wrote. Emitting it would make a default permanent on the first round-trip.
  if (n.style?.stroke && !n.meta?.dslAutoHue) attrs.push(`color: ${colourWord(n.style.stroke)}`);
  // `none` is emitted too: an explicit transparent fill is an authored choice
  // and dropping it turned a see-through shape opaque on the next round trip
  if (n.style?.fill) attrs.push(`background: ${colourWord(n.style.fill)}`);
  if (n.style?.fillOpacity !== undefined && n.style.fillOpacity < 1) {
    attrs.push(`opacity: ${Math.round(n.style.fillOpacity * 100)}%`);
  }
  if (!fields.length && n.body) attrs.push(`body: ${attrValue(n.body)}`);
  if (ctx.pinned.has(n.id)) attrs.push(`at: ${Math.round(n.x)} ${Math.round(n.y)}`);
  return attrs;
}

const wantsLabel = (ctx: EmitCtx, id: string, label: string): boolean =>
  !!label && (label !== humanise(id) || !!ctx.explicitLabels?.has(id));

function emitNode(ctx: EmitCtx, n: DNode, indent: string): string[] {
  const id = ctx.ident.get(n.id) ?? n.id;
  const label = n.text ?? '';
  const word = ctx.fig ? metaWord(n, 'figWord') : '';
  const parts = word ? [word, id] : [id];
  if (wantsLabel(ctx, id, label)) parts.push(quote(label));
  const attrs = nodeAttrs(ctx, n);
  if (attrs.length) parts.push(`[${attrs.join(', ')}]`);
  const fields = recordLines(n);
  if (!fields.length) return [`${indent}${parts.join(' ')}`];
  return [
    `${indent}${parts.join(' ')} {`,
    ...fields.map((f) => `${indent}  ${f}`),
    `${indent}}`,
  ];
}

function groupHeader(ctx: EmitCtx, n: DNode, indent: string): string {
  const id = ctx.ident.get(n.id) ?? n.id;
  const label = n.text ?? '';
  const container = ctx.fig ? metaWord(n, 'figContainer') : '';
  // the word the source used — `phases`, `keys`, `flow` — is what carries the
  // container's column count, gap and packing, so it is what gets printed back
  const word = ctx.fig ? metaWord(n, 'figWord') : '';
  const parts = [
    word || (container === 'plane' ? 'plane' : container === 'lane' ? 'lane'
      : container ? 'row' : 'group'),
    id,
  ];
  if (label && (container !== 'row')) parts.push(quote(label));
  else if (!container && wantsLabel(ctx, id, label)) parts.push(quote(label));
  const attrs = nodeAttrs(ctx, n);
  if (attrs.length) parts.push(`[${attrs.join(', ')}]`);
  return `${indent}${parts.join(' ')} {`;
}

function emitGroup(ctx: EmitCtx, n: DNode, children: DNode[], indent: string, childrenOf?: Map<string, DNode[]>): string[] {
  return [
    groupHeader(ctx, n, indent),
    ...emitRun(ctx, children, `${indent}  `, childrenOf),
    `${indent}}`,
  ];
}

// ───────────────────────────────────────────── connector slots
/**
 * A figure connector written as a `connector` slot has no shape to write back:
 * the stacker reserved its space, the builder turned it into a bound `DEdge`
 * and dropped the placeholder. The edge remembers which sibling it followed,
 * so the round trip puts the line back exactly where the author wrote it.
 */
const slotAfter = (e: DEdge): string =>
  (typeof e.meta?.figSlotAfter === 'string' ? e.meta.figSlotAfter : '');

export const isSlotEdge = (e: DEdge): boolean => typeof e.meta?.figSlotId === 'string';
/** A connector the builder synthesised, never written in the source. */
export const isSynthEdge = (e: DEdge): boolean => typeof e.meta?.figMsg === 'string';

function slotLine(_ctx: EmitCtx, e: DEdge, indent: string): string {
  const id = typeof e.meta?.figSlotId === 'string' ? e.meta.figSlotId : e.id;
  const word = typeof e.meta?.figWord === 'string' ? e.meta.figWord : 'connector';
  const attrs: string[] = [`dir: ${typeof e.meta?.figSlot === 'string' ? e.meta.figSlot : 'right'}`];
  if (e.label) attrs.push(`label: ${attrValue(e.label)}`);
  return `${indent}${word} ${id} [${attrs.join(', ')}]`;
}

/** A run of siblings, with any connector slot written back between them. */
function emitRun(ctx: EmitCtx, list: DNode[], indent: string, childrenOf?: Map<string, DNode[]>): string[] {
  const out: string[] = [];
  const slots = Object.values(ctx.doc.edges).filter(isSlotEdge);
  for (const c of list) {
    if (isContainer(c) || c.meta?.dslGroup === true) {
      out.push(...emitGroup(ctx, c, sortDecl(childrenOf?.get(c.id) ?? []), indent, childrenOf));
    } else {
      out.push(...emitNode(ctx, c, indent));
    }
    for (const e of slots) if (slotAfter(e) === c.id) out.push(slotLine(ctx, e, indent));
  }
  return out;
}

// ───────────────────────────────────────────── connectors
const HEAD_TO_OP: Record<string, string> = {
  'crowMany|crowOne': '>',
  'crowOne|crowMany': '<',
  'crowMany|crowMany': '<>',
  'crowOne|crowOne': '-',
  'crowZeroOne|crowZeroOne': '--',
  'crowZeroMany|crowOne': '>',
  'crowOne|crowZeroMany': '<',
};

export function edgeOpOf(e: DEdge, mode: DslMode): string {
  const declared = e.meta?.dslOp;
  if (typeof declared === 'string' && ['>', '<', '<>', '-', '--'].includes(declared)) {
    // a `<` was normalised to a forward connector at build time, so it is
    // written back forward; ERD keeps `<` because there it is a cardinality
    return declared === '<' && mode !== 'erd' ? '>' : declared;
  }
  if (mode === 'erd') {
    const key = `${e.style?.start ?? 'crowOne'}|${e.style?.end ?? 'crowMany'}`;
    return HEAD_TO_OP[key] ?? '>';
  }
  const start = e.style?.start ?? 'none';
  const end = e.style?.end ?? 'arrow';
  if (start !== 'none' && end !== 'none') return '<>';
  if (start === 'none' && end === 'none') return e.style?.strokeStyle === 'dashed' ? '--' : '-';
  return '>';
}

const round2 = (v: number): number => Math.round(v * 100) / 100;

function edgeLine(ctx: EmitCtx, e: DEdge, a: string, b: string): string {
  const op = edgeOpOf(e, ctx.mode);
  const attrs: string[] = [];
  const defaultKey = ctx.mode === 'sequence' ? 'message' : 'default';
  if (e.styleKey && e.styleKey !== defaultKey) attrs.push(`style: ${e.styleKey}`);
  if (e.style?.strokeStyle === 'dashed' && op !== '--') attrs.push('dashed');
  if (e.style?.stroke && !e.styleKey) attrs.push(`color: ${colourWord(e.style.stroke)}`);
  // a hand-routed connector states its faces, its route and the points it
  // passes through, so the source rebuilds the same path rather than letting
  // the router pick a new one
  // …except a soft port: the layout chose it (the tidy pass, or a decision's
  // vertex assignment) and will choose it again, and writing it down would
  // harden it into a statement
  const stated = (end: DEdge['from']): string | undefined =>
    (end.soft ? undefined : end.port);
  const pf = stated(e.from), pt = stated(e.to);
  if (pf || pt) attrs.push(`ports: ${pf ?? '-'} ${pt ?? '-'}`);
  const defRouting = ctx.mode === 'sequence' ? 'straight' : 'orthogonal';
  if (e.routing && e.routing !== defRouting) attrs.push(`routing: ${e.routing}`);
  if (e.waypoints?.length) {
    attrs.push(`waypoints: ${quote(e.waypoints.map((p) => `${round2(p.x)},${round2(p.y)}`).join(' '))}`);
  }
  if (e.z) attrs.push(`z: ${e.z}`);
  if (typeof e.labelPos === 'number' && e.labelPos !== 0.5) {
    attrs.push(`labelpos: ${round2(e.labelPos)}`);
  }
  let line = `${a} ${op} ${b}`;
  if (e.label) line += `: ${needsQuote(e.label) ? quote(e.label) : e.label}`;
  if (attrs.length) line += ` [${attrs.join(', ')}]`;
  return line;
}

function endNames(ctx: EmitCtx, e: DEdge): [string, string] | null {
  const a = e.from.node ? ctx.ident.get(e.from.node) : undefined;
  const b = e.to.node ? ctx.ident.get(e.to.node) : undefined;
  if (a && b) {
    const fa = typeof e.meta?.fromField === 'string' ? `.${e.meta.fromField}` : '';
    const fb = typeof e.meta?.toField === 'string' ? `.${e.meta.toField}` : '';
    return [a + fa, b + fb];
  }
  // sequence messages attach to free points on the lifelines, so their
  // endpoints live in meta
  const ma = typeof e.meta?.dslFrom === 'string' ? e.meta.dslFrom : undefined;
  const mb = typeof e.meta?.dslTo === 'string' ? e.meta.dslTo : undefined;
  return ma && mb ? [ma, mb] : null;
}

function emitEdge(ctx: EmitCtx, e: DEdge): string | null {
  // connector slots are written back in place; message connectors are
  // synthesised from the `msg` lines and must not be printed twice
  if (isSlotEdge(e) || isSynthEdge(e)) return null;
  const ends = endNames(ctx, e);
  return ends ? edgeLine(ctx, e, ends[0], ends[1]) : null;
}

/**
 * Shapes in the order the source declared them.
 *
 * `doc.order` is *paint* order — containers have to sit behind their children —
 * so it is the wrong order to write code in. Everything the DSL built carries
 * its declaration index; shapes added on the canvas have none and are written
 * last, in paint order.
 */
function declarationOrder(doc: Doc): DNode[] {
  const shapes = doc.order.map((id) => doc.nodes[id]).filter((n): n is DNode => !!n && !isHelper(n));
  return sortDecl(shapes);
}

function sortDecl(list: DNode[]): DNode[] {
  const idx = (n: DNode): number =>
    typeof n.meta?.dslIndex === 'number' ? n.meta.dslIndex : Number.POSITIVE_INFINITY;
  return list.map((n, i) => ({ n, i })).sort((a, b) => (idx(a.n) - idx(b.n)) || (a.i - b.i)).map((x) => x.n);
}

// ───────────────────────────────────────────── canonical generator
function emitAll(doc: Doc, mode: DslMode, pinned: Set<string>, header: boolean): string {
  const ident = identsFor(doc);
  const ctx: EmitCtx = { doc, mode, ident, pinned, ...(isFigureDoc(doc) ? { fig: true } : {}) };
  const out: string[] = [];
  if (header) {
    if (doc.title) out.push(`title: ${doc.title}`);
    if (ctx.fig) {
      out.push('mode: figure');
      const banner = doc.nodes.__banner;
      const kicker = banner ? metaWord(banner, 'figKicker') : (doc.kicker ?? '');
      const badge = banner ? metaWord(banner, 'figBadge') : (doc.badge ?? '');
      const note = doc.nodes.__note?.text ?? doc.note ?? '';
      if (kicker) out.push(`kicker: ${kicker}`);
      if (badge) out.push(`badge: ${badge}`);
      if (note) out.push(`note: ${note}`);
      out.push('');
      return emitBody(ctx, out);
    }
    out.push(`mode: ${mode}`);
    if (doc.meta?.dslDirection === 'right') out.push('direction: right');
    // `layout: tidy` is part of what places the shapes, so a re-print without
    // it would pin every one of them
    if (doc.meta?.dslLayout === 'tidy') out.push('layout: tidy');
    out.push('');
  }
  const shapes = declarationOrder(doc);
  const childrenOf = new Map<string, DNode[]>();
  for (const n of shapes) {
    if (!n.parent) continue;
    const list = childrenOf.get(n.parent) ?? [];
    list.push(n);
    childrenOf.set(n.parent, list);
  }
  const slots0 = Object.values(doc.edges).filter(isSlotEdge);
  for (const n of shapes) {
    if (n.parent) continue;
    if (isContainer(n)) out.push(...emitGroup(ctx, n, sortDecl(childrenOf.get(n.id) ?? []), '', childrenOf));
    else out.push(...emitNode(ctx, n, ''));
    for (const e of slots0) if (slotAfter(e) === n.id) out.push(slotLine(ctx, e, ''));
  }
  const edges = Object.values(doc.edges).map((e) => emitEdge(ctx, e)).filter((l): l is string => !!l);
  if (edges.length) { out.push(''); out.push(...edges); }
  return `${out.join('\n')}\n`;
}

/** Shapes, containers and connectors — the part every header shares. */
function emitBody(ctx: EmitCtx, out: string[]): string {
  const shapes = declarationOrder(ctx.doc);
  const childrenOf = new Map<string, DNode[]>();
  for (const n of shapes) {
    if (!n.parent) continue;
    const list = childrenOf.get(n.parent) ?? [];
    list.push(n);
    childrenOf.set(n.parent, list);
  }
  const slots1 = Object.values(ctx.doc.edges).filter(isSlotEdge);
  for (const n of shapes) {
    if (n.parent) continue;
    if (isContainer(n) || n.meta?.dslGroup === true) {
      out.push(...emitGroup(ctx, n, sortDecl(childrenOf.get(n.id) ?? []), '', childrenOf));
    } else out.push(...emitNode(ctx, n, ''));
    for (const e of slots1) if (slotAfter(e) === n.id) out.push(slotLine(ctx, e, ''));
  }
  const edges = Object.values(ctx.doc.edges).map((e) => emitEdge(ctx, e)).filter((l): l is string => !!l);
  if (edges.length) { out.push(''); out.push(...edges); }
  return `${out.join('\n')}\n`;
}

/** Which shapes need an explicit `at:` for the round trip to be faithful. */
function pinsFor(doc: Doc, mode: DslMode, policy: 'auto' | 'never' | 'always', header: boolean): Set<string> {
  const nodes = Object.values(doc.nodes).filter((n) => !isHelper(n));
  if (policy === 'never') return new Set();
  if (policy === 'always') return new Set(nodes.map((n) => n.id));
  // the figure stacker solves every position from the content, so nothing is
  // ever "somewhere the layout would not put it"
  if (isFigureDoc(doc)) return new Set();
  const pinned = new Set(nodes.filter((n) => n.meta?.dslPinned === true).map((n) => n.id));
  if (mode === 'sequence') return pinned;      // lifelines are always solved, never pinned
  const probe = emitAll(doc, mode, pinned, header);
  const rebuilt = buildDoc(parse(probe), { icons: false }).doc;
  const ident = identsFor(doc);
  for (const n of nodes) {
    if (pinned.has(n.id)) continue;
    const to = rebuilt.nodes[ident.get(n.id) ?? ''];
    if (!to) continue;
    if (Math.abs(to.x - n.x) > 2 || Math.abs(to.y - n.y) > 2) pinned.add(n.id);
  }
  return pinned;
}

/** Document → canonical DSL source. */
export function docToCode(doc: Doc, opts: GenerateOptions = {}): string {
  const mode = opts.mode ?? inferDocMode(doc);
  const header = opts.header !== false;
  const pinned = pinsFor(doc, mode, opts.positions ?? 'auto', header);
  return emitAll(doc, mode, pinned, header);
}

// ───────────────────────────────────────────── preserving generator
interface Splice { from: number; to: number; lines: string[] }

/**
 * Rewrite `prevSource` so it describes `doc`, changing as little as possible.
 * Statements the document still agrees with keep their exact original text.
 */
export function regenerate(doc: Doc, prevSource: string, opts: GenerateOptions = {}): string {
  if (!prevSource.trim()) return docToCode(doc, opts);
  const prog = parse(prevSource);
  const mode = opts.mode ?? (doc.meta?.dslMode as DslMode | undefined) ?? prog.mode;
  const ident = identsFor(doc);
  const byDsl = new Map<string, DNode>();
  for (const n of Object.values(doc.nodes)) {
    if (isHelper(n)) continue;
    byDsl.set(ident.get(n.id) ?? n.id, n);
  }
  const explicitLabels = new Set<string>();
  const noteLabels = (list: Stmt[]): void => {
    for (const s2 of list) {
      if (s2.type === 'node' && s2.label !== undefined) explicitLabels.add(s2.id);
      else if (s2.type === 'group') {
        if (s2.label !== undefined) explicitLabels.add(s2.id);
        noteLabels(s2.children);
      }
    }
  };
  noteLabels(prog.body);
  const ctx: EmitCtx = {
    doc, mode, ident, explicitLabels,
    pinned: pinsFor(doc, mode, opts.positions ?? 'auto', true),
  };

  const srcLines = prevSource.replace(/\r/g, '').split('\n');
  const splices: Splice[] = [];
  const seenNodes = new Set<string>();

  // a sequence diagram sends several messages between the same pair, so the
  // index is a *queue* per pair, consumed in source order
  const edgeKey = (a: string, b: string): string => `${a} ${b}`;
  const docEdges = new Map<string, DEdge[]>();
  const claimed = new Set<DEdge>();
  for (const e of Object.values(doc.edges)) {
    const ends = endNames(ctx, e);
    if (!ends) continue;
    const key = edgeKey(ends[0].split('.')[0], ends[1].split('.')[0]);
    const list = docEdges.get(key) ?? [];
    list.push(e);
    docEdges.set(key, list);
  }
  const takeEdge = (a: string, b: string): DEdge | undefined => {
    for (const key of [edgeKey(a, b), edgeKey(b, a)]) {
      const next = docEdges.get(key)?.find((e) => !claimed.has(e));
      if (next) { claimed.add(next); return next; }
    }
    return undefined;
  };

  const indentOf = (line: number): string => /^[ \t]*/.exec(srcLines[line - 1] ?? '')?.[0] ?? '';

  const spliceNode = (s: NodeStmt): void => {
    const n = byDsl.get(s.id);
    const from = s.line;
    const to = s.endLine ?? s.line;
    if (!n) { splices.push({ from, to, lines: [] }); return; }
    seenNodes.add(s.id);
    const emitted = emitNode(ctx, n, indentOf(from));
    const current = srcLines.slice(from - 1, to);
    if (sameText(current, emitted)) return;
    if (describesSame(ctx, current, n, false)) return;
    splices.push({ from, to, lines: emitted });
  };

  const spliceEdge = (s: EdgeStmt): void => {
    const matched: DEdge[] = [];
    for (let i = 0; i < s.ops.length; i++) {
      const e = takeEdge(s.ends[i].id, s.ends[i + 1].id);
      if (e) matched.push(e);
    }
    if (!matched.length) { splices.push({ from: s.line, to: s.line, lines: [] }); return; }
    if (s.ops.length !== 1) return;                     // chains are left verbatim
    const line = indentOf(s.line) + edgeLine(ctx, matched[0], s.ends[0].raw, s.ends[1].raw);
    if ((srcLines[s.line - 1] ?? '').trimEnd() !== line.trimEnd()) {
      splices.push({ from: s.line, to: s.line, lines: [line] });
    }
  };

  const visit = (list: Stmt[]): void => {
    for (const s of list) {
      if (s.type === 'node') spliceNode(s);
      else if (s.type === 'group') spliceGroup(s);
      else if (s.type === 'edge') spliceEdge(s);
    }
  };

  function spliceGroup(s: GroupStmt): void {
    const n = byDsl.get(s.id);
    if (!n) {
      splices.push({ from: s.line, to: s.line, lines: [] });
      splices.push({ from: s.endLine, to: s.endLine, lines: [] });
      visit(s.children);
      return;
    }
    seenNodes.add(s.id);
    const head = groupHeader(ctx, n, indentOf(s.line));
    const cur = srcLines[s.line - 1] ?? '';
    if (cur.trimEnd() !== head.trimEnd() && !describesSame(ctx, [cur], n, true)) {
      splices.push({ from: s.line, to: s.line, lines: [head] });
    }
    visit(s.children);
    const wanted = Object.values(doc.nodes)
      .filter((c) => c.parent === n.id && !isHelper(c))
      .map((c) => ident.get(c.id) ?? c.id)
      .filter((id) => !declaredIn(s.children, id) && !seenNodes.has(id));
    if (wanted.length) {
      const lines = wanted.flatMap((id) => {
        seenNodes.add(id);
        return emitNode(ctx, byDsl.get(id)!, `${indentOf(s.line)}  `);
      });
      splices.push({ from: s.endLine, to: s.endLine - 1, lines });
    }
  }

  visit(prog.body);

  // ── everything the document has that the source never mentioned
  const added: string[] = [];
  for (const id of doc.order) {
    const n = doc.nodes[id];
    if (!n || isHelper(n) || n.parent) continue;
    const dslId = ident.get(n.id) ?? n.id;
    if (seenNodes.has(dslId)) continue;
    seenNodes.add(dslId);
    added.push(...(isContainer(n)
      ? emitGroup(ctx, n, Object.values(doc.nodes).filter((c) => c.parent === n.id && !isHelper(c)), '')
      : emitNode(ctx, n, '')));
  }
  for (const list of docEdges.values()) {
    for (const e of list) {
      if (claimed.has(e)) continue;
      const line = emitEdge(ctx, e);
      if (line) added.push(line);
    }
  }

  const out = applySplices(srcLines, splices);
  if (added.length) {
    while (out.length && out[out.length - 1].trim() === '') out.pop();
    out.push('', ...added);
  }
  return `${out.join('\n').replace(/\n+$/, '')}\n`;
}

/**
 * Does the source the author wrote still describe this node?
 *
 * Cheaper than it sounds and far more robust than comparing text: the original
 * lines are re-parsed and re-built with the same builder, and the resulting
 * shape is compared with the one in the document. That is what lets a line the
 * author wrote as `gate1 "Quality gate passed?" [shape: decision]` survive
 * even though the canonical printer would have left the redundant attribute
 * off.
 */
function describesSame(ctx: EmitCtx, lines: string[], n: DNode, isGroup: boolean): boolean {
  const text = lines.join('\n').replace(/^[ \t]+/gm, '');
  if (!text.trim()) return false;
  const snippet = `mode: ${ctx.mode}\n${text}${isGroup ? '\n}' : ''}`;
  const prog = parse(snippet);
  if (prog.diagnostics.some((d) => d.severity === 'error')) return false;
  let built: Doc;
  try { built = buildDoc(prog, { icons: false }).doc; } catch { return false; }
  const id = ctx.ident.get(n.id) ?? n.id;
  const m = built.nodes[id];
  if (!m) return false;
  const same =
    m.kind === n.kind
    && (m.text ?? '') === (n.text ?? '')
    && (m.body ?? '') === (n.body ?? '')
    && (m.styleKey ?? '') === (n.styleKey ?? '')
    && (m.badge ?? '') === (n.badge ?? '')
    && (m.style?.stroke ?? '') === (n.style?.stroke ?? '')
    && (m.style?.fill ?? '') === (n.style?.fill ?? '')
    && (m.meta?.iconWord ?? '') === (n.meta?.iconWord ?? '');
  if (!same) return false;
  // a pinned shape has to carry its `at:` — and only its `at:`
  const pinned = ctx.pinned.has(n.id);
  const wrote = m.meta?.dslPinned === true;
  if (pinned !== wrote) return false;
  return !pinned || (m.x === Math.round(n.x) && m.y === Math.round(n.y));
}

const declaredIn = (list: Stmt[], id: string): boolean =>
  list.some((s) => (s.type === 'node' || s.type === 'group') && s.id === id);

const sameText = (a: string[], b: string[]): boolean =>
  a.length === b.length && a.every((l, i) => l.trimEnd() === b[i].trimEnd());

/** Apply 1-based, inclusive line replacements bottom-up so indexes stay valid. */
function applySplices(lines: string[], splices: Splice[]): string[] {
  const out = lines.slice();
  const sorted = splices.slice().sort((x, y) => y.from - x.from || y.to - x.to);
  for (const s of sorted) {
    const start = Math.max(0, s.from - 1);
    const count = Math.max(0, s.to - s.from + 1);
    out.splice(start, count, ...s.lines);
  }
  return out;
}
