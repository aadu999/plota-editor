/**
 * Lucidchart clipboard import.
 *
 * Lucid writes `text/html` to the clipboard: a `<meta charset>`-prefixed
 * wrapper element whose attribute (`data-lucid-content`, `data-lucid-clipboard`
 * or a vendor-prefixed cousin) carries a serialized document. The payload is
 * sometimes plain JSON, sometimes URI-encoded, sometimes base64.
 *
 * Rather than depending on one attribute name we scan every attribute (and any
 * embedded JSON island) for a value that *decodes to* an object containing a
 * `Blocks` / `Lines` / `Shapes` collection. Anything we cannot classify becomes
 * a `process` rectangle — an unknown shape must never throw away the paste.
 */
import type { DEdge, DNode, ID, ShapeKind } from '../engine/types.ts';
import { decodeEntities, htmlToLines } from './xmlLite.ts';
import { base64ToBytes } from './inflateRaw.ts';
import { emptyDiagram, fitDiagram } from './importedDiagram.ts';
import type { ImportedDiagram, ImportOutcome } from './importedDiagram.ts';

type Json = Record<string, unknown>;

/** Lucid block class → our ShapeKind. Unknown classes fall back to `process`. */
const CLASS_KIND: Record<string, ShapeKind> = {
  processblock: 'process', rectangleblock: 'rect', roundedrectangleblock: 'process',
  decisionblock: 'decision', diamondblock: 'decision',
  terminatorblock: 'start', terminationblock: 'start', startblock: 'start', endblock: 'end',
  datablock: 'data', ioblock: 'data', inputoutputblock: 'data', parallelogramblock: 'data',
  documentblock: 'document', multidocumentblock: 'document',
  databaseblock: 'store', storeddatablock: 'store', cylinderblock: 'store', internalstorageblock: 'store',
  noteblock: 'note', stickynoteblock: 'note', commentblock: 'note',
  circleblock: 'ellipse', ellipseblock: 'ellipse', ovalblock: 'ellipse',
  hexagonblock: 'gate', preparationblock: 'gate',
  cloudblock: 'cloud', userblock: 'person', actorblock: 'person', personblock: 'person',
  textblock: 'text', titleblock: 'text',
  containerblock: 'group', swimlaneblock: 'lane', poolblock: 'lane',
  imageblock: 'image', iconblock: 'icon', triangleblock: 'triangle',
  umlclassblock: 'umlClass', entityblock: 'erdEntity', usecaseblock: 'umlUseCase',
};

const asObject = (value: unknown): Json | null =>
  (value && typeof value === 'object' && !Array.isArray(value)) ? value as Json : null;

const num = (value: unknown, fallback: number): number => {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? n : fallback;
};

/** Case-insensitive key lookup — Lucid has shipped both `Text` and `text`. */
function pick(obj: Json | null, ...keys: string[]): unknown {
  if (!obj) return undefined;
  for (const key of keys) {
    if (obj[key] !== undefined) return obj[key];
    const lower = key.toLowerCase();
    for (const actual of Object.keys(obj)) {
      if (actual.toLowerCase() === lower) return obj[actual];
    }
  }
  return undefined;
}

/** Lucid text can be a string, `{Value}`, `{Text}` or an array of text areas. */
function textOf(value: unknown): string {
  if (typeof value === 'string') return htmlToLines(value).join(' ');
  if (Array.isArray(value)) return value.map(textOf).filter(Boolean).join(' ');
  const obj = asObject(value);
  if (!obj) return '';
  const inner = pick(obj, 'Value', 'Text', 'text', 'PlainText', 'Label', 'v');
  return inner === undefined ? '' : textOf(inner);
}

const hasDiagramShape = (obj: Json): boolean =>
  ['Blocks', 'Lines', 'Shapes', 'blocks', 'lines', 'shapes'].some((k) => obj[k] !== undefined);

function tryJson(candidate: string): Json | null {
  const value = candidate.trim();
  if (!value || (value[0] !== '{' && value[0] !== '[')) return null;
  try {
    const parsed = JSON.parse(value) as unknown;
    const obj = asObject(parsed);
    if (obj && hasDiagramShape(obj)) return obj;
    if (obj) {
      // one level of nesting: {"data":{"Blocks":…}} / {"Page":{…}}
      for (const inner of Object.values(obj)) {
        const nested = asObject(inner);
        if (nested && hasDiagramShape(nested)) return nested;
      }
    }
    if (Array.isArray(parsed)) {
      for (const inner of parsed) {
        const nested = asObject(inner);
        if (nested && hasDiagramShape(nested)) return nested;
      }
    }
  } catch { /* not JSON */ }
  return null;
}

/** Try a candidate string raw, URI-decoded and base64-decoded. */
function decodeCandidate(raw: string): Json | null {
  const seen = new Set<string>();
  const attempts: string[] = [];
  const add = (value: string): void => {
    if (value && value.length < 8_000_000 && !seen.has(value)) { seen.add(value); attempts.push(value); }
  };
  add(raw);
  add(decodeEntities(raw));
  for (const base of [...attempts]) {
    if (/%[0-9a-f]{2}/i.test(base)) {
      try { add(decodeURIComponent(base)); } catch { /* ignore */ }
    }
    if (base.length > 24 && /^[A-Za-z0-9+/=\s]+$/.test(base)) {
      try { add(new TextDecoder().decode(base64ToBytes(base))); } catch { /* ignore */ }
    }
  }
  for (const attempt of attempts) {
    const found = tryJson(attempt);
    if (found) return found;
  }
  return null;
}

const ATTR_RE = /([:\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const SCRIPT_RE = /<script[^>]*>([\s\S]*?)<\/script>/gi;

/** Find the structured Lucid payload inside a `text/html` clipboard flavour. */
export function findLucidPayload(html: string): Json | null {
  if (typeof html !== 'string' || !html) return null;
  const candidates: string[] = [];
  let m: RegExpExecArray | null;
  ATTR_RE.lastIndex = 0;
  while ((m = ATTR_RE.exec(html))) {
    const value = m[2] ?? m[3] ?? '';
    if (value.length > 20) candidates.push(value);
  }
  SCRIPT_RE.lastIndex = 0;
  while ((m = SCRIPT_RE.exec(html))) candidates.push(m[1]);
  candidates.push(html.replace(/^[\s\S]*?<[^>]+>/, '').replace(/<[^>]*>/g, ''));
  candidates.push(html);
  // longest first: the real payload dwarfs styling attributes
  candidates.sort((a, b) => b.length - a.length);
  for (const candidate of candidates) {
    const found = decodeCandidate(candidate);
    if (found) return found;
  }
  return null;
}

const collection = (value: unknown): Json[] => {
  if (Array.isArray(value)) return value.map(asObject).filter(Boolean) as Json[];
  const obj = asObject(value);
  if (!obj) return [];
  return Object.entries(obj).map(([key, entry]) => {
    const item = asObject(entry);
    return item ? { Id: item.Id ?? item.id ?? key, ...item } : null;
  }).filter(Boolean) as Json[];
};

function boxOf(block: Json): { x: number; y: number; w: number; h: number } {
  const box = asObject(pick(block, 'BoundingBox', 'boundingBox', 'Bounds', 'bounds')) ?? block;
  return {
    x: num(pick(box, 'x', 'X', 'left'), 0),
    y: num(pick(box, 'y', 'Y', 'top'), 0),
    w: Math.max(8, num(pick(box, 'w', 'W', 'width', 'Width'), 160)),
    h: Math.max(8, num(pick(box, 'h', 'H', 'height', 'Height'), 80)),
  };
}

const classKind = (raw: unknown): ShapeKind => {
  const name = String(raw ?? '').toLowerCase().replace(/[^a-z]/g, '');
  if (CLASS_KIND[name]) return CLASS_KIND[name];
  for (const [key, kind] of Object.entries(CLASS_KIND)) {
    const stem = key.replace(/block$/, '');
    if (stem.length > 3 && name.includes(stem)) return kind;
  }
  return 'process';
};

const hexColour = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const v = value.trim();
  if (/^#[0-9a-f]{3,8}$/i.test(v)) return v;
  if (/^[0-9a-f]{6}$/i.test(v)) return `#${v}`;
  return undefined;
};

/** Structured Lucid payload → diagram. */
export function lucidPayloadToDiagram(payload: Json, title = 'Lucidchart paste'): ImportOutcome {
  const diagram: ImportedDiagram = emptyDiagram(title);
  const warnings: string[] = [];
  const blocks = [
    ...collection(pick(payload, 'Blocks', 'blocks')),
    ...collection(pick(payload, 'Shapes', 'shapes')),
  ];
  const lines = collection(pick(payload, 'Lines', 'lines'));
  if (!blocks.length && !lines.length) return { ok: false, error: 'Lucid payload had no blocks or lines' };

  let counter = 0;
  const ids = new Set<ID>();
  for (const block of blocks) {
    const id: ID = String(pick(block, 'Id', 'id') ?? `lucid_${counter += 1}`);
    if (ids.has(id)) continue;
    const box = boxOf(block);
    const cls = pick(block, 'Class', 'class', 'Type', 'type');
    const kind = classKind(cls);
    if (String(cls ?? '') && classKind(cls) === 'process' && !/process|rect/i.test(String(cls))) {
      warnings.push(`unknown Lucid class “${String(cls)}” imported as a process box`);
    }
    const props = asObject(pick(block, 'Properties', 'properties')) ?? {};
    const label = textOf(pick(block, 'Text', 'text') ?? pick(props, 'Text', 'text', 'Label'));
    const node: DNode = {
      id, kind, layer: 'base', styleKey: kind,
      x: Math.round(box.x), y: Math.round(box.y),
      w: Math.round(box.w), h: Math.round(box.h),
    };
    if (label) node.text = label;
    const fill = hexColour(pick(props, 'FillColor', 'fillColor', 'Fill'));
    const stroke = hexColour(pick(props, 'LineColor', 'strokeColor', 'BorderColor'));
    const colour = hexColour(pick(props, 'TextColor', 'FontColor'));
    const style: DNode['style'] = {};
    if (fill) style.fill = fill;
    if (stroke) style.stroke = stroke;
    if (colour) style.color = colour;
    const fontSize = pick(props, 'FontSize', 'fontSize');
    if (fontSize !== undefined) style.fontSize = num(fontSize, 15);
    if (Object.keys(style).length) node.style = style;
    diagram.nodes[id] = node;
    diagram.order.push(id);
    ids.add(id);
  }

  for (const line of lines) {
    const id: ID = String(pick(line, 'Id', 'id') ?? `lucid_e${counter += 1}`);
    const ends = [pick(line, 'Endpoint1', 'endpoint1'), pick(line, 'Endpoint2', 'endpoint2')]
      .map((end) => asObject(end));
    const resolve = (end: Json | null, fallback: { x: number; y: number }): DEdge['from'] => {
      const block = end ? String(pick(end, 'Block', 'block', 'BlockId') ?? '') : '';
      if (block && ids.has(block)) return { node: block };
      const pos = asObject(pick(end ?? {}, 'Position', 'position')) ?? end;
      return { point: { x: num(pick(pos, 'x', 'X'), fallback.x), y: num(pick(pos, 'y', 'Y'), fallback.y) } };
    };
    const from = resolve(ends[0], { x: 0, y: 0 });
    const to = resolve(ends[1], { x: 160, y: 0 });
    const props = asObject(pick(line, 'Properties', 'properties')) ?? {};
    const label = textOf(pick(line, 'Text', 'text') ?? pick(props, 'Text', 'text'));
    const edge: DEdge = {
      id, from, to, layer: 'base',
      routing: /straight/i.test(String(pick(props, 'Shape', 'LineShape') ?? '')) ? 'straight' : 'orthogonal',
    };
    if (label) edge.label = label;
    const stroke = hexColour(pick(props, 'LineColor', 'StrokeColor'));
    if (stroke) edge.style = { stroke };
    diagram.edges[id] = edge;
  }

  diagram.warnings = warnings;
  return { ok: true, diagram: fitDiagram(diagram) };
}

/** `text/html` clipboard flavour → diagram. */
export function lucidHtmlToDiagram(html: string, title = 'Lucidchart paste'): ImportOutcome {
  const payload = findLucidPayload(html);
  if (!payload) return { ok: false, error: 'no Lucidchart payload found' };
  return lucidPayloadToDiagram(payload, title);
}

/** Cheap sniff used before the (more expensive) full decode. */
export const looksLikeLucid = (html: string): boolean =>
  typeof html === 'string' && /lucid/i.test(html) && /data-[\w-]*lucid|lucidchart|lucid\.app/i.test(html);
