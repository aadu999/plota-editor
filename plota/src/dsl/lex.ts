/**
 * Tokeniser for the diagram DSL.
 *
 * Straightforward hand-written scanner: it never throws, never gives up on a
 * line, and records a byte offset on every token so the parser can slice raw
 * text back out of the source (labels and attribute values are free text and
 * are far more pleasant read that way than re-assembled from tokens).
 */

export type TokKind =
  | 'ident' | 'string' | 'number' | 'op'
  | 'lbrace' | 'rbrace' | 'lbrack' | 'rbrack'
  | 'colon' | 'comma' | 'dot' | 'eq' | 'star'
  | 'comment' | 'newline' | 'unknown' | 'eof';

export interface Token {
  kind: TokKind;
  /** raw text as it appears in the source */
  raw: string;
  /** unescaped value for strings, raw otherwise */
  value: string;
  start: number;
  end: number;
  line: number;
  col: number;
}

/** Longest-match first — `<->` must beat `<-`, `--` must beat `-`. */
const OPERATORS = ['<->', '-->', '<--', '<>', '->', '<-', '--', '>', '<', '-'];

const isIdentStart = (c: string): boolean => /[A-Za-z_]/.test(c);
const isIdentPart = (c: string): boolean => /[A-Za-z0-9_]/.test(c);

/** Unescape a quoted string body: `\"` `\\` `\n` `\t`. */
export function unquote(body: string): string {
  return body.replace(/\\(["'\\nt])/g, (_m, c: string) =>
    c === 'n' ? '\n' : c === 't' ? '\t' : c);
}

export function lex(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  let line = 1;
  let lineStart = 0;
  const n = src.length;

  const push = (kind: TokKind, start: number, end: number, value?: string): void => {
    out.push({
      kind, raw: src.slice(start, end), value: value ?? src.slice(start, end),
      start, end, line, col: start - lineStart + 1,
    });
  };

  while (i < n) {
    const c = src[i];

    if (c === '\r') { i++; continue; }
    if (c === '\n') {
      push('newline', i, i + 1, '\n');
      i++; line++; lineStart = i;
      continue;
    }
    if (c === ' ' || c === '\t') { i++; continue; }

    // `#1F6FB2` is a colour literal, not a comment — nothing else in the
    // language starts with a hash followed by hex digits
    if (c === '#' && /^#[0-9a-fA-F]{3,8}(?![0-9a-zA-Z])/.test(src.slice(i, i + 10))) {
      const start = i;
      i++;
      while (i < n && /[0-9a-fA-F]/.test(src[i])) i++;
      push('number', start, i);
      continue;
    }

    // comments: `#` anywhere, `//` pair
    if (c === '#' || (c === '/' && src[i + 1] === '/')) {
      const start = i;
      while (i < n && src[i] !== '\n') i++;
      push('comment', start, i, src.slice(start, i));
      continue;
    }

    // strings
    if (c === '"' || c === "'") {
      const start = i;
      const quote = c;
      i++;
      let closed = false;
      while (i < n) {
        if (src[i] === '\\' && i + 1 < n && src[i + 1] !== '\n') { i += 2; continue; }
        if (src[i] === quote) { i++; closed = true; break; }
        if (src[i] === '\n') break;      // unterminated — stop at the newline
        i++;
      }
      const body = src.slice(start + 1, closed ? i - 1 : i);
      push(closed ? 'string' : 'unknown', start, i, closed ? unquote(body) : src.slice(start, i));
      continue;
    }

    // numbers (only ever attribute values, but lexing them keeps errors clean)
    if (/[0-9]/.test(c)) {
      const start = i;
      while (i < n && /[0-9._]/.test(src[i])) i++;
      push('number', start, i);
      continue;
    }

    if (isIdentStart(c)) {
      const start = i;
      while (i < n && isIdentPart(src[i])) i++;
      push('ident', start, i);
      continue;
    }

    // operators, longest match first
    let matched = '';
    for (const op of OPERATORS) {
      if (src.startsWith(op, i)) { matched = op; break; }
    }
    if (matched) { push('op', i, i + matched.length); i += matched.length; continue; }

    const simple: Record<string, TokKind> = {
      '{': 'lbrace', '}': 'rbrace', '[': 'lbrack', ']': 'rbrack',
      ':': 'colon', ',': 'comma', '.': 'dot', '=': 'eq', '*': 'star',
    };
    const kind = simple[c];
    if (kind) { push(kind, i, i + 1); i++; continue; }

    push('unknown', i, i + 1);
    i++;
  }

  out.push({ kind: 'eof', raw: '', value: '', start: n, end: n, line, col: n - lineStart + 1 });
  return out;
}

/**
 * Canonical form of an operator token. `->` reads as `>`, `<->` as `<>`;
 * the double-dash forms carry the same direction but ask for a dashed line.
 */
export function canonOp(raw: string): { op: '>' | '<' | '<>' | '-' | '--'; dashed: boolean } | undefined {
  switch (raw) {
    case '>': case '->': return { op: '>', dashed: false };
    case '<': case '<-': return { op: '<', dashed: false };
    case '<>': case '<->': return { op: '<>', dashed: false };
    case '-->': return { op: '>', dashed: true };
    case '<--': return { op: '<', dashed: true };
    case '--': return { op: '--', dashed: true };
    case '-': return { op: '-', dashed: false };
    default: return undefined;
  }
}
