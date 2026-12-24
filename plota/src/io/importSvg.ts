/**
 * SVG import.
 *
 * Round-trip: everything `docToSvg` writes carries a `<metadata id="plota-doc">`
 * block with the document JSON, plus `data-node-id` / `data-edge-id` hooks on
 * each group. When those are present we get the original Doc back exactly.
 *
 * Foreign SVG: rather than failing, the markup is wrapped in a single `image`
 * node so the user can keep working with it (and the ids we *can* see are
 * reported in `meta.svgIds`).
 */
import type { DNode, Doc, ID } from '../engine/types.ts';
import { THEME } from '../engine/theme.ts';
import { normalizeDoc } from './serialize.ts';

export interface SvgImportOk { ok: true; doc: Doc; source: 'roundtrip' | 'foreign'; warnings: string[] }
export interface SvgImportErr { ok: false; error: string }
export type SvgImportResult = SvgImportOk | SvgImportErr;

/**
 * `docToSvg` writes `plota-doc`; SVGs exported by earlier builds carry the
 * same block under another `<name>-doc` id. Accepting any of them keeps every
 * round-trippable export the user already has on disk round-trippable,
 * instead of importing it as flat artwork.
 */
const META_RE = /<metadata[^>]*id=["'][a-z]+-doc["'][^>]*>([\s\S]*?)<\/metadata>/i;
const CDATA_RE = /^\s*<!\[CDATA\[([\s\S]*)\]\]>\s*$/;

function unCdata(raw: string): string {
  const m = CDATA_RE.exec(raw);
  const body = m ? m[1] : raw;
  return body
    .replace(/]]]]><!\[CDATA\[>/g, ']]>')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function viewBoxOf(svg: string): { w: number; h: number } {
  const vb = /viewBox\s*=\s*["']\s*([-\d.]+)[,\s]+([-\d.]+)[,\s]+([-\d.]+)[,\s]+([-\d.]+)/i.exec(svg);
  if (vb) return { w: Math.abs(Number(vb[3])) || 1200, h: Math.abs(Number(vb[4])) || 800 };
  const w = /\bwidth\s*=\s*["']?([\d.]+)/i.exec(svg);
  const h = /\bheight\s*=\s*["']?([\d.]+)/i.exec(svg);
  return { w: w ? Number(w[1]) : 1200, h: h ? Number(h[1]) : 800 };
}

const collect = (svg: string, attr: string): string[] => {
  const re = new RegExp(`${attr}\\s*=\\s*["']([^"']+)["']`, 'g');
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(svg))) out.push(m[1]);
  return out;
};

/** Best-effort SVG → Doc. Never throws. */
export function svgToDoc(svgText: string): SvgImportResult {
  if (typeof svgText !== 'string' || !/<svg[\s>]/i.test(svgText)) {
    return { ok: false, error: 'not an SVG document' };
  }

  // ── 1. our own export?
  const meta = META_RE.exec(svgText);
  if (meta) {
    const json = unCdata(meta[1]);
    try {
      const res = normalizeDoc(JSON.parse(json));
      if (res.ok) return { ok: true, doc: res.doc, source: 'roundtrip', warnings: res.warnings };
      return { ok: false, error: `embedded document is invalid: ${res.error}` };
    } catch (err) {
      return { ok: false, error: `embedded document is not JSON: ${(err as Error).message}` };
    }
  }

  // ── 2. an export whose <metadata> was stripped (Figma/Illustrator round-trip,
  //       "copy as SVG" from some browsers) still carries our data-node-id hooks,
  //       so rebuild the nodes geometrically. Edges cannot be recovered this way
  //       — the markup keeps no endpoint identity — so they are reported instead.
  const semantic = nodesFromDataAttrs(svgText);
  if (semantic) return semantic;

  // ── 3. foreign SVG → one image node holding the markup
  const { w, h } = viewBoxOf(svgText);
  const title = (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(svgText)?.[1]
    ?? /aria-label\s*=\s*["']([^"']*)["']/i.exec(svgText)?.[1]
    ?? 'Imported SVG').trim();

  const id: ID = 'n_svg';
  const safeSvg = svgText.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/\bon[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  const node: DNode = {
    id, kind: 'image', x: 0, y: 0, w, h,
    text: title,
    styleKey: 'image',
    layer: 'base',
    image: {
      src: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(safeSvg),
      fit: 'contain',
      alt: title,
      naturalW: w,
      naturalH: h,
    },
    meta: { svg: svgText, svgIds: collect(svgText, 'id').slice(0, 200) },
  };

  const doc: Doc = {
    id: `svg_${Math.random().toString(36).slice(2, 9)}`,
    version: 1,
    title,
    width: w,
    height: h,
    nodes: { [id]: node },
    edges: {},
    order: [id],
    layers: [{ id: 'base', name: 'Base', visible: true, locked: false }],
    theme: THEME,
    meta: { source: 'svg-import' },
  };
  return {
    ok: true, doc, source: 'foreign',
    warnings: ['foreign SVG kept as a single image node — shapes were not decomposed'],
  };
}

const NODE_GROUP_RE = /<g\s[^>]*data-node-id\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/g>/gi;

const attrNum = (tag: string, name: string): number | undefined => {
  const m = new RegExp(`\\b${name}\\s*=\\s*["']?(-?[\\d.]+)`, 'i').exec(tag);
  return m ? Number(m[1]) : undefined;
};

/**
 * Rebuild nodes from `data-node-id` groups when the embedded document is gone.
 * Geometry comes from the group's first `<rect>`/`<ellipse>`, labels from its
 * `<text>` runs.
 */
function nodesFromDataAttrs(svgText: string): SvgImportOk | null {
  if (!/data-node-id\s*=/.test(svgText)) return null;
  const nodes: Record<ID, DNode> = {};
  const order: ID[] = [];
  let m: RegExpExecArray | null;
  NODE_GROUP_RE.lastIndex = 0;
  while ((m = NODE_GROUP_RE.exec(svgText))) {
    const id = m[1];
    const body = m[2];
    const kind = (/data-kind\s*=\s*["']([^"']+)["']/i.exec(m[0])?.[1] ?? 'process') as DNode['kind'];
    const rect = /<rect\b[^>]*>/i.exec(body)?.[0];
    const ellipse = /<ellipse\b[^>]*>/i.exec(body)?.[0];
    let box: { x: number; y: number; w: number; h: number } | null = null;
    if (rect) {
      box = {
        x: attrNum(rect, 'x') ?? 0, y: attrNum(rect, 'y') ?? 0,
        w: attrNum(rect, 'width') ?? 120, h: attrNum(rect, 'height') ?? 60,
      };
    } else if (ellipse) {
      const cx = attrNum(ellipse, 'cx') ?? 0; const cy = attrNum(ellipse, 'cy') ?? 0;
      const rx = attrNum(ellipse, 'rx') ?? 60; const ry = attrNum(ellipse, 'ry') ?? 30;
      box = { x: cx - rx, y: cy - ry, w: rx * 2, h: ry * 2 };
    }
    if (!box) continue;
    const texts = [...body.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/gi)]
      .map((t) => t[1].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    nodes[id] = {
      id, kind, layer: 'base', styleKey: kind,
      x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.w), h: Math.round(box.h),
      ...(texts[0] ? { text: texts[0] } : {}),
      ...(texts.length > 1 ? { body: texts.slice(1).join(' ') } : {}),
    };
    order.push(id);
  }
  if (!order.length) return null;

  const edgeIds = collect(svgText, 'data-edge-id');
  const { w, h } = viewBoxOf(svgText);
  const doc: Doc = {
    id: `svg_${Math.random().toString(36).slice(2, 9)}`,
    version: 1,
    title: (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(svgText)?.[1] ?? 'Imported SVG').trim(),
    width: w, height: h,
    nodes, edges: {}, order,
    layers: [{ id: 'base', name: 'Base', visible: true, locked: false }],
    theme: THEME,
    meta: { source: 'svg-import' },
  };
  return {
    ok: true, doc, source: 'foreign',
    warnings: edgeIds.length
      ? [`rebuilt ${order.length} shapes from data-node-id; ${edgeIds.length} connector(s) could not be re-linked`]
      : [`rebuilt ${order.length} shapes from data-node-id`],
  };
}

/** Quick predicate: was this SVG written by `docToSvg`? */
export const isRoundTripSvg = (svgText: string): boolean => META_RE.test(svgText);

export default svgToDoc;
