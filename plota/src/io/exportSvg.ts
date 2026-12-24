/**
 * SVG export — the reference renderer.
 *
 * `docToSvg` produces a standalone, self-contained SVG that is the same
 * picture the canvas draws: the geometry comes from the very same engine
 * modules (`shapePath` / `shapeInset` / `routeEdge` / `pointAt`), and the theme
 * is written out as a `<style>` block of CSS classes so the file stays
 * restylable by editing one block — exactly how the hand-built A9 figures work.
 */
import { chartMarkup, chartMotionFrames, chartMoves } from '../chart/render.ts';
import { fontStack } from '../style/fontStack';
import type {
  Doc, DNode, DEdge, NodeStyle, EdgeStyle, ArrowHead, ExportOptions, Rect, Vec, Theme, LineStyle,
} from '../engine/types';
import { SHAPES, shapePath, shapeInset, fragmentTag, operandInset } from '../engine/shapes';
import { contrast } from '../engine/themeTechnical';
import { THEME } from '../engine/theme';
import { routeEdge } from '../engine/routing';
import { edgePathD, routedPolylines, crossingsOf } from '../routing/render.ts';
import { labelSpotFor } from '../routing/labels.ts';
import {
  EDGE_CHIP_OPACITY, EDGE_LABEL_BASELINE, EDGE_LABEL_LH, edgeLabelChip, edgeChipPaint, edgeLabelWeight, edgeDashArray,
} from '../style/edgeLabelGeometry.ts';
import {
  FLOW_KEYFRAMES_CSS, MAX_ANIMATED_EDGES, computeFlowStages, flowHue, flowSeqAnimCss, flowSeqCss, type FlowSeqPart,
  isBidirectionalEdge, isReturnEdge, resolveEdgeFlow,
} from '../style/edgeFlow.ts';
import { cleanExportOptions } from './serialize';
import { isSafeImageUri } from './normalizeNodeImage';
import { autoFitMode, labelGeometry, runAttrs } from '../style/labelGeometry';
import { iconTileIconBox } from '../style/iconTileGeometry';
import { borderSegments } from '../style/borderGeometry';
import { resolveBadgeLayout } from '../engine/badge';
import { indexDoc } from '../stencils/nodeContext';
import { hasMarkup } from '../style/richText';
import type { RichRun } from '../style/richText';
import {
  esc, num, wrapText, titleLineHeight, bodyLineHeight, estimateTextWidth,
} from './text';
import { isStencilHead, stencilMarkerDef } from '../stencils/arrowheads';
import { gradientDefs } from '../colour/gradient';
import { backdropFor, fillAlpha, fillOpacityAttr, groundUnder } from '../colour/transparency';
import { titleBarInks, titleBarStops } from '../branding/titleBar';
import type { TitleBarPaint } from '../branding/titleBar';
import { WATERMARK_ENABLED, watermarkBlock, watermarkGrowth } from '../branding/watermark';
import { edgesOnTop, splitEdgeLayers } from '../view/edgeLayers';
import { diagramTypeOf, type DiagramType } from '../layout/designRules.ts';
import { badgeIsLegacyNote, effectiveNotes } from '../notes/model.ts';
import { layoutNotes, type NotesLayout } from '../notes/layout.ts';
import { notesSvg } from '../notes/svg.ts';
import { noteRoom } from './pageFit.ts';
import { fontFacesFor } from '../style/interFont.ts';
import { docFontFaces } from '../style/docFonts.ts';
import { attrSafe, scrubbedDoc } from './markupSafe.ts';

/**
 * Render options. Everything in `ExportOptions` may be given here to override
 * what the document itself asks for; `background` and `embedFonts` are
 * renderer-only knobs with no persisted counterpart.
 */
export interface SvgOptions extends Partial<ExportOptions> {
  /**
   * Crop the page to the content bounding box plus this many px. Leave it
   * undefined for the full document page (the historical behaviour).
   */
  padding?: number;
  /** page background; defaults to `doc.theme.canvasBg`. `'none'` = transparent. */
  background?: string;
  /**
   * Carry the bundled Inter Display faces the drawing uses as `@font-face`
   * data URIs (`style/interFont.ts`), so the file draws in the measured face
   * anywhere, offline. Default false (the app, which has the faces, and
   * previews); every file export turns it on.
   */
  embedFonts?: boolean;
  /**
   * Draw the "Made with Plota" export watermark (`branding/watermark.ts`).
   * Renderer-only, like `background`/`embedFonts` above — never persisted
   * with the document. Default true; `false` turns it off for this render
   * regardless of `WATERMARK_ENABLED`, and `WATERMARK_ENABLED = false` turns
   * it off everywhere regardless of this.
   */
  watermark?: boolean;
  /** Emit CSS flow-animation overlays when `doc.flow` or `edge.style.flow` is set (default true; false for static PNG/PDF raster). */
  animateFlow?: boolean;
  /**
   * Charts carry their entry as CSS keyframes, and a story chart one frame per
   * step (`data-story`, the last frame shown) — for the HTML page and deck,
   * whose runtime plays them. Default false: an SVG file is the final frame.
   */
  animateCharts?: boolean;
}

/** Set for the duration of one `docToSvg` with `animateCharts`. */
let chartMotionExport = false;

function chartBody(doc: Doc, n: DNode): string {
  const theme = doc.theme ?? THEME;
  const ground = backdropFor(doc, n);
  if (!chartMotionExport || !chartMoves(n)) return `<g transform="translate(${num(n.x)} ${num(n.y)})" data-chart="">${chartMarkup(n, theme, ground).svg}</g>`;
  const frames = chartMotionFrames(n, theme, ground);
  if (frames.length === 1) return `<g transform="translate(${num(n.x)} ${num(n.y)})" data-chart="" data-motion="">${frames[0]}</g>`;
  // a story: every step's picture, the whole chart (the last) showing until a runtime steps it
  return `<g transform="translate(${num(n.x)} ${num(n.y)})" data-chart="" data-motion="" data-story="${frames.length}">`
    + frames.map((f, k) => `<g data-frame="${k}"${k < frames.length - 1 ? ' style="display:none"' : ''}>${f}</g>`).join('') + '</g>';
}

/**
 * Merge, in priority order: explicit `opts` → `doc.exportOptions` → defaults.
 * `undefined` entries in `opts` mean "not specified", never "off".
 */
export function resolveExportOptions(doc: Doc | undefined, opts: SvgOptions = {}): ExportOptions {
  const base = cleanExportOptions(doc?.exportOptions);
  const given: Record<string, unknown> = {};
  for (const k of [
    'includeHeader', 'includeFooter', 'includeReference', 'referenceText',
    'referenceOpacity', 'transparent', 'padding', 'scale', 'smartRoute',
  ] as const) {
    const v = (opts as Record<string, unknown>)[k];
    if (v !== undefined) given[k] = v;
  }
  const merged = cleanExportOptions({ ...base, ...given });
  // padding is genuinely optional: keep it absent unless somebody asked for one
  if (base.padding === undefined && given.padding === undefined) delete merged.padding;
  return merged;
}

// ───────────────────────────────────────────────── page metrics (A9)
const BANNER_H = 92;
const GUTTER = 34;
const NOTE_FS = 11.5;
const NOTE_LH = 15;
const NOTE_BOTTOM = 37;      // baseline of the last note line above the page edge
const NOTE_RULE_GAP = 16;

const SYSTEM_STACK = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const FONT_STACK = `'Inter Display', Inter, ${SYSTEM_STACK}`;
// `embedFonts` carries the bundled Inter Display faces the drawing uses as
// `@font-face` data URIs (`style/interFont.ts`): the file is self-contained and
// draws in the face `interMetrics` measured, in a browser, an <img>, and the
// MCP's Chromium render. (It was a Google Fonts @import of *Inter* — a network
// request, a different family, and one an <img> never loads.) The marker is
// replaced once the whole drawing is known, so only used weights are embedded.
const FONT_FACES_MARK = '/*plota:font-faces*/';

/** kinds whose label sits at the top-left of the inset rather than centred */
const CONTAINER_KINDS = new Set(['plane', 'group', 'fragment', 'lane']);

/** White on a fill when it reads at AA, else the page colour or navy, whichever reads better. */
function inkOn(fill: string, page: string | undefined): string {
  if (!/^#[0-9a-f]{6}$/i.test(fill) || contrast('#FFFFFF', fill) >= 4.5) return '#FFFFFF';
  const alt = page && /^#[0-9a-f]{6}$/i.test(page) ? page : '#0B1F3A';
  return contrast(alt, fill) >= contrast('#0B1F3A', fill) ? alt : '#0B1F3A';
}

// ───────────────────────────────────────────────── style resolution
const safe = (s: string): string => s.replace(/[^a-zA-Z0-9_-]/g, '-');

export const nodeStyleKey = (n: DNode): string => n.styleKey ?? n.kind;
export const edgeStyleKey = (e: DEdge): string => e.styleKey ?? 'default';

/**
 * A key the document theme has no entry for falls back to the document's own
 * `process` style, exactly as the canvas (`NodeView.resolveNodeStyle`) and
 * the label planner (`autosize.resolveNodeStyle`) do. It used to fall back to
 * the *reference* theme's style first, so every stencil kind without a theme
 * entry (ERD entities, UML classes) exported in Classic type and shadows on a
 * Technical or dark document while the screen showed the document's own
 * (VISUAL-1). The reference theme is the last resort for a theme without a
 * `process` entry.
 */
function themeNode(theme: Theme, key: string, kind: string): NodeStyle {
  return theme.node[key] ?? theme.node[kind] ?? theme.node.process ?? THEME.node[kind] ?? THEME.node.process;
}
function themeEdge(theme: Theme, key: string): EdgeStyle {
  return theme.edge[key] ?? theme.edge.default ?? THEME.edge.default;
}

/** class-level style (theme only) */
function classNodeStyle(theme: Theme, n: DNode): NodeStyle {
  return { ...THEME.node[n.kind], ...themeNode(theme, nodeStyleKey(n), n.kind) };
}
/** fully resolved style (theme + per-node override) */
function nodeStyle(theme: Theme, n: DNode): NodeStyle {
  return { ...classNodeStyle(theme, n), ...(n.style ?? {}) };
}
function classEdgeStyle(theme: Theme, e: DEdge): EdgeStyle {
  return { ...THEME.edge.default, ...themeEdge(theme, edgeStyleKey(e)) };
}
function edgeStyle(theme: Theme, e: DEdge): EdgeStyle {
  return { ...classEdgeStyle(theme, e), ...(e.style ?? {}) };
}

const dash = (s: LineStyle | undefined, w: number): string | null =>
  edgeDashArray(s, w) ?? null;

// ───────────────────────────────────────────────── arrow markers
const hex = (c: string): string => safe(c.replace('#', '')).toLowerCase();
const markerId = (head: ArrowHead, colour: string): string => `mk-${head}-${hex(colour)}`;

/**
 * `refX` is the glyph's own tip, so the arrow's point lands exactly on the end
 * of the connector — which now sits on the shape's real outline. Shared,
 * glyph for glyph, with `ARROW_GLYPHS` in `canvas/EdgeView.tsx`.
 */
function markerDef(head: ArrowHead, colour: string): string {
  if (isStencilHead(head)) return stencilMarkerDef(head, colour);
  colour = attrSafe(colour);
  const id = markerId(head, colour);
  const open = (mw: number, refX: number) =>
    `<marker id="${id}" viewBox="0 0 10 10" refX="${refX}" refY="5" markerWidth="${mw}" ` +
    `markerHeight="${mw}" markerUnits="userSpaceOnUse" orient="auto-start-reverse">`;
  switch (head) {
    case 'arrow':
      return open(8, 9.8) +
        `<path d="M0,1.2 L9.8,5 L0,8.8 z" fill="${colour}" stroke="none"/></marker>`;
    case 'triangle':
      return open(8, 9.8) +
        `<path d="M0.4,0.9 L9.8,5 L0.4,9.1 z" fill="${colour}" stroke="none"/></marker>`;
    case 'open':
      return open(8, 9.2) +
        `<path d="M0.6,1.4 L9.2,5 L0.6,8.6" fill="none" stroke="${colour}" stroke-width="1.5"/></marker>`;
    case 'diamond':
      return open(9, 9.8) +
        `<path d="M0.2,5 L5,1.6 L9.8,5 L5,8.4 z" fill="${colour}" stroke="none"/></marker>`;
    case 'circle':
      return open(7, 8.8) +
        `<circle cx="5.4" cy="5" r="3.4" fill="${colour}" stroke="none"/></marker>`;
    case 'bar':
      return open(7, 8.6) +
        `<path d="M8.6,1 L8.6,9" fill="none" stroke="${colour}" stroke-width="2"/></marker>`;
    default:
      return '';
  }
}

const markerRef = (head: ArrowHead | undefined, colour: string | undefined): string =>
  !head || head === 'none' ? 'none' : `url(#${markerId(head, colour ?? '#456079')})`;

/** `#RRGGBB` at an alpha, for the banner pill's held-back outline. */
function fadeInk(colour: string, alpha: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(colour);
  if (!m) return colour;
  const v = parseInt(m[1], 16);
  return `rgba(${(v >> 16) & 255},${(v >> 8) & 255},${v & 255},${alpha})`;
}

// ───────────────────────────────────────────────── the <style> block
const cssStr = (s: string): string =>
  s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/</g, '\\3c ').replace(/[\r\n]/g, '');

function legendHighlightCss(doc: Doc): string {
  const raw = (doc.meta as { legend?: unknown } | undefined)?.legend;
  if (!Array.isArray(raw) || !raw.length) return '';
  const rules: string[] = [];
  const seen = new Set<string>();
  const KIND: Record<string, string> = {
    start: 'start', proc: 'process', process: 'process', dec: 'decision', decision: 'decision',
    gate: 'gate', end: 'end', stop: 'stop', data: 'data', store: 'store', note: 'note',
  };
  const EDGE: Record<string, string> = {
    e: 'default', eyes: 'pass', eno: 'fail', eback: 'retry', edash: 'async',
  };
  for (const item of raw) {
    if (rules.length >= 200) break;
    if (Array.isArray(item) && typeof item[0] === 'string') {
      const k = item[0];
      if (EDGE[k]) {
        const ek = cssStr(EDGE[k]);
        if (seen.has(`e:${ek}`)) continue;
        seen.add(`e:${ek}`);
        rules.push(
          `  svg:has([data-legend-edge="${ek}"]:hover) [data-edge-id]:not(:has(.e-${ek})) { opacity: .22; }`,
          `  svg:has([data-legend-edge="${ek}"]:hover) [data-node-id] { opacity: .35; }`,
        );
      } else {
        const nk = cssStr(KIND[k] ?? 'process');
        if (seen.has(`k:${nk}`)) continue;
        seen.add(`k:${nk}`);
        rules.push(
          `  svg:has([data-legend-kind="${nk}"]:hover) [data-node-id]:not([data-kind="${nk}"]):not([data-kind="group"]):not([data-kind="lane"]):not([data-kind="plane"]) { opacity: .25; }`,
          `  svg:has([data-legend-kind="${nk}"]:hover) [data-node-id][data-kind="${nk}"] { opacity: 1; filter: drop-shadow(0 0 4px rgba(15,76,129,.45)); }`,
        );
      }
    }
  }
  return rules.join('\n');
}

function safeCssVal(v: string): string {
  return /["';<>`\r\n\\]|expression\s*\(|javascript:/i.test(v) ? 'none' : v.trim();
}

function styleBlock(theme: Theme, bg: string, embedFonts: boolean, bar: TitleBarPaint | null, doc?: Doc, includeFlowCss = false, seqCss = ''): string {
  const L: string[] = [];
  if (embedFonts) L.push(`  ${FONT_FACES_MARK}`);
  L.push(`  .bg           { fill:${bg}; }`);
  // Title-bar ink. With no `doc.titleBar` these are the literals this file has
  // always emitted; with one they come from `branding/titleBar.ts`, which is
  // also what the canvas and `figBanner` read — one paint, three renderers.
  const ink = bar ? titleBarInks(bar) : null;
  L.push(`  .banner-bg    { fill:url(#gBanner); }`);
  L.push(`  .banner-kick  { fill:${ink?.kicker ?? '#5EDCF5'}; font:700 13px ${FONT_STACK};`);
  L.push(`                  letter-spacing:2.4px; text-transform:uppercase; }`);
  L.push(`  .banner-ttl   { fill:${ink?.title ?? '#FFFFFF'}; font:700 27px ${FONT_STACK}; letter-spacing:-0.5px; }`);
  L.push(`  .banner-badge { fill:none; stroke:${ink ? fadeInk(ink.badge, 0.45) : 'rgba(191,217,236,.45)'}; stroke-width:1; }`);
  L.push(`  .banner-btxt  { fill:${ink?.badge ?? '#BFD9EC'}; font:700 11px ${FONT_STACK}; letter-spacing:1.3px; }`);
  L.push('');
  L.push('  /* ---- nodes ---- */');
  L.push('  .n            { stroke-width:1.6; }');

  for (const key of Object.keys(theme.node)) {
    const s: NodeStyle = { ...THEME.node[key], ...theme.node[key] };
    const bits = [
      `fill:${s.fill ?? '#FFFFFF'}`,
      `stroke:${s.stroke ?? 'none'}`,
      `stroke-width:${s.strokeWidth ?? 1.6}`,
    ];
    const fo = fillOpacityAttr(s);
    if (fo !== undefined) bits.push(`fill-opacity:${fo}`);
    const da = dash(s.strokeStyle, s.strokeWidth ?? 1.6);
    if (da) bits.push(`stroke-dasharray:${da}`);
    if (s.opacity !== undefined) bits.push(`opacity:${s.opacity}`);
    L.push(`  .n-${safe(key).padEnd(11)}{ ${bits.join('; ')}; }`);
    L.push(`  .t-${safe(key).padEnd(11)}{ font:${s.fontWeight ?? 700} ${s.fontSize ?? 15.5}px ` +
           `${FONT_STACK}; fill:${s.color ?? '#0B1F3A'}; }`);
    L.push(`  .b-${safe(key).padEnd(11)}{ font:400 ${s.bodySize ?? 12.6}px ` +
           `${FONT_STACK}; fill:${s.bodyColor ?? '#4B5C6E'}; }`);
  }

  L.push('');
  L.push('  /* ---- edges ---- */');
  for (const key of Object.keys(theme.edge)) {
    const s: EdgeStyle = { ...THEME.edge.default, ...theme.edge[key] };
    const bits = [
      'fill:none',
      `stroke:${s.stroke ?? '#456079'}`,
      `stroke-width:${s.strokeWidth ?? 2}`,
      'stroke-linecap:round',
      'stroke-linejoin:round',
    ];
    const da = dash(s.strokeStyle, s.strokeWidth ?? 2);
    if (da) bits.push(`stroke-dasharray:${da}`);
    if (s.opacity !== undefined) bits.push(`opacity:${s.opacity}`);
    bits.push(`marker-end:${markerRef(s.end, s.stroke)}`);
    bits.push(`marker-start:${markerRef(s.start, s.stroke)}`);
    L.push(`  .e-${safe(key).padEnd(11)}{ ${bits.join('; ')}; }`);
    L.push(`  .l-${safe(key).padEnd(11)}{ font:${edgeLabelWeight(s)} ` +
           `${s.fontSize ?? 11.5}px ${FONT_STACK}; fill:${s.color ?? '#33465A'}; }`);
  }

  L.push('');
  L.push('  /* ---- chrome ---- */');
  L.push(`  .e-lbl-bg     { fill:${bg === 'none' ? theme.canvasBg : bg}; opacity:${EDGE_CHIP_OPACITY}; }`);
  L.push(`  .badge-c      { fill:${theme.node.process?.stroke ?? '#0F4C81'}; }`);
  L.push(`  .badge-t      { font:800 11px ${FONT_STACK}; fill:#FFFFFF; }`);
  L.push('  .flag         { fill:#FEF3C7; stroke:#F0CE7A; stroke-width:1; }');
  L.push('  .flag-c       { fill:#FEE2E2; stroke:#F0B0B0; stroke-width:1; }');
  L.push(`  .flag-t       { font:800 10px ${FONT_STACK}; fill:#92400E; letter-spacing:.5px; }`);
  L.push(`  .flag-tc      { font:800 10px ${FONT_STACK}; fill:#991B1B; letter-spacing:.5px; }`);
  L.push('  .lane-hdr     { fill:url(#gActor); }');
  L.push(`  .lane-htxt    { font:700 13px ${FONT_STACK}; fill:#FFFFFF; }`);
  L.push(`  .lane-hsub    { font:400 10px ${FONT_STACK}; fill:#9FC1DC; }`);
  // the operator word in white on the tab — unless the palette's tab is a
  // light one (Midnight: #E6EDF5), where white text vanished (VISUAL-1)
  const tabFill = theme.node.fragment?.color ?? '#6D28D9';
  L.push(`  .frag-tab     { fill:${tabFill}; }`);
  L.push(`  .frag-txt     { font:800 10px ${FONT_STACK}; fill:${inkOn(tabFill, theme.canvasBg)}; letter-spacing:.8px; }`);
  L.push(`  .frag-lbl     { font:600 11px ${FONT_STACK}; fill:${theme.node.fragment?.color ?? '#4C2A96'}; }`);
  L.push(`  .legend-t     { font:500 11px ${FONT_STACK}; fill:#4B5C6E; }`);
  L.push('  .rule         { stroke:#E2E8F0; stroke-width:1; }');
  L.push(`  .ref-wm       { font:800 96px ${FONT_STACK}; fill:#0B1F3A; letter-spacing:2px; }`);
  L.push(`  .note         { font:400 ${NOTE_FS}px ${FONT_STACK}; fill:#64748B; }`);
  const legCss = doc ? legendHighlightCss(doc) : '';
  if (legCss) L.push(legCss);
  if (includeFlowCss) L.push(FLOW_KEYFRAMES_CSS.trim());
  if (seqCss) L.push(seqCss);
  const cssText = L.join('\n').replace(/<\/style/gi, '<\\/style');
  return `<style>\n${cssText}\n</style>`;
}

// ───────────────────────────────────────────────── defs
function defsBlock(
  theme: Theme, markers: string[], gradients: string[] = [], bar: TitleBarPaint | null = null,
): string {
  const start = theme.node.start?.fill ?? '#0B1F3A';
  const actor = theme.node.actor?.fill ?? '#123A63';
  // The document's own title-bar paint wins over the theme-derived house bar.
  const barStops = bar
    ? titleBarStops(bar).map(([off, c]) => `    <stop offset="${num(off * 100)}%" stop-color="${esc(c)}"/>`)
    : [`    <stop offset="0%" stop-color="${esc(start)}"/>`,
       `    <stop offset="46%" stop-color="${esc(actor)}"/>`,
       '    <stop offset="100%" stop-color="#0E4C6B"/>'];
  return [
    '<defs>',
    '  <linearGradient id="gBanner" x1="0" y1="0" x2="1" y2="0.5">',
    ...barStops,
    '  </linearGradient>',
    '  <linearGradient id="gActor" x1="0" y1="0" x2="0.6" y2="1">',
    `    <stop offset="0%" stop-color="${esc(start)}"/>`,
    `    <stop offset="100%" stop-color="${esc(actor)}"/>`,
    '  </linearGradient>',
    '  <radialGradient id="gGlow" cx="0.5" cy="0.5" r="0.5">',
    '    <stop offset="0%" stop-color="#22D3EE" stop-opacity="0.30"/>',
    '    <stop offset="100%" stop-color="#22D3EE" stop-opacity="0"/>',
    '  </radialGradient>',
    '  <filter id="shadow" x="-20%" y="-20%" width="140%" height="150%">',
    '    <feDropShadow dx="0" dy="3" stdDeviation="4" flood-color="#0B1F3A" flood-opacity="0.13"/>',
    '  </filter>',
    ...markers.map((m) => '  ' + m),
    // Per-node gradient fills. Produced by `colour/gradient.ts` from the very
    // same node list the canvas hands to its own <defs> overlay, and keyed by a
    // hash of the gradient itself, so identical gradients share one definition
    // and the exported markup is byte-identical to the canvas's.
    ...gradients.map((g) => '  ' + g),
    '</defs>',
  ].join('\n');
}

// ───────────────────────────────────────────────── text helpers
type Anchor = 'start' | 'middle' | 'end';
const anchorOf = (a: NodeStyle['align']): Anchor =>
  a === 'left' ? 'start' : a === 'right' ? 'end' : 'middle';

function tspans(
  lines: string[], x: number, y0: number, lh: number, cls: string, anchor: Anchor, style = '',
): string {
  if (!lines.length) return '';
  const inner = lines
    .map((ln, i) => `<tspan x="${num(x)}" y="${num(y0 + i * lh)}">${esc(ln)}</tspan>`)
    .join('');
  const sa = style ? ` style="${style}"` : '';
  return `<text class="${cls}" text-anchor="${anchor}"${sa}>${inner}</text>`;
}

/** per-node text overrides the shared class cannot carry */
function textOverride(o: NodeStyle | undefined, body: boolean): string {
  if (!o) return '';
  const bits: string[] = [];
  const size = body ? o.bodySize : o.fontSize;
  const colour = body ? o.bodyColor : o.color;
  if (size !== undefined) bits.push(`font-size:${size}px`);
  if (!body && o.fontWeight !== undefined) bits.push(`font-weight:${o.fontWeight}`);
  if (colour !== undefined) bits.push(`fill:${colour}`);
  if (o.fontFamily !== undefined) bits.push(`font-family:${fontStack(o.fontFamily)}`);
  return bits.join(';');
}

// ───────────────────────────────────────────────── nodes
function badgeChip(n: DNode, r: Rect, atRight = false): string {
  // a legacy note number (shape data `Note #`) is drawn by the notes layer as a marker instead
  if (!n.badge || badgeIsLegacyNote(n)) return '';
  const b = resolveBadgeLayout({ ...n, x: r.x, y: r.y, w: r.w, h: r.h }, atRight);
  if (!b) return '';
  const hasCustomFill = n.badgeStyle?.color ? ` style="fill:${esc(b.fill)}"` : '';
  const hasCustomText = n.badgeStyle?.textColor ? `fill:${esc(b.textColor)};` : '';
  if (b.kind === 'circle') {
    const tStyle = (hasCustomText || b.fontSize !== 11) ? ` style="${hasCustomText}font-size:${num(b.fontSize)}px;font-weight:${b.fontWeight}"` : '';
    return `<circle cx="${num(b.cx)}" cy="${num(b.cy)}" r="${num(b.r)}" class="badge-c"${hasCustomFill}/>` +
           `<text x="${num(b.cx)}" y="${num(b.cy + b.fontSize * 0.327)}" class="badge-t" text-anchor="middle"${tStyle}>` +
           `${esc(b.text)}</text>`;
  }
  return `<rect x="${num(b.x)}" y="${num(b.y)}" width="${num(b.w)}" height="${num(b.h)}" rx="${num(b.r)}" class="badge-c"${hasCustomFill}/>` +
         `<text x="${num(b.cx)}" y="${num(b.cy + b.fontSize * 0.35)}" class="badge-t" text-anchor="middle" style="${hasCustomText}font-size:${num(b.fontSize)}px;font-weight:${b.fontWeight}">` +
         `${esc(b.text)}</text>`;
}

function flagChip(n: DNode, r: Rect): string {
  if (!n.flag) return '';
  const label = '⚠ ' + n.flag.text;
  const w = label.length * 5.9 + 14;
  const x = r.x + 10, y = r.y + r.h - 24;
  const box = n.flag.critical ? 'flag-c' : 'flag';
  const txt = n.flag.critical ? 'flag-tc' : 'flag-t';
  return `<rect x="${num(x)}" y="${num(y)}" width="${num(w)}" height="17" rx="4" class="${box}"/>` +
         `<text x="${num(x + w / 2)}" y="${num(y + 12)}" class="${txt}" text-anchor="middle">` +
         `${esc(label)}</text>`;
}

/**
 * Rich / placed labels.
 *
 * Anything that is not a plain `inside` label is laid out by the shared
 * `labelGeometry` pass — the very same call the canvas makes — and written out
 * with explicit presentation attributes, so the exported file reproduces the
 * screen exactly, knock-out chip included.
 */
function needsRichLabel(n: DNode, st: NodeStyle): boolean {
  return (st.labelPlacement ?? 'inside') !== 'inside'
    // a see-through fill makes the ink depend on what is *behind* the shape,
    // which only `labelGeometry` knows; the legacy path would paint the class
    // colour and disagree with the canvas
    || fillAlpha(st) < 1
    // auto-fit solves the drawn size inside `labelGeometry`; the legacy path
    // has its own ad-hoc shrink loop and would disagree with the canvas
    || autoFitMode(st) !== 'off'
    || st.textCase !== undefined && st.textCase !== 'none'
    || st.lineHeight !== undefined
    || st.letterSpacing !== undefined
    // hard newlines are honoured by the shared wrap, not by the legacy one
    || /\n/.test(n.text ?? '') || /\n/.test(n.body ?? '')
    || hasMarkup(n.text) || hasMarkup(n.body);
}

function runSpans(
  runs: RichRun[], x: number, y: number, accent: string, weight: number,
): string {
  return runs.map((r, i) => {
    const a = runAttrs(r, accent, weight);
    const bits: string[] = [];
    if (a.fontWeight) bits.push(`font-weight:${a.fontWeight}`);
    if (a.fontStyle) bits.push(`font-style:${a.fontStyle}`);
    if (a.textDecoration) bits.push(`text-decoration:${a.textDecoration}`);
    if (a.fontFamily) bits.push(`font-family:${fontStack(a.fontFamily)}`);
    if (a.fill) bits.push(`fill:${a.fill}`);
    const pos = i === 0 ? ` x="${num(x, 2)}" y="${num(y, 2)}"` : '';
    const sty = bits.length ? ` style="${bits.join(';')}"` : '';
    const span = `<tspan${pos}${sty}>${esc(r.text)}</tspan>`;
    const safe = r.href && /^(https?:|mailto:|#)/i.test(r.href.trim()) ? r.href.trim() : undefined;
    return safe ? `<a href="${esc(safe)}" target="_blank" rel="noopener noreferrer">${span}</a>` : span;
  }).join('');
}

function richNodeLabel(
  doc: Doc, n: DNode, st: NodeStyle, opts: { gutter?: number; box?: Rect } = {},
): string {
  const G = labelGeometry(n, st, {
    gutter: opts.gutter ?? 0,
    canvasBg: doc.theme.canvasBg,
    // identical to NodeView: only a see-through fill needs the search
    ground: fillAlpha(st) < 1 ? backdropFor(doc, n) : undefined,
    explicitColour: n.style?.color !== undefined,
  });
  if (!G.titleLines.length && !G.bodyLines.length) return '';
  const accent = doc.theme.palette?.[0] ?? '#0F4C81';
  const ls = G.letterSpacing;
  let out = '';

  if (G.chip) {
    out += `<rect x="${num(G.chip.x, 2)}" y="${num(G.chip.y, 2)}" width="${num(G.chip.w, 2)}" ` +
      `height="${num(G.chip.h, 2)}" rx="4" fill="${esc(doc.theme.canvasBg)}" opacity="0.96"/>`;
  }

  const block = (
    lines: RichRun[][], y0: number, lh: number, size: number, weight: number, colour: string,
  ): string => {
    if (!lines.length) return '';
    const style = [
      st.fontFamily ? `font-family:${fontStack(st.fontFamily)}` : '',
      `font-size:${num(size, 2)}px`,
      `font-weight:${weight}`,
      `fill:${colour}`,
      ls ? `letter-spacing:${num(ls, 2)}px` : '',
    ].filter(Boolean).join(';');
    const inner = lines
      .map((line, i) => runSpans(line, G.tx, y0 + i * lh, accent, weight))
      .join('');
    return `<text text-anchor="${G.anchor}" style="${attrSafe(style)}">${inner}</text>`;
  };

  out += block(G.titleLines, G.titleY, G.titleLH, G.titleSize, st.fontWeight ?? 700, G.colour);
  out += block(G.bodyLines, G.bodyY, G.bodyLH, G.bodySize, 400, G.bodyColour);
  return out;
}

function nodeLabel(n: DNode, st: NodeStyle, key: string, labelRect?: Rect): string {
  const r: Rect = { x: n.x, y: n.y, w: n.w, h: n.h };
  const box = labelRect ?? shapeInset(n.kind, r);
  const fs0 = st.fontSize ?? 15.5;
  const bs0 = st.bodySize ?? 12.6;
  const anchor = anchorOf(st.align);
  const tx = anchor === 'start' ? box.x : anchor === 'end' ? box.x + box.w : box.x + box.w / 2;

  // shrink-to-fit: never let a label spill out of its own shape
  let scale = 1;
  let tLines: string[] = [];
  let bLines: string[] = [];
  let fs = fs0, bs = bs0, tlh = titleLineHeight(fs0), blh = bodyLineHeight(bs0);
  for (let pass = 0; pass < 9; pass++) {
    fs = fs0 * scale; bs = bs0 * scale;
    tlh = titleLineHeight(fs); blh = bodyLineHeight(bs);
    tLines = n.text ? wrapText(n.text, box.w, fs, st.fontWeight ?? 700) : [];
    bLines = n.body ? wrapText(n.body, box.w, bs, 400) : [];
    const need = tLines.length * tlh + (bLines.length ? bLines.length * blh + 5 : 0);
    if (need <= box.h || scale <= 0.72) break;
    scale *= 0.94;
  }
  if (!tLines.length && !bLines.length) return '';
  const tOv = [textOverride(n.style, false), scale < 1 ? `font-size:${num(fs, 2)}px` : '']
    .filter(Boolean).join(';');
  const bOv = [textOverride(n.style, true), scale < 1 ? `font-size:${num(bs, 2)}px` : '']
    .filter(Boolean).join(';');

  let out = '';
  if (CONTAINER_KINDS.has(n.kind) || st.valign === 'top') {
    let y = box.y + fs * 0.86;
    out += tspans(tLines, tx, y, tlh, `t-${safe(key)}`, anchor, tOv);
    y += tLines.length * tlh + (tLines.length ? 4 : 0);
    out += tspans(bLines, tx, y + bs * 0.8, blh, `b-${safe(key)}`, anchor, bOv);
    return out;
  }

  // vertically centred title + body block (matches the A9 generator exactly)
  let cy = box.y + box.h / 2;
  if (n.flag) cy -= 10;
  if (bLines.length) {
    const th = tLines.length * tlh;
    const bh = bLines.length * blh;
    const y0 = cy - (th + bh + 5) / 2 + fs * 0.968;
    out += tspans(tLines, tx, y0, tlh, `t-${safe(key)}`, anchor, tOv);
    out += tspans(bLines, tx, y0 + th + 5, blh, `b-${safe(key)}`, anchor, bOv);
  } else {
    const y0 = cy - (tLines.length - 1) * tlh / 2 + fs * 0.387;
    out += tspans(tLines, tx, y0, tlh, `t-${safe(key)}`, anchor, tOv);
  }
  return out;
}

function laneHeader(n: DNode, r: Rect): string {
  if (!n.text) return '';
  const hw = Math.min(145, Math.max(90, r.w * 0.14));
  const cy = r.y + r.h / 2;
  const sub = n.body ? wrapText(n.body, hw - 30, 10, 400) : [];
  let out = `<rect x="${num(r.x + 1)}" y="${num(r.y + 1)}" width="${num(hw)}" ` +
            `height="${num(r.h - 2)}" class="lane-hdr"/>`;
  const ty = sub.length ? cy - 5 : cy + 4;
  out += `<text x="${num(r.x + 16)}" y="${num(ty)}" class="lane-htxt">${esc(n.text)}</text>`;
  if (sub.length) out += tspans(sub, r.x + 16, cy + 12, 12, 'lane-hsub', 'start');
  return out;
}

/**
 * The `ALT — …` tab of a fragment. Geometry comes from `fragmentTab` so the
 * tab, the shape's decoration and the label gutter always agree; the tag font
 * shrinks with the tab so it never spills out of a small frame.
 */
function fragmentLabel(n: DNode, r: Rect): string {
  if (!n.text) return '';
  if (n.styleKey === 'operand') {
    // an `else`/`and` band: its condition under the divider, at the left
    const box = operandInset(r);
    const shown = wrapText(n.text, box.w, 11, 600)[0] ?? '';
    return `<text x="${num(box.x)}" y="${num(box.y + 11)}" class="frag-lbl">${esc(shown)}</text>`;
  }
  const t = fragmentTag(r, n.text);
  const { tag, rest, fs } = t;
  const tabW = t.w, slope = t.slope;

  let out = `<path d="M${num(r.x)},${num(r.y + 0.5)} h${num(tabW)} v${num(t.straight)} ` +
            `l${num(-slope)},${num(t.h - t.straight)} h${num(-(tabW - slope))} z" class="frag-tab"/>`;
  out += `<text x="${num(t.textX)}" y="${num(r.y + t.h * 0.5 + fs * 0.36)}" ` +
         `class="frag-txt" style="font-size:${num(fs, 2)}px">${esc(tag)}</text>`;
  if (rest) {
    const lx = r.x + tabW + Math.min(13, Math.max(5, r.w * 0.03));
    const room = r.x + r.w - 6 - lx;
    if (room > 20) {
      const lines = wrapText(rest, room, 11, 600);
      const shown = lines.length > 1 ? (lines[0] ?? '').replace(/\s+$/, '') + '…' : (lines[0] ?? '');
      out += `<text x="${num(lx)}" y="${num(r.y + t.h * 0.78)}" class="frag-lbl">${esc(shown)}</text>`;
    }
  }
  return out;
}

const PAR: Record<string, string> = {
  contain: 'xMidYMid meet', cover: 'xMidYMid slice', fill: 'none',
};

/** Resolve `image.src`, following `asset:<id>` into `doc.meta.assets`, rejecting unsafe URIs. */
function nodeImageHref(doc: Doc, n: DNode): string | undefined {
  const im = n.image;
  if (!im?.src) return undefined;
  let resolved: string | undefined;
  if (!im.src.startsWith('asset:') && !im.assetId) {
    resolved = im.src;
  } else {
    const id = im.assetId ?? im.src.slice(6);
    const table = (doc.meta?.assets ?? {}) as Record<string, { src?: string }>;
    resolved = table[id]?.src ?? (im.src.startsWith('asset:') ? undefined : im.src);
  }
  return resolved && isSafeImageUri(resolved) ? resolved : undefined;
}

/**
 * Per-side accent borders for one node, as SVG.
 *
 * Every number comes from `borderSegments` — the same call `canvas/NodeView.tsx`
 * makes — so the exported bar is the bar on screen. Nothing here is computed;
 * the `d` string arrives finished, which is what makes the two renderers
 * incapable of rounding differently. An outline that is not an axis-aligned
 * rect yields no segments at all, by design.
 */
function sideBorders(st: NodeStyle, r: Rect, d: string): string {
  let out = '';
  for (const b of borderSegments(st, r, d)) {
    out += `<path d="${b.d}" fill="none" stroke="${esc(b.color)}" ` +
      `stroke-width="${b.width}" stroke-linecap="butt"` +
      `${b.dash ? ` stroke-dasharray="${b.dash}"` : ''} data-border="${b.side}"/>`;
  }
  return out;
}

function renderNode(doc: Doc, n: DNode): string {
  const key = nodeStyleKey(n);
  const cls = safe(theKey(doc.theme, key, n.kind));
  const st = nodeStyle(doc.theme, n);
  const base = classNodeStyle(doc.theme, n);
  const r: Rect = { x: n.x, y: n.y, w: n.w, h: n.h };

  // per-node overrides that the class cannot express
  const inline: string[] = [];
  if (n.style?.fill && n.style.fill !== base.fill) inline.push(`fill:${safeCssVal(n.style.fill)}`);
  if (n.style?.stroke && n.style.stroke !== base.stroke) inline.push(`stroke:${safeCssVal(n.style.stroke)}`);
  if (n.style?.strokeWidth !== undefined) inline.push(`stroke-width:${num(n.style.strokeWidth)}`);
  if (n.style?.strokeStyle && n.style.strokeStyle !== base.strokeStyle) {
    const sw = n.style.strokeWidth ?? base.strokeWidth ?? 1.6;
    const da = dash(n.style.strokeStyle, sw);
    if (da) inline.push(`stroke-dasharray:${da}`);
  }
  // node opacity fades the whole node — outline, picture and label — on the
  // wrapping group (`wrapNode`), the way NodeView fades its <g>
  // a picture is the node's content: let the theme's placeholder plate drop away
  // so transparent PNGs export as transparent (an explicit override still wins)
  const plate = ((n.kind === 'image' || n.kind === 'icon' || n.kind === 'cloudTile') && !!n.image?.src) || n.kind === 'chart';
  if (plate) {
    if (!n.style?.fill) inline.push('fill:none');
    if (!n.style?.stroke) inline.push('stroke:none');
  }
  // Fill transparency, written as the *effective* value rather than as a diff
  // of the override: the class may carry a `fill-opacity` the node overrides
  // back to opaque, and only an explicit `1` cancels an inherited one. The
  // effective style is the one the canvas resolves, so the two cannot drift.
  const effFill = plate && !n.style?.fill ? 'none' : (st.fill ?? '#FFFFFF');
  const wantFo = fillOpacityAttr({ ...st, fill: effFill });
  const classFo = fillOpacityAttr(base);
  if (wantFo !== classFo) inline.push(`fill-opacity:${wantFo ?? 1}`);
  const styleAttr = inline.length ? ` style="${esc(inline.join(';'))}"` : '';
  const filter = st.shadow ? ' filter="url(#shadow)"' : '';

  // pictures: the whole graphic for image/icon nodes, a small glyph beside the
  // label everywhere else. Mirrors NodeView so exports match the canvas.
  const picture = nodeImageHref(doc, n);
  const asGraphic = !!picture && (n.kind === 'image' || n.kind === 'icon' || n.kind === 'cloudTile' || st.iconOnly === true);

  let body = '';
  if (n.kind === 'lane') {
    const dLane = shapePath(n.kind, r, st.radius);
    body += `<path d="${dLane}" class="n n-${cls}"${styleAttr}${filter}/>`;
    body += sideBorders(st, r, dLane);
    body += laneHeader(n, r);
  } else if (n.kind === 'text') {
    body += needsRichLabel(n, st) ? richNodeLabel(doc, n, st) : nodeLabel(n, st, cls);
    return wrapNode(n, body);
  } else if (n.kind === 'chart') {
    // the same fragment the canvas draws (`chart/render.ts`); the node's text
    // is the chart's title, drawn by ECharts, so no label is laid out here
    const d = shapePath(n.kind, r, st.radius);
    if (d) body += `<path d="${d}" class="n n-${cls}"${styleAttr}${filter}/>`;
    body += sideBorders(st, r, d);
    body += chartBody(doc, n);
    body += badgeChip(n, r) + flagChip(n, r);
    return wrapNode(n, body);
  } else {
    const d = shapePath(n.kind, r, st.radius);
    if (d) body += `<path d="${d}" class="n n-${cls}"${styleAttr}${filter}/>`;
    body += sideBorders(st, r, d);
    const decor = SHAPES[n.kind]?.decor;
    if (decor) {
      body += `<g class="n n-${cls}" style="fill:none" color="${esc(st.stroke ?? '#0B1F3A')}">` +
              decor(r) + '</g>';
    }
  }

  if (picture && asGraphic) {
    // Same box the canvas uses (NodeView: a 4px inset for `icon`), so the
    // exported glyph is the size that is on screen. The caption is NOT carved
    // out of the node here — `labelGeometry` puts an icon's caption in a strip
    // outside the rect, and both renderers now share that.
    const g = n.kind === 'cloudTile'
      ? iconTileIconBox(r)
      : n.kind === 'icon'
        ? { x: r.x + 4, y: r.y + 4, w: Math.max(4, r.w - 8), h: Math.max(4, r.h - 8) }
        : r;
    body += `<image href="${esc(picture)}" x="${num(g.x)}" y="${num(g.y)}" ` +
            `width="${num(g.w)}" height="${num(g.h)}" ` +
            `preserveAspectRatio="${PAR[n.image?.fit ?? 'contain'] ?? PAR.contain}"/>`;
  } else if (picture) {
    const box = shapeInset(n.kind, r);
    const isCont = CONTAINER_KINDS.has(n.kind);
    const badgeSz = isCont ? 28 : 20;
    const bx = isCont ? r.x + 2 : box.x;
    const by = isCont ? (st.valign === 'bottom' ? r.y + r.h - badgeSz - 2 : r.y + 2) : box.y + 2;
    body += `<image href="${esc(picture)}" x="${num(bx)}" y="${num(by)}" ` +
            `width="${badgeSz}" height="${badgeSz}" preserveAspectRatio="xMidYMid meet"/>`;
  }

  if (n.kind === 'fragment') body += fragmentLabel(n, r);
  else if (n.kind !== 'lane') {
    if ((n.kind === 'icon' || n.kind === 'cloudTile') && asGraphic) {
      body += `<title>${esc(n.text ?? n.image?.alt ?? 'Icon')}</title>`;
    }
    const box = shapeInset(n.kind, r);
    const isCont = CONTAINER_KINDS.has(n.kind);
    const badgeSz = isCont ? 28 : 20;
    const badgeGutter = picture && !asGraphic
      ? (isCont ? Math.max(8, r.x + 2 + badgeSz + 6 - box.x) : 27)
      : 0;
    // Icons go down the shared rich path like everything else: the canvas and
    // the exporter must agree, and `labelGeometry` is the one place that knows
    // where an icon's caption sits.
    body += (needsRichLabel(n, st) || ((n.kind === 'icon' || n.kind === 'cloudTile') && asGraphic))
      ? richNodeLabel(doc, n, st, { gutter: badgeGutter })
      : nodeLabel(n, st, cls);
  }

  body += badgeChip(n, r, !!picture && !asGraphic);
  body += flagChip(n, r);
  return wrapNode(n, body);
}

/** the class actually emitted for a node — falls back when the key is unknown */
function theKey(theme: Theme, key: string, kind: string): string {
  if (theme.node[key]) return key;
  if (theme.node[kind]) return kind;
  return 'process';
}

function wrapNode(n: DNode, body: string): string {
  if (!body) return '';
  const rot = n.rotation
    ? ` transform="rotate(${num(n.rotation)} ${num(n.x + n.w / 2)} ${num(n.y + n.h / 2)})"`
    : '';
  const op = n.style?.opacity;
  const fade = op !== undefined && op < 1 ? ` opacity="${num(Math.max(0, op), 3)}"` : '';
  return `<g data-node-id="${esc(n.id)}" data-kind="${esc(n.kind)}"${rot}${fade}>${body}</g>`;
}

// ───────────────────────────────────────────────── edges
const isSeqAnchor = (nodes: Record<string, DNode>, id?: string): boolean =>
  !!id && !!nodes[id] && (nodes[id].kind === 'lifeline' || nodes[id].kind === 'activation');

/**
 * Geometry for an edge, always via `routeEdge` so exported paths are identical
 * to the on-screen ones. Sequence messages (lifeline ↔ lifeline) carry their
 * full polyline in `waypoints`; those points, not the lifeline mid-port, are
 * the real endpoints.
 */
export function edgeGeometry(edge: DEdge, nodes: Record<string, DNode>, edges?: DEdge[]) {
  const wp = edge.waypoints ?? [];
  if (edge.routing === 'straight' && wp.length >= 2 &&
      (isSeqAnchor(nodes, edge.from.node) || isSeqAnchor(nodes, edge.to.node))) {
    const e2: DEdge = {
      ...edge,
      from: { point: wp[0] },
      to: { point: wp[wp.length - 1] },
      waypoints: wp.slice(1, -1),
    };
    return routeEdge(e2, nodes);
  }
  // Match the canvas: unless the document opts out, the exporter uses the same
  // obstacle-avoiding router, so a printed diagram never shows a connector
  // crossing a shape that looks clean on screen.
  return routeEdge(edge, nodes, {
    obstacles: exportObstacles && exportObstacles.nodes === nodes ? exportObstacles.list : Object.values(nodes),
    avoid: smartRouteEnabled,
    // hand over the whole edge set so the exporter gets the same distributed
    // ports and separated lanes the canvas draws
    edges,
  });
}

/** The document's shapes as one array while `docToSvg` runs (see there). */
let exportObstacles: { nodes: Record<string, DNode>; list: DNode[] } | null = null;

/** Set per render by docToSvg from the resolved export options. */
let smartRouteEnabled = true;
export function setExportSmartRoute(on: boolean): void { smartRouteEnabled = on; }

/**
 * Crossing hops. The canvas draws them by default (`edgeJumps` in the editor
 * store), so the exporter does too — an export that differs from the screen is
 * a bug. `doc.exportOptions.edgeJumps` overrides it when the document says so.
 */
let edgeJumpsEnabled = true;
export function setExportEdgeJumps(on: boolean): void { edgeJumpsEnabled = on; }

/**
 * `Object.values(doc.edges)` built fresh inside a per-edge function defeats
 * every identity-keyed memo downstream — the whole-graph router then re-digests
 * the document once per connector. One array per document, reused.
 */
let edgeListCache: { src: Record<string, DEdge>; list: DEdge[] } | null = null;
function edgeList(doc: Doc): DEdge[] {
  if (!edgeListCache || edgeListCache.src !== doc.edges) {
    edgeListCache = { src: doc.edges, list: Object.values(doc.edges) };
  }
  return edgeListCache.list;
}

/**
 * The font a connector's label is set in, exactly as `renderEdge` sets it —
 * for a caller that must place the same chip without drawing it (the layout
 * compiler's scene, `layout/compiler/emit/scene.ts`).
 */
export function edgeLabelFont(doc: Doc, e: DEdge): { fs: number; weight: number } {
  const st = edgeStyle(doc.theme, e);
  return { fs: st.fontSize ?? 11.5, weight: edgeLabelWeight(st) };
}

/**
 * The chip itself comes from `style/edgeLabelGeometry`, which is also what the
 * canvas draws from: this used to be the only copy of the arithmetic and the
 * canvas approximated it, so a label sat in one place on screen and 10px
 * higher in the file.
 */
function labelChip(
  pts: Vec[], t: number, text: string, cls: string, fs: number, weight: number,
  paint: { fill: string; opacity: number } | null, defaultChipFill: string,
  nudge?: { dx: number; dy: number },
): { svg: string; rect: Rect } {
  const { rect, lines } = edgeLabelChip(pts, t, text, fs, weight, nudge);
  const cx = rect.x + rect.w / 2;
  const inner = lines
    .map((l, i) => `<tspan x="${num(cx)}" y="${num(rect.y + EDGE_LABEL_BASELINE + i * EDGE_LABEL_LH)}">${esc(l)}</tspan>`)
    .join('');
  // The default paint stays on the `.e-lbl-bg` class — which now carries the
  // canvas's own 0.94 alpha, so the file stops knocking a harder hole in
  // whatever the label crosses than the screen does. Only an edge style that
  // actually overrides the chip writes attributes, and `labelFill: 'none'`
  // drops the rect altogether.
  // Written as inline style: a presentation attribute loses to the class's
  // own `fill`/`opacity` in CSS, so an attribute override never showed
  // (VISUAL-1 — found when the frame-tinted chip came out page-coloured).
  const over: string[] = [];
  if (paint && paint.fill !== defaultChipFill) over.push(`fill:${esc(paint.fill)}`);
  if (paint && Math.abs(paint.opacity - EDGE_CHIP_OPACITY) > 1e-6) {
    over.push(`opacity:${num(paint.opacity, 2)}`);
  }
  const bg = paint
    ? `<rect x="${num(rect.x)}" y="${num(rect.y)}" width="${num(rect.w)}" height="${num(rect.h)}" rx="3" ` +
      `class="e-lbl-bg"${over.length ? ` style="${over.join(';')}"` : ''}/>`
    : '';
  return { rect, svg: `${bg}<text class="${cls}" text-anchor="middle">${inner}</text>` };
}

/**
 * One connector, in two paintable parts.
 *
 * A connector's LINE belongs under the shapes (or over them, when `z` lifts
 * it) — that is what makes a flow diagram read. Its LABEL does not: a label is
 * type, and type painted beneath a filled container is simply gone. Measured
 * on the bundled gallery, nineteen labels were partly or wholly hidden that
 * way, six of them completely — "OrderPlaced" under the *Request path* frame,
 * "read through" and "consume" under *State*.
 *
 * So the label is emitted separately and painted in a layer of its own above
 * every shape, while the line stays exactly where its `z` says. The canvas
 * splits `EdgeView` the same way and `docToSvg` below orders the two groups
 * identically — the parity this project is built on.
 */
function renderEdge(
  doc: Doc,
  e: DEdge,
  part: 'line' | 'label',
  flowAllowed?: ReadonlySet<string>,
  gapBg = '#FFFFFF',
  seqPlan?: { stages: Map<string, number>; maxStage: number; cycleSec: number } | null,
): string {
  const key = doc.theme.edge[edgeStyleKey(e)] ? edgeStyleKey(e) : 'default';
  const cls = safe(key);
  const st = edgeStyle(doc.theme, e);
  const base = classEdgeStyle(doc.theme, e);
  const edges = edgeList(doc);
  const routed = edgeGeometry(e, doc.nodes, edges);
  const points = routed.points;
  // the label needs the route, not the jumped path: hops are a line concern
  if (part === 'label') {
    if (!e.label || !routed.d) return '';
    const fs = st.fontSize ?? 11.5;
    // An unpinned label slides along its own route to the first position clear
    // of shapes, of this connector's handles and of every label already placed.
    const spot = labelSpotFor(e, {
      edges, nodes: doc.nodes,
      points: (x) => edgeGeometry(x, doc.nodes, edges).points,
      metrics: (x) => {
        const xs = edgeStyle(doc.theme, x);
        return { fs: xs.fontSize ?? 11.5, weight: edgeLabelWeight(xs) };
      },
      theme: doc.theme,
    });
    // the chip is painted in what is around it — a section frame's tint, not
    // the page — so it lifts the text off the lines without a pale patch
    const around = groundUnder(doc, edgeLabelChip(points, spot.t, e.label, fs, edgeLabelWeight(st), spot).rect);
    const chip = labelChip(points, spot.t, e.label, `l-${cls}`, fs, edgeLabelWeight(st),
      edgeChipPaint(st, around), doc.theme.canvasBg, spot);
    let lbl = chip.svg;
    // sequence figures number their messages — honour that when the doc says so
    const seq = (e.meta as { seq?: unknown } | undefined)?.seq;
    if (typeof seq === 'number' || typeof seq === 'string') {
      const bx = Math.min(points[0].x, points[points.length - 1].x) + 12;
      const by = chip.rect.y + 9;
      lbl += `<circle cx="${num(bx)}" cy="${num(by)}" r="9" class="badge-c"/>` +
             `<text x="${num(bx)}" y="${num(by + 3.4)}" class="badge-t" text-anchor="middle" ` +
             `style="font-size:10px">${esc(String(seq))}</text>`;
    }
    // a distinct attribute: `data-edge-id` marks the group whose first child is
    // the routed path, and readers (tests included) rely on that
    return `<g data-edge-label="${esc(e.id)}">${lbl}</g>`;
  }

  // Crossing hops come from the shared `edgePathD`, which is also what the
  // canvas calls — the hop convention (horizontal runs jump vertical ones) has
  // to be identical on both sides or a crossing is drawn twice, or not at all.
  const d = edgeJumpsEnabled
    ? edgePathD(e, routed,
        crossingsOf(e.id, routedPolylines(edges, doc.nodes, exportObstacles?.nodes === doc.nodes ? exportObstacles.list : Object.values(doc.nodes), smartRouteEnabled)),
        true)
    : routed.d;
  if (!d) return '';

  const inline: string[] = [];
  if (e.style?.stroke && e.style.stroke !== base.stroke) {
    inline.push(`stroke:${e.style.stroke}`);
    inline.push(`marker-end:${markerRef(st.end, st.stroke)}`);
    inline.push(`marker-start:${markerRef(st.start, st.stroke)}`);
  } else {
    if (e.style?.end !== undefined) inline.push(`marker-end:${markerRef(st.end, st.stroke)}`);
    if (e.style?.start !== undefined) inline.push(`marker-start:${markerRef(st.start, st.stroke)}`);
  }
  if (e.style?.strokeWidth) inline.push(`stroke-width:${e.style.strokeWidth}`);
  if (e.style?.strokeStyle) {
    const da = dash(e.style.strokeStyle, st.strokeWidth ?? 2);
    inline.push(`stroke-dasharray:${da ?? 'none'}`);
  }
  if (e.style?.opacity !== undefined) inline.push(`opacity:${e.style.opacity}`);
  const styleAttr = inline.length ? ` style="${esc(inline.join(';'))}"` : '';
  let overlays = '';
  const flow = flowAllowed?.has(e.id) ? resolveEdgeFlow(e, doc.theme ?? THEME, doc) : 'off';
  if (flow !== 'off') {
    const w = st.strokeWidth ?? 2;
    const colour = st.stroke ?? '#456079';
    const bidir = isBidirectionalEdge(st);
    const ret = isReturnEdge(e);
    const suffix = `${bidir ? ' dg-flow-bidir' : ''}${ret ? ' dg-flow-ret' : ''}`;
    const t = (part: FlowSeqPart) =>
      seqPlan ? ` style="${flowSeqAnimCss(seqPlan, part, seqPlan.stages.get(e.id) ?? 0)}"` : '';
    if (flow === 'comet') {
      const stage = seqPlan ? (seqPlan.stages.get(e.id) ?? 0) : [...e.id].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) | 0, 7);
      const hue = esc(flowHue(stage, doc.flowPalette, colour));
      const free = seqPlan ? '' : ' dg-flow-free';
      overlays = (seqPlan ? `<path d="${d}" fill="none" stroke="${hue}" stroke-width="${num(w + 1.2)}" stroke-linecap="round" class="dg-flow-wire"${t('wire')}/>` : '')
        + `<path d="${d}" pathLength="100" fill="none" stroke="${hue}" stroke-width="${num(w + 8)}" stroke-linecap="round" class="dg-flow-comet-trail${free}"${t('trail')}/>`
        + `<path d="${d}" pathLength="100" fill="none" stroke="${hue}" stroke-width="${num(w + 3.2)}" stroke-linecap="round" class="dg-flow-comet-head${free}"${t('head')}/>`
        + `<path d="${d}" pathLength="100" fill="none" stroke="#FFFFFF" stroke-width="${num(Math.max(1, w * 0.55))}" stroke-linecap="round" class="dg-flow-comet-head${free}"${t('head')}/>`;
      const end = points[points.length - 1];
      if (seqPlan && end) {
        overlays += `<circle cx="${num(end.x)}" cy="${num(end.y)}" r="2" stroke="${hue}" class="dg-flow-ripple"${t('ripple')}/>`
          + `<circle cx="${num(end.x)}" cy="${num(end.y)}" r="0" fill="${hue}" class="dg-flow-spark"${t('spark')}/>`;
      }
    } else if (flow === 'dash') {
      if (st.strokeStyle === 'dashed' || st.strokeStyle === 'dotted') {
        overlays = `<path d="${d}" pathLength="100" fill="none" stroke="${esc(colour)}" stroke-width="${num(w + 1.5)}" stroke-opacity="0.48" stroke-linecap="round" class="${seqPlan ? 'dg-flow-pulse-seq' : 'dg-flow-pulse'}${suffix}"${t('pulse')}/>`;
      } else {
        overlays = `<path d="${d}" fill="none" stroke="${esc(gapBg)}" stroke-width="${num(w)}" stroke-opacity="0.72" stroke-linecap="round" class="dg-flow-dash${suffix}"${seqPlan ? ` style="animation:dg-flow-dash 0.9s linear infinite, dg-fs${seqPlan.maxStage}-on-${seqPlan.stages.get(e.id) ?? 0} ${seqPlan.cycleSec}s linear infinite"` : ''}/>`;
      }
    } else if (flow === 'pulse') {
      overlays = `<path d="${d}" pathLength="100" fill="none" stroke="${esc(colour)}" stroke-width="${num(w + 2.2)}" stroke-opacity="0.38" stroke-linecap="round" class="${seqPlan ? 'dg-flow-pulse-seq' : 'dg-flow-pulse'}${suffix}"${t('pulse')}/>`;
    } else if (flow === 'packets') {
      overlays = `<path d="${d}" pathLength="100" fill="none" stroke="${esc(colour)}" stroke-width="${num(Math.max(4.5, w * 2.3))}" stroke-linecap="round" class="${seqPlan ? 'dg-flow-pkt-seq' : 'dg-flow-pkt'}${ret && !seqPlan ? ' dg-flow-ret' : ''}"${t('pkt')}/>`;
      if (bidir) {
        overlays += `<path d="${d}" pathLength="100" fill="none" stroke="${esc(colour)}" stroke-width="${num(Math.max(4, w * 2))}" stroke-opacity="0.72" stroke-linecap="round" class="dg-flow-pkt-rev${ret ? ' dg-flow-ret' : ''}"/>`;
      }
    }
  }

  return `<g data-edge-id="${esc(e.id)}"><path d="${d}" class="e-${cls}"${styleAttr}/>${overlays}</g>`;
}

// ───────────────────────────────────────────────── chrome
function bannerBlock(doc: Doc, width: number): string {
  const badge = doc.badge ?? '';
  let out = `<rect x="0" y="0" width="${num(width)}" height="${BANNER_H}" class="banner-bg"/>` +
            `<circle cx="${num(width - 70)}" cy="-10" r="150" fill="url(#gGlow)"/>`;
  if (doc.kicker) {
    out += `<text x="${GUTTER}" y="36" class="banner-kick">${esc(doc.kicker)}</text>`;
  }
  out += `<text x="${GUTTER}" y="70" class="banner-ttl">${esc(doc.title ?? '')}</text>`;
  if (badge) {
    const bw = badge.length * 6.6 + 26;
    out += `<rect x="${num(width - GUTTER - bw)}" y="34" width="${num(bw)}" height="24" rx="5" ` +
           `class="banner-badge"/>` +
           `<text x="${num(width - GUTTER - bw / 2)}" y="50" class="banner-btxt" ` +
           `text-anchor="middle">${esc(badge)}</text>`;
  }
  return `<g data-part="banner">${out}</g>`;
}

function noteBlock(doc: Doc, width: number, height: number): string {
  if (!doc.note) return '';
  const lines = wrapText(doc.note, width - 2 * GUTTER, NOTE_FS, 400);
  const y0 = height - NOTE_BOTTOM - (lines.length - 1) * NOTE_LH;
  let out = `<line x1="${GUTTER}" y1="${num(y0 - NOTE_RULE_GAP)}" x2="${num(width - GUTTER)}" ` +
            `y2="${num(y0 - NOTE_RULE_GAP)}" class="rule"/>`;
  out += lines
    .map((l, i) => `<text x="${GUTTER}" y="${num(y0 + i * NOTE_LH)}" class="note">${esc(l)}</text>`)
    .join('');
  return `<g data-part="note">${out}</g>`;
}

/**
 * The faded reference watermark. Only ever called when `includeReference` is
 * explicitly true — it is off by default, and nothing turns it on implicitly.
 */
function referenceBlock(doc: Doc, box: Rect, o: ExportOptions): string {
  const text = (o.referenceText ?? '').trim() || (doc.title ?? '').trim();
  if (!text) return '';
  const op = Math.max(0, Math.min(1, o.referenceOpacity ?? 0.06));
  if (op <= 0) return '';
  const fs = Math.max(14, Math.min(
    box.h * 0.42,
    (box.w * 0.86) / Math.max(4, estimateTextWidth(text, 1, 800)),
  ));
  const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
  return `<g data-part="reference" opacity="${num(op, 3)}" ` +
         `transform="rotate(-22 ${num(cx)} ${num(cy)})">` +
         `<text x="${num(cx)}" y="${num(cy + fs * 0.34)}" class="ref-wm" ` +
         `text-anchor="middle" style="font-size:${num(fs, 2)}px">${esc(text)}</text></g>`;
}

/** Optional legend strip, when the document carries one in `meta.legend`. */
function legendBlock(doc: Doc, height: number): string {
  const raw = (doc.meta as { legend?: unknown } | undefined)?.legend;
  if (!Array.isArray(raw) || !raw.length) return '';
  const items = raw.filter((i): i is [string, string] =>
    Array.isArray(i) && typeof i[0] === 'string' && typeof i[1] === 'string');
  if (!items.length) return '';
  const KIND: Record<string, string> = {
    start: 'start', proc: 'process', process: 'process', dec: 'decision', decision: 'decision',
    gate: 'gate', end: 'end', stop: 'stop', data: 'data', store: 'store', note: 'note',
  };
  const EDGE: Record<string, string> = {
    e: 'default', eyes: 'pass', eno: 'fail', eback: 'retry', edash: 'async',
  };
  const y = height - NOTE_BOTTOM - 32 - (doc.note ? wrapText(doc.note, doc.width - 2 * GUTTER, NOTE_FS, 400).length * NOTE_LH : 0);
  let x = GUTTER;
  const parts: string[] = [];
  for (const [kind, label] of items) {
    const itemParts: string[] = [];
    if (EDGE[kind]) {
      itemParts.push(`<path d="M${num(x)},${num(y)} L${num(x + 22)},${num(y)}" class="e-${safe(EDGE[kind])}"/>`);
      x += 29;
    } else {
      const nk = KIND[kind] ?? 'process';
      const r: Rect = { x, y: y - 7, w: 20, h: 14 };
      itemParts.push(`<path d="${shapePath(nk === 'decision' ? 'decision' : 'process', r, 4)}" class="n n-${safe(nk)}"/>`);
      x += 29;
    }
    itemParts.push(`<text x="${num(x)}" y="${num(y + 4)}" class="legend-t">${esc(label)}</text>`);
    const attr = EDGE[kind]
      ? `data-legend-edge="${esc(EDGE[kind])}"`
      : `data-legend-kind="${esc(KIND[kind] ?? 'process')}"`;
    parts.push(`<g class="leg-item" ${attr} style="cursor:pointer">${itemParts.join('')}</g>`);
    x += estimateTextWidth(label, 11, 500) + 26;
  }
  return `<g data-part="legend">${parts.join('')}</g>`;
}

// ───────────────────────────────────────────────── notes
/**
 * The notes layer placed against what this export draws: each connector's
 * route and label chip as `renderEdge` computes them (NOTES-BADGES-2).
 */
export function exportNotesLayout(doc: Doc): NotesLayout | null {
  if (!effectiveNotes(doc).length) return null;
  const edges = edgeList(doc);
  const pts = (e: DEdge): Vec[] | undefined => {
    try { return edgeGeometry(e, doc.nodes, edges).points; } catch { return undefined; }
  };
  return layoutNotes(doc, {
    route: (id) => { const e = doc.edges[id]; return e ? pts(e) : undefined; },
    chip: (id) => {
      const e = doc.edges[id];
      if (!e?.label) return undefined;
      const p = pts(e);
      if (!p || p.length < 2) return undefined;
      const st = edgeStyle(doc.theme, e);
      const fs = st.fontSize ?? 11.5;
      const spot = labelSpotFor(e, {
        edges, nodes: doc.nodes,
        points: (x) => edgeGeometry(x, doc.nodes, edges).points,
        metrics: (x) => { const xs = edgeStyle(doc.theme, x); return { fs: xs.fontSize ?? 11.5, weight: edgeLabelWeight(xs) }; },
        theme: doc.theme,
      });
      return edgeLabelChip(p, spot.t, e.label, fs, edgeLabelWeight(st), spot).rect;
    },
  });
}

/**
 * The page with room for the notes: grown right and down so the panel (and
 * any marker past the drawing) sits on the sheet with a margin, and the
 * footer note and legend strip below it. The document page when there are none.
 */
function notesPage(doc: Doc, o: ExportOptions, lay: NotesLayout | null): { w: number; h: number } {
  const width = Math.max(1, doc.width || 1200);
  const height = Math.max(1, doc.height || 800);
  const legend = (doc.meta as { legend?: unknown } | undefined)?.legend;
  const hasLegend = Array.isArray(legend) && legend.length > 0;
  let minLegendH = height;
  if (hasLegend) {
    const nodes = Object.values(doc.nodes ?? {});
    const contentMaxY = nodes.length ? Math.max(...nodes.map((n) => n.y + n.h)) : 0;
    const footRoom = footerOn(doc, o) ? noteRoom({ note: doc.note, width }) : 0;
    minLegendH = Math.max(height, Math.ceil(contentMaxY + 100 + footRoom));
  }
  if (!lay?.extent) return { w: width, h: minLegendH };
  const ex = lay.extent;
  const below = (footerOn(doc, o) ? noteRoom({ note: doc.note, width }) : 0) + (hasLegend ? 40 : 0);
  return {
    w: Math.max(width, Math.ceil(ex.x + ex.w + 32)),
    h: Math.max(minLegendH, Math.ceil(ex.y + ex.h + 32 + below)),
  };
}

// ───────────────────────────────────────────────── page geometry
const hiddenLayerSet = (doc: Doc) =>
  new Set((doc.layers ?? []).filter((l) => !l.visible).map((l) => l.id));

/** What the export draws: shapes in `doc.order`, connectors, neither hidden nor on a hidden layer. */
export function visibleParts(doc: Doc): { nodes: DNode[]; edges: DEdge[] } {
  const hidden = hiddenLayerSet(doc);
  const shown = (o: { hidden?: boolean; layer?: string }) =>
    !o.hidden && !(o.layer && hidden.has(o.layer));
  const order = doc.order?.length ? doc.order : Object.keys(doc.nodes ?? {});
  return {
    nodes: order.map((id) => doc.nodes?.[id]).filter((n): n is DNode => !!n && shown(n)),
    edges: Object.values(doc.edges ?? {}).filter(shown),
  };
}

/**
 * The rectangle the SVG covers. Without `padding` that is the whole document
 * page; with it, the content bounding box (nodes, routed edges and whatever
 * chrome is switched on) grown by `padding` px and clipped to sane numbers.
 */
export function pageBox(doc: Doc, opts: SvgOptions = {}, notesIn?: NotesLayout | null): Rect {
  indexDoc(doc);
  const o = resolveExportOptions(doc, opts);
  setExportSmartRoute(o.smartRoute !== false);
  const lay = notesIn === undefined ? exportNotesLayout(doc) : notesIn;
  const { w: width, h: height } = notesPage(doc, o, lay);

  let box: Rect;
  if (o.padding === undefined) {
    box = { x: 0, y: 0, w: width, h: height };
  } else {
    const { nodes, edges } = visibleParts(doc);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const hit = (x: number, y: number) => {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      x0 = Math.min(x0, x); y0 = Math.min(y0, y);
      x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    };
    for (const n of nodes) { hit(n.x, n.y); hit(n.x + n.w, n.y + n.h); }
    for (const e of edges) {
      try {
        for (const p of edgeGeometry(e, doc.nodes, edgeList(doc)).points) hit(p.x, p.y);
      } catch { /* unroutable edge — ignore for bounds */ }
    }
    if (lay?.extent) { hit(lay.extent.x, lay.extent.y); hit(lay.extent.x + lay.extent.w, lay.extent.y + lay.extent.h); }
    if (headerOn(doc, o)) { hit(0, 0); hit(width, BANNER_H); }
    if (footerOn(doc, o)) { hit(GUTTER, height - NOTE_BOTTOM - 40); hit(width - GUTTER, height - 12); }
    if (!Number.isFinite(x0)) {
      box = { x: 0, y: 0, w: width, h: height };
    } else {
      const p = Math.max(0, o.padding);
      box = {
        x: x0 - p, y: y0 - p,
        w: Math.max(1, x1 - x0 + p * 2),
        h: Math.max(1, y1 - y0 + p * 2),
      };
    }
  }

  // The watermark sits in the page margin and must never land on the
  // drawing, the legend or the footer note: when the corner it wants has no
  // room, grow the page a little first — the same move `pageFit.ts` makes to
  // keep the footer note off the drawing. Never applied when the watermark is
  // off, so a disabled export's page is untouched.
  if (WATERMARK_ENABLED && opts.watermark !== false) {
    const legend = (doc.meta as { legend?: unknown } | undefined)?.legend;
    const grow = watermarkGrowth({
      nodes: doc.nodes,
      hasFooterChrome: footerOn(doc, o) || (Array.isArray(legend) && legend.length > 0),
      pageTop: box.y,
      pageBottom: box.y + box.h,
    });
    if (grow > 0) box = { ...box, h: box.h + grow };
  }

  return box;
}

/** The banner is drawn when the document has one *and* the options allow it. */
const headerOn = (doc: Doc, o: ExportOptions): boolean => !!doc.banner && o.includeHeader;
/** Rule + footnote. */
const footerOn = (doc: Doc, o: ExportOptions): boolean => !!doc.note && o.includeFooter;

// ───────────────────────────────────────────────── accessible name
/**
 * The accessible-SVG contract (the MIT `diagram-design` skill, SKILL.md §12;
 * WAI-ARIA `role="img"` with `aria-labelledby`, and SVG's own `<title>` /
 * `<desc>`): the `<svg>` names a first-child `<title>` and a `<desc>`, with
 * ids prefixed per diagram so two diagrams inlined in one page never share
 * one. Prose only — nothing here changes what is drawn.
 */
const TYPE_NAME: Record<DiagramType, string> = {
  flowchart: 'Flowchart', architecture: 'Architecture diagram', state: 'State diagram',
  sequence: 'Sequence diagram', swimlane: 'Swimlane diagram', er: 'Entity-relationship diagram',
  uml: 'UML class diagram', org: 'Org chart', deployment: 'Deployment diagram',
  dependency: 'Dependency graph', diagram: 'Diagram',
};
const FRAME_LIKE = new Set(['group', 'lane', 'plane', 'fragment', 'bpmnPool', 'bpmnLane']);
const oneLine = (s: string | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim();
const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** `<slug>-title` / `<slug>-desc`: the title's slug plus a short hash of the document id. */
export function svgA11yIds(doc: Pick<Doc, 'id' | 'title'>): { title: string; desc: string } {
  const slug = oneLine(doc.title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'diagram';
  let h = 0x811c9dc5;
  for (const c of String(doc.id ?? '')) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
  const base = `plota-${slug}-${h.toString(16).padStart(8, '0').slice(0, 6)}`;
  return { title: `${base}-title`, desc: `${base}-desc` };
}

/**
 * One sentence about the content, not the geometry: what kind of diagram,
 * how many shapes and connectors, its sections and its first few shapes. A
 * document's own `meta.description` wins.
 */
export function svgDescription(doc: Doc, nodes: DNode[] = visibleParts(doc).nodes, edges: DEdge[] = visibleParts(doc).edges): string {
  const own = oneLine((doc.meta as { description?: unknown } | undefined)?.description as string | undefined);
  if (own) return own;
  const frames = nodes.filter((n) => FRAME_LIKE.has(n.kind) && oneLine(n.text));
  const shapes = nodes.filter((n) => !FRAME_LIKE.has(n.kind) && n.kind !== 'lifeline' && n.kind !== 'activation');
  const named = shapes.map((n) => clip(oneLine(n.text), 32)).filter(Boolean);
  const type = TYPE_NAME[diagramTypeOf(nodes)];
  const count = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;
  let out = `${type} with ${count(shapes.length, 'shape')} and ${count(edges.length, 'connector')}`;
  if (frames.length) out += ` in ${count(frames.length, 'section')} (${frames.slice(0, 4).map((f) => clip(oneLine(f.text), 32)).join(', ')}${frames.length > 4 ? ', …' : ''})`;
  if (named.length) out += `: ${named.slice(0, 5).join(', ')}${named.length > 5 ? `, and ${named.length - 5} more` : ''}`;
  return `${out}.`;
}

// ───────────────────────────────────────────────── main
export function docToSvg(doc: Doc, opts: SvgOptions = {}): string {
  // documents built in code (CLI, MCP, tests) skip normalizeDoc: same guard here
  doc = scrubbedDoc(doc);
  // one obstacle list for the whole export: built per connector, it changed
  // the whole-graph router's memo key every time, and every connector paid a
  // digest of the whole document — quadratic in the drawing (LAYOUT-ROBUST-1:
  // 1 030 connectors took 31 s to export). The document does not change while
  // it is exported, so its list is valid for exactly this call.
  const was = exportObstacles;
  const wasMotion = chartMotionExport;
  chartMotionExport = opts.animateCharts === true;
  const wasSmart = smartRouteEnabled;
  const wasJumps = edgeJumpsEnabled;
  exportObstacles = { nodes: doc.nodes, list: Object.values(doc.nodes) };
  try {
    return docToSvgOnce(doc, opts);
  } finally {
    exportObstacles = was;
    chartMotionExport = wasMotion;
    smartRouteEnabled = wasSmart;
    edgeJumpsEnabled = wasJumps;
  }
}

function docToSvgOnce(doc: Doc, opts: SvgOptions): string {
  indexDoc(doc);
  const o = resolveExportOptions(doc, opts);
  setExportSmartRoute(o.smartRoute !== false);
  const wantJumps = doc.exportOptions?.edgeJumps;
  if (typeof wantJumps === 'boolean') setExportEdgeJumps(wantJumps);
  const theme = doc.theme ?? THEME;
  const bg = opts.background ?? (o.transparent ? 'none' : theme.canvasBg ?? '#FFFFFF');
  const notesLay = exportNotesLayout(doc);
  const { w: width, h: height } = notesPage(doc, o, notesLay);
  const box = pageBox(doc, opts, notesLay);
  const W = box.w;
  const H = box.h;

  const { nodes, edges } = visibleParts(doc);

  // markers actually used
  const wanted = new Map<string, string>();
  const want = (head: ArrowHead | undefined, colour: string | undefined) => {
    if (!head || head === 'none') return;
    const c = colour ?? '#456079';
    wanted.set(markerId(head, c), markerDef(head, c));
  };
  for (const key of Object.keys(theme.edge)) {
    const s = { ...THEME.edge.default, ...theme.edge[key] };
    want(s.end, s.stroke); want(s.start, s.stroke);
  }
  for (const e of edges) {
    const s = edgeStyle(theme, e);
    want(s.end, s.stroke); want(s.start, s.stroke);
  }

  const parts: string[] = [];
  if (bg !== 'none') {
    parts.push(`<rect x="${num(box.x)}" y="${num(box.y)}" width="${num(W)}" ` +
               `height="${num(H)}" class="bg"/>`);
  }
  // the watermark sits behind everything, and only when explicitly asked for
  if (o.includeReference === true) parts.push(referenceBlock(doc, box, o));
  if (headerOn(doc, o)) parts.push(bannerBlock(doc, width));
  // Match the canvas exactly: connectors paint UNDER the shapes unless the
  // edge has been explicitly lifted with `z`. The exporter used to paint every
  // edge after every node, so a connector that ran beneath a card on screen
  // came out on top of it in the file. `Doc.edgesOnTop` lifts the whole lot at
  // once; `view/edgeLayers.ts` is the single decision both renderers call, and
  // `tests/edgeLayerPaintOrder.test.mjs` pins the two halves together.
  const layers = splitEdgeLayers(edges, edgesOnTop(doc));
  const flowAllowed = new Set<string>();
  if (opts.animateFlow !== false) {
    const ordered = [
      ...edges.filter((e) => e.style?.flow && e.style.flow !== 'off'),
      ...edges.filter((e) => !e.style?.flow),
    ];
    for (const e of ordered) {
      if (flowAllowed.size >= MAX_ANIMATED_EDGES) break;
      if (resolveEdgeFlow(e, theme, doc) !== 'off') flowAllowed.add(e.id);
    }
  }
  const seqPlan = flowAllowed.size > 0 && doc.flowMode !== 'simultaneous' ? computeFlowStages(doc) : null;
  const gapBg = bg === 'none' ? (theme.canvasBg ?? '#FFFFFF') : bg;
  for (const e of layers.under) parts.push(renderEdge(doc, e, 'line', flowAllowed, gapBg, seqPlan));
  for (const n of nodes) parts.push(renderNode(doc, n));
  for (const e of layers.over) parts.push(renderEdge(doc, e, 'line', flowAllowed, gapBg, seqPlan));
  // Connector labels last, above every shape: a label is type and has to stay
  // readable over whatever it crosses. `canvas/Canvas.tsx` paints the same four
  // groups in the same order.
  for (const e of edges) parts.push(renderEdge(doc, e, 'label'));
  // notes last: markers on their anchors, the side-notes panel in the room reserved for it
  if (notesLay) parts.push(notesSvg(doc, notesLay));
  parts.push(legendBlock(doc, height));
  if (footerOn(doc, o)) parts.push(noteBlock(doc, width, height));
  // "Made with Plota" — the one call into `branding/watermark.ts` that draws
  // it; see that file's header for how to remove the feature entirely.
  if (WATERMARK_ENABLED && opts.watermark !== false) {
    parts.push(watermarkBlock(box, String(doc.id ?? doc.title ?? 'doc')));
  }

  // `plota-doc` since the rename off the old customer prefix; `importSvg`
  // still recognises an earlier build's `<name>-doc`, so an SVG exported by an older
  // build re-imports with its full document intact.
  const meta = `<metadata id="plota-doc" data-format="plota/1">` +
    // U+FFFE/U+FFFF are not XML characters even in CDATA, and JSON.stringify
    // leaves them raw (it escapes controls and lone surrogates itself): written
    // as JSON escapes they read back identical (LAYOUT-ROBUST-1)
    `<![CDATA[${JSON.stringify(doc).replace(/[\uFFFE\uFFFF]/g, (c) => `\\u${c.charCodeAt(0).toString(16)}`).replace(/]]>/g, ']]]]><![CDATA[>')}]]></metadata>`;

  const bgAttr = bg === 'none' ? '' : ` style="background:${bg}"`;
  const ids = svgA11yIds(doc);
  // `geometricPrecision`: text laid out at the font's own advances, unhinted —
  // the advances `interMetrics` measured — rather than snapped to whole pixels
  // per glyph (headless Chromium on Linux, the MCP's renderer, drew 13 px
  // semibold ≈ 17 % wider than measured without it)
  const svg = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ` +
    `viewBox="${num(box.x)} ${num(box.y)} ${num(W)} ${num(H)}" width="${num(W)}" ` +
    `height="${num(H)}" text-rendering="geometricPrecision" role="img" aria-labelledby="${ids.title} ${ids.desc}"${bgAttr}>`,
    // the accessible name first, before anything else (`svgA11yIds`)
    `<title id="${ids.title}">${esc(oneLine(doc.title) || 'Diagram')}</title>`,
    `<desc id="${ids.desc}">${esc(svgDescription(doc, nodes, edges))}</desc>`,
    styleBlock(theme, bg, opts.embedFonts ?? false, doc.titleBar ?? null, doc, flowAllowed.size > 0, seqPlan ? flowSeqCss(seqPlan) : ''),
    defsBlock(theme, [...wanted.values()], gradientDefs(nodes, theme.node), doc.titleBar ?? null),
    meta,
    '<g>',
    parts.filter(Boolean).join(''),
    '</g>',
    '</svg>',
  ].join('\n');
  // the document's own fonts (an imported template's embedded faces) ride along with Inter's
  return opts.embedFonts ? svg.replace(FONT_FACES_MARK, () => fontFacesFor(svg) + docFontFaces(doc, svg)) : svg;
}

export default docToSvg;
