/**
 * The composition optimizer (A0 PR 6.1; the families PR 6.3–6.7): one solve
 * state built from a finished drawing, improved in place by typed moves under
 * a deterministic step budget (`improve`, routing mode A), then routed
 * globally once (mode B, as the canvas draws it) and verified against the
 * drawing it started from by the review itself (`evaluateDoc`, PR 6.a: the
 * objective is the review's score). The verified state ships only when
 * `comparePenalty` prefers it, the guards hold (`holds`: no more crossings,
 * hops, or bends past the allowance) and no near-miss alignment is added;
 * when it does not, up to `WALK_BACK` of the last kept moves are walked back
 * (each one more global routing; 0 — measured, a walk-back never verified
 * where the whole run did not), else the drawing ships as it came.
 *
 * Nothing is routed or measured for a chart no family proposes a move on;
 * the review is asked only when the search's own sum improved and the guards
 * hold on its mode-A measures.
 */
import type { DNode, Doc, Vec } from '../../../engine/types.ts';
import { MIN_PAGE } from '../../../io/pageFit.ts';
import { routedExtent } from '../../routedMetrics.ts';
import { nearMisses } from '../../seat.ts';
import { semanticGraphOfDoc } from '../ir/adapters.ts';
import { BENDS_PER_CONNECTOR, comparePenalty, reviewOnlyPoints, type PenaltyVector } from '../objective/penalty.ts';
import { evaluateDoc } from '../objective/evaluate.ts';
import { evaluateOnce, seedEvaluation } from '../objective/once.ts';
import { routeAll } from '../routing/local.ts';
import { buildSolveState } from '../state/build.ts';
import type { SolveState } from '../state/types.ts';
import { setTroubleFilter, troubleOf } from './generators.ts';
import { searchObjective, type ExtraTerms } from './objective.ts';
import { improve, improveDeep, type DeepOptions, type SearchBudget, type SearchResult } from './search.ts';
import { diagnosticFilter } from './troubles.ts';
import type { MoveGenerator } from './types.ts';
import { PROFILE } from '../plan/profile.ts';
import { DEFAULT_SPACING } from '../../types.ts';

/** The import's page margin around the routed drawing (`buildFlow`'s MARGIN). */
const PAGE_MARGIN = 48;
/** Kept moves the verifier may walk back when the whole run does not verify (ours). */
export const WALK_BACK = 0;
/**
 * Earlier stage ends the verifier may fall back to when the last stage's
 * state does not verify (A0 PR 8.9; each one more global routing): 1, the
 * state the first stage ended in — so a later stage never loses what the
 * shipped families found (measured: without it x-runbook-td-3 lost its fold
 * to a deep stage whose state added a hop).
 */
export const STAGE_FALLBACK = 1;

/**
 * The search's budget for a chart of `connectors` connectors: deterministic
 * and size-scaled (A0 §3.6 — steps decide, no clock). Ours, by measurement
 * (A0 §10, PR 6.8): `stepsPerConnector` measurements per connector
 * (`stepsMin` to `stepsMax`), and mode A may route at most `routings` × the
 * chart's connectors plus `routedMin` in all — so the search costs a bounded
 * share of one of the chart's own whole routings. Larger budgets (2 steps
 * and 2 routings per connector) found the same review on the 79 at 2–3× the
 * time.
 */
export const BUDGET = { stepsMin: 4, stepsMax: 16, stepsPerConnector: 0.25, routings: 0.34, routedMin: 12 };
/**
 * Past `LARGE_CHART` connectors (the import's `LARGE_EDGES`) the import's
 * finishing is bounded to one order and its first holding candidates, which
 * saves several whole routings; the search may spend `LARGE.routings` of the
 * chart's whole routings there instead (measured on `phm`, A0 §10 PR 6.8).
 */
export const LARGE_CHART = PROFILE.largeConnectors;
export const LARGE = { stepsMax: 40, routings: 4 };
export const budgetFor = (connectors: number): SearchBudget => {
  const large = connectors > LARGE_CHART;
  return {
    steps: Math.max(BUDGET.stepsMin, Math.min(large ? LARGE.stepsMax : BUDGET.stepsMax, Math.round(BUDGET.stepsPerConnector * connectors))),
    routed: (large ? LARGE.routings : BUDGET.routings) * connectors + BUDGET.routedMin,
  };
};

/** A share of a budget, in both units (at least one step). */
export const scaleBudget = (b: SearchBudget, share: number): SearchBudget => ({ steps: Math.max(1, Math.round(b.steps * share)), routed: b.routed * share });

export interface OptimizeOptions {
  /** the chart's direction word (P10; D12's declared direction) */
  dir?: string;
  gens: readonly MoveGenerator[];
  /** what the search may spend (`budgetFor`); a number is a step budget alone */
  steps: number | SearchBudget;
  /** composition terms for the search (PR 6.2), built from the start state */
  extra?: (s: SolveState) => ExtraTerms;
  /**
   * Later stages (A0 PR 8.8–8.9), each run from where the one before it
   * stopped, in the same state and the same verification: a greedy stage
   * over other families (`deep` absent), or the bounded non-greedy stage
   * (`deep`: two-move lookahead or a beam). `diagnostic`: moves generated
   * only from the regions of the worst troubles (`troubles.ts`).
   */
  stages?: readonly SearchStage[];
}

export interface SearchStage {
  gens: readonly MoveGenerator[];
  budget: SearchBudget;
  diagnostic?: boolean;
  deep?: DeepOptions;
}

export interface OptimizeResult {
  doc: Doc;
  /** the move keys of the shipped state (empty: the drawing as it came) */
  kept: string[];
  search: SearchResult | null;
  before: PenaltyVector | null;
  after: PenaltyVector | null;
  /** global routings + review measurements spent verifying */
  verified: number;
  /** the search's own sum, start and end (its proxy of the review on mode A's routes) */
  sum?: [number, number];
}

/**
 * Near-miss alignments (D13, as `layout/seat.ts` counts them for the
 * finishing pass): the optimizer never ships more than it was given — a move
 * that lands a shape a few pixels off a neighbour's line is a defect the
 * finishing pass exists to remove (`tests/seatAffinity.test.mjs`).
 */
export function missesOf(doc: Doc): number {
  const placed = new Map(Object.values(doc.nodes).filter((n) => !n.hidden).map((n) => [n.id, { id: n.id, x: n.x, y: n.y, w: n.w, h: n.h }]));
  const frames = new Set(Object.values(doc.nodes).filter((n) => n.parent).map((n) => n.parent));
  return nearMisses({ placed, parent: (id) => doc.nodes[id]?.parent, isFrame: (id) => frames.has(id) || doc.nodes[id]?.kind === 'group' });
}

/**
 * What the review's sum may not buy (ours, PR 6.8): a shipped state has no
 * more routed crossings and no more hops than the drawing it was given, and
 * no more bends than the larger of 10 % more (`BEND_SLACK`) and the review's
 * own allowance of two per connector. Measured: without it `fanout` took the
 * review 3.74 → 0.41 by moving its hub into a corner — three hops and six
 * bends more, which the review does not count and a reader does.
 */
export const BEND_SLACK = 0.1;
let guards = true;
/** Switch the guards (tools measure what they refuse); returns the previous setting. */
export function setGuards(on: boolean): boolean { const was = guards; guards = on; return was; }
interface Counts { crossings: number; hops: number; bends: number }
export function holds(a: Counts, b: Counts, connectors: number, bends = true): boolean {
  return !guards || (a.crossings <= b.crossings && a.hops <= b.hops
    && (!bends || a.bends <= Math.max(b.bends * (1 + BEND_SLACK), BENDS_PER_CONNECTOR * connectors)));
}

/** Points per near-miss in the search's sum (ours: a crossing's 4 — the verifier refuses any added). */
export const MISS_WEIGHT = 4;

/** D13 near-misses of the state's placement (as `missesOf` counts a document's). */
function missesOfState(s: SolveState): number {
  const g = s.graph, p = s.placement;
  const placed = new Map(g.nodes.map((v) => [v.id, { id: v.id, x: p.x[v.index], y: p.y[v.index], w: p.w[v.index], h: p.h[v.index] }]));
  return nearMisses({ placed, parent: (id) => g.nodes[g.nodeIndex.get(id) ?? -1]?.parent ?? undefined, isFrame: (id) => !!g.nodes[g.nodeIndex.get(id) ?? -1]?.container });
}

/** The emitted state on a page that holds its routed drawing, nothing left of or above where the drawing started. */
export function fitted(d: Doc, base: Doc): Doc {
  const min = (doc: Doc): [number, number] => {
    let x = Infinity, y = Infinity;
    for (const n of Object.values(doc.nodes)) if (!n.hidden) { x = Math.min(x, n.x); y = Math.min(y, n.y); }
    return [x, y];
  };
  const [bx, by] = min(base), [nx, ny] = min(d);
  const dx = Math.max(0, bx - nx), dy = Math.max(0, by - ny);
  let out = d;
  if (dx || dy) {
    const nodes = Object.fromEntries(Object.entries(d.nodes).map(([id, n]) => [id, { ...n, x: n.x + dx, y: n.y + dy }]));
    out = { ...d, nodes };
  }
  const far = routedExtent(out);
  return { ...out, width: Math.max(MIN_PAGE, Math.round(far.x + PAGE_MARGIN)), height: Math.max(MIN_PAGE, Math.round(far.y + PAGE_MARGIN)) };
}

/** Every connector's route of `doc`: the IR's from the state as built, the rest (hidden, free-ended) routed as the canvas does. */
function baseRoutes(doc: Doc, g: ReturnType<typeof semanticGraphOfDoc>, routes: ReadonlyMap<number, Vec[]>): Record<string, Vec[]> {
  const out: Record<string, Vec[]> = {};
  const rest = Object.values(doc.edges).some((e) => !e.hidden && !g.edgeIndex.has(e.id)) ? routeAll(doc) : {};
  for (const e of Object.values(doc.edges)) {
    if (e.hidden) continue;
    const i = g.edgeIndex.get(e.id);
    out[e.id] = i === undefined ? rest[e.id] ?? [] : routes.get(i) ?? [];
  }
  return out;
}

export function optimizeDoc(doc: Doc, opts: OptimizeOptions): OptimizeResult {
  const none: OptimizeResult = { doc, kept: [], search: null, before: null, after: null, verified: 0 };
  if ((typeof opts.steps === 'number' ? opts.steps : opts.steps.steps) <= 0 || !opts.gens.length) return none;
  const g = semanticGraphOfDoc(doc, opts.dir);
  if (g.nodes.length < 2 || !g.edges.length) return none;
  // nothing is routed or measured unless some family has a move to propose
  const bare = buildSolveState(g, doc, { measure: 'none' });
  // (the trouble filter reads routes, which the bare state has none of)
  const was = setTroubleFilter(false);
  let any = false;
  try {
    any = opts.gens.some((gen) => !gen.propose(bare, null)[Symbol.iterator]().next().done);
  } finally {
    setTroubleFilter(was);
  }
  if (!any) return none;
  // the drawing as the canvas routes it (memoised from the import when it just routed it), indexed
  const s = buildSolveState(g, doc, { measure: 'routes', analysis: bare.analysis });
  // near-misses in the search too, at a crossing's weight: the verifier refuses any added (`missesOf`),
  // so the search should not spend its budget on states it would refuse
  const userExtra = opts.extra?.(s);
  const misses = (st: SolveState): number => missesOfState(st) * MISS_WEIGHT * 10 / Math.max(st.graph.edges.length, 6);
  const obj = searchObjective(doc, s, { extra: (st) => (userExtra ? userExtra(st) : 0) + misses(st) });
  const start = obj.full(s).score;
  // the guards on the search's own (mode A) measures — crossings and hops; bends are left to the
  // global routing, which straightens what mode A's local routes bend: a state they refuse is not
  // worth a global routing
  const counts = (): { crossings: number; hops: number; bends: number } => ({
    crossings: s.routing.crossings.crossings(), hops: s.routing.crossings.adjacentCrossings(), bends: s.penalty.tie.bends,
  });
  const counts0 = counts();
  const routes0 = new Map(s.routing.routes);
  const order = (m: { scope: { nodes: readonly number[] } }): number => troubleOf(s, m.scope.nodes);
  const search = improve(s, obj, opts.gens, opts.steps, order);
  // where each stage ended: a later stage may leave a state the verifier refuses, and the state an
  // earlier one ended in is then verified instead (`STAGE_FALLBACK`), so a stage never costs what the
  // stages before it found
  // (a mark keeps the ports as they stood: a refresh re-faces soft ports, which a move's undo does not
  // put back — measured on phm, walking back without them drew two more hops)
  const marks = [{ n: search.kept.length, score: s.penalty.score, counts: counts(), ports: new Map(s.ports.ends) }];
  for (const st of opts.stages ?? []) {
    const filter = st.diagnostic ? (x: SolveState) => diagnosticFilter(x) : undefined;
    if (st.deep) improveDeep(s, obj, st.gens, st.budget, order, st.deep, search, filter);
    else improve(s, obj, st.gens, st.budget, order, { filter, out: search });
    marks.push({ n: search.kept.length, score: s.penalty.score, counts: counts(), ports: new Map(s.ports.ends) });
  }
  none.sum = [start, s.penalty.score];
  // the review is asked only of a state whose search sum improved (a state better on bends or length
  // alone is not a review improvement worth a global routing) and that holds the guards on its mode-A
  // measures; the last stage's state first, then the first stage's
  const seen = new Set<number>();
  const tries = [marks[marks.length - 1], ...marks.slice(0, STAGE_FALLBACK)].filter((m) => {
    if (!m.n || seen.has(m.n) || !(m.score < start - 0.005) || !holds(m.counts, counts0, g.edges.length, false)) return false;
    seen.add(m.n);
    return true;
  });
  if (!tries.length) return { ...none, search };
  // the review of the drawing as it came, on its routes as the canvas drew them
  const evB = evaluateDoc(doc, { dir: opts.dir, graph: g, routes: baseRoutes(doc, g, routes0) });
  const before = evB.penalty;
  // the constructors' judge asks the same of the drawing when it ships as it came (A0 PR 7.7)
  seedEvaluation(doc, opts.dir, evB);
  let verified = 1;
  const misses0 = missesOf(doc);
  let at = search.kept.length;
  // the candidate states are verified in turn (at most two: the last stage's, then the first's) and
  // the first that beats the drawing as it came and holds the guards against it ships — a later stage
  // is never taken on the search's word alone (measured on phm: mode A said better, the global routing
  // four crossings and four hops worse). The first stage's state is verified only when the last
  // stage's does not verify (A0 PR 7.6: the second verification was the import's whole cost of the
  // structural stages on gen-arch-td-a; measured on the 84 and the 79, of the six imports that
  // verified both, none had the first stage's state better when the last one verified, and none had
  // it verify when the last one did not)
  let best: OptimizeResult | null = null;
  for (const t of tries) {
    if (best) break;
    while (at > t.n) search.undos[--at]();
    s.ports.ends = new Map(t.ports);
    const d = fitted(obj.doc(s), doc);
    const evA = evaluateDoc(d, { dir: opts.dir, graph: g });
    const after = evA.penalty;
    verified++;
    if (comparePenalty(after, before) < 0 && holds(evA.measures, evB.measures, g.edges.length) && missesOf(d) <= misses0) {
      best = { doc: d, kept: search.kept.slice(0, t.n), search, before, after, verified, sum: [start, t.score] };
      seedEvaluation(d, opts.dir, evA);
    }
  }
  if (best) return { ...best, verified };
  return { ...none, search, before, verified };
}

/** Crossings a column's connectors must carry before it is re-seated (ours). */
export const COLUMN_CROSSED = 3;

/** Proper crossings between the given connectors' routes and every other connector's (shared ends apart). */
function crossingsAt(routes: Record<string, Vec[]>, ids: readonly string[], edges: readonly { id: string; from: { node?: string }; to: { node?: string } }[]): number {
  const ends = new Map(edges.map((e) => [e.id, [e.from.node, e.to.node]]));
  const segs = (pts: Vec[] | undefined): [Vec, Vec][] => (pts ?? []).slice(1).map((p, i) => [pts![i], p]);
  const cross = (a: [Vec, Vec], b: [Vec, Vec]): boolean => {
    const ha = Math.abs(a[0].y - a[1].y) < 0.5, hb = Math.abs(b[0].y - b[1].y) < 0.5;
    if (ha === hb) return false;
    const [h, v] = ha ? [a, b] : [b, a];
    const x = v[0].x, y = h[0].y;
    return x > Math.min(h[0].x, h[1].x) + 0.5 && x < Math.max(h[0].x, h[1].x) - 0.5
      && y > Math.min(v[0].y, v[1].y) + 0.5 && y < Math.max(v[0].y, v[1].y) - 0.5;
  };
  const mine = new Set(ids);
  let n = 0;
  for (const a of ids) {
    const ea = ends.get(a) ?? [];
    for (const e of edges) {
      if (e.id === a || (mine.has(e.id) && e.id < a)) continue;
      const eb = ends.get(e.id) ?? [];
      if (ea.some((x) => x && eb.includes(x))) continue;
      for (const sa of segs(routes[a])) for (const sb of segs(routes[e.id])) if (cross(sa, sb)) n++;
    }
  }
  return n;
}

/**
 * Stackings `seatColumns` may route and review in one chart (LAYOUT-ROBUST-1): each is a whole
 * routing and review, and the pass had no bound — a 100-shape chart with a dozen data columns
 * spent 29 s here. The review set's most is 11 (microservices-queue, x-microservices-lr-3).
 */
export const COLUMN_SEAT_TRIES = 12;

/** Gaps between stacked shapes a column re-seating tries (ours: the layout's narrow, normal and roomy gaps). */
export const COLUMN_GAPS = [16, 24, 40] as const;

/**
 * Columns seated by their partners (round 5): a section whose shapes have no
 * connector among themselves and stand in one line across the flow — a data
 * column of stores, a row of third parties — has its shapes re-stacked in
 * the order of their outside partners' median across the flow, each as near
 * that median as the stack allows (isotonic regression, Pool Adjacent
 * Violators, at each of `COLUMN_GAPS`), inside the span the column already
 * uses. Each stacking is routed and reviewed (`evaluateDoc`, P9) and kept
 * only when the review prefers it and the optimizer's guards hold against the
 * drawing as it came (no more crossings or hops, bends within the
 * allowance, no near-miss added). The finishing pass (M16) seats such shapes
 * by whether their connectors can get out of the section; a store fed from
 * three sections can get out anywhere, and what it crosses on the way is
 * what decides — measured on `x-microservices-lr-3` (A0 §10, round 5).
 */
export function seatColumns(doc: Doc, dir: string | undefined): Doc {
  const across: 'x' | 'y' = dir === 'LR' || dir === 'RL' ? 'y' : 'x';
  const alongK: 'x' | 'y' = across === 'y' ? 'x' : 'y';
  const size = across === 'y' ? 'h' : 'w', alongSize = across === 'y' ? 'w' : 'h';
  const nodes = Object.values(doc.nodes).filter((n) => !n.hidden);
  const edges = Object.values(doc.edges).filter((e) => !e.hidden && e.from.node && e.to.node);
  const frames = [...new Set(nodes.map((n) => n.parent).filter((p): p is string => !!p))].sort();
  const columns: { frame: string; kids: string[] }[] = [];
  for (const f of frames) {
    const all = nodes.filter((n) => n.parent === f);
    if (all.length < 3 || all.some((n) => n.kind === 'group')) continue;
    const ids = new Set(all.map((n) => n.id));
    if (edges.some((e) => ids.has(e.from.node!) && ids.has(e.to.node!))) continue;
    const c0 = all[0][alongK] + all[0][alongSize] / 2;
    if (all.some((n) => Math.abs(n[alongK] + n[alongSize] / 2 - c0) > 1)) continue;
    if (!all.some((n) => edges.some((e) => e.from.node === n.id || e.to.node === n.id))) continue;
    columns.push({ frame: f, kids: all.map((n) => n.id).sort() });
  }
  if (!columns.length) return doc;
  const ev0 = evaluateOnce(doc, dir);
  const misses0 = missesOf(doc);
  const E = ev0.measures.connectors;
  let cur = doc, evCur = ev0;
  let tried = 0;
  const centre = (d: Doc, id: string): number => d.nodes[id][across] + d.nodes[id][size] / 2;
  for (const col of columns) {
    // only a column whose connectors cross others on the drawing as it came is re-seated (each
    // stacking is a routing and a review)
    const at = new Set(col.kids);
    const mine = edges.filter((e) => at.has(e.from.node!) || at.has(e.to.node!));
    const crossed = crossingsAt(ev0.routes, mine.map((e) => e.id), edges);
    if (crossed < COLUMN_CROSSED) continue;
    const kids = col.kids.map((id) => cur.nodes[id]);
    const want = kids.map((k) => {
      const ps = edges.filter((e) => e.from.node === k.id || e.to.node === k.id)
        .map((e) => (e.from.node === k.id ? e.to.node! : e.from.node!)).filter((p) => cur.nodes[p]).map((p) => centre(cur, p)).sort((a, b) => a - b);
      const m = ps.length ? (ps.length % 2 ? ps[ps.length >> 1] : (ps[ps.length / 2 - 1] + ps[ps.length / 2]) / 2) : centre(cur, k.id);
      return { id: k.id, len: k[size], m, at: centre(cur, k.id) };
    }).sort((a, b) => a.m - b.m || a.at - b.at || (a.id < b.id ? -1 : 1));
    // shapes that all answer to one partner have no order of their own to take
    if (want[want.length - 1].m - want[0].m < 1) continue;
    // the section's content box across the flow (its padding, and its title band above a column), or
    // the span the column already uses where that is wider
    const F = cur.nodes[col.frame], pad = DEFAULT_SPACING.padding;
    const spanLo = Math.min(F[across] + pad + (across === 'y' ? DEFAULT_SPACING.headerHeight : 0), ...kids.map((k) => k[across]));
    const spanHi = Math.max(F[across] + F[size] - pad, ...kids.map((k) => k[across] + k[size]));
    let pick: { d: Doc; ev: ReturnType<typeof evaluateDoc> } | null = null;
    // the stack spread over the whole content box, where that is roomier than the widest gap
    const used = want.reduce((t, w) => t + w.len, 0);
    const fill = Math.floor((spanHi - spanLo - used) / Math.max(1, want.length - 1));
    for (const gap of [...COLUMN_GAPS, ...(fill > COLUMN_GAPS[COLUMN_GAPS.length - 1] ? [fill] : [])]) {
      const off: number[] = [];
      let acc = 0;
      for (const w of want) { off.push(acc); acc += w.len + gap; }
      const lo = spanLo, hi = spanHi - (acc - gap);
      if (hi < lo) continue;
      // Pool Adjacent Violators on the targets less each shape's offset in the stack
      const blocks: { v: number; n: number }[] = [];
      want.forEach((w, i) => {
        blocks.push({ v: w.m - w.len / 2 - off[i], n: 1 });
        while (blocks.length > 1 && blocks[blocks.length - 2].v > blocks[blocks.length - 1].v) {
          const b = blocks.pop()!, a = blocks.pop()!;
          blocks.push({ v: (a.v * a.n + b.v * b.n) / (a.n + b.n), n: a.n + b.n });
        }
      });
      const moved: Record<string, number> = {};
      let i = 0;
      for (const b of blocks) for (let j = 0; j < b.n; j++, i++) moved[want[i].id] = Math.round(Math.max(lo, Math.min(hi, b.v)) + off[i]);
      if (want.every((w) => moved[w.id] === cur.nodes[w.id][across])) continue;
      const d0: Doc = { ...cur, nodes: { ...cur.nodes } };
      for (const [id, v] of Object.entries(moved)) d0.nodes[id] = { ...cur.nodes[id], [across]: v };
      if (++tried > COLUMN_SEAT_TRIES) break;
      const d = fitted(d0, cur);
      const ev = evaluateDoc(d, { dir });
      if (comparePenalty(ev.penalty, (pick?.ev ?? evCur).penalty) < 0 && holds(ev.measures, ev0.measures, E) && missesOf(d) <= misses0) pick = { d, ev };
    }
    if (pick) { cur = pick.d; evCur = pick.ev; }
  }
  if (cur !== doc) seedEvaluation(cur, dir, evCur);
  return cur;
}

/** Most shapes a section may have for `seatGrids` to re-stack it (ours: a tier of a few services). */
export const GRID_SEAT_MAX = 6;
/** Most shapes a chart may have for `seatGrids` to look at it (ours). */
export const GRID_SEAT_SHAPES = 40;
/**
 * What a re-stacking must take off the review's whole score to be kept (ours): a near tie is decided by
 * the routing order, which follows declaration order, so a re-printed source would seat differently
 * (k8s-cluster: kept on one statement order, not on another). aws-three-tier gains about 1.
 */
export const GRID_SEAT_MARGIN = 0.25;

/**
 * Sections seated against the shape that feeds them (LAYOUT-WORST-1): a small section laid out as
 * a grid, one of whose shapes is fed from outside straight across the flow — on its row — while a
 * sibling stands between the two (aws-three-tier: the API service feeds the cache and the primary
 * of the Data tier, one row, the cache in the way, so `SQL` runs round it). Such a section is
 * re-stacked as one column on the side facing its partners, each shape as near the median of its
 * partners across the flow as the stack allows (Pool Adjacent Violators, as `seatColumns`), the
 * section grown to hold it. Each stacking is routed and reviewed, and kept only when the review
 * prefers it and the guards hold (no more crossings or hops, bends within the allowance, no
 * near-miss added) — the same bar as every finishing move.
 */
export function seatGrids(doc: Doc, dir: string | undefined): Doc {
  const nodes = Object.values(doc.nodes).filter((n) => !n.hidden);
  // a whole review per section tried: kept to charts of a few tiers (aircraft paid 0.28 s for nothing)
  if (nodes.filter((n) => n.kind !== 'group').length > GRID_SEAT_SHAPES) return doc;
  const edges = Object.values(doc.edges).filter((e) => !e.hidden && e.from.node && e.to.node);
  const frames = [...new Set(nodes.map((n) => n.parent).filter((p): p is string => !!p))].sort();
  const lo = (n: DNode, k: 'x' | 'y'): number => n[k], hi = (n: DNode, k: 'x' | 'y'): number => n[k] + (k === 'x' ? n.w : n.h);
  const centre = (n: DNode, k: 'x' | 'y'): number => n[k] + (k === 'x' ? n.w : n.h) / 2;
  let cur = doc;
  let ev0: ReturnType<typeof evaluateDoc> | null = null, misses0 = 0;
  for (const f of frames) {
    const kids = nodes.filter((n) => n.parent === f);
    if (kids.length < 3 || kids.length > GRID_SEAT_MAX || kids.some((n) => n.kind === 'group')) continue;
    const ids = new Set(kids.map((n) => n.id));
    const outside = (k: DNode): DNode[] => edges.filter((e) => e.from.node === k.id || e.to.node === k.id)
      .map((e) => doc.nodes[e.from.node === k.id ? e.to.node! : e.from.node!]).filter((p) => p && !ids.has(p.id) && p.kind !== 'group');
    const partners = kids.flatMap(outside);
    if (!partners.length) continue;
    // the axis the partners lie along from the section (beside it: x; above or below: y); the
    // stack runs across it, on the section's side facing them
    const F0 = doc.nodes[f];
    const px = partners.reduce((t, p) => t + centre(p, 'x'), 0) / partners.length - centre(F0, 'x');
    const py = partners.reduce((t, p) => t + centre(p, 'y'), 0) / partners.length - centre(F0, 'y');
    const alongK: 'x' | 'y' = Math.abs(px) >= Math.abs(py) ? 'x' : 'y';
    const across: 'x' | 'y' = alongK === 'x' ? 'y' : 'x';
    const size = across === 'y' ? 'h' : 'w', alongSize = across === 'y' ? 'w' : 'h';
    // a grid: more than one line of shapes along that axis
    const lines = new Set(kids.map((n) => Math.round(centre(n, alongK))));
    if (lines.size < 2) continue;
    // blocked: a shape fed from outside on its own line, a sibling between them
    const blocked = kids.some((k) => outside(k).some((p) => {
      if (Math.abs(centre(p, across) - centre(k, across)) > Math.min(k[size], p[size]) / 2) return false;
      const a = Math.min(hi(p, alongK), hi(k, alongK)), b = Math.max(lo(p, alongK), lo(k, alongK));
      return kids.some((s) => s !== k && lo(s, alongK) < b && hi(s, alongK) > a
        && lo(s, across) < hi(k, across) && hi(s, across) > lo(k, across));
    }));
    if (!blocked) continue;
    const nearHi = (alongK === 'x' ? px : py) > 0;
    const colCentre = nearHi ? Math.max(...kids.map((k) => centre(k, alongK))) : Math.min(...kids.map((k) => centre(k, alongK)));
    const medianOf = (k: DNode): number => {
      const ps = edges.filter((e) => e.from.node === k.id || e.to.node === k.id)
        .map((e) => doc.nodes[e.from.node === k.id ? e.to.node! : e.from.node!]).filter((p) => p && p.kind !== 'group' && p.id !== k.id)
        .map((p) => centre(p, across)).sort((a, b) => a - b);
      return ps.length ? (ps.length % 2 ? ps[ps.length >> 1] : (ps[ps.length / 2 - 1] + ps[ps.length / 2]) / 2) : centre(k, across);
    };
    // the column holds the shapes fed from outside; a shape linked only inside the section stands
    // beside its partner, one column further from the partners (a replica beside its primary)
    const inCol = kids.filter((k) => outside(k).length);
    const beside = kids.filter((k) => !outside(k).length);
    const partnerOf = new Map<string, string>();
    for (const k of beside) {
      const e = edges.find((x) => (x.from.node === k.id && inCol.some((c) => c.id === x.to.node)) || (x.to.node === k.id && inCol.some((c) => c.id === x.from.node)));
      if (e) partnerOf.set(k.id, e.from.node === k.id ? e.to.node! : e.from.node!);
    }
    if (beside.some((k) => !partnerOf.has(k.id)) || new Set(partnerOf.values()).size < partnerOf.size || inCol.length < 2) continue;
    const want = inCol.map((k) => ({ id: k.id, len: k[size], m: medianOf(k), at: centre(k, across) }))
      .sort((a, b) => a.m - b.m || a.at - b.at || (a.id < b.id ? -1 : 1));
    const step = Math.max(...kids.map((k) => k[alongSize])) + COLUMN_GAPS[COLUMN_GAPS.length - 1];
    ev0 ??= evaluateOnce(cur, dir);
    if (!misses0) misses0 = missesOf(cur);
    let pick: { d: Doc; ev: ReturnType<typeof evaluateDoc> } | null = null;
    const pad = DEFAULT_SPACING.padding, head = across === 'y' ? DEFAULT_SPACING.headerHeight : 0;
    for (const gap of COLUMN_GAPS) {
      const off: number[] = [];
      let acc = 0;
      for (const w of want) { off.push(acc); acc += w.len + gap; }
      const blocks: { v: number; n: number }[] = [];
      want.forEach((w, i) => {
        blocks.push({ v: w.m - w.len / 2 - off[i], n: 1 });
        while (blocks.length > 1 && blocks[blocks.length - 2].v > blocks[blocks.length - 1].v) {
          const b = blocks.pop()!, a = blocks.pop()!;
          blocks.push({ v: (a.v * a.n + b.v * b.n) / (a.n + b.n), n: a.n + b.n });
        }
      });
      const d0: Doc = { ...cur, nodes: { ...cur.nodes } };
      let i = 0;
      for (const b of blocks) for (let j = 0; j < b.n; j++, i++) {
        const k = cur.nodes[want[i].id];
        d0.nodes[k.id] = { ...k, [across]: Math.round(b.v + off[i]), [alongK]: Math.round(colCentre - k[alongSize] / 2) };
      }
      for (const k of beside) {
        const p = d0.nodes[partnerOf.get(k.id)!];
        const c = colCentre + (nearHi ? -step : step);
        d0.nodes[k.id] = { ...k, [across]: Math.round(centre(p, across) - k[size] / 2), [alongK]: Math.round(c - k[alongSize] / 2) };
      }
      // the section around its new column
      const moved = kids.map((k) => d0.nodes[k.id]);
      const F = cur.nodes[f];
      const aLo = Math.min(...moved.map((k) => lo(k, alongK))) - pad, aHi = Math.max(...moved.map((k) => hi(k, alongK))) + pad;
      const cLo = Math.min(...moved.map((k) => lo(k, across))) - pad - head, cHi = Math.max(...moved.map((k) => hi(k, across))) + pad;
      d0.nodes[f] = across === 'y'
        ? { ...F, x: aLo, w: aHi - aLo, y: Math.min(F.y, cLo), h: Math.max(F.y + F.h, cHi) - Math.min(F.y, cLo) }
        : { ...F, y: aLo, h: aHi - aLo, x: Math.min(F.x, cLo), w: Math.max(F.x + F.w, cHi) - Math.min(F.x, cLo) };
      // nothing else in the section's way
      const G = d0.nodes[f];
      if (nodes.some((o) => o.id !== f && !ids.has(o.id) && o.parent !== f && o.id !== F.parent
        && o.x < G.x + G.w && o.x + o.w > G.x && o.y < G.y + G.h && o.y + o.h > G.y && !(o.kind === 'group' && o.x <= G.x && o.y <= G.y && o.x + o.w >= G.x + G.w && o.y + o.h >= G.y + G.h))) continue;
      const d = fitted(d0, cur);
      const ev = evaluateDoc(d, { dir });
      // judged on the review's whole score, its review-only terms with it: what this move removes is a
      // detour round a sibling (D16b), which the build's own judges do not read
      const whole = (e: ReturnType<typeof evaluateDoc>): number => e.penalty.score + reviewOnlyPoints(e.measures.review);
      const ref = pick?.ev ?? ev0;
      const feasible = (e: ReturnType<typeof evaluateDoc>): number => (Object.values(e.penalty.feasibility) as number[]).reduce((t, x) => t + x, 0);
      if (feasible(ev) <= feasible(ref) && whole(ev) < whole(ref) - GRID_SEAT_MARGIN && holds(ev.measures, ev0.measures, ev0.measures.connectors) && missesOf(d) <= misses0) pick = { d, ev };
    }
    if (pick) { cur = pick.d; ev0 = pick.ev; misses0 = missesOf(cur); }
  }
  if (cur !== doc && ev0) seedEvaluation(cur, dir, ev0);
  return cur;
}
