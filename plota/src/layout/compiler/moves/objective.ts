/**
 * The incremental objective of the composition search (A0 §4.5, PR 6.1).
 *
 * A move marks what it invalidates (`state/dirty.ts`); `refresh` re-routes
 * exactly that in routing mode A (`routing/local.ts`: the dirty connectors and
 * their slot and corridor competitors, nothing else), re-enters only the
 * re-routed connectors in the crossing, overlap and label indices, re-reads
 * the per-connector terms of only those connectors (and of the connectors at
 * a moved shape, for D12), and recomputes the page box only when the hull can
 * have moved. `full` measures the same quantities from scratch over the same
 * routes — the identity `tests/compilerMoves.test.mjs` asserts after every
 * accepted move (A0 §3.5).
 *
 * What it measures is the review's weighted sum (§5.2) restricted to the
 * terms the incremental indices hold, with the review's own weights and
 * normalisation: labels struck (6, 6, 5), shared tracks (5), crossings and
 * hops (4 — hops are not a review term; see `tracing`),
 * two meanings on one track (4), doubled lines (4), foreign transits (2.5),
 * D12 against the flow (1.5), border rides (1), lifted labels (0.5), bends
 * above 2 per connector (0.25), and the aspect band (D7c). Detectors the
 * indices do not hold (arrowheads, jogs, page fill) are left to the verifier:
 * the search's routes are mode A's and its sum a proxy, so the shipped state
 * is always routed globally (mode B) and judged by `evaluateDoc` — the review
 * itself (PR 6.a) — against the drawing the search started from (P9: the
 * proxy filters, the routed review decides).
 *
 * `restore` puts back, bit for bit, the routes the last `refresh` replaced —
 * a rejected move's undo moves the shapes back and `restore` the routes, so
 * apply ∘ undo = id on routes as well as boxes (mode A's routes of a restored
 * drawing are not the globally routed ones it started with).
 */
import type { DEdge, Doc, Vec } from '../../../engine/types.ts';
import { emitDoc } from '../emit/doc.ts';
import { BENDS_PER_CONNECTOR, type PenaltyVector } from '../objective/penalty.ts';
import { localReroute } from '../routing/local.ts';
import { structureOf } from '../state/build.ts';
import { measureState, refresh as refreshState } from '../state/dirty.ts';
import type { Box, EdgeIx, Face, NodeIx, PortAssignment, SolveState } from '../state/types.ts';
import type { IncrementalObjective } from './types.ts';

const r2 = (v: number): number => Math.round(v * 100) / 100;
const NORMAL: Record<Face, [number, number]> = { n: [0, -1], e: [1, 0], s: [0, 1], w: [-1, 0] };

/** Per-connector terms the sum reads (re-read only for re-routed or moved connectors). */
interface EdgeTerms { bends: number; length: number; foreign: number; against: number }

/** The review's D7c term of an aspect (score.mjs: outside 0.62–2.6, `|ln(aspect/1.6)| × 10 × 0.06`, capped 1.5). */
export function aspectTerm(aspect: number): number {
  return aspect > 2.6 || aspect < 0.62 ? Math.min(1.5, Math.abs(Math.log(aspect / 1.6)) * 0.6) : 0;
}

/** Length of segment a→b inside r shrunk by 2 px (as `evaluate.ts` measures a transit). */
function insideLength(a: Vec, b: Vec, r: Box): number {
  const x0 = r.x + 2, x1 = r.x + r.w - 2, y0 = r.y + 2, y1 = r.y + r.h - 2;
  if (x1 <= x0 || y1 <= y0) return 0;
  let t0 = 0, t1 = 1;
  const dx = b.x - a.x, dy = b.y - a.y;
  for (const [p, q] of [[-dx, a.x - x0], [dx, x1 - a.x], [-dy, a.y - y0], [dy, y1 - a.y]] as [number, number][]) {
    if (p === 0) { if (q < 0) return 0; continue; }
    const t = q / p;
    if (p < 0) { if (t > t1) return 0; if (t > t0) t0 = t; } else { if (t < t0) return 0; if (t < t1) t1 = t; }
  }
  return t1 > t0 ? (t1 - t0) * Math.hypot(dx, dy) : 0;
}

/** Extra composition terms (PR 6.2) added to the sum, in review points; 0 by default. */
export type ExtraTerms = (s: SolveState) => number;

export interface SearchObjective extends IncrementalObjective {
  /** put back the routes (and everything read from them) the latest refresh not yet restored or kept replaced */
  restore(s: SolveState): void;
  /** keep every refresh so far: nothing is left to restore */
  commit(): void;
  /** the state written onto its document */
  doc(s: SolveState): Doc;
  /** connectors the last `refresh` routed again (mode A's closure) and those whose route changed */
  last: { closure: Set<string>; changed: Set<string> };
}

export interface SearchObjectiveOptions {
  extra?: ExtraTerms;
}

export function searchObjective(base: Doc, s0: SolveState, opts: SearchObjectiveOptions = {}): SearchObjective {
  const g = s0.graph;
  const E = g.edges.length;
  const ids = g.edges.map((e) => e.id);
  // static: the frames each connector belongs to (its ends and their ancestors), and D12's cycle test
  const mine: Set<string>[] = g.edges.map((e) => {
    const out = new Set<string>();
    for (const id of [e.from, e.to]) {
      let c: string | null | undefined = id;
      while (c && !out.has(c)) { out.add(c); c = g.nodes[g.nodeIndex.get(c) ?? -1]?.parent ?? base.nodes[c]?.parent; }
    }
    return out;
  });
  const adj = new Map<string, string[]>();
  for (const e of g.edges) (adj.get(e.from) ?? adj.set(e.from, []).get(e.from)!).push(e.to);
  const reaches = (a: string, b: string): boolean => {
    const seen = new Set([a]); const st = [a];
    while (st.length) { const c = st.pop()!; if (c === b) return true; for (const x of adj.get(c) ?? []) if (!seen.has(x)) { seen.add(x); st.push(x); } }
    return false;
  };
  const NOT_A_STEP = new Set(['group', 'lane', 'plane', 'pool', 'container', 'lifeline', 'activation']);
  const sign = { down: [0, 1], up: [0, -1], right: [1, 0], left: [-1, 0] }[g.direction] ?? [0, 1];
  const d12 = g.edges.map((e) => {
    const a = g.nodes[g.nodeIndex.get(e.from)!], b = g.nodes[g.nodeIndex.get(e.to)!];
    return !(a === b || NOT_A_STEP.has(a.kind) || NOT_A_STEP.has(b.kind) || reaches(e.to, e.from));
  });
  const frameIds = Object.values(base.nodes).filter((n) => n.kind === 'group').map((n) => n.id);

  const framesNow = (s: SolveState): { id: string; r: Box }[] => frameIds.map((id) => {
    const i = g.nodeIndex.get(id);
    const n = base.nodes[id];
    return { id, r: i === undefined ? { x: n.x, y: n.y, w: n.w, h: n.h } : { x: s.placement.x[i], y: s.placement.y[i], w: s.placement.w[i], h: s.placement.h[i] } };
  });
  const termsOf = (s: SolveState, e: EdgeIx, frames: { id: string; r: Box }[]): EdgeTerms => {
    const pts = s.routing.routes.get(e) ?? [];
    let length = 0;
    for (let i = 1; i < pts.length; i++) length += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    let foreign = 0;
    for (const f of frames) {
      if (mine[e].has(f.id)) continue;
      let inside = 0;
      for (let i = 1; i < pts.length; i++) inside += insideLength(pts[i - 1], pts[i], f.r);
      if (inside > 4) foreign++;
    }
    let against = 0;
    if (d12[e]) {
      const p = s.placement, a = g.nodeIndex.get(g.edges[e].from)!, b = g.nodeIndex.get(g.edges[e].to)!;
      const dx = p.x[b] + p.w[b] / 2 - (p.x[a] + p.w[a] / 2), dy = p.y[b] + p.h[b] / 2 - (p.y[a] + p.h[a] / 2);
      if (dx * sign[0] + dy * sign[1] < -20) against = 1;
    }
    return { bends: Math.max(0, pts.length - 2), length, foreign, against };
  };

  let terms: EdgeTerms[] = [];
  const recount = (s: SolveState): void => { const f = framesNow(s); terms = g.edges.map((e) => termsOf(s, e.index, f)); };

  /** The sum, from the state's indices and the per-connector terms. */
  const penaltyOf = (s: SolveState, m: { crossings: number; adjacentCrossings: number; overlaps: number; meaningsShared: number; doubled: number; rides: number; labelNodeHits: number; labelEdgeHits: number; labelLabelHits: number; lifted: number }, b: Box): PenaltyVector => {
    let bends = 0, length = 0, foreign = 0, against = 0;
    for (const t of terms) { bends += t.bends; length += t.length; foreign += t.foreign; against += t.against; }
    const struck = 6 * m.labelEdgeHits + 6 * m.labelLabelHits + 5 * m.labelNodeHits;
    // hops (crossings at a shared shape) weigh as crossings here: they are drawn as crossings, and the
    // review, which skips them, otherwise lets the search buy its terms with them (`fanout`, PR 6.8)
    const tracing = 5 * m.overlaps + 4 * m.crossings + 4 * m.adjacentCrossings + 4 * m.meaningsShared + 4 * m.doubled + 2.5 * foreign;
    const tidy = 1.5 * against + m.rides + 0.5 * m.lifted + 0.25 * Math.max(0, bends - BENDS_PER_CONNECTOR * E);
    const page = r2(aspectTerm(b.w / Math.max(1, b.h)));
    const extra = opts.extra ? opts.extra(s) : 0;
    const score = r2((10 * (struck + tracing + tidy)) / Math.max(E, 6) + page + extra);
    return {
      feasibility: { lostEdges: 0, routingFailures: s.routing.failed.size, nodeOverlaps: 0, containment: 0, throughShapes: 0 },
      bands: { struck, tracing, tidy, page }, score,
      tie: { bends, length: Math.round(length), form: 0, area: Math.round(b.w * b.h), key: '' },
      connectors: E,
    };
  };
  const fromIndices = (s: SolveState): PenaltyVector => {
    const r = s.routing, l = s.labels.index;
    return penaltyOf(s, {
      crossings: r.crossings.crossings(), adjacentCrossings: r.crossings.adjacentCrossings(), overlaps: r.overlaps.overlaps(), meaningsShared: r.overlaps.meaningsShared(),
      doubled: r.overlaps.doubled(), rides: r.overlaps.rides(),
      labelNodeHits: l.labelNodeHits(), labelEdgeHits: l.labelEdgeHits(), labelLabelHits: l.labelLabelHits(), lifted: l.lifted(),
    }, s.page.box);
  };
  const meta = (e: EdgeIx): { label?: string | null; styleKey?: string | null; strokeStyle?: string | null } => {
    const d: DEdge = base.edges[ids[e]];
    return { label: d.label, styleKey: d.styleKey, strokeStyle: d.style?.strokeStyle };
  };

  recount(s0);
  let undoRoutes = new Map<EdgeIx, Vec[]>();
  let undoPorts = new Map<string, PortAssignment>();
  /**
   * What each refresh not yet kept or restored replaced, innermost last: a
   * restore puts back the latest, so nested trials (a two-move lookahead,
   * PR 8.9) are undone in reverse order bit for bit; `commit` forgets them
   * when the trials are kept.
   */
  const pending: { routes: Map<EdgeIx, Vec[]>; ports: Map<string, PortAssignment> }[] = [];
  /**
   * A soft port (the importer's guess at a face, read off the drawing it was
   * given) whose face now points away from its connector's other end is set
   * to the face toward it, as the import reads faces off its geometry — a
   * placement move changes the geometry the guess was read from. Undone by
   * `restore`.
   */
  const reface = (s: SolveState): void => {
    undoPorts = new Map();
    const p = s.placement;
    const centre = (v: number): { x: number; y: number } => ({ x: p.x[v] + p.w[v] / 2, y: p.y[v] + p.h[v] / 2 });
    for (const k of s.dirty.ports) {
      const a = s.ports.ends.get(k);
      if (!a || !a.soft || a.side) continue;
      const [ei, which] = k.split(':');
      const e = g.edges[+ei];
      const self = g.nodeIndex.get(which === 'from' ? e.from : e.to)!, other = g.nodeIndex.get(which === 'from' ? e.to : e.from)!;
      if (self === other) continue;
      const c = centre(self), o = centre(other), dx = o.x - c.x, dy = o.y - c.y;
      const n = NORMAL[a.face];
      if (n[0] * dx + n[1] * dy > 0) continue;   // still faces the other end
      const face: Face = Math.abs(dx) * p.h[self] >= Math.abs(dy) * p.w[self] ? (dx >= 0 ? 'e' : 'w') : (dy >= 0 ? 's' : 'n');
      undoPorts.set(k, a);
      s.ports.ends.set(k, { ...a, face });
    }
  };
  const last = { closure: new Set<string>(), changed: new Set<string>() };

  /** Re-enter `next` routes for these connectors; returns the ones whose route changed. */
  const apply = (s: SolveState, next: Map<EdgeIx, Vec[]>, movedNodes: Iterable<NodeIx>): void => {
    const d = s.dirty;
    for (const [e] of next) { d.routes.add(e); if (s.labels.chips.has(e)) d.labels.add(e); }
    const moved = new Set(d.nodes);
    for (const v of movedNodes) moved.add(v);
    const frameMoved = [...moved].some((v) => g.nodes[v].kind === 'group');
    const reread = d.structure;
    refreshState(s, (_st, e) => next.get(e) ?? s.routing.routes.get(e) ?? []);
    if (reread) s.structure = structureOf(g, s.placement);
    if (frameMoved) { recount(s); return; }
    const f = framesNow(s);
    const touched = new Set<EdgeIx>(next.keys());
    for (const v of moved) {
      const id = g.nodes[v].id;
      for (const e of g.edges) if (e.from === id || e.to === id) touched.add(e.index);
    }
    for (const e of touched) terms[e] = termsOf(s, e, f);
  };

  return {
    last,
    doc: (s) => emitDoc(s, base),
    full(s) {
      const m = measureState(s, meta);
      recount(s);
      return (s.penalty = penaltyOf(s, m, m.page));
    },
    refresh(s) {
      reface(s);
      const dirtyIds = [...s.dirty.routes].map((e) => ids[e]);
      const movedNodes = [...s.dirty.nodes];
      undoRoutes = new Map();
      last.closure = new Set(); last.changed = new Set();
      if (dirtyIds.length) {
        const current = new Map<string, readonly Vec[]>(g.edges.map((e) => [e.id, s.routing.routes.get(e.index) ?? []]));
        const local = localReroute(emitDoc(s, base), current, dirtyIds);
        last.closure = local.closure;
        const next = new Map<EdgeIx, Vec[]>();
        for (const [id, pts] of local.routes) {
          const e = g.edgeIndex.get(id);
          if (e === undefined) continue;   // a connector the IR does not hold: not re-routed in the state
          const old = s.routing.routes.get(e) ?? [];
          if (JSON.stringify(old) === JSON.stringify(pts)) continue;
          undoRoutes.set(e, old);
          next.set(e, pts);
          last.changed.add(id);
        }
        // the dirty connectors whose route did not change still have their chips re-seated
        s.dirty.routes.clear();
        apply(s, next, movedNodes);
      } else apply(s, new Map(), movedNodes);
      pending.push({ routes: undoRoutes, ports: undoPorts });
      return (s.penalty = fromIndices(s));
    },
    restore(s) {
      const top = pending.pop() ?? { routes: new Map<EdgeIx, Vec[]>(), ports: new Map<string, PortAssignment>() };
      for (const [k, a] of top.ports) s.ports.ends.set(k, a);
      undoPorts = new Map();
      undoRoutes = new Map();
      s.dirty.routes.clear();
      apply(s, top.routes, [...s.dirty.nodes]);
      s.penalty = fromIndices(s);
    },
    commit() { pending.length = 0; },
  };
}
