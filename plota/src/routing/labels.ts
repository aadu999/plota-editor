/**
 * Connector-label collision avoidance.
 *
 * A label pinned at the midpoint of its route lands on a shape roughly as
 * often as not: the midpoint of an L-shaped detour is exactly where the shape
 * being detoured around is. This slides the label along its own path to the
 * first position that is clear of shapes, of the connector's own drag handles,
 * and of every label already placed.
 *
 * Determinism is the whole point — the candidate list is fixed, the edges are
 * visited in sorted id order, and the first clear candidate wins. Two renders
 * of the same document put every label on the same pixel, which is what lets
 * the canvas and the exporter agree without sharing state.
 */
import type { DNode, DEdge, NodeStyle, Rect, Theme, Vec } from '../engine/types';
import {
  edgeLabelChipRect, labelOffsets, labelAmbiguity, offTrack, besideOwnLine, LABEL_GAP_LEGACY, type LabelOffset,
} from '../style/edgeLabelGeometry.ts';
import { PASSTHROUGH_KINDS, segmentsOf } from '../engine/routing.ts';
import { inkBand, captionBand } from '../style/labelGeometry.ts';
import { THEME } from '../engine/theme.ts';

/**
 * Positions tried, in order: the midpoint first, then outwards in alternating
 * pairs. Stopping at 0.16/0.84 keeps the label off the arrow heads and out of
 * the port slots, where it would collide with the shape it is attached to.
 */
export const LABEL_CANDIDATES: readonly number[] = [
  0.5, 0.42, 0.58, 0.34, 0.66, 0.28, 0.72, 0.22, 0.78, 0.16, 0.84,
];

/**
 * Positions for a branch out of a decision (M22): the label belongs next to
 * the vertex it leaves by — "Yes" under the south vertex, "No" beside the
 * east one — the flowchart convention, and what tells two branches leaving
 * one diamond apart. The first is where the chip just clears the shape at the
 * start of the path, then outward in steps of 8 px along the first run (not
 * past the middle), then the usual positions, midpoint first: a branch whose
 * first run is too short for its label is placed as any other connector.
 * Shapes are blockers, so a spot too near is skipped, never drawn on the
 * diamond.
 */
export function sourceCandidates(pts: Vec[], chip: { w: number; h: number }): number[] {
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  if (total <= 0 || pts.length < 2) return [...LABEL_CANDIDATES];
  const horizontal = Math.abs(pts[1].y - pts[0].y) < 0.5;
  const lead = (horizontal ? chip.w : chip.h) / 2 + 6;
  const first = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
  const out: number[] = [];
  for (let d = lead; d <= Math.min(total / 2, first); d += 8) out.push(d / total);
  for (const t of LABEL_CANDIDATES) if (!out.includes(t)) out.push(t);
  return out;
}

/** Radius of the endpoint grab circles `EdgeHandles` draws, in document units. */
const HANDLE_R = 12;
/** Half-extent of a segment or waypoint handle pill. */
const PILL = 10;

/**
 * How much a blocker counts when no spot is free and the least-bad one is
 * chosen. A drag handle is editor chrome that never reaches an export, so
 * touching one costs little; a connector through the chip makes the label read
 * as that connector's (P11), so a line counts far more than its 4 px strip's
 * area. With a free spot available none of this is consulted.
 */
export type Blocker = Rect & { weight?: number };
const HANDLE_WEIGHT = 0.1;
const LINE_WEIGHT = 20;

const area = (a: Rect, b: Rect): number => {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
};

/** The drag handles of one connector, as rectangles a label must avoid. */
export function handleRects(points: Vec[], waypoints: Vec[] = []): Rect[] {
  const out: Rect[] = [];
  const box = (p: Vec, r: number) => out.push({ x: p.x - r, y: p.y - r, w: r * 2, h: r * 2 });
  if (points.length) { box(points[0], HANDLE_R); box(points[points.length - 1], HANDLE_R); }
  for (const w of waypoints) box(w, PILL);
  for (const s of segmentsOf(points)) if (s.movable) box(s.mid, PILL);
  return out;
}

/**
 * How far off the line the chip may be lifted, in document units.
 *
 * Tried only after every position ALONG the path has been rejected, so a
 * diagram that was already clean is byte-identical. The steps are a chip
 * height and a bit (a chip is 15 px per line), so a lifted label clears the
 * thing it was sitting on rather than half-clearing it; two steps is the most
 * that still reads as belonging to its connector.
 */
export const LABEL_NUDGES: readonly number[] = [0, -19, 19, -38, 38];

export interface LabelNudge { dx: number; dy: number }
export interface LabelPlacement { t: number; rect: Rect; overlap: number; nudge: LabelNudge }
/**
 * What a planned label needs: where along the path, how far off it, which
 * side of it and how narrow it wraps (`LabelOffset`). Both renderers pass the
 * whole spot to `edgeLabelChip`.
 */
export interface LabelSpot extends LabelOffset { t: number }

const NO_NUDGE: LabelNudge = { dx: 0, dy: 0 };

/**
 * Slide a label along its path to the least-blocked candidate position.
 * `rectAt` states the chip's geometry; passing it in rather than computing it
 * here is what lets the canvas and the exporter share the *decision* while
 * each keeps its own chrome.
 */
export function placeLabel(
  rectAt: (t: number, nudge: LabelNudge) => Rect, blockers: readonly Blocker[],
  candidates: readonly number[] = LABEL_CANDIDATES,
  /** perpendicular direction at `t`; omit for the old slide-only behaviour */
  normalAt: (t: number) => { x: number; y: number } = () => ({ x: 0, y: 0 }),
  nudges: readonly number[] = LABEL_NUDGES,
): LabelPlacement {
  let best: LabelPlacement | null = null;
  // Nudge 0 is tried across EVERY candidate before any chip is lifted, so a
  // diagram with room on the line is placed exactly as it was before this
  // second dimension existed.
  for (const dist of nudges) {
    for (const t of candidates) {
      const n = dist === 0 ? NO_NUDGE : (() => {
        const u = normalAt(t);
        // + 0 normalises -0, which serialises differently in the two renderers
        return { dx: u.x * dist + 0, dy: u.y * dist + 0 };
      })();
      const rect = rectAt(t, n);
      let overlap = 0;
      for (const b of blockers) overlap += area(rect, b) * (b.weight ?? 1);
      if (overlap <= 0) return { t, rect, overlap: 0, nudge: n };
      // Candidates are ordered by how far they drift from the midpoint, so a
      // strict improvement is the only reason to move further out.
      if (!best || overlap < best.overlap) best = { t, rect, overlap, nudge: n };
    }
  }
  return best!;
}

/** The audit's "label far from its line" (`D5_chip_far`). */
const FAR = 40;
/** Fallback costs, on the overlap scale (a line through a chip is ~1000). */
const AMB_COST = 600;
const FAR_COST = 300;

/** `clear`: a spot at the line, free of shapes, chips and lines, read as this line's */
interface Chosen { spot: LabelSpot; rect: Rect; clear: boolean }

/** How many spots at the line are clear of shapes and lines and read as this line's. */
function freeAtLine(
  pts: Vec[], label: string, fs: number, weight: number,
  fixed: readonly Blocker[], others: readonly Vec[][], cands: readonly number[] = LABEL_CANDIDATES,
): number {
  let n = 0;
  for (const tier of labelOffsets(pts, label, fs, weight)) {
    if (tier.lifted) break;
    for (const t of cands) {
      for (const off of tier.offsets(t)) {
        const rect = edgeLabelChipRect(pts, t, label, fs, weight, off);
        if (fixed.some((b) => area(rect, b) > 0) || !besideOwnLine(pts, rect)) continue;
        if (!labelAmbiguity(pts, others, rect).amb) n++;
      }
    }
  }
  return n;
}

/**
 * Pick a chip for one connector.
 *
 * The offsets come from `labelOffsets` in tiers — at the line on its usual
 * side, at the line on the other side, wrapped narrower, then lifted one chip
 * height, and only as a last resort the old two-height lift. Within a tier
 * the positions run from the midpoint outwards. The first spot that is clear
 * of shapes, chips and other lines AND reads as this line's wins; a spot
 * touching only this connector's own drag handles (editor chrome, never
 * exported) is preferred to lifting; failing everything, the least-bad by
 * weighted overlap plus the ambiguity and distance costs.
 *
 * `gap` (omitted: the current `LABEL_GAP`) is the chip's gap at the line; at
 * the current gap a spot at the line must also keep it from the whole of its
 * own line (`besideOwnLine`). The legacy pass (`LABEL_GAP_LEGACY`) is today's
 * planner before decision 1, unchanged.
 */
function chooseSpot(
  pts: Vec[], label: string, fs: number, weight: number,
  hard: readonly Blocker[], handles: readonly Blocker[], others: readonly Vec[][],
  cands: readonly number[] = LABEL_CANDIDATES, gap?: number,
): Chosen {
  const tiers = labelOffsets(pts, label, fs, weight, gap);
  type Cand = { spot: LabelSpot; rect: Rect; hard: number; soft: number; amb: boolean; far: boolean; tier: number };
  const all: Cand[] = [];
  let softBest = null as Cand | null;
  for (let ti = 0; ti < tiers.length; ti++) {
    const tier = tiers[ti];
    for (const t of cands) {
      for (const off of tier.offsets(t)) {
        const rect = edgeLabelChipRect(pts, t, label, fs, weight, off);
        let h = 0;
        for (const b of hard) h += area(rect, b) * (b.weight ?? 1);
        let soft = 0;
        for (const b of handles) soft += area(rect, b) * (b.weight ?? 1);
        const { own, amb } = labelAmbiguity(pts, others, rect);
        const far = own > FAR;
        const spot: LabelSpot = { t, ...off };
        const c: Cand = { spot, rect, hard: h, soft, amb, far, tier: ti };
        const beside = gap !== undefined || tier.lifted || besideOwnLine(pts, rect);
        if (h <= 0 && !amb && !far && beside) {
          if (soft <= 0) return { spot, rect, clear: !tier.lifted };
          // at the line, touching only its own handles, beats lifting
          if (!tier.lifted && (!softBest || soft < softBest.soft)) softBest = c;
        }
        all.push(c);
      }
    }
    // a whole at-the-line tier tried: a handle-only spot there beats any lift
    if (softBest && tiers[ti + 1]?.lifted) return { spot: softBest.spot, rect: softBest.rect, clear: true };
  }
  if (softBest) return { spot: softBest.spot, rect: softBest.rect, clear: true };
  let best: Cand | null = null, bestCost = Infinity;
  for (const c of all) {
    const cost = c.hard + c.soft + (c.amb ? AMB_COST : 0) + (c.far ? FAR_COST : 0);
    if (cost < bestCost) { best = c; bestCost = cost; }
  }
  return { spot: best!.spot, rect: best!.rect, clear: false };
}

export interface LabelPlanArgs {
  edges: DEdge[];
  nodes: Record<string, DNode>;
  /** the routed polyline of an edge — supplied by the caller so this module
   *  never has to know which routing mode produced it */
  points: (e: DEdge) => Vec[];
  /** font size and weight the chip is measured at */
  metrics: (e: DEdge) => { fs: number; weight: number };
  /** optional document theme so frame title bands and outside captions match the rendered typography */
  theme?: Theme;
}

const labelled = (e: DEdge): boolean => !e.hidden && !!e.label;

/**
 * Automatic `labelPos` for every connector that has not been given one by
 * hand. Edges with an explicit `labelPos` are honoured and their chips are
 * reserved first, so a hand-placed label pushes the automatic ones aside
 * rather than the other way round.
 */
export function planLabels(args: LabelPlanArgs): Record<string, LabelSpot> {
  const { edges, nodes, points, metrics, theme } = args;
  const work = edges.filter(labelled).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (!work.length) return {};

  const th = theme?.node as Record<string, NodeStyle | undefined> | undefined;
  const base = THEME.node as Record<string, NodeStyle | undefined>;
  const nodeStyle = (n: DNode): NodeStyle => ({
    ...(base[n.styleKey ?? n.kind] ?? {}),
    ...(th?.[n.styleKey ?? n.kind] ?? th?.[n.kind] ?? {}),
    ...(n.style ?? {}),
  });

  const shapes: Rect[] = [];
  for (const n of Object.values(nodes)) {
    if (n.hidden) continue;
    if (PASSTHROUGH_KINDS.has(n.kind)) {
      // a frame is passed through, but not its title: a chip on "Third
      // parties" read as part of the title (the audit's D5e)
      if (n.kind === 'group' || n.kind === 'plane') {
        const band = inkBand(n, nodeStyle(n), 2);
        if (band) shapes.push(band);
      }
      continue;
    }
    shapes.push({ x: n.x - 2, y: n.y - 2, w: n.w + 4, h: n.h + 4 });
    // an outside caption is part of the shape (the router avoids it already);
    // a chip moved 3 px further off its line by decision 1 found the AWS
    // document's captions it had missed by a pixel
    const cap = captionBand(n, nodeStyle(n));
    if (cap) shapes.push(cap);
  }

  const taken: Rect[] = [];
  const out: Record<string, LabelSpot> = {};
  const chipOf = (e: DEdge, pts: Vec[]) => {
    const m = metrics(e);
    return (t: number, nudge: LabelNudge) =>
      edgeLabelChipRect(pts, t, e.label ?? '', m.fs, m.weight, nudge);
  };

  // pass 1 — reserve the hand-placed chips
  for (const e of work) {
    if (e.labelPos === undefined) continue;
    const pts = points(e);
    if (pts.length < 2) continue;
    taken.push(chipOf(e, pts)(e.labelPos, NO_NUDGE));
  }
  /*
   * Other connectors are blockers too. A label a line runs through reads as
   * belonging to that line — principle P11 in
   * docs/internal/architecture/70-clean-diagram-principles.md, measured as
   * `rlab`: 3 on the reported e-commerce chart, 2 on a generated TD flow,
   * with nothing here even looking. Each segment is a 4 px strip, so a chip
   * that lands on a line is blocked and slides or lifts to a clear spot.
   */
  const strips = new Map<string, Blocker[]>();
  for (const e of edges) {
    if (e.hidden) continue;
    const pts = points(e);
    const rs: Blocker[] = [];
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i], b = pts[i + 1];
      rs.push({ x: Math.min(a.x, b.x) - 2, y: Math.min(a.y, b.y) - 2, w: Math.abs(a.x - b.x) + 4, h: Math.abs(a.y - b.y) + 4, weight: LINE_WEIGHT });
    }
    strips.set(e.id, rs);
  }
  const linesBut = (id: string): Blocker[] => {
    const out: Blocker[] = [];
    for (const [k, rs] of strips) if (k !== id) out.push(...rs);
    return out;
  };

  // other connectors' polylines, for the ambiguity test below
  const lineSegs = new Map<string, Vec[]>();
  for (const e of edges) if (!e.hidden) lineSegs.set(e.id, points(e));

  // pass 2 — at the line first (either side, then wrapped narrower), lifted
  // only when nothing at the line is clear and unambiguous (M18, L4).
  //
  // Most constrained first: a label with one clear spot at its line is
  // placed before a neighbour with ten, so the neighbour does not take the
  // one. In id order, `submit` on the lower of two close parallel lines was
  // lifted over the upper one and sat in the only spot `edit` had, which was
  // then lifted twice as far — both read as the other line's.
  type Ctx = { e: DEdge; pts: Vec[]; handles: Blocker[]; fixed: Blocker[]; others: Vec[][]; fs: number; weight: number; free: number; cands: readonly number[] };
  const ctxs: Ctx[] = [];
  for (const e of work) {
    if (e.labelPos !== undefined) continue;
    const pts = points(e);
    if (pts.length < 2) { out[e.id] = { t: 0.5, dx: 0, dy: 0 }; continue; }
    const handles = handleRects(pts, e.waypoints ?? []).map((r) => ({ ...r, weight: HANDLE_WEIGHT }));
    const fixed: Blocker[] = [...shapes, ...linesBut(e.id)];
    const m = metrics(e);
    const others: Vec[][] = [];
    for (const [k, ps] of lineSegs) if (k !== e.id && ps.length > 1) others.push(...offTrack(ps, pts));
    const label = e.label ?? '';
    // a decision's branch is labelled at the vertex it leaves by (M22)
    const cands = nodes[e.from.node ?? '']?.kind === 'decision'
      ? sourceCandidates(pts, edgeLabelChipRect(pts, 0, label, m.fs, m.weight)) : LABEL_CANDIDATES;
    ctxs.push({ e, pts, handles, fixed, others, fs: m.fs, weight: m.weight, cands, free: freeAtLine(pts, label, m.fs, m.weight, fixed, others, cands) });
  }
  // a stable sort over the id-ordered list: ties keep id order
  ctxs.sort((a, b) => a.free - b.free);
  //
  // Decision 1 (2026-10-08): a chip at its line sits `LABEL_GAP` (7 px)
  // beside it. A label with no clear spot at its line at that gap keeps
  // today's placement — the planner as it was, at the 4 px gap, lifts and
  // least-bad fallback included — rather than being lifted or struck for
  // the sake of 3 px; the design report counts it (`labelGapTight`).
  for (const c of ctxs) {
    const hard = [...c.fixed, ...taken];
    let spot = chooseSpot(c.pts, c.e.label ?? '', c.fs, c.weight, hard, c.handles, c.others, c.cands);
    if (!spot.clear) spot = chooseSpot(c.pts, c.e.label ?? '', c.fs, c.weight, hard, c.handles, c.others, c.cands, LABEL_GAP_LEGACY);
    out[c.e.id] = spot.spot;
    taken.push(spot.rect);
  }
  return out;
}

/**
 * Identity-memoised `planLabels`. A render asks for one edge at a time; the
 * plan is a whole-document answer, so it is computed once per (edges, nodes)
 * pair and then read out per edge. Same trick, and same reason, as the
 * whole-graph routing cache.
 */
let lastPlan: { edges: DEdge[]; nodes: Record<string, DNode>; theme?: Theme; plan: Record<string, LabelSpot> } | null = null;

const FALLBACK: LabelSpot = { t: 0.5, dx: 0, dy: 0 };

/**
 * Where a connector's label goes: along the path, and off it.
 *
 * Both renderers call this and both apply both numbers, which is what keeps
 * the screen and the file on the same pixel.
 */
export function labelSpotFor(edge: DEdge, args: LabelPlanArgs): LabelSpot {
  if (edge.labelPos !== undefined) return { t: edge.labelPos, dx: 0, dy: 0 };
  if (!lastPlan || lastPlan.edges !== args.edges || lastPlan.nodes !== args.nodes || lastPlan.theme !== args.theme) {
    lastPlan = { edges: args.edges, nodes: args.nodes, theme: args.theme, plan: planLabels(args) };
  }
  return lastPlan.plan[edge.id] ?? FALLBACK;
}

/** Just the position along the path, for callers that cannot draw a nudge. */
export function labelPosFor(edge: DEdge, args: LabelPlanArgs): number {
  return labelSpotFor(edge, args).t;
}

/** Drop the memo — tests and the exporter's own cache reset use this. */
export function clearLabelPlan(): void { lastPlan = null; }
