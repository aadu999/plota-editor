/**
 * Deterministic text → diagram.
 *
 * This is the fallback that makes "paste a description, get a diagram" work
 * with **no model downloaded at all**: a rule-based parser for numbered and
 * bulleted outlines, prose arrows (`A -> B`, `A --label--> B`), inline
 * conditionals ("if X then Y else Z"), meeting-note style lines and simple
 * code snippets. Pure functions only — no store, no React, no model.
 *
 * The output is an `OutlineGraph`, which `outlineToOps` turns into the same
 * `add_node` / `connect` operations the MCP server speaks.
 */
import type { ShapeKind } from '../engine/types';
import { defaultSize } from '../engine/shapes.ts';
import { isQuestionLike, ruleInferShape, TERMINAL } from './shapeRules.ts';
import type { Op } from './ops.ts';
import { layerLayout } from '../dsl/layout.ts';
import type { LBox } from '../dsl/layout.ts';

export interface OutlineNode {
  id: string;
  kind: ShapeKind;
  text: string;
  body?: string;
  /** filled in by `layoutOutline` */
  col?: number;
  row?: number;
  x?: number; y?: number; w?: number; h?: number;
}
export interface OutlineEdge {
  from: string;
  to: string;
  label?: string;
  styleKey?: string;
}
export interface OutlineGraph {
  title?: string;
  nodes: OutlineNode[];
  edges: OutlineEdge[];
  /** how the parser read the input, for the honest status line */
  mode: 'arrows' | 'outline' | 'code' | 'prose' | 'empty';
  notes: string[];
}

export interface OutlineOptions {
  /** add a Start terminator when the text does not begin with one (default true) */
  addStart?: boolean;
  /** add an End terminator when the flow is left open (default true) */
  addEnd?: boolean;
  /** give every decision a second branch when the text only supplies one (default true) */
  completeBranches?: boolean;
  title?: string;
}

// ───────────────────────────────────────────────── lexing
interface Item {
  raw: string;
  text: string;
  indent: number;
  /** ordinal marker present ("1.", "-", "a)") */
  marked: boolean;
}

const BULLET = /^([-*•·]|\d+[.)]|[a-z][.)]|\(\d+\)|#{1,6})\s+/i;
const ARROW = /(-{1,2}>|—>|→|=>|-{2,}\s*[^->]*?\s*-{1,2}>)/;

const clean = (s: string): string =>
  s.replace(/\s+/g, ' ').replace(/^[\s"'`]+|[\s"'`]+$/g, '').replace(/[.;,]+$/, '').trim();

const titleCaseFirst = (s: string): string => (s ? s[0].toUpperCase() + s.slice(1) : s);

function lex(text: string): { items: Item[]; title?: string } {
  const lines = text.replace(/\r/g, '').split('\n');
  const items: Item[] = [];
  let title: string | undefined;
  for (const line of lines) {
    if (!line.trim()) continue;
    const indentRaw = /^[\t ]*/.exec(line)?.[0] ?? '';
    const indent = indentRaw.replace(/\t/g, '  ').length;
    let body = line.trim();
    const heading = /^#{1,6}\s+(.*)$/.exec(body);
    if (heading && !title) { title = clean(heading[1]); continue; }
    if (heading) { body = heading[1]; }
    const m = BULLET.exec(body);
    const marked = !!m;
    if (m) body = body.slice(m[0].length);
    // a paragraph of prose is one step per sentence ("The customer submits an order. The
    // system checks stock. If …") — read whole, it became one shape holding the paragraph
    const sentences = marked || ARROW.test(body) || CODE_HINT.test(body) ? [body] : splitSentences(body);
    for (const sentence of sentences) {
      const t = clean(sentences.length > 1 ? sentence.replace(SEQUENCE_WORD, '') : sentence);
      if (!t) continue;
      items.push({ raw: line, text: t, indent, marked });
    }
  }
  return { items, title };
}

/** Leading sequence words a sentence-per-step reading drops ("Then the order ships"). */
const SEQUENCE_WORD = /^(then|next|finally|after that|afterwards|first|second|third|lastly)\b[,:]?\s+/i;

/**
 * Split a line into sentences at ". " / "? " / "! " before a capital letter. A line that is
 * one sentence comes back whole, so outlines and one-step-per-line text read as before.
 */
function splitSentences(line: string): string[] {
  const parts = line.split(/(?<=[.!?])\s+(?=[A-Z])/).map((x) => x.trim()).filter(Boolean);
  // "Dr. Smith", "e.g. Kafka": a break after an abbreviation is not a sentence end
  const out: string[] = [];
  for (const p of parts) {
    if (out.length && /\b(dr|mr|mrs|ms|st|jr|sr|vs|etc|e\.g|i\.e|no|fig|approx|inc|ltd)\.$/i.test(out[out.length - 1])) out[out.length - 1] += ` ${p}`;
    else out.push(p);
  }
  return out;
}

// ───────────────────────────────────────────────── shape + label helpers
const kindFor = (text: string): ShapeKind => (isQuestionLike(text) ? 'decision' : ruleInferShape(text));

const YES = /^(yes|y|true|ok|pass|passed|valid|success|approved|if so|then)\b[:\-—]?\s*/i;
const NO = /^(no|n|false|fail|failed|invalid|else|otherwise|reject(ed)?|if not)\b[:\-—]?\s*/i;

/** Strip a leading "Yes:" / "No —" marker, returning the branch label it implies. */
function branchOf(text: string): { label?: string; text: string } {
  const y = YES.exec(text);
  if (y) return { label: 'Yes', text: clean(text.slice(y[0].length)) || text };
  const n = NO.exec(text);
  if (n) return { label: 'No', text: clean(text.slice(n[0].length)) || text };
  return { text };
}

const styleForLabel = (label?: string): string | undefined => {
  if (!label) return undefined;
  if (/^(no|fail|failed|invalid|reject|else|otherwise)/i.test(label)) return 'fail';
  if (/^(yes|ok|pass|valid|success|approved)/i.test(label)) return 'pass';
  if (/retry|again/i.test(label)) return 'retry';
  return undefined;
};

// ───────────────────────────────────────────────── builder
class Builder {
  nodes: OutlineNode[] = [];
  edges: OutlineEdge[] = [];
  /** code identifiers keep their own casing */
  preserveCase = false;
  private seq = 0;

  add(text: string, kind?: ShapeKind, body?: string): OutlineNode {
    const cleaned = clean(text);
    const t = (this.preserveCase ? cleaned : titleCaseFirst(cleaned)) || 'Step';
    const n: OutlineNode = { id: `o${++this.seq}`, kind: kind ?? kindFor(t), text: t, ...(body ? { body } : {}) };
    this.nodes.push(n);
    return n;
  }

  link(from: string, to: string, label?: string): void {
    if (from === to) return;
    if (this.edges.some((e) => e.from === from && e.to === to && e.label === label)) return;
    const styleKey = styleForLabel(label);
    this.edges.push({ from, to, ...(label ? { label } : {}), ...(styleKey ? { styleKey } : {}) });
  }

  outDegree(id: string): number {
    return this.edges.filter((e) => e.from === id).length;
  }

  byText(text: string): OutlineNode | undefined {
    const t = clean(text).toLowerCase();
    return this.nodes.find((n) => n.text.toLowerCase() === t);
  }
}

/** An open end of the flow that the next step should attach to. */
interface Exit { id: string; label?: string }

// ───────────────────────────────────────────────── arrow syntax
/** `A -> B`, `A --yes--> B`, `A → B : label`, one relation per line. */
function parseArrows(items: Item[], b: Builder): boolean {
  const rows = items.filter((i) => ARROW.test(i.text));
  if (rows.length < 1 || rows.length < items.length * 0.6) return false;

  const nodeFor = (raw: string): OutlineNode => {
    const text = clean(raw);
    return b.byText(text) ?? b.add(text);
  };

  for (const item of rows) {
    // split on every arrow so `A -> B -> C` chains
    const parts = item.text.split(/\s*(?:-{2,}\s*([^-|>]*?)\s*-{1,2}>|-{1,2}>|—>|→|=>)\s*/);
    // parts alternates: [segment, label?, segment, label?, ...]
    const chain: { text: string; label?: string }[] = [];
    for (let i = 0; i < parts.length; i += 2) {
      const seg = parts[i];
      if (seg === undefined) continue;
      chain.push({ text: seg, label: parts[i + 1] });
    }
    if (chain.length < 2) continue;
    for (let i = 0; i < chain.length - 1; i++) {
      let label = chain[i].label ? clean(chain[i].label!) : undefined;
      let targetText = chain[i + 1].text;
      // trailing ": label" on the target
      const colon = /^(.*?)\s*[:|]\s*(.+)$/.exec(targetText);
      if (colon && !label) { targetText = colon[1]; label = clean(colon[2]); }
      // "[label]" on the target
      const brack = /^(.*?)\s*\[(.+?)\]\s*$/.exec(targetText);
      if (brack) { targetText = brack[1]; label = label ?? clean(brack[2]); }
      const from = nodeFor(chain[i].text);
      const to = nodeFor(targetText);
      b.link(from.id, to.id, label || undefined);
    }
  }
  return b.nodes.length > 1;
}

// ───────────────────────────────────────────────── inline conditionals
const IF_THEN =
  /^\s*if\s+(.+?)(?:[,;]?\s+then\s+|,\s+)(.+?)(?:[,;]?\s+(?:else|otherwise)[,]?\s+(.+))?\s*$/i;

/**
 * "If the checksum fails then quarantine the unit else release it" →
 * decision + Yes branch + No branch. Returns the exits of the expansion.
 */
function expandConditional(text: string, b: Builder, sources: Exit[]): Exit[] | null {
  const m = IF_THEN.exec(text);
  if (!m) return null;
  const cond = clean(m[1]);
  const yes = clean(m[2]);
  const no = m[3] ? clean(m[3]) : undefined;
  const d = b.add(cond.endsWith('?') ? cond : `${titleCaseFirst(cond)}?`, 'decision');
  for (const s of sources) b.link(s.id, d.id, s.label);
  const yesNode = b.add(yes);
  b.link(d.id, yesNode.id, 'Yes');
  const exits: Exit[] = [{ id: yesNode.id }];
  if (no) {
    const noNode = b.add(no);
    b.link(d.id, noNode.id, 'No');
    exits.push({ id: noNode.id });
  } else {
    exits.push({ id: d.id, label: 'No' });
  }
  return exits;
}

// ───────────────────────────────────────────────── code snippets
const CODE_HINT = /[{};]\s*$|^\s*(if|else|for|while|return|function|def|try|catch|switch|case)\b/;

function looksLikeCode(items: Item[]): boolean {
  if (items.length < 2) return false;
  const hits = items.filter((i) => CODE_HINT.test(i.raw.trim())).length;
  return hits >= Math.max(2, Math.ceil(items.length * 0.5));
}

function codeLabel(line: string): { text: string; kind: ShapeKind } | null {
  const t = line.trim().replace(/[{};]+\s*$/, '').trim();
  if (!t || /^[)}\]]+$/.test(t) || /^(\/\/|#|\/\*)/.test(t)) return null;
  let m = /^(?:\}\s*)?else\s+if\s*\((.+)\)\s*$/.exec(t);
  if (m) return { text: `${clean(m[1])}?`, kind: 'decision' };
  if (/^(\}\s*)?else\s*$/.test(t)) return null;                    // handled as the No branch
  m = /^if\s*\((.+)\)\s*$/.exec(t);
  if (m) return { text: `${clean(m[1])}?`, kind: 'decision' };
  m = /^(for|while)\s*\((.+)\)\s*$/.exec(t);
  if (m) return { text: `${titleCaseFirst(m[1])} ${clean(m[2])}`, kind: 'decision' };
  m = /^(?:function|def)\s+([A-Za-z0-9_]+)/.exec(t);
  if (m) return { text: `${m[1]}()`, kind: 'start' };
  if (/^return\b/.test(t)) return { text: clean(t), kind: 'end' };
  if (/^throw\b|^raise\b/.test(t)) return { text: clean(t), kind: 'stop' };
  return { text: clean(t), kind: 'process' };
}

function parseCode(items: Item[], b: Builder): boolean {
  let sources: Exit[] = [];
  const pending: { decision: string; indent: number }[] = [];
  for (const item of items) {
    const raw = item.raw.trim();
    if (/^(\}\s*)?else\s*\{?\s*$/.test(raw)) {
      const open = pending[pending.length - 1];
      if (open) sources = [{ id: open.decision, label: 'No' }];
      continue;
    }
    const lab = codeLabel(raw);
    if (!lab) continue;
    const n = b.add(lab.text, lab.kind);
    for (const s of sources) b.link(s.id, n.id, s.label);
    if (lab.kind === 'decision') {
      pending.push({ decision: n.id, indent: item.indent });
      sources = [{ id: n.id, label: 'Yes' }];
    } else if (TERMINAL.has(lab.kind)) {
      const open = pending[pending.length - 1];
      sources = open && b.outDegree(open.decision) < 2 ? [{ id: open.decision, label: 'No' }] : [];
    } else {
      sources = [{ id: n.id }];
    }
  }
  return b.nodes.length > 1;
}

// ───────────────────────────────────────────────── outline / prose
/**
 * One item and everything indented under it. A decision's children each become
 * a labelled branch; any other node's children are a nested sequence.
 */
function parseItem(items: Item[], i: number, b: Builder, sources: Exit[]): { exits: Exit[]; next: number } {
  const item = items[i];
  const hasKids = i + 1 < items.length && items[i + 1].indent > item.indent;
  const endOfKids = (): number => {
    let j = i + 1;
    while (j < items.length && items[j].indent > item.indent) j++;
    return j;
  };

  const conditional = expandConditional(item.text, b, sources);
  if (conditional) return { exits: conditional, next: hasKids ? endOfKids() : i + 1 };

  const { label, text } = branchOf(item.text);
  const node = b.add(text);
  // "Otherwise Z" after "If X, Y": Z hangs off the decision's open No exit only, and the
  // Yes side stays open so the next step joins both
  const branch = label ? sources.filter((s) => s.label?.toLowerCase() === label.toLowerCase()) : [];
  const carried = branch.length ? sources.filter((s) => !branch.includes(s)) : [];
  for (const s of branch.length ? branch : sources) b.link(s.id, node.id, s.label ?? label);

  if (!hasKids) {
    const exits: Exit[] = node.kind === 'decision'
      ? [{ id: node.id, label: 'Yes' }]
      : TERMINAL.has(node.kind) ? [] : [{ id: node.id }];
    return { exits: [...carried, ...exits], next: i + 1 };
  }

  const childIndent = items[i + 1].indent;
  if (node.kind === 'decision') {
    const exits: Exit[] = [];
    let k = i + 1;
    let branch = 0;
    while (k < items.length && items[k].indent > item.indent) {
      if (items[k].indent > childIndent) { k++; continue; }     // defensive
      const br = branchOf(items[k].text);
      const brLabel = br.label ?? (branch === 0 ? 'Yes' : branch === 1 ? 'No' : `Branch ${branch + 1}`);
      const sub = parseItem(items, k, b, [{ id: node.id, label: brLabel }]);
      exits.push(...sub.exits);
      k = sub.next;
      branch++;
    }
    return { exits: exits.length ? exits : [{ id: node.id }], next: k };
  }

  const sub = parseBlock(items, i + 1, childIndent, b, [{ id: node.id }]);
  return { exits: sub.exits, next: sub.next };
}

/** A run of siblings at one indent, chained head to tail. */
function parseBlock(items: Item[], start: number, indent: number, b: Builder, sources: Exit[]): { exits: Exit[]; next: number } {
  let i = start;
  let cur = sources;
  while (i < items.length && items[i].indent >= indent) {
    if (items[i].indent > indent) { i++; continue; }            // defensive
    const step = parseItem(items, i, b, cur);
    cur = step.exits;
    i = step.next;
  }
  return { exits: cur, next: i };
}

// ───────────────────────────────────────────────── entry point
/**
 * Parse free text into a graph. Never throws; an unparsable input comes back
 * as an empty graph with `mode: 'empty'`.
 */
export function parseOutline(text: string, opts: OutlineOptions = {}): OutlineGraph {
  const { items, title } = lex(text ?? '');
  const b = new Builder();
  const notes: string[] = [];
  if (!items.length) return { nodes: [], edges: [], mode: 'empty', notes: ['Nothing to read in that text.'], title: opts.title ?? title };

  let mode: OutlineGraph['mode'];
  if (parseArrows(items, b)) {
    mode = 'arrows';
    notes.push('Read arrow relations (A -> B).');
  } else if (looksLikeCode(items)) {
    b.preserveCase = true;
    parseCode(items, b);
    b.preserveCase = false;
    mode = 'code';
    notes.push('Read as a code snippet: conditionals became decisions.');
  } else {
    parseBlock(items, 0, items[0].indent, b, []);
    mode = items.some((i) => i.marked) ? 'outline' : 'prose';
    notes.push(mode === 'outline' ? 'Read as a numbered/bulleted outline.' : 'Read one step per line or sentence.');
  }

  if (!b.nodes.length) return { nodes: [], edges: [], mode: 'empty', notes: ['Nothing to read in that text.'], title: opts.title ?? title };

  // ── terminators
  const hasIncoming = (id: string): boolean => b.edges.some((e) => e.to === id);
  if (opts.addStart !== false) {
    const roots = b.nodes.filter((n) => !hasIncoming(n.id));
    const first = roots[0];
    if (first && first.kind !== 'start') {
      const s = b.add('Start', 'start');
      // put it first so the layout ranks it at the top
      b.nodes.pop();
      b.nodes.unshift(s);
      for (const r of roots) b.link(s.id, r.id);
      notes.push('Added a Start terminator.');
    }
  }

  // ── give every decision a second branch
  if (opts.completeBranches !== false) {
    for (const n of b.nodes.filter((x) => x.kind === 'decision')) {
      const outs = b.edges.filter((e) => e.from === n.id);
      if (outs.length >= 2) continue;
      const used = outs.map((e) => (e.label ?? '').toLowerCase());
      const missing = used.some((l) => l.startsWith('no')) ? 'Yes' : 'No';
      const stop = b.add(missing === 'No' ? 'Stop' : 'Continue', missing === 'No' ? 'stop' : 'process');
      b.link(n.id, stop.id, missing);
      notes.push(`"${n.text}" only had one branch — added the missing ${missing} path.`);
    }
  }

  if (opts.addEnd !== false) {
    const open = b.nodes.filter((n) => !TERMINAL.has(n.kind) && n.kind !== 'note' && !b.edges.some((e) => e.from === n.id));
    if (open.length) {
      const e = b.add('End', 'end');
      for (const o of open) b.link(o.id, e.id);
      notes.push('Added an End terminator.');
    }
  }

  const g: OutlineGraph = { title: opts.title ?? title, nodes: b.nodes, edges: b.edges, mode, notes };
  layoutOutline(g);
  return g;
}

// ───────────────────────────────────────────────── layout
export interface LayoutOpts {
  originX?: number;
  originY?: number;
  colGap?: number;
  rowGap?: number;
}

/**
 * Layered top-down placement: rank by longest path from the roots, order each
 * rank by first appearance, then centre the ranks over each other. Writes
 * `col`/`row`/`x`/`y`/`w`/`h` onto the graph's nodes and returns it.
 */
export function layoutOutline(g: OutlineGraph, opts: LayoutOpts = {}): OutlineGraph {
  const boxes: LBox[] = g.nodes.map((n) => {
    const [dw, dh] = defaultSize(n.kind);
    return { id: n.id, w: Math.round(Math.max(dw, Math.min(260, 22 + n.text.length * 7.6))), h: dh };
  });
  const placed = layerLayout(boxes, g.edges.map((e) => ({ from: e.from, to: e.to })), {
    originX: opts.originX ?? 80,
    originY: opts.originY ?? 110,
    colGap: opts.colGap ?? 60,
    rowGap: opts.rowGap ?? 80,
  });
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  for (const p of placed) {
    const n = byId.get(p.id);
    if (!n) continue;
    n.col = p.order; n.row = p.rank;
    n.x = p.x; n.y = p.y; n.w = p.w; n.h = p.h;
  }
  return g;
}

// ───────────────────────────────────────────────── graph → ops
/** Turn a parsed graph into the op plan that creates it. */
export function outlineToOps(g: OutlineGraph, opts: LayoutOpts & { offsetX?: number; offsetY?: number } = {}): Op[] {
  if (!g.nodes.length) return [];
  if (g.nodes.some((n) => n.x === undefined)) layoutOutline(g, opts);
  const dx = opts.offsetX ?? 0;
  const dy = opts.offsetY ?? 0;
  const ops: Op[] = g.nodes.map((n) => ({
    op: 'add_node' as const,
    args: {
      id: n.id,
      kind: n.kind,
      text: n.text,
      ...(n.body ? { body: n.body } : {}),
      x: (n.x ?? 0) + dx,
      y: (n.y ?? 0) + dy,
      ...(n.w ? { w: n.w } : {}),
      ...(n.h ? { h: n.h } : {}),
    },
  }));
  for (const e of g.edges) {
    ops.push({
      op: 'connect',
      args: {
        from: e.from, to: e.to,
        ...(e.label ? { label: e.label } : {}),
        ...(e.styleKey ? { styleKey: e.styleKey } : {}),
      },
    });
  }
  return ops;
}

/** One-shot convenience: text → ops. */
export const outlineOps = (
  text: string,
  opts: OutlineOptions & LayoutOpts & { offsetX?: number; offsetY?: number } = {},
): { graph: OutlineGraph; ops: Op[] } => {
  const graph = parseOutline(text, opts);
  return { graph, ops: outlineToOps(graph, opts) };
};
