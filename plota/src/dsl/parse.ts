/**
 * Parser for the diagram DSL.
 *
 * Line-structured recursive descent over the token stream, with real error
 * recovery: a line the parser cannot read becomes an `ErrorStmt` plus a
 * diagnostic and parsing continues with the next line. That is what lets the
 * editor keep the last good render on screen and still point at the offending
 * line — a thrown exception would take the whole document down.
 *
 * Pure: no store, no DOM, no model.
 */
import type {
  Attr, Diagnostic, DirectiveStmt, DslProgram, EdgeOp, EdgeStmt, EndRef, Field,
  GroupStmt, NodeStmt, Span, Stmt,
} from './ast.ts';
import { slugify } from './ast.ts';
import { canonOp, lex, unquote } from './lex.ts';
import type { Token } from './lex.ts';
import { isMode } from './vocab.ts';
import { FIGURE_BARE, FIGURE_CONTAINERS, FIGURE_WORDS } from './figure.ts';
import type { DslMode } from './vocab.ts';

/** Directive keys the builder understands. Anything else is a warning. */
export const DIRECTIVES = [
  'title', 'mode', 'dialect', 'direction', 'layout', 'kicker', 'note', 'badge', 'spacing', 'width', 'height',
] as const;

/**
 * `mode: figure` gives the language a small set of leading keywords
 * (`plane`, `card`, `callout`, `chevron`, …) so a rebuilt document figure reads
 * like the page it reproduces. They are only recognised in that mode, so a
 * flowchart is still free to call a shape `card`.
 */
const FIGURE_MODE_RE = /^[ \t]*(?:mode|dialect)[ \t]*:[ \t]*figure\b/mi;

const MARKERS: Record<string, string> = {
  pk: 'PK', 'primary': 'PK', primarykey: 'PK',
  fk: 'FK', foreign: 'FK', foreignkey: 'FK',
  pfk: 'PFK',
  uq: 'UQ', unique: 'UQ',
  nn: 'NN', required: 'NN', notnull: 'NN',
  ix: 'IX', index: 'IX', indexed: 'IX',
};

const span = (a: Token, b: Token): Span => ({
  start: { line: a.line, col: a.col },
  end: { line: b.line, col: b.col + Math.max(1, b.raw.length) },
});

// ───────────────────────────────────────────── line splitting
interface Line { tokens: Token[]; comment?: Token; line: number }

/** Group tokens into logical lines, keeping the trailing comment aside. */
function toLines(tokens: Token[]): Line[] {
  const lines: Line[] = [];
  let cur: Token[] = [];
  let comment: Token | undefined;
  let lineNo = tokens.length ? tokens[0].line : 1;
  const flush = (): void => {
    if (cur.length || comment) lines.push({ tokens: cur, comment, line: cur[0]?.line ?? comment?.line ?? lineNo });
    else lines.push({ tokens: [], line: lineNo });
    cur = []; comment = undefined;
  };
  for (const t of tokens) {
    if (t.kind === 'newline') { flush(); lineNo = t.line + 1; continue; }
    if (t.kind === 'eof') break;
    if (t.kind === 'comment') { comment = t; continue; }
    cur.push(t);
  }
  if (cur.length || comment) flush();
  return lines;
}

// ───────────────────────────────────────────── attributes
/**
 * `[icon: aws-lambda, color: blue, dashed]` — values are sliced straight out of
 * the source, so hyphens, hashes and spaces need no quoting.
 */
function readAttrs(src: string, toks: Token[], from: number, diags: Diagnostic[]):
{ attrs: Attr[]; next: number } {
  const open = toks[from];
  const attrs: Attr[] = [];
  let i = from + 1;
  let depth = 1;
  let close = -1;
  for (; i < toks.length; i++) {
    if (toks[i].kind === 'lbrack') depth++;
    else if (toks[i].kind === 'rbrack') { depth--; if (!depth) { close = i; break; } }
  }
  if (close === -1) {
    diags.push({ line: open.line, col: open.col, message: 'unclosed “[” — attribute list never ends', severity: 'error' });
    close = toks.length;
  }
  // split the inner token run on top-level commas
  let seg: Token[] = [];
  const segs: Token[][] = [];
  for (let k = from + 1; k < close; k++) {
    if (toks[k].kind === 'comma') { segs.push(seg); seg = []; continue; }
    seg.push(toks[k]);
  }
  if (seg.length) segs.push(seg);

  for (const s of segs) {
    if (!s.length) continue;
    const head = s[0];
    const colon = s.findIndex((t) => t.kind === 'colon');
    if (colon <= 0) {
      // bare flag: `[dashed]`
      const key = s.map((t) => t.raw).join('').trim().toLowerCase();
      if (key) attrs.push({ key, value: 'true', span: span(head, s[s.length - 1]) });
      continue;
    }
    const key = s.slice(0, colon).map((t) => t.raw).join('').trim().toLowerCase();
    const rest = s.slice(colon + 1);
    let value: string;
    if (rest.length === 1 && rest[0].kind === 'string') value = rest[0].value;
    else if (rest.length) value = src.slice(rest[0].start, rest[rest.length - 1].end).trim();
    else value = '';
    if (!key) {
      diags.push({ line: head.line, col: head.col, message: 'attribute is missing a name', severity: 'warning' });
      continue;
    }
    attrs.push({ key, value: stripQuotes(value), span: span(head, s[s.length - 1]) });
  }
  return { attrs, next: close + 1 };
}

const stripQuotes = (s: string): string =>
  (s.length > 1 && ((s[0] === '"' && s.endsWith('"')) || (s[0] === "'" && s.endsWith("'"))))
    ? unquote(s.slice(1, -1)) : s;

// ───────────────────────────────────────────── record fields
/**
 * `PK id: uuid`, `id string pk`, `email: text` — all read the same way.
 *
 * Markers are only recognised where they can be markers: at the front of the
 * line always, and at the end only when the line has no `name: type` colon.
 * Otherwise `fk author_id: ForeignKey` would read its own *type* as a second
 * marker and lose it.
 */
export function parseField(raw: string, line: number): Field | null {
  const text = raw.trim();
  if (!text) return null;
  const words = text.replace(/,\s*$/, '').split(/\s+/);
  const markerOf = (w: string): string | undefined => {
    if (w.includes(':') || w.length > 12) return undefined;
    return MARKERS[w.replace(/[^A-Za-z]/g, '').toLowerCase()];
  };
  const markers: string[] = [];
  let i = 0;
  while (i < words.length) {
    const m = markerOf(words[i]);
    if (!m) break;
    markers.push(m);
    i++;
  }
  let kept = words.slice(i);
  const hasColon = kept.some((w) => w.includes(':'));
  if (!hasColon) {
    while (kept.length > 1) {
      const m = markerOf(kept[kept.length - 1]);
      if (!m) break;
      markers.push(m);
      kept = kept.slice(0, -1);
    }
  }
  const marker = markers.length === 0 ? null
    : markers.every((m) => m === markers[0]) ? markers[0]
      : (markers.includes('PK') && markers.includes('FK')) ? 'PFK' : markers[0];

  const rest = kept.join(' ').trim();
  if (!rest) return marker ? { marker, name: marker.toLowerCase(), type: null, line, raw: text } : null;
  const at = rest.indexOf(':');
  if (at >= 0) {
    const name = rest.slice(0, at).trim();
    const type = rest.slice(at + 1).trim() || null;
    return { marker, name: name || rest, type, line, raw: text };
  }
  const parts = rest.split(/\s+/);
  return {
    marker, name: parts[0], type: parts.length > 1 ? parts.slice(1).join(' ') : null, line, raw: text,
  };
}

// ───────────────────────────────────────────── endpoints
function readEnd(toks: Token[], i: number): { end: EndRef; next: number } | null {
  const t = toks[i];
  if (!t) return null;
  if (t.kind === 'string') return { end: { id: slugify(t.value), raw: t.value }, next: i + 1 };
  if (t.kind !== 'ident') return null;
  let next = i + 1;
  let field: string | undefined;
  if (toks[next]?.kind === 'dot' && toks[next + 1]?.kind === 'ident') {
    field = toks[next + 1].value;
    next += 2;
  }
  return { end: { id: t.value, ...(field ? { field } : {}), raw: t.raw + (field ? `.${field}` : '') }, next };
}

// ───────────────────────────────────────────── the parser
interface Ctx {
  src: string;
  diags: Diagnostic[];
  /** figure-mode keywords are live */
  fig?: boolean;
}

function err(ctx: Ctx, t: Token, message: string): void {
  ctx.diags.push({ line: t.line, col: t.col, endCol: t.col + Math.max(1, t.raw.length), message, severity: 'error' });
}

/** Index of the first top-level `[`. */
function topBracket(toks: Token[]): number {
  for (let i = 0; i < toks.length; i++) if (toks[i].kind === 'lbrack') return i;
  return -1;
}

/** Index of the first top-level colon, ignoring anything inside `[ … ]`. */
function topColon(toks: Token[]): number {
  let depth = 0;
  for (let i = 0; i < toks.length; i++) {
    if (toks[i].kind === 'lbrack') depth++;
    else if (toks[i].kind === 'rbrack') depth = Math.max(0, depth - 1);
    else if (toks[i].kind === 'colon' && depth === 0) return i;
  }
  return -1;
}

function hasTopOp(toks: Token[], before: number): boolean {
  let depth = 0;
  for (let i = 0; i < (before < 0 ? toks.length : before); i++) {
    if (toks[i].kind === 'lbrack') depth++;
    else if (toks[i].kind === 'rbrack') depth = Math.max(0, depth - 1);
    else if (toks[i].kind === 'op' && depth === 0) return true;
  }
  return false;
}

/** Read `: free text` after `at`, stopping at a top-level `[`. */
function readLabel(ctx: Ctx, toks: Token[], at: number): { label?: string; next: number } {
  const after = toks.slice(at + 1);
  if (!after.length) return { next: toks.length };
  let stop = after.length;
  for (let i = 0; i < after.length; i++) {
    if (after[i].kind === 'lbrack') { stop = i; break; }
    if (after[i].kind === 'lbrace') { stop = i; break; }
  }
  if (stop === 0) return { next: at + 1 };
  const run = after.slice(0, stop);
  const label = run.length === 1 && run[0].kind === 'string'
    ? run[0].value
    : stripQuotes(ctx.src.slice(run[0].start, run[run.length - 1].end).trim());
  return { label: label || undefined, next: at + 1 + stop };
}

function parseEdge(ctx: Ctx, toks: Token[]): EdgeStmt | null {
  const colon = topColon(toks);
  // the endpoint run ends at the label's colon or at the attribute list,
  // whichever comes first: `a > b [style: thin]` has no label at all
  const brack = topBracket(toks);
  const stop = [colon, brack].filter((k) => k >= 0).reduce((a, b) => Math.min(a, b), toks.length);
  const head = toks.slice(0, stop);
  const ends: EndRef[] = [];
  const ops: EdgeOp[] = [];
  let dashed = false;
  let i = 0;
  const first = readEnd(head, 0);
  if (!first) { err(ctx, toks[0], 'a connector must start with a shape name'); return null; }
  ends.push(first.end);
  i = first.next;
  while (i < head.length) {
    const t = head[i];
    if (t.kind !== 'op') { err(ctx, t, `expected a connector operator (> < <> - --), found “${t.raw}”`); return null; }
    const c = canonOp(t.raw);
    if (!c) { err(ctx, t, `unknown connector operator “${t.raw}”`); return null; }
    if (c.dashed) dashed = true;
    const nxt = readEnd(head, i + 1);
    if (!nxt) {
      err(ctx, head[i + 1] ?? t, 'a connector needs a shape on both sides');
      return null;
    }
    ops.push(c.op);
    ends.push(nxt.end);
    i = nxt.next;
  }
  let label: string | undefined;
  let attrs: Attr[] = [];
  if (colon >= 0) {
    const r = readLabel(ctx, toks, colon);
    label = r.label;
    if (toks[r.next]?.kind === 'lbrack') attrs = readAttrs(ctx.src, toks, r.next, ctx.diags).attrs;
  } else if (toks[i]?.kind === 'lbrack') {
    attrs = readAttrs(ctx.src, toks, i, ctx.diags).attrs;
  }
  if (dashed && !attrs.some((a) => a.key === 'dashed')) {
    attrs = [...attrs, { key: 'dashed', value: 'true', span: span(toks[0], toks[toks.length - 1]) }];
  }
  return {
    type: 'edge', ends, ops, ...(label ? { label } : {}), attrs,
    line: toks[0].line, span: span(toks[0], toks[toks.length - 1]),
  };
}

interface Block { stmts: Stmt[]; next: number }

function parseBlock(ctx: Ctx, lines: Line[], from: number, depth: number): Block {
  const stmts: Stmt[] = [];
  let i = from;

  while (i < lines.length) {
    const ln = lines[i];
    const toks = ln.tokens;

    if (!toks.length) {
      if (ln.comment) stmts.push({ type: 'comment', text: ln.comment.raw, line: ln.line });
      else stmts.push({ type: 'blank', line: ln.line });
      i++;
      continue;
    }

    if (toks[0].kind === 'rbrace') {
      if (depth === 0) {
        err(ctx, toks[0], 'stray “}” — nothing is open here');
        stmts.push({ type: 'error', raw: ctx.src.slice(toks[0].start, toks[toks.length - 1].end), line: ln.line });
        i++;
        continue;
      }
      return { stmts, next: i + 1 };
    }

    const stmt = parseStatement(ctx, lines, i, depth);
    stmts.push(...stmt.stmts);
    i = stmt.next;
  }
  return { stmts, next: i };
}

function parseStatement(ctx: Ctx, lines: Line[], at: number, depth: number): Block {
  const ln = lines[at];
  let toks = ln.tokens;
  const last = toks[toks.length - 1];
  const bad = (msg: string): Block => {
    err(ctx, toks[0], msg);
    return { stmts: [{ type: 'error', raw: ctx.src.slice(toks[0].start, last.end), line: ln.line }], next: at + 1 };
  };

  // ── group container ────────────────────────────────────────────
  const head0 = toks[0].kind === 'ident' ? toks[0].value.toLowerCase() : '';
  const figContainer = !!ctx.fig && Object.prototype.hasOwnProperty.call(FIGURE_CONTAINERS, head0)
    && toks.some((t) => t.kind === 'lbrace');
  if ((head0 === 'group' || figContainer) && toks.length > 1) {
    let i = 1;
    let id = '';
    let raw = '';
    let label: string | undefined;
    if (toks[i]?.kind === 'ident') { id = toks[i].value; raw = toks[i].raw; i++; }
    if (toks[i]?.kind === 'string') {
      label = toks[i].value;
      if (!id) { id = slugify(label); raw = label; }
      i++;
    }
    if (!id) { id = `${head0}_${ln.line}`; raw = id; }
    let attrs: Attr[] = [];
    if (toks[i]?.kind === 'lbrack') { const r = readAttrs(ctx.src, toks, i, ctx.diags); attrs = r.attrs; i = r.next; }
    if (toks[i]?.kind !== 'lbrace') {
      ctx.diags.push({ line: ln.line, col: toks[0].col, message: 'a group must open a “{ … }” block', severity: 'error' });
      return { stmts: [{ type: 'error', raw: ctx.src.slice(toks[0].start, last.end), line: ln.line }], next: at + 1 };
    }
    warnInlineBlock(ctx, toks, i);
    const inner = parseBlock(ctx, lines, at + 1, depth + 1);
    const endLine = inner.next <= lines.length ? (lines[inner.next - 1]?.line ?? ln.line) : ln.line;
    if (inner.next > lines.length || !closedAt(lines, inner.next - 1)) {
      ctx.diags.push({ line: ln.line, col: toks[0].col, message: 'this group is never closed with “}”', severity: 'error' });
    }
    if (figContainer) {
      attrs = [{ key: 'container', value: FIGURE_CONTAINERS[head0], span: span(toks[0], toks[0]) },
        // the word itself, not just the family it belongs to: `phases`,
        // `keys` and `callouts` are all row containers but each has its own
        // column count, gap and packing
        { key: 'figword', value: head0, span: span(toks[0], toks[0]) },
        ...(head0 === 'plane' || head0 === 'lane'
          ? [{ key: 'shape', value: head0 === 'lane' ? 'lane' : 'plane', span: span(toks[0], toks[0]) }]
          : []),
        ...attrs];
    }
    const g: GroupStmt = {
      type: 'group', id, raw, ...(label ? { label } : {}), attrs,
      children: inner.stmts, line: ln.line, endLine, span: span(toks[0], last),
    };
    return { stmts: [g], next: inner.next };
  }

  const colon = topColon(toks);

  // ── directive: `key: value` with no connector operator ─────────
  if (depth === 0 && colon === 1 && toks[0].kind === 'ident' && !hasTopOp(toks, colon)
      && (DIRECTIVES as readonly string[]).includes(toks[0].value.toLowerCase())) {
    const value = toks.length > 2 ? ctx.src.slice(toks[2].start, last.end).trim() : '';
    const d: DirectiveStmt = {
      type: 'directive', key: toks[0].value.toLowerCase(), value: stripQuotes(value),
      line: ln.line, span: span(toks[0], last),
    };
    return { stmts: [d], next: at + 1 };
  }

  // ── connector ──────────────────────────────────────────────────
  if (hasTopOp(toks, colon)) {
    const e = parseEdge(ctx, toks);
    if (!e) return { stmts: [{ type: 'error', raw: ctx.src.slice(toks[0].start, last.end), line: ln.line }], next: at + 1 };
    return { stmts: [e], next: at + 1 };
  }

  // ── shape declaration ──────────────────────────────────────────
  if (toks[0].kind !== 'ident' && toks[0].kind !== 'string') {
    return bad(`unexpected “${toks[0].raw}” at the start of a line`);
  }
  // figure-mode leading keyword: `card sensors "Sensors & Interfaces" [ … ]`,
  // or a bare `chevron` on a line of its own
  let figWord = '';
  if (ctx.fig && toks[0].kind === 'ident'
      && Object.prototype.hasOwnProperty.call(FIGURE_WORDS, toks[0].value.toLowerCase())) {
    const w = toks[0].value.toLowerCase();
    const next = toks[1];
    if (next === undefined && FIGURE_BARE.has(w)) figWord = w;
    else if (next && (next.kind === 'ident' || next.kind === 'string')) figWord = w;
    else if (next && next.kind === 'lbrack' && FIGURE_BARE.has(w)) figWord = w;
  }
  if (figWord) {
    toks = toks.slice(1);
    if (!toks.length) {
      const n0: NodeStmt = {
        type: 'node', id: `${figWord}_${ln.line}`, raw: figWord,
        attrs: [{ key: 'fig', value: figWord, span: span(ln.tokens[0], ln.tokens[0]) }],
        line: ln.line, span: span(ln.tokens[0], last),
      };
      return { stmts: [n0], next: at + 1 };
    }
  }
  let i = 0;
  let id: string;
  let raw: string;
  let label: string | undefined;
  if (toks[0].kind === 'string') { label = toks[0].value; id = slugify(label); raw = label; i = 1; }
  else { id = toks[0].value; raw = toks[0].raw; i = 1; }
  if (toks[i]?.kind === 'string') { label = toks[i].value; i++; }
  let attrs: Attr[] = [];
  if (toks[i]?.kind === 'lbrack') { const r = readAttrs(ctx.src, toks, i, ctx.diags); attrs = r.attrs; i = r.next; }
  // `name: Label` on a shape line reads as the label
  if (toks[i]?.kind === 'colon') {
    const r = readLabel(ctx, toks, i);
    if (r.label !== undefined) label = r.label;
    i = r.next;
    if (toks[i]?.kind === 'lbrack') { const r2 = readAttrs(ctx.src, toks, i, ctx.diags); attrs = [...attrs, ...r2.attrs]; i = r2.next; }
  }

  let fields: Field[] | undefined;
  let next = at + 1;
  let endLine: number | undefined;
  if (toks[i]?.kind === 'lbrace') {
    warnInlineBlock(ctx, toks, i);
    // a figure table's block is tabular text, not a record: `A | B | C` per
    // line, read verbatim so punctuation and spacing survive
    const body = RAW_BLOCK_WORDS.has(figWord)
      ? readRawLines(ctx, lines, at + 1)
      : readFields(ctx, lines, at + 1);
    fields = body.fields;
    next = body.next;
    endLine = lines[Math.min(next, lines.length) - 1]?.line ?? ln.line;
    if (!body.closed) {
      ctx.diags.push({ line: ln.line, col: toks[0].col, message: 'this record block is never closed with “}”', severity: 'error' });
    }
  } else if (i < toks.length) {
    ctx.diags.push({
      line: toks[i].line, col: toks[i].col,
      message: `unexpected “${toks[i].raw}” after the shape name — did you mean a connector (a > b) or an attribute list?`,
      severity: 'error',
    });
  }

  if (figWord) {
    attrs = [{ key: 'fig', value: figWord, span: span(toks[0], toks[0]) }, ...attrs];
  }
  const n: NodeStmt = {
    type: 'node', id, raw, ...(label ? { label } : {}), attrs,
    ...(fields ? { fields } : {}),
    line: ln.line, ...(endLine !== undefined ? { endLine } : {}), span: span(toks[0], last),
  };
  return { stmts: [n], next };
}

/**
 * Blocks are line-oriented: `{` opens at the end of a line and `}` closes on a
 * line of its own. Saying so beats silently mis-reading `users { pk id }`.
 */
function warnInlineBlock(ctx: Ctx, toks: Token[], braceIndex: number): void {
  if (braceIndex + 1 >= toks.length) return;
  const t = toks[braceIndex + 1];
  ctx.diags.push({
    line: t.line, col: t.col,
    message: 'a “{ … }” block must open at the end of its line — put the contents on the lines below',
    severity: 'error',
  });
}

/** Figure words whose `{ … }` block is free text, one row per line. */
const RAW_BLOCK_WORDS = new Set(['table']);

/** Read a `{ … }` block as raw lines, untouched by the field parser. */
function readRawLines(ctx: Ctx, lines: Line[], from: number): { fields: Field[]; next: number; closed: boolean } {
  const fields: Field[] = [];
  let i = from;
  while (i < lines.length) {
    const ln = lines[i];
    if (ln.tokens[0]?.kind === 'rbrace') return { fields, next: i + 1, closed: true };
    if (ln.tokens.length) {
      const text = ctx.src.slice(ln.tokens[0].start, ln.tokens[ln.tokens.length - 1].end).trim();
      if (text) fields.push({ marker: null, name: text, type: null, line: ln.line, raw: text });
    }
    i++;
  }
  return { fields, next: i, closed: false };
}

const closedAt = (lines: Line[], idx: number): boolean =>
  !!lines[idx] && lines[idx].tokens[0]?.kind === 'rbrace';

function readFields(ctx: Ctx, lines: Line[], from: number): { fields: Field[]; next: number; closed: boolean } {
  const fields: Field[] = [];
  let i = from;
  while (i < lines.length) {
    const ln = lines[i];
    if (ln.tokens[0]?.kind === 'rbrace') return { fields, next: i + 1, closed: true };
    if (!ln.tokens.length) { i++; continue; }
    const text = ctx.src.slice(ln.tokens[0].start, ln.tokens[ln.tokens.length - 1].end);
    const f = parseField(text, ln.line);
    if (f) fields.push(f);
    i++;
  }
  return { fields, next: i, closed: false };
}

// ───────────────────────────────────────────── entry point
/** Parse DSL source. Never throws — problems come back as diagnostics. */
export function parse(src: string): DslProgram {
  const text = String(src ?? '');
  const ctx: Ctx = { src: text, diags: [], fig: FIGURE_MODE_RE.test(text) };
  const lines = toLines(lex(text));
  const { stmts } = parseBlock(ctx, lines, 0, 0);

  const directives = stmts.filter((s): s is DirectiveStmt => s.type === 'directive');
  let mode: DslMode = 'flowchart';
  let title: string | undefined;
  for (const d of directives) {
    if (d.key === 'mode') {
      // `mode: figure` is the friendly spelling of `dialect: figure`; the
      // underlying mode stays `flowchart`
      if (d.value.trim().toLowerCase() === 'figure') mode = 'flowchart';
      else if (isMode(d.value.toLowerCase())) mode = d.value.toLowerCase() as DslMode;
      else ctx.diags.push({ line: d.line, col: 1, message: `unknown mode “${d.value}” — use flowchart, sequence, erd, cloud or figure`, severity: 'warning' });
    }
    if (d.key === 'title') title = d.value;
  }
  // an ERD is obvious from the shape of the document even without the directive
  if (!directives.some((d) => d.key === 'mode')) mode = inferMode(stmts);
  if (ctx.fig) mode = 'flowchart';

  const prog: DslProgram = {
    mode, ...(title ? { title } : {}), directives, body: stmts, diagnostics: ctx.diags, source: text,
    ...(ctx.fig ? { dialect: 'figure' as const } : {}),
  };
  checkReferences(prog);
  return prog;
}

/** Guess the mode when the document does not declare one. */
function inferMode(stmts: Stmt[]): DslMode {
  let records = 0;
  let dotted = 0;
  let icons = 0;
  let groups = 0;
  const scan = (list: Stmt[]): void => {
    for (const s of list) {
      if (s.type === 'node') {
        if (s.fields?.length) records++;
        if (s.attrs.some((a) => a.key === 'icon')) icons++;
      } else if (s.type === 'group') { groups++; scan(s.children); }
      else if (s.type === 'edge') { if (s.ends.some((e) => e.field)) dotted++; }
    }
  };
  scan(stmts);
  if (records >= 2 || dotted >= 1) return 'erd';
  if (icons >= 2 || (groups >= 1 && icons >= 1)) return 'cloud';
  return 'flowchart';
}

/** Warn about connectors that reference a shape nobody declared. */
function checkReferences(prog: DslProgram): void {
  const declared = new Set<string>();
  const collect = (list: Stmt[]): void => {
    for (const s of list) {
      if (s.type === 'node') declared.add(s.id);
      else if (s.type === 'group') { declared.add(s.id); collect(s.children); }
    }
  };
  collect(prog.body);
  const walk = (list: Stmt[]): void => {
    for (const s of list) {
      if (s.type === 'group') { walk(s.children); continue; }
      if (s.type !== 'edge') continue;
      for (const e of s.ends) {
        if (!declared.has(e.id)) {
          prog.diagnostics.push({
            line: s.line, col: 1,
            message: `“${e.raw}” is not declared — it will be created as a plain shape`,
            severity: 'warning',
          });
          declared.add(e.id);
        }
      }
    }
  };
  walk(prog.body);
}
