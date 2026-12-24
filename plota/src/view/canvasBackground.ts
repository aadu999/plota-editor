/**
 * The canvas ground: an n8n-style dot grid, the classic line grid, or nothing.
 *
 * Two things make a background readable at every zoom, and both are arithmetic
 * rather than styling, so they live here where a test can drive them:
 *
 *  - **the pitch adapts.** The pattern is stated in document units but judged
 *    in screen pixels: while one cell would be narrower than `*_MIN_PX` the
 *    pitch doubles, so at 0.2x you get a coarse grid instead of a grey wash,
 *    and at 4x the same grid without a re-render of the geometry.
 *  - **it snaps to device pixels.** A 1px dot drawn at a fractional coordinate
 *    is a 2px smear at 50% alpha. The pattern tile and its phase are rounded to
 *    whole device pixels, which is why the dots stay hard at any pan offset.
 *
 * The background is a viewport-space overlay painted *under* the document, so
 * it never enters an export — exports re-render from `doc.theme` through
 * `io/exportSvg` and have never drawn the grid. That is the behaviour the dot
 * grid deliberately matches.
 */

export type CanvasBackground = 'dots' | 'lines' | 'plain';

export const CANVAS_BACKGROUNDS: CanvasBackground[] = ['dots', 'lines', 'plain'];

/** New documents open on the dot grid — the look the request asked for. */
export const DEFAULT_CANVAS_BACKGROUND: CanvasBackground = 'dots';

export const BACKGROUND_LABEL: Record<CanvasBackground, string> = {
  dots: 'Dot grid',
  lines: 'Line grid',
  plain: 'Plain',
};

/** Below this many screen px a dot grid stops reading as dots. */
export const DOT_MIN_PX = 11;
/** A line grid tolerates a tighter cell than dots before it turns into a wash. */
export const LINE_MIN_PX = 24;

/**
 * Dots sit on a coarser lattice than the snap grid: `gridSize` is 10 by
 * default and 10px dots are a texture, not a grid. n8n's pitch is ~20.
 */
export const DOT_PITCH_MULTIPLE = 2;
/** The line grid has always drawn every fifth snap step. */
export const LINE_PITCH_MULTIPLE = 5;

export const isCanvasBackground = (v: unknown): v is CanvasBackground =>
  v === 'dots' || v === 'lines' || v === 'plain';

/** Cycle order for the single toolbar button / keyboard toggle. */
export function nextBackground(cur: CanvasBackground): CanvasBackground {
  const i = CANVAS_BACKGROUNDS.indexOf(cur);
  return CANVAS_BACKGROUNDS[(i + 1) % CANVAS_BACKGROUNDS.length];
}

/**
 * Document-space pitch for a pattern that must never be finer than `minPx` on
 * screen. Doubling (rather than picking an arbitrary "nice" number) keeps every
 * coarser lattice a strict superset of the finer one, so zooming out drops dots
 * instead of shifting them.
 */
export function gridPitch(base: number, zoom: number, minPx: number): number {
  const b = Math.max(1, base);
  const z = Math.max(1e-4, zoom);
  let step = b;
  for (let i = 0; i < 32 && step * z < minPx; i++) step *= 2;
  return step;
}

/** Pitch of the pattern tile in CSS px, rounded onto the device pixel grid. */
export function devicePitchPx(pitchPx: number, dpr = 1): number {
  const d = Math.max(1, dpr || 1);
  return Math.max(2 / d, Math.round(pitchPx * d) / d);
}

/** Where the tile starts, so the lattice stays pinned to the document as you pan. */
export function patternPhase(offset: number, pitchPx: number, dpr = 1): number {
  const d = Math.max(1, dpr || 1);
  const p = Math.max(1e-6, pitchPx);
  const m = ((offset % p) + p) % p;
  return Math.round(m * d) / d;
}

/** Dot radius in CSS px: 1px cores when tight, a touch fatter when the grid opens up. */
export function dotRadiusPx(pitchPx: number, dpr = 1): number {
  const d = Math.max(1, dpr || 1);
  const r = pitchPx >= 34 ? 1.5 : pitchPx >= 18 ? 1.15 : 1;
  return Math.max(0.5, Math.round(r * d) / d);
}

/**
 * Ink for the ground.
 *
 * The dark values are chosen against the dark canvas, not derived from the
 * light ones: a dimmed light-grey dot on `#0D141F` disappears, while a cool
 * slate that is *lighter* than its ground reads at the same strength as the
 * light theme's darker-than-ground dot.
 */
export interface GridInk { dot: string; line: string }

export const LIGHT_INK: GridInk = { dot: '#B4C0D0', line: '#DCE4EE' };
export const DARK_INK: GridInk = { dot: '#3D5273', line: '#1F2C3E' };

export const gridInk = (dark: boolean): GridInk => (dark ? DARK_INK : LIGHT_INK);

export interface GridGeometry {
  /** document-space pitch, for callers that snap to it */
  pitch: number;
  /** tile size in CSS px, device-pixel aligned */
  pitchPx: number;
  phaseX: number;
  phaseY: number;
  radiusPx: number;
}

/**
 * Everything the renderer needs for one frame.
 *
 * `view` is the canvas viewport (`x`/`y` are the document origin's offset in
 * CSS px, `zoom` the scale).
 */
export function gridGeometry(
  kind: Exclude<CanvasBackground, 'plain'>,
  gridSize: number,
  view: { x: number; y: number; zoom: number },
  dpr = 1,
): GridGeometry {
  const base = Math.max(1, gridSize) * (kind === 'dots' ? DOT_PITCH_MULTIPLE : LINE_PITCH_MULTIPLE);
  const minPx = kind === 'dots' ? DOT_MIN_PX : LINE_MIN_PX;
  const pitch = gridPitch(base, view.zoom, minPx);
  const pitchPx = devicePitchPx(pitch * view.zoom, dpr);
  return {
    pitch,
    pitchPx,
    phaseX: patternPhase(view.x, pitchPx, dpr),
    phaseY: patternPhase(view.y, pitchPx, dpr),
    radiusPx: dotRadiusPx(pitchPx, dpr),
  };
}

/**
 * The ground as CSS background properties for a viewport-sized box.
 *
 * The same lattice the SVG pattern drew — a dot of `radiusPx` centred
 * `radiusPx` into each tile, or a 1-device-pixel rule along each tile's top
 * and left edge — but as a background a pan or zoom only repaints. A pattern
 * element's changed attributes were a layout on every view step.
 */
export function gridCss(
  kind: Exclude<CanvasBackground, 'plain'>,
  g: GridGeometry,
  ink: GridInk,
  dpr = 1,
): { backgroundImage: string; backgroundSize: string; backgroundPosition: string } {
  const size = `${g.pitchPx}px ${g.pitchPx}px`;
  if (kind === 'dots') {
    const r = g.radiusPx;
    // a hard stop, softened by one device pixel, is how the SVG circle rasterised
    const edge = r + 1 / Math.max(1, dpr);
    return {
      backgroundImage: `radial-gradient(circle at ${r}px ${r}px, ${ink.dot} ${r}px, transparent ${edge}px)`,
      backgroundSize: size,
      backgroundPosition: `${g.phaseX}px ${g.phaseY}px`,
    };
  }
  // the pattern's rule was a 1 px stroke centred on the tile edge, nudged half
  // a pixel on a 1x screen so it filled one whole pixel
  const nudge = dpr === 1 ? 0.5 : 0;
  const x = g.phaseX - nudge - 0.5;
  const y = g.phaseY - nudge - 0.5;
  return {
    backgroundImage: `linear-gradient(to right, ${ink.line} 1px, transparent 1px), `
      + `linear-gradient(to bottom, ${ink.line} 1px, transparent 1px)`,
    backgroundSize: `${size}, ${size}`,
    backgroundPosition: `${x}px ${y}px, ${x}px ${y}px`,
  };
}

/**
 * The document's effective background, defaulting older documents (and any
 * that came back through a reader that did not know the field) to the dot grid.
 */
export const backgroundOf = (v: unknown): CanvasBackground =>
  isCanvasBackground(v) ? v : DEFAULT_CANVAS_BACKGROUND;
