/**
 * Structural moves (A0 PR 8.1–8.7): moves that change the drawing's
 * *structure* — which rank a shape is on, the order of blocks within a rank,
 * how many ranks there are, how a decision's outcomes are oriented, which
 * path is the spine, which shape a region hangs from, where a section sits —
 * not only where an already-ranked shape is drawn.
 *
 * The solve state reads its structure back off the placement (`structureOf`,
 * re-read after every move that moves a shape along the flow: `Dirty.structure`),
 * so a structural move is stated structurally — "v onto rank r", "these two
 * blocks swap places in their rank" — and realised as whole-shape translations
 * onto the target rank's line and slot (`translateEach`): exactly reversible,
 * routed in mode A, measured by the incremental objective, kept only when the
 * routed objective prefers it (P9), like every composition family. A move
 * that also edits state the placement does not hold (the spine choice, PR 8.5)
 * restores it in its undo.
 *
 * Generated from the structure (ranks, layers, the spine, dominators, the
 * decisions, the containers), never from one chart. Distances are the
 * layout's own (`DEFAULT_SPACING`) or read off the drawing.
 */
import { DEFAULT_SPACING } from '../../types.ts';
import type { NodeIx, SolveState } from '../state/types.ts';
import type { Spine } from '../ir/spine.ts';
import { add, block, flowSign, ix, setSpineChoice, shiftMove, sizeAcross, sizeAlong, structureOfGraph, subtreeOf, troubleFilterOn } from './generators.ts';
import { aspectTerm } from './objective.ts';
import { across, along, centres } from './primitives.ts';
import type { Move, MoveGenerator } from './types.ts';

/** Largest block a structural move carries along with a shape (ours: the families' own 12). */
export const BLOCK_MAX = 12;

/** The line of rank `r` along the flow: the median centre of the shapes on it. */
export function rankLine(s: SolveState, r: number): number {
  const cs = s.structure.layers[r].map((v) => centres(s, v).along).sort((a, b) => a - b);
  return cs[(cs.length - 1) >> 1];
}

/** Forward neighbours of `v` (returns and self-loops aside): its predecessors and successors. */
export function forwardNeighbours(s: SolveState, v: NodeIx): { preds: NodeIx[]; succs: NodeIx[] } {
  const g = s.graph, id = g.nodes[v].id;
  const returns = new Set(structureOfGraph(s).roles.returns);
  const preds: NodeIx[] = [], succs: NodeIx[] = [];
  for (const e of g.edges) {
    if (e.selfLoop || returns.has(e.id)) continue;
    if (e.to === id) preds.push(ix(s, e.from)); else if (e.from === id) succs.push(ix(s, e.to));
  }
  return { preds, succs };
}

// ─────────────────────────────────────────── changeRank (PR 8.1)

/**
 * `changeRank` — a shape (alone, or with the branch it dominates) put on
 * another rank: the rank right after its last forward predecessor, the rank
 * right before its first forward successor, or one rank either way — never
 * on or past a forward neighbour's rank, so no connector turns against the
 * flow, and only when the forward spans at the shape get shorter in all
 * (a move away from its neighbours lengthens the edges it was drawn for:
 * an org chart's peer pushed a level down reads as a subordinate). Across the flow it keeps its place, or takes its neighbours' mean;
 * when the slot is taken, the target rank's shapes on either side are pushed
 * apart to open it (an insertion into the rank's order). A long edge
 * shortened, a sink lifted to its predecessor, a crowded rank relieved: the
 * ranking choice network simplex makes once (Gansner et al. 1993), here a
 * judged move on the routed drawing.
 */
export const changeRank: MoveGenerator = {
  kind: 'changeRank',
  *propose(s) {
    const g = s.graph, rank = s.structure.rank, layers = s.structure.layers, top = layers.length - 1;
    const gap = DEFAULT_SPACING.nodeGap;
    for (const v of g.nodes) {
      const i = v.index;
      if (v.container || v.locked || rank[i] < 0) continue;
      const r = rank[i];
      const { preds, succs } = forwardNeighbours(s, i);
      if (!preds.length && !succs.length) continue;
      const targets = new Set<number>([r - 1, r + 1]);
      if (preds.length) targets.add(Math.max(...preds.map((p) => rank[p])) + 1);
      if (succs.length) targets.add(Math.min(...succs.map((q) => rank[q])) - 1);
      const vc = centres(s, i);
      const nb = [...preds, ...succs].filter((u) => !g.nodes[u].container);
      const mean = nb.length ? nb.reduce((a, u) => a + centres(s, u).across, 0) / nb.length : vc.across;
      const tree = subtreeOf(s, i, i);
      for (const t of [...targets].sort((a, b) => a - b)) {
        if (t === r || t < 0 || t > top || !layers[t].length) continue;
        if (preds.some((p) => rank[p] >= t) || succs.some((q) => rank[q] <= t)) continue;
        // only toward its neighbours: the forward spans at v must get shorter in all (a peer pushed a
        // level down reads as a subordinate — measured on the org charts, PR 8.1)
        const span = (x: number): number => preds.reduce((a, p) => a + x - rank[p], 0) + succs.reduce((a, q) => a + rank[q] - x, 0);
        if (span(t) >= span(r)) continue;
        const dAlong = rankLine(s, t) - vc.along;
        const sets: [string, NodeIx[]][] = [['node', [i]]];
        if (tree.length > 1 && tree.length <= BLOCK_MAX) sets.push(['tree', tree]);
        for (const [name, set] of sets) {
          const seen = new Set<number>();
          for (const [where, to] of [['here', vc.across], ['mean', mean]] as const) {
            const dx = Math.round(to - vc.across);
            if (seen.has(dx)) continue;
            seen.add(dx);
            const shift = add(along(s, dAlong), across(s, dx));
            const m = shiftMove(s, 'changeRank', `${i}:r${t}:${name}:${where}`, block(set, shift));
            if (m) { yield m; continue; }
            // the slot is taken: open it by pushing the target rank's shapes (same container) apart
            const room = openSlot(s, i, t, to, set, gap);
            if (!room) continue;
            const shifts = block(set, shift);
            for (const [u, d] of room) shifts.set(u, d);
            const m2 = shiftMove(s, 'changeRank', `${i}:r${t}:${name}:${where}:room`, shifts);
            if (m2) yield m2;
          }
        }
      }
    }
  },
};

/**
 * The pushes that open a slot of `v`'s size at `at` (across) on rank `t`:
 * the shapes of that rank in `v`'s container that would be nearer than a
 * node gap move away from `at`, each side as one run (so the rank's order and
 * its own gaps are kept). Null when nothing is in the way.
 */
function openSlot(s: SolveState, v: NodeIx, t: number, at: number, carried: readonly NodeIx[], gap: number): Map<NodeIx, [number, number]> | null {
  const g = s.graph, parent = g.nodes[v].parent, skip = new Set(carried);
  const half = sizeAcross(s, v) / 2;
  const row = s.structure.layers[t].filter((u) => !skip.has(u) && g.nodes[u].parent === parent);
  let lo = 0, hi = 0;   // how far the left run must move left, the right run right
  for (const u of row) {
    const c = centres(s, u).across, h = sizeAcross(s, u) / 2;
    if (c < at) lo = Math.max(lo, c + h + gap - (at - half));
    else hi = Math.max(hi, at + half + gap - (c - h));
  }
  if (lo <= 0 && hi <= 0) return null;
  const out = new Map<NodeIx, [number, number]>();
  for (const u of row) {
    const left = centres(s, u).across < at;
    const d = left ? -Math.max(0, lo) : Math.max(0, hi);
    if (d) out.set(u, across(s, d));
  }
  return out;
}

// ─────────────────────────────────────────── swapBlocks (PR 8.2)

/** Extent of a set of shapes across the flow. */
function acrossExtent(s: SolveState, vs: readonly NodeIx[]): [number, number] {
  let lo = Infinity, hi = -Infinity;
  for (const v of vs) { const c = centres(s, v).across, h = sizeAcross(s, v) / 2; lo = Math.min(lo, c - h); hi = Math.max(hi, c + h); }
  return [lo, hi];
}

/**
 * `swapBlocks` — two neighbours in a rank's order (same container) exchange
 * places, each alone or with the branch it dominates: the block on the left
 * takes the right end of the pair's extent and the other the left end, so
 * the pair's outer extent and gap are kept. The adjacent exchange of an
 * ordering pass (transposition, Gansner et al. 1993; sifting a block,
 * Matuszewski, Schönfeld, Molitor 1999), here on whole blocks of the drawing
 * and judged on its routes.
 */
export const swapBlocks: MoveGenerator = {
  kind: 'swapBlocks',
  *propose(s) {
    const g = s.graph;
    for (const layer of s.structure.layers) {
      const row = layer.filter((v) => !g.nodes[v].container && !g.nodes[v].locked);
      for (let k = 0; k + 1 < row.length; k++) {
        const a = row[k], b = row[k + 1];
        if (g.nodes[a].parent !== g.nodes[b].parent) continue;
        const ta = subtreeOf(s, a, a), tb = subtreeOf(s, b, b);
        const sets: [string, NodeIx[], NodeIx[]][] = [['node', [a], [b]]];
        if ((ta.length > 1 || tb.length > 1) && ta.length <= BLOCK_MAX && tb.length <= BLOCK_MAX && !ta.some((v) => tb.includes(v))) sets.push(['tree', ta, tb]);
        for (const [name, A, B] of sets) {
          const [loA, hiA] = acrossExtent(s, A), [loB, hiB] = acrossExtent(s, B);
          if (hiA > loB) continue;   // the blocks overlap across the flow: not a swap of neighbours
          const shifts = new Map<NodeIx, [number, number]>();
          for (const v of A) shifts.set(v, across(s, hiB - hiA));
          for (const v of B) shifts.set(v, across(s, loA - loB));
          const m = shiftMove(s, 'swapBlocks', `${a}~${b}:${name}`, shifts);
          if (m) yield m;
        }
      }
    }
  },
};

// ─────────────────────────────────────────── splitRank, mergeRank (PR 8.3)

/**
 * Is the page out of the review's aspect band, and long *along* the flow
 * (`along`: too many ranks — merge) or *across* it (too wide a rank — split)?
 * Rank count is a page choice, so these two families are proposed only when
 * the page term is paying (as `foldSpine`), on frameless charts (a rank
 * line runs through every frame there; moving whole ranks would move frames'
 * insides past their walls).
 */
function pageLong(s: SolveState, axis: 'along' | 'across'): boolean {
  const g = s.graph;
  if (g.nodes.some((v) => v.container || v.parent)) return false;
  if (s.structure.rank.some((r, v) => v < g.nodes.length && r < 0)) return false;
  if (troubleFilterOn() && !aspectTerm(s.page.aspect)) return false;
  const b = s.page.box, flowLen = g.direction === 'down' || g.direction === 'up' ? b.h : b.w, acrossLen = g.direction === 'down' || g.direction === 'up' ? b.w : b.h;
  return axis === 'along' ? flowLen > acrossLen : acrossLen > flowLen;
}

/** Every shape on a rank past `r`, shifted along the flow by `d`. */
function shiftRanksAfter(s: SolveState, r: number, d: number, into: Map<NodeIx, [number, number]>): void {
  for (let t = r + 1; t < s.structure.layers.length; t++) for (const v of s.structure.layers[t]) into.set(v, along(s, d));
}

/**
 * `mergeRank` — rank r + 1 drawn on rank r's line and every later rank moved
 * up one pitch: the ranks of a tall page merged (Coffman–Graham's width
 * bound, read the other way: fewer, wider layers; Healy & Nikolov 2002). The
 * merged rank's shapes keep their place across (`keep`), or sit after or
 * before rank r's shapes (`after`, `before`), packed a node gap apart.
 */
export const mergeRank: MoveGenerator = {
  kind: 'mergeRank',
  *propose(s) {
    if (!pageLong(s, 'along')) return;
    const layers = s.structure.layers, gap = DEFAULT_SPACING.nodeGap;
    for (let r = 0; r + 1 < layers.length; r++) {
      const pitch = rankLine(s, r + 1) - rankLine(s, r);
      const [lo, hi] = acrossExtent(s, layers[r]);
      const next = [...layers[r + 1]].sort((a, b) => centres(s, a).across - centres(s, b).across);
      const width = next.reduce((a, v) => a + sizeAcross(s, v), 0) + gap * (next.length - 1);
      for (const [name, start] of [['keep', null], ['after', hi + gap], ['before', lo - gap - width]] as const) {
        const shifts = new Map<NodeIx, [number, number]>();
        shiftRanksAfter(s, r + 1, -pitch, shifts);
        let at = start ?? 0;
        for (const v of next) {
          const c = centres(s, v);
          const dx = start === null ? 0 : at + sizeAcross(s, v) / 2 - c.across;
          at += sizeAcross(s, v) + gap;
          shifts.set(v, add(along(s, rankLine(s, r) - c.along), across(s, dx)));
        }
        const m = shiftMove(s, 'mergeRank', `${r}+${r + 1}:${name}`, shifts);
        if (m) yield m;
      }
    }
  },
};

/**
 * `splitRank` — a wide rank (four shapes or more) laid on two lines: a new
 * rank line after it, every later rank moved down one pitch, and the rank's
 * shapes either staggered (every second one on the new line, both lines
 * packed into half the width) or halved (its far half on the new line, under
 * the near half). Width-bounded layering (Coffman & Graham 1972; Healy &
 * Nikolov 2002) as a judged move on a wide page.
 */
export const splitRank: MoveGenerator = {
  kind: 'splitRank',
  *propose(s) {
    if (!pageLong(s, 'across')) return;
    const layers = s.structure.layers, gap = DEFAULT_SPACING.nodeGap, sign = flowSign(s);
    for (let r = 0; r < layers.length; r++) {
      const row = [...layers[r]].sort((a, b) => centres(s, a).across - centres(s, b).across);
      if (row.length < 4) continue;
      const pitch = sign * (Math.max(...row.map((v) => sizeAlong(s, v))) + DEFAULT_SPACING.rankGap);
      const step = Math.max(...row.map((v) => sizeAcross(s, v))) + gap;
      const [lo, hi] = acrossExtent(s, row);
      const mid = (lo + hi) / 2, line = rankLine(s, r);
      const half = Math.ceil(row.length / 2);
      // stagger: position k on line k % 2, half a step apart; halve: the far half under the near half
      const plans: [string, (k: number) => [number, number]][] = [
        ['stagger', (k) => [k % 2, mid + (k - (row.length - 1) / 2) * step / 2]],
        ['halve', (k) => [k < half ? 0 : 1, mid + ((k % half) - (half - 1) / 2) * step]],
      ];
      for (const [name, at] of plans) {
        const shifts = new Map<NodeIx, [number, number]>();
        shiftRanksAfter(s, r, pitch, shifts);
        row.forEach((v, k) => {
          const [lane, c] = at(k), cv = centres(s, v);
          shifts.set(v, add(along(s, line + lane * pitch - cv.along), across(s, c - cv.across)));
        });
        const m = shiftMove(s, 'splitRank', `${r}:${name}`, shifts);
        if (m) yield m;
      }
    }
  },
};

// ─────────────────────────────────────────── orientDecision (PR 8.4)

/** The outcomes of a decision that move as blocks: targets it alone reaches, in its container, each with its branch. */
function outcomeBlocks(s: SolveState, decision: string): { t: NodeIx; tree: NodeIx[]; edge: string }[] | null {
  const g = s.graph, d = ix(s, decision), dg = s.analysis.decisions.find((x) => x.decision === decision);
  if (!dg || g.nodes[d].container) return null;
  const out: { t: NodeIx; tree: NodeIx[]; edge: string }[] = [];
  const seen = new Set<NodeIx>();
  for (const b of dg.branches) {
    const t = ix(s, b.to);
    if (t === d || seen.has(t) || g.nodes[t].container || g.nodes[t].parent !== g.nodes[d].parent) continue;
    if (s.analysis.idom.get(b.to) !== decision) continue;
    const tree = subtreeOf(s, t, d);
    if (!tree.length || tree.length > 2 * BLOCK_MAX || tree.includes(d)) continue;
    seen.add(t);
    out.push({ t, tree, edge: b.edge });
  }
  for (let i = 0; i < out.length; i++) for (let j = i + 1; j < out.length; j++) if (out[i].tree.some((v) => out[j].tree.includes(v))) return null;
  return out;
}

/**
 * `orientDecision` — all of a two- or three-way decision's outcomes (each
 * with its branch) re-oriented together: `below` (side by side on the next
 * rank, centred under the decision), `row` (either side of it on its rank,
 * a third outcome below on its axis) or `beside:k` (outcome k below on the
 * axis, the others beside). `moveBranch` moves one branch at a time; the
 * orientations are the decision conventions of M22/M23 (outcomes below,
 * beside, or in a row) as one judged move. Kieffer et al. 2016 (HOLA: side
 * branches beside the main path); the orientations are standard flowchart
 * practice, the geometry ours.
 */
export const orientDecision: MoveGenerator = {
  kind: 'orientDecision',
  *propose(s) {
    const gap = DEFAULT_SPACING.rankGap, side = DEFAULT_SPACING.nodeGap, sign = flowSign(s);
    for (const dg of s.analysis.decisions) {
      const outs = outcomeBlocks(s, dg.decision)?.filter((o) => o.tree.length <= BLOCK_MAX);
      if (!outs || outs.length < 2 || outs.length > 3) continue;
      const d = ix(s, dg.decision), dc = centres(s, d);
      outs.sort((a, b) => centres(s, a.t).across - centres(s, b.t).across || a.t - b.t);
      const belowAlong = (t: NodeIx): number => dc.along + sign * (sizeAlong(s, d) / 2 + gap + sizeAlong(s, t) / 2);
      const besideAcross = (t: NodeIx, dir: number): number => dc.across + dir * (sizeAcross(s, d) / 2 + side + sizeAcross(s, t) / 2);
      const plans: [string, Map<NodeIx, [number, number]>][] = [];
      {
        // below: side by side on the next rank, centred under the decision
        const width = outs.reduce((a, o) => a + sizeAcross(s, o.t), 0) + side * (outs.length - 1);
        let at = dc.across - width / 2;
        const target = new Map<NodeIx, [number, number]>();
        for (const o of outs) { target.set(o.t, [belowAlong(o.t), at + sizeAcross(s, o.t) / 2]); at += sizeAcross(s, o.t) + side; }
        plans.push(['below', target]);
      }
      {
        // row: the outer two beside, a middle one below
        const target = new Map<NodeIx, [number, number]>();
        const first = outs[0], last = outs[outs.length - 1];
        target.set(first.t, [dc.along, besideAcross(first.t, -1)]);
        target.set(last.t, [dc.along, besideAcross(last.t, 1)]);
        if (outs.length === 3) target.set(outs[1].t, [belowAlong(outs[1].t), dc.across]);
        plans.push(['row', target]);
      }
      // beside k: outcome k below on the axis, the others beside
      for (let k = 0; k < outs.length; k++) {
        const target = new Map<NodeIx, [number, number]>();
        target.set(outs[k].t, [belowAlong(outs[k].t), dc.across]);
        const rest = outs.filter((_, i) => i !== k);
        if (rest.length === 1) target.set(rest[0].t, [dc.along, besideAcross(rest[0].t, k === 0 ? 1 : -1)]);
        else { target.set(rest[0].t, [dc.along, besideAcross(rest[0].t, -1)]); target.set(rest[1].t, [dc.along, besideAcross(rest[1].t, 1)]); }
        plans.push([`beside${k}`, target]);
      }
      for (const [name, target] of plans) {
        const shifts = new Map<NodeIx, [number, number]>();
        for (const o of outs) {
          const [ta, tc] = target.get(o.t)!, c = centres(s, o.t);
          for (const v of o.tree) shifts.set(v, add(along(s, ta - c.along), across(s, tc - c.across)));
        }
        const m = shiftMove(s, 'orientDecision', `${d}:${name}`, shifts);
        if (m) yield m;
      }
    }
  },
};

// ─────────────────────────────────────────── chooseSpine (PR 8.5)

/**
 * The reading polarity of a decision's outcome: +1 success (yes, pass, ok,
 * …), −1 failure (no, fail, error, retry, …), 0 neither — the reader's own
 * style key first (`pass` / `fail` / `retry`, as the import derives it from
 * the label), then the label's words. Ours: the vocabulary of the review
 * set's decisions.
 */
export function polarity(label: string | null, styleKey: string | null): number {
  if (styleKey === 'pass') return 1;
  if (styleKey === 'fail' || styleKey === 'retry') return -1;
  const w = (label ?? '').trim().toLowerCase();
  if (/^(yes|y|pass(ed)?|ok|true|success(ful)?|valid|approved?|found|available|done|accept(ed)?|complete(d)?|healthy|green)$/.test(w)) return 1;
  if (/^(no|n|fail(ed|ure)?|false|error|invalid|reject(ed)?|denied|missing|timeout|retry|not found|unhealthy|red)$/.test(w)) return -1;
  return 0;
}

/** The longest forward path from `v` (returns and self-loops aside), ties to the lower source order: shapes and edges. */
function longestFrom(s: SolveState, v: NodeIx): { nodes: string[]; edges: string[] } {
  const g = s.graph, returns = new Set(structureOfGraph(s).roles.returns);
  const out: { to: NodeIx; edge: string }[][] = g.nodes.map(() => []);
  for (const e of g.edges) if (!e.selfLoop && !returns.has(e.id)) out[ix(s, e.from)].push({ to: ix(s, e.to), edge: e.id });
  const len = new Map<NodeIx, number>(), next = new Map<NodeIx, { to: NodeIx; edge: string }>();
  const onStack = new Set<NodeIx>();
  const visit = (u: NodeIx): number => {
    const k = len.get(u);
    if (k !== undefined) return k;
    if (onStack.has(u)) return 0;   // a cycle the returns did not break: stop there
    onStack.add(u);
    let best = 0;
    for (const a of out[u]) { const l = 1 + visit(a.to); if (l > best) { best = l; next.set(u, a); } }
    onStack.delete(u);
    len.set(u, best);
    return best;
  };
  visit(v);
  const nodes = [g.nodes[v].id], edges: string[] = [];
  const seen = new Set([v]);
  for (let u = v; next.has(u);) { const a = next.get(u)!; if (seen.has(a.to)) break; seen.add(a.to); edges.push(a.edge); nodes.push(g.nodes[a.to].id); u = a.to; }
  return { nodes, edges };
}

/** A `chooseSpine` generator; `polar`: only toward an outcome of better reading polarity (A0 §10's 2.2b). */
function chooseSpineGen(polar: boolean): MoveGenerator {
  return {
    kind: 'chooseSpine',
    *propose(s) {
      const g = s.graph;
      const { spine } = structureOfGraph(s);
      const edgeOf = (e: string): { label: string | null; styleKey: string | null } => g.edges[g.edgeIndex.get(e)!];
      for (let i = 0; i + 1 < spine.nodes.length; i++) {
        const dId = spine.nodes[i];
        const outs = outcomeBlocks(s, dId);
        if (!outs) continue;
        const a = ix(s, spine.nodes[i + 1]);
        const A = outs.find((o) => o.t === a);
        if (!A) continue;
        const pa = polarity(edgeOf(A.edge).label, edgeOf(A.edge).styleKey);
        for (const B of outs) {
          if (B === A) continue;
          if (polar && !(polarity(edgeOf(B.edge).label, edgeOf(B.edge).styleKey) > pa)) continue;
          const ca = centres(s, a), cb = centres(s, B.t);
          const tail = longestFrom(s, B.t);
          // the two branches exchange places whole, or (when their shapes differ too much for that to
          // keep the spacing) only the two outcomes exchange places
          for (const [how, ta, tb] of [['trees', A.tree, B.tree], ['roots', [a], [B.t]]] as const) {
          const shifts = new Map<NodeIx, [number, number]>();
          for (const v of ta) shifts.set(v, add(along(s, cb.along - ca.along), across(s, cb.across - ca.across)));
          for (const v of tb) shifts.set(v, add(along(s, ca.along - cb.along), across(s, ca.across - cb.across)));
          const base = shiftMove(s, 'chooseSpine', `${ix(s, dId)}>${B.t}:${how}${polar ? ':polar' : ''}`, shifts);
          if (!base) continue;
          const chosen: Spine = {
            nodes: [...spine.nodes.slice(0, i + 1), ...tail.nodes], edges: [...spine.edges.slice(0, i), B.edge, ...tail.edges],
            length: i + 1 + tail.edges.length, components: spine.components,
          };
          yield {
            ...base,
            apply: (st: SolveState) => {
              const undo = base.apply(st);
              const was = setSpineChoice(st, chosen);
              return () => { undo(); setSpineChoice(st, was); };
            },
          };
          }
        }
      }
    },
  };
}
/**
 * `chooseSpine` — at a decision on the spine, another outcome made the main
 * path: its branch and the spine's own continuation exchange places (the new
 * main path where the old one ran), and the state's spine becomes the path
 * through it (the spine term and `straightenSpine` then keep *that*
 * straight). `chooseSpinePolar` proposes it only toward an outcome of better
 * reading polarity (success over failure — A0 §10's proposed 2.2b, as a cue
 * for candidate generation, not an objective term). HOLA (Kieffer et al.
 * 2016) keeps one main path straight; which path is ours to judge.
 */
export const chooseSpine: MoveGenerator = chooseSpineGen(false);
export const chooseSpinePolar: MoveGenerator = chooseSpineGen(true);

// ─────────────────────────────────────────── moveRegion (PR 8.6)

/**
 * `moveRegion` — a region (a shape with the branch it dominates) re-hung
 * from another of its predecessors: below that predecessor on its axis, or
 * beside it on its rank (either side). `moveBranch` moves a decision's own
 * branches about it; this one moves any region about any shape that feeds
 * it (a merge's region beside the parent it reads with). Dominator regions:
 * Cooper, Harvey, Kennedy 2001; side branches beside the main path: HOLA.
 */
export const moveRegion: MoveGenerator = {
  kind: 'moveRegion',
  *propose(s) {
    const g = s.graph, gap = DEFAULT_SPACING.rankGap, side = DEFAULT_SPACING.nodeGap, sign = flowSign(s);
    for (const v of g.nodes) {
      const t = v.index;
      if (v.container || v.locked || s.structure.rank[t] < 0) continue;
      const preds = [...new Set(forwardNeighbours(s, t).preds)].filter((p) => !g.nodes[p].container && g.nodes[p].parent === v.parent);
      if (!preds.length) continue;
      const idom = s.analysis.idom.get(v.id);
      const tree = subtreeOf(s, t, t);
      if (!tree.length || tree.length > BLOCK_MAX) continue;
      const tc = centres(s, t);
      for (const p of preds.slice(0, 4)) {
        if (tree.includes(p)) continue;
        // a decision's own branch is `moveBranch`'s
        if (preds.length === 1 && g.nodes[p].role === 'decision' && idom === g.nodes[p].id) continue;
        const pc = centres(s, p);
        const below = add(along(s, pc.along + sign * (sizeAlong(s, p) / 2 + gap + sizeAlong(s, t) / 2) - tc.along), across(s, pc.across - tc.across));
        const besideAt = (dir: number): [number, number] => add(along(s, pc.along - tc.along), across(s, pc.across + dir * (sizeAcross(s, p) / 2 + side + sizeAcross(s, t) / 2) - tc.across));
        // the region keeps its relation to p: a flat connector stays flat (beside), a forward one
        // forward (below) — measured: a report put beside its manager reads as a peer (x-org-td-1)
        const flat = s.structure.rank[t] === s.structure.rank[p];
        const plans = flat ? [['right', besideAt(1)], ['left', besideAt(-1)]] as const : [['below', below]] as const;
        for (const [name, dlt] of plans) {
          const m = shiftMove(s, 'moveRegion', `${t}@${p}:${name}`, block(tree, dlt));
          if (m) yield m;
        }
      }
    }
  },
};

// ─────────────────────────────────────────── moveSection (PR 8.7)

/** A box's extent along and across the flow. */
function boxExtents(s: SolveState, v: NodeIx): { a0: number; a1: number; c0: number; c1: number } {
  const p = s.placement, vertical = s.graph.direction === 'down' || s.graph.direction === 'up';
  return vertical
    ? { a0: p.y[v], a1: p.y[v] + p.h[v], c0: p.x[v], c1: p.x[v] + p.w[v] }
    : { a0: p.x[v], a1: p.x[v] + p.w[v], c0: p.y[v], c1: p.y[v] + p.h[v] };
}

/**
 * `moveSection` — two sibling sections (frames with their contents),
 * neighbours in a row across the flow or in a column along it, exchange
 * places, the pair's outer extent kept: the order of sections in the macro
 * arrangement as a judged move (a framed chart's crossings are between its
 * sections). Section order is layer ordering one level up (Sugiyama et al.
 * 1981 on the section graph, as `layout/macro.ts` lays it out), here judged
 * on the routed drawing.
 */
export const moveSection: MoveGenerator = {
  kind: 'moveSection',
  *propose(s) {
    const g = s.graph;
    const byParent = new Map<string, NodeIx[]>();
    for (const v of g.nodes) if (v.container && !v.locked) (byParent.get(v.parent ?? '') ?? byParent.set(v.parent ?? '', []).get(v.parent ?? '')!).push(v.index);
    const overlap = (lo0: number, hi0: number, lo1: number, hi1: number): number => Math.min(hi0, hi1) - Math.max(lo0, lo1);
    for (const sibs of byParent.values()) {
      if (sibs.length < 2) continue;
      const ext = new Map(sibs.map((v) => [v, boxExtents(s, v)]));
      for (const A of sibs) for (const B of sibs) {
        if (A === B) continue;
        const a = ext.get(A)!, b = ext.get(B)!;
        // a row: a shared band along the flow, A before B across it, no section of the row between them
        if (overlap(a.a0, a.a1, b.a0, b.a1) >= 0.5 * Math.min(a.a1 - a.a0, b.a1 - b.a0) && a.c1 <= b.c0
          && !sibs.some((c) => c !== A && c !== B && ext.get(c)!.c0 >= a.c1 && ext.get(c)!.c1 <= b.c0 && overlap(a.a0, a.a1, ext.get(c)!.a0, ext.get(c)!.a1) > 0)) {
          const m = shiftMove(s, 'moveSection', `${A}~${B}:across`, new Map<NodeIx, [number, number]>([[A, across(s, b.c1 - a.c1)], [B, across(s, a.c0 - b.c0)]]));
          if (m) yield m;
        }
        // a column: a shared band across the flow, A before B along it
        if (overlap(a.c0, a.c1, b.c0, b.c1) >= 0.5 * Math.min(a.c1 - a.c0, b.c1 - b.c0) && a.a1 <= b.a0
          && !sibs.some((c) => c !== A && c !== B && ext.get(c)!.a0 >= a.a1 && ext.get(c)!.a1 <= b.a0 && overlap(a.c0, a.c1, ext.get(c)!.c0, ext.get(c)!.c1) > 0)) {
          const m = shiftMove(s, 'moveSection', `${A}~${B}:along`, new Map<NodeIx, [number, number]>([[A, along(s, b.a1 - a.a1)], [B, along(s, a.a0 - b.a0)]]));
          if (m) yield m;
        }
      }
    }
  },
};

/** The structural families, by name (A0 §10, PR 8.1–8.7), for tools; the optimizer's list is `SEARCH_ORDER`. */
export const STRUCTURAL: Readonly<Record<string, MoveGenerator>> = {
  changeRank, swapBlocks, splitRank, mergeRank, orientDecision, chooseSpine, chooseSpinePolar, moveRegion, moveSection,
};

export type { Move };
