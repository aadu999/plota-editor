/**
 * Marker definitions for the arrow heads these libraries add — UML
 * generalisation / aggregation / composition and the five ERD crow's-foot
 * cardinalities.
 *
 * `src/io/exportSvg.ts` and `src/canvas/EdgeView.tsx` belong to other modules
 * and only know the seven built-in heads; an unknown head there resolves to a
 * marker id with no definition (export) or the default arrow (canvas). This
 * module produces the missing `<marker>` elements with *exactly* the id scheme
 * the exporter uses, so injecting them into an exported SVG (which is what the
 * PDF exporter does) makes the heads render correctly.
 */
import { attrSafe } from '../io/markupSafe';
import type { ArrowHead, DEdge, Doc } from '../engine/types.ts';
import { THEME } from '../engine/theme.ts';
import type { StencilArrowHead } from './drawio.ts';

export const STENCIL_HEADS: StencilArrowHead[] = [
  'generalization', 'aggregation', 'composition',
  'crowOne', 'crowMany', 'crowZeroOne', 'crowOneMany', 'crowZeroMany',
];

export const isStencilHead = (h: ArrowHead | undefined): h is StencilArrowHead =>
  !!h && (STENCIL_HEADS as string[]).includes(h);

/** the exporter's id scheme: `mk-<head>-<colour without #>` */
const safe = (s: string): string => s.replace(/[^\w.-]/g, '');
export const stencilMarkerId = (head: ArrowHead, colour: string): string =>
  `mk-${head}-${safe(colour.replace('#', '')).toLowerCase()}`;

/** background used to knock out hollow heads (a white diamond/triangle) */
const HOLLOW = '#FFFFFF';

/**
 * The glyph itself, without the <marker> wrapper — lets the React canvas build
 * a real element while the exporter keeps emitting a string, from one source.
 */
export function stencilMarkerBody(
  head: StencilArrowHead, colour: string, bg = HOLLOW,
): { inner: string; refX: number; size: number } {
  const xml = stencilMarkerDef(head, colour, bg);
  const inner = xml.replace(/^<marker[^>]*>/, '').replace(/<\/marker>$/, '');
  const refX = Number(/refX="([\d.]+)"/.exec(xml)?.[1] ?? 9.6);
  const size = Number(/markerWidth="([\d.]+)"/.exec(xml)?.[1] ?? 9);
  return { inner, refX, size };
}

export function stencilMarkerDef(head: StencilArrowHead, colour: string, bg = HOLLOW): string {
  // a document's colour, so never able to leave its attribute
  colour = attrSafe(colour); bg = attrSafe(bg);
  const id = stencilMarkerId(head, colour);
  const open = (mw: number, refX: number): string =>
    `<marker id="${id}" viewBox="0 0 10 10" refX="${refX}" refY="5" markerWidth="${mw}" ` +
    `markerHeight="${mw}" orient="auto-start-reverse">`;
  const stroke = `fill="none" stroke="${colour}" stroke-width="1.2"`;
  switch (head) {
    case 'generalization':
      return open(9, 9.6) + `<path d="M0,1 L9.6,5 L0,9 Z" fill="${bg}" stroke="${colour}" stroke-width="1.1"/></marker>`;
    case 'aggregation':
      return open(11, 9.8) + `<path d="M0.2,5 L5,1.6 L9.8,5 L5,8.4 Z" fill="${bg}" stroke="${colour}" stroke-width="1.1"/></marker>`;
    case 'composition':
      return open(11, 9.8) + `<path d="M0.2,5 L5,1.6 L9.8,5 L5,8.4 Z" fill="${colour}" stroke="${colour}" stroke-width="1"/></marker>`;
    case 'crowOne':
      return open(10, 9.8) + `<path d="M6,1 L6,9" ${stroke}/></marker>`;
    case 'crowMany':
      return open(10, 9.8) + `<path d="M0,5 L9.8,0.6 M0,5 L9.8,5 M0,5 L9.8,9.4" ${stroke}/></marker>`;
    case 'crowZeroOne':
      return open(11, 9.8) + `<circle cx="3" cy="5" r="2.2" fill="${bg}" stroke="${colour}" stroke-width="1.1"/>` +
        `<path d="M7.6,1 L7.6,9" ${stroke}/></marker>`;
    case 'crowOneMany':
      return open(11, 9.8) + `<path d="M2.4,1 L2.4,9 M2.4,5 L9.8,0.6 M2.4,5 L9.8,5 M2.4,5 L9.8,9.4" ${stroke}/></marker>`;
    case 'crowZeroMany':
      return open(11, 9.8) + `<circle cx="2.2" cy="5" r="2" fill="${bg}" stroke="${colour}" stroke-width="1.1"/>` +
        `<path d="M4.6,5 L9.8,0.6 M4.6,5 L9.8,5 M4.6,5 L9.8,9.4" ${stroke}/></marker>`;
    default:
      return '';
  }
}

const edgeColour = (doc: Doc, e: DEdge): string => {
  const themed = doc.theme?.edge?.[e.styleKey ?? 'default'] ?? THEME.edge[e.styleKey ?? 'default'] ?? THEME.edge.default;
  return e.style?.stroke ?? themed?.stroke ?? '#456079';
};

/** Every (head, colour) pair used by the document that the exporter misses. */
export function stencilMarkersFor(doc: Doc): string {
  const want = new Map<string, string>();
  for (const e of Object.values(doc.edges ?? {})) {
    const themed = doc.theme?.edge?.[e.styleKey ?? 'default'] ?? THEME.edge[e.styleKey ?? 'default'] ?? THEME.edge.default;
    const colour = edgeColour(doc, e);
    for (const head of [e.style?.start ?? themed?.start, e.style?.end ?? themed?.end]) {
      if (!isStencilHead(head)) continue;
      const id = stencilMarkerId(head, colour);
      if (!want.has(id)) want.set(id, stencilMarkerDef(head, colour, doc.theme?.canvasBg ?? HOLLOW));
    }
  }
  return want.size ? `<defs>${[...want.values()].join('')}</defs>` : '';
}

/** Splice the missing markers into an exported SVG document. */
export function injectStencilMarkers(svg: string, doc: Doc): string {
  const defs = stencilMarkersFor(doc);
  if (!defs) return svg;
  const open = svg.indexOf('>', svg.indexOf('<svg'));
  if (open < 0) return svg;
  // after the accessible name (`<title>`, `<desc>`), which must stay the first children
  const named = /^\s*<title\b[^>]*>[^<]*<\/title>\s*(<desc\b[^>]*>[^<]*<\/desc>)?/.exec(svg.slice(open + 1));
  const at = open + 1 + (named ? named[0].length : 0);
  return svg.slice(0, at) + defs + svg.slice(at);
}
