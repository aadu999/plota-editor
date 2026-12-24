/**
 * Connector-label geometry the canvas and the SVG exporter both work from.
 *
 * `io/exportSvg.ts` sizes an edge label chip from the routed polyline and then
 * hangs the sequence-message number badge off that chip. The canvas once drew
 * its own, simpler chip — a char-count width estimate centred on the routed
 * point — which put every connector label 10px below, and up to 20px wider
 * than, the one the exported file contains. Both renderers now take the chip
 * from here, so there is a single statement of it; `tests/figkitParity.test.mjs`
 * asserts the exported SVG agrees with this module.
 */
import { addEffort, EFFORT } from '../engine/effort.ts';
import type { Vec, Rect } from '../engine/types';
import { drawnTextWidth, fitChars, wrapChars } from '../io/text.ts';

/**
 * How a connector label breaks into lines (LABEL-WRAP-1).
 *
 * A reader expects a short connector label to be one line, and a wrapped one
 * to be two even lines that break between words. The planner's narrower wrap
 * once broke C4's "Visits · HTTPS" into three lines, one word each, the
 * separator alone on the middle one; the natural wrap left "Reads from and
 * writes to ·" dangling over "JDBC". The rule, stated once here and used by
 * both renderers through `edgeLabelChip`:
 *
 * 1. a short label (`isShortLabel`) is never wrapped by its run's length —
 *    only by the planner's narrower tier, after every one-line spot at its
 *    line, either side, all along it, was blocked (M18's order);
 * 2. a separator standing between words (`·`, `/`, `|`, `-`, `→` …) is never
 *    a line on its own and never ends one: it starts the line after a break;
 * 3. a wrapped label is balanced — the narrowest width that keeps the same
 *    number of lines, breaking only between words;
 * 4. the narrower tier wraps into exactly two lines.
 */
const SEPARATOR = /^[·•∙|/\\\-–—:→←↔⇒+&]$/;
/** stands for the space after a separator while wrapping; never drawn */
const GLUE = '';

/** Words of a label, separators not counted. */
const wordsOf = (text: string): string[] => text.trim().split(/\s+/).filter((w) => w && !SEPARATOR.test(w));

/**
 * A label a reader takes in at a glance — at most 24 characters, or at most
 * three words and 32 characters — and expects on one line.
 */
export const isShortLabel = (text: string): boolean => {
  const t = text.trim();
  return t.length <= 24 || (wordsOf(t).length <= 3 && t.length <= 32);
};

/** Each standalone separator joined to the word after it, so no break falls between them. */
function glueSeparators(text: string): string {
  const parts = text.trim().split(/\s+/);
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    if (SEPARATOR.test(parts[i]) && i + 1 < parts.length) { parts[i + 1] = parts[i] + GLUE + parts[i + 1]; continue; }
    out.push(parts[i]);
  }
  return out.join(' ');
}

const WRAP_MEMO = new Map<string, string[]>();

/**
 * A connector label wrapped to `widthPx`: greedy to find how many lines it
 * needs, then balanced to the narrowest width that still needs only that
 * many without breaking a word, separators kept with the word after them.
 */
export function wrapEdgeLabel(text: string, widthPx: number, fs: number, weight: number): string[] {
  if (!text) return [];
  const n = fitChars(widthPx, fs, weight);
  const key = `${n}|${text}`;
  const hit = WRAP_MEMO.get(key);
  if (hit) return hit;
  const glued = glueSeparators(text);
  let lines = wrapChars(glued, n);
  if (lines.length > 1) {
    // whole words only: a balance that splits "e-mail" reads worse than none
    const words = new Set(glued.split(/\s+/));
    const whole = (ls: string[]) => ls.every((l) => l.trim().split(/\s+/).every((w) => words.has(w)));
    if (whole(lines)) {
      for (let k = Math.max(...lines.map((l) => l.length)) - 1; k >= 1; k--) {
        const next = wrapChars(glued, k);
        if (next.length !== lines.length || !whole(next)) break;
        lines = next;
      }
    }
  }
  const out = lines.map((l) => l.split(GLUE).join(' '));
  if (WRAP_MEMO.size > 4096) WRAP_MEMO.clear();
  WRAP_MEMO.set(key, out);
  return out;
}

/** the exporter's note/label leading */
export const EDGE_LABEL_LH = 15;

/**
 * A connector label's weight: the style's own `fontWeight` when it states one
 * (the Technical preset does), else the historic rule every saved document was
 * drawn with — 500 at 12 px and up, 600 below. The canvas and the exporter both
 * call this, so they cannot disagree.
 */
export const edgeLabelWeight = (s: { fontSize?: number; fontWeight?: number }): number =>
  s.fontWeight ?? ((s.fontSize ?? 11.5) >= 12 ? 500 : 600);
/** the badge's radius and its baseline offset below the circle's centre */
export const EDGE_SEQ_R = 9;
export const EDGE_SEQ_BASELINE = 3.4;
export const EDGE_SEQ_FONT = 10;

const pointOn = (pts: Vec[], t: number): Vec => {
  if (!pts.length) return { x: 0, y: 0 };
  if (pts.length === 1) return pts[0];
  const segs: number[] = [];
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    const d = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    segs.push(d); total += d;
  }
  if (total <= 0) return pts[0];
  let want = Math.max(0, Math.min(1, t)) * total;
  for (let i = 0; i < segs.length; i++) {
    if (want <= segs[i] || i === segs.length - 1) {
      const k = segs[i] > 0 ? want / segs[i] : 0;
      return {
        x: pts[i].x + (pts[i + 1].x - pts[i].x) * k,
        y: pts[i].y + (pts[i + 1].y - pts[i].y) * k,
      };
    }
    want -= segs[i];
  }
  return pts[pts.length - 1];
};

/**
 * The label chip's rectangle, exactly as `exportSvg.labelChip` computes it.
 *
 * Kept as its own function rather than inlined so the arithmetic lives in one
 * place: the exporter's copy and this one are asserted equal by the parity
 * test, and anything that drifts fails there rather than on a printed page.
 */
export function edgeLabelChipRect(
  pts: Vec[], t: number, text: string, fs: number, weight: number,
  nudge?: LabelOffset,
): Rect {
  return edgeLabelChip(pts, t, text, fs, weight, nudge).rect;
}

/** The label as the chip wraps it — one entry per drawn line. */
export function edgeLabelLines(
  pts: Vec[], t: number, text: string, fs: number, weight: number,
  nudge?: LabelOffset,
): string[] {
  return edgeLabelChip(pts, t, text, fs, weight, nudge).lines;
}

/** First baseline, measured down from the top of the chip. */
export const EDGE_LABEL_BASELINE = 11.5;

/**
 * The visible gap between a chip at its line and the line, in document units.
 * Product owner decision 2026-10-08 (`85-design-rules.md`, decision 1): a
 * label sits beside its connector 6–10 px away (the MIT `diagram-design`
 * rule §6.2), never on it and no longer at the 4 px it had since the chip
 * was first drawn. 7 keeps the measured gap inside the band with room for
 * rounding at either end.
 */
export const LABEL_GAP = 7;
/** The gap before 2026-10-08 — kept, per label, where the new one collides. */
export const LABEL_GAP_LEGACY = 4;
/** The least gap that counts as beside the line (the rule's lower bound). */
export const LABEL_GAP_MIN = 6;

/**
 * Everything `routing/labels.planLabels` may decide about a chip besides its
 * position along the path. Both renderers hand the planner's answer to
 * `edgeLabelChip` whole, so a field added here reaches the canvas and the
 * file together — that is what keeps them on one pixel.
 */
export interface LabelOffset {
  /** displacement off the line (a lift), in document units */
  dx: number;
  dy: number;
  /**
   * Which side of the run the chip sits on: omitted or 1 is the historic side
   * (above a horizontal run, right of a vertical one), -1 the other (below,
   * left) at the same gap. A chip on the far side of its own line is
   * still AT its line, which a lift is not (M18, L4).
   */
  side?: number;
  /**
   * A narrower wrap width than the run would give, so a long label between
   * two close shapes wraps into the gap instead of floating above them.
   */
  wrap?: number;
  /**
   * The gap between the chip and its run; omitted is `LABEL_GAP`. The
   * planner sets `LABEL_GAP_LEGACY` (4) only for a label whose chip cannot
   * sit at the new gap without colliding: that label keeps the placement it
   * had before (decision 1, 2026-10-08).
   */
  gap?: number;
}

/** Rectangle and wrapped lines together — both renderers need both. */
export function edgeLabelChip(
  pts: Vec[], t: number, text: string, fs: number, weight: number,
  /**
   * Perpendicular displacement chosen by `routing/labels.planLabels` when no
   * position ALONG the path is clear. Sliding a chip is a one-dimensional
   * search, and on a dense diagram every candidate on the line is blocked —
   * measured on the builder's own AWS output, two labels still landed on a
   * shape with routing already perfect. Lifting the chip off the line is the
   * second dimension. Zero, and omitted, mean exactly the old behaviour.
   */
  nudge?: LabelOffset,
): { rect: Rect; lines: string[] } {
  const a = pointOn(pts, Math.max(0, t - 0.02));
  const b = pointOn(pts, Math.min(1, t + 0.02));
  const horizontal = Math.abs(b.x - a.x) >= Math.abs(b.y - a.y);
  const span = Math.abs(b.x - a.x) > 0 || Math.abs(b.y - a.y) > 0
    ? Math.hypot(pts[pts.length - 1].x - pts[0].x, pts[pts.length - 1].y - pts[0].y)
    : 160;
  const natural = Math.min(280, Math.max(130, (horizontal ? span : 190) - 24));
  const narrow = !!nudge?.wrap && nudge.wrap > 0;
  const maxW = narrow ? Math.min(natural, nudge!.wrap!) : natural;
  // a short label is one line unless the planner asked for the narrower wrap
  const lines = !narrow && isShortLabel(text) ? (text ? [text.trim().split(/\s+/).join(' ')] : []) : wrapEdgeLabel(text, maxW, fs, weight);
  const w = Math.max(...lines.map((l) => drawnTextWidth(l, fs, weight))) + 8;
  const h = lines.length * EDGE_LABEL_LH;
  const p = pointOn(pts, t);
  const far = nudge?.side === -1;
  const g = nudge?.gap ?? LABEL_GAP;
  const cx = horizontal ? p.x : far ? p.x - w / 2 - g : p.x + w / 2 + g;
  const cy = horizontal ? (far ? p.y + h / 2 + g : p.y - h / 2 - g) : p.y;
  return {
    rect: {
      x: cx - w / 2 + (nudge?.dx ?? 0),
      y: cy - h / 2 + (nudge?.dy ?? 0),
      w, h,
    },
    lines,
  };
}

/**
 * Which way "off the line" is, at `t`.
 *
 * `edgeLabelChip` already carries the chip above a horizontal run and to the
 * right of a vertical one; the free axis is the other one. Stated here so the
 * label planner and the chip agree about what a nudge means.
 */
export function edgeLabelNormal(pts: Vec[], t: number): { x: number; y: number } {
  const a = pointOn(pts, Math.max(0, t - 0.02));
  const b = pointOn(pts, Math.min(1, t + 0.02));
  const horizontal = Math.abs(b.x - a.x) >= Math.abs(b.y - a.y);
  return horizontal ? { x: 0, y: 1 } : { x: 1, y: 0 };
}

/** One chip height and a bit: a lift that clears what the chip sat on. */
export const LABEL_LIFT = 19;

export interface LabelTier {
  /** the offsets tried at one position along the path, in order */
  offsets: (t: number) => LabelOffset[];
  /** the chip leaves its line — the bench's `lift` */
  lifted: boolean;
  /** only ever chosen as the least-bad spot, never as a clear one */
  fallback?: boolean;
}

/**
 * The ways a label may sit at a position along its path, in the order the
 * planner (`routing/labels.planLabels`) and the router's label-room step
 * (`engine/routing.separateStubs`) try them — stated once so the room the
 * router opens is room the planner will use.
 *
 * At the line first: on the chip's usual side, then on the other side of the
 * same run (a chip just below its line reads as that line's; one lifted above
 * a neighbour reads as the neighbour's), then wrapped narrower so a long label
 * fits between two close shapes. Only then lifted, one chip height away from
 * the line on either side; two heights (42 px off, the audit's "far") is a
 * last resort the planner takes only when nothing else is even least-bad.
 */
export function labelOffsets(
  pts: Vec[], text: string, fs: number, weight: number,
  /** the gap at the line; omitted is `LABEL_GAP` (the planner's legacy pass passes 4) */
  gap?: number,
): LabelTier[] {
  // `gap` is written into every offset only when asked for, so a default
  // spot serialises as it did before the field existed
  const G = gap === undefined ? {} : { gap };
  const away = (t: number, side: number, d: number): LabelOffset => {
    const u = edgeLabelNormal(pts, t);
    // the usual side is above a horizontal run (-y) and right of a vertical
    // one (+x); + 0 normalises -0, which serialises differently in the two
    // renderers
    const s = (u.y ? -side : side) * d;
    return side === -1
      ? { dx: u.x * s + 0, dy: u.y * s + 0, side: -1, ...G }
      : { dx: u.x * s + 0, dy: u.y * s + 0, ...G };
  };
  const tiers: LabelTier[] = [
    { offsets: () => [{ dx: 0, dy: 0, ...G }], lifted: false },
    { offsets: () => [{ dx: 0, dy: 0, side: -1, ...G }], lifted: false },
  ];
  const wrap = narrowWrap(text, fs, weight);
  if (wrap) tiers.push({ offsets: () => [{ dx: 0, dy: 0, wrap, ...G }, { dx: 0, dy: 0, side: -1, wrap, ...G }], lifted: false });
  tiers.push(
    { offsets: (t) => [away(t, 1, LABEL_LIFT), away(t, -1, LABEL_LIFT)], lifted: true },
    { offsets: (t) => [away(t, 1, 2 * LABEL_LIFT), away(t, -1, 2 * LABEL_LIFT)], lifted: true, fallback: true },
  );
  return tiers;
}

/**
 * A wrap width that breaks a multi-word label into two balanced lines, or
 * null when it would not make the chip any narrower. Exactly two: three
 * lines, one word each ("Visits / · / HTTPS"), is not what a reader expects
 * of a short label, and a lift reads better than a column of words.
 */
const NARROW_MEMO = new Map<string, number | null>();
function narrowWrap(text: string, fs: number, weight: number): number | null {
  const key = `${fs}|${weight}|${text}`;
  const hit = NARROW_MEMO.get(key);
  if (hit !== undefined) return hit;
  const w = narrowWrapOf(text, fs, weight);
  if (NARROW_MEMO.size > 4096) NARROW_MEMO.clear();
  NARROW_MEMO.set(key, w);
  return w;
}
function narrowWrapOf(text: string, fs: number, weight: number): number | null {
  const glued = glueSeparators(text);
  if (!/\s/.test(glued)) return null;
  const full = drawnTextWidth(text, fs, weight);
  const word = Math.max(...glued.split(/\s+/).map((x) => drawnTextWidth(x.split(GLUE).join(' '), fs, weight)));
  // the wrapper counts characters, not pixels, so the narrowest width that
  // still breaks only between words is found by trying upwards
  const words = new Set(text.trim().split(/\s+/));
  for (let w = Math.ceil(Math.max(word, full * 0.5)); w < full - 4; w += 2) {
    const lines = wrapEdgeLabel(text, w, fs, weight);
    // whole words only: "max retrie / s" reads worse than a lifted chip
    if (lines.length !== 2 || lines.some((l) => l.trim().split(/\s+/).some((x) => !words.has(x)))) continue;
    const got = Math.max(...lines.map((l) => drawnTextWidth(l, fs, weight)));
    return got < full - 4 ? w : null;
  }
  return null;
}

/**
 * When a chip reads as another line's (P11, L4): some other connector is
 * not clearly further from it than its own. The audit's `D5c` counts a chip
 * whose own line is 4 px further than another; at the line a chip is
 * `LABEL_GAP` from its own, so that test can only catch a lifted chip. A chip at the line
 * with another connector 3 px away on its far side is just as ambiguous to a
 * reader, so the planner asks for a margin the audit does not.
 */
export const AMBIGUITY_MARGIN = 3;
/** Beyond this, another line is too far away to be mistaken for the owner. */
const AMBIGUITY_REACH = 24;

const segRectDist = (a: Vec, b: Vec, r: Rect): number => {
  // axis-aligned runs are the common case and exact here; a diagonal is
  // sampled, which is good to a fraction of a pixel at these lengths
  // (at most 4 096 samples: a diagonal to a shape a billion pixels away was 5·10⁸ of them per spot
  // of every label, and the export never finished — LAYOUT-ROBUST-1; below 8 192 px nothing changes)
  const n = a.x === b.x || a.y === b.y ? 1 : Math.min(4096, Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 2)));
  // (the same arithmetic as two sample points per step, without allocating them: A0 PR 7.8)
  let d = Infinity;
  for (let i = 0; i < n; i++) {
    const px = a.x + (b.x - a.x) * (i / n), py = a.y + (b.y - a.y) * (i / n);
    const qx = a.x + (b.x - a.x) * ((i + 1) / n), qy = a.y + (b.y - a.y) * ((i + 1) / n);
    const x0 = Math.min(px, qx), x1 = Math.max(px, qx), y0 = Math.min(py, qy), y1 = Math.max(py, qy);
    const dx = Math.max(r.x - x1, 0, x0 - (r.x + r.w));
    const dy = Math.max(r.y - y1, 0, y0 - (r.y + r.h));
    d = Math.min(d, dx === 0 ? dy : dy === 0 ? dx : Math.hypot(dx, dy));
  }
  return d;
};
/** Shortest distance from a chip to a polyline. */
export const lineRectDist = (pts: Vec[], r: Rect): number => {
  let d = Infinity;
  for (let i = 0; i + 1 < pts.length && d > 0; i++) d = Math.min(d, segRectDist(pts[i], pts[i + 1], r));
  return d;
};

/**
 * The parts of another connector that do not run on this one's own track.
 *
 * Where two connectors share a track — a bus trunk, two branches merging
 * into one head — the shared pixels are both lines at once, and a label on
 * them is no more the other's than its own. Measuring the other line there
 * called every spot on a shared trunk ambiguous and drove the label 42 px
 * off it. Only the run that leaves the track can be mistaken for the owner.
 */
export function offTrack(other: Vec[], own: Vec[]): Vec[][] {
  const out: Vec[][] = [];
  for (let i = 0; i + 1 < other.length; i++) {
    const a = other[i], b = other[i + 1];
    const h = Math.abs(a.y - b.y) < 0.5, v = Math.abs(a.x - b.x) < 0.5;
    if (!h && !v) { out.push([a, b]); continue; }
    // the run as an interval on its axis, minus every own run on top of it
    let pieces: [number, number][] = [[Math.min(h ? a.x : a.y, h ? b.x : b.y), Math.max(h ? a.x : a.y, h ? b.x : b.y)]];
    for (let j = 0; j + 1 < own.length; j++) {
      const p = own[j], q = own[j + 1];
      const same = h ? Math.abs(p.y - q.y) < 0.5 && Math.abs(p.y - a.y) <= 1
        : Math.abs(p.x - q.x) < 0.5 && Math.abs(p.x - a.x) <= 1;
      if (!same) continue;
      const lo = Math.min(h ? p.x : p.y, h ? q.x : q.y), hi = Math.max(h ? p.x : p.y, h ? q.x : q.y);
      const next: [number, number][] = [];
      for (const [x0, x1] of pieces) {
        if (hi <= x0 || lo >= x1) { next.push([x0, x1]); continue; }
        if (lo > x0) next.push([x0, lo]);
        if (hi < x1) next.push([hi, x1]);
      }
      pieces = next;
    }
    for (const [x0, x1] of pieces) {
      out.push(h ? [{ x: x0, y: a.y }, { x: x1, y: a.y }] : [{ x: a.x, y: x0 }, { x: a.x, y: x1 }]);
    }
  }
  return out;
}

/**
 * A chip at its line keeps the visible gap from the whole of its own line,
 * not just from the run it was hung from: next to a bend the following run
 * can pass through or beside the chip (the design report's `labelOnLine`).
 */
export const besideOwnLine = (pts: Vec[], rect: Rect): boolean => lineRectDist(pts, rect) >= LABEL_GAP_MIN - 0.25;

/** A polyline's bounding box (measured per call: a route array may be changed in place by its owner). */
function boxOfLine(pts: readonly Vec[]): { x0: number; y0: number; x1: number; y1: number } {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pts) { if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x; if (p.y < y0) y0 = p.y; if (p.y > y1) y1 = p.y; }
  return { x0, y0, x1, y1 };
}

/** Own-line distance, nearest other line, and whether the chip reads as that other line's. */
export const labelAmbiguity = (pts: Vec[], others: readonly Vec[][], rect: Rect): { own: number; near: number; amb: boolean } => {
  const own = lineRectDist(pts, rect);
  let near = Infinity;
  addEffort(EFFORT.ambiguityLine * others.length);
  for (const o of others) {
    // a line whose box is out of reach cannot be mistaken for the owner, so
    // its exact distance is not measured (a large drawing asked this of every
    // line for every spot of every label — LAYOUT-ROBUST-1); `near` is then
    // at least the reach, which is all `amb` reads
    const b = boxOfLine(o);
    const dx = Math.max(b.x0 - (rect.x + rect.w), 0, rect.x - b.x1), dy = Math.max(b.y0 - (rect.y + rect.h), 0, rect.y - b.y1);
    if (dx >= AMBIGUITY_REACH || dy >= AMBIGUITY_REACH) { near = Math.min(near, Math.max(dx, dy)); continue; }
    near = Math.min(near, lineRectDist(o, rect));
    if (near < own + AMBIGUITY_MARGIN && near < AMBIGUITY_REACH) break;
  }
  return { own, near, amb: near < own + AMBIGUITY_MARGIN && near < AMBIGUITY_REACH };
};

/** `edge.meta.seq` as a printable string, or null when there is no number. */
export function edgeSeqLabel(meta: unknown): string | null {
  const seq = (meta as { seq?: unknown } | undefined)?.seq;
  return (typeof seq === 'number' || typeof seq === 'string') ? String(seq) : null;
}

/** Centre of the sequence-number badge for a labelled edge. */
export function edgeSeqBadge(
  pts: Vec[], t: number, text: string, fs: number, weight: number,
  nudge?: LabelOffset,
): { cx: number; cy: number; r: number } {
  // the badge rides with the chip: a lifted label must not leave its number
  // behind on the line
  const rect = edgeLabelChipRect(pts, t, text, fs, weight, nudge);
  return {
    cx: Math.min(pts[0].x, pts[pts.length - 1].x) + 12,
    cy: rect.y + EDGE_SEQ_R,
    r: EDGE_SEQ_R,
  };
}

/**
 * The paint for a connector label's knock-out chip — a connector's only fill.
 *
 * Stated once because the canvas (`EdgeView`) and the exporter both draw this
 * rectangle and they must agree: they did not before this existed, the canvas
 * drawing it at 0.94 alpha and the file at 1.0, so every exported connector
 * label knocked a slightly harder hole in whatever it crossed.
 * `null` means "draw no chip at all" — the transparent case.
 */
export const EDGE_CHIP_OPACITY = 1;

export function edgeDashArray(strokeStyle: string | undefined, strokeWidth = 2): string | undefined {
  if (strokeStyle === 'dashed') return `${Math.max(4, strokeWidth * 3.2).toFixed(1)} 3.2`;
  if (strokeStyle === 'dotted') return '1.6 2.6';
  return undefined;
}

export function edgeChipPaint(
  s: { labelFill?: string; labelFillOpacity?: number } | undefined, canvasBg: string,
): { fill: string; opacity: number } | null {
  const fill = s?.labelFill ?? canvasBg;
  const f = fill.trim().toLowerCase();
  if (f === 'none' || f === 'transparent') return null;
  const op = s?.labelFillOpacity ?? EDGE_CHIP_OPACITY;
  const a = Number.isFinite(op) ? Math.min(1, Math.max(0, op)) : EDGE_CHIP_OPACITY;
  return a <= 0 ? null : { fill, opacity: a };
}
