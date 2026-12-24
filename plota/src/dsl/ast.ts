/** AST + diagnostics for the diagram DSL. Pure types plus tiny helpers. */
import type { DslDialect, DslMode } from './vocab.ts';

export interface Pos { line: number; col: number }
export interface Span { start: Pos; end: Pos }

export interface Attr {
  key: string;
  /** `true` for a bare flag such as `[dashed]` */
  value: string;
  span: Span;
}

/** One line inside a record body — an ERD attribute or a class member. */
export interface Field {
  /** key marker: PK / FK / PFK / UQ / NN / IX, or null */
  marker: string | null;
  name: string;
  type: string | null;
  line: number;
  /** the line exactly as the author wrote it (without indentation) */
  raw: string;
}

export interface NodeStmt {
  type: 'node';
  /** normalised identifier used for cross-references */
  id: string;
  /** identifier exactly as written (quoted labels get a slug id) */
  raw: string;
  label?: string;
  attrs: Attr[];
  /** present when the declaration carried a `{ … }` record body */
  fields?: Field[];
  line: number;
  /** last line of the record block, when the declaration had one */
  endLine?: number;
  span: Span;
}

export interface GroupStmt {
  type: 'group';
  id: string;
  raw: string;
  label?: string;
  attrs: Attr[];
  children: Stmt[];
  line: number;
  /** line of the closing brace, or the last child when unterminated */
  endLine: number;
  span: Span;
}

/** `>` `<` `<>` `-` `--` between two endpoints. */
export type EdgeOp = '>' | '<' | '<>' | '-' | '--';
export const EDGE_OPS: EdgeOp[] = ['>', '<', '<>', '-', '--'];

export interface EndRef {
  /** node identifier */
  id: string;
  /** field name after a dot, ERD only (`orders.user_id`) */
  field?: string;
  raw: string;
}

export interface EdgeStmt {
  type: 'edge';
  /** n+1 endpoints for n operators — chains are supported */
  ends: EndRef[];
  ops: EdgeOp[];
  label?: string;
  attrs: Attr[];
  line: number;
  span: Span;
}

export interface DirectiveStmt {
  type: 'directive';
  key: string;
  value: string;
  line: number;
  span: Span;
}

export interface CommentStmt { type: 'comment'; text: string; line: number }
export interface BlankStmt { type: 'blank'; line: number }
/** A line the parser could not read. Kept so the generator can echo it back. */
export interface ErrorStmt { type: 'error'; raw: string; line: number }

export type Stmt =
  | NodeStmt | GroupStmt | EdgeStmt | DirectiveStmt | CommentStmt | BlankStmt | ErrorStmt;

export interface Diagnostic {
  line: number;
  col: number;
  endCol?: number;
  message: string;
  severity: 'error' | 'warning';
}

export interface DslProgram {
  mode: DslMode;
  /** house vocabulary layered on the mode; `figure` is the A9 document dialect */
  dialect?: DslDialect;
  title?: string;
  /** every directive, in order, including the ones we understand */
  directives: DirectiveStmt[];
  body: Stmt[];
  diagnostics: Diagnostic[];
  /** the source it came from, so the generator can preserve it */
  source: string;
}

/** Walk every node/group statement, depth first, with its container id. */
export function walkNodes(
  body: Stmt[],
  visit: (s: NodeStmt | GroupStmt, parent?: GroupStmt) => void,
  parent?: GroupStmt,
): void {
  for (const s of body) {
    if (s.type === 'node') visit(s, parent);
    else if (s.type === 'group') { visit(s, parent); walkNodes(s.children, visit, s); }
  }
}

/** Every edge statement, depth first. */
export function walkEdges(body: Stmt[], visit: (e: EdgeStmt) => void): void {
  for (const s of body) {
    if (s.type === 'edge') visit(s);
    else if (s.type === 'group') walkEdges(s.children, visit);
  }
}

/** Case-preserving identifier slug for a quoted label. */
export function slugify(label: string): string {
  const s = label.trim().replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  if (!s) return 'n';
  return /^[0-9]/.test(s) ? `n_${s}` : s;
}

export const attrOf = (attrs: Attr[], key: string): string | undefined =>
  attrs.find((a) => a.key === key)?.value;
