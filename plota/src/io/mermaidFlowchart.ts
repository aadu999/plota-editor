/**
 * Mermaid `flowchart` / `graph` → Doc.
 *
 * Split out of `mermaid.ts` because the flowchart dialect is the only part of
 * Mermaid with a *nested* model — `subgraph … end` — and the flat line-scanner
 * that used to serve it `continue`d on `subgraph`/`end`/`direction`/`classDef`
 * outright. This module was written but for a while nothing imported it, so
 * every paste and file import still went through that scanner; `mermaid.ts`
 * now calls in here. On the reported 13-subgraph `flowchart LR` the scanner
 * measured 0 groups, 62 crossings, 70 shapes struck through, score 56.4 — this
 * reader takes the same source to 13 groups, 20 crossings, 11 struck through,
 * score 79.6 (`tests/mermaidSubgraph.test.mjs` asserts every one of those).
 *
 * Two things here are deliberate and easy to get wrong again:
 *
 *  - the line scanner is *quote- and bracket-aware*. The old one ran a regex
 *    for link operators straight over the raw line, so `A["a --> b"]` split
 *    into nonsense and `A --> B & C` lost both edges (2 of 49 statements in the
 *    measured file warned, 4 edges vanished).
 *  - layout is done by `src/layout`, not by this file. It is called per
 *    container, bottom-up, so a `direction TB` inside an `LR` chart is
 *    honoured — something a single whole-graph run cannot express.
 */
import { inkFor, readableOn } from '../colour/guardrails.ts';
import { bestSideOf } from '../engine/anchors.ts';
import { THEME } from '../engine/theme.ts';
import { DEFAULT_THEME, presetOf, sectionHues } from '../engine/themeTechnical.ts';
import type {
  DEdge, DNode, Doc, EdgeRouting, EdgeStyle, ID, NodeStyle, ShapeKind,
} from '../engine/types.ts';
import { runLayout } from '../layout/engine.ts';
import { contentId } from '../layout/fingerprint.ts';
import { findBackEdges, layeredStrategy } from '../layout/algorithms/layered.ts';
import { PORTFOLIO, probedBuild, withRanking, type PortfolioEntry } from '../layout/compiler/plan/portfolio.ts';
import { forwardFraction, rankCountOf, ranksOf } from '../layout/ranks.ts';
import { rowCounts, snake, structuralFold } from '../layout/serpentine.ts';
import { measure } from '../layout/metrics.ts';
import { adjacentCrossings, geometryOfRoutes, meaningsShared, measureRouted, routedExtent, type RoutedGeometryMetrics } from '../layout/routedMetrics.ts';
import { routedPolylines } from '../routing/render.ts';
import { inkBand } from '../style/labelGeometry.ts';
import { routeEdge, routeGraph, routingWorkDone, setLeanRouting, leanRouting } from '../engine/routing.ts';
import { withWindowMemo } from '../engine/router.ts';
import type {
  AlgorithmName, Direction, LayoutEdge, LayoutGraph, LayoutNode, Placement, QualityMetrics,
} from '../layout/types.ts';
import { DEFAULT_SPACING } from '../layout/types.ts';
import { compactWins, decisionRowsHeld, dominates, formOf, rowsMayWin, type Verdict } from '../layout/form.ts';
import { nearMisses, seatProposals, snapAcross, snapCentres, snapFrameEdges, snapLinks } from '../layout/seat.ts';
import { shiftsAlong, tiesAlong, type GutterInput } from '../layout/gutters.ts';
import { macroCandidates, type MacroCandidate, type MacroLink, type MacroSection } from '../layout/macro.ts';
import { LANE_PITCH, runsOf } from '../routing/overlap.ts';
import { estimateTextWidth, wrapText } from './text.ts';
import { recordShadow, shadowActive, shadowSession, type ShadowCandidate } from '../layout/compiler/objective/shadow.ts';
import { SPINE_WEIGHT } from '../layout/compiler/ir/spine.ts';
import { comparePenalty, evaluateDoc } from '../layout/compiler/objective/index.ts';
import { reviewOnlyPoints } from '../layout/compiler/objective/penalty.ts';
import { evaluateOnce, routedCountsOnce } from '../layout/compiler/objective/once.ts';
import type { Evaluation } from '../layout/compiler/objective/evaluate.ts';
import type { ReviewReport } from '../layout/compiler/objective/review.ts';
import { MIN_PAGE } from './pageFit.ts';
import { applyLabelRoom } from '../layout/labelRoom.ts';
import { judgedFanBuses } from '../layout/fanBus.ts';
import { edgeLabelWeight } from '../style/edgeLabelGeometry.ts';
import { composeDoc } from '../layout/compiler/moves/compose.ts';
import { seatColumns, seatGrids } from '../layout/compiler/moves/optimize.ts';
import { arrangeSections } from '../layout/compiler/moves/arrange.ts';
import { bigRefacedDoc, uncrossedDoc, unloopedDoc } from '../layout/unloop.ts';
import { CAPABILITIES, PROFILE, planOf, planOfFlow, type LayoutPlan } from '../layout/compiler/plan/index.ts';
import { VERY_LARGE } from '../layout/compiler/plan/profile.ts';
import { addEffort, effortDone } from '../engine/effort.ts';
import { constructedDoc, judgedDoc } from '../layout/compiler/production.ts';
import { isNested, nestedSearch, type NestFrame, type NestLeaf, type NestProposal, type NestSearch } from '../layout/nested.ts';

// ═════════════════════════════════════════════════ model

export interface FlowNode {
  id: string;
  kind: ShapeKind;
  label: string;
  /** enclosing subgraph id, or null at the top level */
  parent: string | null;
  classes: string[];
  /** true once a statement gave it a shape, so a later bare mention cannot reset it */
  shaped: boolean;
  /** secondary text drawn under the title — class members, ERD attributes */
  body?: string;
  /** measured size, when the reader knows better than `sizeOf` (e.g. an ERD
   *  entity sized by `stencils/erd.erdEntitySize` from its attribute rows) */
  size?: { w: number; h: number };
  /** theme key override; defaults to the shape kind */
  styleKey?: string;
  /** per-node style the reader supplies (classDef/`style` are merged on top) */
  style?: NodeStyle;
  /**
   * The picture the shape draws (Tidy's own shapes): a service tile's connectors meet its icon
   * plate, so a stand-in without one is routed, and judged, to ends the reader never sees.
   */
  image?: DNode['image'];
}

export interface FlowGroup {
  id: string;
  title: string;
  parent: string | null;
  /** `direction` declared inside the subgraph, mermaid spelling */
  direction: string | null;
}

export interface FlowEdge {
  from: string;
  to: string;
  label?: string;
  dashed?: boolean;
  thick?: boolean;
  headless?: boolean;
  /** `--o` / `--x` terminators, and `<-->` which also arms the tail */
  endHead?: 'circle' | 'bar' | 'arrow' | 'none';
  bidirectional?: boolean;
  /** theme key override; the flowchart reader derives one from the label */
  styleKey?: string;
  /** style the reader supplies, applied last — crow's feet, dotted returns */
  edgeStyle?: EdgeStyle;
}

export interface FlowGraphIR {
  nodes: Map<string, FlowNode>;
  groups: Map<string, FlowGroup>;
  edges: FlowEdge[];
  classDefs: Map<string, NodeStyle>;
  /** per-node inline `style X fill:…` */
  inlineStyles: Map<string, NodeStyle>;
  /** `linkStyle <index|default> stroke:...,stroke-width:...` */
  linkStyles?: Map<number | 'default', EdgeStyle>;
  warnings: string[];
}

// ═════════════════════════════════════════════════ text helpers

/**
 * Strip a `%%` comment without eating one inside a quoted label.
 *
 * `%%{init: …}%%` directives are configuration, not content, so the whole line
 * goes; a bare `%%` truncates.
 */
export function stripComment(line: string): string {
  if (/^\s*%%\{/.test(line)) return '';
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) { if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === '%' && line[i + 1] === '%') return line.slice(0, i);
  }
  return line;
}

const ENTITIES: [RegExp, string][] = [
  [/#quot;|&quot;/g, '"'],
  [/#124;/g, '|'],
  [/&amp;/g, '&'],
  [/&lt;/g, '<'],
  [/&gt;/g, '>'],
  [/&nbsp;/g, ' '],
];

/**
 * A label as the user meant it: quotes off, entities decoded, and a line
 * break wherever the author asked for one — `<br/>` or a typed `\n` (the
 * renderer keeps hard breaks, `style/richText.ts`). Spaces inside a line
 * collapse; at most one blank line is kept.
 */
export function cleanLabel(raw: string): string {
  let s = raw.trim();
  const q = /^"([\s\S]*)"$/.exec(s) ?? /^'([\s\S]*)'$/.exec(s);
  if (q) s = q[1];
  s = s.replace(/<br\s*\/?>/gi, '\n').replace(/\\n/g, '\n').replace(/<\/?[a-z][^>]*>/gi, '');
  for (const [re, to] of ENTITIES) s = s.replace(re, to);
  return s.split('\n').map((l) => l.replace(/\s+/g, ' ').trim())
    .join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Walk a line once, tracking quotes and bracket depth. */
interface Scan { quote: string | null; depth: number }

function step(st: Scan, c: string): void {
  if (st.quote) { if (c === st.quote) st.quote = null; return; }
  if (c === '"' || c === "'") { st.quote = c; return; }
  if (c === '[' || c === '(' || c === '{') st.depth++;
  else if (c === ']' || c === ')' || c === '}') st.depth = Math.max(0, st.depth - 1);
}

/** Split on a single character, ignoring it inside quotes or brackets. */
export function splitTop(s: string, sep: string): string[] {
  const out: string[] = [];
  const st: Scan = { quote: null, depth: 0 };
  let cur = '';
  for (const c of s) {
    if (!st.quote && st.depth === 0 && c === sep) { out.push(cur); cur = ''; continue; }
    step(st, c);
    cur += c;
  }
  out.push(cur);
  return out;
}

// ═════════════════════════════════════════════════ link tokens

export type LinkKind = 'link' | 'opener' | 'none';

/**
 * What a run of `-.=<>xo` characters means.
 *
 * `--` / `==` / `-.` with no terminator open an inline label (`A -- text --> B`);
 * only a run that carries a terminator, or a bare `---` / `===` / `-.-`, is an
 * actual connector.
 */
export function classifyLink(chunk: string): LinkKind {
  if (/^<?[-=.]*[-=.](?:>|x|o)$/.test(chunk) && /[-=]/.test(chunk)) return 'link';
  if (/^(?:x|o)?[-=.]*[-=](?:>|x|o)$/.test(chunk)) return 'link';
  if (/^-{3,}$|^={3,}$|^-\.+-$/.test(chunk)) return 'link';
  if (/^(?:--|==|-\.)$/.test(chunk)) return 'opener';
  return 'none';
}

export interface Tok { text: string; link: boolean; kind: LinkKind }

const LINKCHARS = new Set(['-', '=', '.', '<', '>']);

/**
 * Split a statement into node segments and connector tokens.
 *
 * Quote- and bracket-aware, which is the whole point: the previous regex scan
 * over the raw line broke every label that contained a dash run and dropped
 * `&` fan-outs entirely.
 */
export function tokenize(line: string): Tok[] {
  const out: Tok[] = [];
  const st: Scan = { quote: null, depth: 0 };
  let cur = '';
  let i = 0;
  while (i < line.length) {
    const c = line[i];
    if (!st.quote && st.depth === 0 && LINKCHARS.has(c)) {
      let j = i;
      while (j < line.length && LINKCHARS.has(line[j])) j++;
      // `--x` / `--o`: the terminator is a letter, and only counts when the
      // token ends there (`A --oven` is a node called `oven`, not a circle end)
      if ((line[j] === 'x' || line[j] === 'o') && !/[A-Za-z0-9_]/.test(line[j + 1] ?? ' ')) j++;
      const chunk = line.slice(i, j);
      const kind = classifyLink(chunk);
      if (kind !== 'none') {
        out.push({ text: cur, link: false, kind: 'none' });
        out.push({ text: chunk, link: true, kind });
        cur = '';
        i = j;
        continue;
      }
    }
    step(st, c);
    cur += c;
    i++;
  }
  out.push({ text: cur, link: false, kind: 'none' });
  return out;
}

// ═════════════════════════════════════════════════ node refs

/**
 * Mermaid's fourteen bracket forms.
 *
 * Longest opener first — `([` must beat `(`, `[[` must beat `[`, and `(((`
 * must beat `((`. Four of these used to collide onto a neighbour for want of
 * a silhouette to draw:
 *
 *   `[/x\]` and `[\x/]`  are trapezoids in every flowchart convention there
 *                        is, and both drew the parallelogram that `[/x/]`
 *                        draws — reported as "the shapes are not changing".
 *   `[[x]]`              is a predefined process (two inset bars) and drew
 *                        `component`, a rounded box with a jetty.
 *   `(((x)))`            is a framed circle and drew a plain ellipse.
 *
 * `[\x\]` is the mirrored parallelogram; we draw one parallelogram for both
 * slants on purpose, because the mirror carries no meaning a reader acts on.
 */
const SHAPES: { open: string; close: string; kind: ShapeKind }[] = [
  { open: '(((', close: ')))', kind: 'doubleCircle' },
  { open: '([', close: '])', kind: 'start' },
  { open: '[(', close: ')]', kind: 'store' },
  { open: '[[', close: ']]', kind: 'subroutine' },
  { open: '[/', close: '\\]', kind: 'trapezoid' },
  { open: '[\\', close: '/]', kind: 'trapezoidAlt' },
  { open: '[/', close: '/]', kind: 'data' },
  { open: '[\\', close: '\\]', kind: 'data' },
  { open: '{{', close: '}}', kind: 'gate' },
  { open: '((', close: '))', kind: 'ellipse' },
  { open: '>', close: ']', kind: 'note' },
  { open: '{', close: '}', kind: 'decision' },
  { open: '[', close: ']', kind: 'process' },
  { open: '(', close: ')', kind: 'process' },
];

const ID_RE = /^([A-Za-z0-9_.À-￿-]+)/;


/**
 * Mermaid 11's typed shape syntax: `id@{ shape: doc, label: "Shipping label" }`.
 *
 * Without it the whole `@{...}` clause fell through to the "unknown bracket"
 * branch below and became the node's *text* — measured on a real document, a
 * node reading `@{ shape: doc, label: "Shipping label"` drawn as a plain
 * process box.
 *
 * Every one of Mermaid 11's forty-five shape words is here, under all of its
 * aliases. Thirty of them used to be absent, and an absent word is not a parse
 * error — it fell through to `'process'`, so `@{ shape: collate }` and
 * `@{ shape: delay }` and `@{ shape: paper-tape }` all silently drew the same
 * plain box, which is indistinguishable from the reader having understood
 * them. An unrecognised word still falls back to a process, as Mermaid does,
 * but now says so in `warnings` instead of swallowing it.
 */
const AT_SHAPES: Record<string, ShapeKind> = {
  // Process
  rect: 'process', rectangle: 'process', proc: 'process', process: 'process',
  // Event — a rounded rectangle, which is how we draw `process`
  rounded: 'process', 'rounded-rect': 'process', event: 'process',
  // Terminal point
  stadium: 'start', pill: 'start', terminal: 'start',
  // Database
  cyl: 'store', cylinder: 'store', db: 'store', database: 'store',
  // Disk storage — a cylinder with a second lid rule
  'lin-cyl': 'diskStorage', disk: 'diskStorage', 'lined-cylinder': 'diskStorage',
  // Direct access storage — the cylinder on its side
  'h-cyl': 'directAccess', das: 'directAccess', 'horizontal-cylinder': 'directAccess',
  // Decision
  diam: 'decision', diamond: 'decision', decision: 'decision', question: 'decision',
  // Document
  doc: 'document', document: 'document',
  'lin-doc': 'linedDocument', 'lined-document': 'linedDocument',
  docs: 'stackedDocument', 'st-doc': 'stackedDocument', 'stacked-document': 'stackedDocument',
  'tag-doc': 'taggedDocument', 'tagged-document': 'taggedDocument',
  // Prepare conditional
  hex: 'gate', hexagon: 'gate', prepare: 'gate',
  // Start / stop terminators
  circle: 'ellipse', circ: 'ellipse',
  'sm-circ': 'smallCircle', 'small-circle': 'smallCircle', start: 'smallCircle',
  'dbl-circ': 'doubleCircle', 'double-circle': 'doubleCircle',
  'fr-circ': 'doubleCircle', stop: 'doubleCircle', 'framed-circle': 'doubleCircle',
  // Subprocess
  subproc: 'subroutine', subprocess: 'subroutine',
  'fr-rect': 'subroutine', 'framed-rectangle': 'subroutine', framed: 'subroutine',
  // Data input/output
  'lean-r': 'data', 'lean-right': 'data', 'in-out': 'data',
  'lean-l': 'data', 'lean-left': 'data', 'out-in': 'data',
  // Card / comment
  'notch-rect': 'note', card: 'note', 'notched-rectangle': 'note', odd: 'note',
  brace: 'braceL', comment: 'braceL', 'brace-l': 'braceL',
  'brace-r': 'braceR',
  braces: 'braces',
  // Text
  text: 'text',
  // Trapezoids — priority action points down, manual operation points up
  'trap-b': 'trapezoid', priority: 'trapezoid', 'trapezoid-bottom': 'trapezoid',
  'trap-t': 'trapezoidAlt', manual: 'trapezoidAlt', 'inv-trapezoid': 'trapezoidAlt',
  'trapezoid-top': 'trapezoidAlt',
  // Triangles
  tri: 'triangle', extract: 'triangle', triangle: 'triangle',
  'flip-tri': 'manualFile', 'manual-file': 'manualFile', 'flipped-triangle': 'manualFile',
  // Process variants
  'div-rect': 'dividedProcess', 'div-proc': 'dividedProcess',
  'divided-rectangle': 'dividedProcess', 'divided-process': 'dividedProcess',
  'lin-rect': 'linedProcess', 'lin-proc': 'linedProcess',
  'lined-rectangle': 'linedProcess', 'lined-process': 'linedProcess',
  'shaded-process': 'linedProcess',
  'st-rect': 'stackedProcess', procs: 'stackedProcess', processes: 'stackedProcess',
  'stacked-rectangle': 'stackedProcess',
  'tag-rect': 'taggedProcess', 'tag-proc': 'taggedProcess',
  'tagged-rectangle': 'taggedProcess', 'tagged-process': 'taggedProcess',
  // The rest of ANSI/ISO 5807
  delay: 'delay', 'half-rounded-rectangle': 'delay',
  'sl-rect': 'manualInput', 'manual-input': 'manualInput', 'sloped-rectangle': 'manualInput',
  'notch-pent': 'loopLimit', 'loop-limit': 'loopLimit', 'notched-pentagon': 'loopLimit',
  'bow-rect': 'storedData', 'stored-data': 'storedData', 'bow-tie-rectangle': 'storedData',
  'win-pane': 'internalStorage', 'internal-storage': 'internalStorage',
  'window-pane': 'internalStorage',
  'curv-trap': 'display', display: 'display', 'curved-trapezoid': 'display',
  flag: 'paperTape', 'paper-tape': 'paperTape',
  hourglass: 'collate', collate: 'collate',
  bolt: 'comLink', 'com-link': 'comLink', 'lightning-bolt': 'comLink',
  'cross-circ': 'summary', summary: 'summary', 'crossed-circle': 'summary',
  'f-circ': 'junction', junction: 'junction', 'filled-circle': 'junction',
  fork: 'forkBar', join: 'forkBar',
  // ours, kept because documents in the wild already use them
  cloud: 'cloud', bang: 'cloud',
};

/** Parse the body of an `@{ ... }` clause. Returns null when it is not one. */
function parseAtShape(
  body: string,
): { kind?: ShapeKind; label?: string; rest: string; unknownShape?: string } | null {
  if (!body.startsWith('@{')) return null;
  const st: Scan = { quote: null, depth: 0 };
  const inner = body.slice(2);
  for (let i = 0; i < inner.length; i++) {
    if (!st.quote && inner[i] === '}') {
      const spec = inner.slice(0, i);
      const rest = inner.slice(i + 1);
      const pick = (k: string): string | undefined => {
        const m = new RegExp(`(?:^|,)\\s*${k}\\s*:\\s*("[^"]*"|'[^']*'|[^,]*)`, 'i').exec(spec);
        return m ? m[1].trim().replace(/^["']|["']$/g, '').trim() : undefined;
      };
      const shape = (pick('shape') ?? '').toLowerCase();
      const label = pick('label');
      const kind = AT_SHAPES[shape];
      return {
        kind,
        label: label ? cleanLabel(label) : undefined,
        rest,
        // a word we do not know is not a parse failure — it still yields a node
        // — but it is a silent downgrade to a plain box, so it is reported
        ...(shape && !kind ? { unknownShape: shape } : {}),
      };
    }
    step(st, inner[i]);
  }
  return null;   // unterminated — let the old path have it
}

export interface NodeRef {
  id: string;
  kind?: ShapeKind;
  label?: string;
  classes: string[];
  /** an `@{ shape: … }` word this reader has no silhouette for */
  unknownShape?: string;
}

/**
 * One node reference: `id`, `id[Label]`, `id{{Label}}:::cls`, `id:::cls`.
 *
 * The closing delimiter is found by scanning with quote awareness rather than
 * by a greedy regex, so `A["ok] done"]` keeps its bracket.
 */
export function parseNodeRef(seg: string): NodeRef | null {
  let s = seg.trim().replace(/^;+|;+$/g, '').trim();
  if (!s) return null;
  const m = ID_RE.exec(s);
  if (!m) return null;
  const id = m[1];
  s = s.slice(m[1].length);

  const classes: string[] = [];
  const takeClasses = (): void => {
    let c = /^:::([A-Za-z0-9_-]+)/.exec(s.trim());
    while (c) { classes.push(c[1]); s = s.trim().slice(c[0].length); c = /^:::([A-Za-z0-9_-]+)/.exec(s.trim()); }
  };
  takeClasses();
  if (!s.trim()) return { id, classes };

  const body = s.trim();
  const at = parseAtShape(body);
  if (at) {
    s = at.rest;
    takeClasses();
    return {
      id, kind: at.kind ?? 'process', label: at.label ?? id, classes,
      ...(at.unknownShape ? { unknownShape: at.unknownShape } : {}),
    };
  }
  for (const sh of SHAPES) {
    if (!body.startsWith(sh.open)) continue;
    const inner = body.slice(sh.open.length);
    const st: Scan = { quote: null, depth: 0 };
    for (let i = 0; i <= inner.length - sh.close.length; i++) {
      if (!st.quote && inner.startsWith(sh.close, i)) {
        s = inner.slice(i + sh.close.length);
        takeClasses();
        return { id, kind: sh.kind, label: cleanLabel(inner.slice(0, i)), classes };
      }
      step(st, inner[i]);
    }
  }
  // an unterminated or unknown bracket form still yields a node with its text
  return { id, kind: 'process', label: cleanLabel(body.replace(/^[[({>\\/]+|[\])}\\/]+$/g, '')), classes };
}

// ═════════════════════════════════════════════════ classDef

const CSS_MAP: Record<string, (v: string, st: NodeStyle) => void> = {
  fill: (v, st) => { if (v !== 'none') st.fill = v; else st.fill = 'none'; },
  stroke: (v, st) => { st.stroke = v; },
  color: (v, st) => { st.color = v; },
  'stroke-width': (v, st) => { const n = parseFloat(v); if (Number.isFinite(n)) st.strokeWidth = n; },
  'stroke-dasharray': (v, st) => { st.strokeStyle = /^0*$/.test(v.trim()) ? 'solid' : 'dashed'; },
  'font-size': (v, st) => { const n = parseFloat(v); if (Number.isFinite(n)) st.fontSize = n; },
  'font-weight': (v, st) => { const n = parseFloat(v); if (Number.isFinite(n)) st.fontWeight = n; },
  opacity: (v, st) => { const n = parseFloat(v); if (Number.isFinite(n)) st.opacity = n; },
};

export function parseStyleList(decls: string): NodeStyle {
  const st: NodeStyle = {};
  for (const part of decls.split(',')) {
    const i = part.indexOf(':');
    if (i < 0) continue;
    const key = part.slice(0, i).trim().toLowerCase();
    const apply = CSS_MAP[key];
    if (apply) apply(part.slice(i + 1).trim(), st);
  }
  return st;
}

// ═════════════════════════════════════════════════ parse

const DIR_WORD = /^(TB|TD|BT|LR|RL)$/i;

/** Parse the body of a `flowchart`/`graph` block (header line already removed). */
function parseEdgeStyleList(decls: string): EdgeStyle {
  const s: EdgeStyle = {};
  for (const part of decls.split(',')) {
    const idx = part.indexOf(':');
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim().toLowerCase();
    const v = part.slice(idx + 1).trim();
    if (!v) continue;
    if (k === 'stroke') s.stroke = v;
    else if (k === 'stroke-width') {
      const n = parseFloat(v);
      if (Number.isFinite(n) && n > 0) s.strokeWidth = n;
    } else if (k === 'stroke-dasharray') {
      s.strokeStyle = v === 'none' || v === '0' ? 'solid' : 'dashed';
    }
  }
  return s;
}

export function parseFlowchartIR(lines: string[]): FlowGraphIR {
  const ir: FlowGraphIR = {
    nodes: new Map(), groups: new Map(), edges: [],
    classDefs: new Map(), inlineStyles: new Map(), linkStyles: new Map(), warnings: [],
  };
  const stack: string[] = [];
  let anon = 0;

  const here = (): string | null => (stack.length ? stack[stack.length - 1] : null);

  /** one warning per unknown word, however many nodes asked for it */
  const warnedShapes = new Set<string>();

  const touch = (ref: NodeRef): string => {
    if (ref.unknownShape && !warnedShapes.has(ref.unknownShape)) {
      warnedShapes.add(ref.unknownShape);
      ir.warnings.push(`unknown shape "${ref.unknownShape}" — drawn as a process box`);
    }
    if (ir.groups.has(ref.id)) return ref.id;
    const cur = ir.nodes.get(ref.id);
    if (!cur) {
      ir.nodes.set(ref.id, {
        id: ref.id,
        kind: ref.kind ?? 'process',
        label: ref.label ?? ref.id,
        // a node belongs to the subgraph that first mentions it, which is how
        // mermaid itself assigns membership
        parent: here(),
        classes: [...ref.classes],
        shaped: ref.kind !== undefined,
      });
      return ref.id;
    }
    if (ref.kind !== undefined) { cur.kind = ref.kind; cur.label = ref.label ?? cur.label; cur.shaped = true; }
    for (const c of ref.classes) if (!cur.classes.includes(c)) cur.classes.push(c);
    return ref.id;
  };

  const statement = (raw: string): void => {
    const s = raw.trim();
    if (!s) return;

    let m: RegExpExecArray | null;
    if ((m = /^subgraph\s*(.*)$/i.exec(s))) {
      const body = m[1].trim();
      let id: string;
      let title: string;
      const titled = /^([A-Za-z0-9_.À-￿-]+)\s*[[(]([\s\S]*)[\])]\s*$/.exec(body);
      if (titled) { id = titled[1]; title = cleanLabel(titled[2]); }
      else if (!body) { id = `sg${++anon}`; title = ''; }
      else { id = body.replace(/^"|"$/g, ''); title = cleanLabel(body); }
      if (ir.groups.has(id) || ir.nodes.has(id)) id = `${id}_${++anon}`;
      ir.groups.set(id, { id, title: title || id, parent: here(), direction: null });
      stack.push(id);
      return;
    }
    if (/^end\b/i.test(s)) { stack.pop(); return; }
    if ((m = /^direction\s+([A-Za-z]{2})\s*$/i.exec(s))) {
      const g = here();
      if (g && DIR_WORD.test(m[1])) ir.groups.get(g)!.direction = m[1].toUpperCase();
      return;
    }
    if ((m = /^classDef\s+(\S+)\s+([\s\S]+)$/i.exec(s))) {
      const style = parseStyleList(m[2]);
      for (const name of m[1].split(',')) ir.classDefs.set(name.trim(), style);
      return;
    }
    if ((m = /^class\s+([^\s]+)\s+(\S+)\s*$/i.exec(s))) {
      for (const id of m[1].split(',')) {
        const n = ir.nodes.get(id.trim()) ?? { id: id.trim(), kind: 'process' as ShapeKind, label: id.trim(), parent: here(), classes: [], shaped: false };
        if (!n.classes.includes(m[2])) n.classes.push(m[2]);
        ir.nodes.set(n.id, n);
      }
      return;
    }
    if ((m = /^style\s+(\S+)\s+([\s\S]+)$/i.exec(s))) {
      ir.inlineStyles.set(m[1], { ...(ir.inlineStyles.get(m[1]) ?? {}), ...parseStyleList(m[2]) });
      return;
    }
    if ((m = /^linkStyle\s+(\S+)\s+([\s\S]+)$/i.exec(s))) {
      const edgeStyle = parseEdgeStyleList(m[2]);
      const ls = ir.linkStyles ?? (ir.linkStyles = new Map());
      for (const tok of m[1].split(',')) {
        const t = tok.trim().toLowerCase();
        if (t === 'default') {
          ls.set('default', { ...(ls.get('default') ?? {}), ...edgeStyle });
        } else {
          const idx = Number.parseInt(t, 10);
          if (Number.isInteger(idx) && idx >= 0) {
            ls.set(idx, { ...(ls.get(idx) ?? {}), ...edgeStyle });
          }
        }
      }
      return;
    }
    if (/^(click|accTitle|accDescr|title)\b/i.test(s)) return;

    parseConnections(s);
  };

  const parseConnections = (s: string): void => {
    const toks = tokenize(s);
    // a statement with no connector is a bare node declaration (possibly `A & B`)
    if (!toks.some((t) => t.link && t.kind === 'link')) {
      let any = false;
      for (const seg of splitTop(s, '&')) {
        const ref = parseNodeRef(seg);
        if (ref) { touch(ref); any = true; }
      }
      if (!any && s.trim()) ir.warnings.push(`could not read "${s.trim()}"`);
      return;
    }

    /** ends of the previous term, so `A --> B & C --> D` chains correctly */
    let prev: string[] | null = null;
    let pendingLabel: string | undefined;
    let i = 0;
    while (i < toks.length) {
      const t = toks[i];
      if (!t.link) {
        // text that sits between an opener and the closing connector is a label
        if (pendingLabel === undefined && prev !== null && t.text.trim() && toks[i + 1]?.kind === 'link') {
          pendingLabel = cleanLabel(t.text);
          i++;
          continue;
        }
        i++;
        continue;
      }
      if (t.kind === 'opener') {
        // `A -- text --> B`: remember the left-hand side, the label follows
        if (prev === null) prev = terms(toks[i - 1]?.text ?? '');
        pendingLabel = undefined;
        i++;
        continue;
      }

      const left = prev ?? terms(toks[i - 1]?.text ?? '');
      let after = toks[i + 1]?.text ?? '';
      let label = pendingLabel;
      pendingLabel = undefined;
      const piped = /^\s*\|([^|]*)\|/.exec(after);
      if (piped) { label = cleanLabel(piped[1]); after = after.slice(piped[0].length); }
      const right = terms(after);
      if (!left.length || !right.length) {
        ir.warnings.push(`could not read "${s.trim()}"`);
        return;
      }
      const op = t.text;
      const spec: Omit<FlowEdge, 'from' | 'to'> = {
        dashed: op.includes('.'),
        thick: op.includes('='),
        headless: !/[>ox]$/.test(op),
        endHead: op.endsWith('o') ? 'circle' : op.endsWith('x') ? 'bar' : op.endsWith('>') ? 'arrow' : 'none',
        bidirectional: op.startsWith('<') || op.startsWith('x') || op.startsWith('o'),
      };
      for (const a of left) {
        for (const b of right) {
          ir.edges.push({ from: a, to: b, ...(label ? { label } : {}), ...spec });
        }
      }
      prev = right;
      // the tail term was consumed as this edge's target; skip past it
      toks[i + 1] = { text: '', link: false, kind: 'none' };
      i++;
    }
  };

  /** `A & B[Two]` → both ids, declaring each. */
  const terms = (seg: string): string[] => {
    const out: string[] = [];
    for (const part of splitTop(seg, '&')) {
      const ref = parseNodeRef(part);
      if (ref) out.push(touch(ref));
    }
    return out;
  };

  for (const line of lines) {
    const clean = stripComment(line).trim();
    if (!clean) continue;
    // `subgraph` and `end` can share a line with statements only via `;`
    for (const part of splitTop(clean, ';')) statement(part);
  }
  for (const w of stack) void w;   // an unbalanced `end` is harmless: everything still lands
  return ir;
}

// ═════════════════════════════════════════════════ Doc assembly

const FONT = 14;
const MIN_W = 132;
const MAX_W = 248;

/** Kinds drawn as a diamond: sized as a family of their own. */
const DIAMOND_KINDS = new Set<string>(['decision', 'gate']);

/**
 * One size for every box of a kind family.
 *
 * The competitor's published principle, and the most visible difference
 * against its renders: "nodes having regular sizes and grid positioning,
 * rather than being strewn untidily". Each box used to be as wide as its own
 * label — 132 to 248 px on the same chart — so no column or row could line
 * up, and a long label pushed everything past it sideways.
 *
 * Boxes take the chart's median natural width, clamped to 120–200,
 * and labels wrap to fit it; a label that will not fit in three lines widens
 * its box. Height is then the tallest wrapped label's. Diamonds are a family
 * of their own. A box the author sized explicitly keeps its size.
 */
export function regularSizes(ir: FlowGraphIR, box: Map<string, { w: number; h: number }>): void {
  const families = new Map<string, FlowNode[]>();
  for (const n of ir.nodes.values()) {
    if (n.size) continue;
    const fam = DIAMOND_KINDS.has(n.kind) ? 'diamond' : 'box';
    (families.get(fam) ?? families.set(fam, []).get(fam)!).push(n);
  }
  for (const [fam, list] of families) {
    if (list.length < 2) continue;
    const natural = list.map((n) => box.get(n.id)!.w).sort((a, b) => a - b);
    // The median, not the 75th percentile: measured over the corpus, p75
    // made boxes big enough that `delivery`'s serpentine chose a square
    // arrangement with 5 routed crossings (2 at the median); corpus conflicts
    // 75 at p75 against 72 at the median.
    const median = natural[Math.min(natural.length - 1, Math.floor(natural.length * 0.5))];
    const w = Math.round(Math.max(120, Math.min(200, median)));
    // (a near-square diamond, h ≥ 0.64 w, was tried: parcel gained a connector
    // through a shape and parcel, request and datastore ~9% more routed length
    // on the regression corpus, so decisions keep the wider 78 px row)
    let h = fam === 'diamond' ? 78 : 58;
    const widths = new Map<string, number>();
    for (const n of list) {
      const text = n.label || n.id;
      let bw = w;
      // a label that needs more than three lines at this width widens its box
      while (wrapText(text, bw - 26, FONT, 600).length > 3 && bw < MAX_W) bw += 16;
      widths.set(n.id, bw);
      const lines = Math.max(1, wrapText(text, bw - 26, FONT, 600).length);
      h = Math.max(h, Math.round(24 + lines * 19 + (fam === 'diamond' ? 20 : 0)));
    }
    for (const n of list) box.set(n.id, { w: widths.get(n.id)!, h });
  }
}

export function sizeOf(n: FlowNode): { w: number; h: number } {
  if (n.size) return n.size;
  const text = n.label || n.id;
  const w = Math.round(Math.max(MIN_W, Math.min(MAX_W, estimateTextWidth(text, FONT, 600) + 34)));
  const lines = Math.max(1, wrapText(text, w - 26, FONT, 600).length);
  const base = n.kind === 'decision' || n.kind === 'gate' ? 78 : n.kind === 'store' ? 72 : 58;
  return { w, h: Math.round(Math.max(base, 24 + lines * 19)) };
}

const DIRECTION: Record<string, Direction> = {
  TB: 'down', TD: 'down', BT: 'up', LR: 'right', RL: 'left',
};

export interface BuildOptions {
  /** mermaid direction word from the header */
  dir?: string;
  /**
   * The layout portfolio (OPTIMIZER-PORTFOLIO-1, `layout/compiler/plan/portfolio.ts`):
   * other rankings built and judged beside today's. On unless false.
   */
  portfolio?: boolean;
  /** fans drawn as buses (FANOUT-ROUTING-1, `layout/fanBus.ts`): on unless false */
  fanBus?: boolean;
  /** small grid sections seated against their feeder (LAYOUT-WORST-1, `seatGrids`): on unless false */
  seatGrids?: boolean;
  /** sections closed up along the flow (LAYOUT-LOOPS-1, `moves/arrange.ts`): on unless false */
  arrange?: boolean;
  /** loop-backs re-faced (LAYOUT-LOOPS-1, `layout/unloop.ts`): on unless false */
  unloop?: boolean;
  /**
   * A framed chart arranged whole, nest and all, beside the ranked build (`layout/nested.ts`): only when
   * asked for, by a caller that knows no reading direction was stated. The arrangement follows no one
   * axis, so a chart whose author wrote `LR` keeps the ranked build.
   */
  nested?: boolean;
  /** a portfolio candidate's early cut-off, read on the drawing as constructed (before the optimiser): internal */
  screen?: (built: Doc) => boolean;
  /** a portfolio candidate's promise: called with the first build's arrangement, unfinished; it throws to stop the build */
  probeArranged?: (arranged: Doc) => void;
  title?: string;
  /** `doc.meta.kind`, so the UI and the tests can name what was imported */
  kind?: string;
  /** connector routing for every edge; flowcharts stay orthogonal */
  routing?: EdgeRouting;
  /**
   * Replace the top-level placement pool. A mind map wants `tree`/`radial`,
   * which a flowchart deliberately excludes (see `candidates` below).
   */
  candidates?: { dir: Direction; algorithm: AlgorithmName | 'auto' }[];
  /**
   * Compact sections (M13): wrap a long or mostly empty framed arrangement
   * into lines, judged on the routed drawing — see `packLines` for what it
   * trades. On by default for up to 16 top-level sections (`COMPACT_SECTIONS`),
   * where it costs at most a few hundred milliseconds; `true` forces it on a
   * larger chart, `false` turns it off.
   */
  compactSections?: boolean;
  /**
   * Run the placement search even with no containers. A flowchart skips it —
   * an ungrouped chart is a plain ranked flow and mermaid's reading is right —
   * but a mind map has no groups at all and still needs the search.
   */
  searchAlways?: boolean;
  /**
   * The finishing pass (M16): re-seat each section's shapes by where their
   * outside partners are (P15) and snap near-miss alignments (D13), kept only
   * where the routed document holds. On by default; `false` skips it, for
   * measuring what it does.
   */
  seat?: boolean;
  /**
   * The macro arrangement of sections (M20, `layout/macro.ts`): proposed on
   * charts with at least `MACRO_SECTIONS` top-level sections and kept only
   * where it routes with fewer conflicts. On by default; `false` skips it.
   */
  macro?: boolean;
  /**
   * Coordinates along the rank inside frames and on a frameless flow (M21):
   * unset, the chart is built with balanced coordinates (Brandes & Köpf) and,
   * where they change a level, with the relaxed ones too, and the routed
   * documents decide; set, only that one is built.
   */
  coordinates?: 'balanced' | 'relaxed';
  /**
   * Decision-aware layering (M22, `BranchingOptions`): unset, a chart with
   * decisions is also built with each decision's south branch aligned and
   * its leaves and outcomes placed by the flowchart conventions, and the
   * routed documents decide; `false` turns it off, an object forces it.
   */
  branching?: false | BranchVariant;
  /**
   * The composition optimizer (A0 PR 6.8, `layout/compiler/moves/compose.ts`):
   * unset, the finished drawing is improved by the composition moves under a
   * deterministic budget and kept only when the review prefers it; `false`
   * skips it.
   */
  compose?: boolean;
  /**
   * The constructor (A0 PR 7.2, `layout/compiler/production.ts`): unset, the
   * compiler's and the legacy one both build the chart and the review judges
   * them; 'legacy' or 'compiler' forces one.
   */
  construct?: 'legacy' | 'compiler';
  /** room opened for short labels on the finished drawing (`roomForLabels`); on unless false */
  labelRoom?: boolean;
  /** sections snapped to a grid (M7, `snapGrid`); on unless false */
  grid?: boolean;
  /**
   * The layout plan (A0 PR 9.1, `layout/compiler/plan/`): the import makes it once per chart from
   * the measured features; a build without one plans for itself. Not a reader option.
   */
  plan?: LayoutPlan;
  /**
   * Compact legend mode: abbreviate verbose node labels into mnemonic codes (e.g. `S1`, `N2`)
   * before layout and emit a companion `table` legend node alongside the finished diagram.
   */
  compactLegend?: 'auto' | boolean;
}

/** Which of the decision-aware conventions a build applies (M22; `rows` M23). */
export interface BranchVariant { lateral: boolean; sinksLast: boolean; rows?: boolean }

/** Hues for connectors that cross between distinct top-level sections. */
const LINK_HUES = sectionHues(presetOf(DEFAULT_THEME));

/**
 * Colour each connector that crosses from one top-level section to another by
 * the section it leaves, while keeping intra-section and ungrouped edges cohesive.
 */
export function colourSectionLinks(nodes: Record<ID, DNode>, edges: Record<ID, DEdge>, order?: ID[]): void {
  const topOf = (id: ID | undefined): ID | null => {
    let n = id ? nodes[id] : undefined;
    if (!n) return null;
    const seen = new Set<ID>();
    while (n.parent && nodes[n.parent] && !seen.has(n.parent)) {
      seen.add(n.parent);
      n = nodes[n.parent];
    }
    return n.kind === 'group' ? n.id : null;
  };
  let sections = Object.values(nodes).filter((n) => n.kind === 'group' && !n.parent);
  // If one outer wrapper holds >= 2 nested subgraphs, descend one level so cross-tier links still colour.
  if (sections.length === 1) {
    const children = Object.values(nodes).filter((n) => n.kind === 'group' && n.parent === sections[0].id);
    if (children.length >= 2) sections = children;
  }
  if (sections.length < 2) return;
  const orderIdx = order ? new Map(order.map((id, i) => [id, i])) : null;
  const ordered = [...sections].sort((a, b) =>
    orderIdx ? (orderIdx.get(a.id) ?? 0) - (orderIdx.get(b.id) ?? 0) : (a.x - b.x || a.y - b.y),
  );
  const sectionSet = new Set(ordered.map((n) => n.id));
  const resolveSec = (id: ID | undefined): ID | null => {
    let cur = id ? nodes[id] : undefined;
    const seen = new Set<ID>();
    while (cur) {
      if (cur.kind === 'group' && sectionSet.has(cur.id)) return cur.id;
      if (!cur.parent || seen.has(cur.parent)) break;
      seen.add(cur.parent);
      cur = nodes[cur.parent];
    }
    return topOf(id);
  };
  const hueIdx = new Map(ordered.map((n, i) => [n.id, i]));
  for (const e of Object.values(edges)) {
    if (e.styleKey && e.styleKey !== 'default') continue;
    if (e.style?.stroke && !e.meta?.defaultFlowColor) continue;
    const a = resolveSec(e.from.node), b = resolveSec(e.to.node);
    if (!a || !b || a === b) continue;
    const idx = hueIdx.get(a) ?? 0;
    const meta = { ...(e.meta ?? {}), sectionHue: idx };
    delete (meta as Record<string, unknown>).defaultFlowColor;
    e.style = { ...(e.style ?? {}), stroke: LINK_HUES[idx % LINK_HUES.length], opacity: 0.85 };
    e.meta = meta;
  }
}

/** Shapes whose faces meet at a point, so connectors on one face share it. */
const VERTEX_KINDS = new Set<string>(['decision']);

/**
 * One connector per vertex of a decision diamond, where the diamond allows.
 *
 * Reported on the incident runbook — "also in the User impact? block". A port
 * is read off the geometry as the face pointing at the other end, and both of
 * `Ack in 5 min?`'s targets sit below it, so its "No", its "Yes" and the
 * escalation loop coming back all took the bottom vertex. A diamond's face
 * meets its neighbour at a single point, so nothing downstream can spread
 * them: three lines leave one apex a few pixels apart.
 *
 * Here each decision's ends (up to four) are given distinct vertices, choosing
 * the assignment that best agrees with where each connector is going — the
 * sum of the cosine between the vertex's outward direction and the direction
 * to the far end — preferring vertices that do not face away from their end,
 * relaxing that only when there is no other way to keep them apart. Past four
 * ends, the rest keep the face they pointed at.
 *
 * The agreement is judged on the routed connector (P9), not on the direction
 * to the far end: each end is routed from each vertex and costs its length
 * plus a bend charge. The cosine alone gave `Check 2?`'s "No" — to a shape up
 * and to the left — the west vertex, and pushed its "Yes", to a shape level
 * on the left, onto the south one: a loop down and back up where a straight
 * line was free. The cosine stays as a tie-break.
 */
/** Above this many connectors the import trades judged refinements for time. */
export const LARGE_EDGES = PROFILE.largeConnectors;

/**
 * The whole routings `spreadDiamondPorts` counts against are its first clean pass (LAYOUT-SPEED-1):
 * the repairs after it (out of foreign frames, round the perimeter, stubs and label room) were most
 * of each routing and hardly move what a vertex's end crosses.
 */
const DIAMOND_PASSES = { foreign: false } as const;

export function spreadDiamondPorts(
  nodes: Record<ID, DNode>, edges: Record<ID, DEdge>,
  /** ends whose port the author stated: they keep it, and their vertex is taken */
  keep: (e: DEdge, which: 'from' | 'to') => boolean = () => false,
): void {
  const NORMAL: Record<string, { x: number; y: number }> = {
    n: { x: 0, y: -1 }, e: { x: 1, y: 0 }, s: { x: 0, y: 1 }, w: { x: -1, y: 0 },
  };
  const ends = new Map<ID, { edge: DEdge; which: 'from' | 'to'; dir: { x: number; y: number } }[]>();
  const taken = new Map<ID, Set<string>>();
  for (const e of Object.values(edges)) {
    for (const which of ['from', 'to'] as const) {
      const self = nodes[e[which].node ?? ''];
      const other = nodes[e[which === 'from' ? 'to' : 'from'].node ?? ''];
      if (!self || !other || self === other || !VERTEX_KINDS.has(self.kind)) continue;
      if (keep(e, which)) {
        const port = e[which].port;
        if (port) (taken.get(self.id) ?? taken.set(self.id, new Set()).get(self.id)!).add(port);
        continue;
      }
      const dx = other.x + other.w / 2 - (self.x + self.w / 2);
      const dy = other.y + other.h / 2 - (self.y + self.h / 2);
      const len = Math.hypot(dx, dy) || 1;
      (ends.get(self.id) ?? ends.set(self.id, []).get(self.id)!).push({ edge: e, which, dir: { x: dx / len, y: dy / len } });
    }
  }
  const obstacles = Object.values(nodes).filter((n) => !n.hidden);
  const BEND = 60;
  /** a crossing costs what the corpus gate says it is worth: more than a detour */
  const CROSS = 150;
  /** a second end on one vertex (M22): more than a bend, less than a crossing */
  const SHARE = 100;
  type P = { x: number; y: number };
  /** proper crossings of two orthogonal polylines */
  const crossings = (a: P[], b: P[]): number => {
    let n = 0;
    for (let i = 1; i < a.length; i++) {
      for (let j = 1; j < b.length; j++) {
        const p = a[i - 1], q = a[i], r = b[j - 1], s = b[j];
        const ph = Math.abs(p.y - q.y) < 0.5, rh = Math.abs(r.y - s.y) < 0.5;
        if (ph === rh) continue;
        const [h0, h1, v0, v1] = ph ? [p, q, r, s] : [r, s, p, q];
        const x = v0.x, y = h0.y;
        if (x > Math.min(h0.x, h1.x) + 0.5 && x < Math.max(h0.x, h1.x) - 0.5
          && y > Math.min(v0.y, v1.y) + 0.5 && y < Math.max(v0.y, v1.y) - 0.5) n++;
      }
    }
    return n;
  };
  // every other connector as it would be drawn now, to count against
  let current: Record<string, P[]> = {};
  /** the whole drawing's [conflicts, bends] for the ports as they stand — the
   *  judge below reuses it instead of routing every connector again */
  let judged: [number, number] | null = null;
  // A large chart (over LARGE_EDGES connectors) scores a vertex by where its
  // end points, not by routing it: routed, a 157-connector chart spent 28 s
  // here alone. Below the size, nothing changes.
  const cheap = Object.keys(edges).length > LARGE_EDGES || leanRouting();
  if (!cheap) try {
    const all = Object.values(edges);
    const r = routeGraph(all, nodes, obstacles, DIAMOND_PASSES);
    current = Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v.points]));
    const g = geometryOfRoutes(all, nodes, current);
    judged = [g.crossings + g.overlaps, g.bends];
  } catch { current = {}; }
  const routes = new Map<string, P[]>();
  // The reading direction, read off the connectors themselves. A connector
  // going back against it is a return, and a return is the one that takes the
  // long way round ("a line up the side, not an arc across the middle"), so
  // its cost counts half: the forward branch is the one kept straight.
  let sx = 0, sy = 0;
  for (const e of Object.values(edges)) {
    const a = nodes[e.from.node ?? ''], b = nodes[e.to.node ?? ''];
    if (!a || !b) continue;
    sx += b.x + b.w / 2 - (a.x + a.w / 2); sy += b.y + b.h / 2 - (a.y + a.h / 2);
  }
  const alongX = Math.abs(sx) > Math.abs(sy), sign = (alongX ? sx : sy) >= 0 ? 1 : -1;
  const isTwoCycleReturn = (e: DEdge): boolean => {
    const a = nodes[e.from.node ?? ''], b = nodes[e.to.node ?? ''];
    if (!a || !b || !VERTEX_KINDS.has(b.kind) || VERTEX_KINDS.has(a.kind)) return false;
    const d = alongX ? (b.x + b.w / 2) - (a.x + a.w / 2) : (b.y + b.h / 2) - (a.y + a.h / 2);
    if (Math.abs(d) > Math.min(a.w, a.h) / 2) return false;
    return Object.values(edges).some((o) => o.from.node === b.id && o.to.node === a.id);
  };
  const twoCycleFromPort = (e: DEdge, toSide: string): DEdge['from']['port'] => {
    const a = nodes[e.from.node ?? ''], b = nodes[e.to.node ?? ''];
    if (!a || !b) return toSide as DEdge['from']['port'];
    const dx = b.x + b.w / 2 - (a.x + a.w / 2), dy = b.y + b.h / 2 - (a.y + a.h / 2);
    const len = Math.hypot(dx, dy) || 1, n = NORMAL[toSide];
    if (Math.abs(dx * n.x + dy * n.y) < 0.7 * len) return toSide as DEdge['from']['port'];
    return (Math.abs(dy) >= Math.abs(dx) ? 'e' : 's') as DEdge['from']['port'];
  };
  const isReturn = (e: DEdge): boolean => {
    const a = nodes[e.from.node ?? ''], b = nodes[e.to.node ?? ''];
    if (!a || !b) return false;
    if (isTwoCycleReturn(e)) return true;
    const d = alongX ? (b.x + b.w / 2) - (a.x + a.w / 2) : (b.y + b.h / 2) - (a.y + a.h / 2);
    return d * sign < -Math.min(a.w, a.h) / 2;
  };
  let mine = new Set<string>();
  /** Routed cost of one end leaving (or entering) by one vertex. */
  const costOf = (edge: DEdge, which: 'from' | 'to', side: string): number => {
    if (cheap) {
      const self = nodes[edge[which].node ?? ''], other = nodes[edge[which === 'from' ? 'to' : 'from'].node ?? ''];
      const dx = other.x + other.w / 2 - (self.x + self.w / 2), dy = other.y + other.h / 2 - (self.y + self.h / 2);
      const len = Math.hypot(dx, dy) || 1, n = NORMAL[side];
      // facing away from its end costs about the two bends of going round
      return (1 - (dx * n.x + dy * n.y) / len) * BEND * (isReturn(edge) ? 0.5 : 1);
    }
    const alsoFrom = which === 'to' && isTwoCycleReturn(edge);
    const trial: DEdge = {
      ...edge,
      ...(alsoFrom ? { from: { ...edge.from, port: twoCycleFromPort(edge, side), soft: true } } : {}),
      [which]: { ...edge[which], port: side, soft: undefined },
    };
    let pts;
    try { pts = routeEdge(trial, nodes, { obstacles, avoid: true }).points; } catch { return 1e6; }
    routes.set(`${edge.id}|${which}|${side}`, pts);
    let x = 0;
    for (const [id, o] of Object.entries(current)) if (!mine.has(id)) x += crossings(pts, o);
    let len = 0, bends = 0;
    for (let i = 1; i < pts.length; i++) {
      len += Math.abs(pts[i].x - pts[i - 1].x) + Math.abs(pts[i].y - pts[i - 1].y);
      if (i > 1) {
        const h0 = Math.abs(pts[i - 1].y - pts[i - 2].y) < 0.5, h1 = Math.abs(pts[i].y - pts[i - 1].y) < 0.5;
        if (h0 !== h1) bends++;
      }
    }
    // a return may be long; a crossing costs the same whoever makes it
    return (len + BEND * bends) * (isReturn(edge) ? 0.5 : 1) + CROSS * x;
  };
  for (const [self, list] of ends) {
    const busy = taken.get(self);
    const sides = ['n', 'e', 's', 'w'].filter((sd) => !busy?.has(sd));
    // More ends than vertices (M22): the overflow shares a vertex, on a lane
    // of its own (the router spreads two ends on one vertex a lane apart),
    // and pays for it — a shared vertex is the last resort, never a bunch of
    // four at one apex. Up to two per vertex, so up to eight ends.
    const cap = list.length > sides.length ? 2 : 1;
    if (list.length + (busy?.size ?? 0) < 2 || list.length > cap * sides.length) continue;
    mine = new Set(list.map((x) => x.edge.id));
    const cost = list.map((x) => Object.fromEntries(sides.map((sd) => [sd, costOf(x.edge, x.which, sd)])));
    // in units of one cosine: a vertex that saves a bend outweighs pointing
    // a little better
    const scale = BEND;
    let best: string[] | null = null;
    let bestScore = -Infinity;
    let floor = -0.05;
    const pickFrom = (i: number, used: string[], score: number): void => {
      if (i === list.length) {
        if (score > bestScore + 1e-9) { bestScore = score; best = [...used]; }
        return;
      }
      for (const sd of sides) {
        const shared = used.filter((u) => u === sd).length;
        if (shared >= cap) continue;
        const c = NORMAL[sd].x * list[i].dir.x + NORMAL[sd].y * list[i].dir.y;
        if (c < floor) continue;                       // not (much) facing away from the far end
        used.push(sd);
        // the ends of one decision crossing each other
        let mutual = 0;
        for (let j = 0; j < i; j++) {
          if (list[j].edge.id === list[i].edge.id) continue;
          const a = routes.get(`${list[i].edge.id}|${list[i].which}|${sd}`);
          const b = routes.get(`${list[j].edge.id}|${list[j].which}|${used[j]}`);
          if (a && b) mutual += crossings(a, b);
        }
        pickFrom(i + 1, used, score + c - (cost[i][sd] + CROSS * mutual + SHARE * shared) / scale);
        used.pop();
      }
    };
    // Prefer vertices that face their far end; when no such assignment gives
    // every end its own vertex, relax — a vertex at right angles to its
    // target, or even facing past it, reads better than three connectors
    // leaving one apex a few pixels apart. Measured: with uniform box sizes
    // `Ack in 5 min?` had no strict assignment and fell back to n, s, s, s.
    // With the routed cost in the score, a vertex facing away from its end
    // pays for the loop it draws, so every assignment is open: the floor
    // ladder (-0.05, -0.5, -1.01) kept the better one out (a "No" that goes
    // round by the east vertex in two bends, against a "Yes" looping by the
    // south in three).
    floor = -1.01;
    pickFrom(0, [], 0);
    if (!best) continue;
    // a shared vertex is judged on the whole routed drawing (P9): each end's
    // cost above is its own, and two ends on one vertex can still meet on
    // the way out; kept only with no more crossings and shared tracks, and
    // no more bends, than the faces the ends pointed at
    const was = cap > 1 ? list.map(({ edge, which }) => edge[which]) : null;
    const judgeAll = (): [number, number] => {
      const all = Object.values(edges);
      try {
        const r = routeGraph(all, nodes, obstacles, DIAMOND_PASSES);
        const g = geometryOfRoutes(all, nodes, Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v.points])));
        return [g.crossings + g.overlaps, g.bends];
      } catch { return [Infinity, Infinity]; }
    };
    const before = was && !cheap ? (judged ?? judgeAll()) : null;
    const changed = (best as string[]).some((sd, i) => list[i].edge[list[i].which].port !== sd);
    (best as string[]).forEach((sd, i) => {
      const { edge, which } = list[i];
      if (which === 'to' && isTwoCycleReturn(edge)) {
        edge.from = { ...edge.from, port: twoCycleFromPort(edge, sd), soft: true };
      }
      edge[which] = { ...edge[which], port: sd as DEdge['from']['port'] };
    });
    if (was && before) {
      const after = judgeAll();
      if (after[0] > before[0] || (after[0] === before[0] && after[1] > before[1])) {
        list.forEach(({ edge, which }, i) => { edge[which] = was[i]; });
        judged = before;
      } else judged = after;
    } else if (changed) judged = null;
  }
}

/**
 * IR → Doc, with the container tree intact.
 *
 * Containers are laid out deepest-first, so a frame is only sized once its own
 * contents are settled — the same order `layout/engine.ts` uses, run here
 * rather than delegated because a `direction TB` inside an `LR` chart needs a
 * per-container call and one whole-graph run cannot express it.
 */
/**
 * Up to this many top-level sections, compact sections run by default. The
 * one shared track it used to leave on aircraft is gone (a connector into a
 * shape under its frame's title may now change face), and the search is a
 * few hundred milliseconds there; past it the search is cut down and the
 * time grows, so a bigger chart asks for it explicitly.
 */
export const COMPACT_SECTIONS = CAPABILITIES.compact.defaultMaxTopItems;

/**
 * The finishing pass (M16: seating by outside partners, alignment) runs on
 * charts up to this many shapes; past it the routings it judges by cost more
 * than the import itself.
 */
export const FINISH_SHAPES = CAPABILITIES.finishing.maxShapes;

/** The macro arrangement (M20) is proposed on charts with at least this many top-level sections. */
export const MACRO_SECTIONS = CAPABILITIES.macro.minSections;
/** A macro arrangement may be at most this much longer, routed, than the one it replaces. */
const MACRO_LENGTH = 1.25;
/** …and its page at most this much larger, plus the share of conflicts it removes. */
const MACRO_AREA = 1.2;
/** Macro proposals that route best on the stand-in, judged as the canvas routes them. */
const MACRO_FINALISTS = 2;
/** Macro proposals routed on the stand-in, best first by straight-line crossings and shapes struck. */
const MACRO_ROUTED = 8;
/**
 * M28: macro proposals the review ranks best unfinished, finished beside the
 * judge's pick and decided by the review (`finishFlow`).
 */
const MACRO_REVIEWED = 2;
/**
 * M32: the second is finished only when its unfinished review is within this
 * factor of the first's — a near tie the unfinished drawing cannot decide
 * (`x-microservices-td-3`: 13.86 and 14.90 unfinished, 14.91 and 11.12
 * finished). Ranking by the line-broken review instead changes nothing on
 * the 79: line breaks move no shortlisted proposal's first place.
 */
const MACRO_NEAR = 1.1;
/**
 * M33: the review's shortlist admits near-misses — proposals that route, on
 * the stand-in, to up to this many times the old arrangement's conflicts
 * (not only fewer), then judged finished. Measured over the 79 (every routed
 * proposal finished and reviewed, 28 macro calls, 140 proposals): on 102 of
 * 379 pairs the stand-in's conflicts and the finished review disagree on
 * which is better; `x-swimlane-lr-3`'s 6.07 routes to 7 against 5 on the
 * stand-in and 2 against 4 crossings finished.
 */
const MACRO_NEAR_MISS = 1.5;
/** …and a review pick is finished when its unfinished review is within this factor of the old arrangement finished (lr-3: 8.96 against 8.60). */
const MACRO_TRY = 1.1;
/**
 * …and only when the old arrangement, finished, still routes to more than
 * this many crossings and shared tracks: below it the arrangement is not what
 * is left to fix. Measured: at 1, `gen-arch-b` (one crossing) paid +120 ms
 * for no change, and `gen-arch-td-b` (three) took a pick the review scores
 * 2.54 → 1.43 for +5 % length (the finishing pin in `seatAffinity.test`) and
 * a connector read out of order (bench `read` 1 → 0.97) at +170 ms.
 */
const MACRO_SETTLED = 3;
/** …and a review pick may route at most this much longer than the old arrangement, finished, unless with fewer bends (P6). */
const MACRO_LENGTH_SLACK = 0.05;
/** …unless its finished review is at most this share of the old one's. */
const MACRO_GAIN = 0.75;
/** …and the review's shortlist admits proposals this much longer on the stand-in (the length then judged finished). */
const MACRO_LENGTH_REVIEWED = 1.5;
/**
 * …only while the old arrangement, finished, has more than this many
 * crossings and shared tracks left: a length trade is worth judging only
 * there (`gen-arch-td-a`, four left, paid +250 ms for two longer proposals
 * the review then refused).
 */
const MACRO_LONG_BAR = 6;
/**
 * …and kept only by a clear margin: a tenth of the penalty and one crossing
 * more (4 points). The finishing pass (seating, reordering, gutters) then
 * moves either drawing by about that much, so a smaller gain is noise
 * (measured: `x-swimlane-lr-3` 35.0 → 32.5 unfinished, 14.7 → 17.2
 * finished; `gen-arch-b` 8 → 5 unfinished, the same crossings and 16 %
 * longer finished).
 */
const MACRO_MARGIN = 0.9;
/**
 * Frames on more distinct edges than before (P7) are paid for in conflicts:
 * one more edge for every this many crossings and shared tracks removed.
 */
const MACRO_EDGE_WORTH = 2;

/** Air beside a gutter's outermost lanes, both sides together (P14): the frame-border keep-away each side. */
const GUTTER_MARGIN = 32;
/** A widened arrangement may be at most this much longer, routed. */
const GUTTER_LENGTH = 1.1;

/** Length of a segment inside a rectangle, px. */
function insideLength(a: { x: number; y: number }, b: { x: number; y: number }, r: { x: number; y: number; w: number; h: number }): number {
  const x0 = r.x + 2, x1 = r.x + r.w - 2, y0 = r.y + 2, y1 = r.y + r.h - 2;
  if (x1 <= x0 || y1 <= y0) return 0;
  let t0 = 0, t1 = 1;
  const dx = b.x - a.x, dy = b.y - a.y;
  const sides: [number, number][] = [[-dx, a.x - x0], [dx, x1 - a.x], [-dy, a.y - y0], [dy, y1 - a.y]];
  for (const [p, q] of sides) {
    if (p === 0) { if (q < 0) return 0; continue; }
    const t = q / p;
    if (p < 0) { if (t > t1) return 0; if (t > t0) t0 = t; } else { if (t < t0) return 0; if (t < t1) t1 = t; }
  }
  return t1 > t0 ? (t1 - t0) * Math.hypot(dx, dy) : 0;
}

/** What one build reports to `docOfFlowIR`, which may build twice (M21). */
interface FlowBuild {
  /** coordinates along the rank inside frames and on a frameless flow */
  coordinates: 'balanced' | 'relaxed';
  /** decision-aware layering on the balanced levels (M22), or none */
  branching?: BranchVariant | null;
  /** the arrangement's geometry, to tell two builds that place every shape alike */
  key?: string;
  /** set when some level's balanced coordinates differ from the relaxed ones */
  differs: boolean;
  /** the routed judgement of a document this build made (`judged`, memoised, plus the aspect term) */
  judge: ((d: Doc) => Verdict) | null;
  /** the arranged document with its line breaks, before the macro arrangement and finishing */
  arranged: (() => Doc) | null;
  /** the shipped document: macro arrangement, line breaks and finishing on the arrangement */
  finish: (() => Doc) | null;
  /** a finished relaxed document with its untouched frames given balanced interiors, if that routes better */
  swap: ((d: Doc) => Doc) | null;
}

// (the variants and balanced-coordinates bounds, `BALANCED_FULL_SHAPES` 32 and
// `BALANCED_MAX_SECTIONED` 48, are the planner's capabilities: `plan/profile.ts`)

/**
 * Points for a pair of connectors with a shape in common that cross away from
 * it (M23's hops), in the judge's penalty. Ours, measured on the review set
 * (A0 §11): the review's crossing count leaves such pairs out, and at a full
 * crossing's 4 the judge traded a real crossing for a hop (`x-microservices-lr-3`
 * 14 → 15 crossings); at 1 or 2 it takes the hop out only where nothing it
 * counts gets worse (`x-microservices-lr-2`, `x-erd-td-2`); 2 is the larger.
 */
const HOP_WEIGHT = 2;

/**
 * A line break (M13) buys a smaller page; it may cost the judge's penalty at
 * most this much — one crossing (4). Ours, measured: `gen-arch-td-a` breaks
 * for +0.5 (two border rides; 35 % less page, the trade M13 pinned), while
 * `x-etl-lr-2`'s break, +6 (three hops more), is refused — review 2.52 → 0.72.
 */
const LINE_SLACK = 4;

/**
 * No larger a page (content box) than this × the relaxed one's: balanced
 * coordinates are narrower inside a frame, so a much larger page is an
 * arrangement choice flipped — on `aircraft`, the plain staircase instead of
 * M13's line breaks (a product decision, PROGRESS.md M16), which this step
 * may not undo. `x-erd-lr-3` takes 1.10 × the page for 4 fewer crossings.
 */
const BALANCED_AREA = 1.25;

/**
 * Balanced coordinates (M21) are a candidate, not a rule: the arrangement
 * passes after the layered step make discrete choices (fold, compaction,
 * macro arrangement, seating) that a few pixels inside a frame can flip, and
 * a frame interior that reads better can still lose the chart (measured on
 * the review set: forced everywhere, state charts 6.66 → 3.44 but
 * `x-microservices-lr-3` 22.2 → 34.9). So the chart is built with balanced
 * coordinates and, when any level comes out differently, with the relaxed
 * ones too, and the routed documents decide (P9).
 */
const balancedWins = (a: Verdict, b: Verdict): boolean =>
  a.conflicts <= b.conflicts && a.titles <= b.titles && a.labelHits <= b.labelHits && a.area <= BALANCED_AREA * b.area
  && (a.penalty < b.penalty || (a.penalty === b.penalty
    && (a.bends < b.bends || (a.bends === b.bends && a.length <= b.length))));

/**
 * The decision-aware variants worth building for this chart (M22): the
 * aligned south branches always (when some decision has two branches or
 * more), lateral leaves when some decision has a leaf fed by it alone and
 * another branch to carry on with, sinks last when some sink is fed only by
 * decisions.
 */
export function branchVariants(ir: FlowGraphIR): BranchVariant[] {
  const outs = new Map<string, Set<string>>();
  const ins = new Map<string, Set<string>>();
  for (const e of ir.edges) {
    if (e.from === e.to) continue;
    (outs.get(e.from) ?? outs.set(e.from, new Set()).get(e.from)!).add(e.to);
    (ins.get(e.to) ?? ins.set(e.to, new Set()).get(e.to)!).add(e.from);
  }
  const isDecision = (id: string): boolean => ir.nodes.get(id)?.kind === 'decision';
  // same level only: the layered step sees one container's children at a time
  const sameLevel = (a: string, b: string): boolean => (ir.nodes.get(a)?.parent ?? null) === (ir.nodes.get(b)?.parent ?? null);
  let branches = false, lateral = false, sinks = false, rows = false;
  for (const [id, kids] of outs) {
    if (!isDecision(id)) continue;
    const level = [...kids].filter((k) => sameLevel(id, k));
    if (level.length < 2) continue;
    branches = true;
    if (level.some((k) => !outs.get(k)?.size && ins.get(k)?.size === 1)) lateral = true;
    // M23: a two- or three-way decision (the layered step decides which of
    // its outcomes can stand on its row; none, and the variant arranges as
    // the plain one and is not finished)
    if (level.length <= 3) rows = true;
  }
  if (!branches) return [];
  for (const [id, from] of ins) {
    if (!outs.get(id)?.size && [...from].every((f) => isDecision(f) && sameLevel(f, id))) sinks = true;
  }
  const out: BranchVariant[] = [{ lateral: false, sinksLast: false }];
  if (lateral) out.push({ lateral: true, sinksLast: false });
  if (sinks) out.push({ lateral: false, sinksLast: true });
  if (lateral && sinks) out.push({ lateral: true, sinksLast: true });
  if (rows) out.push({ lateral: false, sinksLast: false, rows: true });
  if (rows && sinks) out.push({ lateral: false, sinksLast: true, rows: true });
  return out;
}

/** A variant that puts the outcomes on fewer rows may be this much longer, routed, at equal penalty and bends (M22). */
const OUTCOME_LENGTH = 1.05;

/**
 * Distinct rows (columns, across a left-to-right chart) the outcomes stand
 * on: the shapes nothing leaves, centres within 4 px counted as one.
 */
function outcomeRows(d: Doc, dir?: string): number {
  const across = /^(LR|RL)$/i.test(dir ?? '');
  const leaving = new Set(Object.values(d.edges).map((e) => e.from.node));
  const at: number[] = [];
  for (const n of Object.values(d.nodes)) {
    if (n.kind === 'group' || n.hidden || leaving.has(n.id)) continue;
    const c = across ? n.x + n.w / 2 : n.y + n.h / 2;
    if (!at.some((v) => Math.abs(v - c) <= 4)) at.push(c);
  }
  return at.length;
}

/** A build's name in the shadow judge's report (A0 PR 2): its coordinates and decision variant. */
const buildName = (b: FlowBuild): string => b.coordinates + (b.branching
  ? `:${[b.branching.rows ? 'rows' : b.branching.lateral ? 'lateral' : 'aligned', b.branching.sinksLast ? 'sinks' : ''].filter(Boolean).join('+')}`
  : '');

export interface LegendEntry { code: string; id: string; group: string; fullText: string }

function applyCompactLegend(rawIr: FlowGraphIR, mode?: 'auto' | boolean): { ir: FlowGraphIR; entries: LegendEntry[] } {
  if (!mode) return { ir: rawIr, entries: [] };
  const nodes = [...rawIr.nodes.values()];
  if (mode === 'auto') {
    const veryLong = nodes.filter((n) => (n.label ?? '').length > 44).length;
    const longish = nodes.filter((n) => (n.label ?? '').length > 36).length;
    if (veryLong < 3 && !(nodes.length >= 6 && longish >= Math.ceil(nodes.length * 0.25))) {
      return { ir: rawIr, entries: [] };
    }
  }
  const threshold = mode === true ? 28 : 36;
  const groupPrefix = new Map<string, string>();
  const usedPrefixes = new Set<string>(['N']);
  let gIdx = 1;
  for (const [gid, g] of rawIr.groups) {
    const words = (g.title || gid).replace(/[^A-Za-z0-9\s]/g, ' ').trim().split(/\s+/).filter(Boolean);
    let p = words.length >= 2 ? (words[0][0] + words[1][0]).toUpperCase() : (words[0]?.slice(0, 2).toUpperCase() || `S${gIdx}`);
    while (usedPrefixes.has(p)) p = `S${gIdx++}`;
    usedPrefixes.add(p);
    groupPrefix.set(gid, p);
  }
  const counters = new Map<string, number>();
  const entries: LegendEntry[] = [];
  const nextNodes = new Map<string, FlowNode>();
  for (const [id, n] of rawIr.nodes) {
    const text = (n.label ?? '').trim();
    if (text.length <= threshold) {
      nextNodes.set(id, n);
      continue;
    }
    const pref = (n.parent && groupPrefix.get(n.parent)) ?? 'N';
    const seq = (counters.get(pref) ?? 0) + 1;
    counters.set(pref, seq);
    const code = `${pref}${seq}`;
    const words = text.split(/\s+/).filter(Boolean);
    const shortWords = words.slice(0, 2).join(' ');
    const compactLabel = shortWords.length <= 16 ? `${code}: ${shortWords}` : code;
    const groupTitle = (n.parent && rawIr.groups.get(n.parent)?.title) || 'Diagram';
    entries.push({ code, id, group: groupTitle, fullText: text });
    nextNodes.set(id, { ...n, label: compactLabel });
  }
  if (!entries.length) return { ir: rawIr, entries: [] };
  return { ir: { ...rawIr, nodes: nextNodes }, entries };
}

function attachLegendTable(doc: Doc, entries: LegendEntry[]): Doc {
  if (!entries.length) return doc;
  const MARGIN = 48, GAP = 48;
  let maxX = 0, maxY = 0;
  for (const n of Object.values(doc.nodes)) {
    if (n.hidden) continue;
    maxX = Math.max(maxX, n.x + n.w);
    maxY = Math.max(maxY, n.y + n.h);
  }
  const rows = [
    'Code | Section | Description',
    ...entries.map((e) => `${e.code} | ${e.group.replace(/\|/g, '/')} | ${e.fullText.replace(/\|/g, '/')}`),
  ];
  const longest = Math.max(...entries.map((e) => e.fullText.length + e.group.length + e.code.length));
  const w = Math.min(480, Math.max(260, Math.round(longest * 6.8 + 64)));
  const h = Math.round(40 + entries.length * 26);
  const placeBelow = maxX > maxY * 1.6;
  const x = placeBelow ? MARGIN : Math.round(maxX + GAP);
  const y = placeBelow ? Math.round(maxY + GAP) : MARGIN;
  const legendNode: DNode = {
    id: '__legend__',
    kind: 'table',
    x,
    y,
    w,
    h,
    text: 'Legend',
    body: rows.join('\n'),
    styleKey: 'table',
    layer: 'base',
    meta: { role: 'legend' },
  };
  const nodes = { ...doc.nodes, __legend__: legendNode };
  const order = [...doc.order, '__legend__'];
  return {
    ...doc,
    nodes,
    order,
    width: Math.max(doc.width, x + w + MARGIN),
    height: Math.max(doc.height, y + h + MARGIN),
    meta: { ...(doc.meta ?? {}), legend: entries },
  };
}

/**
 * The import's work budget (LAYOUT-SPEED-1), in the effort meter's estimated µs (`engine/effort.ts`,
 * deterministic, never the clock). Past it the import stops refining: no further portfolio
 * candidate, decision variant or relaxed rival, optimiser, seating, label room, section closing,
 * fan buses or loop re-facing — whatever is drawn by then ships. Set above every review chart
 * (the most, x-microservices-td-3, estimates ~18 M): a dense 14-shape clique estimated 30–90 M.
 */
export const IMPORT_EFFORT = 20_000_000;
let importDepth = 0;
let importEffort0 = 0;
/** True once this import has spent its work budget; from then on it routes lean (`setLeanRouting`). */
const overBudget = (): boolean => {
  if (effortDone() - importEffort0 <= IMPORT_EFFORT) return false;
  setLeanRouting(true);
  return true;
};

export function docOfFlowIR(ir: FlowGraphIR, given: BuildOptions = {}): Doc {
  return withImportBudget(() => docOfFlowIROnce(ir, given));
}

/**
 * Run `f` under one import budget: the outermost call opens it, and every import inside (Tidy
 * lays a chart out on both axes) spends from it.
 */
export function withImportBudget<T>(f: () => T): T {
  const top = importDepth === 0;
  if (top) importEffort0 = effortDone();
  const wasLean = top ? setLeanRouting(false) : false;
  importDepth++;
  try {
    return f();
  } finally {
    importDepth--;
    if (top) setLeanRouting(wasLean);
  }
}

function docOfFlowIROnce(ir: FlowGraphIR, given: BuildOptions): Doc {
  // a very large chart is drawn the plain way: every judged refinement routes it again (`VERY_LARGE`)
  const options: BuildOptions = ir.nodes.size > VERY_LARGE.shapes || ir.edges.length > VERY_LARGE.connectors
    ? { ...given, portfolio: false, arrange: false, fanBus: false, unloop: false, seat: false, compose: false, construct: 'legacy', compactSections: false, coordinates: 'relaxed', macro: false, branching: false, labelRoom: false, grid: false,
      candidates: [{ dir: DIRECTION[(given.dir ?? 'TD').toUpperCase()] ?? 'down', algorithm: 'layered' }] }
    : given;
  // one import: a connector searched again in a window nothing changed in is searched once (A0 PR 7.8)
  // a fan (one shape to three or more beyond one of its faces, or three or more into one) drawn as
  // a bus — one trunk, short drops — where that strikes, confuses and clutters nothing more
  // (`layout/fanBus.ts`); on the drawing the portfolio chose, so its guards judge like with like
  return withWindowMemo(() => {
    // the portfolio's pick, its sections closed up along the flow where the review prefers it
    // (`moves/arrange.ts`): once, on the drawing that ships, not per candidate
    const picked = nestedRival(ir, options, portfolioDoc(ir, options));
    const d = options.arrange === false || portfolioDepth > 0 || overBudget() ? picked : arrangeSections(picked, options.dir);
    const bused = options.fanBus === false || overBudget() ? d : judgedFanBuses(d, (x) => evaluateOnce(x, options.dir).penalty);
    // connectors that run past their target and back, re-faced where the review prefers it (`layout/unloop.ts`)
    const judge = (x: Doc) => {
      const ev = evaluateOnce(x, options.dir);
      return {
        routes: ev.routes, whole: ev.penalty.score + reviewOnlyPoints(ev.measures.review), struck: ev.penalty.bands.struck,
        crossings: ev.measures.crossings + ev.measures.hops, feasible: Object.values(ev.penalty.feasibility).reduce((s, v) => s + v, 0),
      };
    };
    if (options.unloop === false || portfolioDepth > 0 || overBudget()) return bused;
    // then connectors crossed by others, on a poor drawing, re-faced where it crosses less
    // (a chart over `UNLOOP_SHAPES` shapes: both, judged locally, then once globally)
    const unlooped = unloopedDoc(bused, judge);
    if (overBudget()) return unlooped;
    const uncrossed = uncrossedDoc(unlooped, judge);
    return overBudget() ? uncrossed : bigRefacedDoc(uncrossed, judge);
  });
}

/** A framed drawing the review scores under this keeps the ranked build (ours). */
export const NESTED_SETTLED = 4;
/** Steps of the climb from the best proposal, and the neighbours drawn and reviewed at each (ours). */
export const NESTED_ROUNDS = 3;
export const NESTED_NEAR = 5;

/** What a connector running up or to the left costs an arrangement (ours). */
const NESTED_BACK = 0.6;
/** What it costs when the shapes the chart starts from (users, clients) sit at the foot of the page: a page is read from its head (ours). */
const NESTED_FOOT = 6;
/**
 * Seeded runs of the arrangement search, half reading down and half across: each is
 * drawn and routed, so a chart with more connectors gets fewer (ours; `NESTED_WORK` connectors in all).
 */
const NESTED_RUNS = [10, 28] as const;
const NESTED_WORK = 560;

/**
 * The best arrangement of the chart as a whole, or null: a pure function of the chart and its sizes.
 * A tidy tries both axes for one chart and the answer is the same for each, so the last one is kept.
 * A kept answer charges the work it took: the import's budget reads the same whether or not it was
 * asked before.
 */
let nestedLast: { key: string; best: Doc | null; effort: number } | null = null;
function nestedBest(ir: FlowGraphIR, options: BuildOptions, leaves: NestLeaf[], frames: NestFrame[]): Doc | null {
  const opts: BuildOptions = { ...options, dir: 'TD' };
  const key = JSON.stringify([opts, leaves, ir], (_k, v) => (v instanceof Map ? [...v] : v));
  if (nestedLast?.key === key) {
    addEffort(nestedLast.effort);
    return nestedLast.best && structuredClone(nestedLast.best);
  }
  const effort0 = effortDone();
  const entered = new Set(ir.edges.map((e) => e.to));
  const starts = [...new Set(ir.edges.map((e) => e.from))].filter((id) => !entered.has(id) && !ir.nodes.get(id)?.parent);
  /** Do the shapes outside every frame that nothing leads to sit, on average, in the lower part of the page? */
  const fromFoot = (boxes: Record<string, { y: number; h: number }>): boolean => {
    const all = Object.values(boxes), at = starts.flatMap((id) => (boxes[id] ? [boxes[id].y + boxes[id].h / 2] : []));
    if (!at.length) return false;
    const top = Math.min(...all.map((b) => b.y)), foot = Math.max(...all.map((b) => b.y + b.h));
    return at.reduce((s, v) => s + v, 0) / at.length > top + (foot - top) * 0.6;
  };
  const scoreOf = (d: Doc): number => {
    const e = evaluateOnce(d);
    // whichever axis it reads along, down or to the right: not a page read from its foot
    let back = 0;
    for (const { from, to } of Object.values(d.edges)) {
      const a = d.nodes[from.node ?? ''], b = d.nodes[to.node ?? ''];
      if (!a || !b) continue;
      const dx = b.x + b.w / 2 - (a.x + a.w / 2), dy = b.y + b.h / 2 - (a.y + a.h / 2);
      if ((Math.abs(dx) > Math.abs(dy) ? dx : dy) < 0) back++;
    }
    return Object.values(e.penalty.feasibility).reduce((s, v) => s + v, 0) * 1e3 + e.penalty.score + reviewOnlyPoints(e.measures.review) + NESTED_BACK * back + (fromFoot(d.nodes) ? NESTED_FOOT : 0);
  };
  let lead: { d: Doc; p: NestProposal; from: NestSearch; score: number } | null = null;
  const take = (ps: NestProposal[], from: NestSearch): void => {
    for (const p of ps.map((q) => (fromFoot(Object.fromEntries(q.boxes)) ? from.flipped(q) : q))) {
      if (overBudget()) return;
      const d = flowDocOfBoxes(ir, opts, p.boxes, p.boxes);
      const score = scoreOf(d);
      if (!lead || score < lead.score) lead = { d, p, from, score };
    }
  };
  const runs = Math.max(NESTED_RUNS[0], Math.min(NESTED_RUNS[1], Math.round(NESTED_WORK / ir.edges.length)));
  for (const a of ['TD', 'LR']) {
    const search = nestedSearch(leaves, frames, ir.edges, a, Math.ceil(runs / 2));
    take(search.proposals, search);
  }
  // then from the best one, a few moves at a time, on the review itself
  for (let round = 0; round < NESTED_ROUNDS && lead && !overBudget(); round++) {
    const { from, p } = lead as { from: NestSearch; p: NestProposal };
    const { score } = lead as { score: number };
    take(from.near(p, NESTED_NEAR, round + 1), from);
    if ((lead as { score: number }).score >= score) break;
  }
  const d = (lead as { d: Doc } | null)?.d ?? null;
  const best = d && options.labelRoom !== false && !overBudget() ? roomForLabels(d) : d;
  // an unfinished search is this import's, not the chart's
  nestedLast = overBudget() ? null : { key, best: best && structuredClone(best), effort: effortDone() - effort0 };
  return best;
}

/**
 * The ranked build against the chart arranged whole (`layout/nested.ts`): on a poor framed drawing
 * the best arrangement ships only when the review prefers it by its whole score, it crosses no more
 * lines and nothing more is struck or infeasible.
 */
function nestedRival(ir: FlowGraphIR, options: BuildOptions, today: Doc): Doc {
  if (!options.nested || options.candidates || portfolioDepth > 0 || overBudget() || today.meta?.legend) return today;
  const frames: NestFrame[] = [...ir.groups.values()].map((g) => ({ id: g.id, parent: g.parent, title: g.title }));
  const leaves: NestLeaf[] = [...ir.nodes.values()].map((n) => ({ id: n.id, parent: n.parent ?? null, w: today.nodes[n.id]?.w ?? 0, h: today.nodes[n.id]?.h ?? 0 }));
  if (!isNested(leaves, frames, ir.edges) || leaves.some((l) => !l.w || !l.h)) return today;
  const read = (d: Doc): { whole: number; infeasible: number; struck: number; crossed: number } => {
    const { penalty, measures } = evaluateOnce(d);
    return {
      whole: penalty.score + reviewOnlyPoints(measures.review),
      infeasible: Object.values(penalty.feasibility).reduce((s, v) => s + v, 0),
      struck: penalty.bands.struck,
      crossed: measures.crossings + measures.hops,
    };
  };
  const was = read(today);
  if (was.whole < NESTED_SETTLED) return today;
  const best = nestedBest(ir, options, leaves, frames);
  if (!best) return today;
  const now = read(best);
  return now.whole < was.whole && now.infeasible <= was.infeasible && now.struck <= was.struck && now.crossed <= was.crossed ? best : today;
}

/** What the last import's portfolio tried and kept (tools and tests). */
/** `considered`: the candidates the chart's budget admits, most promising first; `tried`: those built whole */
export let lastPortfolio: { differ: string[]; considered: string[]; tried: string[]; pick: string } = { differ: [], considered: [], tried: [], pick: 'today' };

/**
 * The portfolio's budget (deterministic: read off the chart and today's build of it, never
 * the clock). Measured over the review set and the corpus (OPTIMIZER-PORTFOLIO-1):
 * - charts past `PORTFOLIO_SHAPES` shapes are not probed: every candidate is a whole import
 *   again, and on large sectioned charts that is seconds;
 * - a drawing the review already scores under `PORTFOLIO_SETTLED` is kept as it is (the
 *   candidates found almost nothing below it);
 * - the candidates built besides today's cost at most `PORTFOLIO_WORK` connectors routed in
 *   all, at today's build's own routing work each (`routingWorkDone`).
 */
export const PORTFOLIO_SHAPES = 40;
export const PORTFOLIO_SETTLED = 1;
export const PORTFOLIO_WORK = 1000;
/**
 * LAYOUT-WORST-1: a drawing the review scores this badly gets every ranking, whatever its routing
 * work, up to `PORTFOLIO_SHAPES_POOR` shapes — effort where the reader is worst served
 * (microservice and swimlane charts at 10–19; on the corpus only `dense`, already in budget).
 */
export const PORTFOLIO_POOR = 10;
export const PORTFOLIO_SHAPES_POOR = 60;
export function portfolioBudget(score: number, work: number, shapes = 0): number {
  if (typeof process !== 'undefined' && process.env?.PORTFOLIO_MAX !== undefined) return Number(process.env.PORTFOLIO_MAX);
  if (score < PORTFOLIO_SETTLED) return 0;
  if (score >= PORTFOLIO_POOR) return PORTFOLIO.length;
  if (shapes > PORTFOLIO_SHAPES) return 0;
  return Math.min(PORTFOLIO.length, Math.floor(PORTFOLIO_WORK / Math.max(1, work)));
}

/**
 * A portfolio candidate that reads worse than today's drawing whatever its total: its flow
 * runs less along the declared axis (D12c's share down by more than `PORTFOLIO_AXIS_SLACK`),
 * or more of its labels float or sit nearer another connector than their own (D5, D5c).
 * Measured: x-state-lr-2's width-bounded ranking scored 5.52 → 2.77 on one crossing fewer
 * while turning a declared left-to-right chart into one read bottom to top (share 0.46 → 0.21).
 * (A candidate with more crossings, hops included, is refused beside it in `portfolioDoc`.)
 */
export const PORTFOLIO_AXIS_SLACK = 0.05;
export function portfolioReadsWorse(alt: ReviewReport | null | undefined, today: ReviewReport | null | undefined): boolean {
  if (!alt || !today) return false;
  if (alt.flowShare !== undefined && today.flowShare !== undefined && alt.flowShare < today.flowShare - PORTFOLIO_AXIS_SLACK) return true;
  const labels = (r: ReviewReport): number => (r.defects.D5_chip_far?.length ?? 0) + (r.defects.D5c_chip_ambiguous?.length ?? 0);
  return labels(alt) > labels(today);
}

/** A candidate's build stopped by its screen (`BuildOptions.screen`). */
class CandidateScreened extends Error {}
/** A candidate's promise, read off its unfinished arrangement (`portfolioDoc`). */
class ArrangedProbe extends Error { score: number; constructor(score: number) { super('arranged'); this.score = score; } }

/**
 * Portfolio candidates built whole, by connector count (LAYOUT-SPEED-1): each full build is an
 * import again, and on the poor sectioned charts the candidates were four fifths of the import.
 * Each candidate is first arranged only (a quarter of a build) and scored unfinished; the most
 * promising are built in that order, at most `PORTFOLIO_FULL_WORK / connectors` of them (at least
 * one). Measured on the review set: every candidate that shipped was the most promising one.
 */
export const PORTFOLIO_FULL_WORK = 60;

/** An import inside an import (Tidy's pipeline, a views page) takes its caller's portfolio, not its own. */
let portfolioDepth = 0;

/**
 * OPTIMIZER-PORTFOLIO-1: today's build, then each ranking of the portfolio that would
 * draw this chart differently (`probedBuild`), within the chart's budget
 * (`portfolioBudget`), each built whole and judged finished by the review's measure
 * (`comparePenalty`: feasibility, then the score); the best ships, today's on a tie.
 * Off when a tool has installed its own ranking or the caller says so.
 */
function portfolioDoc(ir: FlowGraphIR, options: BuildOptions): Doc {
  // a caller with its own placement pool (a mind map's tree and radial) is not ranked in layers
  if (options.portfolio === false || options.candidates || portfolioDepth > 0 || layeredStrategy() || ir.nodes.size > PORTFOLIO_SHAPES_POOR) {
    if (portfolioDepth === 0) lastPortfolio = { differ: [], considered: [], tried: [], pick: 'today' };
    return importedDoc(ir, options);
  }
  portfolioDepth++;
  try {
    const w0 = routingWorkDone();
    const { result: base, differ } = probedBuild(() => importedDoc(ir, options));
    const work = routingWorkDone() - w0;
    lastPortfolio = { differ: [], considered: [], tried: [], pick: 'today' };
    // the cheap checks first: the work budget, then the candidates' rankings, then the review's score
    const shapes = ir.nodes.size;
    if (portfolioBudget(PORTFOLIO_POOR, work, shapes) === 0) return base;
    const differing = differ();
    lastPortfolio.differ = differing.map((p) => p.name);
    if (!differing.length) return base;
    const dir = options.dir;
    let best = base, bestPen = evaluateOnce(base, dir).penalty, pick = 'today';
    const budget = portfolioBudget(bestPen.score, work, shapes);
    if (budget === 0) return base;
    let tries = differing.filter((p) => !p.poorOnly || bestPen.score >= PORTFOLIO_POOR).slice(0, budget);
    lastPortfolio.considered = tries.map((p) => p.name);
    const full = Math.max(1, Math.floor(PORTFOLIO_FULL_WORK / Math.max(1, ir.edges.length)));
    if (tries.length > full) {
      const promise = (p: PortfolioEntry): number => {
        if (overBudget()) return Infinity;
        try {
          withRanking(p, () => importedDoc(ir, { ...options, construct: 'legacy', probeArranged: (d) => { throw new ArrangedProbe(evaluateOnce(d, dir).penalty.score); } }));
        } catch (err) {
          if (err instanceof ArrangedProbe) return err.score;
          throw err;
        }
        return Infinity;
      };
      const ranked = tries.map((p, i) => ({ p, i, s: promise(p) })).sort((a, b) => a.s - b.s || a.i - b.i).map((x) => x.p);
      lastPortfolio.considered = ranked.map((p) => p.name);
      tries = ranked.slice(0, full);
    }
    lastPortfolio.tried = tries.map((p) => p.name);
    for (const p of tries) {
      if (overBudget()) break;
      const was = evaluateOnce(base, dir).measures;
      // early cut-off: the candidate as constructed, before the optimiser (most of a build's
      // time), must already read no worse than today's finished drawing and score below it —
      // measured on the review set, every candidate that ships passes it
      const screen = (built: Doc): boolean => {
        const e = evaluateOnce(built, dir);
        return !portfolioReadsWorse(e.measures.review, was.review) && e.penalty.score < bestPen.score
          && e.measures.crossings + e.measures.hops <= was.crossings + was.hops && e.measures.overlaps <= was.overlaps;
      };
      let alt: Doc;
      try {
        // the compiler's constructor never ranks in layers: its drawing is the same in every
        // candidate, and today's build has judged it already — a candidate is the legacy one's alone
        alt = withRanking(p, () => importedDoc(ir, { ...options, construct: 'legacy', screen }));
      } catch (err) {
        if (err instanceof CandidateScreened) continue;
        throw err;
      }
      const ev = evaluateOnce(alt, dir);
      const pen = ev.penalty;
      // a lower total does not buy a drawing that reads in another direction than today's or
      // whose labels sit less clearly by their own lines (`portfolioReadsWorse`)
      if (portfolioReadsWorse(ev.measures.review, was.review)) continue;
      // nor one that crosses more lines, hops included: the review leaves out a crossing between two
      // connectors that share a shape, but the reader sees the hop (fanout: doubled ends traded
      // for two hops and a lopsided page), nor one with more connectors on one track (an overlap)
      if (ev.measures.crossings + ev.measures.hops > was.crossings + was.hops || ev.measures.overlaps > was.overlaps) continue;
      if (comparePenalty(pen, bestPen) < 0) { best = alt; bestPen = pen; pick = p.name; }
    }
    lastPortfolio = { ...lastPortfolio, pick };
    return best;
  } finally {
    portfolioDepth--;
  }
}

function importedDoc(rawIr: FlowGraphIR, given: BuildOptions): Doc {
  const { ir, entries } = applyCompactLegend(rawIr, given.compactLegend);
  // A0 PR 9.1: the plan first — which constructors, passes and search this chart gets, decided
  // once from its measured features and the components' declared capabilities (`plan/`)
  const plan0 = planOfFlow(ir, given);
  // a portfolio candidate's optimiser is the greedy pass alone: the staged structural search is
  // the most expensive part of a build, and on the review set no candidate that ships needed it
  const plan = given.screen && plan0.optimiser.policy === 'staged'
    ? { ...plan0, optimiser: { ...plan0.optimiser, policy: 'greedy' as const, stages: 0, stageBudget: null } } : plan0;
  const options: BuildOptions = { ...given, plan };
  // A0 PR 7.2: the compiler's constructor beside the legacy one (`layout/compiler/production.ts`),
  // judged when the plan names it the challenger
  const built = constructedDoc(ir, options, () => builtDocOfFlowIR(ir, options), plan.construction.challenger !== null);
  // a portfolio candidate stops here when, as built, it cannot be what ships (`portfolioDoc`)
  if (given.screen && !given.screen(built.doc)) throw new CandidateScreened();
  // A0 PR 6.8: the composition optimizer on the finished drawing — typed moves judged
  // incrementally on locally re-routed geometry, the result routed globally and kept
  // only when the review (the compiler's objective) prefers it; its policy and budget are the
  // plan's (the optimiser capability: bounded as finishing is, and not past twelve sections)
  const composed = plan.optimiser.policy === 'none' || overBudget() ? built.doc : composeDoc(built.doc, options.dir, plan.optimiser);
  // round 5: a section of unlinked shapes in one line (a data column) re-stacked by its partners,
  // reviewed and kept only when better; bounded as finishing is
  const doc = plan.arrangement.finishing === 'off' || options.seat === false || overBudget() ? composed : (options.seatGrids === false ? seatColumns(composed, options.dir) : seatGrids(seatColumns(composed, options.dir), options.dir));
  // the compiler's drawing, as constructed, against the legacy one as it would ship; the legacy one
  // is the fallback
  const judged = built.compiled ? judgedDoc(built.compiled, doc, options.dir) : doc;
  const chosen = options.labelRoom === false || overBudget() ? judged : roomForLabels(judged, options.dir);
  return entries.length ? attachLegendTable(chosen, entries) : chosen;
}

/**
 * The finished drawing with room for its short labels (`layout/labelRoom.ts`): a short
 * label between two shapes that face each other across a gap too short for it is drawn
 * on two lines, and the arrangements and the passes after them space ranks at a fixed
 * gap. Opened here, on the drawing as it ships, so whatever arranged it the room is
 * there. The page grows with anything that moved. Kept when it strikes or confuses
 * nothing more (bands A and B of the review no worse, nothing infeasible) and the
 * review's score costs at most `LABEL_ROOM_ALLOWANCE` per label given room — the
 * review does not count a wrapped label, but a reader does; the cost is page air.
 */
export const LABEL_ROOM_ALLOWANCE = 0.15;
export function roomForLabels(doc: Doc, dir?: string, font: { fontSize: number; fontWeight: number } = EDGE_FONT): Doc {
  const nodes: Record<ID, DNode> = {};
  for (const [id, n] of Object.entries(doc.nodes)) nodes[id] = { ...n };
  const next = { ...doc, nodes };
  const opened = applyLabelRoom(next, font);
  if (!opened) return doc;
  const far = routedExtent(next);
  next.width = Math.max(doc.width, Math.round(far.x + 48));
  next.height = Math.max(doc.height, Math.round(far.y + 48));
  const a = evaluateOnce(next, dir).penalty, b = evaluateOnce(doc, dir).penalty;
  const f = (p: typeof a): number => Object.values(p.feasibility).reduce((s, x) => s + x, 0);
  const holds = f(a) <= f(b) && a.bands.struck <= b.bands.struck + 1e-9 && a.bands.tracing <= b.bands.tracing + 1e-9
    && a.score <= b.score + LABEL_ROOM_ALLOWANCE * opened;
  return holds ? next : doc;
}

function builtDocOfFlowIR(ir: FlowGraphIR, options: BuildOptions = {}): Doc {
  // the shadow judge (A0 PR 2) records the choices below when a tool installs
  // a sink; with none (always, in the product) every call is a no-op
  shadowSession({ ir, dir: options.dir });
  const mk = (coordinates: 'balanced' | 'relaxed', branching: BranchVariant | null = null): FlowBuild =>
    ({ coordinates, branching, differs: false, judge: null, arranged: null, finish: null, swap: null });
  const plan = options.plan ?? planOf(ir, options);
  const a = mk(options.coordinates ?? (plan.coordinates === 'relaxed' ? 'relaxed' : 'balanced'),
  options.branching || null);
  buildFlow(ir, options, a);
  // a portfolio candidate asked for its promise stops here, arranged and unfinished (`portfolioDoc`)
  if (options.probeArranged) options.probeArranged(a.arranged!());
  if (options.coordinates) return a.finish!();
  // built once, relaxed: its untouched frames may still take balanced interiors
  if (a.coordinates === 'relaxed') return ir.groups.size ? a.swap!(a.finish!()) : a.finish!();
  // M22: the decision-aware variants, each finished and judged on the routed
  // document against the plain balanced one (P9); the best goes on to meet
  // the relaxed build as balanced did. Charts judged finished only (frameless
  // or inside the variants capability, `plan.variants`): a variant is a whole build.
  let dA: Doc | null = null;
  let best = a;
  /** every build that took the lead, in order, with its document (M23) */
  const leads: { build: FlowBuild; doc: Doc }[] = [];
  if (options.branching === undefined && plan.variants) {
    const variants = branchVariants(ir);
    if (variants.length) {
      dA = a.finish!();
      leads.push({ build: a, doc: dA });
      let jBest = a.judge!(dA);
      let rowsBest = outcomeRows(dA, options.dir);
      // a variant that arranges the chart as one already built is not built twice
      const seen = new Set([a.key]);
      for (const v of variants) {
        if (overBudget()) break;
        const c = mk('balanced', v);
        buildFlow(ir, options, c);
        if (seen.has(c.key)) continue;
        seen.add(c.key);
        const d = c.finish!();
        const j = c.judge!(d);
        const rows = outcomeRows(d, options.dir);
        // better on the routed drawing; or as good (same penalty and bends,
        // at most 5 % longer) with the outcomes on fewer rows (HOLA's
        // alignment: the stores of a decision tree on one row)
        const tie = j.conflicts <= jBest.conflicts && j.titles <= jBest.titles && j.labelHits <= jBest.labelHits
          && j.area <= BALANCED_AREA * jBest.area
          && j.penalty <= jBest.penalty && j.bends <= jBest.bends && j.length <= OUTCOME_LENGTH * jBest.length && rows < rowsBest;
        // M23: or as readable and clearly more compact (`compactWins`). A
        // decision-row variant must draw more decisions by the convention than
        // the leader (`decisionRowsHeld`), and wins on the penalty only within
        // `rowsMayWin`'s allowance
        // A0 PR 5.4: a decision-row variant whose fold
        // turned its rows (more held across the local flow than across the
        // declared one) is judged by the compiler's objective alone
        // (feasibility, then the review's sum) against the leader
        const turned = !!v.rows && structuralFold() && decisionRowsHeld(d, options.dir, true) > decisionRowsHeld(d, options.dir);
        if (v.rows && !turned && decisionRowsHeld(d, options.dir) <= decisionRowsHeld(dA, options.dir)) continue;
        const turns = !v.rows || rowsMayWin(j, jBest);
        const takes = turned
          ? comparePenalty(evaluateDoc(d, { dir: options.dir }).penalty, evaluateDoc(dA, { dir: options.dir }).penalty) < 0
          : (turns && balancedWins(j, jBest) && (j.penalty < jBest.penalty || j.bends < jBest.bends || j.length < jBest.length)) || tie
            || compactWins(j, jBest);
        recordShadow(() => ({ site: 'variant', build: buildName(c), chosen: takes ? 1 : 0, candidates: [
          { label: buildName(best), doc: dA!, seen: { ...jBest } }, { label: buildName(c), doc: d, seen: { ...j } }] }));
        if (takes) {
          best = c; dA = d; jBest = j; rowsBest = rows;
          leads.push({ build: c, doc: d });
        }

      }
    }
  }
  if (!best.differs && !a.differs) return dA ?? a.finish!();
  // past the import's budget the leader so far ships, without a relaxed rival
  if (overBudget()) return dA ?? best.finish!();
  const b = mk('relaxed');
  buildFlow(ir, options, b);
  if (plan.variants) {
    // both finished, as the canvas draws them
    dA ??= best.finish!();
    if (!leads.length) leads.push({ build: best, doc: dA });
    const dB = b.finish!();
    const jB = b.judge!(dB);
    // the latest leader that holds against the relaxed build ships: the page
    // guard is relative, so a variant that beat the plain balanced build may
    // fail it where the plain one passes (`x-cicd-lr-3`: aligned rows 1.47 ×
    // the relaxed page; the plain balanced one, which beat relaxed, ships). A
    // decision-aware leader may also hold by compactness, or by being no
    // worse on anything the reader sees whatever its page (M23:
    // `x-runbook-td-2`, decision rows with 0 crossings, 24 bends and 5.5 k px
    // against relaxed's 1, 57 and 9.4 k on a page 1.3 × as large)
    let held = -1;
    for (let i = leads.length - 1; i >= 0; i--) {
      const { build, doc } = leads[i];
      const jA = build.judge!(doc);
      if (balancedWins(jA, jB) || (build !== a && (compactWins(jA, jB) || dominates(jA, jB)))) { held = i; break; }
    }
    recordShadow(() => ({ site: 'relaxed', build: buildName(best), chosen: held >= 0 ? held : leads.length, candidates: [
      ...leads.map((l) => ({ label: buildName(l.build), doc: l.doc, seen: { ...l.build.judge!(l.doc) } })),
      { label: buildName(b), doc: dB, seen: { ...jB } }] }));
    if (held >= 0) return leads[held].doc;
    return ir.groups.size ? b.swap!(dB) : dB;
  }
  // a larger sectioned chart: the finishing pass is most of the import
  // (aircraft 1.2 of 1.6 s), so the two arrangements are judged as routed
  // before it and only the winner is finished. Unfinished, a verdict can be
  // reversed by the finishing (x-etl-td-2: 1 against 2 arranged, 9.6 against
  // 1.3 on the review finished), so balanced needs M20's clear margin there
  const dAa = a.arranged!();
  const jA = a.judge!(dAa);
  const dBa = b.arranged!();
  const jB = b.judge!(dBa);
  const keepA = balancedWins(jA, jB) && jA.conflicts < jB.conflicts && jA.penalty < MACRO_MARGIN * jB.penalty - 4;
  recordShadow(() => ({ site: 'sectioned', build: 'arranged', chosen: keepA ? 0 : 1, candidates: [
    { label: buildName(a), doc: dAa, seen: { ...jA } }, { label: buildName(b), doc: dBa, seen: { ...jB } }] }));
  return keepA ? a.finish!() : b.swap!(b.finish!());
}

/**
 * The document a placement draws (shared by the import's builds and the
 * compiler's constructor, A0 PR 7.1): every shape and frame at its box in
 * `abs` (absolute, top-left), with the reader's appearance — kinds, text,
 * classes and styles, edge labels, style keys, ports read off the geometry,
 * section link hues — and a page that holds the routed drawing. Geometry
 * only comes from `abs`; nothing here lays anything out.
 */
export function flowDocOfBoxes(ir: FlowGraphIR, options: BuildOptions, abs: Map<string, Placement>, box: Map<string, { w: number; h: number }>): Doc {
  const MARGIN = 48;
  const depthOf = (id: string): number => {
    let d = 0;
    let cur = ir.groups.get(id)?.parent ?? null;
    const guard = new Set<string>();
    while (cur && !guard.has(cur)) { d++; guard.add(cur); cur = ir.groups.get(cur)?.parent ?? null; }
    return d;
  };
  // ── nodes, groups painted first so they sit behind their members
  const nodes: Record<ID, DNode> = {};
  const order: ID[] = [];
  /**
   * A class with no `classDef` still means something.
   *
   * `class found,in,damaged gate` is legal Mermaid and extremely common — the
   * author is naming a role and expecting the renderer to have an opinion.
   * Mermaid itself renders it as nothing unless a `classDef` exists, and tools
   * that read well supply the palette from their theme. We used to do the
   * former: measured on a real document, five gateways, two artifacts and two
   * endings were all classed, and all came out identical grey.
   *
   * Unstyled class names now draw from the document palette in order of first
   * appearance, so every member of a class shares a colour and different
   * classes differ. A real `classDef` always wins; this only fills the silence.
   *
   * *How* the hue is applied has to depend on the shape, which the first
   * version of this did not do. Tinting the outline and the text and leaving
   * the fill alone is the right reading on a pale shape — the role shows as
   * emphasis rather than as a block of colour. On an opaque dark shape it is
   * not a reading at all. Measured on the reported paste: `main` and `Deploy`
   * are both `([…])`, so both are `start`, whose theme fill is a solid navy
   * `#0B1F3A`. Two different classes produced a `#0F4C81` and a `#15803D`
   * stroke on that navy body — indistinguishable — and the matching `color`
   * put the labels at **1.87:1** and **3.29:1** against it, when the theme's
   * own white was 16.52:1. So the class was invisible *and* it broke the text.
   *
   * The rule is therefore: tint the outline where the outline can be seen, and
   * take the fill where it cannot. Either way the ink is recomputed against
   * whatever the label actually ends up sitting on, via `colour/guardrails`,
   * which already exists for exactly this and which this path never called.
   */
  const palette = THEME.palette ?? [];
  const autoClass = new Map<string, string>();
  const hueFor = (name: string): string | undefined => {
    if (!palette.length) return undefined;
    const known = autoClass.get(name);
    if (known) return known;
    const hue = palette[autoClass.size % palette.length];
    autoClass.set(name, hue);
    return hue;
  };

  /** The fill a node of this kind paints before any class touches it. */
  const themeFill = (kind: ShapeKind): string | undefined => {
    const f = (THEME.node as Record<string, { fill?: string } | undefined>)[kind]?.fill;
    return typeof f === 'string' && f !== 'none' ? f : undefined;
  };

  const autoStyle = (name: string, kind: ShapeKind): NodeStyle | undefined => {
    const hue = hueFor(name);
    if (!hue) return undefined;
    const base = themeFill(kind);
    // `readableOn('#FFFFFF', base)` is the test for "this shape is dark" — if
    // the theme puts white text on it, an outline tint is lost against it.
    if (base && readableOn('#FFFFFF', base)) {
      return { fill: hue, stroke: hue, color: inkFor(hue) };
    }
    return { stroke: hue, color: inkFor(base ?? '#FFFFFF', { want: hue }) };
  };

  const styleFor = (id: string, classes: string[], kind: ShapeKind): NodeStyle | undefined => {
    let st: NodeStyle = {};
    for (const c of classes) {
      const defined = ir.classDefs.get(c);
      st = { ...st, ...(defined ?? autoStyle(c, kind) ?? {}) };
    }
    const inline = ir.inlineStyles.get(id);
    if (inline) st = { ...st, ...inline };
    // A `classDef` that names a fill but no colour leaves the kind's own text
    // colour in place: measured, `classDef auto fill:#bbf7d0` under `start`
    // kept white and landed at 1.21:1. The author chose the fill, so the fill
    // stands and the ink moves.
    if (st.fill && st.fill !== 'none' && !st.color) {
      st = { ...st, color: inkFor(st.fill) };
    }
    return Object.keys(st).length ? st : undefined;
  };

  /**
   * Where a node ended up, or a place to stand.
   *
   * `abs.get(id)!` was the whole of this, in a function whose contract is
   * "never throws" — so any arrangement pass that lost a node turned a wide
   * diagram into an unhandled `TypeError` out of a clipboard paste. `absolute()`
   * backfills every declared id and `snake()` bails rather than emit a short
   * placement, so this should be unreachable; it is here because "should be
   * unreachable" and "throws out of the paste handler" are one bug apart, and
   * a shape at the margin is a recoverable answer where a crash is not.
   */
  const boxOf = (id: ID): Placement =>
    abs.get(id) ?? { id, x: MARGIN, y: MARGIN, ...(box.get(id) ?? { w: 180, h: 96 }) };

  const byDepth = [...ir.groups.values()].sort((a, b) => depthOf(a.id) - depthOf(b.id));
  for (const g of byDepth) {
    const a = boxOf(g.id);
    const node: DNode = {
      id: g.id, kind: 'group', x: a.x, y: a.y, w: a.w, h: a.h,
      text: g.title, styleKey: 'group', layer: 'base',
      // the title lives in the frame's 28 px header band, not floating in the
      // middle of its own contents — `shapes.ts` reserves exactly that inset
      // Only the placement is the import's; fill, border, corner and type
      // come from the document theme, so the Classic preset, the palette
      // picker and the export all reach imported frames too.
      style: { valign: 'top' },
      meta: { mermaidSubgraph: g.id },
    };
    if (g.parent && ir.groups.has(g.parent)) node.parent = g.parent;
    nodes[g.id] = node;
    order.push(g.id);
  }
  for (const n of ir.nodes.values()) {
    const a = boxOf(n.id);
    const node: DNode = {
      id: n.id, kind: n.kind, x: a.x, y: a.y, w: a.w, h: a.h,
      text: n.label, styleKey: n.styleKey ?? n.kind, layer: 'base',
    };
    if (n.body) node.body = n.body;
    if (n.image) node.image = n.image;
    if (n.parent && ir.groups.has(n.parent)) node.parent = n.parent;
    // An unclassed shape carries no paint of its own: it is drawn by the
    // theme, like every other shape (a fixed fill and border here outlived
    // every theme and preset switch, and leaked into the landing hero).
    const st = { ...(n.style ?? {}), ...(styleFor(n.id, n.classes, n.kind) ?? {}) };
    if (Object.keys(st).length) node.style = st;
    if (n.classes.length) node.meta = { mermaidClasses: n.classes.join(' ') };
    nodes[n.id] = node;
    order.push(n.id);
  }

  // ── edges, with ports read off the final geometry
  const edges: Record<ID, DEdge> = {};
  ir.edges.forEach((e, i) => {
    const a = nodes[e.from];
    const b = nodes[e.to];
    if (!a || !b) return;
    const mergedLinkStyle = {
      ...(ir.linkStyles?.get('default') ?? {}),
      ...(ir.linkStyles?.get(i) ?? {}),
      ...(e.edgeStyle ?? {}),
    };
    const hasCustomLinkStyle = Object.keys(mergedLinkStyle).length > 0;
    const id = `e_${e.from}_${e.to}_${i}`;
    const ca = { x: a.x + a.w / 2, y: a.y + a.h / 2 };
    const cb = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
    const key = e.styleKey ?? (e.dashed ? 'retry'
      : /^(yes|pass|ok|true)$/i.test(e.label ?? '') ? 'pass'
        : /^(no|fail|false)$/i.test(e.label ?? '') ? 'fail' : 'default');
    const de: DEdge = {
      id,
      // The face is read off the final geometry and is a good choice; the
      // exact point on it is not ours to fix, so the port is soft and the
      // router may slide it along the face to take it off another
      // connector's track. Pinned hard, every imported connector opted out of
      // stub separation — which is what left the incident runbook's
      // connectors drawn on top of each other.
      from: { node: e.from, port: bestSideOf(a, cb), soft: true },
      to: { node: e.to, port: bestSideOf(b, ca), soft: true },
      routing: options.routing ?? 'orthogonal',
      styleKey: key,
      layer: 'base',
    };
    if (e.label) de.label = e.label;
    const style: NonNullable<DEdge['style']> = {};
    if (e.headless) style.end = 'none';
    else if (e.endHead === 'circle') style.end = 'circle';
    else if (e.endHead === 'bar') style.end = 'bar';
    if (e.bidirectional) style.start = 'arrow';
    if (e.thick) style.strokeWidth = 3;
    if (e.dashed) style.strokeStyle = 'dashed';
    Object.assign(style, mergedLinkStyle);
    if (key === 'default' && !mergedLinkStyle.stroke) {
      style.stroke = '#2474C8';
      style.strokeWidth = mergedLinkStyle.strokeWidth ?? (e.thick ? 3 : 1.5);
      style.opacity = 0.78;
      de.meta = { ...(de.meta ?? {}), defaultFlowColor: true };
    }
    if (hasCustomLinkStyle && mergedLinkStyle.stroke) {
      de.meta = { ...(de.meta ?? {}), explicitLinkStyle: true };
    }
    if (Object.keys(style).length) de.style = style;
    edges[id] = de;
  });
  spreadDiamondPorts(nodes, edges);
  colourSectionLinks(nodes, edges, order);

  // the page holds the routed drawing, not just the shapes: a return up the
  // side channel, and its label, run past the outermost shape
  const far = Object.keys(nodes).length ? routedExtent({ nodes, edges }) : { x: 640, y: 480 };
  const maxX = far.x, maxY = far.y;
  return {
    // Derived from the content, not minted at random: the same chart pasted
    // twice must produce the same document. See `layout/fingerprint.ts`.
    id: contentId('mmd', [
      options.title ?? '',
      // id, kind and text — not just the ids. Hashing the ids alone made two
      // charts that differ only in a label the same document, which is exactly
      // the collision this is meant to prevent.
      ...order.map((k) => {
        const n = nodes[k];
        return n ? `${n.id}:${n.kind}:${n.text ?? ''}` : k;
      }),
      ...Object.values(edges).map((e) => `${e.from.node}>${e.to.node}:${e.label ?? ''}`),
    ].join('|')),
    version: 1,
    title: options.title ?? 'Imported flowchart',
    // The page is the drawing plus its margin, and nothing else (D7a). A
    // 640 × 480 floor sat under every short chart: `chain`, `auth`, `fanout`,
    // `tree`, `parcel`, `delivery` and `gen-flow-b` all came out exactly 480
    // tall around 172–350 px of content, so the export was up to two thirds
    // empty paper. `MIN_PAGE` only stops a one-shape chart becoming a sliver.
    width: Math.max(MIN_PAGE, Math.round(maxX + MARGIN)),
    height: Math.max(MIN_PAGE, Math.round(maxY + MARGIN)),
    nodes, edges, order,
    layers: [{ id: 'base', name: 'Base', visible: true, locked: false }],
    theme: DEFAULT_THEME,
    /**
     * A `subgraph` becomes a `group`, and a `group` has an opaque fill.
     *
     * Connectors paint under the shapes by default, which is right for a flow
     * diagram and wrong the moment one of the shapes is a frame the size of a
     * dozen others: every connector inside a Mermaid subgraph disappeared under
     * its own frame. Reported as "the connectors are not coming in front while
     * pasting the mermaid", and the screenshot shows a twelve-node query path
     * with no visible arrows at all.
     *
     * `EDGES_ON_TOP_DEFAULT` is off so that no *saved* document changes
     * appearance, which is the right default for a document that already
     * exists. An import is not one — there is nothing to preserve — so a chart
     * that draws frames arrives with its connectors visible, and a chart
     * without frames keeps the ordinary paint order, where a connector passing
     * behind a node is what a reader expects.
     */
    // `false` here hid every connector inside a subgraph again (connectors
    // painted under the frame's opaque fill); pinned by mermaidEdgesInFront.
    ...(ir.groups.size > 0 ? { edgesOnTop: true } : {}),
    meta: {
      source: 'mermaid', direction: (options.dir ?? 'TD').toUpperCase(),
      groups: ir.groups.size, kind: options.kind ?? 'flowchart',
    },
  };
}

/** The connector label face an import draws in (the document theme's default connector). */
const EDGE_FONT = {
  fontSize: DEFAULT_THEME.edge.default?.fontSize ?? 11,
  fontWeight: edgeLabelWeight(DEFAULT_THEME.edge.default ?? {}),
};

/** Stand-in gradings shared by the builds of one chart (one parsed IR: an import), A0 PR 7.4. */
const gradedByChart = new WeakMap<FlowGraphIR, Map<string, RoutedGeometryMetrics>>();

function buildFlow(ir: FlowGraphIR, options: BuildOptions, build: FlowBuild): void {
  // A0 PR 9.1: which arrangement passes run, and how far, is the plan's (`plan/`)
  const plan = options.plan ?? planOf(ir, options);
  const rootDir = DIRECTION[(options.dir ?? 'TD').toUpperCase()] ?? 'down';
  const pad = DEFAULT_SPACING.padding;
  const head = DEFAULT_SPACING.headerHeight;

  // ── boxes: leaves are sized from their text, groups from their contents
  const box = new Map<string, { w: number; h: number }>();
  for (const n of ir.nodes.values()) box.set(n.id, sizeOf(n));
  regularSizes(ir, box);

  const childrenOf = new Map<string | null, string[]>();
  const push = (p: string | null, id: string): void => {
    const list = childrenOf.get(p);
    if (list) list.push(id); else childrenOf.set(p, [id]);
  };
  for (const g of ir.groups.values()) push(ir.groups.has(g.parent ?? '') ? g.parent : null, g.id);
  for (const n of ir.nodes.values()) push(ir.groups.has(n.parent ?? '') ? n.parent : null, n.id);

  const depthOf = (id: string): number => {
    let d = 0;
    let cur = ir.groups.get(id)?.parent ?? null;
    const guard = new Set<string>();
    while (cur && !guard.has(cur)) { d++; guard.add(cur); cur = ir.groups.get(cur)?.parent ?? null; }
    return d;
  };
  const owner = new Map<string, string>();
  for (const g of ir.groups.values()) if (g.parent && ir.groups.has(g.parent)) owner.set(g.id, g.parent);
  for (const n of ir.nodes.values()) if (n.parent && ir.groups.has(n.parent)) owner.set(n.id, n.parent);

  const climb = (id: string, level: Set<string>): string | null => {
    let cur: string | undefined = id;
    const guard = new Set<string>();
    while (cur && !guard.has(cur)) {
      if (level.has(cur)) return cur;
      guard.add(cur);
      cur = owner.get(cur);
    }
    return null;
  };

  /** placements relative to the container's own top-left */
  const local = new Map<string, Placement[]>();

  /**
   * The run a flat branch needs between a decision and the leaf beside it
   * (M22): its label's width at the connector label size, and air each side.
   */
  const flatRoomOf = (ids: string[]): Map<string, number> => {
    const set = new Set(ids);
    const out = new Map<string, number>();
    for (const e of ir.edges) {
      if (!set.has(e.from) || !set.has(e.to)) continue;
      const w = e.label ? estimateTextWidth(e.label, 11, 500) + 16 : 0;
      out.set(`${e.from} ${e.to}`, Math.max(out.get(`${e.from} ${e.to}`) ?? 0, w + 40));
    }
    return out;
  };

  interface Packed { items: Placement[]; w: number; h: number }

  const placeLevel = (ids: string[], dir: Direction, algorithm: AlgorithmName | 'auto', force?: 'balanced'): Packed => {
    if (!ids.length) return { items: [], w: 0, h: 0 };
    const set = new Set(ids);
    const nodes: LayoutNode[] = ids.map((id) => ({
      id, x: 0, y: 0, ...box.get(id)!, parent: null, container: ir.groups.has(id),
    }));
    const seen = new Map<string, LayoutEdge>();
    const edges: LayoutEdge[] = [];
    for (const e of ir.edges) {
      const a = climb(e.from, set);
      const b = climb(e.to, set);
      if (!a || !b || a === b) continue;
      const k = `${a} ${b}`;
      // importance summed over the connectors one edge stands for (the IR's own rule, A0 PR 1);
      // read only by an experimental rank strategy (A0 Phase 4)
      const w = SPINE_WEIGHT[e.thick ? 'primary' : e.dashed || e.headless ? 'secondary' : 'normal'];
      const had = seen.get(k);
      if (had) { had.weight! += w; continue; }
      const le: LayoutEdge = { id: `l${edges.length}`, from: a, to: b, weight: w };
      seen.set(k, le);
      edges.push(le);
    }
    const graph: LayoutGraph = { nodes, edges };
    // M21: balanced coordinates (Brandes & Köpf) inside a frame and on a
    // frameless flow; a level of sections keeps the relaxation the
    // arrangement passes after it were built on
    const sections = ids.some((id) => ir.groups.has(id));
    // M22: decisions' branches laid out by the flowchart conventions
    const decisions = new Set(ids.filter((id) => ir.nodes.get(id)?.kind === 'decision'));
    const variant = build.branching && decisions.size && !force ? build.branching : null;
    const branching = variant ? {
      decisions, lateral: variant.lateral, rows: !!variant.rows, sinksLast: variant.sinksLast, flatRoom: flatRoomOf(ids),
    } : undefined;
    const run = (coordinates: 'balanced' | 'relaxed') => runLayout(graph, {
      algorithm,
      direction: dir,
      coordinates,
      ...(coordinates === 'balanced' && branching ? { branching } : {}),
      containerAware: false,
      preserveIntent: false,
      anchorToOriginal: false,
      respectLocks: false,
    });
    const mode = force ?? (sections ? 'relaxed' : build.coordinates);
    const res = run(mode);
    // would the other build draw this level differently? if no level differs,
    // the second build is the same document and is not made
    if (mode === 'balanced' && !force && !build.differs && !options.coordinates) {
      const alt = run('relaxed');
      const at = new Map(alt.positions.map((p) => [p.id, p]));
      build.differs = res.positions.some((p) => { const q = at.get(p.id); return !q || q.x !== p.x || q.y !== p.y; });
    }
    const x0 = Math.min(...res.positions.map((p) => p.x));
    const y0 = Math.min(...res.positions.map((p) => p.y));
    const items = res.positions.map((p) => ({ id: p.id, x: p.x - x0, y: p.y - y0, w: p.w, h: p.h }));
    return {
      items,
      w: Math.max(0, ...items.map((p) => p.x + p.w)),
      h: Math.max(0, ...items.map((p) => p.y + p.h)),
    };
  };

  /**
   * A note on what is deliberately *not* here: wrapping a frame's interior.
   *
   * The RAG chart's query path is twelve nodes on ten ranks, so its frame comes
   * out 2284 px wide, and it is tempting to run the same serpentine on it that
   * `snakeIfStrip` runs on an ungrouped chart — it is safe to do here, where
   * the tree is still nested and moving a nested frame moves its subtree.
   *
   * It was built and measured, and it makes the drawing worse. Wrapping the
   * query path to 1151 × 376 takes the page from 2657 × 572 down to 1524 × 694
   * and everything else with it: crossings 0 → 3, edge occlusions 1 → 5, and
   * `search → vdb` — the connector the whole exercise is about — from 563 px
   * back up to 1147. A ten-rank chain wrapped into three rows keeps a third of
   * its reading order (0.92 → 0.33), and inside a frame that costs more than
   * the width saves, because the frame is not what the reader is looking at.
   *
   * The renderer we were measured against narrows the same frame without this,
   * by demoting the loop-return and the two alternative outcomes to a second
   * row beside their partners while the main chain stays on one line. That is
   * branch demotion, not wrapping, and it is a different pass.
   */

  /** each frame's interior as the layered step laid it out, before any later pass moved it */
  const inside = new Map<string, { packed: Packed; dir: Direction }>();
  // deepest containers first
  const groups = [...ir.groups.values()].sort((a, b) => depthOf(b.id) - depthOf(a.id));
  for (const g of groups) {
    const kids = childrenOf.get(g.id) ?? [];
    if (!kids.length) { box.set(g.id, { w: 180, h: 96 }); continue; }
    const dir = g.direction ? (DIRECTION[g.direction] ?? rootDir) : rootDir;
    const packed = placeLevel(kids, dir, 'layered');
    inside.set(g.id, { packed, dir });
    local.set(g.id, packed.items.map((p) => ({ ...p, x: p.x + pad, y: p.y + pad + head })));
    box.set(g.id, {
      w: Math.max(160, Math.round(packed.w + pad * 2)),
      h: Math.max(96, Math.round(packed.h + pad * 2 + head)),
    });
  }

  const top = childrenOf.get(null) ?? [];
  /** top-level sections: what the costlier passes are bounded by */
  const topFrames = top.filter((id) => ir.groups.has(id)).length;
  /**
   * The finishing candidates routed whole (macro finalists, polish, reorder,
   * widen) are bounded as past twelve sections whenever the composition
   * optimizer runs after the build (A0 PR 6.8): the optimizer's local search
   * takes over what the extra whole-drawing candidates paid for. Measured on
   * the review set, bounded alone: no diagram worse, swimlane 10.44 → 10.12,
   * corpus import −12 %. Seating keeps its ten routings (bounded, the
   * swimlane charts lose: `x-swimlane-td-3` 10.21 → 13.98).
   */
  const bounded = plan.arrangement.bounded;

  // ── absolute placement
  const MARGIN = 48;
  const place = (items: Placement[], dx: number, dy: number, into: Map<string, Placement>): void => {
    for (const p of items) {
      const a = { id: p.id, x: Math.round(p.x + dx), y: Math.round(p.y + dy), w: p.w, h: p.h };
      into.set(p.id, a);
      const kids = local.get(p.id);
      if (kids) place(kids, a.x, a.y, into);
    }
  };
  const absolute = (packed: Packed): Map<string, Placement> => {
    const out = new Map<string, Placement>();
    place(packed.items, MARGIN, MARGIN, out);
    for (const id of [...ir.nodes.keys(), ...ir.groups.keys()]) {
      if (!out.has(id)) out.set(id, { id, x: MARGIN, y: MARGIN, ...box.get(id)! });
    }
    return out;
  };

  /**
   * Pick the top-level arrangement by measuring it, not by trusting one call.
   *
   * A 13-subgraph `flowchart LR` has a cyclic group graph (Processing → Lake →
   * Analytics → Operations → Processing), and a single `layered`/`right` run
   * strings the frames into a 5596 px ribbon: aspect 4.96, compactness 5%, 26
   * shapes struck through, score 70.8. Scoring a handful of candidate calls on
   * the *leaf* geometry they finally produce — which is what the user reads —
   * and keeping the best is worth 8 points on the same input. Group interiors
   * are laid out once, before this, and reused by every candidate, so the cost
   * is one extra `runLayout` per candidate over the frames only.
   */
  /**
   * The axis `measure` should judge this chart on.
   *
   * It defaults to `'y'`, and both callers below omitted it — so every
   * `flowchart LR` had its bend term computed as though it ran top to bottom,
   * in the two functions the whole arrangement search is scored with.
   */
  const MEASURE_AXIS: 'x' | 'y' = rootDir === 'right' || rootDir === 'left' ? 'x' : 'y';

  /**
   * One `measure()` for the whole grade.
   *
   * `crossingsOf` and `scoreOf` each built the node and edge arrays and called
   * `measure()` separately, so a candidate paid for two full measurements to
   * read two fields of the same result. The arrangement search runs this per
   * candidate.
   */
  const gradeOf = (abs: Map<string, Placement>): QualityMetrics => {
    const ln: LayoutNode[] = [];
    for (const [id, p] of abs) {
      ln.push({ id, x: p.x, y: p.y, w: p.w, h: p.h, parent: owner.get(id) ?? null, container: ir.groups.has(id) });
    }
    const le: LayoutEdge[] = ir.edges
      .filter((e) => abs.has(e.from) && abs.has(e.to))
      .map((e, i) => ({ id: `q${i}`, from: e.from, to: e.to }));
    return measure({ nodes: ln, edges: le, axis: MEASURE_AXIS });
  };

  /** Crossings alone, for gates that must not trade them away. */
  const crossingsOf = (abs: Map<string, Placement>): number => {
    const ln: LayoutNode[] = [];
    for (const [id, p] of abs) {
      ln.push({ id, x: p.x, y: p.y, w: p.w, h: p.h, parent: owner.get(id) ?? null, container: ir.groups.has(id) });
    }
    const le: LayoutEdge[] = ir.edges
      .filter((e) => abs.has(e.from) && abs.has(e.to))
      .map((e, i) => ({ id: `x${i}`, from: e.from, to: e.to }));
    return measure({ nodes: ln, edges: le, axis: MEASURE_AXIS }).crossings;
  };

  const scoreOf = (abs: Map<string, Placement>): number => {
    const ln: LayoutNode[] = [];
    for (const [id, p] of abs) {
      ln.push({ id, x: p.x, y: p.y, w: p.w, h: p.h, parent: owner.get(id) ?? null, container: ir.groups.has(id) });
    }
    const le: LayoutEdge[] = ir.edges
      .filter((e) => abs.has(e.from) && abs.has(e.to))
      .map((e, i) => ({ id: `m${i}`, from: e.from, to: e.to }));
    return measure({ nodes: ln, edges: le, axis: MEASURE_AXIS }).score;
  };

  /**
   * A strip is snaked, not turned and not folded.
   *
   * A ranked layout of a mostly-linear chart puts one node on each rank and
   * runs off the page. Measured on a `graph LR` authentication flow, eight
   * nodes landed on eight ranks: 1673 × 166, an aspect of 10.08, where stock
   * Mermaid managed 6.4 on the same source and the renderer we were compared
   * against managed 2.7. We were the worst of the three, and not by a little.
   *
   * The engine's existing answer to a strip is to re-run it on the other axis,
   * which is wrong twice over: a turned strip is still a strip, and if the
   * author wrote `LR` it now reads top-to-bottom. Measured across the whole
   * candidate pool, nothing in it is both compact and left-to-right — every
   * compact candidate keeps 27–37% of its edges pointing rightward against
   * 82–84% for the strip it would replace.
   *
   * The second answer was `ribbon.ts`: cut the ranks into bands and stack the
   * bands, the way text wraps. That fixed the bounding box and did not fix the
   * drawing, which is what was reported next. A wrapped band *begins again* at
   * the left margin, so the connector from the end of one band to the start of
   * the next flies the full width of the band backwards across everything in
   * between — three 1200 px connectors where there had been one long shape.
   *
   * `serpentine.ts` cuts the other way: consecutive ranks are stacked into one
   * column rather than laid along it, so the wrap is a short hop between two
   * side-by-side cells and never travels. It reproduces the competing
   * renderer's drawing of the reported chart cell for cell. See its header for
   * the derivation.
   *
   * Reading order is measured on the snake's own visit sequence rather than on
   * a raw axis test, because half the columns of a boustrophedon are entered
   * from the bottom; but the *baseline* it must beat is measured on the axis
   * the document declared, so an arrangement cannot earn points by redefining
   * forward.
   */
  /**
   * Route a candidate the way the canvas will and measure it
   * (`measureRoutedGeometry`'s definitions). Two calls per import at most —
   * never per candidate.
   */
  // Every guard routes the arrangement it would replace, and the one that
  // replaced it last is usually that arrangement — so remember them by
  // geometry. Measured on `aircraft`: eight routings a layout without this.
  const graded = new Map<string, RoutedGeometryMetrics>();
  /**
   * `asShipped` also assigns decision vertices the way the finished document
   * does (`spreadDiamondPorts`). Without it the stand-in leaves every diamond
   * end on the face `bestSideOf` picks, and on `parcel` that is the
   * difference between 11 bends here and 13 in the document. Only the fold
   * below asks for it; the older guards were tuned on the plain stand-in.
   */
  const routedGrade = (list: Placement[], asShipped = false): RoutedGeometryMetrics => {
    const key = (asShipped ? 'S|' : '') + list.map((p) => `${p.id}@${Math.round(p.x)},${Math.round(p.y)},${p.w},${p.h}`).sort().join('|');
    const hit = graded.get(key);
    if (hit) return hit;
    // A0 PR 7.4: the builds of one import (coordinates × decision variants) grade the same
    // finalists again — measured, ~5 % of the corpus import routed a stand-in already routed by
    // another build. Shared across them under the exact input (the chart, the routing mode, every
    // placement in its order at full precision), so a hit is the same routing of the same thing.
    const exact = `${asShipped ? 'S' : ''}|${options.routing ?? ''}|` + list.map((p) => `${p.id}@${p.x},${p.y},${p.w},${p.h}`).join('|');
    let shared = gradedByChart.get(ir);
    if (!shared) gradedByChart.set(ir, (shared = new Map()));
    let g = shared.get(exact);
    if (!g) shared.set(exact, (g = routedGradeUncached(list, asShipped)));
    graded.set(key, g);
    return g;
  };
  const routedGradeUncached = (list: Placement[], asShipped: boolean): RoutedGeometryMetrics => {
    const dn: Record<string, DNode> = {};
    for (const p of list) {
      if (ir.groups.has(p.id)) {
        // a frame is a frame to the router — passable, not a solid box
        dn[p.id] = { id: p.id, kind: 'group', x: p.x, y: p.y, w: p.w, h: p.h, styleKey: 'group' } as DNode;
        const parent = ir.groups.get(p.id)!.parent;
        if (parent && ir.groups.has(parent)) dn[p.id].parent = parent;
        continue;
      }
      const n = ir.nodes.get(p.id);
      // kind, style key and style: a label placed outside its shape adds a
      // caption band the router keeps clear of
      dn[p.id] = {
        id: p.id, kind: n?.kind ?? 'process', x: p.x, y: p.y, w: p.w, h: p.h, text: n?.label,
        styleKey: n?.styleKey ?? n?.kind, style: n?.style,
      } as DNode;
      if (n?.parent && ir.groups.has(n.parent)) dn[p.id].parent = n.parent;
    }
    const de: DEdge[] = [];
    ir.edges.forEach((e, i) => {
      const a = dn[e.from], b = dn[e.to];
      if (!a || !b) return;
      const ca = { x: a.x + a.w / 2, y: a.y + a.h / 2 }, cb = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
      // the same ids and labels the document will carry: the router keeps
      // clear of caption bands, so an unlabelled stand-in routes differently
      // (measured on `parcel`: 1 crossing here, 0 in the finished document)
      const edge = {
        id: `e_${e.from}_${e.to}_${i}`, routing: options.routing ?? 'orthogonal', layer: 'base',
        from: { node: e.from, port: bestSideOf(a, cb), soft: true },
        to: { node: e.to, port: bestSideOf(b, ca), soft: true },
      } as DEdge;
      if (e.label) edge.label = e.label;
      de.push(edge);
    });
    if (asShipped) spreadDiamondPorts(dn, Object.fromEntries(de.map((e) => [e.id, e])));
    // Without the foreign-frame repair (`leaveForeignFrames`): the guards that
    // judge on this stand-in were tuned on its plain routing, and with the
    // repair in it they chose different arrangements whose finished drawings
    // crossed more (gen-arch-c 4 → 7 routed crossings). The repair runs on the
    // finished document, which every final judgement here routes as the
    // canvas does.
    const routes = routeGraph(de, dn, Object.values(dn), { foreign: false });
    return geometryOfRoutes(de, dn, Object.fromEntries(Object.entries(routes).map(([k, v]) => [k, v.points])));
  };

  const snakeIfStrip = (placed: Map<string, Placement>): Map<string, Placement> => {
    // Never reshape a chart with frames. `absolute()` places a subgraph's
    // children relative to the frame, and both end up in this map — moving a
    // frame without its contents, or a rank of contents out from under its
    // frame, produces a diagram that is simply wrong rather than merely wide.
    // Measured: doing this here broke `a timeline keeps one frame per period
    // and its events inside it`.
    if (ir.groups.size) return placed;
    const items = [...placed.values()];
    if (items.length < 4) return placed;
    const axis: 'x' | 'y' = rootDir === 'right' || rootDir === 'left' ? 'x' : 'y';
    const sign: 1 | -1 = rootDir === 'left' || rootDir === 'up' ? -1 : 1;

    const span = (list: Placement[]): { w: number; h: number } => ({
      w: Math.max(...list.map((p) => p.x + p.w)) - Math.min(...list.map((p) => p.x)),
      h: Math.max(...list.map((p) => p.y + p.h)) - Math.min(...list.map((p) => p.y)),
    });
    /**
     * Width over height — signed, not folded.
     *
     * `Math.max(w / h, h / w)` was the shape of this for one revision and it is
     * the reason a `graph LR` came out 585 × 686: folded, "three times taller
     * than wide" and "three times wider than tall" score identically, so the
     * search happily turned a left-to-right chart into a top-to-bottom one and
     * called it an improvement. Which way round it is, is the whole question.
     */
    const ratioOf = (list: Placement[]): number => {
      const { w, h } = span(list);
      return h > 0 && w > 0 ? w / h : 1;
    };
    // The band a page wants, on the axis the author declared: a left-to-right
    // chart should be between one and one-and-a-half times wider than tall, a
    // top-to-bottom one the reciprocal. Deviation is measured as a ratio so it
    // is scale-free and so the two sides of the band are comparable.
    const BAND: [number, number] = axis === 'x' ? [1.0, 1.5] : [1 / 1.5, 1.0];
    const deviation = (r: number): number =>
      (r < BAND[0] ? BAND[0] / r - 1 : r > BAND[1] ? r / BAND[1] - 1 : 0);
    const aspectOf = (list: Placement[]): number => {
      const r = ratioOf(list);
      return Math.max(r, 1 / r);
    };
    // 3.0 is the point past which reshaping is clearly worth an evaluation
    // rather than a matter of taste.
    if (aspectOf(items) <= 3) return placed;

    const edgeList = ir.edges
      .filter((e) => placed.has(e.from) && placed.has(e.to))
      .map((e) => ({ from: e.from, to: e.to }));
    // A rank gap separates one rank from the next *along* the reading axis. The
    // gap between two stacked rows of a snake is a node gap: it separates two
    // shapes, not two stages. Using the larger one added 28px per row boundary
    // to every candidate's height, which pushed several of them over the
    // "must not turn the chart" gate for no reason.
    const gapAlong = DEFAULT_SPACING.rankGap;
    const gapAcross = DEFAULT_SPACING.nodeGap;
    // A0 PR 5.4: in a decision-row build, decision
    // rows — a decision and an outcome on one rank, centred on one line
    // across the flow — fold whole
    const rowIds = new Set<string>();
    if (structuralFold() && build.branching?.rows) {
      const along = (p: Placement): number => (axis === 'x' ? p.x + p.w / 2 : p.y + p.h / 2);
      for (const e of ir.edges) {
        const a = placed.get(e.from), b = placed.get(e.to);
        if (!a || !b || ir.nodes.get(e.from)?.kind !== 'decision' || e.from === e.to) continue;
        if (Math.abs(along(a) - along(b)) <= 0.5) { rowIds.add(e.from); rowIds.add(e.to); }
      }
    }

    // Six ranks is where a strip stops being a sentence and starts being a
    // wall. A four-node chain at 13:1 is still perfectly readable left to
    // right, and snaking it two-by-two costs the reader the one thing a short
    // chain has going for it.
    const ranks = rankCountOf(items, axis);
    if (ranks < 6) return placed;

    /**
     * Lexicographic, in the order the qualities actually rank.
     *
     * A weighted sum cannot express this. Measured on the reported chart, the
     * two-row arrangement is 1025 × 240 — a ratio of 4.27, three times outside
     * the band — and it is unambiguously the right drawing: zero crossings and
     * half its connectors still running left to right, against 0.30 for the
     * square four-row stack that any aspect-led score prefers. To make a sum
     * pick it, reading order needs a weight of ~72 against a crossing's 10,
     * which would then let it outrank seven crossings. The qualities are not
     * commensurable, so they are not summed.
     *
     * Bands, most significant first: crossings; then how much of the author's
     * reading axis survives; then squareness; then the engine's own score.
     * The gates below decide what is admissible at all.
     */
    /**
     * Occlusions sit between crossings and reading order — WP-01.
     *
     * An occlusion is an edge struck through a shape that is neither of its
     * ends, and it is the failure mode this pass most needs to be gated on:
     * stacking ranks into columns is *precisely* what puts an unrelated box
     * between an edge's endpoints. It used to enter only through the engine
     * score at band 4, weighted `14 × min(1, occl/e)`, so it could never
     * outrank a hair of reading order — measured, the data-flow chart went
     * 0 → 8 occlusions across a wrap and the wrap still won.
     */
    const RANK_BANDS = 5;
    const bandsOf = (list: Placement[], map: Map<string, Placement>): number[] => {
      const q = gradeOf(map);
      return [
        q.crossings,
        q.edgeOcclusions,
        -forwardFraction(list, edgeList, axis, sign),
        deviation(ratioOf(list)),
        -q.score,
      ];
    };
    const better = (a: number[], b: number[]): boolean => {
      for (let i = 0; i < RANK_BANDS; i++) {
        if (a[i] < b[i] - 1e-9) return true;
        if (a[i] > b[i] + 1e-9) return false;
      }
      return false;
    };

    // What the strip already costs, so a wrap is judged on what it adds.
    const strip = gradeOf(placed);

    let bestItems = items;
    let bestBands: number[] | null = null;
    // the best candidate of each kind, for the routed final below
    type Finalist = { items: Placement[]; bands: number[]; rows: number };
    const finalist: Record<'stack' | 'spread', Finalist | null> = { stack: null, spread: null };
    // the same, per row count, for folding harder below
    const perRows = new Map<number, Record<'stack' | 'spread', Finalist | null>>();
    for (const rows of rowCounts(ranks)) {
      // `first` is how many ranks the leading column takes. Offsetting the
      // chunking by one is not cosmetic: on the reported chart it is the
      // difference between (2,2,2,2) and (1,2,2,2,1), and only the latter puts
      // each decision beside the step it decides.
      for (let first = 1; first <= rows; first++) for (const spread of [false, true]) {
        const s = snake({ items, axis, gapAlong, gapAcross, spread, rows: rowIds }, rows, first);
        if (s.cols < 2) continue;
        // The declared axis is a constraint, not a preference. A `graph LR`
        // that comes out taller than it is wide has stopped being a `graph LR`,
        // however good its bounding box looks — and on the reported chart the
        // best-scoring arrangement by aspect alone was exactly that, a
        // three-column five-row stack at 585 × 686 whose connectors mostly run
        // downwards. Snaking may narrow a drawing; it may not turn it.
        const r = ratioOf(s.items);
        if ((axis === 'x' ? r : 1 / r) < 1) continue;
        // Four times the band's wide edge. A drawing is allowed to overshoot
        // what a page wants — two lines that read correctly beat four that do
        // not — but only so far, and past this it has to wrap harder.
        //
        // 4.5 was the first value and it was too tight by exactly the drawings
        // this is chasing. Rebuilding the competing renderer's own two-row grids
        // for the parcel and data-flow charts on our node sizes measures 9.3
        // and 6.0 — both would have been thrown out here, while scoring better
        // than what we shipped on crossings and reading order. Our shapes are
        // shorter than theirs, so the same arrangement measures wider; the
        // ceiling has to be on what a reader can take in, not on what their
        // boxes happen to make of it.
        if (aspectOf(s.items) > 6) continue;
        const map = new Map(s.items.map((p) => [p.id, p]));
        const bands = bandsOf(s.items, map);
        // Inadmissible, not merely worse: a wrap that strikes most of its
        // connectors through shapes has stopped being a drawing of the graph.
        // Measured on `dense` once the ordering found its 9-crossing strip:
        // the lexicographic order preferred a wrap at 8 crossings and 35
        // occlusions — every connector through something — over the strip at
        // 9 and 0, because one crossing outranks any number of occlusions.
        //
        // Not "no more than the strip": wrapping is what puts a box between an
        // edge's ends, and the reported charts are wrapped at a known cost
        // (`delivery` +8 on 19 connectors, `parcel` +2 on 14). Half the
        // connectors is the line between that and a wall of struck-through
        // shapes.
        if (bands[1] - strip.edgeOcclusions > edgeList.length / 2) continue;
        const kind = spread ? 'spread' : 'stack';
        const f = finalist[kind];
        if (!f || better(bands, f.bands)) finalist[kind] = { items: s.items, bands, rows };
        const byKind = perRows.get(rows) ?? { stack: null, spread: null };
        const g = byKind[kind];
        if (!g || better(bands, g.bands)) byKind[kind] = { items: s.items, bands, rows };
        perRows.set(rows, byKind);
      }
    }
    /**
     * Stacked or spread: decided on the connectors as the canvas routes them.
     *
     * The bands above are straight-line, and they misjudge exactly this: a
     * stacked column of two parallel chains scores no straight crossings while
     * the router has to thread each chain round the other's node. So the best
     * of each kind is routed — two routings, not one per candidate — and the
     * one with fewer conflicts (overlaps plus crossings), then less length,
     * wins. A tie keeps the stacked one, which is what shipped before.
     */
    const routedPick = (stack: Finalist | null, spread: Finalist | null): Finalist | null => {
      if (stack && spread) {
        const [a, b] = [stack, spread].map((f) => routedGrade(f.items));
        // an overlap and a crossing are both a place the reader has to untangle
        // two lines; ranked separately, one leftover overlap outvoted five
        // crossings on the incident runbook
        const lex = [(b.overlaps + b.crossings) - (a.overlaps + a.crossings), b.length - a.length];
        const spreadWins = (lex.find((v) => v !== 0) ?? 0) < 0;
        return spreadWins ? spread : stack;
      }
      return stack ?? spread;
    };
    let chosen = routedPick(finalist.stack, finalist.spread);
    /**
     * Fold harder past 3:1, when the drawing as routed is no worse (D7b, P9).
     *
     * The bands above put reading order before squareness, and the measure of
     * reading order — connectors advancing along the declared axis — falls
     * with every row a snake adds. So the fewest rows always won, however wide
     * that left the drawing: `chain` (10 steps) came out 5.8:1 and
     * `gen-flow-b` 5.6:1, a strip that is a third of the screen's height at
     * fit. Reading order is still the first quality inside the page's band;
     * past the 3:1 that starts this pass at all, the proportion is the defect,
     * and buying it back costs reading order and nothing else.
     *
     * So: try more rows, fewest first, each the best of its row count by the
     * same bands and decided stack-or-spread on the routing as above; take
     * one only when, against the pick, it has no more crossings or
     * occlusions (straight) and no more crossings plus overlaps, bends or
     * length as routed — a strictly no-worse drawing in a better proportion —
     * and stop at the first that is within 3:1 — but never one squarer than
     * the 1.6:1 a page wants, which is a drawing that has turned. Measured:
     * `chain` 5.79 → 2.73 (length 616 → 588, bends 0 → 0), `gen-flow-b`
     * 5.63 → 2.99 (2839 → 2253, bends 22 → 14). `auth`'s only no-worse fold
     * is four rows at 1.19, its main path running down the page, and
     * `parcel`'s is six rows at 1.10; both keep the rows they had. `delivery` and
     * `gen-flow-a` keep theirs because every fold adds occlusions or bends.
     */
    const FOLD_CEILING = 3;
    const FOLD_FLOOR = 1.6;
    if (chosen && aspectOf(chosen.items) > FOLD_CEILING) {
      const base = chosen;
      const baseRouted = routedGrade(base.items, true);
      const conflicts = (g: RoutedGeometryMetrics): number => g.crossings + g.overlaps;
      for (const rows of [...perRows.keys()].filter((r) => r > base.rows).sort((a, b) => a - b)) {
        const byKind = perRows.get(rows)!;
        const f = routedPick(byKind.stack, byKind.spread);
        if (!f || aspectOf(f.items) >= aspectOf(chosen.items)) continue;
        // ... and not past the proportion a page wants: a fold that lands
        // squarer than that has bought squareness nobody asked for with
        // reading order (`parcel` folded to six rows reads top to bottom)
        const along = axis === 'x' ? ratioOf(f.items) : 1 / ratioOf(f.items);
        if (along < FOLD_FLOOR) continue;
        if (f.bands[0] > base.bands[0] || f.bands[1] > base.bands[1]) continue;
        const g = routedGrade(f.items, true);
        if (conflicts(g) > conflicts(baseRouted) || g.bends > baseRouted.bends || g.length > baseRouted.length) continue;
        chosen = f;
        if (aspectOf(f.items) <= FOLD_CEILING) break;
      }
    }
    if (chosen) { bestItems = chosen.items; bestBands = chosen.bands; }
    if (bestItems === items) return placed;
    // Reshaping must not buy its shape with crossings the strip did not have.
    if ((bestBands?.[0] ?? 0) > crossingsOf(placed)) return placed;
    // `snake()` lays its grid out from the origin, and every other pass leaves
    // the drawing at `MARGIN`. The page is sized as the far edge plus `MARGIN`,
    // so a snake left at the origin came out with 48 px of air on the left and
    // top once a paste moved it onto the page, and 8 px on the right and
    // bottom (measured on `chain`, `auth`, `delivery`: 1036 on a 1044 page).
    const minX = Math.min(...bestItems.map((p) => p.x));
    const minY = Math.min(...bestItems.map((p) => p.y));
    return new Map(bestItems.map((p) => [p.id, { ...p, x: p.x - minX + MARGIN, y: p.y - minY + MARGIN }]));
  };

  const perpendicular: Record<Direction, Direction> = { right: 'down', left: 'up', down: 'right', up: 'left' };
  /**
   * Only flow-reading algorithms are in the pool. `circular` and `radial` both
   * beat `layered` on the measured 13-subgraph file (78.8 and 77.4 against
   * 70.8) but throw away the left-to-right reading a `flowchart LR` author
   * asked for, and `tree` — which keeps it — wins outright at 79.6 anyway.
   */
  const candidates: { dir: Direction; algorithm: AlgorithmName | 'auto' }[] = options.candidates ?? [
    { dir: rootDir, algorithm: 'layered' },
    { dir: rootDir, algorithm: 'tree' },
    { dir: rootDir, algorithm: 'grid' },
    { dir: rootDir, algorithm: 'orthogonal' },
    { dir: rootDir, algorithm: 'auto' },
    { dir: perpendicular[rootDir], algorithm: 'layered' },
    { dir: perpendicular[rootDir], algorithm: 'tree' },
    { dir: perpendicular[rootDir], algorithm: 'grid' },
  ];
  /**
   * Pull a free node to the middle of the things it connects to.
   *
   * Reported as "the vector store is close to both vector search and upsert
   * vectors, and it is more clean rather than just spreading our layout".
   *
   * When a chart has frames, the top level is laid out as *frames*, not as
   * shapes: `placeLevel` lifts every edge to its enclosing frame with `climb`,
   * so `search --> vdb` becomes `retrieval --> vdb`, and the ranker puts `vdb`
   * one rank past a frame 2284 px wide. **The frame's width becomes the edge's
   * length, by construction.** Measured on the RAG chart, `search → vdb` ran
   * 1995 px to reach a node whose only two neighbours were a few hundred pixels
   * away on either side; the whole document was 2705 × 620 and 54% empty.
   *
   * Ranking is the wrong tool for a node like that. It has no position of its
   * own to defend — it is not in either frame — so it belongs where its
   * neighbours are. This moves it there, and only there: a node that is inside
   * a frame stays inside it, a frame itself never moves, and a target that
   * would overlap something is not taken.
   *
   * It runs *inside* the candidate loop rather than after it, which is not a
   * detail: run afterwards it cannot change which arrangement wins, and on the
   * nested case it does — it flips the winner from `layered`/`down` at 94.6 to
   * `layered`/`right` at 98.8. The cost is one pull per candidate.
   *
   * Measured on the RAG chart: score 87.9 → 91.7, crossings 2 → 1, total edge
   * length 9484 → 5933, and `vdb` lands in the gap between the two frames,
   * under the ingestion row and above the query path — which is where the
   * renderer we were measured against puts it.
   */
  const pullFreeNodes = (placed: Map<string, Placement>): Map<string, Placement> => {
    // Only a framed chart has this problem. On an ungrouped chart every node is
    // "free", and pulling them all to their neighbours would undo the snake.
    if (!ir.groups.size) return placed;
    const free = [...placed.values()].filter((p) =>
      !ir.groups.has(p.id) && !owner.get(p.id));
    if (!free.length) return placed;

    const near = new Map<string, string[]>();
    for (const e of ir.edges) {
      if (!placed.has(e.from) || !placed.has(e.to)) continue;
      (near.get(e.from) ?? near.set(e.from, []).get(e.from)!).push(e.to);
      (near.get(e.to) ?? near.set(e.to, []).get(e.to)!).push(e.from);
    }

    const out = new Map(placed);
    const hits = (id: string, x: number, y: number, w: number, h: number): boolean => {
      for (const [other, q] of out) {
        if (other === id) continue;
        // A frame is an obstacle too. This used to let a free shape land on
        // any frame, on the theory that the centroid of its neighbours falls
        // in the gap *between* frames; often it falls on one. Found by fuzzing
        // 200 charts of sections plus free shapes: 76 free shapes drawn on top
        // of a frame they are not in (principle P1). A blocked centroid now
        // leaves the shape where the layout put it, which overlaps nothing.
        if (x < q.x + q.w && q.x < x + w && y < q.y + q.h && q.y < y + h) return true;
      }
      return false;
    };

    for (const p of free) {
      const ns = (near.get(p.id) ?? []).map((id) => out.get(id)).filter(Boolean) as Placement[];
      if (!ns.length) continue;
      const cx = ns.reduce((a, q) => a + q.x + q.w / 2, 0) / ns.length;
      const cy = ns.reduce((a, q) => a + q.y + q.h / 2, 0) / ns.length;
      const wantX = Math.round(cx - p.w / 2);
      const wantY = Math.round(cy - p.h / 2);
      if (hits(p.id, wantX, wantY, p.w, p.h)) continue;
      out.set(p.id, { ...p, x: wantX, y: wantY });
    }

    // `absolute()` normalises to `MARGIN` before this runs, not after, and a
    // centroid can sit above or left of everything else. Without this a node
    // came out at y = −28 and the page clipped it.
    let minX = Infinity;
    let minY = Infinity;
    for (const q of out.values()) { minX = Math.min(minX, q.x); minY = Math.min(minY, q.y); }
    if (minX >= MARGIN && minY >= MARGIN) return out;
    const dx = MARGIN - Math.min(minX, MARGIN);
    const dy = MARGIN - Math.min(minY, MARGIN);
    const shifted = new Map<string, Placement>();
    for (const [id, q] of out) shifted.set(id, { ...q, x: q.x + dx, y: q.y + dy });
    return shifted;
  };

  /**
   * Fold a framed chart into columns when the search turned it.
   *
   * The candidate search above scores the top level on `measure()`, and on a
   * large framed `flowchart LR` that picks a *portrait* stack. Measured on the
   * reported 15-frame aircraft chart: `layered`/`down` at 2935 × 3937, ratio
   * 0.75, with 71% of connectors reading forward, beat the `layered`/`right`
   * strip at 11037 × 772 because the strip is ratio 14. Neither is a drawing of
   * a left-to-right chart. `snakeIfStrip` is the answer for a strip without
   * frames and refuses a framed one, because it moves shapes without their
   * contents.
   *
   * This folds at the top level instead, where each item is a whole frame and
   * `absolute()` brings its contents with it. Consecutive ranks of the strip
   * fill a column, top to bottom, until a height budget is spent; the next
   * column starts at the top again. Every connector then points down its column
   * or across to a later one — never back. A frame then moves, between its
   * latest upstream and earliest downstream neighbour, to the column that keeps
   * its connectors shortest: a sink such as an observability frame stays beside
   * what feeds it rather than taking a column of its own.
   *
   * That is the shape of the drawing we were compared against, and it was
   * checked against it: that renderer's own column assignment, rebuilt on our
   * frames, measures ratio 3.80 and 31 straight-line crossings; the fold chosen
   * here measures 3.83 and 34, on 36% less area than the portrait stack, with
   * 84% of connectors reading forward.
   *
   * It is **not** a better score, and it does not pretend to be. The portrait
   * stack has 15 crossings; so does no arrangement that reads left to right,
   * ours or theirs. So this runs only when the search's winner has already
   * broken the declared axis — the rule `snakeIfStrip` states, "snaking may
   * narrow a drawing; it may not turn it", applied to the one place it was not.
   * A framed chart that comes out the right way round is never touched.
   */
  /** the columns of each fold candidate, and of the one chosen — the grid uses them */
  const foldColumns = new WeakMap<Placement[], string[][]>();
  let chosenFoldColumns: string[][] | null = null;

  const foldFrames = (current: Map<string, Placement>): Map<string, Placement> => {
    if (!ir.groups.size || top.length < 3) return current;
    const axis = MEASURE_AXIS;
    const across = axis === 'x' ? 'y' : 'x';
    const alongSize = axis === 'x' ? 'w' : 'h';
    const acrossSize = axis === 'x' ? 'h' : 'w';
    const ratioOf = (m: Map<string, Placement>): number => {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const p of m.values()) {
        x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y);
        x1 = Math.max(x1, p.x + p.w); y1 = Math.max(y1, p.y + p.h);
      }
      return (x1 - x0) / Math.max(1, y1 - y0);
    };
    // Along the declared axis, and no more than six times as long as it is
    // wide — the same ceiling the snake uses.
    const admissible = (m: Map<string, Placement>): boolean => {
      const r = axis === 'x' ? ratioOf(m) : 1 / ratioOf(m);
      return r >= 1 && r <= 6;
    };
    if (axis === 'x' ? ratioOf(current) >= 1 : ratioOf(current) <= 1) return current;

    const strip = placeLevel(top, rootDir, 'layered');
    const gapAlong = DEFAULT_SPACING.rankGap;
    const gapAcross = DEFAULT_SPACING.nodeGap;

    // The top-level graph: every edge lifted to the top-level item holding its end.
    const topSet = new Set(top);
    const rootOf = (id: string): string | null => {
      let cur: string | null = id;
      while (cur && !topSet.has(cur)) cur = owner.get(cur) ?? null;
      return cur;
    };
    const lifted: LayoutEdge[] = [];
    const seen = new Set<string>();
    for (const e of ir.edges) {
      const a = rootOf(e.from), b = rootOf(e.to);
      if (!a || !b || a === b || seen.has(`${a} ${b}`)) continue;
      seen.add(`${a} ${b}`);
      lifted.push({ id: `t${lifted.length}`, from: a, to: b });
    }
    const back = findBackEdges(strip.items.map((p) => p.id), lifted);
    const preds = new Map<string, string[]>();
    const succs = new Map<string, string[]>();
    for (const l of lifted) {
      if (back.has(`${l.from} ${l.to}`)) continue;
      (preds.get(l.to) ?? preds.set(l.to, []).get(l.to)!).push(l.from);
      (succs.get(l.from) ?? succs.set(l.from, []).get(l.from)!).push(l.to);
    }

    const rank = ranksOf(strip.items, axis);
    const ordered = [...strip.items].sort((a, b) =>
      rank.get(a.id)! - rank.get(b.id)! || (a[across] as number) - (b[across] as number));
    const byRank: Placement[][] = [];
    for (const p of ordered) (byRank[rank.get(p.id)!] ??= []).push(p);
    const sizeOf = (p: Placement): number => p[acrossSize] as number;
    const spanOf = (list: Placement[]): number =>
      list.reduce((s, p) => s + sizeOf(p), 0) + gapAcross * (list.length - 1);

    const fold = (budget: number): Placement[] => {
      // 1. consecutive ranks fill a column until the budget is spent
      const colOf = new Map<string, number>();
      let cols = 0;
      let used = Infinity;
      for (const list of byRank) {
        if (!list?.length) continue;
        const span = spanOf(list);
        if (used + gapAcross + span > budget) { cols++; used = -gapAcross; }
        for (const p of list) colOf.set(p.id, cols - 1);
        used += gapAcross + span;
      }
      // 2. each frame to the column, between its latest upstream and earliest
      //    downstream neighbour, that keeps its connectors shortest; a hop of
      //    more than one column costs extra, because it flies over a column
      const height = new Array<number>(cols).fill(-gapAcross);
      for (const p of ordered) height[colOf.get(p.id)!] += gapAcross + sizeOf(p);
      const cost = (id: string, c: number): number => {
        let s = 0;
        for (const u of preds.get(id) ?? []) { const d = c - colOf.get(u)!; s += d + 4 * Math.max(0, d - 1); }
        for (const v of succs.get(id) ?? []) { const d = colOf.get(v)! - c; s += d + 4 * Math.max(0, d - 1); }
        return s;
      };
      for (let round = 0; round < 4; round++) {
        let moved = false;
        for (const p of ordered) {
          const cur = colOf.get(p.id)!;
          const lo = Math.max(0, ...(preds.get(p.id) ?? []).map((u) => colOf.get(u)!));
          const hi = Math.min(cols - 1, ...(succs.get(p.id) ?? []).map((v) => colOf.get(v)!));
          let best = cur;
          let bestCost = cost(p.id, cur);
          for (let c = lo; c <= hi; c++) {
            if (c === cur || height[c] + gapAcross + sizeOf(p) > budget) continue;
            const k = cost(p.id, c);
            if (k < bestCost) { best = c; bestCost = k; }
          }
          if (best === cur) continue;
          height[cur] -= gapAcross + sizeOf(p);
          height[best] += gapAcross + sizeOf(p);
          colOf.set(p.id, best);
          moved = true;
        }
        if (!moved) break;
      }
      // 3. a column reads downstream from the top; frames of one rank are
      //    ordered by where their neighbours in other columns sit
      const columns: Placement[][] = Array.from({ length: cols }, () => []);
      for (const p of ordered) columns[colOf.get(p.id)!].push(p);
      const slot = new Map<string, number>();
      const index = (): void => columns.forEach((col) =>
        col.forEach((p, i) => slot.set(p.id, i / Math.max(1, col.length - 1))));
      index();
      for (let sweep = 0; sweep < 4; sweep++) {
        for (const col of columns) {
          const key = new Map(col.map((p) => {
            const ns = [...(preds.get(p.id) ?? []), ...(succs.get(p.id) ?? [])]
              .filter((n) => colOf.get(n) !== colOf.get(p.id));
            return [p.id, ns.length ? ns.reduce((s, n) => s + slot.get(n)!, 0) / ns.length : slot.get(p.id)!];
          }));
          col.sort((a, b) => rank.get(a.id)! - rank.get(b.id)! || key.get(a.id)! - key.get(b.id)!);
        }
        index();
      }
      const out: Placement[] = [];
      const slack = new Map<string, number>();
      let at = 0;
      for (const col of columns) {
        if (!col.length) continue;
        const width = Math.max(...col.map((p) => p[alongSize] as number));
        let y = 0;
        for (const p of col) {
          out.push({ ...p, [axis]: at, [across]: y } as Placement);
          slack.set(p.id, width - (p[alongSize] as number));
          y += sizeOf(p) + gapAcross;
        }
        at += width + gapAlong;
      }
      foldColumns.set(out, columns.filter((c) => c.length).map((c) => c.map((p) => p.id)));
      return alignInColumns(out, slack);
    };

    /**
     * Slide each frame along the flow, inside its own column's spare width, to
     * where its connectors line up with their partners.
     *
     * A column is as wide as its widest frame, and every frame used to sit at
     * the column's leading edge — so on `aircraft` the Lakehouse, fed from the
     * middle of the eight-step Decode chain above it, sat at Decode's left end
     * and its connectors ran back along the whole chain. The renderer we were
     * compared against puts it under the step that feeds it. The offset is the
     * median of the along-axis gaps between each connected pair of leaves,
     * clamped to the column: a frame never leaves its column, so no two
     * columns can meet and nothing moves across the flow.
     */
    const centreAlong = (p: Placement): number => (p[axis] as number) + (p[alongSize] as number) / 2;
    const leafLinks: { from: string; to: string; a: string; b: string }[] = [];
    for (const e of ir.edges) {
      const a = rootOf(e.from), b = rootOf(e.to);
      if (a && b && a !== b) leafLinks.push({ from: e.from, to: e.to, a, b });
    }
    const alignInColumns = (items: Placement[], slack: Map<string, number>): Placement[] => {
      const cols = foldColumns.get(items);
      const base = new Map(items.map((p) => [p.id, p[axis] as number]));
      const off = new Map(items.map((p) => [p.id, 0]));
      const shifted = (): Placement[] =>
        items.map((p) => ({ ...p, [axis]: base.get(p.id)! + off.get(p.id)! } as Placement));
      for (let round = 0; round < 3; round++) {
        const where = absolute({ items: shifted(), w: 0, h: 0 });
        let moved = false;
        for (const p of items) {
          const room = slack.get(p.id) ?? 0;
          if (room < 1) continue;
          const gaps: number[] = [];
          for (const l of leafLinks) {
            const mine = l.a === p.id ? l.from : l.b === p.id ? l.to : null;
            if (!mine) continue;
            const other = mine === l.from ? l.to : l.from;
            const pm = where.get(mine), po = where.get(other);
            if (pm && po) gaps.push(centreAlong(po) - centreAlong(pm));
          }
          if (!gaps.length) continue;
          gaps.sort((x, y) => x - y);
          const mid = gaps.length >> 1;
          const want = gaps.length % 2 ? gaps[mid] : (gaps[mid - 1] + gaps[mid]) / 2;
          const next = Math.round(Math.max(0, Math.min(room, off.get(p.id)! + want)));
          if (Math.abs(next - off.get(p.id)!) >= 1) { off.set(p.id, next); moved = true; }
        }
        if (!moved) break;
      }
      const res = shifted();
      if (cols) foldColumns.set(res, cols);
      return res;
    };

    // Budgets from the tallest frame up to the whole strip stacked, in tenths.
    const tallest = Math.max(...strip.items.map(sizeOf));
    const total = strip.items.reduce((s, p) => s + sizeOf(p) + gapAcross, 0);
    const lexLess = (a: number[], b: number[]): boolean => {
      for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i];
      return false;
    };
    let best: Map<string, Placement> | null = null;
    let bestBands: number[] | null = null;
    let bestCols: string[][] | null = null;
    /**
     * Chosen on reading order, then connector length — not on crossings.
     *
     * The straight-line crossing count draws a connector between two frames
     * in one column as a diagonal through everything between them, where the
     * router runs an orthogonal channel (G8 in `60-production-plan.md`). It
     * picked the wrong fold outright once folds were aligned: measured on
     * `aircraft`,
     *
     *     budget  ratio  straight ×  routed ×  L→R    length
     *       2     3.83      37         36      0.854  32717   ← five stage columns
     *       3     2.19      28         29      0.780  35742
     *       6     1.10      22         24      0.768  39314   ← crossings picked this
     *
     * and 6 is a near-square of two tall columns whose flow runs downward —
     * the drawing least like a `flowchart LR`. Reading order is the reason
     * the fold exists, and length tracks the routed length (26 431 against
     * 34 125 for 6); both come free with `measure()`. Routing each candidate
     * would settle it exactly, at ~50 ms a candidate — past the time budget.
     */
    const sign: 1 | -1 = rootDir === 'left' || rootDir === 'up' ? -1 : 1;
    const edgeList = ir.edges.map((e) => ({ from: e.from, to: e.to }));
    for (let k = 0; k <= 10; k++) {
      const folded = fold(tallest + ((total - tallest) * k) / 10);
      const trialCols = foldColumns.get(folded) ?? null;
      const trial = pullFreeNodes(absolute({ items: folded, w: 0, h: 0 }));
      if (!admissible(trial)) continue;
      const q = gradeOf(trial);
      const leaves = [...trial.values()].filter((p) => !ir.groups.has(p.id));
      const reading = Math.round(forwardFraction(leaves, edgeList, axis, sign) * 100) / 100;
      const bands = [-reading, Math.round(q.totalEdgeLength), q.crossings];
      if (!bestBands || lexLess(bands, bestBands)) { best = trial; bestBands = bands; bestCols = trialCols; }
    }
    if (best && bestCols) chosenFoldColumns = bestCols;
    return best ?? current;
  };

  /**
   * Put the top-level frames on a grid: a column shares a leading edge, a row
   * shares a top.
   *
   * Principle P7 and HOLA (`70-clean-diagram-principles.md`): people drawing
   * by hand align boxes on shared edges, and prefer layouts that do. Measured
   * before this, every framed chart in the corpus — reported and generated —
   * had its frames on nearly as many distinct left edges and tops as it had
   * frames (`aircraft` 12 and 12 for 15 frames; `gen-arch-c` 11 and 17 for
   * 18), because every top-level arrangement centres a frame in its rank and
   * the fold slid frames to line up with what fed them. It read as scattered.
   *
   * Columns are the ranks of the arrangement along the reading axis
   * (`ranksOf`, the same clustering the snake uses); each keeps its frames in
   * their existing order. Row `k` is the `k`-th frame of every column, as tall
   * as the tallest of them, so tops line up across the drawing. Gaps are the
   * engine's own. Nothing moves to another column or changes place in one,
   * so which frame is next to which is unchanged — only the edges line up.
   * Runs on any framed chart with more than one column.
   */
  const snapGrid = (current: Map<string, Placement>): Map<string, Placement> => {
    if (options.grid === false || !ir.groups.size || top.length < 3) return current;
    const axis = MEASURE_AXIS;
    const across = axis === 'x' ? 'y' : 'x';
    const alongSize = axis === 'x' ? 'w' : 'h';
    const acrossSize = axis === 'x' ? 'h' : 'w';
    const items = top.map((id) => current.get(id)).filter((p): p is Placement => !!p);
    // the fold's own columns when it made this arrangement — re-deriving them
    // from centres split a column whose frames the fold had aligned apart;
    // otherwise the arrangement's ranks along the reading axis
    let columns: Placement[][];
    if (chosenFoldColumns) {
      columns = chosenFoldColumns.map((c) => c.map((id) => current.get(id)).filter((p): p is Placement => !!p));
    } else {
      const rank = ranksOf(items, axis);
      const cols: Placement[][] = [];
      for (const p of items) (cols[rank.get(p.id)!] ??= []).push(p);
      columns = cols.filter((c) => c?.length)
        .map((c) => c.sort((a, b) => (a[across] as number) - (b[across] as number)));
    }
    if (columns.length < 2) return current;
    const gapAlong = DEFAULT_SPACING.rankGap;
    const gapAcross = DEFAULT_SPACING.nodeGap;

    // which top-level items talk to which, weighted by connector count
    const topSet = new Set(top);
    const rootOf = (id: string): string | null => {
      let cur: string | null = id;
      while (cur && !topSet.has(cur)) cur = owner.get(cur) ?? null;
      return cur;
    };
    const nbrs = new Map<string, string[]>();
    for (const e of ir.edges) {
      const a = rootOf(e.from), b = rootOf(e.to);
      if (!a || !b || a === b) continue;
      (nbrs.get(a) ?? nbrs.set(a, []).get(a)!).push(b);
      (nbrs.get(b) ?? nbrs.set(b, []).get(b)!).push(a);
    }

    /**
     * Rows are slots, and a column need not fill them from the top: a frame
     * may skip rows to sit level with what it connects to. Filling every
     * column from row 0 was measured first and pulled frames away from their
     * partners — routed crossings 9 → 15 on `gen-arch-b`, 6 → 16 on
     * `gen-arch-c`. So, in sweeps back and forth: order each column's frames
     * by where their neighbours sit (the barycentre heuristic, which is what
     * crossing reduction between two columns is), then give them slots in
     * that order by dynamic programming, minimising the distance from each
     * frame's slot to its neighbours' centre.
     */
    const rowsN = Math.max(...columns.map((c) => c.length)) + 1;
    const slotOf = new Map<string, number>();
    columns.forEach((c) => c.forEach((p, k) => slotOf.set(p.id, k)));
    const layout = (): { rowAt: number[] } => {
      const rowH = new Array<number>(rowsN).fill(0);
      for (const c of columns) for (const p of c) {
        const k = slotOf.get(p.id)!;
        rowH[k] = Math.max(rowH[k], p[acrossSize] as number);
      }
      const rowAt: number[] = [];
      let acc = 0;
      for (let k = 0; k < rowsN; k++) { rowAt[k] = acc; if (rowH[k]) acc += rowH[k] + gapAcross; }
      return { rowAt };
    };
    const centreOf = (id: string, rowAt: number[]): number => {
      const p = current.get(id)!;
      return rowAt[slotOf.get(id) ?? 0] + (p[acrossSize] as number) / 2;
    };
    for (let sweep = 0; sweep < 6; sweep++) {
      const order = sweep % 2 ? [...columns].reverse() : columns;
      for (const col of order) {
        const { rowAt } = layout();
        const inCol = new Set(col.map((p) => p.id));
        const want = new Map(col.map((p) => {
          const ns = (nbrs.get(p.id) ?? []).filter((n) => !inCol.has(n) && slotOf.has(n));
          return [p.id, ns.length ? ns.reduce((t, n) => t + centreOf(n, rowAt), 0) / ns.length : centreOf(p.id, rowAt)];
        }));
        // the order stays: a fold column reads downstream from the top, and any
        // column keeps the order its layout gave it — reordering by neighbours
        // was tried and put Aircraft Connectivity below the ingestion frame it
        // feeds. Only which rows the frames take is chosen here.
        // slots in order: dp[i][k] = best cost placing the first i frames with
        // frame i-1 in slot k
        const m = col.length;
        const slotCentre = (k: number, p: Placement): number => rowAt[k] + (p[acrossSize] as number) / 2;
        const INF = Number.POSITIVE_INFINITY;
        const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(rowsN).fill(INF));
        const from: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(rowsN).fill(-1));
        for (let k = 0; k < rowsN; k++) dp[1][k] = Math.abs(slotCentre(k, col[0]) - want.get(col[0].id)!);
        for (let i = 2; i <= m; i++) {
          let best = INF, arg = -1;
          for (let k = 0; k < rowsN; k++) {
            if (k > 0 && dp[i - 1][k - 1] < best) { best = dp[i - 1][k - 1]; arg = k - 1; }
            if (best < INF) {
              dp[i][k] = best + Math.abs(slotCentre(k, col[i - 1]) - want.get(col[i - 1].id)!);
              from[i][k] = arg;
            }
          }
        }
        let k = 0;
        for (let j = 1; j < rowsN; j++) if (dp[m][j] < dp[m][k]) k = j;
        for (let i = m; i >= 1; i--) { slotOf.set(col[i - 1].id, k); k = from[i][k]; }
      }
    }

    // Then adjacent swaps inside a column, kept when they cut crossings among
    // the frame-to-frame connectors — drawn centre to centre, which at this
    // level (a dozen or two boxes) is cheap and exact enough to rank swaps.
    const colIndex = new Map<string, number>();
    columns.forEach((c, i) => c.forEach((p) => colIndex.set(p.id, i)));
    const pairs: [string, string][] = [];
    for (const [a, ns] of nbrs) for (const b of ns) if (a < b && colIndex.has(a) && colIndex.has(b)) pairs.push([a, b]);
    const macroCrossings = (): number => {
      const { rowAt } = layout();
      const pt = (id: string) => ({ x: colIndex.get(id)!, y: centreOf(id, rowAt) });
      const turn = (o: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }) =>
        (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
      let n = 0;
      for (let i = 0; i < pairs.length; i++) {
        for (let j = i + 1; j < pairs.length; j++) {
          const [a, b] = pairs[i], [c, d] = pairs[j];
          if (a === c || a === d || b === c || b === d) continue;
          const p = pt(a), q = pt(b), r = pt(c), t = pt(d);
          const d1 = turn(r, t, p), d2 = turn(r, t, q), d3 = turn(p, q, r), d4 = turn(p, q, t);
          if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) n++;
        }
      }
      return n;
    };
    let crossings = macroCrossings();
    for (let round = 0; round < 4 && crossings > 0; round++) {
      let improved = false;
      for (const col of columns) {
        for (let i = 0; i + 1 < col.length; i++) {
          const a = col[i], b = col[i + 1];
          // never above a frame it feeds: a swap that saves a crossing by
          // making the flow run up the column is not a saving
          if ((nbrs.get(a.id) ?? []).includes(b.id)) continue;
          const sa = slotOf.get(a.id)!, sb = slotOf.get(b.id)!;
          slotOf.set(a.id, sb); slotOf.set(b.id, sa);
          const c = macroCrossings();
          if (c < crossings) { crossings = c; col[i] = b; col[i + 1] = a; improved = true; }
          else { slotOf.set(a.id, sa); slotOf.set(b.id, sb); }
        }
      }
      if (!improved) break;
    }

    const { rowAt } = layout();
    const out: Placement[] = [];
    let at = 0;
    for (const col of columns) {
      for (const p of col) out.push({ ...p, [axis]: at, [across]: rowAt[slotOf.get(p.id)!] } as Placement);
      at += Math.max(...col.map((p) => p[alongSize] as number)) + gapAlong;
    }
    const snapped = pullFreeNodes(absolute({ items: out, w: 0, h: 0 }));
    // Only where it is worth it: the grid must remove at least a third of the
    // distinct frame edges. A timeline whose periods already share a top gained
    // one edge and four bends from it, and nothing else.
    const edgesOf = (m: Map<string, Placement>): number => {
      const ps = top.map((id) => m.get(id)).filter((p): p is Placement => !!p);
      return new Set(ps.map((p) => Math.round(p[axis] as number))).size
        + new Set(ps.map((p) => Math.round(p[across] as number))).size;
    };
    if (edgesOf(snapped) > (edgesOf(current) * 2) / 3) return current;
    // Alignment is worth longer connectors, and not more tangles: judged on
    // the routes (P9), the grid stands unless it adds more crossings or
    // overlaps than one in twenty connectors. Measured when chosen: `aircraft`
    // 36 → 37 on 82 connectors (kept — 4 frame edges instead of 12); the
    // generated architectures +4 to +7 on ~60–80 (refused, they keep theirs).
    const conflicts = (m: Map<string, Placement>): number => {
      const g = routedGrade([...m.values()]);
      return g.crossings + g.overlaps;
    };
    const allowance = Math.ceil(ir.edges.length / 20);
    return conflicts(snapped) <= conflicts(current) + allowance ? snapped : current;
  };

  /**
   * Place each section beside the one that feeds it, lined up on the shapes
   * the connector joins — the way a person draws it.
   *
   * Reported against the competitor's render of the aircraft chart: "we read
   * from left to right and the preceding sections must come one after
   * another towards the right by appropriately aligning the contents". Their
   * drawing does exactly that: *Aircraft Connectivity* sits under *Aircraft
   * Platform*, shifted so its Cabin Access Point is right under the Edge
   * Storage that feeds it; *the ingestion section* sits right of it, level with the
   * connector out of Chunking. Every section-to-section connector is a short
   * straight hop, where a grid of columns makes it fly across a column.
   *
   * Sections are taken in flow order. Each tries, for every connector to a
   * section already placed: right of that section, level with the connected
   * shape; and below it, with the connected shapes on one vertical. A section
   * with nothing upstream placed yet tries the mirror images beside what it
   * feeds. A candidate that would touch a placed section slides along until
   * it is free, so nothing can overlap. The cheapest wins: connector length,
   * plus growth of the drawing, plus a heavy charge for reading backwards.
   *
   * This is one arrangement among the others: it is routed with the one it
   * would replace, and wins only on fewer conflicts, or as few and shorter.
   */
  const flowPackRaw = (current: Map<string, Placement>, breaks: ReadonlySet<string> | null = null): Map<string, Placement> => {
    // A top-down chart is packed in transposed space — the flow axis becomes
    // x, so "beside what feeds it" is "below", and the width charge falls on
    // height — and transposed back at the end. Reported on the e-commerce TD
    // chart: without this every section stacked straight down and each
    // service's connector to its database ran the height of the page.
    const T = !(rootDir === 'right' || rootDir === 'left');
    const GAP_X = DEFAULT_SPACING.rankGap;
    const GAP_Y = DEFAULT_SPACING.nodeGap;
    const topSet = new Set(top);
    const rootOf = (id: string): string | null => {
      let cur: string | null = id;
      while (cur && !topSet.has(cur)) cur = owner.get(cur) ?? null;
      return cur;
    };
    const items = top.map((id) => current.get(id)).filter((p): p is Placement => !!p);
    // each shape's offset inside its section: lay every section out at 0,0
    const at0 = absolute({ items: items.map((p) => ({ ...p, x: 0, y: 0 })), w: 0, h: 0 });
    const rel = (leaf: string) => {
      const q = at0.get(leaf)!;
      const cx = q.x - MARGIN + q.w / 2, cy = q.y - MARGIN + q.h / 2;
      return T ? { cx: cy, cy: cx } : { cx, cy };
    };
    const links: { a: string; b: string; from: string; to: string }[] = [];
    for (const e of ir.edges) {
      const a = rootOf(e.from), b = rootOf(e.to);
      if (a && b && a !== b && at0.has(e.from) && at0.has(e.to)) links.push({ a, b, from: e.from, to: e.to });
    }
    const back = findBackEdges(items.map((p) => p.id), links.map((l, i) => ({ id: `f${i}`, from: l.a, to: l.b })));
    const fwd = links.filter((l) => !back.has(`${l.a} ${l.b}`));

    // flow order: the current arrangement's order along the reading axis
    const order = [...items].sort((p, q) => (T ? p.y - q.y || p.x - q.x : p.x - q.x || p.y - q.y)).map((p) => p.id);
    const size = new Map(items.map((p) => [p.id, T ? { w: p.h, h: p.w } : { w: p.w, h: p.h }]));
    const placed = new Map<string, { x: number; y: number; w: number; h: number }>();
    const hits = (x: number, y: number, w: number, h: number, self: string): boolean => {
      for (const [id, q] of placed) {
        if (id === self) continue;
        if (x < q.x + q.w + GAP_X / 2 && q.x < x + w + GAP_X / 2 && y < q.y + q.h + GAP_Y / 2 && q.y < y + h + GAP_Y / 2) return true;
      }
      return false;
    };
    const bbox = () => {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const q of placed.values()) { x0 = Math.min(x0, q.x); y0 = Math.min(y0, q.y); x1 = Math.max(x1, q.x + q.w); y1 = Math.max(y1, q.y + q.h); }
      return { x0, y0, x1, y1 };
    };
    /**
     * A connector as the router tends to draw it between two sections: an L,
     * horizontal then vertical or the other way round. Returned as both
     * variants' segments so a cost can take the kinder one.
     */
    type Seg = [number, number, number, number];
    const ls = (ax: number, ay: number, bx: number, by: number): [Seg[], Seg[]] => [
      [[ax, ay, bx, ay], [bx, ay, bx, by]],
      [[ax, ay, ax, by], [ax, by, bx, by]],
    ];
    const hitsBox = (sg: Seg, q: { x: number; y: number; w: number; h: number }): boolean =>
      Math.max(sg[0], sg[2]) > q.x + 4 && Math.min(sg[0], sg[2]) < q.x + q.w - 4
      && Math.max(sg[1], sg[3]) > q.y + 4 && Math.min(sg[1], sg[3]) < q.y + q.h - 4;
    // no destructuring: this and `cost` are the inner loop of every seat
    const segsCross = (s: Seg, o: Seg): boolean => {
      const hA = s[1] === s[3], hC = o[1] === o[3];
      if (hA === hC) return false;                     // parallel runs do not cross
      const h = hA ? s : o, v = hA ? o : s;
      const x = v[0], y = h[1];
      return x > Math.min(h[0], h[2]) + 1 && x < Math.max(h[0], h[2]) - 1 && y > Math.min(v[1], v[3]) + 1 && y < Math.max(v[1], v[3]) - 1;
    };
    /** connectors between sections already placed, as their L paths */
    const placedPaths = (except: string): Seg[] => {
      const out: Seg[] = [];
      for (const l of fwd) {
        if (l.a === except || l.b === except) continue;
        const qa = placed.get(l.a), qb = placed.get(l.b);
        if (!qa || !qb) continue;
        const p1 = rel(l.from), p2 = rel(l.to);
        out.push(...ls(qa.x + p1.cx, qa.y + p1.cy, qb.x + p2.cx, qb.y + p2.cy)[0]);
      }
      return out;
    };
    // a connector struck through a third section, and one crossing another,
    // are what the reader has to untangle — measured on `aircraft`, 7 of its
    // 15 routed crossings were connectors run across a section between them
    const THROUGH = 400;
    const CROSS = 150;
    // each section's connectors to other sections, with the offsets of the
    // shapes they join — fixed for the whole pass, read for every seat
    type Link = { src: boolean; otherSec: string; p1: { cx: number; cy: number }; p2: { cx: number; cy: number } };
    const linksOf = new Map<string, Link[]>();
    for (const l of fwd) {
      for (const src of [true, false]) {
        const id = src ? l.a : l.b;
        const list = linksOf.get(id) ?? linksOf.set(id, []).get(id)!;
        list.push({ src, otherSec: src ? l.b : l.a, p1: rel(src ? l.from : l.to), p2: rel(src ? l.to : l.from) });
      }
    }
    const cost = (id: string, x: number, y: number, others: Seg[] = placedPaths(id), b = bbox()): number => {
      const { w, h } = size.get(id)!;
      let c = 0;
      for (const l of linksOf.get(id) ?? []) {
        const q = placed.get(l.otherSec);
        if (!q) continue;
        const ax = x + l.p1.cx, ay = y + l.p1.cy, bx = q.x + l.p2.cx, by = q.y + l.p2.cy;
        c += Math.abs(ax - bx) + Math.abs(ay - by);
        // reading backwards: the target left of its source
        const sx = l.src ? ax : bx, tx = l.src ? bx : ax;
        if (tx < sx) c += 4 * (sx - tx);
        let bestPath = Infinity;
        for (const [s0, s1] of ls(ax, ay, bx, by)) {
          let k = 0;
          for (const [sid, box] of placed) {
            if (sid === id || sid === l.otherSec) continue;
            if (hitsBox(s0, box) || hitsBox(s1, box)) k += THROUGH;
          }
          for (const o of others) { if (segsCross(s0, o)) k += CROSS; if (segsCross(s1, o)) k += CROSS; }
          if (k < bestPath) bestPath = k;
        }
        c += bestPath;
      }
      const gx = Math.max(0, x + w - b.x1) + Math.max(0, b.x0 - x);
      const gy = Math.max(0, y + h - b.y1) + Math.max(0, b.y0 - y);
      // Width costs more than height: a flow read left to right has to fit a
      // screen at a readable zoom. Measured over 0.5–3 on the architecture
      // charts: 3 took `aircraft` from ratio 5.56 to 3.98 and its routed
      // crossings from 18 to 15; below 1.5 it ran off to the right.
      return c + 3 * gx + 0.5 * gy;
    };
    const free = (id: string, x: number, y: number, slide: 'x' | 'y'): { x: number; y: number } => {
      const { w, h } = size.get(id)!;
      for (let k = 0; k < 400; k++) {
        const d = Math.ceil(k / 2) * 24 * (k % 2 ? 1 : -1);
        const cx = slide === 'x' ? x + Math.max(0, d) : x;   // sliding right only, never back
        const cy = slide === 'y' ? y + d : y;
        if (!hits(cx, cy, w, h, id)) return { x: cx, y: cy };
      }
      return { x, y };
    };

    /** a new line: at the leading edge, as high as it fits under what is placed */
    const lineStarts = (id: string): { x: number; y: number }[] => {
      const { w, h } = size.get(id)!;
      const b = bbox();
      const out: { x: number; y: number }[] = [];
      const ys = new Set<number>([b.y1 + GAP_Y]);
      for (const q of placed.values()) ys.add(q.y + q.h + GAP_Y);
      for (const y of ys) if (!hits(b.x0, y, w, h, id)) out.push({ x: b.x0, y });
      return out.length ? out : [{ x: b.x0, y: b.y1 + GAP_Y }];
    };
    /** where `id` could go, beside every placed section it connects to */
    const candidatesFor = (id: string): { x: number; y: number }[] => {
      const { w, h } = size.get(id)!;
      const cands: { x: number; y: number }[] = [];
      if (breaks?.has(id) && placed.size) return lineStarts(id);
      for (const l of fwd) {
        if (l.b === id && placed.has(l.a)) {
          const q = placed.get(l.a)!, s1 = rel(l.from), t1 = rel(l.to);
          cands.push(free(id, q.x + q.w + GAP_X, q.y + s1.cy - t1.cy, 'y'));  // right, level
          cands.push(free(id, q.x + s1.cx - t1.cx, q.y + q.h + GAP_Y, 'x'));  // below, aligned
          cands.push(free(id, q.x + s1.cx - t1.cx, q.y - GAP_Y - h, 'x'));    // above, aligned
          cands.push(free(id, q.x + q.w + GAP_X, q.y, 'y'));                  // right, top-aligned
        }
        if (l.a === id && placed.has(l.b)) {
          const q = placed.get(l.b)!, s1 = rel(l.from), t1 = rel(l.to);
          cands.push(free(id, q.x - GAP_X - w, q.y + t1.cy - s1.cy, 'y'));
          cands.push(free(id, q.x + t1.cx - s1.cx, q.y - GAP_Y - h, 'x'));
          cands.push(free(id, q.x + t1.cx - s1.cx, q.y + q.h + GAP_Y, 'x'));
        }
      }
      if (!cands.length) { const b = bbox(); cands.push(free(id, b.x0, b.y1 + GAP_Y, 'x')); }
      return cands;
    };
    const place = (id: string, keep?: { x: number; y: number }): void => {
      const { w, h } = size.get(id)!;
      const cands = candidatesFor(id);
      if (keep) cands.unshift(keep);
      const b = bbox();
      let best = cands[0], bestCost = Infinity;
      const others = placedPaths(id);
      for (const c of cands) {
        const k = cost(id, c.x, c.y, others, b);
        if (k < bestCost - 1e-6) { best = c; bestCost = k; }
      }
      placed.set(id, { x: best.x, y: best.y, w, h });
    };

    const pending = [...order];
    placed.set(pending[0], { x: 0, y: 0, ...size.get(pending[0])! });
    pending.shift();
    while (pending.length) {
      // the next section in flow order that touches something placed
      let idx = pending.findIndex((id) => fwd.some((l) => (l.a === id && placed.has(l.b)) || (l.b === id && placed.has(l.a))));
      if (idx < 0) idx = 0;
      place(pending.splice(idx, 1)[0]);
    }
    // Refinement: with everything down, each section may move to a better
    // seat — the first ones were placed before most of their neighbours
    // existed. Its current seat competes and wins ties, so this only improves.
    for (let round = 0; round < 2; round++) {
      for (const id of order) {
        const cur = placed.get(id)!;
        placed.delete(id);
        place(id, { x: cur.x, y: cur.y });
      }
    }
    const b = bbox();
    const out = items.map((p) => {
      const q = placed.get(p.id)!;
      const a = Math.round(q.x - b.x0), c = Math.round(q.y - b.y0);
      return { ...p, x: T ? c : a, y: T ? a : c };
    });
    return pullFreeNodes(absolute({ items: out, w: 0, h: 0 }));
  };
  const flowPack = (current: Map<string, Placement>): Map<string, Placement> => {
    if (!ir.groups.size || top.length < 3) return current;
    const T = !(rootDir === 'right' || rootDir === 'left');
    const packed = flowPackRaw(current);
    // The declared direction is a constraint (P10): a `flowchart LR` does not
    // come out portrait however well it routes. Measured on the 13-subgraph
    // architecture chart: 1708 × 2114 — fewer routed crossings, and a turned
    // chart. Same band the fold uses: landscape, at most six to one.
    {
      const ps = [...packed.values()];
      const W = Math.max(...ps.map((p) => p.x + p.w)) - Math.min(...ps.map((p) => p.x));
      const H = Math.max(...ps.map((p) => p.y + p.h)) - Math.min(...ps.map((p) => p.y));
      // along the flow over across it: a top-down chart may come out up to
      // 1.67 : 1 wide — the competitor draws the e-commerce TD chart at ~1.5,
      // sections beside each other — but not turned into a strip
      const r = T ? H / Math.max(1, W) : W / Math.max(1, H);
      if (r < (T ? 0.6 : 1) || r > 6) return current;
    }
    const ga = routedGrade([...current.values()]), gb = routedGrade([...packed.values()]);
    const ca = ga.crossings + ga.overlaps, cb = gb.crossings + gb.overlaps;
    return cb < ca || (cb === ca && gb.length < ga.length) ? packed : current;
  };

  /**
   * Order each section's shapes by where *all* their neighbours are, outside
   * the section included.
   *
   * A section's inside is laid out before the sections are placed, knowing
   * nothing of the connectors that will arrive from other sections. Measured
   * on `aircraft` after flow packing, most of its remaining routed crossings
   * were exactly that: Observability stacks CloudWatch, X-Ray, Prometheus and
   * Security SIEM in an order that ignores which of Control Plane, Processing
   * and Validation feeds each, so the four arriving connectors cross; POLEEN
   * and Data Processing the same. This is the compound-graph port problem
   * that hierarchical layouts (ELK) solve with ports on the frame.
   *
   * Within each section, shapes on one rank (same position along the flow)
   * are reordered across it by the mean position of every neighbour, and
   * restacked in the same span, so the section keeps its size and nothing can
   * overlap. Judged routed on the whole drawing, and kept only if conflicts
   * fall.
   */
  /**
   * Would `q` (a shape of section `g`) lie on, or within `gap` of, a frame nested in the same
   * section? The passes below move a section's shapes among themselves; a nested frame is a
   * sibling they must not land on (found by fuzzing architecture specs: a subnet frame drawn
   * over the section's own loose services, `tests/frameCover.test.mjs`).
   */
  const onSiblingFrame = (m: Map<string, Placement>, g: string, q: Placement, gap: number): boolean => {
    for (const f of m.values()) {
      if (f.id === q.id || !ir.groups.has(f.id) || owner.get(f.id) !== g) continue;
      if (q.x < f.x + f.w + gap && f.x < q.x + q.w + gap && q.y < f.y + f.h + gap && f.y < q.y + q.h + gap) return true;
    }
    return false;
  };
  const orderByOutside = (current: Map<string, Placement>, guard = true): Map<string, Placement> => {
    if (!ir.groups.size) return current;
    const axis = MEASURE_AXIS;
    const across = axis === 'x' ? 'y' : 'x';
    const acrossSize = axis === 'x' ? 'h' : 'w';
    const alongSize = axis === 'x' ? 'w' : 'h';
    const nbrs = new Map<string, string[]>();
    for (const e of ir.edges) {
      (nbrs.get(e.from) ?? nbrs.set(e.from, []).get(e.from)!).push(e.to);
      (nbrs.get(e.to) ?? nbrs.set(e.to, []).get(e.to)!).push(e.from);
    }
    const next = new Map([...current].map(([k, v]) => [k, { ...v }]));
    const centre = (p: Placement, k: 'x' | 'y') => (p[k] as number) + (p[k === 'x' ? 'w' : 'h'] as number) / 2;
    let changed = false;
    for (const g of ir.groups.keys()) {
      const kids = [...next.values()].filter((p) => owner.get(p.id) === g && ir.nodes.has(p.id));
      if (kids.length < 2) continue;
      // ranks: shapes whose extents along the flow overlap
      const sorted = [...kids].sort((a, b) => centre(a, axis) - centre(b, axis));
      const ranks: Placement[][] = [];
      for (const p of sorted) {
        const last = ranks[ranks.length - 1];
        const r = last?.[0];
        if (r && Math.abs(centre(p, axis) - centre(r, axis)) < Math.min(p[alongSize] as number, r[alongSize] as number) / 2) last.push(p);
        else ranks.push([p]);
      }
      for (const rank of ranks) {
        if (rank.length < 2) continue;
        const byPos = [...rank].sort((a, b) => (a[across] as number) - (b[across] as number));
        const want = new Map(rank.map((p) => {
          const ns = (nbrs.get(p.id) ?? []).map((n) => next.get(n)).filter((q): q is Placement => !!q);
          return [p.id, ns.length ? ns.reduce((t, q) => t + centre(q, across), 0) / ns.length : centre(p, across)];
        }));
        const reordered = [...rank].sort((a, b) => want.get(a.id)! - want.get(b.id)! || (a[across] as number) - (b[across] as number));
        if (reordered.every((p, i) => p === byPos[i])) continue;
        // restack in the same span, with the gaps the layout had
        const start = byPos[0][across] as number;
        const span = (byPos[byPos.length - 1][across] as number) + (byPos[byPos.length - 1][acrossSize] as number) - start;
        const used = rank.reduce((t, p) => t + (p[acrossSize] as number), 0);
        const gap = rank.length > 1 ? Math.max(0, (span - used) / (rank.length - 1)) : 0;
        let at = start;
        const moved: Placement[] = [];
        for (const p of reordered) {
          const q = { ...next.get(p.id)! };
          if (across === 'x') q.x = Math.round(at); else q.y = Math.round(at);
          moved.push(q);
          at += (p[acrossSize] as number) + gap;
        }
        // the span may hold a nested frame between two of the rank's shapes: restacked,
        // a shape would land on a frame it is not in — that rank keeps its order
        if (moved.some((q) => onSiblingFrame(next, g, q, 0))) continue;
        for (const q of moved) next.set(q.id, q);
        changed = true;
      }
    }
    /*
     * A shape with no connector inside its own section — a nightly job, a
     * webhook handler — was ranked first in it, as a source, wherever its
     * real neighbours are. Measured on the e-commerce chart: Nightly
     * reconcile at the top of Async jobs, feeding the Orders DB and the
     * Payments provider below it, 8 of 22 routed crossings; the Webhook
     * handler at the top of Edge, fed from the bottom of the page, 8 more.
     * Such a shape may move along the flow, inside its frame, to the row
     * nearest its outside neighbours — across position kept, nothing
     * overlapped, the frame unchanged.
     */
    for (const g of ir.groups.keys()) {
      const frame = next.get(g);
      if (!frame) continue;
      const kids = [...next.values()].filter((p) => owner.get(p.id) === g && ir.nodes.has(p.id));
      const inside = new Set(kids.map((p) => p.id));
      const rows = [...new Set(kids.map((p) => Math.round(p[axis] as number)))].sort((x, y) => x - y);
      for (const p of kids) {
        const ns = nbrs.get(p.id) ?? [];
        if (!ns.length || ns.some((n) => inside.has(n))) continue;
        // Only a shape whose neighbours are all on one side of it — all fed
        // by it, like a nightly job, or all feeding it. One with neighbours
        // up- and downstream already sits where the flow puts it: moving it
        // toward the midpoint staggered Auth, Search and Catalogue down the
        // Services frame of the e-commerce chart, off the row they share.
        const feeds = ir.edges.some((e) => e.from === p.id), fed = ir.edges.some((e) => e.to === p.id);
        if (feeds && fed) continue;
        const outside = ns.map((n) => next.get(n)).filter((q): q is Placement => !!q);
        if (!outside.length) continue;
        const want = outside.reduce((t, q) => t + centre(q, axis), 0) / outside.length;
        const size = p[alongSize] as number;
        let best = p[axis] as number, bestD = Math.abs(best + size / 2 - want);
        for (const r of rows) {
          const d = Math.abs(r + size / 2 - want);
          if (d >= bestD - 1) continue;
          // inside the frame, and on no other shape
          const lo = frame[axis] as number, hi = lo + (frame[alongSize] as number);
          if (r < lo || r + size > hi) continue;
          const trial = { ...p, [axis]: r } as Placement;
          const clash = kids.some((o) => o !== p && trial.x < o.x + o.w + 8 && o.x < trial.x + trial.w + 8
            && trial.y < o.y + o.h + 8 && o.y < trial.y + trial.h + 8);
          // nor on a nested frame of this section (its row is a frame's row too)
          if (clash || onSiblingFrame(next, g, trial, 8)) continue;
          best = r; bestD = d;
        }
        if (best !== p[axis]) {
          const q = next.get(p.id)!;
          if (axis === 'x') q.x = best; else q.y = best;
          p[axis] = best;
          changed = true;
        }
      }
    }
    if (!changed) return current;
    if (!guard) return next;
    const a = routedGrade([...current.values()]), b = routedGrade([...next.values()]);
    return b.crossings + b.overlaps < a.crossings + a.overlaps ? next : current;
  };

  /** page area of an arrangement, and its proportion along the flow over across it */
  const pageOf = (m: Map<string, Placement>): { area: number; along: number; boxArea: number } => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of m.values()) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x + p.w); y1 = Math.max(y1, p.y + p.h); }
    const W = x1 - x0, H = y1 - y0;
    const horiz = rootDir === 'right' || rootDir === 'left';
    return { area: (W + 2 * MARGIN) * (H + 2 * MARGIN), along: horiz ? W / Math.max(1, H) : H / Math.max(1, W), boxArea: W * H };
  };

  /**
   * Compact sections (M13, opt-in): break the flow into lines, the way text
   * wraps, when the arrangement is long or mostly empty.
   *
   * Why it has to wrap at all. `flowPack` seats every section beside what
   * feeds it, lined up on the shapes the connector joins. Inside a
   * `flowchart LR` frame the input is at the left end and the output at the
   * right, so each such hop advances the drawing by about the width of the
   * section it reaches: the drawing is as wide as its longest chain of
   * sections, however it is packed. `aircraft` is ten sections deep, so its
   * staircase is 6.7k px wide, and at any proportion inside 2.6 : 1 that is
   * ~15 M px² of page. A smaller page needs some connector to run backwards:
   * a line break.
   *
   * A break is a section pinned to the leading edge, as high as it fits under
   * what is already placed (`flowPackRaw`'s `breaks`); everything else is
   * seated by `flowPack`'s own rules, so after a break the flow runs on beside
   * its feeders. Tried: each single break, and each single break with every
   * side input (a section nothing feeds) also starting a line. Each is laid
   * out and its insides reordered (`orderByOutside`), and the smallest pages
   * are routed (P9) — a bounded number, for the time budget. The caller then
   * routes the finished document as the canvas does and keeps a candidate
   * only if it holds there too.
   *
   * Measured and rejected on the way (PROGRESS.md, M13): breaking wherever a
   * line is full (aircraft 12–52 routed crossings), packing into columns
   * (10–35), rigid blocks of the staircase stacked and slid back up (best that
   * held: −34 % page at +76 % length), text rows on a shared top (18–34
   * crossings, +200 % length).
   */
  const packLines = (current: Map<string, Placement>): Map<string, Placement>[] => {
    // the compact capability (`plan/profile.ts`): on by default up to `COMPACT_SECTIONS` top-level
    // items, asked for up to 24, from 4
    if (!plan.arrangement.compact) return [];
    const CAP = top.length <= 16 ? 10 : 5;     // single breaks tried
    const EVALS = top.length <= 16 ? 8 : 4;    // candidates routed
    const horiz = rootDir === 'right' || rootDir === 'left';
    const BAND: [number, number] = horiz ? [1.2, 2.6] : [1 / 2.0, 1 / 0.9];
    const dev = (r: number): number => (r < BAND[0] ? BAND[0] / r - 1 : r > BAND[1] ? r / BAND[1] - 1 : 0);
    const p0 = pageOf(current);
    const frames = top.map((id) => current.get(id)).filter((p): p is Placement => !!p);
    const density = frames.reduce((t, p) => t + p.w * p.h, 0) / Math.max(1, p0.boxArea);
    // already in proportion and not mostly empty: nothing to wrap
    if (p0.along <= BAND[1] && density >= 0.4) return [];
    const along = (p: Placement): number => (horiz ? p.x : p.y);
    const across = (p: Placement): number => (horiz ? p.y : p.x);
    const flow = [...frames].sort((p, q) => along(p) - along(q) || across(p) - across(q)).map((p) => p.id);
    const n = flow.length;
    const topSet = new Set(top);
    const rootOf = (id: string): string | null => { let c: string | null = id; while (c && !topSet.has(c)) c = owner.get(c) ?? null; return c; };
    const fed = new Set<string>();
    for (const e of ir.edges) { const a = rootOf(e.from), b = rootOf(e.to); if (a && b && a !== b) fed.add(b); }

    const pool: { m: Map<string, Placement>; area: number }[] = [];
    const admit = (m: Map<string, Placement>): void => {
      const pg = pageOf(m);
      if (pg.area > 0.85 * p0.area) return;
      // never turned (P10), and no further from the page's proportion
      if (pg.along < (horiz ? 1 : 0.45)) return;
      if (dev(pg.along) > Math.max(dev(p0.along), 0.15)) return;
      pool.push({ m, area: pg.area });
    };
    let idxs = Array.from({ length: n - 1 }, (_, k) => k + 1);
    if (idxs.length > CAP) idxs = Array.from({ length: CAP }, (_, k) => idxs[Math.floor((k * idxs.length) / CAP)]);
    for (const i of idxs) {
      admit(flowPackRaw(current, new Set([flow[i]])));
      const sides = flow.filter((id, k) => k > 0 && k !== i && !fed.has(id));
      if (sides.length) admit(flowPackRaw(current, new Set([flow[i], ...sides])));
    }
    const g0 = routedGrade([...current.values()]);
    const conflicts = (g: RoutedGeometryMetrics): number => g.crossings + g.overlaps;
    const kept: { m: Map<string, Placement>; score: number }[] = [];
    for (const c of pool.sort((a, b) => a.area - b.area).slice(0, EVALS)) {
      const o = orderByOutside(orderByOutside(c.m, false), false);
      const g = routedGrade([...o.values()]);
      if (conflicts(g) > conflicts(g0) || g.length > 1.6 * g0.length) continue;
      // smaller page first; each conflict fewer is worth a tenth of the page
      const score = c.area * (1 + 0.1 * (conflicts(g) - conflicts(g0)));
      if (score < p0.area) kept.push({ m: o, score });
    }
    return kept.sort((a, b) => a.score - b.score).map((k) => k.m);
  };

  /**
   * Macro arrangement of sections (M20, `layout/macro.ts`): the section
   * graph laid out as a layered graph of super-nodes — cycles broken by
   * weight, a shared sink laid out again as a line under or beside what
   * feeds it, ranks ordered by weighted barycentre, a rank too long across
   * the flow wrapped into sub-columns, columns placed by isotonic regression
   * on their partners. Each admissible proposal (the author's direction, P10;
   * no overlap, P1) has its insides ordered by its outside partners; the
   * best `MACRO_ROUTED` by straight-line crossings and shapes struck are
   * routed on the stand-in, the best two of those that route with fewer
   * conflicts, not much longer and on a page not much larger are routed as
   * the canvas routes them, and one replaces the arrangement only when its
   * document scores clearly better on the review's weights (P9).
   */
  const macroArrange = (current: Map<string, Placement>, bar: () => number): MacroPick[] => {
    if (!plan.arrangement.macro) return [];
    const T = !(rootDir === 'right' || rootDir === 'left');
    const tr = <B extends { x: number; y: number; w: number; h: number }>(b: B): B =>
      (T ? { ...b, x: b.y, y: b.x, w: b.h, h: b.w } : { ...b });
    const topSet = new Set(top);
    const rootOf = (id: string): string | null => {
      let c: string | null = id;
      const guard = new Set<string>();
      while (c && !topSet.has(c) && !guard.has(c)) { guard.add(c); c = owner.get(c) ?? null; }
      return c && topSet.has(c) ? c : null;
    };
    const desc = new Map<string, string[]>();
    for (const id of current.keys()) {
      const r = rootOf(id);
      if (r && r !== id) (desc.get(r) ?? desc.set(r, []).get(r)!).push(id);
    }
    const inner = new Set<string>();
    for (const e of ir.edges) { const a = rootOf(e.from); if (a && a === rootOf(e.to)) inner.add(a); }
    const sections: MacroSection[] = [];
    for (const id of top) {
      const p = current.get(id);
      if (!p) continue;
      const ds = desc.get(id) ?? [];
      const kids = ir.groups.has(id)
        ? ds.filter((k) => ir.nodes.has(k)).map((k) => { const q = current.get(k)!; return tr({ id: k, x: q.x - p.x, y: q.y - p.y, w: q.w, h: q.h }); })
        : [tr({ id, x: 0, y: 0, w: p.w, h: p.h })];
      const line = ir.groups.has(id) && ds.every((k) => ir.nodes.has(k) && owner.get(k) === id) && !inner.has(id);
      const flat = ir.groups.has(id) && ds.every((k) => ir.nodes.has(k) && owner.get(k) === id);
      const gDir = ir.groups.get(id)?.direction;
      const subAxis: 'x' | 'y' = gDir === 'TD' || gDir === 'TB' || gDir === 'BT' ? 'y' : gDir === 'LR' || gDir === 'RL' ? 'x' : (T ? 'y' : 'x');
      const b = tr(p);
      sections.push({ id, w: b.w, h: b.h, kids, line, group: ir.groups.has(id), flat, subAxis });
    }
    const links: MacroLink[] = [];
    const innerLinks: { from: string; to: string; sec: string; bidirectional?: boolean }[] = [];
    for (const e of ir.edges) {
      const a = rootOf(e.from), b = rootOf(e.to);
      if (a && b && a !== b) links.push({ from: e.from, to: e.to, a, b, ...(e.bidirectional ? { bidirectional: true } : {}) });
      else if (a && b && a === b) innerLinks.push({ from: e.from, to: e.to, sec: a, ...(e.bidirectional ? { bidirectional: true } : {}) });
    }
    const flowBox = (id: string) => tr(current.get(id)!);
    const order = sections.map((s) => s.id).sort((p, q) => flowBox(p).x - flowBox(q).x || flowBox(p).y - flowBox(q).y);
    const across = new Map(sections.map((s) => { const b = flowBox(s.id); return [s.id, b.y + b.h / 2]; }));
    // where the reading starts: the first shape nothing feeds, else the first shape
    const fedShapes = new Set(ir.edges.map((e) => e.to));
    const firstShape = [...ir.nodes.keys()].find((id) => !fedShapes.has(id)) ?? [...ir.nodes.keys()][0];
    const entry = firstShape ? rootOf(firstShape) ?? undefined : undefined;
    const cands = macroCandidates({
      sections, links, order, across, entry,
      gapAlong: DEFAULT_SPACING.rankGap, gapAcross: DEFAULT_SPACING.nodeGap, kidGap: DEFAULT_SPACING.nodeGap,
      inset: T ? { x0: pad + head, y0: pad, x1: pad, y1: pad } : { x0: pad, y0: pad + head, x1: pad, y1: pad },
      minW: T ? 96 : 160, minH: T ? 160 : 96,
      innerLinks, verticalAxis: T ? 'x' : 'y',
    });
    if (!cands.length) return [];
    const build = (c: MacroCandidate): Map<string, Placement> => {
      const out = new Map<string, Placement>();
      for (const [id, fb] of c.boxes) {
        const b = tr(fb);
        const p = current.get(id)!;
        out.set(id, { ...p, x: b.x + MARGIN, y: b.y + MARGIN, w: b.w, h: b.h });
        const relaid = c.kids.get(id);
        if (relaid) {
          for (const k of relaid) { const q = tr(k); out.set(k.id, { ...current.get(k.id)!, x: b.x + MARGIN + q.x, y: b.y + MARGIN + q.y }); }
          continue;
        }
        const dx = b.x + MARGIN - p.x, dy = b.y + MARGIN - p.y;
        for (const k of desc.get(id) ?? []) { const q = current.get(k)!; out.set(k, { ...q, x: q.x + dx, y: q.y + dy }); }
      }
      for (const [id, p] of current) if (!out.has(id)) out.set(id, p);
      return out;
    };
    const admissible = (m: Map<string, Placement>, isCompoundGrid = false): boolean => {
      const ps = top.map((id) => m.get(id)!).filter(Boolean);
      const W = Math.max(...ps.map((p) => p.x + p.w)) - Math.min(...ps.map((p) => p.x));
      const H = Math.max(...ps.map((p) => p.y + p.h)) - Math.min(...ps.map((p) => p.y));
      const r = T ? H / Math.max(1, W) : W / Math.max(1, H);
      const minR = T ? 0.6 : isCompoundGrid ? 0.62 : 1;
      if (r < minR || r > 6) return false;
      // and nothing on anything (P1)
      for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) {
        const p = ps[i], q = ps[j];
        if (p.x < q.x + q.w + 8 && q.x < p.x + p.w + 8 && p.y < q.y + q.h + 8 && q.y < p.y + p.h + 8) return false;
      }
      return true;
    };
    const conflicts = (g: RoutedGeometryMetrics): number => g.crossings + g.overlaps;
    const g0 = routedGrade([...current.values()]);
    type Tried = { m: Map<string, Placement>; g: RoutedGeometryMetrics; c: MacroCandidate };
    const tried: Tried[] = [];
    let best: Tried | null = null;
    // a cheap filter, then the routing (P9): at the level of sections the
    // straight-line crossings and shapes struck put the best-routed proposal
    // in their first eight on every chart measured (PROGRESS.md, M20)
    const boxArea0 = Math.max(1, pageOf(current).boxArea);
    const q0 = gradeOf(current);
    const len0 = Math.max(1, q0.totalEdgeLength);
    const pool: { m: Map<string, Placement>; c: MacroCandidate; proxy: number; len: number; cScore: number }[] = [];
    for (const c of cands) {
      const m = build(c);
      if (!admissible(m, c.compoundGrid)) continue;
      const o = orderByOutside(orderByOutside(m, false), false);
      const q = gradeOf(o);
      const proxy = q.crossings + q.edgeOcclusions;
      const cScore = pageOf(o).boxArea / boxArea0 + q.totalEdgeLength / len0 + proxy / Math.max(1, q0.crossings + q0.edgeOcclusions);
      pool.push({ m: o, c, proxy, len: q.totalEdgeLength, cScore });
    }
    pool.sort((a, b) => a.proxy - b.proxy || a.len - b.len);
    const judgedN = bounded ? MACRO_ROUTED / 2 : MACRO_ROUTED;
    // M28: the review's shortlist routes the stand-in's first `MACRO_ROUTED` either way
    const routedN = reviewed ? Math.max(judgedN, MACRO_ROUTED) : judgedN;
    const gridTop = pool.filter((p) => p.c.compoundGrid).sort((a, b) => a.cScore - b.cScore).slice(0, 2);
    const routedBatch = [...pool.slice(0, routedN)];
    for (const g of gridTop) if (!routedBatch.includes(g)) routedBatch.push(g);
    const extra: Tried[] = [];
    routedBatch.forEach((p, i) => {
      const g = routedGrade([...p.m.values()]);
      (i < judgedN ? tried : extra).push({ m: p.m, g, c: p.c });
    });
    tried.sort((a, b) => conflicts(a.g) - conflicts(b.g) || a.g.length - b.g.length);
    // related things close (P7): no much longer connectors, and a larger page
    // only for a real gain — as much larger as the share of conflicts it
    // removes, past a fifth
    const area0 = pageOf(current).area;
    // M33: near-misses only where sections feed each other back along the
    // flow (a section wholly before one that feeds it and level with it
    // across): there finishing sends the returns up the side channels (M10)
    // and the stand-in's straight crossings overstate it (`x-swimlane-lr-3`).
    // On a chart that reads forwards the shortlist would only pay for them —
    // `gen-arch-c` +270 ms, two near-misses evaluated and refused; and
    // `gen-arch-td-a`'s, 6.31 -> 4.37 on the review, put F8 above F7, which
    // `compactSections.test`'s reading rule forbids
    const readsBack = (m: Map<string, Placement>): boolean => links.some((l) => {
      const a = m.get(l.a), b = m.get(l.b);
      return !!a && !!b && (T ? b.y + b.h <= a.y : b.x + b.w <= a.x) && (T ? b.x < a.x + a.w : b.y < a.y + a.h);
    });
    const returns = (rootDir === 'right' || rootDir === 'down') && readsBack(current);
    const near = (t: Tried, k: number): boolean => k > 0 && returns && conflicts(t.g) <= k * conflicts(g0);
    const compoundPasses = (t: Tried): boolean => !!t.c.compoundGrid
      && !readsBack(t.m)
      && conflicts(t.g) <= conflicts(g0)
      && t.g.length <= MACRO_LENGTH * g0.length
      && pageOf(t.m).boxArea <= boxArea0 * 1.02
      && (conflicts(t.g) < conflicts(g0) || (pageOf(t.m).boxArea / boxArea0 + t.g.length / Math.max(1, g0.length)) < 1.45);
    const passes = (t: Tried, long = MACRO_LENGTH, k = 0): boolean => ((returns || !readsBack(t.m))
      && (conflicts(t.g) < conflicts(g0) || near(t, k)) && t.g.length <= long * g0.length
      && pageOf(t.m).area <= (MACRO_AREA + Math.max(0, conflicts(g0) - conflicts(t.g)) / Math.max(1, conflicts(g0))) * area0)
      || compoundPasses(t);
    const finalists = tried.filter((t) => passes(t)).slice(0, bounded ? 1 : MACRO_FINALISTS);
    if (!finalists.length && !reviewed) return [];
    // the last word is the document as the canvas routes it, on the review's
    // weights (P9): the stand-in can prefer an arrangement whose finished
    // drawing shares tracks or rides borders the old one did not
    const macroMisses = (t: Map<string, Placement>): number =>
      nearMisses({ placed: t, parent: (id) => owner.get(id), isFrame: (id) => ir.groups.has(id) }, ir.edges);
    const jA = judgedM(docOfM(current));
    let jBest = jA;
    for (const t of finalists) {
      // its near-misses snapped the way the finishing pass snaps them (M16)
      const snapped = snapAlign(t.m, true);
      if (macroMisses(snapped) < macroMisses(t.m)) t.m = snapped;
      const jB = judgedM(docOfM(t.m));
      const gridCompactWin = !!t.c.compoundGrid
        && (pageOf(t.m).boxArea / boxArea0 + jB.g.length / Math.max(1, jA.g.length) < 1.45)
        && jB.g.overlaps <= jA.g.overlaps
        && jB.g.crossings <= jA.g.crossings;
      if ((!gridCompactWin && (jB.penalty >= Math.min(jBest.penalty, MACRO_MARGIN * jA.penalty - 4) || jB.g.crossings + jB.g.overlaps > jA.g.crossings + jA.g.overlaps))
        || jB.titles > jA.titles || jB.labelHits > jA.labelHits || jB.g.length > MACRO_LENGTH * jA.g.length
        // frames on no more distinct edges (P7, M7's grid), and no more near-misses (D13)
        || (!gridCompactWin && jB.edgesN > jA.edgesN + (jA.g.crossings + jA.g.overlaps - jB.g.crossings - jB.g.overlaps) / MACRO_EDGE_WORTH)
        || macroMisses(t.m) > macroMisses(current)) continue;
      best = t; jBest = jB;
    }
    // a section laid out again keeps its new inside for every later pass,
    // once this arrangement is the one being finished
    const pickOf = (t: Tried, byJudge: boolean, unfinished?: Evaluation): MacroPick => ({
      m: t.m, byJudge, unfinished, compoundGrid: t.c.compoundGrid, inside: new Map([...t.c.kids.keys()].map((id) => {
        const f = t.m.get(id)!;
        const kids = t.c.kids.get(id)!.map((k) => { const q = t.m.get(k.id)!; return { id: k.id, x: q.x - f.x, y: q.y - f.y, w: q.w, h: q.h }; });
        return [id, { kids, w: f.w, h: f.h }];
      })),
    });
    const picks: MacroPick[] = best ? [pickOf(best, true)] : [];
    // M28: the review's own shortlist — every other routed proposal that
    // passes the same filter, ranked by the review of its unfinished drawing;
    // the first `MACRO_REVIEWED` are finished beside the judge's pick. On the
    // stand-in it may route to up to twice the conflicts the old arrangement
    // has finished (M32: finishing removes about half of them —
    // `x-microservices-td-3`'s 17 → 11.12 on the review, against 15 left)
    const shortlist = reviewed && bar() > MACRO_SETTLED
      ? [...tried, ...extra].filter((t) => t !== best && passes(t, bar() > MACRO_LONG_BAR ? MACRO_LENGTH_REVIEWED : MACRO_LENGTH, MACRO_NEAR_MISS) && conflicts(t.g) <= 2 * bar()).map((t) => ({ t, e: evaluateOnce(docOfM(t.m), options.dir) }))
        .sort((a, b) => comparePenalty(a.e.penalty, b.e.penalty))
      : [];
    for (const { t, e } of shortlist) {
      if (picks.length >= (best ? 1 : 0) + MACRO_REVIEWED) break;
      // M32: a later pick only when the unfinished review cannot tell it
      // from the first (`MACRO_NEAR`): finishing moves scores by up to a third
      if (picks.length > (best ? 1 : 0) && e.penalty.score > MACRO_NEAR * shortlist[0].e.penalty.score) break;
      picks.push(pickOf(t, false, e));
    }
    return picks;
  };
  type MacroPick = { m: Map<string, Placement>; byJudge: boolean; unfinished?: Evaluation; compoundGrid?: boolean; inside: Map<string, { kids: Placement[]; w: number; h: number }> };
  // M28: macro proposals finished and judged by the review itself, except
  // past the large-chart line, where one finishing order is finished for time
  const reviewed = plan.arrangement.finishing === 'both-orders';

  let abs = pullFreeNodes(absolute(placeLevel(top, candidates[0].dir, candidates[0].algorithm)));
  // an ungrouped chart is a plain ranked flow and mermaid's own reading of it
  // is the right one; the search exists for the frame-packing problem
  if (ir.groups.size || options.searchAlways) {
    let best = scoreOf(abs);
    for (const c of candidates.slice(1)) {
      const trial = pullFreeNodes(absolute(placeLevel(top, c.dir, c.algorithm)));
      const s = scoreOf(trial);
      if (s > best) { best = s; abs = trial; }
    }
  }
  abs = foldFrames(abs);
  abs = snapGrid(abs);
  abs = flowPack(abs);
  abs = orderByOutside(abs);
  abs = orderByOutside(abs);
  abs = snakeIfStrip(abs);

  const docOf = (abs: Map<string, Placement>): Doc => flowDocOfBoxes(ir, options, abs, box);
  /**
   * Seat by external affinity (P15, M16): each section's shapes re-seated,
   * inside the section's own box, by where their partners in other sections
   * now are (`layout/seat.ts`). A section's inside was laid out before any
   * section was placed, from its own connectors only, so a shape whose only
   * links leave the section — a nightly job — was ranked as a source in the
   * middle of the main row, and the connector arriving from the section
   * beside it hooked round it (e-commerce, Async jobs). Proposals come from
   * a proxy (can each connector leaving the section get out?), and each is
   * routed (P9) and kept only if the drawing has fewer conflicts, or as few
   * and fewer bends, or as many and is shorter.
   */
  const seatByAffinity = (current: Map<string, Placement>): Map<string, Placement> => {
    if (!ir.groups.size) return current;
    const proposals = seatProposals({
      placed: current, parent: (id) => owner.get(id), isFrame: (id) => ir.groups.has(id),
      edges: ir.edges, axis: MEASURE_AXIS, pad, head,
    });
    if (!proposals.length) return current;
    const conflicts = (g: RoutedGeometryMetrics): number => g.crossings + g.overlaps;
    const better = (g: RoutedGeometryMetrics, b: RoutedGeometryMetrics): boolean =>
      conflicts(g) < conflicts(b) || (conflicts(g) === conflicts(b)
        && (g.bends < b.bends || (g.bends === b.bends && g.length < b.length - 1)));
    let cur = current;
    let gCur = routedGrade([...cur.values()]);
    let budget = plan.arrangement.arrangeRoutings;     // routings: ~35 ms each on the largest charts
    for (const p of proposals) {
      let pick: Map<string, Placement> | null = null, gPick = gCur;
      for (const v of p.variants) {
        if (budget-- <= 0 || overBudget()) break;
        const trial = new Map(cur);
        for (const q of v) trial.set(q.id, q);
        const g = routedGrade([...trial.values()]);
        if (better(g, gPick)) { pick = trial; gPick = g; }
      }
      if (pick) { cur = pick; gCur = gPick; }
      if (budget <= 0 || overBudget()) break;
    }
    return cur;
  };

  /** Near-miss alignment (D13): sibling centres within 10 px, sibling frame edges within 40. */
  const snapAlign = (current: Map<string, Placement>, shift: boolean, linked = true): Map<string, Placement> => {
    const inp = { placed: current, parent: (id: string) => owner.get(id), isFrame: (id: string) => ir.groups.has(id), pad, head };
    let shapes = snapCentres(inp);
    if (linked) {
      shapes = snapLinks({ ...inp, placed: shapes }, ir.edges);
      shapes = snapCentres({ ...inp, placed: shapes });
    }
    return ir.groups.size ? snapFrameEdges({ ...inp, placed: shapes }, 40, shift) : shapes;
  };

  const sameBoxes = (a: Map<string, Placement>, b: Map<string, Placement>): boolean =>
    [...a].every(([id, p]) => { const q = b.get(id); return !!q && q.x === p.x && q.y === p.y && q.w === p.w && q.h === p.h; });

  /**
   * The last word is the document as the canvas draws it (P9). The stand-in
   * routing the search judged on can differ from it by a crossing or a shared
   * track, so the finished drawing is routed the way the canvas routes it and
   * a line break must hold on what the gate and the audit count: no more
   * crossings and shared tracks together (the measure every guard here
   * uses), no more connectors through a frame title (D2), frames on no more
   * distinct edges (P7) unless it crosses less by as many (below), and
   * no more than 1.6 × the connector length. It is
   * opt-in because that is not all of P2: on `aircraft` it buys −43 % of the
   * page and 7 → 3 crossings with one pair of connectors on one track.
   */
  const judgedMemo0 = new WeakMap<Doc, ReturnType<typeof judgedRaw>>();
  const judged = (d: Doc): ReturnType<typeof judgedRaw> => {
    let j = judgedMemo0.get(d);
    if (!j) { j = judgedRaw(d); judgedMemo0.set(d, j); }
    return j;
  };
  const judgedRaw = (d: Doc) => {
    const edges = Object.values(d.edges);
    const routes = routedPolylines(edges, d.nodes, Object.values(d.nodes).filter((n) => !n.hidden), true);
    const g = geometryOfRoutes(edges, d.nodes, routes);
    const frames = Object.values(d.nodes).filter((n) => n.kind === 'group');
    const th = d.theme?.node as Record<string, NodeStyle | undefined> | undefined;
    const base = THEME.node as Record<string, NodeStyle | undefined>;
    const bands = frames.map((n) => ({ id: n.id, r: inkBand(n, { ...(base[n.styleKey ?? n.kind] ?? {}), ...(th?.[n.styleKey ?? n.kind] ?? th?.[n.kind] ?? {}), ...(n.style ?? {}) }, 0) }))
      .filter((b): b is { id: string; r: { x: number; y: number; w: number; h: number } } => !!b.r);
    let titles = 0;
    for (const e of edges) {
      const pts = routes[e.id] ?? [];
      for (const b of bands) {
        if (b.id === e.from.node || b.id === e.to.node) continue;
        if (pts.some((q, i) => i > 0 && Math.max(pts[i - 1].x, q.x) >= b.r.x && Math.min(pts[i - 1].x, q.x) <= b.r.x + b.r.w
          && Math.max(pts[i - 1].y, q.y) >= b.r.y && Math.min(pts[i - 1].y, q.y) <= b.r.y + b.r.h)) titles++;
      }
    }
    const outer = frames.filter((n) => !n.parent);
    const edgesN = new Set(outer.map((n) => Math.round(n.x))).size + new Set(outer.map((n) => Math.round(n.y))).size;
    // labels as the product places them: lifted off a crowded line, or with
    // another connector through them (the finishing pass may not cost either)
    const lab = measureRouted(d);
    // connectors through a frame they neither start nor end in (D6), counted
    // per connector and frame, the way the audit does
    let foreign = 0;
    for (const e of edges) {
      const pts = routes[e.id] ?? [];
      const mine = new Set<string>();
      for (const id of [e.from.node, e.to.node]) {
        let c: string | undefined = id;
        while (c && !mine.has(c)) { mine.add(c); c = d.nodes[c]?.parent; }
      }
      for (const f of frames) {
        if (mine.has(f.id)) continue;
        let inside = 0;
        for (let i = 1; i < pts.length; i++) inside += insideLength(pts[i - 1], pts[i], f);
        if (inside > 4) foreign++;
      }
    }
    // doubled lines (two runs 3–9 px apart for > 20 px, D1) and runs riding a
    // frame border (within 8 px for > 30 px, D6b): what a crowded gutter draws
    const runs = edges.map((e) => runsOf(routes[e.id] ?? []));
    let doubled = 0;
    for (let i = 0; i < runs.length; i++) for (let k = i + 1; k < runs.length; k++) {
      if (runs[i].some((r) => runs[k].some((t) => r.axis === t.axis && Math.abs(r.c - t.c) >= 3 && Math.abs(r.c - t.c) <= 9
        && Math.min(r.hi, t.hi) - Math.max(r.lo, t.lo) > 20))) doubled++;
    }
    let rides = 0;
    for (const rs of runs) for (const r of rs) for (const f of frames) {
      const lines = r.axis === 'h' ? [[f.y, f.x, f.x + f.w], [f.y + f.h, f.x, f.x + f.w]] : [[f.x, f.y, f.y + f.h], [f.x + f.w, f.y, f.y + f.h]];
      for (const [c, lo, hi] of lines) if (Math.abs(r.c - c) <= 8 && Math.min(r.hi, hi) - Math.max(r.lo, lo) > 30) rides++;
    }
    // what the bare crossing count left out (A0 §11, the shadow judge): two
    // meanings on one track (D10, as the review counts it), labels on labels
    // and on shapes, and connectors with a shape in common crossing away from
    // it (M23's hops; `HOP_WEIGHT`)
    const hops = adjacentCrossings(edges, routes);
    const shared = meaningsShared(edges, routes);
    // the review's weights (tools/review/score.mjs), for the passes that trade one for another
    const penalty = 4 * g.crossings + 5 * g.overlaps + 2.5 * foreign + 4 * doubled + rides + 6 * titles
      + 6 * lab.labelEdgeHits + 0.5 * lab.lifted
      + 4 * shared + 6 * lab.labelLabelHits + 5 * lab.labelNodeHits + HOP_WEIGHT * hops;
    return {
      g, titles, edgesN, lifted: lab.lifted, labelHits: lab.labelEdgeHits, foreign, doubled, rides, penalty, routes,
      hops, meaningsShared: shared, labelLabelHits: lab.labelLabelHits, labelNodeHits: lab.labelNodeHits,
    };
  };

  type Judged = ReturnType<typeof judgedRaw>;
  /** what the import's judge saw of a candidate, for the shadow report (A0 PR 2) */
  const judgedSeen = (j: Judged): ShadowCandidate['seen'] => ({
    penalty: j.penalty, crossings: j.g.crossings, overlaps: j.g.overlaps, titles: j.titles, labelHits: j.labelHits,
    lifted: j.lifted, foreign: j.foreign, doubled: j.doubled, rides: j.rides, bends: j.g.bends, length: j.g.length,
    hops: j.hops, meaningsShared: j.meaningsShared, labelLabelHits: j.labelLabelHits, labelNodeHits: j.labelNodeHits, edgesN: j.edgesN,
  });
  /**
   * The finishing pass on the arrangement that won: seating, then alignment,
   * each kept only if the document as the canvas routes it (P9) has no more
   * crossings and shared tracks, no more connectors through a frame title,
   * no more bends, no more labels lifted off or crossed, on labels or on
   * shapes, no more branches of different meaning on one track, and at most 5 % more
   * length. Candidates: seating and
   * alignment together, then each alone, alignment with and without frames
   * moved onto a shared edge where growing one cannot reach it. Up to twelve
   * sections every candidate is routed and, of those that hold, the one with
   * the fewest conflicts is taken, the fewest near-misses left (D13) breaking
   * ties (M17: the first that held on `x-swimlane-td-3` drew 23 crossings, the
   * best 14); past twelve, the first that holds in near-miss order.
   */
  const polish = (m: Map<string, Placement>, d0: Doc, j0: Judged | null): { d: Doc; j: Judged | null; m: Map<string, Placement> } => {
    const seated = seatByAffinity(m);
    // rows and columns that miss across frames (a composite state's final
    // state 11 px off the state beside its frame): tried first, judged like
    // the rest — never in `snapAlign`, whose other callers do not route it.
    // State diagrams only: a composite state's pips sit beside the states
    // outside it by construction; on flowcharts the same snap, judged here,
    // still traded shapes struck through for crossings (gen-arch-c 7 → 12)
    const across = (t: Map<string, Placement>): Map<string, Placement> => (ir.groups.size && options.kind === 'stateDiagram'
      ? snapAcross({ placed: t, parent: (id: string) => owner.get(id), isFrame: (id: string) => ir.groups.has(id), pad, head })
      : t);
    const tries = [
      across(snapAlign(seated, true)), across(snapAlign(m, true)),
      snapAlign(seated, true), snapAlign(seated, false), snapAlign(seated, false, false), seated,
      snapAlign(m, true), snapAlign(m, false), snapAlign(m, false, false),
    ].filter((t, i, all) =>
      !sameBoxes(t, m) && all.findIndex((u) => sameBoxes(u, t)) === i);
    if (!tries.length) return { d: d0, j: j0, m };
    const a = j0 ?? judged(d0);
    const conflicts = (j: Judged): number => j.g.crossings + j.g.overlaps;
    const misses = (t: Map<string, Placement>): number =>
      nearMisses({ placed: t, parent: (id) => owner.get(id), isFrame: (id) => ir.groups.has(id) }, ir.edges);
    const miss0 = misses(m);
    const holds = (b: Judged, miss: number): boolean => conflicts(b) <= conflicts(a) && b.titles <= a.titles
      && b.g.bends <= (!ir.groups.size && miss < miss0 ? Math.round(1.05 * a.g.bends) : a.g.bends)
      && b.g.length <= 1.05 * a.g.length
      && b.lifted <= a.lifted && b.labelHits <= a.labelHits
      // nor more of what the judge was blind to (A0 §11): a Yes and a No on
      // one track (`x-swimlane-td-1`: the seated try put both branches of two
      // decisions on shared trunks), labels on labels or on shapes. Hops are
      // left to the penalty: kept here they refused seats that cross less
      // (`gen-arch-c`: 4 → 6 crossings for one hop fewer)
      && b.meaningsShared <= a.meaningsShared && b.labelLabelHits <= a.labelLabelHits && b.labelNodeHits <= a.labelNodeHits;
    // the most aligned candidate that holds wins; as aligned, the earlier
    // (more of the pass kept)
    const order = tries.map((t, i) => ({ t, i, miss: misses(t) })).sort((x, y) => x.miss - y.miss || x.i - y.i);
    // each is a routing of the whole document: bounded on the largest charts
    let won: { d: Doc; j: Judged; m: Map<string, Placement> } | null = null;
    const shadowed: ShadowCandidate[] | null = shadowActive() ? [{ label: 'as arranged', doc: d0, seen: judgedSeen(a) }] : null;
    const report = (pick: Doc): void => recordShadow(() => ({
      site: 'polish', build: buildName(build), chosen: Math.max(0, shadowed!.findIndex((c) => c.doc === pick)), candidates: shadowed! }));
    for (const { t, i, miss } of order.slice(0, bounded ? 2 : order.length)) {
      const d = docOf(t);
      const b = judged(d);
      shadowed?.push({ label: `try ${i}`, doc: d, seen: judgedSeen(b) });
      if (!holds(b, miss)) continue;
      // past twelve sections each routing is ~0.3 s: the first that holds, as before
      if (bounded) { report(d); return { d, j: b, m: t }; }
      // fewest conflicts among those that hold; as few, the more aligned (earlier)
      if (!won || conflicts(b) < conflicts(won.j)) won = { d, j: b, m: t };
      if (conflicts(b) === 0) break;
    }
    const out = won ?? { d: d0, j: a, m };
    report(out.d);
    return out;
  };

  /**
   * Each section's ranks ordered by where their partners outside it finally
   * are (M17). `orderByOutside` runs before the line breaks and the seating
   * (M13, M16) on an arrangement that is not yet final, and is kept there
   * only if the stand-in routing has fewer conflicts; once the arrangement is
   * fixed the outside partners are where they will stay. Measured on the
   * microservice charts: a Data row ordered Shipping, Admin, Catalogue,
   * Billing, Search under feeders ordered Admin, Billing, Catalogue,
   * Shipping, Search drew 31 conflicts; ordered by its feeders, 25. Judged on
   * the routed document with the review's weights (`judged().penalty`, P9).
   */
  const reorder = (m: Map<string, Placement>, d: Doc, j: Judged | null): { m: Map<string, Placement>; d: Doc; j: Judged | null } => {
    if (!ir.groups.size) return { m, d, j };
    const once = orderByOutside(m, false);
    const twice = orderByOutside(once, false);
    const tries = [twice, once].filter((t, i, all) => !sameBoxes(t, m) && all.findIndex((u) => sameBoxes(u, t)) === i);
    if (!tries.length) return { m, d, j };
    const a = j ?? judged(d);
    let best = { m, d, j: a };
    const shadowed: ShadowCandidate[] | null = shadowActive() ? [{ label: 'as is', doc: d, seen: judgedSeen(a) }] : null;
    for (const t of tries.slice(0, bounded ? 1 : 2)) {
      const dt = docOf(t), jt = judged(dt);
      shadowed?.push({ label: t === twice ? 'twice' : 'once', doc: dt, seen: judgedSeen(jt) });
      if (jt.penalty < best.j.penalty && jt.titles <= a.titles && jt.labelHits <= a.labelHits
        && jt.g.crossings + jt.g.overlaps <= a.g.crossings + a.g.overlaps) best = { m: t, d: dt, j: jt };
    }
    recordShadow(() => ({ site: 'reorder', build: buildName(build), chosen: shadowed!.findIndex((c) => c.doc === best.d), candidates: shadowed! }));
    return best;
  };

  /**
   * Gutters sized to their traffic (P14, M17): read what passes between each
   * pair of neighbouring sections off the routed document, and push the
   * sections apart where a gutter is narrower than `n × LANE_PITCH` plus air
   * (`layout/gutters.ts`). Rigid moves only, right and down, edges snapped to
   * one line moved together: the arrangement and its alignment stay. Judged
   * on the document as the canvas routes it (P9): kept when it scores better
   * on the review's weights (`judged().penalty`) with no more crossings and
   * shared tracks, title strikes or crossed labels, no new near-miss, and at
   * most `GUTTER_LENGTH` × the length. On most charts the wider gutter moves
   * the routes without removing anything (PROGRESS.md, M17), so it is a
   * candidate, never a rule.
   */
  const widen = (m: Map<string, Placement>, d0: Doc, j0: Judged | null): Doc => {
    if (!ir.groups.size || topFrames < 2) return d0;
    const a = j0 ?? judged(d0);
    const topSet = new Set(top);
    const rootOf = (id: string | undefined): string | null => {
      let c: string | undefined = id;
      const guard = new Set<string>();
      while (c && !topSet.has(c) && !guard.has(c)) { guard.add(c); c = owner.get(c); }
      return c && topSet.has(c) ? c : null;
    };
    const items = top.map((id) => m.get(id)).filter((p): p is Placement => !!p)
      .map((p) => ({ id: p.id, x: p.x, y: p.y, w: p.w, h: p.h }));
    const inp: GutterInput = {
      items, isFrame: (id) => ir.groups.has(id), pitch: LANE_PITCH, margin: GUTTER_MARGIN,
      routes: Object.values(d0.edges).map((e) => ({ pts: a.routes[e.id] ?? [], from: rootOf(e.from.node), to: rootOf(e.to.node) })),
    };
    // ties that contradict a gutter (a straight link from a section to the
    // one beyond its gutter) are dropped before the alignment ties are
    const along = (k: 'x' | 'y') => shiftsAlong(inp, k, tiesAlong(inp, k))
      ?? shiftsAlong(inp, k, tiesAlong(inp, k, true, false)) ?? shiftsAlong(inp, k);
    const sx = along('x'), sy = along('y');
    const moved = (dx: Map<string, number> | null, dy: Map<string, number> | null): Map<string, Placement> | null => {
      if (!dx && !dy) return null;
      if (![...(dx?.values() ?? []), ...(dy?.values() ?? [])].some((v) => v > 0.5)) return null;
      const out = new Map<string, Placement>();
      for (const [id, p] of m) {
        const r = rootOf(id) ?? id;
        out.set(id, { ...p, x: p.x + Math.round(dx?.get(r) ?? 0), y: p.y + Math.round(dy?.get(r) ?? 0) });
      }
      // nothing may come to overlap (a move on one axis can bring two items
      // that were apart on the other into one band)
      const ps = top.map((id) => out.get(id)!).filter(Boolean);
      for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) {
        const p = ps[i], q = ps[j];
        if (p.x < q.x + q.w + 8 && q.x < p.x + p.w + 8 && p.y < q.y + q.h + 8 && q.y < p.y + p.h + 8) return null;
      }
      return out;
    };
    // and never off the lines M16 snapped them to: no more near-misses (D13)
    const misses = (t: Map<string, Placement>): number =>
      nearMisses({ placed: t, parent: (id) => owner.get(id), isFrame: (id) => ir.groups.has(id) }, ir.edges);
    const missesNow = misses(m);
    // a move that takes an edge 0.5–40 px off a line it shared is snapped
    // back the way M16 snaps (`snapAlign`); what still misses is not tried
    const tries = [moved(sx, sy), moved(sx, null), moved(null, sy)]
      .filter((t): t is Map<string, Placement> => !!t)
      .map((t) => (misses(t) > missesNow ? snapAlign(t, false) : t))
      .filter((t, i, all) => all.findIndex((u) => sameBoxes(u, t)) === i)
      .filter((t) => misses(t) <= missesNow);
    if (!tries.length) return d0;
    const conflicts = (j: Judged): number => j.g.crossings + j.g.overlaps;
    let best: { d: Doc; j: Judged } | null = null;
    const shadowed: ShadowCandidate[] | null = shadowActive() ? [{ label: 'as is', doc: d0, seen: judgedSeen(a) }] : null;
    for (const t of tries.slice(0, bounded ? 1 : 3)) {
      const d = docOf(t);
      const b = judged(d);
      shadowed?.push({ label: `widened ${shadowed.length}`, doc: d, seen: judgedSeen(b) });
      const holds = b.penalty < a.penalty && conflicts(b) <= conflicts(a) && b.titles <= a.titles
        && b.labelHits <= a.labelHits && b.g.length <= GUTTER_LENGTH * a.g.length;
      if (!holds) continue;
      const pick = best?.j ?? null;
      if (!pick || b.penalty < pick.penalty) best = { d, j: b };
    }
    const shipped = best ? best.d : d0;
    recordShadow(() => ({ site: 'widen', build: buildName(build), chosen: shadowed!.findIndex((c) => c.doc === shipped), candidates: shadowed! }));
    return shipped;
  };
  /**
   * Past `FINISH_SHAPES` shapes the finishing pass is skipped: each candidate
   * is a routing of the whole document, and on the 300-shape generated chart
   * that more than doubled the import (2.5 → 5.9 s).
   */
  const finish = (m: Map<string, Placement>, d: Doc, j: Judged | null): Doc => {
    if (plan.arrangement.finishing === 'off' || overBudget()) return d;
    // Reordered first, the seating starts from the outside order; seated
    // first, the reordering can only follow the seats. Either can be the
    // better drawing (microservice charts: TD-2 is better reordered first,
    // LR-3 seated first), so on charts up to twelve sections both are finished
    // and the one with the lower penalty ships.
    const seatedFirst = polish(m, d, j);
    if (overBudget()) return seatedFirst.d;
    const a = reorder(seatedFirst.m, seatedFirst.d, seatedFirst.j);
    if (overBudget()) return a.d;
    // past the large-chart line one order is finished, for time (the plan's `finishing`)
    if (plan.arrangement.finishing === 'one-order') return widen(a.m, a.d, a.j);
    const r = reorder(m, d, j);
    if (r.m === m) return widen(a.m, a.d, a.j);
    if (overBudget()) return a.d;
    const b = polish(r.m, r.d, r.j);
    const ja = a.j ?? judged(a.d), jb = b.j ?? judged(b.d);
    recordShadow(() => ({ site: 'finishOrder', build: buildName(build), chosen: jb.penalty < ja.penalty ? 1 : 0, candidates: [
      { label: 'seated first', doc: a.d, seen: judgedSeen(ja) }, { label: 'reordered first', doc: b.d, seen: judgedSeen(jb) }] }));
    return jb.penalty < ja.penalty ? widen(b.m, b.d, jb) : widen(a.m, a.d, ja);
  };

  // remembered by arrangement: the macro guard routes the documents the
  // finishing pass then starts from
  const docMemo = new WeakMap<Map<string, Placement>, Doc>();
  const judgedMemo = new WeakMap<Doc, Judged>();
  const docOfM = (m: Map<string, Placement>): Doc => {
    let d = docMemo.get(m);
    if (!d) { d = docOf(m); docMemo.set(m, d); }
    return d;
  };
  const judgedM = (d: Doc): Judged => {
    let j = judgedMemo.get(d);
    if (!j) { j = judged(d); judgedMemo.set(d, j); }
    return j;
  };
  build.judge = (d) => {
    const j = judgedM(d);
    // the review's one page term a coordinate step moves: an aspect outside
    // 0.62–2.6 (D7c), content box = shapes and routes, in this penalty's
    // units (the review divides connector terms by max(connectors, 6) / 10)
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const n of Object.values(d.nodes)) {
      if (n.hidden) continue;
      x0 = Math.min(x0, n.x); y0 = Math.min(y0, n.y); x1 = Math.max(x1, n.x + n.w); y1 = Math.max(y1, n.y + n.h);
    }
    for (const pts of Object.values(j.routes)) for (const q of pts) { x0 = Math.min(x0, q.x); y0 = Math.min(y0, q.y); x1 = Math.max(x1, q.x); y1 = Math.max(y1, q.y); }
    const aspect = (x1 - x0) / Math.max(1, y1 - y0);
    const off = aspect > 2.6 || aspect < 0.62 ? Math.min(1.5, Math.abs(Math.log(aspect / 1.6)) * 0.6) : 0;
    const page = off * Math.max(Object.keys(d.edges).length, 6) / 10;
    const area = (x1 - x0) * (y1 - y0);
    return {
      // hops left out: the decision-variant rules weigh them as a term of their own
      // (`compactWins`, `rowsMayWin`, `dominates`), and counted twice they
      // bought hops with a decision's ends and bends (`x-cicd-td-1`, `x-org-lr-2`)
      penalty: j.penalty - HOP_WEIGHT * j.hops + page, conflicts: j.g.crossings + j.g.overlaps, titles: j.titles, labelHits: j.labelHits,
      bends: j.g.bends, length: j.g.length, area,
      // P10: a left-to-right chart never comes out portrait
      form: formOf(d, area, options.dir), shared: j.g.sharedTrack, hops: j.hops, aspect, inBand: !off && !(/^(LR|RL)$/i.test(options.dir ?? '') && aspect < 1),
    };
  };
  /** line breaks (M13) and the finishing pass (M16, M17) on one arrangement */
  /** line breaks (M13) on one arrangement: the arrangement chosen, its document and judgement */
  const lineMemo = new WeakMap<Map<string, Placement>, { m: Map<string, Placement>; d: Doc; j: Judged | null }>();
  const lineBreak = (abs: Map<string, Placement>): { m: Map<string, Placement>; d: Doc; j: Judged | null } => {
    const hit = lineMemo.get(abs);
    if (hit) return hit;
    const out = lineBreakUncached(abs);
    lineMemo.set(abs, out);
    return out;
  };
  const lineBreakUncached = (abs: Map<string, Placement>): { m: Map<string, Placement>; d: Doc; j: Judged | null } => {
    const lined = packLines(abs);
    const doc = docOfM(abs);
    if (!lined.length) return { m: abs, d: doc, j: judgedMemo.get(doc) ?? null };
    // M13's choice is made on the arrangements as packed, and the finishing
    // pass then runs on the one chosen. (Made on finished documents instead,
    // aircraft goes back to the plain staircase: finished, the plain one has 3
    // crossings to the wrapped one's 5, on a page 77 % larger — a product
    // decision, not this pass's to take; PROGRESS.md, M16.)
    const j0 = judgedM(doc);
    const shadowed: ShadowCandidate[] | null = shadowActive() ? [{ label: 'unbroken', doc, seen: judgedSeen(j0) }] : null;
    for (const m of lined.slice(0, 2)) {
      if (overBudget()) break;
      const d = docOf(m);
      const j = judged(d);
      judgedMemo.set(d, j);
      shadowed?.push({ label: `lines ${shadowed.length}`, doc: d, seen: judgedSeen(j) });
      // Frames on more distinct edges is the alignment M7 bought (P7), and a
      // crossing is worth more than one frame edge off the grid (P4 before
      // P7): a line break that scores better may leave the grid by at most
      // one distinct edge per crossing it saves (`x-microservices-td-2`:
      // 29 → 21 crossings, 26 k → 15 k px of connector, 3.07 → 2.20 M px² of
      // page, 8 → 15 edges; the 13-section architecture of
      // `mermaidSubgraph.test`, 19 → 13 for 8 → 18 edges — its sections
      // scattered out of reading order — keeps its grid)
      const saved = j0.g.crossings + j0.g.overlaps - (j.g.crossings + j.g.overlaps);
      const fewer = saved > 0 && j.penalty < j0.penalty && j.edgesN - j0.edgesN <= saved;
      // and a smaller page may cost at most a crossing's worth of what the
      // judge now sees (`LINE_SLACK`): `x-etl-lr-2`'s break drew 4 hops for 1
      if (j.g.crossings + j.g.overlaps <= j0.g.crossings + j0.g.overlaps && j.titles <= j0.titles
        && (j.edgesN <= j0.edgesN || fewer) && j.g.length <= 1.6 * j0.g.length && j.penalty <= j0.penalty + LINE_SLACK) {
        recordShadow(() => ({ site: 'lineBreak', build: buildName(build), chosen: shadowed!.length - 1, candidates: shadowed! }));
        return { m, d, j };
      }
    }
    recordShadow(() => ({ site: 'lineBreak', build: buildName(build), chosen: 0, candidates: shadowed! }));
    return { m: abs, d: doc, j: j0 };
  };
  const ship = (abs: Map<string, Placement>): Doc => {
    const l = lineBreak(abs);
    return finish(l.m, l.d, l.j);
  };
  /** the macro arrangement (M20), line breaks and the finishing pass, on the arrangement */
  const finishFlow = (abs: Map<string, Placement>): Doc => {
    // the old arrangement finished first: a review pick must route, on the
    // stand-in, to no more conflicts than it has finished
    const dOld = ship(abs);
    if (overBudget()) return dOld;
    const picks = macroArrange(abs, () => { const j = judgedM(dOld); return j.g.crossings + j.g.overlaps; });
    if (!picks.length) return dOld;
    // A macro arrangement is finished beside the one it would replace, and the
    // better finished document ships (P9): the finishing pass helps some
    // arrangements far more than others (`x-microservices-td-2`: 145 → 104
    // unfinished, 42.6 → 47.3 on the review finished, the old one winning).
    const saved = new Map<string, { kids: Placement[] | undefined; box: { w: number; h: number } | undefined }>();
    const enter = (p: MacroPick): void => {
      for (const [id, v] of p.inside) {
        if (!saved.has(id)) saved.set(id, { kids: local.get(id), box: box.get(id) });
        local.set(id, v.kids); box.set(id, { w: v.w, h: v.h });
      }
    };
    const leave = (): void => {
      for (const [id, v] of saved) {
        if (v.kids) local.set(id, v.kids); else local.delete(id);
        if (v.box) box.set(id, v.box); else box.delete(id);
      }
    };
    // A review pick is finished only when, unfinished, the review already
    // prefers it to the old arrangement finished (time: the finishing pass is
    // a routing per candidate)
    const eOld = picks.some((p) => !p.byJudge) ? evaluateOnce(dOld, options.dir) : null;
    const tryReview = picks.filter((p) => !p.byJudge && (comparePenalty(p.unfinished!.penalty, eOld!.penalty) < 0 || p.unfinished!.penalty.score <= MACRO_TRY * eOld!.penalty.score));
    if (!tryReview.length) {
      if (!picks[0].byJudge) return dOld;
      enter(picks[0]);
      const dNew = ship(picks[0].m);
      const jOld = judgedM(dOld), jNew = judgedM(dNew);
      // by the same clear margin: the review's own score weighs long transits
      // and crowded heads more than this one (td-2 finished: 102.5 against
      // 103.5 here, 47.3 against 42.6 there — 9 crossings for 25, but 18
      // connectors through a foreign frame for 1)
      const boxAreaOf = (d: Doc): number => {
        const ns = Object.values(d.nodes).filter((n) => n.kind !== 'group' || !n.parent);
        if (!ns.length) return 1;
        return (Math.max(...ns.map((n) => n.x + n.w)) - Math.min(...ns.map((n) => n.x)))
          * (Math.max(...ns.map((n) => n.y + n.h)) - Math.min(...ns.map((n) => n.y)));
      };
      const gridCompactWin = !!picks[0].compoundGrid
        && (boxAreaOf(dNew) / Math.max(1, boxAreaOf(dOld)) + jNew.g.length / Math.max(1, jOld.g.length) < 1.45)
        && jNew.g.overlaps <= jOld.g.overlaps
        && jNew.g.crossings <= jOld.g.crossings;
      const takeNew = gridCompactWin
        || (jNew.penalty < MACRO_MARGIN * jOld.penalty && jNew.g.crossings + jNew.g.overlaps <= jOld.g.crossings + jOld.g.overlaps
          && jNew.titles <= jOld.titles && jNew.labelHits <= jOld.labelHits);
      recordShadow(() => ({ site: 'macro', build: buildName(build), chosen: takeNew ? 1 : 0, candidates: [
        { label: 'as arranged', doc: dOld, seen: judgedSeen(jOld) }, { label: 'macro', doc: dNew, seen: judgedSeen(jNew) }] }));
      return takeNew ? dNew : dOld;
    }
    // M28: every pick finished, and the review itself decides between them and
    // the arrangement they would replace (the judge's margin stood in for the
    // review's weights)
    const done = picks.filter((p) => p.byJudge || tryReview.includes(p))
      .map((p) => { enter(p); const d = ship(p.m); return { p, d }; });
    let pick = -1, eBest = eOld!;
    // P4 to P6 against the old arrangement (`70-…`, as `production.ts`
    // guards the compiler's drawing): no more routed crossings, and no longer
    // routes unless with fewer bends — the review alone would take
    // `gen-arch-td-b`'s 3 crossings → 0 at +5 % length and a section read out
    // of order; the judge's pick may still ship by its own margin
    const cOld = routedCountsOnce(dOld);
    const jOld = judgedM(dOld);
    const boxAreaOfDone = (d: Doc): number => {
      const ns = Object.values(d.nodes).filter((n) => n.kind !== 'group' || !n.parent);
      if (!ns.length) return 1;
      return (Math.max(...ns.map((n) => n.x + n.w)) - Math.min(...ns.map((n) => n.x)))
        * (Math.max(...ns.map((n) => n.y + n.h)) - Math.min(...ns.map((n) => n.y)));
    };
    const areaOldDone = Math.max(1, boxAreaOfDone(dOld));
    done.forEach((x, i) => {
      const c = routedCountsOnce(x.d);
      const fewer = c.crossings <= cOld.crossings;
      const guarded = fewer && (c.bends < cOld.bends || c.length <= (1 + MACRO_LENGTH_SLACK) * cOld.length);
      const jNew = judgedM(x.d);
      const gridCompact = !!x.p.compoundGrid
        && (boxAreaOfDone(x.d) / areaOldDone + c.length / Math.max(1, cOld.length) < 1.45)
        && jNew.g.overlaps <= jOld.g.overlaps && c.crossings <= cOld.crossings
        && jNew.titles <= jOld.titles && jNew.labelHits <= jOld.labelHits;
      const byMargin = x.p.byJudge && jNew.penalty < MACRO_MARGIN * jOld.penalty && jNew.g.crossings + jNew.g.overlaps <= jOld.g.crossings + jOld.g.overlaps
        && jNew.titles <= jOld.titles && jNew.labelHits <= jOld.labelHits;
      const gain = fewer && !x.p.byJudge;
      if (!guarded && !byMargin && !gain && !gridCompact) return;
      const e = evaluateOnce(x.d, options.dir);
      if (!guarded && !byMargin && !gridCompact && e.penalty.score > MACRO_GAIN * eOld!.penalty.score) return;
      if (gridCompact || comparePenalty(e.penalty, eBest.penalty) < 0) { pick = i; eBest = e; }
    });
    // the inside of the arrangement that ships stays for every later pass
    // (as before M28, the judge's pick's when the old arrangement ships)
    leave();
    const keep = pick >= 0 ? done[pick].p : picks.find((p) => p.byJudge);
    if (keep) enter(keep);
    recordShadow(() => ({ site: 'macro', build: buildName(build), chosen: pick + 1, candidates: [
      { label: 'as arranged', doc: dOld, seen: judgedSeen(judgedM(dOld)) },
      ...done.map((x) => ({ label: x.p.byJudge ? 'macro' : 'macro (review)', doc: x.d, seen: judgedSeen(judgedM(x.d)) }))] }));
    return pick >= 0 ? done[pick].d : dOld;
  };
  /**
   * Balanced interiors on a finished relaxed document (M21), for the charts
   * built once: every frame of shapes only that no later pass moved inside
   * gets its balanced interior — the same ranks and order, so the same
   * frame — centred in the room the relaxed one had; one routing judges it.
   */
  build.swap = (d: Doc): Doc => {
    // a routing of the whole document: bounded as the finishing pass is
    // (and past twelve sections, where `aircraft` never took it, for its budget)
    if (!plan.arrangement.swap) return d;
    const m = new Map<string, Placement>();
    for (const n of Object.values(d.nodes)) m.set(n.id, { id: n.id, x: n.x, y: n.y, w: n.w, h: n.h });
    const trial = new Map(m);
    let changed = false;
    for (const [gid, { packed, dir }] of inside) {
      const kids = childrenOf.get(gid) ?? [];
      const f = m.get(gid);
      if (!f || kids.some((k) => ir.groups.has(k))) continue;
      const at = new Map(packed.items.map((q) => [q.id, q]));
      const untouched = kids.every((k) => {
        const p = m.get(k), q = at.get(k);
        return !!p && !!q && p.x === Math.round(f.x + pad + q.x) && p.y === Math.round(f.y + pad + head + q.y);
      });
      if (!untouched) continue;
      const bk = placeLevel(kids, dir, 'layered', 'balanced');
      if (bk.w > packed.w || bk.h > packed.h) continue;
      const dx = (packed.w - bk.w) / 2, dy = (packed.h - bk.h) / 2;
      for (const q of bk.items) {
        const x = Math.round(f.x + pad + dx + q.x), y = Math.round(f.y + pad + head + dy + q.y);
        const p = m.get(q.id)!;
        if (x !== p.x || y !== p.y) changed = true;
        trial.set(q.id, { ...p, x, y });
      }
    }
    if (!changed) return d;
    const d2 = docOf(trial);
    const j2 = build.judge!(d2), j1 = build.judge!(d);
    const takes = balancedWins(j2, j1);
    recordShadow(() => ({ site: 'swap', build: buildName(build), chosen: takes ? 1 : 0, candidates: [
      { label: 'relaxed', doc: d, seen: { ...j1 } }, { label: 'balanced interiors', doc: d2, seen: { ...j2 } }] }));
    return takes ? d2 : d;
  };
  const arranged = abs;
  build.key = [...abs.values()].map((p) => `${p.id}@${p.x},${p.y},${p.w},${p.h}`).sort().join('|');
  build.arranged = () => lineBreak(arranged).d;
  build.finish = () => finishFlow(arranged);
}
