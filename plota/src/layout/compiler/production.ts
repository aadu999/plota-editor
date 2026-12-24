/**
 * The compiler's constructor in production (A0 PR 7.2): every Mermaid
 * flowchart the import builds (`docOfFlowIR`: paste, file import, Tidy) is
 * also constructed by the compiler (`alpha.ts`: `placement/hierarchy.ts` over
 * `placement/construct.ts`, frames included), and the two drawings — as
 * built, before composition — are judged by the review itself
 * (`evaluateDoc`, the objective since PR 6.a). The compiler's ships when the
 * review prefers it *and* the guards the composition optimizer ships under
 * hold (no more routed crossings or hops; bends within the larger of +10 %
 * and the review's two per connector — the review does not count hops, and
 * a page term alone must not buy a worse drawing: A0 §10, PR 6.8). The
 * legacy layered construction is the fallback: it ships whenever the
 * compiler's drawing does not verify, or the compiler throws.
 *
 * Bounded as composition is (A0 PR 6.8): not past `FINISH_SHAPES` shapes or
 * twelve top-level sections. `BuildOptions.construct` forces one side
 * ('legacy': today's drawing, for tools and the tests that pin the legacy
 * passes; 'compiler': the compiler's, unjudged).
 *
 * The compiler's drawing is built after the legacy one is composed (A0 PR
 * 7.5), and only when a pre-check on its unrouted placement (`PRECHECK`)
 * admits it.
 */
import type { Doc } from '../../engine/types.ts';
import type { BuildOptions, FlowGraphIR } from '../../io/mermaidFlowchart.ts';
import { compileFlowAlpha, compileFlowAlphaIf } from './alpha.ts';
import { evaluateOnce, routedCountsOnce } from './objective/once.ts';
import { BENDS_PER_CONNECTOR, comparePenalty } from './objective/penalty.ts';
import { BEND_SLACK } from './moves/optimize.ts';
import { CAPABILITIES } from './plan/profile.ts';

/**
 * Which charts the compiler's constructor is judged on (ours, by measurement on the review set, A0
 * §10 PR 7.2): frameless charts of at most `FRAMELESS_MAX` shapes and framed ones of at most
 * `FRAMED_MAX` (and twelve top-level sections) — past them it verified better on none of the 84
 * (frameless: `incident`, `gen-flow-a`, the large runbook, CI/CD and org charts; framed:
 * `gen-arch-*`, `aircraft`, the large microservice and swimlane charts) and only cost the import its
 * construction and two reviews.
 */
export const FRAMELESS_MAX = CAPABILITIES.compiler.maxShapes;
export const FRAMED_MAX = CAPABILITIES.hierarchical.maxShapesFramed;
/** The capability check the planner makes (`plan/planner.ts`), for tools. */
export const compilerEligible = (shapes: number, frames: number, sections: number): boolean =>
  sections <= CAPABILITIES.compiler.maxSections && shapes <= (frames ? FRAMED_MAX : FRAMELESS_MAX);

export interface ConstructVerdict {
  /** which constructor's drawing ships */
  pick: 'legacy' | 'compiler';
  legacy: number | null;
  compiler: number | null;
  /** the compiler placement's straight-line crossings and the pre-check's bound, when it was asked */
  straight?: number;
  bound?: number;
  /** the pre-check skipped the compiler's drawing (`PRECHECK`) */
  skipped?: boolean;
}

let lastVerdict: ConstructVerdict | null = null;
/** The last judgement `constructedDoc` made (tools and tests read it). */
export const constructVerdict = (): ConstructVerdict | null => lastVerdict;

/** Routed length a drawing may add without fewer bends: P6's gate (`rlen`, +5 %, `70-…`). */
export const LENGTH_SLACK = 0.05;

/** Does `a` (the compiler's) ship over `b` (the legacy one)? The review prefers it and the guards hold. */
function wins(a: Doc, b: Doc, dir?: string): { wins: boolean; a: number | null; b: number | null } {
  // the guards first, on the routes alone (the review's detectors run only for a drawing that holds:
  // a proxy that filters, never one that decides — P9)
  const ca = routedCountsOnce(a), cb = routedCountsOnce(b);
  const connectors = Object.values(b.edges).filter((e) => !e.hidden).length;
  // P4 then P5 then P6 (`70-…`): no more crossings or hops; bends within the allowance; and no longer
  // routes (`LENGTH_SLACK`) unless it has fewer bends — looked at: `auth` and `chain` scored better
  // on page terms alone as long strips half as long again, `fanout` with more bends and hops at the hub
  const holds = ca.crossings <= cb.crossings && ca.hops <= cb.hops
    && (ca.bends < cb.bends || ca.length <= cb.length * (1 + LENGTH_SLACK))
    && ca.bends <= Math.max(cb.bends * (1 + BEND_SLACK), BENDS_PER_CONNECTOR * connectors);
  if (!holds) return { wins: false, a: null, b: null };
  const ea = evaluateOnce(a, dir), eb = evaluateOnce(b, dir);
  return { wins: comparePenalty(ea.penalty, eb.penalty) < 0, a: ea.penalty.score, b: eb.penalty.score };
}

/**
 * The pre-check before the compiler's drawing is built (A0 PR 7.5). The guard (`wins`) refuses a
 * compiler drawing with more routed crossings than the legacy drawing as it ships; building the
 * compiler's drawing (emitting it routes it: diamond ports, the page) and routing it for the guard
 * is most of what the judgement costs. So the compiler's placement is first measured as
 * constructed — no emit, no routing — by its centre-to-centre crossings, and not built when they
 * pass `PRECHECK.times` × the legacy drawing's routed crossings + `PRECHECK.plus`. Ours, by
 * measurement on the 84 (A0 §10 PR 7.5): the compiler's routed crossings track its straight ones
 * (ecommerce 46 straight, 34 routed, against the legacy drawing's 3 routed); every chart whose
 * compiler drawing ships is at least 5 below the bound (x-cicd-lr-2: 9 against 14); the five
 * skipped (ecommerce, x-swimlane-td-2/-3, x-microservices-lr-2, x-swimlane-lr-1) each failed the
 * crossing guard, by 3 to 31 routed crossings. A proxy that filters, never one that decides (P9): a drawing it admits is built,
 * routed and judged exactly as before.
 */
export const PRECHECK = { times: 3, plus: 8 };
let precheck = true;
/** Switch the pre-check (tools measure what it skips); returns the previous setting. */
export function setPrecheck(on: boolean): boolean { const was = precheck; precheck = on; return was; }

interface Pt { x: number; y: number }
const turn = (o: Pt, a: Pt, b: Pt): number => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

/** Pairs of connectors, no end shared, whose centre-to-centre segments properly cross (touching and collinear do not count). */
export function straightCrossings(ends: readonly (readonly [string, string])[], box: (id: string) => { x: number; y: number; w: number; h: number } | undefined): number {
  const segs: { a: string; b: string; p: Pt; q: Pt }[] = [];
  for (const [a, b] of ends) {
    const ba = box(a), bb = box(b);
    if (!ba || !bb || a === b) continue;
    segs.push({ a, b, p: { x: ba.x + ba.w / 2, y: ba.y + ba.h / 2 }, q: { x: bb.x + bb.w / 2, y: bb.y + bb.h / 2 } });
  }
  let n = 0;
  for (let i = 0; i < segs.length; i++) {
    for (let j = i + 1; j < segs.length; j++) {
      const s = segs[i], t = segs[j];
      if (s.a === t.a || s.a === t.b || s.b === t.a || s.b === t.b) continue;
      const d1 = turn(t.p, t.q, s.p), d2 = turn(t.p, t.q, s.q), d3 = turn(s.p, s.q, t.p), d4 = turn(s.p, s.q, t.q);
      if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) n++;
    }
  }
  return n;
}

export interface Constructed {
  /** the legacy constructor's drawing (what composition, then the judge, receive) */
  doc: Doc;
  /** the compiler's drawing, built on demand by the judge (`judgedDoc`) against the legacy one as it ships; null when not judged */
  compiled: ((legacy: Doc) => Compiled) | null;
}

interface Compiled { doc: Doc | null; straight?: number; bound?: number; skipped?: boolean }

/** The legacy drawing of an eligible chart, and the compiler's on demand (the compiler's alone when forced; the legacy one alone when not eligible). */
export function constructedDoc(ir: FlowGraphIR, options: BuildOptions, legacy: () => Doc, eligible: boolean): Constructed {
  lastVerdict = null;
  if (options.construct === 'legacy' || (!eligible && options.construct !== 'compiler')) return { doc: legacy(), compiled: null };
  const opts = { compose: false, options, folds: true };
  if (options.construct === 'compiler') {
    let forced: Doc | null = null;
    try {
      forced = compileFlowAlpha(ir, options.dir ?? 'TD', opts).doc;
    } catch {
      forced = null;
    }
    if (!forced) return { doc: legacy(), compiled: null };
    lastVerdict = { pick: 'compiler', legacy: null, compiler: null };
    return { doc: forced, compiled: null };
  }
  // built after the legacy drawing is composed, so the pre-check reads its routed crossings
  const compiled = (shipped: Doc): Compiled => {
    const out: Compiled = { doc: null };
    try {
      if (precheck) out.bound = routedCountsOnce(shipped).crossings * PRECHECK.times + PRECHECK.plus;
      const r = compileFlowAlphaIf(ir, options.dir ?? 'TD', opts, (c, g) => {
        if (out.bound === undefined) return true;
        out.straight = straightCrossings(g.edges.map((e) => [e.from, e.to] as const), (id) => c.boxes.get(id));
        out.skipped = out.straight > out.bound;
        return !out.skipped;
      });
      out.doc = r ? r.doc : null;
    } catch {
      out.doc = null;
    }
    return out;
  };
  return { doc: legacy(), compiled };
}

/**
 * The compiler's drawing as constructed against the legacy one as it ships (composed): the
 * compiler's when it wins (`wins`), else the legacy one. One judgement per import, after the
 * legacy composition — composition can do more for the legacy drawing than the constructor does
 * (`git`: built 1.10, composed 0.15; the compiler's 0.65); the compiler's drawing is not composed
 * (measured on the 84: composing it too wins one chart by 0.01 more and costs a composition).
 * A chart the pre-check skips (`PRECHECK`) ships the legacy drawing, as one the guards refuse does.
 */
export function judgedDoc(compiled: (legacy: Doc) => Compiled, legacy: Doc, dir?: string): Doc {
  const c = compiled(legacy);
  const seen = { straight: c.straight, bound: c.bound, skipped: c.skipped };
  if (!c.doc) { lastVerdict = { pick: 'legacy', legacy: null, compiler: null, ...seen }; return legacy; }
  const w = wins(c.doc, legacy, dir);
  lastVerdict = { pick: w.wins ? 'compiler' : 'legacy', legacy: w.b, compiler: w.a, ...seen };
  return w.wins ? c.doc : legacy;
}
