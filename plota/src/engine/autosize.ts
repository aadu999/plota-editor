/**
 * Content-aware node sizing.
 *
 * The renderer (`io/exportSvg.ts → nodeLabel`) lays a node's label out inside
 * `shapeInset(kind, rect)` and shrinks the font when it does not fit. This
 * module inverts that: given the text, it finds the smallest box in which the
 * label fits at its *natural* font size, using the very same measurement
 * helpers (`wrapText` / `titleLineHeight` / `bodyLineHeight`) so the answer
 * agrees with what will actually be drawn.
 *
 * Pure — no DOM, no store. Shared by the canvas Inspector and the MCP server.
 */
import type { DNode, NodeStyle, Rect, ShapeKind, Theme } from './types';
import { defaultSize, shapeInset } from './shapes';
import { THEME } from './theme';
import {
  bodyLineHeight, estimateTextWidth, titleLineHeight, wrapText,
} from '../io/text';

/** Gap the renderer leaves between the title block and the body block. */
const TITLE_BODY_GAP = 5;
/** Vertical room `flagChip` needs at the bottom of a node. */
const FLAG_H = 26;
/** Horizontal room `badgeChip` steals at the top-left. */
const BADGE_W = 26;

/**
 * Kinds that are containers or renderer-driven geometry. Sizing them from
 * their own label would collapse them over their children, so they are left
 * alone and reported as skipped.
 */
export const AUTOSIZE_SKIP = new Set<ShapeKind>([
  'plane', 'group', 'fragment', 'lane', 'lifeline', 'activation', 'image',
]);

/** Width∶height the search aims for, per kind. Purely aesthetic. */
const TARGET_AR: Partial<Record<ShapeKind, number>> = {
  process: 2.4, card: 2.4, rect: 2.4, component: 2.4, note: 2.0,
  start: 3.4, end: 3.4, stop: 3.4,
  decision: 1.8, gate: 2.2, data: 2.6, store: 1.5, database: 1.5,
  document: 2.2, cloud: 1.8, queue: 2.6, actor: 1.6, person: 1.1,
  ellipse: 2.0, triangle: 1.5, text: 4.5,
};

export interface AutoSizeOptions {
  /** hard floor / ceiling for the search (px) */
  minW?: number;
  maxW?: number;
  minH?: number;
  maxH?: number;
  /** width search granularity (px). Default 8. */
  step?: number;
  /** override the per-kind aesthetic aspect ratio */
  targetAspect?: number;
  /** round the result up to this multiple. Default 2. */
  snap?: number;
}

export interface SizeResult {
  w: number;
  h: number;
  /** wrapped title lines at the chosen width */
  titleLines: string[];
  bodyLines: string[];
  /** false when the kind is a container and was left untouched */
  sized: boolean;
}

/** Effective text style for a node: theme entry + per-node overrides. */
export function resolveNodeStyle(theme: Theme, n: DNode): NodeStyle {
  const t = theme ?? THEME;
  const key = n.styleKey ?? n.kind;
  const base = t.node?.[key] ?? t.node?.[n.kind] ?? t.node?.process ?? {};
  return { ...base, ...(n.style ?? {}) };
}

const ceilTo = (v: number, m: number) => (m > 1 ? Math.ceil(v / m) * m : Math.ceil(v));

/**
 * Solve for the height at which `need` px of content fits the shape's inset
 * box. Insets can be proportional (a decision diamond reserves 22% of h top
 * and bottom), so this is a fixed-point iteration; every inset in `SHAPES`
 * reserves < 100% of the box, which makes the map a contraction.
 */
function heightFor(kind: ShapeKind, w: number, need: number, minH: number): number {
  let h = Math.max(minH, need);
  for (let i = 0; i < 12; i++) {
    const box = shapeInset(kind, { x: 0, y: 0, w, h });
    const overhead = Math.max(0, h - box.h);
    const next = Math.max(minH, need + overhead);
    if (Math.abs(next - h) <= 0.5) return next;
    h = next;
  }
  return h;
}

/** Longest rendered line width, used to reject widths that clip a long word. */
function widest(lines: string[], fontPx: number, weight: number): number {
  let m = 0;
  for (const l of lines) m = Math.max(m, estimateTextWidth(l, fontPx, weight));
  return m;
}

/**
 * The box `n` wants, given its text. Does not mutate the node.
 *
 * Search: for each candidate width, wrap the title and body inside the shape's
 * inset at that width, solve for the height that holds the resulting lines,
 * then score the candidate on how close its aspect ratio is to the kind's
 * target (with a light penalty on area and on line count). Candidates whose
 * widest wrapped line still overflows — an unbreakable long word — are
 * rejected unless nothing else fits.
 */
export function measureNode(
  n: DNode, theme: Theme = THEME, opts: AutoSizeOptions = {},
): SizeResult {
  const kind = n.kind;
  const [dw, dh] = defaultSize(kind);

  if (AUTOSIZE_SKIP.has(kind)) {
    return { w: n.w, h: n.h, titleLines: [], bodyLines: [], sized: false };
  }

  const st = resolveNodeStyle(theme, n);
  const fs = st.fontSize ?? 15.5;
  const bs = st.bodySize ?? 12.6;
  const weight = st.fontWeight ?? 700;
  const tlh = titleLineHeight(fs);
  const blh = bodyLineHeight(bs);

  const title = (n.text ?? '').trim();
  const body = (n.body ?? '').trim();
  const snap = opts.snap ?? 2;

  if (!title && !body) {
    return {
      w: ceilTo(Math.max(opts.minW ?? 0, dw), snap),
      h: ceilTo(Math.max(opts.minH ?? 0, dh), snap),
      titleLines: [], bodyLines: [], sized: true,
    };
  }

  const minW = Math.max(48, opts.minW ?? Math.min(dw, 110));
  const maxW = Math.max(minW + 1, opts.maxW ?? 560);
  const minH = Math.max(32, opts.minH ?? Math.min(dh, 48));
  const maxH = opts.maxH ?? 460;
  const step = Math.max(2, opts.step ?? 8);
  const extraH = n.flag ? FLAG_H : 0;
  const extraW = n.badge ? BADGE_W : 0;
  const targetAR = opts.targetAspect ?? TARGET_AR[kind] ?? 2.2;

  let best: SizeResult | undefined;
  let bestScore = Infinity;
  let fallback: SizeResult | undefined;

  for (let w = minW; w <= maxW; w += step) {
    let h = Math.max(minH, dh);
    let tLines: string[] = [];
    let bLines: string[] = [];
    let innerW = 0;

    for (let it = 0; it < 10; it++) {
      const box: Rect = shapeInset(kind, { x: 0, y: 0, w, h });
      innerW = Math.max(16, box.w - extraW);
      tLines = title ? wrapText(title, innerW, fs, weight) : [];
      bLines = body ? wrapText(body, innerW, bs, 400) : [];
      const need = tLines.length * tlh
        + (bLines.length ? bLines.length * blh + TITLE_BODY_GAP : 0)
        + extraH;
      const nh = heightFor(kind, w, need, minH);
      if (Math.abs(nh - h) <= 1) { h = nh; break; }
      h = nh;
    }

    if (h > maxH) continue;
    const cand: SizeResult = {
      w: ceilTo(w, snap),
      h: ceilTo(h, snap),
      titleLines: tLines, bodyLines: bLines, sized: true,
    };
    if (!fallback) fallback = cand;

    // a word wider than the box would be clipped / shrunk by the renderer
    const overflow = Math.max(
      widest(tLines, fs, weight),
      widest(bLines, bs, 400),
    ) > innerW + 1;
    if (overflow) continue;

    const ar = cand.w / cand.h;
    const score = Math.abs(Math.log(ar / targetAR))
      + (cand.w * cand.h) / 4e5
      + 0.03 * (tLines.length + bLines.length);
    if (score < bestScore) { bestScore = score; best = cand; }
  }

  const out = best ?? fallback ?? {
    w: ceilTo(dw, snap), h: ceilTo(dh, snap),
    titleLines: [], bodyLines: [], sized: true,
  };
  return out;
}

/** `measureNode`, applied. Returns a new node; the input is not mutated. */
export function autoSizeNode(
  n: DNode, theme: Theme = THEME, opts: AutoSizeOptions = {},
): DNode {
  const r = measureNode(n, theme, opts);
  if (!r.sized || (r.w === n.w && r.h === n.h)) return n;
  return { ...n, w: r.w, h: r.h };
}

export default autoSizeNode;
