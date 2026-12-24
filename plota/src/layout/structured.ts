/**
 * Documents whose structure a graph layout cannot express.
 *
 * The layout engine's whole model is "boxes joined by connectors": move the
 * boxes, let the router re-draw the connectors. Two document kinds in this
 * editor break that assumption outright, and running the engine over them
 * destroys the drawing rather than tidying it:
 *
 *   sequence — the actors share one y, are read left to right, and each one
 *     owns a dashed lifeline plus one end of every message on the stack. The
 *     messages are not node-to-node connectors at all: `dsl/build.ts` pins each
 *     one to two absolute points on its row, so `graphOfDoc` drops all twelve
 *     of the OAuth template's messages and hands the engine four unconnected
 *     boxes. With nothing to rank by, the engine clusters them into a column —
 *     the reported "the tidy is messing everything up": actors re-stacked while
 *     the lifelines and every arrow stay behind, pointing at nothing.
 *
 *   figure — the A9 document kit is a typeset page, measured to the printed
 *     millimetre by `dsl/figure.ts`. There is no arrangement to improve and no
 *     way for a graph layout to know it.
 *
 * So this module gives each of them the honest answer. A figure page is
 * refused, with a message that says why. A sequence diagram is genuinely
 * tidied — by the only transform its structure admits: re-space the actor
 * columns on an even pitch, put them back on one row, and carry each lifeline,
 * activation, fragment frame and message endpoint with the column it belongs
 * to. Message rows never move, so the conversation stays in order.
 *
 * ERDs are deliberately absent: their relationships are ordinary node-to-node
 * connectors, so the engine can and should lay them out. Measured on
 * `ecommerce-erd`, a Tidy Up already returns `unchanged`.
 */
import type { DNode, Doc, EdgeEnd, ID, Vec } from '../engine/types.ts';
import { FIGKIT_KINDS } from '../stencils/figkit.ts';
import { shapeInset } from '../engine/shapes.ts';
import { gapFrom } from './tidy.ts';
import type { Placement, SpacingOptions } from './types.ts';

/** A rigid document shape the graph engine must not rearrange. */
export type StructureKind = 'sequence' | 'figure' | 'history';

const FIGKIT_SET = new Set<string>(FIGKIT_KINDS);

/** Shapes a sequence diagram draws *around* its actors rather than beside them. */
const SEQ_FURNITURE = new Set<string>(['lifeline', 'activation', 'fragment']);

/**
 * Which rigid structure a document has, if any.
 *
 * The figure kit is checked first: a figure sequence is built from `figActor`
 * and `figLifeline`, so it is a figure page before it is a sequence diagram.
 */
export function detectStructure(doc: Doc): StructureKind | null {
  const nodes = Object.values(doc.nodes);
  if (nodes.some((n) => !n.hidden && FIGKIT_SET.has(n.kind))) return 'figure';
  if (nodes.some((n) => !n.hidden && n.kind === 'lifeline')) return 'sequence';
  // a git graph's columns are its history: one commit per column, in the
  // order they were made. Ranked as a flowchart, commits on different
  // branches fell into one column (CONFORMANCE-1)
  // (its branch lanes say so, so a git graph merged onto a page is one too)
  if ((doc.meta as Record<string, unknown> | undefined)?.kind === 'gitGraph'
    || nodes.some((n) => !n.hidden && n.meta?.gitLane === true)) return 'history';
  return null;
}

/**
 * The shapes a connector reaches, read the way the diagram type means it. A
 * sequence message is drawn lifeline to lifeline (or pinned at a point on
 * one), never to the actor, so the actor heading a lifeline a message touches
 * is connected too: through the lifeline's `parent` (Mermaid import), its
 * `meta.dslLifelineOf` (DSL build), or an end pinned on its line. Anything
 * else: exactly the shapes the connectors name.
 */
export function connectedShapes(doc: Doc): Set<ID> {
  const out = new Set<ID>();
  const lifelines = Object.values(doc.nodes).filter((n) => n.kind === 'lifeline');
  const owner = (n: DNode): ID | undefined => {
    const of = n.meta?.dslLifelineOf;
    return typeof of === 'string' ? of : n.parent;
  };
  const reach = (id: ID | undefined): void => {
    // walk up through the sequence furniture to the actor it hangs from
    let c = id ? doc.nodes[id] : undefined;
    const seen = new Set<ID>();
    while (c && !seen.has(c.id)) {
      seen.add(c.id);
      out.add(c.id);
      if (c.kind !== 'lifeline' && c.kind !== 'activation') break;
      const up = owner(c);
      c = up ? doc.nodes[up] : undefined;
    }
  };
  for (const e of Object.values(doc.edges)) {
    for (const end of [e.from, e.to]) {
      if (end.node) { reach(end.node); continue; }
      const p = end.point;
      if (!p) continue;
      const l = lifelines.find((n) => Math.abs(n.x + n.w / 2 - p.x) <= Math.max(4, n.w / 2 + 1) && p.y >= n.y - 4 && p.y <= n.y + n.h + 4);
      if (l) reach(l.id);
    }
  }
  return out;
}

/**
 * A block diagram (`block-beta`) is a grid of cells: a cell with no arrow is
 * the diagram, not a leftover, so "not connected" is no finding there.
 */
export const isBlockGrid = (doc: Doc): boolean => (doc.meta as Record<string, unknown> | undefined)?.kind === 'block';

/** What to tell the user when the engine declines to rearrange their drawing. */
export const REFUSAL: Record<StructureKind, string> = {
  sequence: "A sequence diagram's actors, lifelines and messages move together — "
    + 'Tidy cannot rearrange them',
  figure: 'A document figure is a typeset page, laid out to the millimetre — '
    + 'Tidy has nothing to rearrange',
  history: "A git graph's columns are its history — one commit per column, in order — "
    + 'Tidy cannot rearrange them',
};

/** New endpoint geometry for one connector the structured pass carried. */
export interface EdgeGeometry {
  id: ID;
  from?: EdgeEnd;
  to?: EdgeEnd;
  waypoints?: Vec[];
}

export interface StructuredPlan {
  positions: Placement[];
  edges: EdgeGeometry[];
  /** shapes whose box actually changed */
  moved: number;
  /** set instead of a plan when the structure cannot be tidied as asked */
  refusal?: string;
}

const cxOf = (n: { x: number; w: number }): number => n.x + n.w / 2;

/**
 * The actor a lifeline hangs from: the document says so, or the geometry does.
 *
 * The declared link is what the DSL writes and is exact. The fallback is for
 * imported diagrams, and it deliberately tolerates a head that has been
 * dragged off its own line — putting it back is half of what this tidy is for
 * — so it takes the nearest head above the line rather than one that still
 * strictly covers it.
 */
function ownerOf(doc: Doc, life: DNode, tol: number): DNode | null {
  const declared = (life.meta as { dslLifelineOf?: unknown } | undefined)?.dslLifelineOf;
  if (typeof declared === 'string' && doc.nodes[declared]) return doc.nodes[declared];
  const cx = cxOf(life);
  let best: DNode | null = null;
  for (const n of Object.values(doc.nodes)) {
    if (n.hidden || n.id === life.id || SEQ_FURNITURE.has(n.kind)) continue;
    if (n.y > life.y + life.h - 8 || Math.abs(cxOf(n) - cx) > tol) continue;
    if (!best || Math.abs(cxOf(n) - cx) < Math.abs(cxOf(best) - cx)) best = n;
  }
  return best;
}

interface Column {
  actor: DNode;
  lifeline: DNode;
  /**
   * Where the column is now — the LIFELINE's centre, not the actor's.
   *
   * Every message endpoint is pinned to the lifeline, and the lifeline is
   * locked, so it is the one part of a column that a user cannot have dragged
   * out of position. Measuring from the actor head instead is what left the
   * messages of a dragged actor behind: their endpoints no longer matched any
   * column and were skipped.
   */
  cx: number;
  /** where it is going */
  to: number;
}

/** The median of a non-empty list. */
const median = (v: number[]): number => [...v].sort((a, b) => a - b)[v.length >> 1];

/**
 * Re-space a sequence diagram's columns, carrying everything each one owns.
 *
 * The only degree of freedom is the horizontal pitch and the actors' shared
 * row; message rows are the diagram's reading order and are never touched. A
 * locked actor pins the whole grid — the pitch is anchored on it, and if that
 * still cannot place every other locked actor where it already is, the run is
 * refused rather than silently dragging a pinned shape.
 */
export function sequenceTidy(doc: Doc, spacing: SpacingOptions): StructuredPlan {
  const nodes = Object.values(doc.nodes).filter((n) => !n.hidden);
  const lines = nodes.filter((n) => n.kind === 'lifeline').sort((a, b) => cxOf(a) - cxOf(b));
  if (lines.length < 2) return { positions: [], edges: [], moved: 0 };

  const pitches: number[] = [];
  for (let i = 1; i < lines.length; i++) pitches.push(cxOf(lines[i]) - cxOf(lines[i - 1]));
  const columns: Column[] = [];
  const claimed = new Set<ID>();
  for (const life of lines) {
    const actor = ownerOf(doc, life, Math.max(60, median(pitches) / 2));
    if (!actor || claimed.has(actor.id)) continue;
    claimed.add(actor.id);
    columns.push({ actor, lifeline: life, cx: cxOf(life), to: cxOf(life) });
  }
  // the heads' own left-to-right order wins, so dragging one past another is a
  // deliberate re-order and the tidy honours it rather than snapping it back
  columns.sort((a, b) => cxOf(a.actor) - cxOf(b.actor));
  if (columns.length < 2) {
    return { positions: [], edges: [], moved: 0 };
  }

  /**
   * The pitch the drawing already uses, not the engine's from-scratch default.
   *
   * It is read off the LIFELINES for the same reason the columns are: a head
   * the user has just dragged sideways would otherwise poison the sample and
   * every tidy would widen the diagram a little more — the "tidy inflated my
   * drawing" complaint in sequence clothing.
   */
  const widest = Math.max(...columns.map((c) => c.actor.w));
  const gaps = pitches.map((p) => p - widest);
  const pitch = Math.round(widest + gapFrom(gaps, spacing.nodeGap));

  const anchor = columns.findIndex((c) => c.actor.locked);
  const base = anchor >= 0 ? columns[anchor].cx - anchor * pitch : columns[0].cx;
  columns.forEach((c, i) => { c.to = Math.round(base + i * pitch); });
  const pinned = columns.find((c) => c.actor.locked && c.to !== Math.round(cxOf(c.actor)));
  if (pinned) {
    return {
      positions: [], edges: [], moved: 0,
      refusal: `Actor "${pinned.actor.text ?? pinned.actor.id}" is locked where the even `
        + 'spacing cannot reach — unlock it, or unlock the others, and tidy again',
    };
  }

  const rowY = Math.min(...columns.map((c) => c.actor.y));
  // each lifeline starts just under its own head — at the foot of a caption
  // drawn beneath it (a person's name) — as the DSL lays them out: under the
  // tallest head instead, a box beside a person was left 72 px above its line
  // (review D15, SEQ-LIFELINES)
  const topOf = (c: Column): number => {
    const r = { x: c.actor.x, y: rowY, w: c.actor.w, h: c.actor.h };
    const cap = shapeInset(c.actor.kind, r);
    return Math.round(rowY + c.actor.h + (cap.y >= r.y + r.h - 0.5 ? cap.h : 10));
  };
  const lineTop = Math.max(...columns.map(topOf));
  const lineBottom = Math.max(
    lineTop + 80,
    ...columns.map((c) => c.lifeline.y + c.lifeline.h),
  );

  const positions: Placement[] = [];
  for (const c of columns) {
    // a locked actor stays exactly where it is; its column is still the anchor
    if (!c.actor.locked) {
      positions.push({ id: c.actor.id, x: Math.round(c.to - c.actor.w / 2), y: rowY, w: c.actor.w, h: c.actor.h });
    }
    positions.push({
      id: c.lifeline.id,
      x: Math.round(c.to - c.lifeline.w / 2),
      y: topOf(c),
      w: c.lifeline.w,
      h: Math.round(lineBottom - topOf(c)),
    });
  }

  // Matching is done against where the lifelines are NOW, with a tolerance of
  // half the current spacing: a self-message's return leg is drawn a fixed
  // 74px off its own lifeline and has to be recognised as belonging to it.
  const tol = Math.max(40, median(pitches) / 2);
  const shiftAt = (x: number): number | null => {
    let best: Column | null = null;
    for (const c of columns) if (!best || Math.abs(x - c.cx) < Math.abs(x - best.cx)) best = c;
    if (!best || Math.abs(x - best.cx) > tol) return null;
    return Math.round(best.to - best.cx);
  };
  const columnOf = new Map<ID, Column>();
  for (const c of columns) { columnOf.set(c.actor.id, c); columnOf.set(c.lifeline.id, c); }

  // activations ride their lifeline; fragment frames span the whole cast
  for (const n of nodes) {
    if (n.locked || (n.kind !== 'activation' && n.kind !== 'fragment')) continue;
    if (n.kind === 'activation') {
      const dx = shiftAt(cxOf(n));
      if (dx) positions.push({ id: n.id, x: Math.round(n.x + dx), y: n.y, w: n.w, h: n.h });
      continue;
    }
    const x1 = Math.round(Math.min(...columns.map((c) => c.to - c.actor.w / 2)) - 26);
    const x2 = Math.round(Math.max(...columns.map((c) => c.to + c.actor.w / 2)) + 26);
    positions.push({ id: n.id, x: x1, y: n.y, w: x2 - x1, h: n.h });
  }

  const edges: EdgeGeometry[] = [];
  for (const e of Object.values(doc.edges)) {
    if (e.hidden || e.locked) continue;
    const onColumn = (end: EdgeEnd): boolean =>
      (!!end.node && columnOf.has(end.node)) || (!!end.point && shiftAt(end.point.x) !== null);
    // a connector unrelated to the cast (a note leader, say) is left alone
    if (!onColumn(e.from) && !onColumn(e.to)) continue;
    const movePoint = (p: Vec): Vec => {
      const dx = shiftAt(p.x);
      return dx ? { x: Math.round(p.x + dx), y: p.y } : p;
    };
    // a node-anchored end already travels with its node; only pinned points move
    const from = e.from.point ? { ...e.from, point: movePoint(e.from.point) } : undefined;
    const to = e.to.point ? { ...e.to, point: movePoint(e.to.point) } : undefined;
    const waypoints = e.waypoints?.map(movePoint);
    const changed =
      (!!from && from.point!.x !== e.from.point!.x) ||
      (!!to && to.point!.x !== e.to.point!.x) ||
      (!!waypoints && waypoints.some((p, i) => p.x !== e.waypoints![i].x));
    if (changed) edges.push({ id: e.id, from, to, waypoints });
  }

  const moved = positions.filter((p) => {
    const n = doc.nodes[p.id];
    return !n || n.x !== p.x || n.y !== p.y || n.w !== p.w || n.h !== p.h;
  }).length;
  return { positions, edges, moved: moved + edges.length };
}
