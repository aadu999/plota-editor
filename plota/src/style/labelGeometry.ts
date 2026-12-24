/**
 * One label layout used by both renderers.
 *
 * `NodeView` (canvas) and `exportSvg` (file) call this so a label lands on the
 * same pixel in both: same wrap, same line heights, same baseline, same
 * knock-out chip. It layers rich-text runs and the typography controls on top
 * of the placement geometry in `engine/labelPlacement.ts`.
 */
import type { NodeStyle, Rect, ShapeKind } from '../engine/types';
import { labelLayout, labelBaseline, knockoutRect } from '../engine/labelPlacement.ts';
import { shapePath } from '../engine/shapes.ts';
import type { LabelLayout } from '../engine/labelPlacement.ts';
import type { RichRun, TextCase } from './richText.ts';
import { fillAlpha } from '../colour/transparency.ts';
import { parseRich, wrapRuns, applyTextCase, runWidth } from './richText.ts';
import { faceWeight, type Weight } from './interMetrics.ts';
import { isMonoFamily } from './fontStack.ts';


/** line-height factors — the historical canvas numbers */
export const TITLE_LH = 1.22;
export const BODY_LH = 1.3;
/** where the first baseline sits below the top of the block, in em */
export const ASCENT = 0.86;
/** the padding a theme style implies; overrides inset relative to this */
export const BASE_PADDING = 12;

// ───────────────────────────────────────────── auto-fit
/**
 * How a label is sized against its shape.
 *   off    — the authored `fontSize`/`bodySize` are used verbatim
 *   shrink — the authored size is a *ceiling*; the block is scaled down only
 *            when it would spill out of the shape (the default)
 *   fit    — the block is scaled down *and* up so it fills the shape
 */
export type AutoFit = 'off' | 'shrink' | 'fit';

/** hard bounds on the solved title size, px */
export const AUTOFIT_MIN = 6;
export const AUTOFIT_MAX = 48;
/**
 * The solve is done on a quantised ladder rather than on a real number: it
 * makes the bisection terminate exactly, makes the answer bit-for-bit
 * reproducible between the canvas and the exporter, and stops a one-pixel
 * drag from producing a font size that differs in the ninth decimal.
 */
export const AUTOFIT_STEP = 0.25;

/** what an undefined `style.autoFit` means; the document default is written
 *  onto the theme's node styles, so this is only the last-resort fallback */
export const DEFAULT_AUTOFIT: AutoFit = 'shrink';

export const autoFitMode = (s: NodeStyle): AutoFit => s.autoFit ?? DEFAULT_AUTOFIT;

export interface LabelGeom {
  layout: LabelLayout;
  /** text box the lines were wrapped into */
  box: Rect;
  anchor: 'start' | 'middle' | 'end';
  tx: number;
  titleLines: RichRun[][];
  bodyLines: RichRun[][];
  titleSize: number;
  bodySize: number;
  titleLH: number;
  bodyLH: number;
  /** baseline of the first title line */
  titleY: number;
  /** baseline of the first body line */
  bodyY: number;
  blockH: number;
  letterSpacing: number;
  /** background chip for a `border` label, in document coordinates */
  chip: Rect | null;
  /** ink to draw with — swapped for a readable one when a label leaves the shape */
  colour: string;
  bodyColour: string;
  /** the mode that was actually applied to this label */
  autoFit: AutoFit;
  /** solved multiplier on the authored sizes; 1 = untouched */
  autoFitScale: number;
  /** the authored (pre-solve) title size, for the inspector */
  nominalTitleSize: number;
}

/** sRGB relative luminance of a `#rrggbb` colour; 0.5 when unparseable */
export function luminance(c: string | undefined): number {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec((c ?? '').trim());
  if (!m) return 0.5;
  const h = m[1].length === 3 ? m[1].split('').map((x) => x + x).join('') : m[1];
  const v = parseInt(h, 16);
  const ch = [(v >> 16) & 255, (v >> 8) & 255, v & 255]
    .map((n) => n / 255)
    .map((n) => (n <= 0.03928 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4));
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

export function contrastRatio(a: string | undefined, b: string | undefined): number {
  const l1 = luminance(a), l2 = luminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

/**
 * Ink for a label that has left the shape.
 *
 * A theme picks the text colour to sit on the node's *fill* — white on a navy
 * terminator, say. Move that label onto the outline or outside the shape and it
 * is suddenly sitting on the canvas, where white on white is invisible. When a
 * colour has next to no contrast against the page we swap in a readable ink;
 * an explicit per-node colour is always respected. Both renderers call this,
 * so the export can never disagree with the screen.
 */
export function labelInk(
  colour: string | undefined, canvasBg: string | undefined, inside: boolean, explicit: boolean,
): string | undefined {
  if (inside || explicit || !colour || colour === 'none') return colour;
  if (contrastRatio(colour, canvasBg ?? '#FFFFFF') >= 2.4) return colour;
  return luminance(canvasBg ?? '#FFFFFF') > 0.4 ? '#0B1F3A' : '#EEF4FA';
}

export interface LabelInput {
  kind: ShapeKind;
  x: number; y: number; w: number; h: number;
  text?: string;
  body?: string;
  flag?: unknown;
  /** a container's badge picture: a frame that carries one pins its title beside it */
  image?: { src?: string; assetId?: string };
}

/** Containers whose picture is drawn as a corner badge (the same set the canvas and the exporter use). */
const FRAME_KINDS: ReadonlySet<string> = new Set(['group', 'lane', 'plane', 'fragment']);

/** Extra inset implied by an explicit `style.padding`. */
function padInset(style: NodeStyle): number {
  if (style.padding === undefined) return 0;
  return style.padding - BASE_PADDING;
}


/** 2-decimal rounding, so a cache key does not churn on float noise */
const round2 = (v: number): number => Math.round(v * 100) / 100;

// ───────────────────────────────────────────── the fit solve
/** One wrapped title+body block, measured. */
interface Block {
  titleLines: RichRun[][];
  bodyLines: RichRun[][];
  titleLH: number;
  bodyLH: number;
  gap: number;
  blockH: number;
  widest: number;
}

interface BlockInput {
  titleRuns: RichRun[];
  bodyRuns: RichRun[];
  boxW: number;
  lh: number;
  ls: number;
  bold: Weight;
}

/**
 * Width of one already-wrapped line, measured the way the wrapper measured it.
 *
 * Two corrections over a plain `measureRuns`, and both matter because this is
 * the predicate the fit solve bisects on — an over-estimate here shrinks text
 * that actually fits:
 *   - the trailing space the greedy wrapper leaves on a full line is dropped;
 *   - each run is measured with the real per-character advances from
 *     `interMetrics.ts`, exactly as `wrapRuns` budgeted for it.
 * Anything else and a bold line could measure wider than the very box it was
 * just wrapped into.
 */
function measureLine(line: RichRun[], size: number, bold: Weight, ls: number): number {
  if (!line.length) return 0;
  let w = 0;
  for (let i = 0; i < line.length; i++) {
    const run = line[i];
    const text = i === line.length - 1 ? run.text.replace(/\s+$/, '') : run.text;
    if (!text) continue;
    w += runWidth({ ...run, text }, size, bold, ls);
  }
  return w;
}

/**
 * Wrap and measure the block at one pair of sizes. This is the unit of work
 * the solver bisects over, and the same call that produces the final layout,
 * so a solved size can never disagree with what is drawn.
 */
function layoutBlock(b: BlockInput, titleSize: number, bodySize: number): Block {
  const titleLH = titleSize * TITLE_LH * b.lh;
  const bodyLH = bodySize * BODY_LH * b.lh;
  const titleLines = b.titleRuns.length ? wrapRuns(b.titleRuns, b.boxW, titleSize, b.bold, b.ls) : [];
  const bodyLines = b.bodyRuns.length ? wrapRuns(b.bodyRuns, b.boxW, bodySize, false, b.ls) : [];
  const gap = bodyLines.length ? 5 : 0;
  const blockH = titleLines.length * titleLH + (bodyLines.length ? bodyLines.length * bodyLH + gap : 0);
  const widest = Math.max(
    0,
    ...titleLines.map((l) => measureLine(l, titleSize, b.bold, b.ls)),
    ...bodyLines.map((l) => measureLine(l, bodySize, false, b.ls)),
  );
  return { titleLines, bodyLines, titleLH, bodyLH, gap, blockH, widest };
}

/**
 * Does the block fit the box at this size?
 *
 * Both axes matter. Height is the obvious one; width matters because the
 * greedy wrapper never breaks a word, so one long token can stick out of a
 * narrow shape however many lines it is given. `maxH <= 0` means the caller
 * has no height budget to enforce (a caption box hanging off the shape).
 */
function blockFits(block: Block, maxW: number, maxH: number): boolean {
  if (block.widest > maxW + 0.01) return false;
  return maxH <= 0 || block.blockH <= maxH + 0.01;
}

/**
 * Memo for solved scales.
 *
 * The solve runs per node per render — on a resize drag that is once per node
 * per frame — and costs ~8 wrap passes. Keying on everything that can move the
 * answer (the two strings, the box, and the typography) makes a re-render with
 * an unchanged label free, so only the nodes actually being dragged pay.
 */
const fitCache = new Map<string, number>();
const FIT_CACHE_MAX = 8192;

/** Solved scale statistics, for the perf harness. */
export const autoFitStats = { solves: 0, hits: 0 };

export function clearAutoFitCache(): void {
  fitCache.clear();
  autoFitStats.solves = 0;
  autoFitStats.hits = 0;
}

/**
 * Largest quantised scale at which the block still fits, by bisection.
 *
 * The ladder is in title pixels (`AUTOFIT_STEP` apart) between the clamps; the
 * body size follows by the authored title:body ratio, so the two always scale
 * together and a resized node reads as the same design at a different size.
 * Bisection assumes "fits" is monotone in the size, which greedy wrapping
 * satisfies in every practical case; where it does not, the quantised search
 * still returns the same answer every time for the same input.
 */
function solveScale(
  b: BlockInput, titleSize: number, bodySize: number,
  maxW: number, maxH: number, mode: AutoFit, min: number, max: number, key: string,
): number {
  const cached = fitCache.get(key);
  if (cached !== undefined) { autoFitStats.hits++; return cached; }
  autoFitStats.solves++;

  const ratio = titleSize > 0 ? bodySize / titleSize : 0;
  const at = (px: number): Block => layoutBlock(b, px, px * ratio);

  // The authored size is tested first and exactly. `shrink` is then a no-op
  // for every label that already fits — which is what keeps a hand-tuned
  // document from reflowing the moment it is opened.
  const fitsNominal = blockFits(at(titleSize), maxW, maxH);
  if (mode === 'shrink' && fitsNominal) { fitCache.set(key, 1); return 1; }

  // the ladder, in steps of AUTOFIT_STEP px of title size
  const lo = Math.max(1, Math.round(min / AUTOFIT_STEP));
  const hiCap = Math.max(lo, Math.round(max / AUTOFIT_STEP));
  const nominal = Math.max(lo, Math.min(hiCap, Math.floor(titleSize / AUTOFIT_STEP)));
  const hi = mode === 'fit' ? hiCap : nominal;

  let best = lo;
  if (blockFits(at(hi * AUTOFIT_STEP), maxW, maxH)) {
    best = hi;
  } else {
    // invariant: `lo` fits (or is the floor we settle for), `a` does not
    let a = lo, z = hi;
    while (a + 1 < z) {
      const mid = (a + z) >> 1;
      if (blockFits(at(mid * AUTOFIT_STEP), maxW, maxH)) a = mid;
      else z = mid;
    }
    best = a;
  }

  // never report a size below one we have just proved fits
  const scale = Math.max(fitsNominal ? 1 : 0, (best * AUTOFIT_STEP) / titleSize);
  if (fitCache.size >= FIT_CACHE_MAX) fitCache.clear();
  fitCache.set(key, scale);
  return scale;
}

/**
 * Vertical room the text block may actually use.
 *
 * The wrap width is the shape's inset box and stays that way — it is what
 * decides the line breaks, and it tracks the real horizontal capacity of a
 * hexagon or a diamond. The *vertical* inset is a different animal: several
 * shape definitions reserve a generous aesthetic margin (a cylinder keeps a
 * quarter of its height clear for the end caps) that the existing designs
 * deliberately overflow. Clipping to it would retro-shrink a fifth of the
 * bundled figures for text that plainly sits inside the outline.
 *
 * So the budget is the inset height, opened up to the shape's own rectangle
 * less the same margin the label box uses horizontally — never more than the
 * shape itself, and never less than the inset box. Which direction the block
 * grows in follows `valign`, so the extra room is only granted where the block
 * would really go.
 */
function heightBudget(box: Rect, r: Rect, valign: 'top' | 'middle' | 'bottom'): number {
  const hpad = Math.max(0, box.x - r.x);
  const top = r.y + hpad;
  const bottom = r.y + r.h - hpad;
  if (bottom <= top) return box.h;
  let room: number;
  if (valign === 'top') room = bottom - box.y;
  else if (valign === 'bottom') room = box.y + box.h - top;
  else {
    const cy = box.y + box.h / 2;
    room = 2 * Math.min(cy - top, bottom - cy);
  }
  return Math.max(box.h, Math.min(r.h, room));
}

export function labelGeometry(
  n: LabelInput, s: NodeStyle,
  opts: {
    gutter?: number; canvasBg?: string; explicitColour?: boolean;
    /**
     * The opaque colour actually behind this shape — a container's fill, or
     * the page. Only consulted when the shape's own fill is see-through, in
     * which case the label is sitting on *this* and not on the fill.
     */
    ground?: string;
  } = {},
): LabelGeom {
  const gutter = opts.gutter ?? 0;
  const r: Rect = { x: n.x, y: n.y, w: n.w, h: n.h };
  const layout = labelLayout(n.kind, r, s, { gutter });
  const inside = layout.placement === 'inside';

  let box = { ...layout.box };
  let tx = layout.tx;
  if (inside) {
    const p = padInset(s);
    if (p) {
      const dx = Math.min(p, Math.max(0, box.w / 2 - 8));
      const dy = Math.min(p, Math.max(0, box.h / 2 - 6));
      box = { x: box.x + dx, y: box.y + dy, w: Math.max(8, box.w - 2 * dx), h: Math.max(8, box.h - 2 * dy) };
      tx = layout.anchor === 'start' ? box.x
        : layout.anchor === 'end' ? box.x + box.w
        : box.x + box.w / 2 + gutter / 2;
    }
  }

  const nominalTitleSize = s.fontSize ?? 15.5;
  const nominalBodySize = s.bodySize ?? 12.6;
  const lh = s.lineHeight ?? 1;
  const ls = s.letterSpacing ?? 0;
  // measured in the face it is drawn in (`interMetrics.faceWeight`)
  const bold: Weight = s.fontWeight ?? 700;
  const tcase = (s.textCase ?? 'none') as TextCase;
  const flagH = n.flag ? 22 : 0;

  // a monospaced label (code on a slide) wraps at the monospace advance, the width it is drawn at
  const mono = isMonoFamily(s.fontFamily);
  const asMono = (runs: RichRun[]): RichRun[] => (mono ? runs.map((r) => ({ ...r, mono: true })) : runs);
  const titleRuns = asMono(applyTextCase(parseRich(n.text), tcase));
  // `bodyInDecor` styles draw their body from `ShapeDef.decor` — the one hook
  // both renderers call — because the document puts furniture between the
  // title and the body that a single text box cannot express. Laying it out
  // here as well would draw it twice.
  // A body painted `none` is handed to the stencil the same way (ERD
  // entities, imported UML classes): laid out here, invisibly, it only shrank
  // the title to make room for nothing (VISUAL-1).
  const bodyRuns = s.bodyInDecor || s.bodyColor === 'none' ? [] : asMono(applyTextCase(parseRich(n.body), tcase));
  const blockIn: BlockInput = { titleRuns, bodyRuns, boxW: box.w, lh, ls, bold };

  // ── auto-fit ────────────────────────────────────────────────
  // Only an `inside` label has a height budget to solve against: a `border` or
  // `outside` caption is laid out around a zero-height anchor line, and some
  // shapes (`icon`, `lifeline`) put their caption in a fixed strip *outside*
  // the node rect, where shrinking to the strip would silently retype the
  // author's caption. Both cases keep the authored size.
  //
  // A shape with no outline (`text`) has no box to overflow and its stored
  // height is arbitrary, so it gets the width constraint only — enough to stop
  // one long word running off the side, never enough to retype a caption.
  const boxInsideRect = box.y >= r.y - 0.5 && box.y + box.h <= r.y + r.h + 0.5;
  const outlined = shapePath(n.kind, r, s.radius) !== '';
  const boxed = inside && outlined && boxInsideRect && box.h > 0;
  const asked: AutoFit = autoFitMode(s);
  const mode: AutoFit = asked === 'off' ? 'off' : boxed ? asked : 'shrink';
  const solvable = mode !== 'off' && inside
    && box.w > 0 && (titleRuns.length > 0 || bodyRuns.length > 0);

  let autoFitScale = 1;
  if (solvable) {
    const min = Math.max(1, s.autoFitMin ?? AUTOFIT_MIN);
    const max = Math.max(min, s.autoFitMax ?? AUTOFIT_MAX);
    const maxH = boxed ? heightBudget(box, r, s.valign ?? 'middle') - flagH : 0;
    const key = [
      n.text ?? '', '\u0000', n.body ?? '', '\u0000',
      round2(box.w), round2(maxH),
      nominalTitleSize, nominalBodySize, lh, ls, faceWeight(bold), tcase, mode, min, max,
      s.bodyInDecor ? 1 : 0,
    ].join('|');
    autoFitScale = solveScale(
      blockIn, nominalTitleSize, nominalBodySize, box.w, maxH, mode, min, max, key,
    );
  }

  const titleSize = nominalTitleSize * autoFitScale;
  const bodySize = nominalBodySize * autoFitScale;
  const block = layoutBlock(blockIn, titleSize, bodySize);
  const { titleLines, bodyLines, titleLH, bodyLH, gap, blockH } = block;

  let titleY: number;
  if (inside) {
    const valign = s.valign ?? 'middle';
    if (valign === 'top') {
      // a container's picture is a badge pinned at its top-left corner (canvas
      // and export: CONTAINER_KINDS, inline or asset image, not iconOnly); its
      // title sits level with that badge
      titleY = FRAME_KINDS.has(n.kind) && (n.image?.src || n.image?.assetId) && s.iconOnly !== true
        ? n.y + 16 + titleSize * 0.36
        : box.y + titleSize;
    }
    else if (valign === 'bottom') titleY = box.y + box.h - blockH - flagH + titleSize;
    else titleY = box.y + (box.h - blockH - flagH) / 2 + titleSize * ASCENT;
  } else {
    titleY = labelBaseline(layout, blockH, titleSize * ASCENT);
  }
  const bodyY = titleY + titleLines.length * titleLH + gap;

  const chip = layout.knockout && (titleLines.length || bodyLines.length)
    ? knockoutRect(layout, block.widest, blockH) : null;

  const explicit = opts.explicitColour ?? false;
  // A see-through fill puts the label on whatever is *behind* the shape, so it
  // is judged exactly like a label that has left the shape — against that
  // ground rather than against a fill the reader never sees. An opaque fill
  // takes the historic path untouched, so nothing that reads today moves.
  const alpha = fillAlpha(s);
  const onGround = alpha < 1;
  const ground = onGround ? (opts.ground ?? opts.canvasBg) : opts.canvasBg;
  const over = inside && !onGround;
  const colour = labelInk(s.color ?? '#0B1F3A', ground, over, explicit) ?? '#0B1F3A';
  const bodyColour = labelInk(s.bodyColor ?? '#4B5C6E', ground, over, explicit) ?? '#4B5C6E';

  return {
    layout, box, anchor: layout.anchor, tx,
    titleLines, bodyLines, titleSize, bodySize, titleLH, bodyLH,
    titleY, bodyY, blockH, letterSpacing: ls, chip, colour, bodyColour,
    autoFit: solvable ? mode : 'off', autoFitScale, nominalTitleSize,
  };
}

/** CSS/SVG presentation attributes for one run. */
export function runAttrs(run: RichRun, accent: string, baseWeight: number): {
  fontWeight?: number; fontStyle?: string; textDecoration?: string;
  fill?: string; fontFamily?: string;
} {
  const deco = [run.underline ? 'underline' : '', run.strike ? 'line-through' : '']
    .filter(Boolean).join(' ');
  return {
    fontWeight: run.bold ? Math.max(700, baseWeight) : undefined,
    fontStyle: run.italic ? 'italic' : undefined,
    textDecoration: deco || undefined,
    fill: run.href ? accent : undefined,
    fontFamily: run.code ? 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' : undefined,
  };
}

/**
 * The rectangle an *outside* caption actually paints into, or null.
 *
 * A node placed with `labelPlacement: 'outside'` paints its words in a band
 * beyond its own box — for the icon nodes the MCP server emits, a caption sits
 * below a 112×112 glyph. The router only ever knew about node boxes, so that
 * band was invisible to it: measured on the reported AWS Serverless document
 * (14 captioned icons, 21 connectors), 5 connector paths were routed straight
 * through a caption and 3 edge labels were dropped on top of one — including
 * "Sign-up / sign-in / refresh" across the Route 53 caption and "KMS Decrypt
 * for configuration" across Cognito's. `check_routing` still called the
 * drawing clean, because nothing it measured could see the text.
 *
 * Derived from `labelGeometry` rather than re-deriving the wrap, so the band
 * and the painted words can never disagree. `labelGeometry` memoises its
 * autofit solve and the canvas already calls it once per node per frame, so
 * this adds a cache hit rather than a second solve.
 */
/**
 * The ink of a label drawn inside its shape — the lines actually set, not the
 * box they were wrapped into. A frame's title sits top-left in a box as wide
 * as the frame; the router keeps connectors off the title itself
 * (`obstacleRects` in `engine/routing.ts`) and must leave the rest of the top
 * edge free, or nothing could enter a frame from above.
 */
export function inkBand(n: LabelInput, s: NodeStyle, pad = 4): Rect | null {
  if (!((n.text ?? '').trim() || (n.body ?? '').trim())) return null;
  const g = labelGeometry(n, s);
  if (!(g.blockH > 0)) return null;
  const w = Math.max(0,
    ...g.titleLines.map((l) => measureLine(l, g.titleSize, true, g.letterSpacing)),
    ...g.bodyLines.map((l) => measureLine(l, g.bodySize, false, g.letterSpacing)));
  if (!(w > 0)) return null;
  const x = g.anchor === 'start' ? g.tx : g.anchor === 'end' ? g.tx - w : g.tx - w / 2;
  const top = g.titleY - g.titleSize * ASCENT;
  return { x: x - pad, y: top - pad, w: w + 2 * pad, h: g.blockH + 2 * pad };
}

export function captionBand(n: LabelInput, s: NodeStyle): Rect | null {
  if ((s.labelPlacement ?? 'inside') !== 'outside') return null;
  if (!((n.text ?? '').trim() || (n.body ?? '').trim())) return null;
  const g = labelGeometry(n, s);
  const h = g.blockH;
  if (!(h > 0) || !(g.box.w > 0)) return null;
  // the block grows downward from the first title baseline
  const top = g.titleY - g.titleSize * ASCENT;
  return { x: g.box.x, y: top, w: g.box.w, h };
}
