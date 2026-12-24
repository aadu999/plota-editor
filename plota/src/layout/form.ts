/**
 * The form of a finished drawing (M23): how compact and how symmetric it is,
 * and how many decisions it draws by the decision-row convention. Used by the
 * Mermaid import's judge (`docOfFlowIR`) and the code flowcharts' decision
 * layout (`dsl/decisionFlow.ts`), so both prefer the same drawing.
 */
import type { Doc } from '../engine/types';

/** A finished drawing as the judges see it (M21–M23). */
export interface Verdict {
  /** the review's weights: crossings, overlaps, labels, titles, transits, page aspect */
  penalty: number; conflicts: number; titles: number; labelHits: number; bends: number; length: number; area: number;
  /** M23, the drawing's form: see `formOf` */
  form: number;
  /** M23: pairs of connectors on one trunk (a bus), which the penalty leaves to the finishing pass */
  shared: number;
  /** M23: pairs of connectors with a shape in common that cross away from it (`adjacentCrossings`) */
  hops: number;
  /** content box width over height, and whether it is in the page band (D7c, P10) */
  aspect: number; inBand: boolean;
}

/** M23: a compact candidate may have this many more bends (or 10 % more) … */
export const FORM_BENDS = 2;
export const formBends = (b: Verdict): number => Math.max(FORM_BENDS, Math.ceil(0.1 * b.bends));
/** … and this much more routed length, being no worse on anything the reader trips on */
export const FORM_LENGTH = 1.1;
/** … and must be better in form by this much (half a row) */
export const FORM_MARGIN = 0.5;

/**
 * The compactness tie-break (M23): `a` is preferred to `b` when it reads as
 * well — no more crossings and overlaps, shared trunks (`x-runbook-lr-3`: a
 * bus of two meanings), title strikes or crossed labels, no
 * higher penalty on the review's weights, its aspect inside the page band
 * when `b`'s is — within a small allowance of bends and length, and is
 * clearly better in form (`formOf`). The allowance is what lets the compact
 * convention through when it costs a turn or two (a decision row's way on
 * leaves from an outcome beside it, and turns back under the decision); it
 * does not let a drawing buy compactness with a tangle.
 */
export const compactWins = (a: Verdict, b: Verdict): boolean =>
  a.conflicts <= b.conflicts && a.titles <= b.titles && a.labelHits <= b.labelHits && a.penalty <= b.penalty
  && a.shared <= b.shared && a.hops <= b.hops
  && (a.inBand || !b.inBand)
  && a.bends <= b.bends + formBends(b) && a.length <= FORM_LENGTH * b.length
  && a.form <= b.form - FORM_MARGIN;

/**
 * May a decision-row candidate `a`, better than `b` by the judge's ordinary
 * rule, win (M23)? It moves shapes across ranks, so a win on the penalty that
 * trips the reader no less — a page term, at the same crossings, overlaps,
 * shared trunks and crossings at a shared shape — must stay within the bend
 * and length allowance (`auth`: aspect into the band for 6 → 11 bends and a
 * loop doubled back on itself; `gen-flow-a`: into the band for +20 %
 * length). A win at equal penalty on bends is the ordinary rule's own
 * (`incident-response`: 20 → 6 bends, +19 % length round the fold). It never
 * trades a crossing for a shared trunk or a hop.
 */
export const rowsMayWin = (a: Verdict, b: Verdict): boolean => {
  const trips = (x: Verdict): number => x.conflicts + x.shared + x.hops;
  return trips(a) <= trips(b) && (trips(a) < trips(b) || a.penalty >= b.penalty
    || (a.bends <= b.bends + formBends(b) && a.length <= FORM_LENGTH * b.length));
};

/**
 * `a` is no worse than `b` on anything the reader trips on or traces —
 * crossings and overlaps, shared trunks, title strikes, crossed labels, the
 * penalty, bends, length — and better on one of them (M23). The page area is
 * left out on purpose: it is the guard against an arrangement flipped by a
 * few pixels (`BALANCED_AREA`), and a drawing better in every one of these
 * is not that.
 */
export const dominates = (a: Verdict, b: Verdict): boolean =>
  a.conflicts <= b.conflicts && a.shared <= b.shared && a.hops <= b.hops && a.titles <= b.titles && a.labelHits <= b.labelHits
  && a.penalty <= b.penalty && a.bends <= b.bends && a.length <= b.length
  && (a.conflicts < b.conflicts || a.shared < b.shared || a.hops < b.hops || a.penalty < b.penalty || a.bends < b.bends);

/**
 * The form of a drawing (M23), lower better, for the judge to prefer a
 * compact, symmetric drawing between candidates that read alike:
 *
 *   form = rows + 2 × log2(content area / shape area) + 0.5 × Σ asymmetry
 *
 * - *rows*: distinct rows the shapes stand on along the flow (centres within
 *   4 px one row) — a decision's outcomes on its own row is a row saved; the
 *   unit of the measure;
 * - *area*: the content box (shapes and routes) over the shapes' own area —
 *   the empty area the reader's eye crosses (P7, HOLA's compactness); halving
 *   it is worth two rows, so a drawing cannot buy a row with a wide, empty one;
 * - *asymmetry* of each decision with two branches or more: |Σ offsets| over
 *   Σ |offsets| of its children's centres from its own along the rank, 0 for
 *   one each side at equal distance or one straight below, 1 for all on one
 *   side. Mild (half a row at most per decision): a balanced decision reads as
 *   a choice, a lopsided one as a main path with a spur (HOLA's symmetry), but
 *   it may only break ties.
 */
export function formOf(d: Doc, area: number, dir?: string): number {
  const across = /^(LR|RL)$/i.test(dir ?? '');
  const shapes = Object.values(d.nodes).filter((n) => n.kind !== 'group' && !n.hidden);
  const at: number[] = [];
  let own = 0;
  for (const n of shapes) {
    const c = across ? n.x + n.w / 2 : n.y + n.h / 2;
    if (!at.some((v) => Math.abs(v - c) <= 4)) at.push(c);
    own += n.w * n.h;
  }
  const centre = (id: string): number | null => {
    const n = d.nodes[id];
    return n ? (across ? n.y + n.h / 2 : n.x + n.w / 2) : null;
  };
  const kids = new Map<string, Set<string>>();
  for (const e of Object.values(d.edges)) {
    const a = e.from.node, b = e.to.node;
    if (!a || !b || a === b || d.nodes[a]?.kind !== 'decision') continue;
    (kids.get(a) ?? kids.set(a, new Set()).get(a)!).add(b);
  }
  let asym = 0;
  for (const [id, ks] of kids) {
    if (ks.size < 2) continue;
    const c0 = centre(id)!;
    let sum = 0, abs = 0;
    for (const k of ks) { const c = centre(k); if (c === null) continue; sum += c - c0; abs += Math.abs(c - c0); }
    if (abs >= 1) asym += Math.abs(sum) / abs;
  }
  return at.length + 2 * Math.log2(Math.max(1, area / Math.max(1, own))) + 0.5 * asym;
}

/**
 * Decisions drawn by the decision-row convention (M23): an outcome on the
 * decision's own row (centres within 4 px across the flow) on each side of
 * it that has one. A decision-row variant is only a candidate when the
 * finished drawing has more of them than the drawing it would replace: the
 * passes after the layered step (a strip's serpentine, a fold) re-place
 * shapes, and a variant whose rows they broke is a different drawing, not
 * the convention (`x-runbook-lr-3`).
 */
export function decisionRowsHeld(d: Doc, dir?: string, local = false): number {
  const declared = /^(LR|RL)$/i.test(dir ?? '');
  const kids = new Map<string, Set<string>>();
  const fedBy = new Map<string, string>();
  for (const e of Object.values(d.edges)) {
    const a = e.from.node, b = e.to.node;
    if (!a || !b || a === b) continue;
    if (!fedBy.has(b)) fedBy.set(b, a);
    if (d.nodes[a]?.kind !== 'decision') continue;
    (kids.get(a) ?? kids.set(a, new Set()).get(a)!).add(b);
  }
  let held = 0;
  for (const [id, ks] of kids) {
    const n = d.nodes[id];
    if (!n || ks.size < 2) continue;
    // A0 PR 5.4: on a folded drawing the flow turns, so a row is read across
    // the way the decision is entered (its first feeder), not the declared one
    const p = local ? d.nodes[fedBy.get(id) ?? ''] : undefined;
    const across = p ? Math.abs(p.x + p.w / 2 - (n.x + n.w / 2)) > Math.abs(p.y + p.h / 2 - (n.y + n.h / 2)) : declared;
    const row = across ? n.x + n.w / 2 : n.y + n.h / 2;
    const at = across ? n.y + n.h / 2 : n.x + n.w / 2;
    let before = false, after = false;
    for (const k of ks) {
      const m = d.nodes[k];
      if (!m || Math.abs((across ? m.x + m.w / 2 : m.y + m.h / 2) - row) > 4) continue;
      if ((across ? m.y + m.h / 2 : m.x + m.w / 2) < at) before = true; else after = true;
    }
    if (before || after) held++;
  }
  return held;
}
