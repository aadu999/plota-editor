/**
 * Minimal JSON-with-comments editing for agent config files (VS Code's
 * mcp.json, opencode.jsonc, Gemini's settings.json and the rest are read as
 * JSONC by their agents). Edits are made in the text, so comments, key order,
 * indentation and every other server stay exactly as they were; only the
 * value being set is (re)written.
 *
 * Error messages give a line and column, never the file's text: these files
 * hold other servers' API keys.
 */

export class JsoncError extends Error {}

type Node =
  | { kind: 'object'; start: number; end: number; props: Prop[] }
  | { kind: 'array'; start: number; end: number; items: Node[] }
  | { kind: 'value'; start: number; end: number; value: unknown };
interface Prop { key: string; keyStart: number; value: Node }

function lineCol(text: string, at: number): string {
  const before = text.slice(0, at).split('\n');
  return `line ${before.length}, column ${before[before.length - 1].length + 1}`;
}

/** Parse JSONC (comments, trailing commas) into a tree that keeps every value's offsets. */
export function parseJsonc(text: string): Node | null {
  let i = 0;
  const fail = (what: string): never => { throw new JsoncError(`${what} at ${lineCol(text, Math.min(i, text.length))}`); };
  const ws = (): void => {
    for (;;) {
      const c = text[i];
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '﻿') i++;
      else if (c === '/' && text[i + 1] === '/') { while (i < text.length && text[i] !== '\n') i++; }
      else if (c === '/' && text[i + 1] === '*') {
        const e = text.indexOf('*/', i + 2);
        if (e < 0) fail('unclosed comment');
        i = e + 2;
      } else return;
    }
  };
  const str = (): string => {
    const s = i;
    i++;
    while (i < text.length && text[i] !== '"') { if (text[i] === '\\') i++; if (text[i] === '\n') fail('line break in a string'); i++; }
    if (text[i] !== '"') fail('unclosed string');
    i++;
    try { return JSON.parse(text.slice(s, i)) as string; } catch { i = s; return fail('bad string escape'); }
  };
  const value = (): Node => {
    ws();
    const start = i;
    const c = text[i];
    if (c === '{') {
      i++;
      const props: Prop[] = [];
      for (;;) {
        ws();
        if (text[i] === '}') { i++; return { kind: 'object', start, end: i, props }; }
        if (text[i] !== '"') fail('expected a "key" or }');
        const keyStart = i;
        const key = str();
        ws();
        if (text[i] !== ':') fail('expected :');
        i++;
        props.push({ key, keyStart, value: value() });
        ws();
        if (text[i] === ',') { i++; continue; }
        if (text[i] === '}') continue;
        fail('expected , or }');
      }
    }
    if (c === '[') {
      i++;
      const items: Node[] = [];
      for (;;) {
        ws();
        if (text[i] === ']') { i++; return { kind: 'array', start, end: i, items }; }
        items.push(value());
        ws();
        if (text[i] === ',') { i++; continue; }
        if (text[i] === ']') continue;
        fail('expected , or ]');
      }
    }
    if (c === '"') { const v = str(); return { kind: 'value', start, end: i, value: v }; }
    const m = /^(?:true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(i, i + 64));
    if (!m) return fail(i >= text.length ? 'unexpected end of file' : 'unexpected character');
    i += m[0].length;
    return { kind: 'value', start, end: i, value: JSON.parse(m[0]) };
  };
  ws();
  if (i >= text.length) return null;
  const root = value();
  ws();
  if (i < text.length) fail('unexpected text after the end');
  return root;
}

const plain = (n: Node): unknown =>
  n.kind === 'value' ? n.value
    : n.kind === 'array' ? n.items.map(plain)
      : Object.fromEntries(n.props.map((p) => [p.key, plain(p.value)]));

/** The file's value as plain JSON (comments dropped); `{}` for an empty file. */
export function readJsonc(text: string): unknown {
  const root = parseJsonc(text);
  return root ? plain(root) : {};
}

/** True when the text has a // or /* comment outside strings. */
export function hasJsonComments(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') { i++; while (i < text.length && text[i] !== '"') { if (text[i] === '\\') i++; i++; } }
    else if (c === '/' && (text[i + 1] === '/' || text[i + 1] === '*')) return true;
  }
  return false;
}

export const deepEqual = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === (b as unknown[]).length && a.every((x, k) => deepEqual(x, (b as unknown[])[k]));
  const ka = Object.keys(a as object), kb = Object.keys(b as object);
  return ka.length === kb.length && ka.every((k) => deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
};

const lineStart = (text: string, at: number): number => text.lastIndexOf('\n', at - 1) + 1;
const indentAt = (text: string, at: number): string => /^[ \t]*/.exec(text.slice(lineStart(text, at)))![0];
/** The file's indent unit: the first indented line's leading whitespace, else two spaces. */
const unitOf = (text: string): string => /\n([ \t]+)\S/.exec(text)?.[1] ?? '  ';
const eol = (text: string): string => (text.includes('\r\n') ? '\r\n' : '\n');

/** `value` as JSON, its lines after the first indented by `base`. */
const render = (value: unknown, base: string, unit: string, nl: string): string =>
  JSON.stringify(value, null, unit).split('\n').join(nl + base);

/**
 * Insert `entry` (already rendered, e.g. `"k": v`) as the last member of the
 * object/array `node`, keeping comments and a trailing comma where they are.
 */
function insertLast(text: string, node: Extract<Node, { kind: 'object' | 'array' }>, entry: (indent: string) => string): string {
  const unit = unitOf(text), nl = eol(text);
  const members = node.kind === 'object' ? node.props.map((p) => ({ start: p.keyStart, end: p.value.end })) : node.items;
  if (!members.length) {
    const outer = indentAt(text, node.start);
    const inner = outer + unit;
    // keep a comment that is all the object holds
    const body = text.slice(node.start + 1, node.end - 1).trimEnd();
    return text.slice(0, node.start + 1) + body + nl + inner + entry(inner) + nl + outer + text.slice(node.end - 1);
  }
  const last = members[members.length - 1];
  const indent = indentAt(text, members[0].start);
  // skip a trailing comma and a same-line // comment after the last member
  let at = last.end;
  const rest = /^[ \t]*(,)?[ \t]*(\/\/[^\n]*)?/.exec(text.slice(at))!;
  const hadComma = Boolean(rest[1]);
  at += rest[0].length;
  const head = hadComma ? text.slice(0, at) : text.slice(0, last.end) + ',' + text.slice(last.end, at);
  return head + nl + indent + entry(indent) + (hadComma ? ',' : '') + text.slice(at);
}

/** Set `path` (object keys) to `value`, creating the missing objects on the way. */
export function setJsoncPath(text: string, path: string[], value: unknown): string {
  const root = parseJsonc(text);
  const unit = unitOf(text), nl = eol(text);
  if (!root) return JSON.stringify(path.reduceRight<unknown>((v, k) => ({ [k]: v }), value), null, 2) + '\n';
  if (root.kind !== 'object') throw new JsoncError('the file is not a JSON object');
  let node: Node = root;
  for (let k = 0; k < path.length; k++) {
    if (node.kind !== 'object') throw new JsoncError(`"${path.slice(0, k).join('.')}" is not an object`);
    const prop: Prop | undefined = node.props.filter((p) => p.key === path[k]).pop();
    if (!prop) {
      const rest = path.slice(k + 1).reduceRight<unknown>((v, key) => ({ [key]: v }), value);
      return insertLast(text, node, (indent) => `${JSON.stringify(path[k])}: ${render(rest, indent, unit, nl)}`);
    }
    if (k === path.length - 1) {
      const indent = indentAt(text, prop.keyStart);
      return text.slice(0, prop.value.start) + render(value, indent, unit, nl) + text.slice(prop.value.end);
    }
    node = prop.value;
  }
  return text;
}

/** Replace the item of the array at `path` whose `id` equals `item.id`, or append it. */
export function upsertJsoncArrayItem(text: string, path: string[], item: Record<string, unknown>): string {
  const root = parseJsonc(text);
  let node: Node | undefined = root ?? undefined;
  for (const key of path) node = node?.kind === 'object' ? node.props.filter((p) => p.key === key).pop()?.value : undefined;
  if (!node) return setJsoncPath(text, path, [item]);
  if (node.kind !== 'array') throw new JsoncError(`"${path.join('.')}" is not an array`);
  const unit = unitOf(text), nl = eol(text);
  const hit = node.items.find((n) => n.kind === 'object' && n.props.some((p) => p.key === 'id' && p.value.kind === 'value' && p.value.value === item.id));
  if (hit) return text.slice(0, hit.start) + render(item, indentAt(text, hit.start), unit, nl) + text.slice(hit.end);
  return insertLast(text, node, (indent) => render(item, indent, unit, nl));
}
