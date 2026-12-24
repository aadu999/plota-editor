/**
 * A dependency-free, tolerant XML reader.
 *
 * `DOMParser` is not available under `node --test`, and the clipboard payloads
 * we have to read (mxGraphModel, mxfile) are small and machine-generated, so a
 * ~90-line scanner is enough and keeps the importers pure/node-testable.
 */

export interface XmlNode {
  tag: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  /** concatenated text content of this element (direct text nodes only) */
  text: string;
}

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
};

/** Decode the XML/HTML entities that actually turn up in clipboard payloads. */
export function decodeEntities(value: string): string {
  return value.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X'
        ? parseInt(body.slice(2), 16)
        : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[body.toLowerCase()] ?? whole;
  });
}

const ATTR_RE = /([:\w.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;

function parseAttrs(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  let m: RegExpExecArray | null;
  ATTR_RE.lastIndex = 0;
  while ((m = ATTR_RE.exec(raw))) attrs[m[1]] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '');
  return attrs;
}

const TAG_RE = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<!(?:DOCTYPE)[^>]*>|<\/\s*([:\w.-]+)\s*>|<([:\w.-]+)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/gi;

/** Parse `xml` into a tree. Never throws; unclosed tags are tolerated. */
export function parseXml(xml: string): XmlNode {
  const root: XmlNode = { tag: '#root', attrs: {}, children: [], text: '' };
  const stack: XmlNode[] = [root];
  let last = 0;
  let m: RegExpExecArray | null;
  TAG_RE.lastIndex = 0;
  while ((m = TAG_RE.exec(xml))) {
    const top = stack[stack.length - 1];
    const between = xml.slice(last, m.index);
    if (between.trim()) top.text += decodeEntities(between);
    last = TAG_RE.lastIndex;
    if (m[1] !== undefined) { top.text += m[1]; continue; }      // CDATA
    if (m[2]) {                                                   // close tag
      const tag = m[2].toLowerCase();
      for (let i = stack.length - 1; i > 0; i -= 1) {
        if (stack[i].tag === tag) { stack.length = i; break; }
      }
      continue;
    }
    if (m[3]) {                                                   // open tag
      const node: XmlNode = {
        tag: m[3].toLowerCase(), attrs: parseAttrs(m[4] ?? ''), children: [], text: '',
      };
      top.children.push(node);
      if (!m[5]) stack.push(node);
    }
  }
  const tail = xml.slice(last);
  if (tail.trim()) stack[stack.length - 1].text += decodeEntities(tail);
  return root;
}

/** Depth-first search for every element with `tag`. */
export function findAll(node: XmlNode, tag: string): XmlNode[] {
  const want = tag.toLowerCase();
  const out: XmlNode[] = [];
  const walk = (n: XmlNode): void => {
    for (const child of n.children) {
      if (child.tag === want) out.push(child);
      walk(child);
    }
  };
  walk(node);
  return out;
}

/** First element with `tag`, or undefined. */
export const findFirst = (node: XmlNode, tag: string): XmlNode | undefined => findAll(node, tag)[0];

/** Strip HTML markup out of a draw.io/Lucid label, keeping line breaks. */
export function htmlToLines(value: string): string[] {
  if (!value) return [];
  return decodeEntities(
    value
      .replace(/<\s*br\s*\/?\s*>/gi, '\n')
      .replace(/<\s*\/\s*(?:div|p|li|tr|h[1-6])\s*>/gi, '\n')
      .replace(/<[^>]*>/g, ''),
  )
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line.length > 0);
}
