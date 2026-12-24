/**
 * View-level dark canvas.
 *
 * Nothing in the document changes. A body class plus a generated stylesheet
 * re-map the colours the canvas has actually painted: light fills are dimmed,
 * dark inks are lifted, light strokes are darkened. Because it is pure CSS on
 * top of the live SVG, exports (which re-render from `doc.theme`) keep the
 * document's own palette unless the user opts in with `applyDarkToDocument()`.
 */
import { useEditor } from '../engine/store';
import { useUI } from '../ui/uiState';

export const DARK_CLASS = 'dg-dark-canvas';
const STYLE_ID = 'dg-dark-canvas-rules';

export const DARK_CANVAS_BG = '#0D141F';
export const DARK_GRID = '#1E2A3B';
export const DARK_PAGE = '#131C29';

interface HSL { h: number; s: number; l: number }

/** #rgb / #rrggbb / rgb() → HSL, or null when the value is not a plain colour. */
export function parseColor(v: string): HSL | null {
  const s = v.trim().toLowerCase();
  if (!s || s === 'none' || s === 'transparent' || s === 'currentcolor' || s.startsWith('url(')) return null;
  let r = 0, g = 0, b = 0;
  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (hex.length === 3) { r = parseInt(hex[0] + hex[0], 16); g = parseInt(hex[1] + hex[1], 16); b = parseInt(hex[2] + hex[2], 16); }
    else if (hex.length === 6) { r = parseInt(hex.slice(0, 2), 16); g = parseInt(hex.slice(2, 4), 16); b = parseInt(hex.slice(4, 6), 16); }
    else return null;
  } else if (s.startsWith('rgb')) {
    const m = s.match(/[\d.]+/g);
    if (!m || m.length < 3) return null;
    [r, g, b] = m.slice(0, 3).map(Number);
  } else return null;
  if ([r, g, b].some((n) => Number.isNaN(n))) return null;

  const rn = r / 255, gn = g / 255, bn = b / 255;
  const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  let h = 0, sat = 0;
  if (max !== min) {
    const d = max - min;
    sat = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0));
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
  }
  return { h, s: sat, l };
}

const css = ({ h, s, l }: HSL): string =>
  `hsl(${h.toFixed(1)} ${(s * 100).toFixed(1)}% ${(l * 100).toFixed(1)}%)`;

/** A light surface becomes a dim one of the same hue. */
export const darkenSurface = (c: HSL): string =>
  css({ h: c.h, s: Math.min(c.s, 0.35), l: 0.11 + (1 - c.l) * 0.7 });

/** A dark ink becomes a light one. */
export const lightenInk = (c: HSL): string =>
  css({ h: c.h, s: Math.min(c.s, 0.45), l: 0.97 - c.l * 0.35 });

/** A near-white hairline becomes a dim rule. */
export const darkenLine = (c: HSL): string =>
  css({ h: c.h, s: Math.min(c.s, 0.3), l: 0.22 });

const SURFACE_MIN_L = 0.72;   // fills lighter than this get dimmed
const INK_MAX_L = 0.5;        // text darker than this gets lifted
const LINE_MIN_L = 0.8;       // strokes lighter than this get darkened

const esc = (v: string): string => v.replace(/["\\]/g, '\\$&');

/** Build the remap rules for whatever the canvas has currently painted. */
export function buildDarkRules(root: ParentNode): string {
  const shapeFills = new Set<string>();
  const textFills = new Set<string>();
  const strokes = new Set<string>();
  root.querySelectorAll('[fill], [stroke]').forEach((el) => {
    const isText = el.tagName === 'text' || el.tagName === 'tspan';
    const f = el.getAttribute('fill');
    if (f) (isText ? textFills : shapeFills).add(f);
    const s = el.getAttribute('stroke');
    if (s) strokes.add(s);
  });

  const out: string[] = [];
  for (const v of shapeFills) {
    const c = parseColor(v);
    if (c && c.l >= SURFACE_MIN_L) out.push(`body.${DARK_CLASS} .dg-svg :not(text):not(tspan)[fill="${esc(v)}"]{fill:${darkenSurface(c)}}`);
  }
  for (const v of textFills) {
    const c = parseColor(v);
    if (c && c.l <= INK_MAX_L) out.push(`body.${DARK_CLASS} .dg-svg :is(text,tspan)[fill="${esc(v)}"]{fill:${lightenInk(c)}}`);
  }
  for (const v of strokes) {
    const c = parseColor(v);
    if (c && c.l >= LINE_MIN_L) out.push(`body.${DARK_CLASS} .dg-svg [stroke="${esc(v)}"]{stroke:${darkenLine(c)}}`);
  }
  return out.join('\n');
}

function refresh(): void {
  const on = useUI.getState().darkCanvas;
  let tag = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (!on) { tag?.remove(); return; }
  const svg = document.querySelector('.dg-svg');
  if (!svg) return;
  if (!tag) {
    tag = document.createElement('style');
    tag.id = STYLE_ID;
    document.head.appendChild(tag);
  }
  tag.textContent = buildDarkRules(svg);
}

/** Keep the body class and the generated rules in sync. Returns a teardown. */
export function startDarkCanvasSync(): () => void {
  const apply = (on: boolean) => {
    document.body.classList.toggle(DARK_CLASS, on);
    requestAnimationFrame(refresh);
  };
  apply(useUI.getState().darkCanvas);

  const offUI = useUI.subscribe((s, prev) => {
    if (s.darkCanvas !== prev.darkCanvas) apply(s.darkCanvas);
  });

  // the painted colours change with the document, so rebuild (rAF-throttled)
  let queued = false;
  const offEditor = useEditor.subscribe((s, prev) => {
    if (!useUI.getState().darkCanvas || s.doc === prev.doc && s.view === prev.view) return;
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; refresh(); });
  });

  return () => { offUI(); offEditor(); document.getElementById(STYLE_ID)?.remove(); };
}

/**
 * Opt-in: bake the dark canvas colours into the document theme so exports
 * match the screen. History-tracked and undoable.
 */
export function applyDarkToDocument(): void {
  useEditor.getState().mutate('Dark canvas → document theme', (d) => {
    d.theme.canvasBg = DARK_CANVAS_BG;
    d.theme.gridColor = DARK_GRID;
  });
  useUI.getState().notify('Document theme set to the dark canvas colours');
}
