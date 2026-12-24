/**
 * A deliberately small YAML reader — enough for docker-compose files,
 * Kubernetes manifests and OpenAPI documents, and nothing more.
 *
 * Supported: nested block maps and sequences by indentation, `---` document
 * separators, `#` comments, quoted and bare scalars, inline flow collections
 * (`[a, b]`, `{a: b}`), and block scalars (`|`, `>`) collapsed to a string.
 *
 * Not supported: anchors, aliases, tags, multi-key merges, complex keys. A
 * file that needs those is out of scope for the deterministic importer and
 * falls through to the model. Never throws — an unreadable line is skipped.
 */

export type YamlValue = string | number | boolean | null | YamlValue[] | { [k: string]: YamlValue };

interface Line { indent: number; text: string; raw: string }

const stripComment = (s: string): string => {
  let out = '';
  let quote: string | null = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      out += c;
      if (c === quote && s[i - 1] !== '\\') quote = null;
      continue;
    }
    if (c === '"' || c === "'") { quote = c; out += c; continue; }
    if (c === '#' && (i === 0 || /\s/.test(s[i - 1]))) break;
    out += c;
  }
  return out.trimEnd();
};

function toLines(src: string): Line[] {
  const out: Line[] = [];
  for (const raw of src.replace(/\r/g, '').split('\n')) {
    const noComment = stripComment(raw);
    if (!noComment.trim()) continue;
    const indent = (/^[ ]*/.exec(noComment)?.[0] ?? '').length;
    out.push({ indent, text: noComment.trim(), raw });
  }
  return out;
}

export function parseScalar(raw: string): YamlValue {
  const s = raw.trim();
  if (s === '' || s === '~' || s === 'null') return null;
  if (s === 'true' || s === 'True' || s === 'yes') return true;
  if (s === 'false' || s === 'False' || s === 'no') return false;
  if (/^-?\d+$/.test(s)) return Number(s);
  if (/^-?\d*\.\d+$/.test(s)) return Number(s);
  if ((s.startsWith('"') && s.endsWith('"') && s.length > 1)
    || (s.startsWith("'") && s.endsWith("'") && s.length > 1)) {
    return s.slice(1, -1).replace(/\\"/g, '"');
  }
  if (s.startsWith('[') && s.endsWith(']')) return splitFlow(s.slice(1, -1)).map(parseScalar);
  if (s.startsWith('{') && s.endsWith('}')) {
    const obj: Record<string, YamlValue> = {};
    for (const part of splitFlow(s.slice(1, -1))) {
      const at = part.indexOf(':');
      if (at < 0) continue;
      obj[unkey(part.slice(0, at))] = parseScalar(part.slice(at + 1));
    }
    return obj;
  }
  return s;
}

const unkey = (s: string): string => {
  const t = s.trim();
  return (t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))
    ? t.slice(1, -1) : t;
};

/** Split on top-level commas, respecting quotes and nested brackets. */
function splitFlow(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let cur = '';
  for (const c of s) {
    if (quote) { cur += c; if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'") { quote = c; cur += c; continue; }
    if (c === '[' || c === '{') depth++;
    if (c === ']' || c === '}') depth--;
    if (c === ',' && depth === 0) { out.push(cur); cur = ''; continue; }
    cur += c;
  }
  if (cur.trim()) out.push(cur);
  return out.map((x) => x.trim()).filter(Boolean);
}

/** Split a `key: value` line, ignoring colons inside quotes and flow scalars. */
function splitKey(text: string): { key: string; rest: string } | null {
  let quote: string | null = null;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) { if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === '[' || c === '{') depth++;
    if (c === ']' || c === '}') depth--;
    if (c === ':' && depth === 0 && (i + 1 >= text.length || /[\s]/.test(text[i + 1]))) {
      return { key: unkey(text.slice(0, i)), rest: text.slice(i + 1).trim() };
    }
  }
  return null;
}

function build(lines: Line[], at: number, indent: number): { value: YamlValue; next: number } {
  if (at >= lines.length) return { value: null, next: at };
  const first = lines[at];
  if (first.text.startsWith('- ') || first.text === '-') {
    const arr: YamlValue[] = [];
    let i = at;
    while (i < lines.length && lines[i].indent === indent && (lines[i].text.startsWith('- ') || lines[i].text === '-')) {
      const rest = lines[i].text.replace(/^-\s*/, '');
      if (!rest) {
        const sub = build(lines, i + 1, lines[i + 1]?.indent ?? indent + 2);
        arr.push(sub.value);
        i = sub.next;
        continue;
      }
      const kv = splitKey(rest);
      if (kv) {
        // an inline map entry starts a map whose remaining keys are indented
        // to the position of the text after the dash
        const childIndent = indent + (lines[i].text.length - rest.length);
        const obj: Record<string, YamlValue> = {};
        i = readPair(lines, i, kv, obj, childIndent, rest);
        while (i < lines.length && lines[i].indent === childIndent && !lines[i].text.startsWith('- ')) {
          const kv2 = splitKey(lines[i].text);
          if (!kv2) { i++; continue; }
          i = readPair(lines, i, kv2, obj, childIndent);
        }
        arr.push(obj);
        continue;
      }
      arr.push(parseScalar(rest));
      i++;
    }
    return { value: arr, next: i };
  }

  const obj: Record<string, YamlValue> = {};
  let i = at;
  while (i < lines.length && lines[i].indent >= indent) {
    if (lines[i].indent > indent) { i++; continue; }
    if (lines[i].text.startsWith('- ')) break;
    const kv = splitKey(lines[i].text);
    if (!kv) { i++; continue; }
    i = readPair(lines, i, kv, obj, indent);
  }
  return { value: obj, next: i };
}

function readPair(
  lines: Line[], i: number, kv: { key: string; rest: string },
  obj: Record<string, YamlValue>, indent: number, inlineFrom?: string,
): number {
  void inlineFrom;
  if (kv.rest === '' || kv.rest === '|' || kv.rest === '>' || kv.rest === '|-' || kv.rest === '>-') {
    const next = lines[i + 1];
    if (!next || next.indent <= indent) { obj[kv.key] = kv.rest === '' ? null : ''; return i + 1; }
    if (kv.rest !== '') {
      // block scalar: swallow the indented run as one string
      let j = i + 1;
      const parts: string[] = [];
      while (j < lines.length && lines[j].indent > indent) { parts.push(lines[j].text); j++; }
      obj[kv.key] = parts.join('\n');
      return j;
    }
    const sub = build(lines, i + 1, next.indent);
    obj[kv.key] = sub.value;
    return sub.next;
  }
  obj[kv.key] = parseScalar(kv.rest);
  return i + 1;
}

/** Parse one YAML document. Returns `null` when there is nothing to read. */
export function parseYaml(src: string): YamlValue {
  const lines = toLines(src).filter((l) => l.text !== '---' && l.text !== '...');
  if (!lines.length) return null;
  const base = Math.min(...lines.map((l) => l.indent));
  return build(lines, 0, base).value;
}

/** Split a multi-document stream on `---` and parse each part. */
export function parseYamlAll(src: string): YamlValue[] {
  return src.replace(/\r/g, '').split(/^---\s*$/m)
    .map((part) => parseYaml(part))
    .filter((v) => v !== null && !(typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0));
}

/** JSON first (OpenAPI is often JSON), YAML second. */
export function parseJsonOrYaml(src: string): YamlValue {
  const t = src.trim();
  if (t.startsWith('{') || t.startsWith('[')) {
    try { return JSON.parse(t) as YamlValue; } catch { /* fall through to YAML */ }
  }
  return parseYaml(src);
}

export const isMap = (v: YamlValue): v is Record<string, YamlValue> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
