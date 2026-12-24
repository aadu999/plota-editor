/**
 * Syntax highlighting for the code pane.
 *
 * The overlay has to line up with the textarea underneath it character for
 * character, so this walks the *same* token stream the parser uses and copies
 * every gap between tokens through verbatim. Nothing is dropped, nothing is
 * reflowed — the output is the input with `<span>`s around it.
 */
import { lex } from './lex.ts';
import { DIRECTIVES } from './parse.ts';

const escape = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const DIRECTIVE_SET = new Set<string>(DIRECTIVES as readonly string[]);

/** Class name for each token, given a little context. */
function classOf(
  kind: string, value: string,
  ctx: { atLineStart: boolean; inAttrs: boolean; nextIsColon: boolean; afterGroup: boolean },
): string {
  switch (kind) {
    case 'comment': return 'dsl-com';
    case 'string': return 'dsl-str';
    case 'number': return 'dsl-num';
    case 'op': return 'dsl-op';
    case 'lbrace': case 'rbrace': case 'lbrack': case 'rbrack':
    case 'comma': case 'dot': case 'colon': case 'eq': case 'star':
      return 'dsl-punct';
    case 'ident':
      if (ctx.atLineStart && value.toLowerCase() === 'group') return 'dsl-kw';
      if (ctx.atLineStart && ctx.nextIsColon && DIRECTIVE_SET.has(value.toLowerCase())) return 'dsl-key';
      if (ctx.inAttrs) return ctx.nextIsColon ? 'dsl-attr' : 'dsl-val';
      if (ctx.afterGroup) return 'dsl-id';
      return 'dsl-id';
    default: return 'dsl-bad';
  }
}

/**
 * Highlight source into HTML, one `<span class="dsl-line">` per line so error
 * lines can be banded. `errorLines` and `warnLines` are 1-based.
 */
export function highlight(src: string, errorLines: number[] = [], warnLines: number[] = []): string {
  const text = String(src ?? '');
  const tokens = lex(text);
  const errs = new Set(errorLines);
  const warns = new Set(warnLines);

  // build the marked-up text first, then split it into lines
  let out = '';
  let cursor = 0;
  let depth = 0;
  let atLineStart = true;
  let afterGroup = false;

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.kind === 'eof') break;
    if (t.start > cursor) out += escape(text.slice(cursor, t.start));
    cursor = t.end;
    if (t.kind === 'newline') {
      out += '\n';
      atLineStart = true;
      afterGroup = false;
      depth = 0;
      continue;
    }
    if (t.kind === 'lbrack') depth++;
    const next = tokens[i + 1];
    const cls = classOf(t.kind, t.value, {
      atLineStart,
      inAttrs: depth > 0,
      nextIsColon: next?.kind === 'colon',
      afterGroup,
    });
    if (t.kind === 'rbrack') depth = Math.max(0, depth - 1);
    out += `<span class="${cls}">${escape(t.raw)}</span>`;
    if (t.kind === 'ident' && atLineStart && t.value.toLowerCase() === 'group') afterGroup = true;
    atLineStart = false;
  }
  if (cursor < text.length) out += escape(text.slice(cursor));

  // each line is its own block element, so they are NOT joined with a newline:
  // a literal newline inside the <pre> would add a second line break and the
  // overlay would drift out of step with the textarea underneath it
  return out.split('\n').map((line, i) => {
    const n = i + 1;
    const cls = errs.has(n) ? 'dsl-line dsl-line-err' : warns.has(n) ? 'dsl-line dsl-line-warn' : 'dsl-line';
    // a zero-width space keeps empty lines the right height
    return `<span class="${cls}">${line || '​'}</span>`;
  }).join('');
}

/** `1\n2\n3…` for the gutter. */
export const gutter = (src: string): number[] =>
  Array.from({ length: String(src ?? '').split('\n').length }, (_, i) => i + 1);
