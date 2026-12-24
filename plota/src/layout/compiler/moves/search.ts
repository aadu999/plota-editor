/**
 * The composition search (A0 §4.5, PR 6.1): local search over typed moves on
 * one solve state — the scheme of iterative improvement (S. Kirkpatrick,
 * C. D. Gelatt, M. P. Vecchi, "Optimization by simulated annealing", Science
 * 220, 1983, at temperature zero: only improving moves are kept), with a
 * deterministic step budget (A0 §3.6: steps decide, no clock).
 *
 *   SolveState → move → local placement → local reroute (mode A) →
 *   incremental objective → accept / undo → … → global routing (mode B) →
 *   verified against the start by the review itself.
 *
 * `improve` is first-improvement: generators in the order given, each
 * proposal applied and measured incrementally (`SearchObjective.refresh`);
 * kept when `comparePenalty` prefers it (feasibility, then the sum, then
 * bends and length), otherwise undone and its routes restored. After a kept
 * move every generator proposes again from the new state. A move measured
 * once is not measured again. Every measurement is a trace entry; a kept move
 * is appended to the provenance of every shape it moved.
 */
import { comparePenalty, decidingBand, type PenaltyVector } from '../objective/penalty.ts';
import type { SolveState } from '../state/types.ts';
import type { SearchObjective } from './objective.ts';
import type { Move, MoveGenerator } from './types.ts';

export interface SearchResult {
  /** moves measured (the step budget's unit) */
  steps: number;
  accepted: number;
  /** keys of the moves kept, in order */
  kept: string[];
  /** connectors re-routed over all steps (mode A closures) */
  rerouted: number;
  /** the kept moves' undos, in order (a verifier may walk back the last ones) */
  undos: (() => void)[];
}

/** Apply `m`, measure incrementally, keep it when better, else undo it and restore its routes. */
export function judgeMove(s: SolveState, obj: SearchObjective, m: Move, out: SearchResult): boolean {
  const before = s.penalty;
  const undo = m.apply(s);
  const after = obj.refresh(s);
  out.steps++;
  out.rerouted += obj.last.closure.size;
  const better = comparePenalty(after, before) < 0;
  s.trace.entries.push({
    step: s.trace.entries.length, move: m.key, kind: m.kind, before: decidingBand(after, before), accepted: better,
    delta: { score: Math.round((after.score - before.score) * 100) / 100 },
  });
  if (better) {
    for (const v of m.scope.nodes) {
      const id = s.graph.nodes[v].id;
      s.trace.provenance.set(id, [...(s.trace.provenance.get(id) ?? []), m.key]);
    }
    out.accepted++; out.kept.push(m.key); out.undos.push(undo);
    obj.commit();
    return true;
  }
  undo();
  obj.restore(s);
  s.penalty = before;
  return false;
}

/**
 * The search's budget, deterministic (A0 §3.6: steps decide, no clock):
 * at most `steps` measurements, and at most `routed` connectors routed again
 * in mode A over all of them — the second is the cost unit (a measurement
 * costs about the routing of its closure), so a chart's search spends a
 * bounded number of its own whole routings whatever its shape.
 */
export interface SearchBudget { steps: number; routed: number }

/**
 * Which refused moves first improvement proposes again (A0 PR 9.4): 'never' — a move key refused
 * once is exhausted for the rest of the search, whatever the state does after; 'on-accept' — every
 * accepted move makes the refused ones candidates again (the state they were refused in is gone).
 */
export const RETRY: { mode: 'never' | 'on-accept' } = { mode: 'never' };

const clampBudget = (n: number): number => (n === Infinity ? Infinity : Number.isFinite(n) && n > 0 ? n : 0);
const normBudget = (b: SearchBudget | number): SearchBudget =>
  typeof b === 'number'
    ? { steps: Math.floor(clampBudget(b)), routed: Infinity }
    : { steps: Math.floor(clampBudget(b.steps)), routed: clampBudget(b.routed) };

/**
 * Improve `s` in place within `budget`. `s.penalty` must be the objective's
 * value of the state on entry (`obj.full(s)`).
 */
export function improve(
  s: SolveState, obj: SearchObjective, gens: readonly MoveGenerator[], budget: SearchBudget | number, order?: (m: Move) => number,
  opts: { filter?: (s: SolveState) => (m: Move) => boolean; out?: SearchResult; retry?: 'never' | 'on-accept' } = {},
): SearchResult {
  const b = normBudget(budget);
  const retry = opts.retry ?? RETRY.mode;
  const maxAttempts = retry === 'on-accept' ? 2 : 1;
  const out: SearchResult = opts.out ?? { steps: 0, accepted: 0, kept: [], rerouted: 0, undos: [] };
  const start = { steps: out.steps, rerouted: out.rerouted };
  const spent = (): boolean => out.steps - start.steps >= b.steps || out.rerouted - start.rerouted >= b.routed;
  const tried = new Set<string>();
  const attempts = new Map<string, number>();
  let again = true;
  while (again && !spent()) {
    again = false;
    // every family's proposals (with `filter`, those it lets through, asked afresh each round); with
    // `order`, the most promising first (ties: family, then proposal order)
    const pass = opts.filter?.(s);
    const pool: { m: Move; k: number; i: number }[] = [];
    for (const gen of gens) for (const m of gen.propose(s, null)) {
      if (!tried.has(m.key) && (attempts.get(m.key) ?? 0) < maxAttempts && (!pass || pass(m))) {
        pool.push({ m, k: order ? order(m) : 0, i: pool.length });
      }
    }
    pool.sort((x, y) =>
      ((attempts.get(x.m.key) ?? 0) > 0 ? 1 : 0) - ((attempts.get(y.m.key) ?? 0) > 0 ? 1 : 0)
      || y.k - x.k || x.i - y.i,
    );
    for (const { m } of pool) {
      if (spent()) break;
      if (tried.has(m.key)) continue;
      tried.add(m.key);
      attempts.set(m.key, (attempts.get(m.key) ?? 0) + 1);
      if (judgeMove(s, obj, m, out)) {
        again = true;
        // A0 PR 9.4: a move refused in the state before may pay in the state after
        if (retry === 'on-accept') { tried.clear(); tried.add(m.key); }
        break;
      }
    }
  }
  return out;
}

/**
 * The bounded non-greedy stage (A0 PR 8.9), run where first-improvement
 * stopped (a local minimum, or its budget spent): a two-move lookahead —
 * variable-depth search in the sense of Kernighan & Lin (1970), cut at depth
 * two — and, as `mode: 'beam'`, a beam of width `width` over it (Lowerre
 * 1976): the state reached by a move M1 that is *not* better is kept for a
 * second move when it is among the `width` best M1 (beam), or when it is
 * worse by at most `slack` review points (lookahead); from it the `k` most
 * promising M2 are measured, and the pair is kept when the state after both
 * beats the state before both (`comparePenalty`, as every move). A better M1
 * alone is kept at once (first improvement). Everything is undone exactly:
 * the objective's refreshes nest (`restore` puts back the latest), so a
 * refused pair leaves the state bit for bit as it was.
 *
 * Deterministic and bounded in the search's own units (steps = measurements,
 * routed = connectors re-routed), never a clock.
 */
export interface DeepOptions {
  mode: 'lookahead' | 'beam';
  /** first moves considered, most promising first */
  first: number;
  /** second moves measured after each kept first move */
  k: number;
  /** lookahead: how much worse (review points) a first move may be to be continued */
  slack: number;
  /** beam: how many of the first moves are continued */
  width: number;
}

export function improveDeep(
  s: SolveState, obj: SearchObjective, gens: readonly MoveGenerator[], rawBudget: SearchBudget, order: (m: Move) => number,
  o: DeepOptions, out: SearchResult, filter?: (s: SolveState) => (m: Move) => boolean,
): SearchResult {
  const budget = normBudget(rawBudget);
  const start = { steps: out.steps, rerouted: out.rerouted };
  const spent = (): boolean => out.steps - start.steps >= budget.steps || out.rerouted - start.rerouted >= budget.routed;
  const poolOf = (skip: Set<string>): Move[] => {
    const pass = filter?.(s);
    const pool: { m: Move; k: number; i: number }[] = [];
    for (const gen of gens) for (const m of gen.propose(s, null)) if (!skip.has(m.key) && (!pass || pass(m))) pool.push({ m, k: order(m), i: pool.length });
    return pool.sort((x, y) => y.k - x.k || x.i - y.i).map((x) => x.m);
  };
  const measure = (m: Move): { undo: () => void; p: PenaltyVector } => {
    const undo = m.apply(s);
    const p = obj.refresh(s);
    out.steps++;
    out.rerouted += obj.last.closure.size;
    return { undo, p };
  };
  const back = (undo: () => void, p: PenaltyVector): void => { undo(); obj.restore(s); s.penalty = p; };
  const keep = (ms: Move[], undos: (() => void)[], before: PenaltyVector): void => {
    for (const [i, m] of ms.entries()) {
      s.trace.entries.push({ step: s.trace.entries.length, move: m.key, kind: m.kind, before: decidingBand(s.penalty, before), accepted: true, delta: { score: Math.round((s.penalty.score - before.score) * 100) / 100 } });
      for (const v of m.scope.nodes) { const id = s.graph.nodes[v].id; s.trace.provenance.set(id, [...(s.trace.provenance.get(id) ?? []), m.key]); }
      out.accepted++; out.kept.push(ms.length > 1 ? `${m.key}${i ? '' : '+'}` : m.key); out.undos.push(undos[i]);
    }
    obj.commit();
  };
  let again = true;
  const triedFirst = new Set<string>();
  while (again && !spent()) {
    again = false;
    const A = s.penalty;
    const firsts = poolOf(triedFirst).slice(0, o.first);
    // measure the first moves; a better one is kept at once
    const cands: { m: Move; score: PenaltyVector }[] = [];
    for (const m1 of firsts) {
      if (spent()) break;
      triedFirst.add(m1.key);
      const r = measure(m1);
      if (comparePenalty(r.p, A) < 0) { keep([m1], [r.undo], A); again = true; break; }
      cands.push({ m: m1, score: r.p });
      back(r.undo, A);
    }
    if (again || spent()) continue;
    // which first moves are continued: within the slack (lookahead) or the `width` best (beam)
    const ranked = [...cands].sort((x, y) => comparePenalty(x.score, y.score));
    const chosen = o.mode === 'beam' ? ranked.slice(0, o.width) : ranked.filter((c) => c.score.score <= A.score + o.slack);
    for (const c of chosen) {
      if (spent() || budget.steps - (out.steps - start.steps) < 2) break;
      const r1 = measure(c.m);
      const B = s.penalty;
      const seconds = poolOf(new Set([c.m.key])).slice(0, o.k);
      let won = false;
      for (const m2 of seconds) {
        if (spent()) break;
        const r2 = measure(m2);
        if (comparePenalty(r2.p, A) < 0) { keep([c.m, m2], [r1.undo, r2.undo], A); won = true; break; }
        back(r2.undo, B);
      }
      if (won) { again = true; break; }
      back(r1.undo, A);
    }
  }
  return out;
}
