/**
 * Renderer workarounds for slide pages: every place the deck builder bends
 * its output around how today's renderer draws a document.
 *
 * Each one was checked against Plota's own SVG export of hand-placed slide
 * pages. They are all here, one constant or helper each, so that when the
 * renderer is fixed the matching workaround is removed in one place and the
 * deck builder needs no other change. `page.ts` and `kit.ts` must not
 * hard-code any of these numbers.
 */
import type { DEdge, DNode, ExportOptions, NodeStyle } from '../engine/types';

// ───────────────────────────────────────────────── page

/** Slide size (16:9). */
export const SLIDE_W = 1280;
export const SLIDE_H = 720;

/**
 * WORKAROUND page-grow: on import a page becomes max(given, content extent +
 * 60), so a slide whose content touched the edge would come back larger than
 * its neighbours. Every slide sits on a fixed 60 px border instead, which keeps
 * every page exactly 1400 × 840.
 */
export const PAGE_BORDER = 60;
export const PAGE_W = SLIDE_W + 2 * PAGE_BORDER;
export const PAGE_H = SLIDE_H + 2 * PAGE_BORDER;

/**
 * WORKAROUND smart-route: smart routing re-routes connectors on export and
 * moves the hand-placed ones; the page chrome (header/footer bars) would draw
 * over the slide. All three are turned off per page.
 */
export const SLIDE_EXPORT_OPTIONS: ExportOptions = {
  includeHeader: false, includeFooter: false, includeReference: false,
  transparent: false, scale: 3, smartRoute: false,
};

// ───────────────────────────────────────────────── text

/**
 * WORKAROUND line-height: the renderer multiplies `lineHeight` by 1.22 (its
 * title line-height factor), so the real leading is passed divided by it.
 */
export const LH_K = 1.22;
export const lineHeightFor = (leading: number): number => Math.round((leading / LH_K) * 1000) / 1000;

/**
 * WORKAROUND text-node-offset: a `kind:"text"` node is drawn at x + padding −
 * 12 (up and to the left), so free text never uses it. It goes in a
 * transparent `rect` holder with padding 0 instead.
 *
 * WORKAROUND wrap-margin: the renderer wraps a little tighter than the
 * measured advances predict, so a holder is drawn 6 px wider than the box it
 * was measured in, on the side away from its anchor.
 *
 * WORKAROUND valign-bottom: `valign:"bottom"` puts the last baseline on the
 * bottom edge, so descenders hit whatever is below; the holder is lifted by
 * 0.3 × the font size.
 */
export const WRAP_MARGIN = 6;

/**
 * WORKAROUND first-baseline: a holder's first baseline is drawn 0.96 × the
 * font size below its top, whatever its line height (the lines after it step
 * by the line height). Text converted from PowerPoint, whose first baseline
 * sits at the line spacing × the font's ascent, is moved by the difference.
 */
export const HOLDER_BASELINE = 0.96;
export function holderBox(
  x: number, y: number, w: number, h: number, size: number,
  align: 'left' | 'center' | 'right', valign: 'top' | 'middle' | 'bottom',
): { x: number; y: number; w: number; h: number } {
  const tx = align === 'center' ? x - WRAP_MARGIN / 2 : align === 'right' ? x - WRAP_MARGIN : x;
  const ty = valign === 'bottom' ? y - 0.3 * size : y;
  return { x: tx, y: ty, w: w + WRAP_MARGIN, h };
}

/**
 * WORKAROUND theme-defaults: a rect's text takes weight 700 and the theme
 * shadow unless the node says otherwise, so every holder sets `fontWeight`,
 * `shadow:false`, `padding:0` and `autoFit:'off'` (the builder fits the text
 * itself, and a renderer-side shrink would disagree with the lint).
 */
export const HOLDER_STYLE: NodeStyle = {
  fill: 'none', stroke: 'none', strokeWidth: 0, radius: 0, shadow: false, padding: 0, autoFit: 'off',
};

/**
 * WORKAROUND markup and spaces: the label renderer reads `**b**`, `*i*`,
 * `_u_`, `~~s~~`, `` `code` `` and `[t](url)`, so those characters are
 * escaped with a backslash. Leading spaces and runs of spaces collapse, so
 * leading indentation becomes non-breaking spaces and a run keeps its first
 * space with the rest non-breaking. Italics are never emitted: italic markup
 * splits words and drops the spaces between them.
 */
const NBSP = ' ';
export function escapeText(t: unknown): string {
  return String(t)
    .replace(/([\\*`~[\]_])/g, '\\$1')
    .replace(/^ +/gm, (m) => NBSP.repeat(m.length))
    .replace(/ {2,}/g, (m) => ' ' + NBSP.repeat(m.length - 1));
}

// ───────────────────────────────────────────────── shapes

/**
 * WORKAROUND dashed-rect: `strokeStyle:"dashed"` is ignored on a rect, but the
 * `fragment` style key draws a dashed outline, so a dashed container is a rect
 * with `styleKey:"fragment"`.
 */
export const styleKeyFor = (kind: DNode['kind'], dashed: boolean): string => (dashed ? 'fragment' : kind);

/**
 * WORKAROUND icon-in-rect: a picture set on a rect is drawn at its top-left
 * padding corner without moving the text, so the two overlap. Icons are
 * always their own `image` nodes (see `Page.icon`); this is a marker for the
 * rule, not a value.
 */
export const ICONS_ARE_SEPARATE_NODES = true;

// ───────────────────────────────────────────────── connectors

/**
 * WORKAROUND free-endpoint: a connector end needs a node, so every arrow end
 * is a 2 × 2 transparent `junction` anchor (deduplicated by position).
 */
export const ANCHOR_SIZE = 2;

/**
 * WORKAROUND straight-waypoints: `routing:"straight"` drops or mangles
 * waypoints, so it is used for 2-point connectors only. A bent connector is
 * `orthogonal` with its waypoints and explicit ports taken from the first and
 * last segment directions; without the ports a 2-point orthogonal edge from a
 * junction detours up and over.
 */
export function connectorRouting(pointCount: number, axisAligned: boolean): DEdge['routing'] {
  return pointCount > 2 && axisAligned ? 'orthogonal' : 'straight';
}

/**
 * WORKAROUND short-label: a label longer than its segment overlaps the boxes
 * at either end, so it is placed as a text holder beside the line instead.
 * Labels sit above horizontal segments and beside vertical ones, on a
 * `labelFill` chip; `labelPos` aims at the middle of the longest segment.
 */
export const LABEL_PAD = 24;
