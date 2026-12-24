/**
 * Keep document strings that become SVG/HTML *attribute values* inert.
 *
 * Colours, fonts and chart options are written into markup as text all over
 * the renderers and exporters (`fill="${colour}"`, `font-family="${font}"`,
 * ECharts' own SVG writer). None of those values ever needs `"`, `<` or `>`,
 * but a document from a share link or a file could carry
 * `stroke: 'x"/><img src=x onerror=…>'` and break out of the attribute.
 *
 * So every visual string is neutralised once, where a document enters
 * (`normalizeDoc`, the store's loaders and edits, `docToSvg`): `"` becomes
 * `'` (font stacks keep working) and `<` `>` are dropped. Text the user
 * reads (labels, notes, titles, chart data) is not touched here: the
 * renderers escape it, and changing it would change what the reader sees.
 */
import type { Doc } from '../engine/types';

const BAD = /["<>]/;

/** `s` safe inside a double-quoted attribute and between tags. */
export const attrSafe = (s: string): string => (BAD.test(s) ? s.replace(/"/g, "'").replace(/[<>]/g, '') : s);

/** Escape for a double-quoted attribute (for sinks that must keep the text exactly). */
export const escAttr = (s: string): string =>
  String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Inside a style object these hold data, not visuals, and are checked elsewhere
// (`normalizeNodeImage` allows only safe image URIs).
const KEEP = new Set(['src']);

/** Chart fields the reader sees (escaped by the chart's SVG writer as text). */
const CHART_TEXT = new Set(['data', 'title', 'subtitle', 'unit', 'captions', 'label', 'at', 'toAt', 'series']);

type Visit = (v: string) => string | undefined;

/** Walk `v`, calling `fix` on each string; returns true when something was unsafe. */
function walk(v: unknown, fix: Visit | null, skip: Set<string>, depth = 0): boolean {
  if (!v || typeof v !== 'object' || depth > 16) return false;
  let found = false;
  const o = v as Record<string, unknown>;
  for (const k of Object.keys(o)) {
    if (skip.has(k)) continue;
    const x = o[k];
    if (typeof x === 'string') {
      if (BAD.test(x)) { found = true; if (fix) o[k] = fix(x); }
    } else if (x && typeof x === 'object') {
      if (walk(x, fix, KEEP, depth + 1)) found = true;
    }
  }
  return found;
}

/** Visit the visual parts of a document. `fix` null only reports. */
function visit(doc: Doc, fix: Visit | null): boolean {
  let found = false;
  const one = (v: unknown, skip = KEEP) => { if (walk(v, fix, skip)) found = true; };
  const d = doc as unknown as Record<string, unknown>;
  one(d.theme);
  const top = ['canvasBg', 'background', 'gridColor'];
  for (const k of top) {
    const x = d[k];
    if (typeof x === 'string' && BAD.test(x)) { found = true; if (fix) d[k] = fix(x); }
  }
  for (const n of Object.values(doc.nodes ?? {})) {
    const r = n as unknown as Record<string, unknown>;
    one(r.style);
    one(r.badgeStyle);
    if (r.chart && typeof r.chart === 'object') {
      const c = r.chart as Record<string, unknown>;
      // the raw ECharts override and the font go straight into attributes
      one(c.option, new Set());
      one(c, CHART_TEXT);
      // series colours sit next to series names
      if (c.data && typeof c.data === 'object') {
        const data = c.data as Record<string, unknown>;
        for (const s of Array.isArray(data.series) ? data.series : []) {
          const sr = s as Record<string, unknown>;
          if (sr && typeof sr.color === 'string' && BAD.test(sr.color)) { found = true; if (fix) sr.color = fix(sr.color); }
        }
      }
      for (const a of Array.isArray(c.annotations) ? c.annotations : []) {
        const ar = a as Record<string, unknown>;
        if (ar && typeof ar.color === 'string' && BAD.test(ar.color)) { found = true; if (fix) ar.color = fix(ar.color); }
      }
    }
  }
  for (const e of Object.values(doc.edges ?? {})) one((e as unknown as Record<string, unknown>).style);
  for (const c of Object.values((d.containers ?? {}) as Record<string, unknown>)) one((c as Record<string, unknown>)?.style);
  return found;
}

/** True when a visual string in `doc` could break out of an attribute. */
export const docNeedsScrub = (doc: Doc): boolean => visit(doc, null);

/** Neutralise the visual strings of `doc` in place (a plain object or an immer draft). */
export function scrubDocInPlace(doc: Doc): boolean {
  return visit(doc, attrSafe);
}

/** `doc` itself when it is safe, else a scrubbed copy (the input is never changed). */
export function scrubbedDoc(doc: Doc): Doc {
  if (!docNeedsScrub(doc)) return doc;
  const copy = structuredClone(doc);
  scrubDocInPlace(copy);
  return copy;
}

/** A chart node with its visual strings safe (a copy only when needed): `chartMarkup`'s guard. */
export function scrubbedChartNode<T extends { chart?: unknown; style?: unknown }>(n: T): T {
  const probe = { nodes: { n }, edges: {} } as unknown as Doc;
  if (!docNeedsScrub(probe)) return n;
  const copy = { ...n, chart: structuredClone(n.chart), style: structuredClone(n.style) };
  scrubDocInPlace({ nodes: { n: copy }, edges: {} } as unknown as Doc);
  return copy;
}
