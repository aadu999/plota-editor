/**
 * The compiler's constructor (A0 PR 6.9; composition contracts PR 7.1–7.2): a
 * placement constructed from the semantic graph alone — no call into the
 * legacy layered layout (`layout/algorithms/layered.ts`) or the import's
 * builds. One *level* — the shapes of one container, or of a frameless
 * chart, a child container standing in as one block of its intrinsic size
 * (`placement/hierarchy.ts` composes the levels). The phases are the classic
 * layered ones (Sugiyama, Tagawa, Toda 1981), each the compiler's own, and
 * the edge roles (`ir/edgeRoles.ts`) are kept as *contracts* of the
 * construction rather than weights of an objective:
 *
 *  - **spine by role** — the main line is the longest path that takes no
 *    failure, exception or retry outcome when a way round exists
 *    (`spineEdgeWeight`): a decision's success continues the spine;
 *  - **S1 cycles** — the structural returns (`ir/roles.ts`) are reversed, so
 *    no spine edge is ever a return;
 *  - **decision rows** — an outcome fed by its decision alone, which does not
 *    continue the spine, stands on the decision's own rank beside it (the
 *    flat edge of Gansner et al. 1993, ranked by merging the two vertices;
 *    ordered as one block, Eiglsperger, Siebenhaller, Kaufmann 2004): at most
 *    one a side, the failure side first;
 *  - **S2 ranks** — network simplex on the acyclic graph (Gansner, Koutsofios,
 *    North, Vo 1993; `structure/rank.ts`), spine edges weighted;
 *  - **S3 normalisation** — a long edge becomes a chain of dummies;
 *  - **S4 ordering** — from two depth-first starts (spine first; source
 *    order), weighted-median sweeps with fixed slots for cells with no
 *    neighbour on the reference layer, and adjacent transposition (Gansner
 *    et al. 1993), the best of every sweep kept by an exact count; then
 *    sifting and exact small layers (`structure/order.ts`) when they cross
 *    less; a spine shape moved to the middle of siblings that share its
 *    neighbours; a row's outcomes put on the side that crosses less;
 *  - **P1 coordinates** — across the flow, a quadratic placement: the spine
 *    one block on one axis (Brandes & Köpf's aligned block), every other edge
 *    pulling its ends onto one axis, subject to the order and the gaps,
 *    solved by alternating weighted isotonic regressions with separations
 *    (pool-adjacent-violators: M. Ayer et al., Ann. Math. Statist. 26, 1955;
 *    separation constraints as in Dwyer, Marriott, Wybrow, IPSep-CoLa, 2006);
 *    along it, one line per rank;
 *  - **return corridors** — a return or retry edge leaves and enters on the
 *    face toward the side its corridor runs (its dummies' side, else the side
 *    of the run with room), so it goes up the side (P4) instead of through
 *    the run it closes.
 *
 * Every distance is the layout's own (`DEFAULT_SPACING`) or a label chip's
 * width; the weights are ours.
 */
import { DEFAULT_SPACING } from '../../types.ts';
import { edgeLabelChipRect } from '../../../style/edgeLabelGeometry.ts';
import { SPINE_WEIGHT, spineOf, type Spine } from '../ir/spine.ts';
import { structuralRoles } from '../ir/roles.ts';
import { edgeRoles, spineEdgeWeight, type EdgeRole } from '../ir/edgeRoles.ts';
import type { SemanticAnalysis, SemanticGraph } from '../ir/types.ts';
import { networkSimplexRanks, type RankEdge } from '../structure/rank.ts';
import { exactSmallLayers, siftLayers } from '../structure/order.ts';

/** How much harder a spine edge pulls its ends onto one axis than another edge (ours). */
export const SPINE_PULL = 8;
/** Width a dummy (a long edge's place in a rank) takes across the flow: one lane. */
const DUMMY_W = 14;
/** The weight a spine shape is held on the spine's axis with (ours: far above any neighbour's pull). */
const SPINE_HOLD = 1e4;
const SWEEPS = 24;
/** Ordering sweeps per start (Gansner et al. 1993 use 24; ours, by measurement: no corpus level gains past 12). */
const ORDER_SWEEPS = 12;
/** Sifting is run on levels no wider than this (ours: its cost grows with the square of a layer; past it, the sweeps alone). */
const SIFT_MAX = 20;
/** How hard a boundary port pulls its shape across the flow (ours, by measurement: as one edge). */
export let ANCHOR_PULL = 1;
export const setAnchorPull = (w: number): void => { ANCHOR_PULL = w; };

/**
 * The construction's contracts, switchable for measurement (tools only; the
 * product never changes them): the spine by role, decision rows, return
 * corridors.
 */
export const CONTRACTS = { roleSpine: true, rows: true, corridors: true, relax: false };
/** A backward edge's extra cost in relaxed layering, in ranks (ours, by measurement). */
export const RELAX_BACK = 2;

export type Face = 'n' | 'e' | 's' | 'w';

export interface Constructed {
  /** top-left corner per shape id, the drawing's top-left at (0, 0) */
  at: Map<string, { x: number; y: number }>;
  /** the drawing's extent */
  size: { w: number; h: number };
  rank: Map<string, number>;
  layers: string[][];
  /** the IR edges reversed by S1 */
  reversed: Set<string>;
  spine: Spine;
  /** per edge, in edge order */
  roles: EdgeRole[];
  /** row outcome → its decision */
  rows: Map<string, string>;
  /** the faces a contract fixes, per edge id (a return's corridor) */
  faces: Map<string, { from: Face; to: Face }>;
}

interface Cell { id: string; size: number; dummy: boolean }

/** Weighted isotonic regression with separations: positions in order, `p[i+1] − p[i] ≥ gap[i]`, nearest (weighted) to `want`. */
function project(want: number[], weight: number[], gap: number[]): number[] {
  // shift into an unconstrained-order problem: q[i] = p[i] − offset[i], q non-decreasing
  const off: number[] = [0];
  for (let i = 1; i < want.length; i++) off.push(off[i - 1] + gap[i - 1]);
  const blocks: { sum: number; w: number; n: number }[] = [];
  for (let i = 0; i < want.length; i++) {
    blocks.push({ sum: (want[i] - off[i]) * weight[i], w: weight[i], n: 1 });
    while (blocks.length > 1) {
      const b = blocks[blocks.length - 1], a = blocks[blocks.length - 2];
      if (a.sum / a.w <= b.sum / b.w) break;
      blocks.splice(blocks.length - 2, 2, { sum: a.sum + b.sum, w: a.w + b.w, n: a.n + b.n });
    }
  }
  const out: number[] = [];
  let i = 0;
  for (const b of blocks) for (let k = 0; k < b.n; k++, i++) out.push(b.sum / b.w + off[i]);
  return out;
}

type Links = [string, string][];

/**
 * Crossings between two consecutive layers' links under the given positions: inversions of the
 * links sorted by their top end, counted with a Fenwick tree over the bottom positions (as W. Barth,
 * M. Jünger, P. Mutzel, "Simple and efficient bilayer cross counting", GD 2002 — O(E log V)).
 */
function crossingsBetween(links: Links, top: Map<string, number>, bottom: Map<string, number>): number {
  const ps: [number, number][] = [];
  let width = 0;
  for (const [u, v] of links) {
    const a = top.get(u), b = bottom.get(v);
    if (a !== undefined && b !== undefined) { ps.push([a, b]); width = Math.max(width, b + 1); }
  }
  ps.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const tree = new Int32Array(width + 1);
  let n = 0, seen = 0;
  for (const [, b] of ps) {
    // links seen so far whose bottom end lies right of b
    let le = 0;
    for (let i = b + 1; i > 0; i -= i & -i) le += tree[i];
    n += seen - le;
    for (let i = b + 1; i <= width; i += i & -i) tree[i]++;
    seen++;
  }
  return n;
}

function totalCrossings(names: string[][], between: Links[]): number {
  let n = 0;
  const pos = names.map((l) => new Map(l.map((id, i) => [id, i])));
  for (let r = 0; r + 1 < names.length; r++) n += crossingsBetween(between[r], pos[r], pos[r + 1]);
  return n;
}

/** Weighted-median sweeps with transposition from one start; the least-crossing order seen. */
function sweepOrder(start: string[][], between: Links[], fixed: ReadonlySet<number> = new Set()): { names: string[][]; crossings: number } {
  const names = start.map((l) => [...l]);
  let best = names.map((l) => [...l]), bestN = totalCrossings(names, between);
  // neighbours of each cell on the layer above and below (by id; layers hold distinct ids)
  const upN = new Map<string, string[]>(), downN = new Map<string, string[]>();
  for (const links of between) for (const [u, v] of links) {
    (downN.get(u) ?? downN.set(u, []).get(u)!).push(v);
    (upN.get(v) ?? upN.set(v, []).get(v)!).push(u);
  }
  const pos = names.map((l) => new Map(l.map((id, i) => [id, i])));
  /** crossings among the links of u and v (above and below) with u left of v */
  const pair = (r: number, u: string, v: string): number => {
    let n = 0;
    if (r > 0) {
      const p = pos[r - 1], a = upN.get(u) ?? [], b = upN.get(v) ?? [];
      for (const x of a) for (const y of b) if (p.get(x)! > p.get(y)!) n++;
    }
    if (r + 1 < names.length) {
      const p = pos[r + 1], a = downN.get(u) ?? [], b = downN.get(v) ?? [];
      for (const x of a) for (const y of b) if (p.get(x)! > p.get(y)!) n++;
    }
    return n;
  };
  for (let it = 0; it < ORDER_SWEEPS; it++) {
    const goDown = it % 2 === 0;
    for (let k = 1; k < names.length; k++) {
      const r = goDown ? k : names.length - 1 - k;
      if (fixed.has(r)) continue;
      const at = pos[goDown ? r - 1 : r + 1];
      const med = new Map<string, number>();
      for (const id of names[r]) {
        const ps = ((goDown ? upN : downN).get(id) ?? []).map((x) => at.get(x)!).filter((x) => x !== undefined).sort((x, y) => x - y);
        const m = ps.length;
        // weighted median (Gansner et al. 1993): the middle, or between the two middles weighted by spread
        let v = -1;
        if (m % 2 === 1) v = ps[m >> 1];
        else if (m === 2) v = (ps[0] + ps[1]) / 2;
        else if (m > 0) {
          const l = ps[m / 2 - 1] - ps[0], rr = ps[m - 1] - ps[m / 2];
          v = l + rr ? (ps[m / 2 - 1] * rr + ps[m / 2] * l) / (l + rr) : (ps[m / 2 - 1] + ps[m / 2]) / 2;
        }
        med.set(id, v);
      }
      // cells with no neighbour on the reference layer keep their slots
      const cur = names[r];
      const movable = cur.map((id, i) => ({ id, m: med.get(id)!, i })).filter((c) => c.m >= 0).sort((p, q) => p.m - q.m || p.i - q.i);
      let j = 0;
      names[r] = cur.map((id) => (med.get(id)! >= 0 ? movable[j++].id : id));
      pos[r] = new Map(names[r].map((id, i) => [id, i]));
    }
    // transposition: an adjacent pair swapped when it crosses less the other way round
    for (let improved = true, guard = 0; improved && guard < 8; guard++) {
      improved = false;
      for (let r = 0; r < names.length; r++) {
        if (fixed.has(r)) continue;
        const l = names[r];
        for (let i = 0; i + 1 < l.length; i++) {
          if (pair(r, l[i + 1], l[i]) < pair(r, l[i], l[i + 1])) {
            [l[i], l[i + 1]] = [l[i + 1], l[i]];
            pos[r].set(l[i], i); pos[r].set(l[i + 1], i + 1);
            improved = true;
          }
        }
      }
    }
    const n = totalCrossings(names, between);
    if (n < bestN) { bestN = n; best = names.map((l) => [...l]); }
    if (!bestN) break;
  }
  return { names: best, crossings: bestN };
}

/** A label chip's width, as the exporter draws it (11.5 px, weight 600). */
function chipWidth(label: string | null): number {
  if (!label) return 0;
  return edgeLabelChipRect([{ x: 0, y: 0 }, { x: 4000, y: 0 }], 0.5, label, 11.5, 600).w;
}

/**
 * Where a level's shapes meet the drawing outside it (PR 7.3): per shape, the
 * across-flow position (in the level's own coordinates) of each partner
 * outside, and whether the partner lies before the level along its flow or
 * after it. The ordering sees each as a fixed port on the level's boundary
 * (a dummy chain to a fixed layer before the first rank or after the last:
 * hierarchical port dummies, Schulze, Spönemann, von Hanxleden 2014; Sander
 * 1996), and the coordinates pull the shape toward it.
 */
export type Anchors = ReadonlyMap<string, readonly { pos: number; before: boolean }[]>;

export interface ConstructOptions {
  /** wrap the ranks into this many chunks (1: none) */
  wrap?: number;
  /** alternate chunks run back along the flow */
  snake?: boolean;
  /**
   * fold into columns of this many ranks: each chunk of ranks turned across the flow (its ranks one
   * after another across it, alternate chunks back), the chunks one after another along it — the
   * serpentine of a strip, no connector against the declared flow
   */
  columns?: number;
  /** split wide ranks (more than this many leaf siblings sharing a predecessor) into sub-ranks (WP-06/07) */
  maxRankWidth?: number;
}

/**
 * S1, the returns (PR 7.2): `ir/roles.ts` takes the back edges of one depth-first walk from the
 * spine's entry into each cycle. A cycle entered from outside at several shapes has as many
 * walks — one rooted at each entry — and each reverses a different set; the one whose acyclic
 * ranking is shortest (Σ span by network simplex, every connector one: the spine's weight would
 * keep its edges short at the loop's expense) is kept,
 * provided no spine edge is reversed. Looked at: `runbook-lr`'s loop reversed Investigate → Apply
 * fix, so Investigate, fed straight from the first decision, was ranked past Escalate. Generic: the
 * DFS-based reversal of Gansner et al. 1993 with the root chosen by the ranking it gives. Bounded
 * (`RETURN_ROOTS` entries a cycle).
 */
const RETURN_ROOTS = 4;
function choseReturns(g: SemanticGraph, a: SemanticAnalysis, spine: Spine, base: readonly string[]): Set<string> {
  let best = new Set(base);
  const onSpine = new Set(spine.edges);
  const nextOnSpine = new Map<string, string>();
  for (let i = 0; i + 1 < spine.nodes.length; i++) nextOnSpine.set(spine.nodes[i], spine.nodes[i + 1]);
  const cost = (rev: Set<string>): number => {
    const es: RankEdge[] = [];
    for (const e of g.edges) {
      if (e.selfLoop) continue;
      es.push(rev.has(e.id) ? { from: e.to, to: e.from } : { from: e.from, to: e.to });
    }
    const r = networkSimplexRanks(g.nodes.map((v) => v.id), es);
    return es.reduce((t, e) => t + (e.weight ?? 1) * Math.abs(r.get(e.to)! - r.get(e.from)!), 0);
  };
  let bestCost = -1;
  for (const k of a.cyclic) {
    const comp = new Set(a.sccs[k]);
    if (comp.size < 2) continue;
    const entries = a.sccs[k].filter((v) => g.edges.some((e) => e.to === v && !comp.has(e.from)));
    if (entries.length < 2 || entries.length > RETURN_ROOTS) continue;
    for (const root of entries) {
      // the back edges of a walk from `root` (then the other entries), the spine's successor first
      const rev = new Set([...best].filter((id) => !comp.has(g.edges[g.edgeIndex.get(id)!].from) || !comp.has(g.edges[g.edgeIndex.get(id)!].to)));
      const state = new Map<string, number>();
      const outs = (v: string): string[] => {
        const es = g.edges.filter((e) => e.from === v && !e.selfLoop && comp.has(e.to));
        const nx = nextOnSpine.get(v);
        return [...es.filter((e) => e.to === nx), ...es.filter((e) => e.to !== nx)].map((e) => e.id);
      };
      for (const r0 of [root, ...entries.filter((x) => x !== root)]) {
        if (state.has(r0)) continue;
        const stack: [string, string[], number][] = [[r0, outs(r0), 0]];
        state.set(r0, 1);
        while (stack.length) {
          const top = stack[stack.length - 1];
          if (top[2] < top[1].length) {
            const eid = top[1][top[2]++];
            const w = g.edges[g.edgeIndex.get(eid)!].to;
            if (state.get(w) === 1) rev.add(eid);
            else if (!state.has(w)) { state.set(w, 1); stack.push([w, outs(w), 0]); }
            continue;
          }
          state.set(top[0], 2);
          stack.pop();
        }
      }
      if ([...rev].some((id) => onSpine.has(id))) continue;
      if (bestCost < 0) bestCost = cost(best);
      const c = cost(rev);
      if (c < bestCost) { best = rev; bestCost = c; }
    }
  }
  return best;
}

export function constructPlacement(g: SemanticGraph, a: SemanticAnalysis, anchors: Anchors = new Map(), opts: ConstructOptions = {}): Constructed {
  if (g.nodes.some((v) => v.container || v.parent)) throw new Error('construct: one level only (placement/hierarchy.ts composes containers)');
  const across = g.direction === 'down' || g.direction === 'up';
  const node = (id: string) => g.nodes[g.nodeIndex.get(id)!];
  const sizeAcross = (id: string): number => { const v = node(id); return across ? v.w : v.h; };
  const sizeAlong = (id: string): number => { const v = node(id); return across ? v.h : v.w; };
  const base = (e: { importance: keyof typeof SPINE_WEIGHT }): number => SPINE_WEIGHT[e.importance];
  const spine = spineOf(g, a, CONTRACTS.roleSpine ? spineEdgeWeight(g, base) : SPINE_WEIGHT);
  const sroles = structuralRoles(g, a, spine);
  const roles = edgeRoles(g, a, spine, sroles);
  const reversed = choseReturns(g, a, spine, sroles.returns);
  const onSpine = new Set(spine.edges);
  const spineSet = new Set(spine.nodes);
  const ids = g.nodes.map((v) => v.id);

  // the acyclic edge set
  const dag: { id: string; from: string; to: string; label: string | null }[] = [];
  for (const e of g.edges) {
    if (e.selfLoop) continue;
    dag.push(reversed.has(e.id) ? { id: e.id, from: e.to, to: e.from, label: e.label } : { id: e.id, from: e.from, to: e.to, label: e.label });
  }

  // decision rows: outcomes fed by their decision alone, off the spine, beside it on its rank
  const rows = new Map<string, string>();           // outcome → decision
  const rowOf = new Map<string, string[]>();        // decision → its row outcomes
  if (CONTRACTS.rows) {
    const indeg = new Map<string, Set<string>>();
    // fed: by the edges as drawn forward (a return into the outcome goes up its corridor, it does not feed it)
    for (const e of dag) if (!reversed.has(e.id)) (indeg.get(e.to) ?? indeg.set(e.to, new Set()).get(e.to)!).add(e.from);
    for (const v of g.nodes) {
      if (v.role !== 'decision') continue;
      const outs = g.edges.filter((e) => e.from === v.id && !e.selfLoop && !reversed.has(e.id));
      const targets = [...new Set(outs.map((e) => e.to))];
      if (targets.length < 2 || targets.length > 3) continue;
      // the outcome that continues: on the spine, else the first success, else the first in source order
      const cont = outs.find((e) => onSpine.has(e.id)) ?? outs.find((e) => roles[e.index] === 'success') ?? outs[0];
      const pick = outs
        .filter((e) => e.to !== cont.to && !spineSet.has(e.to) && !rows.has(e.to) && !rowOf.has(e.to)
          && indeg.get(e.to)?.size === 1 && node(e.to).role !== 'decision')
        .sort((p, q) => {
          const neg = (r: EdgeRole): number => (r === 'failure' || r === 'exception' ? 0 : 1);
          return neg(roles[p.index]) - neg(roles[q.index]) || p.index - q.index;
        });
      const outcomes = [...new Set(pick.map((e) => e.to))].slice(0, 2);
      if (!outcomes.length) continue;
      rowOf.set(v.id, outcomes);
      for (const t of outcomes) rows.set(t, v.id);
    }
  }
  const rep = (id: string): string => rows.get(id) ?? id;

  // S2: ranks on the acyclic graph, a row merged into its decision, spine edges heavier
  const rankEdges: RankEdge[] = [];
  for (const e of dag) {
    const u = rep(e.from), v = rep(e.to);
    if (u === v) continue;
    rankEdges.push({ from: u, to: v, weight: onSpine.has(e.id) ? SPINE_PULL : 1 });
  }
  const rankIds = ids.filter((id) => !rows.has(id));
  let rank = networkSimplexRanks(rankIds, rankEdges);
  // relaxed layering (PR 7.3, levels of blocks): a light constraint whose removal shortens the heavy
  // ones is dropped — the edge is then drawn flat or against the flow (as a feedback arc set drops
  // its lightest arcs: Eades, Lin, Smyth 1993), when Σ weight × span, a backward edge charged
  // `RELAX_BACK` ranks more, goes down. Greedy, lightest pair first; every connector weighs one here (a
  // block level's spine is a path of sections, not a main line a reader follows).
  if (CONTRACTS.relax && g.nodes.some((v) => v.kind === 'block')) {
    const pairW = new Map<string, number>();
    for (const e of rankEdges) pairW.set(`${e.from}\u0000${e.to}`, (pairW.get(`${e.from}\u0000${e.to}`) ?? 0) + 1);
    const cost = (r: Map<string, number>): number => {
      let c = 0;
      for (const [k, w] of pairW) {
        const [u, v] = k.split('\u0000');
        const s = r.get(v)! - r.get(u)!;
        c += w * (Math.abs(s) + (s < 0 ? RELAX_BACK : 0));
      }
      return c;
    };
    let best = cost(rank);
    const dropped = new Set<string>();
    const cands = [...pairW].sort((p, q) => p[1] - q[1]);
    for (const [k] of cands) {
      dropped.add(k);
      const trial = networkSimplexRanks(rankIds, rankEdges.filter((e) => !dropped.has(`${e.from}\u0000${e.to}`)));
      const c = cost(trial);
      if (c < best) { best = c; rank = trial; } else dropped.delete(k);
    }
    // a dropped edge drawn against the flow is reversed like a return (its corridor is the router's)
    for (const e of dag) {
      if (rank.get(rep(e.from))! > rank.get(rep(e.to))!) { const f = e.from; e.from = e.to; e.to = f; }
    }
  }
  // WP-06/07: split wide ranks of leaf siblings into sub-ranks when requested
  if (opts.maxRankWidth && opts.maxRankWidth >= 2) {
    const mw = opts.maxRankWidth;
    const outDeg = new Map<string, number>();
    const predsOf = new Map<string, string[]>();
    for (const e of dag) {
      outDeg.set(e.from, (outDeg.get(e.from) ?? 0) + 1);
      (predsOf.get(e.to) ?? predsOf.set(e.to, []).get(e.to)!).push(e.from);
    }
    const maxR = Math.max(0, ...rank.values());
    let shift = 0;
    const baseRanks = new Map(rank);
    for (let r = 0; r <= maxR; r++) {
      const atR = rankIds.filter((id) => baseRanks.get(id) === r);
      if (shift > 0) for (const id of atR) rank.set(id, r + shift);
      if (atR.length <= mw) continue;
      const byPred = new Map<string, string[]>();
      for (const id of atR) {
        if (spineSet.has(id) || rowOf.has(id) || (outDeg.get(id) ?? 0) > 0) continue;
        const pk = (predsOf.get(id) ?? []).slice().sort().join(',');
        (byPred.get(pk) ?? byPred.set(pk, []).get(pk)!).push(id);
      }
      let extra = 0;
      for (const [, list] of byPred) {
        if (list.length <= mw) continue;
        const chunks = Math.ceil(list.length / mw);
        extra = Math.max(extra, chunks - 1);
        list.forEach((id, idx) => rank.set(id, r + shift + Math.floor(idx / mw)));
      }
      shift += extra;
    }
  }
  for (const [t, d] of rows) rank.set(t, rank.get(d)!);

  // S3: dummies for long edges; links between consecutive layers (true ends, for coordinates) and
  // the same links with a row outcome read as its decision (for ordering: a row moves as one)
  const top = Math.max(0, ...rank.values());
  const layers: Cell[][] = Array.from({ length: top + 1 }, () => []);
  const linksTrue: Links[] = Array.from({ length: top }, () => []);
  const linksRow: Links[] = Array.from({ length: top }, () => []);
  const pull = new Map<string, number>();   // per link "a\u0000b": weight
  const addPull = (u: string, v: string, w: number): void => { pull.set(`${u}\u0000${v}`, (pull.get(`${u}\u0000${v}`) ?? 0) + w); };
  const link = (u: string, v: string, w: number, r: number): void => {
    linksTrue[r].push([u, v]);
    linksRow[r].push([rep(u), rep(v)]);
    addPull(u, v, w);
  };
  const seen = new Set<string>();
  const succ = new Map<string, string[]>();
  for (const e of dag) (succ.get(e.from) ?? succ.set(e.from, []).get(e.from)!).push(e.to);
  const dfs = (roots: string[], back = false): string[] => {
    seen.clear();
    const order: string[] = [];
    const visit = (id: string): void => {
      if (seen.has(id)) return;
      seen.add(id); order.push(id);
      const next = succ.get(id) ?? [];
      for (const t of back ? [...next].reverse() : next) visit(t);
    };
    for (const id of roots) visit(id);
    for (const id of ids) visit(id);
    return order;
  };
  const dummiesOf = new Map<string, string[]>();     // edge id → its dummies, in rank order
  const cells = new Map<string, Cell>();
  for (const id of ids) cells.set(id, { id, size: sizeAcross(id), dummy: false });
  let d = 0;
  const dummyFrom = new Map<string, string>();
  for (const e of dag) {
    const r0 = rank.get(e.from)!, r1 = rank.get(e.to)!;
    const w = onSpine.has(e.id) ? SPINE_PULL : 1;
    if (r0 === r1) { addPull(e.from, e.to, SPINE_PULL); continue; } // a row's flat edge
    let prev = e.from;
    const ds: string[] = [];
    for (let r = r0 + 1; r < r1; r++) {
      const id = `\u0001d${d++}`;
      cells.set(id, { id, size: DUMMY_W, dummy: true });
      layers[r].push(cells.get(id)!);
      dummyFrom.set(id, e.from);
      ds.push(id);
      link(prev, id, 2 * w, r - 1);
      prev = id;
    }
    dummiesOf.set(e.id, ds);
    link(prev, e.to, w, r1 - 1);
  }

  // the boundary's ports (`Anchors`): a fixed layer before the first rank and after the last, a dummy
  // chain from each port to its shape (ordering only: none of it is placed)
  const portLayers: { id: string; pos: number }[][] = [[], []];
  const portCells: string[][] = Array.from({ length: top + 1 }, () => []);
  const portLinks: Links[] = Array.from({ length: top }, () => []);
  const before: Links = [], after: Links = [];
  const anchorPull: { id: string; pos: number }[] = [];
  let pk = 0;
  for (const id of ids) {
    for (const an of anchors.get(id) ?? []) {
      const port = `\u0002p${pk++}`;
      anchorPull.push({ id, pos: an.pos });
      portLayers[an.before ? 0 : 1].push({ id: port, pos: an.pos });
      const r = rank.get(id)!;
      let prev = port;
      if (an.before) {
        for (let k = 0; k < r; k++) { const dd = `\u0002q${pk++}`; portCells[k].push(dd); dummyFrom.set(dd, id); (k === 0 ? before : portLinks[k - 1]).push([prev, dd]); prev = dd; }
        (r === 0 ? before : portLinks[r - 1]).push([prev, rep(id)]);
      } else {
        // down from the shape: q(r+1) … q(top), then the port
        for (let k = r + 1; k <= top; k++) { const dd = `\u0002q${pk++}`; portCells[k].push(dd); dummyFrom.set(dd, id); portLinks[k - 1].push([prev === port ? rep(id) : prev, dd]); prev = dd; }
        after.push([prev === port ? rep(id) : prev, port]);
      }
    }
  }
  const hasBefore = portLayers[0].length > 0, hasAfter = portLayers[1].length > 0;
  for (const l of portLayers) l.sort((p, q) => p.pos - q.pos);
  const ordLinks: Links[] = [
    ...(hasBefore ? [before] : []),
    ...linksRow.map((l, k) => [...l, ...portLinks[k]]),
    ...(hasAfter ? [after] : []),
  ];
  const fixedLayers = new Set<number>();
  if (hasBefore) fixedLayers.add(0);
  if (hasAfter) fixedLayers.add(top + 1 + (hasBefore ? 1 : 0));
  const withPorts = (ls: string[][]): string[][] => [
    ...(hasBefore ? [portLayers[0].map((p) => p.id)] : []), ...ls, ...(hasAfter ? [portLayers[1].map((p) => p.id)] : [])];
  const withoutPorts = (ls: string[][]): string[][] =>
    ls.slice(hasBefore ? 1 : 0, ls.length - (hasAfter ? 1 : 0)).map((l) => l.filter((id) => !id.startsWith('\u0002')));
  const refix = (ls: string[][]): string[][] => withPorts(withoutPortLayers(ls));
  const withoutPortLayers = (ls: string[][]): string[][] => ls.slice(hasBefore ? 1 : 0, ls.length - (hasAfter ? 1 : 0));

  // S4: ordering
  const startOf = (order: string[]): string[][] => {
    const pos = new Map(order.map((id, i) => [id, i]));
    const at = (id: string): number => pos.get(id) ?? pos.get(dummyFrom.get(id)!)!;
    return withPorts(Array.from({ length: top + 1 }, (_, r) => [
      ...ids.filter((id) => rank.get(id) === r && !rows.has(id)),
      ...layers[r].map((c) => c.id),
      ...portCells[r],
    ].sort((p, q) => at(p) - at(q) || (p < q ? -1 : p > q ? 1 : 0))));
  };
  // four depth-first starts (spine first or source order, children forward or back), each swept; the
  // least crossing (ties: the first) is then sifted, exact on small layers and swept again
  let best: { names: string[][]; crossings: number } | null = null;
  for (const [roots, back] of [[spine.nodes, false], [spine.nodes, true], [[], false], [[], true]] as [string[], boolean][]) {
    const s = sweepOrder(startOf(dfs(roots, back)), ordLinks, fixedLayers);
    if (!best || s.crossings < best.crossings) best = s;
    if (!best.crossings) break;
  }
  if (best!.crossings) {
    const wide = best!.names.some((l) => l.length > SIFT_MAX);
    const refined = sweepOrder(refix(exactSmallLayers(wide ? best!.names : siftLayers(best!.names, ordLinks), ordLinks)), ordLinks, fixedLayers);
    if (refined.crossings < best!.crossings) best = refined;
  }
  let names = best!.names;
  names = withoutPorts(names);
  // a spine shape among siblings that share its neighbours (a fan's feeders, a split's outcomes) goes
  // to their middle: swapping such siblings crosses nothing, and the spine then runs through the fan
  const key = (r: number, id: string): string => {
    const upN = r > 0 ? linksRow[r - 1].filter(([, b]) => b === id).map(([u]) => u).sort() : [];
    const dn = r < names.length - 1 ? linksRow[r].filter(([u]) => u === id).map(([, b]) => b).sort() : [];
    return `${upN.join(',')}|${dn.join(',')}`;
  };
  for (let r = 0; r < names.length; r++) {
    const l = names[r];
    for (const sid of l.filter((id) => spineSet.has(id))) {
      const k = key(r, sid);
      let i = l.indexOf(sid), lo = i, hi = i;
      while (lo > 0 && key(r, l[lo - 1]) === k) lo--;
      while (hi < l.length - 1 && key(r, l[hi + 1]) === k) hi++;
      const mid = (lo + hi) >> 1;
      if (mid !== i) { l.splice(i, 1); l.splice(mid, 0, sid); i = mid; }
    }
  }
  // a row's outcomes beside their decision: two, one a side (in source order); one, on the side that
  // crosses less below it (ties: the side with fewer cells, then after the decision)
  const wrapChunks = Math.max(1, Math.min(opts.wrap ?? 1, names.length));
  const wrapPer = Math.ceil(names.length / wrapChunks);
  for (const [dec, outs] of rowOf) {
    const r = rank.get(dec)!;
    const l = names[r];
    const i = l.indexOf(dec);
    if (outs.length === 2) { l.splice(i, 1, outs[0], dec, outs[1]); continue; }
    const t = outs[0];
    const trial = (after: boolean): number => {
      const ll = [...l];
      ll.splice(after ? i + 1 : i, 0, t);
      const pos = new Map(ll.map((id, k) => [id, k]));
      let n = 0;
      if (r < names.length - 1) n += crossingsBetween(linksTrue[r], pos, new Map(names[r + 1].map((id, k) => [id, k])));
      if (r > 0) n += crossingsBetween(linksTrue[r - 1], new Map(names[r - 1].map((id, k) => [id, k])), pos);
      return n;
    };
    const right = trial(true), left = trial(false);
    const ch = Math.floor(r / wrapPer);
    const preferAfter = wrapChunks > 1 && l.length === 1 ? ch > 0 : l.length - 1 - i <= i;
    const after = right < left || (right === left && preferAfter);
    l.splice(after ? i + 1 : i, 0, t);
  }
  const ordered = names.map((l) => l.map((id) => cells.get(id)!));

  // P1 across: quadratic placement by alternating weighted projections
  const x = new Map<string, number>();
  for (const l of ordered) {
    let at = 0;
    for (const c of l) { x.set(c.id, at + c.size / 2); at += c.size + DEFAULT_SPACING.nodeGap; }
  }
  const nbr = new Map<string, { id: string; w: number }[]>();
  for (const [k, w] of pull) {
    const [u, v] = k.split('\u0000');
    (nbr.get(u) ?? nbr.set(u, []).get(u)!).push({ id: v, w });
    (nbr.get(v) ?? nbr.set(v, []).get(v)!).push({ id: u, w });
  }
  /** the gap a row's flat edge needs for its label */
  const flatGap = new Map<string, number>();
  for (const e of g.edges) {
    if (!rows.has(e.to) || rows.get(e.to) !== e.from) continue;
    flatGap.set(`${e.from}\u0000${e.to}`, Math.max(DEFAULT_SPACING.nodeGap, chipWidth(e.label) + 2 * 24));
  }
  const gapOf = (p: Cell, q: Cell): number => {
    if (p.dummy && q.dummy) return DUMMY_W;
    return flatGap.get(`${p.id}\u0000${q.id}`) ?? flatGap.get(`${q.id}\u0000${p.id}`) ?? DEFAULT_SPACING.nodeGap;
  };
  for (const [k, an] of ANCHOR_PULL ? anchorPull.entries() : []) {
    const pid = `\u0002a${k}`;
    x.set(pid, an.pos);
    (nbr.get(an.id) ?? nbr.set(an.id, []).get(an.id)!).push({ id: pid, w: ANCHOR_PULL });
  }
  let axis = spine.nodes.length ? Math.max(...spine.nodes.map((id) => x.get(id)!)) : 0;
  for (let it = 0; it < SWEEPS; it++) {
    // the spine is one block on one axis: the axis its off-spine neighbours pull it to (Brandes & Köpf's
    // aligned block, placed where its neighbours want it), so a hub on the spine centres on its fan;
    // a row's outcomes do not pull it (they stand beside it by construction)
    let sw = 0, sx = 0;
    for (const id of spine.nodes) for (const n of nbr.get(id) ?? []) if (!spineSet.has(n.id) && rows.get(n.id) !== id) { sw += n.w; sx += n.w * x.get(n.id)!; }
    if (sw) axis = sx / sw;
    const rs = it % 2 === 0 ? ordered.map((_, i) => i) : ordered.map((_, i) => ordered.length - 1 - i);
    for (const r of rs) {
      const l = ordered[r];
      if (!l.length) continue;
      const want: number[] = [], weight: number[] = [];
      for (const c of l) {
        // a spine shape keeps the spine's axis (HOLA: the main path straight), the rest follow their neighbours
        if (spineSet.has(c.id) && SPINE_HOLD) { want.push(axis); weight.push(SPINE_HOLD); continue; }
        const ns = nbr.get(c.id) ?? [];
        const tw = ns.reduce((s, n) => s + n.w, 0);
        want.push(tw ? ns.reduce((s, n) => s + n.w * x.get(n.id)!, 0) / tw : x.get(c.id)!);
        weight.push(Math.max(tw, 0.01));
      }
      const gap = l.slice(0, -1).map((c, i) => (c.size + l[i + 1].size) / 2 + gapOf(c, l[i + 1]));
      const p = project(want, weight, gap);
      l.forEach((c, i) => x.set(c.id, p[i]));
    }
  }
  // whole pixels, the shapes' left edge at 0 (a corridor beyond them is the router's to draw, on the margin)
  let min = Infinity, max = -Infinity;
  for (const l of ordered) for (const c of l) { if (c.dummy) continue; min = Math.min(min, x.get(c.id)! - c.size / 2); max = Math.max(max, x.get(c.id)! + c.size / 2); }
  if (!Number.isFinite(min)) { min = 0; max = 0; }

  // P1 along: one line per rank — or, wrapped (`opts.wrap`), the ranks cut into chunks laid side by
  // side across the flow (Rüegg, Ehlers, Spönemann, von Hanxleden, "Wrapping layered graphs",
  // Diagrams 2018): each chunk starts its own lines, the cuts where fewest links cross them (within
  // one rank of an even split); `snake` lays alternate chunks back along the flow (a boustrophedon)
  const k = Math.max(1, Math.min(opts.wrap ?? 1, ordered.length));
  const cuts: number[] = [];           // first rank of each chunk after the first
  for (let c = 1; c < k; c++) {
    const even = Math.round((c * ordered.length) / k);
    let pick = even, least = Infinity;
    for (const r of [even, even - 1, even + 1]) {
      if (r <= (cuts[cuts.length - 1] ?? 0) || r >= ordered.length) continue;
      const n = linksTrue[r - 1].length;
      if (n < least) { least = n; pick = r; }
    }
    cuts.push(pick);
  }
  const chunkOf = ordered.map((_, r) => cuts.filter((cut) => r >= cut).length);
  const lineAt: number[] = [];
  const chunkAlong: number[] = Array(k).fill(0);
  {
    const colThick: number[] = [];
    let col = 0;
    for (let r = 0; r < ordered.length; r++) {
      if (r > 0 && chunkOf[r] !== chunkOf[r - 1]) col = 0;
      const thick = Math.max(0, ...ordered[r].filter((c) => !c.dummy).map((c) => sizeAlong(c.id)));
      colThick[col] = Math.max(colThick[col] ?? 0, thick);
      col++;
    }
    let at = 0;
    col = 0;
    for (let r = 0; r < ordered.length; r++) {
      if (r > 0 && chunkOf[r] !== chunkOf[r - 1]) { at = 0; col = 0; }
      const thick = k > 1 && !opts.snake ? colThick[col] : Math.max(0, ...ordered[r].filter((c) => !c.dummy).map((c) => sizeAlong(c.id)));
      lineAt.push(at + thick / 2);
      at += thick + DEFAULT_SPACING.rankGap;
      chunkAlong[chunkOf[r]] = at - DEFAULT_SPACING.rankGap;
      col++;
    }
  }
  // across: each chunk's own extent, the chunks a rank gap apart
  const lo = Array(k).fill(Infinity), hi = Array(k).fill(-Infinity);
  for (let r = 0; r < ordered.length; r++) for (const c of ordered[r]) {
    if (c.dummy && k > 1) continue;
    lo[chunkOf[r]] = Math.min(lo[chunkOf[r]], x.get(c.id)! - c.size / 2);
    hi[chunkOf[r]] = Math.max(hi[chunkOf[r]], x.get(c.id)! + c.size / 2);
  }
  const chunkBase: number[] = [];
  let acrossAt = 0;
  for (let c = 0; c < k; c++) {
    if (!Number.isFinite(lo[c])) { lo[c] = 0; hi[c] = 0; }
    chunkBase.push(acrossAt - (k > 1 ? lo[c] : min));
    acrossAt += hi[c] - lo[c] + DEFAULT_SPACING.rankGap;
  }
  if (k === 1) { chunkBase[0] = -min; acrossAt = max - min + DEFAULT_SPACING.rankGap; }
  const along = Math.max(0, ...chunkAlong);
  const flip = g.direction === 'up' || g.direction === 'left';
  const out = new Map<string, { x: number; y: number }>();
  for (let r = 0; r < ordered.length; r++) for (const c of ordered[r]) {
    if (c.dummy) continue;
    const ch = chunkOf[r];
    const ca = Math.round(x.get(c.id)! + chunkBase[ch] - c.size / 2);
    const back = flip !== (!!opts.snake && ch % 2 === 1);
    const line = back ? along - lineAt[r] : lineAt[r];
    const cl = Math.round(line - sizeAlong(c.id) / 2);
    out.set(c.id, across ? { x: ca, y: cl } : { x: cl, y: ca });
  }
  // the spine is one line: the quadratic placement holds it there only as
  // closely as its weights allow, and a shape whose centre rounds a pixel off
  // its neighbours' reads as nearly aligned (a review defect). Within a chunk,
  // a spine shape up to 1.5 px off the line most of the spine sits on is put on it.
  {
    const centres = new Map<number, Map<number, number>>();
    const chunkOfId = new Map<string, number>();
    for (let r = 0; r < ordered.length; r++) for (const c of ordered[r]) if (!c.dummy) chunkOfId.set(c.id, chunkOf[r]);
    const centreOf = (id: string): number => { const p = out.get(id)!; return (across ? p.x : p.y) + sizeAcross(id) / 2; };
    for (const id of spineSet) {
      if (!out.has(id)) continue;
      const ch = chunkOfId.get(id) ?? 0;
      const m = centres.get(ch) ?? new Map<number, number>();
      const c = centreOf(id);
      m.set(c, (m.get(c) ?? 0) + 1);
      centres.set(ch, m);
    }
    for (const id of spineSet) {
      if (!out.has(id)) continue;
      const m = centres.get(chunkOfId.get(id) ?? 0);
      if (!m) continue;
      const line = [...m.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
      const c = centreOf(id);
      if (c !== line && Math.abs(c - line) <= 1.5) {
        const p = out.get(id)!;
        const at = Math.round(line - sizeAcross(id) / 2);
        if (across) p.x = at; else p.y = at;
      }
    }
  }
  for (const e of dag) {
    const p = out.get(e.from), q = out.get(e.to);
    if (!p || !q || spineSet.has(e.from) || spineSet.has(e.to)) continue;
    const caP = (across ? p.x : p.y) + sizeAcross(e.from) / 2;
    const caQ = (across ? q.x : q.y) + sizeAcross(e.to) / 2;
    const diff = caP - caQ;
    if (Math.abs(diff) > 0 && Math.abs(diff) <= 1.5 && sizeAcross(e.from) === sizeAcross(e.to)) {
      const target = Math.max(across ? p.x : p.y, across ? q.x : q.y);
      if (across) { p.x = target; q.x = target; } else { p.y = target; q.y = target; }
    }
  }
  let acrossSize = Math.max(0, acrossAt - DEFAULT_SPACING.rankGap);
  let alongSize = along;
  const m = opts.columns ?? 0;
  if (m >= 2 && ordered.length > m) {
    // columns: chunk c holds ranks [c·m, (c+1)·m); inside it a rank's shapes keep their order along
    // the flow (re-separated by their sizes along it) and the ranks follow each other across it
    const chunks = Math.ceil(ordered.length / m);
    let alongAt = 0, acrossMax = 0;
    for (let c = 0; c < chunks; c++) {
      const rs = ordered.slice(c * m, (c + 1) * m);
      const u = new Map<string, number>();
      for (const l of rs) {
        const real = l.filter((cell) => !cell.dummy);
        // a row's outcomes after their decision along the flow (turned, a row's side is a direction)
        for (const [t, dd] of rows) {
          const ti = real.findIndex((cell) => cell.id === t), di = real.findIndex((cell) => cell.id === dd);
          if (ti < 0 || di < 0 || ti > di) continue;
          const [cell] = real.splice(ti, 1);
          real.splice(real.findIndex((q) => q.id === dd) + 1, 0, cell);
        }
        if (!real.length) continue;
        const gap = real.slice(0, -1).map((cell, i) => (sizeAlong(cell.id) + sizeAlong(real[i + 1].id)) / 2 + DEFAULT_SPACING.nodeGap);
        const p = project(real.map((cell) => x.get(cell.id)!), real.map(() => 1), gap);
        real.forEach((cell, i) => u.set(cell.id, p[i]));
      }
      let ulo = Infinity, uhi = -Infinity;
      for (const [id, v] of u) { ulo = Math.min(ulo, v - sizeAlong(id) / 2); uhi = Math.max(uhi, v + sizeAlong(id) / 2); }
      if (!Number.isFinite(ulo)) continue;
      const thick = rs.map((l) => Math.max(0, ...l.filter((cell) => !cell.dummy).map((cell) => sizeAcross(cell.id))));
      const total = thick.reduce((t, v) => t + v, 0) + DEFAULT_SPACING.rankGap * (rs.length - 1);
      let v = 0;
      rs.forEach((l, i) => {
        const centre = c % 2 === 0 ? v + thick[i] / 2 : total - v - thick[i] / 2;
        for (const cell of l) {
          if (cell.dummy) continue;
          const al = alongAt + u.get(cell.id)! - ulo, ac = centre;
          const ca = Math.round(ac - sizeAcross(cell.id) / 2), cl = Math.round(al - sizeAlong(cell.id) / 2);
          out.set(cell.id, across ? { x: ca, y: cl } : { x: cl, y: ca });
        }
        v += thick[i] + DEFAULT_SPACING.rankGap;
      });
      acrossMax = Math.max(acrossMax, total);
      alongAt += uhi - ulo + DEFAULT_SPACING.rankGap;
    }
    alongSize = Math.max(0, alongAt - DEFAULT_SPACING.rankGap);
    acrossSize = acrossMax;
    if (flip) for (const [id, q] of out) {
      out.set(id, across ? { x: q.x, y: Math.round(alongSize - q.y - sizeAlong(id)) } : { x: Math.round(alongSize - q.x - sizeAlong(id)), y: q.y });
    }
  }

  // return corridors: both ends on the face toward the corridor's side
  const faces = new Map<string, { from: Face; to: Face }>();
  if (CONTRACTS.corridors && !(m >= 2 && ordered.length > m)) {
    const lo: Face = across ? 'w' : 'n', hi: Face = across ? 'e' : 's';
    const centre = (id: string): number => x.get(id)!;
    for (const e of g.edges) {
      if (!reversed.has(e.id) || e.selfLoop || rank.get(e.from) === rank.get(e.to)) continue;
      const ds = dummiesOf.get(e.id) ?? [];
      const mid = (centre(e.from) + centre(e.to)) / 2;
      let side: number;
      if (ds.length) side = ds.reduce((s, id) => s + x.get(id)!, 0) / ds.length - mid;
      else {
        // no dummies: the side of the source relative to the target, else the side with room in their ranks
        side = centre(e.from) - centre(e.to);
        if (Math.abs(side) < Math.min(sizeAcross(e.from), sizeAcross(e.to)) / 2) {
          const room = (id: string, dir: number): number => {
            const l = names[rank.get(id)!].filter((c) => !cells.get(c)!.dummy);
            const i = l.indexOf(id), j = i + dir;
            return j < 0 || j >= l.length ? Infinity : Math.abs(centre(l[j]) - centre(id));
          };
          side = Math.min(room(e.from, 1), room(e.to, 1)) >= Math.min(room(e.from, -1), room(e.to, -1)) ? 1 : -1;
        }
      }
      const f = side >= 0 ? hi : lo;
      faces.set(e.id, { from: f, to: f });
    }
  }
  const size = across ? { w: Math.round(acrossSize), h: Math.round(alongSize) } : { w: Math.round(alongSize), h: Math.round(acrossSize) };
  return {
    at: out, size, rank, layers: ordered.map((l) => l.filter((c) => !c.dummy).map((c) => c.id)),
    reversed, spine, roles, rows, faces,
  };
}
