/**
 * The "Made with Plota" export watermark.
 *
 * One small mark + link, drawn into **picture exports only** — SVG, PNG and
 * PDF (never JSON, draw.io or Mermaid, and never saved into the document
 * itself: it is added at export time, by the exporter, every time). It sits
 * in the page margin, bottom-right, below/behind any per-document banner or
 * logo branding (`src/branding/model.ts`, `session.ts`) — this mark is
 * secondary to that, always.
 *
 * This file is the *only* place that knows what the mark looks like, where it
 * sits, and whether it is on. Everything that can turn it off reads through
 * here:
 *   - `WATERMARK_ENABLED` below — the kill switch. The owner may remove the
 *     feature later; flipping this to `false` turns it off everywhere
 *     instantly, with zero other code changes.
 *   - the export-dialog "Plota watermark" checkbox (`ui/ExportDialog.tsx`),
 *     which persists its choice via `getWatermarkPref`/`setWatermarkPref`
 *     (a browser-local preference — never written into a document); and
 *   - the MCP server's `export_diagram{plotaWatermark}` option, which maps
 *     straight onto `SvgOptions.watermark` (see `mcp-diagram-server/src/index.ts`).
 *
 * Both controls ultimately set `SvgOptions.watermark` (default on), which
 * `io/exportSvg.ts` reads as `WATERMARK_ENABLED && opts.watermark !== false`.
 *
 * ## To remove this feature entirely
 *   1. Delete this file.
 *   2. In `src/io/exportSvg.ts`: remove the `watermark?: boolean` field from
 *      `SvgOptions`, the `import ... from '../branding/watermark'` line, the
 *      one `watermarkBlock(...)` call in `docToSvg`, and the watermark-growth
 *      block (`watermarkGrowth(...)`) in `pageBox`.
 *   3. In `src/ui/ExportDialog.tsx`: remove the "Plota watermark" `Toggles`
 *      block and its `getWatermarkPref`/`setWatermarkPref` import/state.
 *   4. In `src/ui/exporters.ts`: remove the `watermark: getWatermarkPref()`
 *      line from `currentExportOptions()`.
 *   5. In `mcp-diagram-server/src/app.ts`: remove the
 *      `WATERMARK_ENABLED, watermarkGrowth` re-export.
 *   6. In `mcp-diagram-server/src/render.ts`: remove the watermark-growth
 *      block in `renderPng`.
 *   7. In `mcp-diagram-server/src/index.ts`: remove the `plotaWatermark`
 *      input field and the one line that maps it into `svgOpts.watermark`.
 *   (Or, for an instant no-code-change toggle, just set
 *   `WATERMARK_ENABLED = false` below and stop there — step 2's gate already
 *   makes every one of those call sites a no-op.)
 *
 * ## A note on naming
 * The MCP `export_diagram` tool already had a boolean parameter literally
 * named `watermark`, for the *other* watermark this app has — the faded,
 * diagonal "reference" overlay (`ExportOptions.includeReference`, drawn by
 * `referenceBlock` in `exportSvg.ts`). That one is unrelated to this file: it
 * is off by default, lives behind `doc.exportOptions`, and this module never
 * touches it. To avoid redefining what an existing, already-shipped parameter
 * means, the MCP option for *this* mark is called `plotaWatermark`, not
 * `watermark`.
 */
import type { Rect } from '../engine/types.ts';
import { esc, estimateTextWidth, num } from '../io/text.ts';

// ───────────────────────────────────────────────── the kill switch
/** Flip to `false` to turn the watermark off everywhere, with no other edit. */
export const WATERMARK_ENABLED = true;

export const WATERMARK_TEXT = 'Made with Plota';
export const WATERMARK_URL = 'https://plota.live';

// ───────────────────────────────────────────────── geometry + styling
/** inset from the page's right/bottom edge */
export const WATERMARK_MARGIN = 10;
/** the mark is drawn square, this many px on a side */
export const WATERMARK_MARK_SIZE = 11;
/** gap between the mark and the text */
export const WATERMARK_GAP = 5;
export const WATERMARK_FONT_SIZE = 9.5;
/** muted grey, further held back by `WATERMARK_OPACITY` below */
export const WATERMARK_COLOR = '#5B6472';
/** applied to the whole mark + text as one group, so the brand gradient
 *  reads as a watermark rather than a logo */
export const WATERMARK_OPACITY = 0.45;
/** The stack every other label uses, Inter Display first: the width below is
 *  measured on Inter Display's advances (`style/interMetrics.ts`). */
const WATERMARK_FONT_STACK =
  "'Inter Display', Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif";

/**
 * Clear vertical space the watermark's own row needs below everything else on
 * the page (margin above it, the mark/text row itself, margin below). Used
 * only to decide whether the exported page has to grow a little — never to
 * shrink or crop anything.
 */
export const WATERMARK_CLEARANCE = WATERMARK_MARGIN * 2 + WATERMARK_MARK_SIZE;

/**
 * How much extra height an export needs so the watermark's reserved corner
 * never lands on a shape, a routed connector's end, the footer note or the
 * legend strip.
 *
 * Deliberately approximate rather than pixel-exact: it looks only at node
 * boxes (not routed edges, whose paths rarely reach further down than the
 * nodes they connect) and, when a footer note or legend is present, reserves
 * the whole bottom strip those already crowd rather than re-deriving their
 * exact layout here. Both approximations only ever grow the page a little
 * more than the strict minimum — never less — so the mark is still
 * guaranteed clear.
 */
export interface WatermarkGrowthInput {
  nodes?: Record<string, { x?: number; y?: number; w?: number; h?: number; hidden?: boolean }>;
  /** a footer note and/or a legend strip is drawn */
  hasFooterChrome?: boolean;
  /** top/bottom of the page, in the same coordinate frame as the node boxes */
  pageTop: number;
  pageBottom: number;
}

/** The strip a footer note or legend already occupies, from the page's own
 *  bottom edge (mirrors `NOTE_BOTTOM` in `exportSvg.ts`, kept independent so
 *  this module has no dependency on it). */
const FOOTER_RESERVE = 40;

export function watermarkGrowth(input: WatermarkGrowthInput): number {
  let floor = input.pageTop;
  for (const n of Object.values(input.nodes ?? {})) {
    if (!n || n.hidden) continue;
    const { x, y, w, h } = n;
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(w) && Number.isFinite(h)) {
      floor = Math.max(floor, (y as number) + (h as number));
    }
  }
  if (input.hasFooterChrome) floor = Math.max(floor, input.pageBottom - FOOTER_RESERVE);
  const need = floor + WATERMARK_CLEARANCE;
  return need > input.pageBottom ? need - input.pageBottom : 0;
}

// ───────────────────────────────────────────────── the mark itself
/**
 * Hand-copied from the committed `src/assets/brand/logo-mark.svg` (the
 * mark-only crop of the Plota logo) so this module needs no bundler-specific
 * asset-import mechanism — it has to render identically from the Vite app and
 * from the MCP server's plain Node build. If that asset ever changes, re-copy
 * its `<defs>`/`<path>` content here. `g1`/`g2`/`g3`/`cp` are the gradient and
 * clip-path ids, generated per render so two watermarks inlined on the same
 * HTML page never fight over one `<linearGradient id>`.
 */
const MARK_VIEWBOX = '-23 0 222 222';
const markFragment = (g1: string, g2: string, g3: string, cp: string): string =>
  '<defs>' +
  `<linearGradient id="${g1}" x2="1" gradientUnits="userSpaceOnUse" gradientTransform="matrix(89,156,-136.646,77.958,49,4)">` +
  '<stop offset="0" stop-color="#ca43f4"/><stop offset=".45" stop-color="#9144fc"/><stop offset="1" stop-color="#4466ff"/>' +
  '</linearGradient>' +
  `<clipPath clipPathUnits="userSpaceOnUse" id="${cp}">` +
  '<path d="m42 49c-1-20 2-35 12-43 8-7 16-7 26-2l69 33c17 8 26 23 26 42v19c0 18-7 32-24 40l-77 34c-2 1-4 0-4-3v-35c0-16 10-21 25-28 9-4 15-8 15-13 0-8-10-12-22-18-13-6-26-8-39-11-6-2-8-7-7-15z"/>' +
  '</clipPath>' +
  `<linearGradient id="${g2}" x2="1" gradientUnits="userSpaceOnUse" gradientTransform="matrix(-35,77,-38.928,-17.695,110,94)">` +
  '<stop offset="0" stop-color="#4344f5"/><stop offset="1" stop-color="#197aff"/>' +
  '</linearGradient>' +
  `<linearGradient id="${g3}" x2="1" gradientUnits="userSpaceOnUse" gradientTransform="matrix(-35.017,139.068,-58.914,-14.835,59.018,78.928)">` +
  '<stop offset="0" stop-color="#a04cfb"/><stop offset=".38" stop-color="#426fff"/><stop offset="1" stop-color="#008eff"/>' +
  '</linearGradient>' +
  '</defs>' +
  `<path fill="url(#${g1})" d="m41.88 48.88c-1.14-19.99 2.12-34.88 12.12-42.88 8-7 16-7 26-2l69 33c17 8 26 23 26 42v19c0 18-7 32-24 40l-77 34c-2 1-4 0-4-3v-35c0-16 10-21 25-28 9-4 15-8 15-13 0-8-10-12-22-18-13-6-26-8-39-11-6-2-6.68-7.33-7.12-15.12z"/>` +
  `<g clip-path="url(#${cp})">` +
  `<path fill="url(#${g2})" d="m108 90c9 15 11 31 6 49-3 12-8 18-16 22l-25 11q-3 1.5-3-3v-35c0-16 10-21 25-28 10-5 17-9 13-16z"/>` +
  '</g>' +
  `<path fill="url(#${g3})" d="m1 221v-80c0-16 5-24 19-31l40.18-19.15c-2-3-1.51-8.65 1.49-11.99 4.27-4.76 9.87-4.9 14.84-1.67 5.15 3.85 5.28 9.37 3.17 14.03-3.54 6.77-11.99 6.52-15.16 4.16-5 5-5.52 12.62-5.52 22.62v56c0 15-5 24-18 30l-38 17c-1 1-2 1-2 0z"/>`;

/** Short, deterministic id suffix from a seed (usually the document id). */
function hashSeed(seed: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0').slice(0, 6);
}

/**
 * The watermark's SVG fragment, anchored to `box`'s bottom-right corner — the
 * one call every exporter makes into this module (see the header comment for
 * exactly where). `seed` only has to be stable per document; pass `doc.id`.
 */
export function watermarkBlock(box: Rect, seed: string): string {
  const id = hashSeed(String(seed));
  const g1 = `wm-g1-${id}`, g2 = `wm-g2-${id}`, g3 = `wm-g3-${id}`, cp = `wm-cp1-${id}`;
  const textW = estimateTextWidth(WATERMARK_TEXT, WATERMARK_FONT_SIZE, 400);
  const rightX = box.x + box.w - WATERMARK_MARGIN;
  const baseY = box.y + box.h - WATERMARK_MARGIN;
  const markX = rightX - textW - WATERMARK_GAP - WATERMARK_MARK_SIZE;
  const markY = baseY - WATERMARK_MARK_SIZE * 0.82;
  return (
    `<a href="${WATERMARK_URL}" target="_blank" data-part="watermark">` +
    `<g opacity="${num(WATERMARK_OPACITY, 2)}">` +
    `<svg x="${num(markX, 2)}" y="${num(markY, 2)}" width="${WATERMARK_MARK_SIZE}" ` +
    `height="${WATERMARK_MARK_SIZE}" viewBox="${MARK_VIEWBOX}">${markFragment(g1, g2, g3, cp)}</svg>` +
    // Pinned to the width it was measured at. Anchored at its end, a face
    // wider than the estimate (Inter's text cut, any fallback) ran the words
    // back into the mark — on every export (VISUAL-1); `textLength` holds the
    // words in the room left for them, whatever face the viewer has.
    `<text x="${num(markX + WATERMARK_MARK_SIZE + WATERMARK_GAP, 2)}" y="${num(baseY, 2)}" ` +
    `textLength="${num(textW, 2)}" lengthAdjust="spacingAndGlyphs" ` +
    `style="font:400 ${WATERMARK_FONT_SIZE}px ${WATERMARK_FONT_STACK};fill:${WATERMARK_COLOR}">` +
    `${esc(WATERMARK_TEXT)}</text></g></a>`
  );
}

// ───────────────────────────────────────────────── browser-local preference
/**
 * The export-dialog checkbox's choice, remembered per browser — never part of
 * a document. try/catch-guarded: private browsing, a full or blocked store
 * just falls back to the default (on) for the session.
 */
const PREF_KEY = 'plota.export.watermark';

export function getWatermarkPref(): boolean {
  try {
    if (typeof localStorage === 'undefined') return true;
    const raw = localStorage.getItem(PREF_KEY);
    return raw === null ? true : raw !== '0';
  } catch {
    return true;
  }
}

export function setWatermarkPref(on: boolean): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(PREF_KEY, on ? '1' : '0');
  } catch {
    /* quota, blocked, private mode — the preference just stays in-memory default for this session */
  }
}
