/**
 * The XML reader the DrawingML converter uses.
 *
 * `io/xmlLite.ts` lower-cases tag names and drops whitespace-only text, which
 * is right for clipboard payloads and wrong for slides: `<a:t> </a:t>` is a
 * real space between two runs. This one keeps names as written, keeps every
 * text node, and never throws.
 */

export interface El {
  /** qualified name as written, e.g. `a:solidFill` */
  n: string;
  a: Record<string, string>;
  c: El[];
  /** concatenated text of the direct text nodes (whitespace kept) */
  t: string;
}

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decode(s: string): string {
  if (!s.includes('&')) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (whole, b: string) => {
    if (b[0] === '#') {
      const code = b[1] === 'x' || b[1] === 'X' ? parseInt(b.slice(2), 16) : parseInt(b.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : whole;
    }
    return ENT[b] ?? whole;
  });
}

const ATTR = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const TAG = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<![^>]*>|<\/\s*([^\s>]+)\s*>|<([^\s/>!?]+)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g;

/** Parse a document; the result is a synthetic `#doc` root. */
export function parse(xml: string): El {
  const root: El = { n: '#doc', a: {}, c: [], t: '' };
  const stack: El[] = [root];
  let last = 0;
  let m: RegExpExecArray | null;
  TAG.lastIndex = 0;
  while ((m = TAG.exec(xml))) {
    const top = stack[stack.length - 1];
    if (m.index > last) top.t += decode(xml.slice(last, m.index));
    last = TAG.lastIndex;
    if (m[1] !== undefined) { top.t += m[1]; continue; }
    if (m[2]) {
      for (let i = stack.length - 1; i > 0; i--) if (stack[i].n === m[2]) { stack.length = i; break; }
      continue;
    }
    if (m[3]) {
      const a: Record<string, string> = {};
      if (m[4]) {
        ATTR.lastIndex = 0;
        let am: RegExpExecArray | null;
        while ((am = ATTR.exec(m[4]))) a[am[1]] = decode(am[2] ?? am[3] ?? '');
      }
      const el: El = { n: m[3], a, c: [], t: '' };
      top.c.push(el);
      if (!m[5]) stack.push(el);
    }
  }
  return root;
}

/** The local part of a qualified name. */
export const local = (n: string): string => n.slice(n.indexOf(':') + 1);

/** First direct child named `n` (qualified, e.g. `a:xfrm`). */
export function kid(el: El | undefined, n: string): El | undefined {
  if (!el) return undefined;
  for (const c of el.c) if (c.n === n) return c;
  return undefined;
}

/** Every direct child named `n`. */
export function kids(el: El | undefined, n: string): El[] {
  return el ? el.c.filter((c) => c.n === n) : [];
}

/** A path of direct children: `path(sp, 'p:spPr', 'a:xfrm')`. */
export function path(el: El | undefined, ...names: string[]): El | undefined {
  let cur = el;
  for (const n of names) cur = kid(cur, n);
  return cur;
}

/** First descendant named `n`, depth first. */
export function find(el: El | undefined, n: string): El | undefined {
  if (!el) return undefined;
  for (const c of el.c) {
    if (c.n === n) return c;
    const d = find(c, n);
    if (d) return d;
  }
  return undefined;
}

/** Every descendant named `n`. */
export function findAll(el: El | undefined, n: string, out: El[] = []): El[] {
  if (!el) return out;
  for (const c of el.c) {
    if (c.n === n) out.push(c);
    findAll(c, n, out);
  }
  return out;
}

/** A numeric attribute, or `d` when it is missing or not a number. */
export function num(el: El | undefined, attr: string, d: number): number;
export function num(el: El | undefined, attr: string, d?: number): number | undefined;
export function num(el: El | undefined, attr: string, d?: number): number | undefined {
  const v = el?.a[attr];
  if (v === undefined || v === '') return d;
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

/** OOXML booleans: "1", "true", "on". */
export const bool = (v: string | undefined): boolean | undefined =>
  v === undefined ? undefined : v === '1' || v === 'true' || v === 'on';
