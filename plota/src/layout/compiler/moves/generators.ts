/**
 * The composition move families (A0 PR 6.3–6.7), generated from the graph's
 * structure — the spine (`ir/spine.ts`), the structural roles (`ir/roles.ts`:
 * hubs, returns) and the decisions and dominators (`ir/analyze.ts`) — never
 * from one chart. Every move is a set of whole-shape translations
 * (`translateEach`), proposed only within the spacing rule (`keepsSpacing`:
 * never closer to a sibling than the layout's own gaps, never out of a
 * container), so every move is exactly reversible and feasible by
 * construction; the routed objective decides whether one is kept (P9).
 *
 *  - `moveBranch` — a decision's branch (the branch target with the shapes it
 *    dominates in its container: its subtree) put *below* the decision on its
 *    axis, *beside* it on its rank, or on the *opposite side* (mirrored about
 *    the decision's axis). HOLA's "side branches beside the main path"
 *    (Kieffer et al. 2016); dominator subtrees: Cooper, Harvey, Kennedy 2001.
 *  - `moveHub` — a hub moved across the flow toward the centroid of its
 *    neighbours (the mean, and halfway there): fan centring, as Brandes & Köpf
 *    2001 balance a block over its neighbours, here after the fact.
 *  - `straightenSpine` — consecutive spine shapes put on one axis across the
 *    flow: a spine shape (with its subtree) onto its spine predecessor's axis,
 *    or a whole run of the spine onto its median axis (HOLA: the main path
 *    straight; P5).
 *  - `createReturnLane` — a corridor opened for a return edge: every shape
 *    beyond the return's span on one side, across the flow, shifted out by
 *    `RETURN_LANE` px so the router has a free channel beside the span
 *    (P4 "the return goes up the side"; a corridor allocation in the sense
 *    of Wybrow, Marriott, Stuckey 2009).
 *  - `foldSpine` — a 2D fold of a long chart: every shape past a cut rank
 *    moved to a new column beside the head, continuing in the declared
 *    direction from the top (Rüegg, Ehlers, Spönemann, von Hanxleden,
 *    "Wrapping layered graphs", 2018); the cut is a variable (each rank
 *    boundary in the middle half of the spine), and never separates a
 *    decision from an outcome on its row (decision rows kept whole).
 *
 * Every distance is the layout's own (`DEFAULT_SPACING`, `LANE_PITCH`) or
 * read off the drawing.
 */
import { DEFAULT_SPACING } from '../../types.ts';
import { LANE_PITCH } from '../../../routing/overlap.ts';
import { spineOf, type Spine } from '../ir/spine.ts';
import { structuralRoles, type StructuralRoles } from '../ir/roles.ts';
import type { MoveKind, NodeIx, SolveState } from '../state/types.ts';
import { across, along, centres, expand, keepsSpacing, translateEach } from './primitives.ts';
import { aspectTerm } from './objective.ts';
import type { Move, MoveGenerator } from './types.ts';

export const HALF = 0.5;
/** The widest rank a chart may have for `foldSpine` to propose (ours: a decision and two outcomes). */
export const FOLD_WIDTH = 3;
/** Extra room a return lane opens: two lanes (ours: one for the return, one to keep it off its neighbours). */
export const RETURN_LANE = 2 * LANE_PITCH;

interface Structure { spine: Spine; roles: StructuralRoles; domKids: Map<string, string[]> }
const structureMemo = new WeakMap<object, Structure>();
/**
 * The spine a state has chosen instead of the graph's own (`chooseSpine`,
 * A0 PR 8.5): state the placement does not hold, so a move that sets it
 * restores it in its undo. Roles are re-derived for a chosen spine (returns
 * are back edges of a walk that follows the spine).
 */
const spineChoice = new WeakMap<SolveState, Spine>();
const choiceMemo = new WeakMap<object, Map<string, Structure>>();
/** Set (or with null clear) the state's chosen spine; returns the previous choice. */
export function setSpineChoice(s: SolveState, spine: Spine | null): Spine | null {
  const was = spineChoice.get(s) ?? null;
  if (spine) spineChoice.set(s, spine); else spineChoice.delete(s);
  return was;
}
/** The spine and roles of the state's graph, computed once per graph (and once per chosen spine). */
export function structureOfGraph(s: SolveState): Structure {
  let st = structureMemo.get(s.graph);
  if (!st) {
    const spine = spineOf(s.graph, s.analysis);
    const domKids = new Map<string, string[]>();
    for (const v of s.graph.nodes) {
      const d = s.analysis.idom.get(v.id);
      if (d) (domKids.get(d) ?? domKids.set(d, []).get(d)!).push(v.id);
    }
    st = { spine, roles: structuralRoles(s.graph, s.analysis, spine), domKids };
    structureMemo.set(s.graph, st);
  }
  const chosen = spineChoice.get(s);
  if (!chosen) return st;
  const memo = choiceMemo.get(s.graph) ?? choiceMemo.set(s.graph, new Map()).get(s.graph)!;
  const key = chosen.nodes.join('\u0000');
  let alt = memo.get(key);
  if (!alt) { alt = { spine: chosen, roles: structuralRoles(s.graph, s.analysis, chosen), domKids: st.domKids }; memo.set(key, alt); }
  return alt;
}

/**
 * Is a connector at one of these shapes in trouble the search can see — a
 * crossing (or hop), a shared or doubled track, two bends or more? The
 * filter a move must pass before it is measured (P9: a proxy may filter,
 * only the routed drawing decides): a move among connectors that are all
 * straight and clear can only add what the review counts. Ours (A0 §10,
 * PR 6.1): on the review set it skipped most measurements and no move the
 * unfiltered search kept.
 */
export function troubled(s: SolveState, nodes: Iterable<NodeIx>): boolean {
  const g = s.graph, ids = new Set<string>();
  for (const v of nodes) ids.add(g.nodes[v].id);
  for (const e of g.edges) {
    if (!ids.has(e.from) && !ids.has(e.to)) continue;
    // a decision's connector bent once already leaves it off a vertex or turns at its outcome (D11)
    const atDecision = g.nodes[g.nodeIndex.get(e.from)!].role === 'decision' || g.nodes[g.nodeIndex.get(e.to)!].role === 'decision';
    if ((s.routing.routes.get(e.index)?.length ?? 0) >= (atDecision ? BENT - 1 : BENT)) return true;
    if (s.routing.crossings.crossedBy(e.id) || s.routing.overlaps.conflictsOf(e.id)) return true;
  }
  return false;
}

/**
 * How much trouble the connectors at these shapes carry, in the review's
 * weights: crossings and hops 4, shared or doubled tracks 5, a bend past the
 * second 0.25. The search measures the moves that touch the most trouble
 * first (an ordering proxy only — P9: it never decides).
 */
export function troubleOf(s: SolveState, nodes: Iterable<NodeIx>): number {
  const g = s.graph, ids = new Set<string>();
  for (const v of nodes) ids.add(g.nodes[v].id);
  let t = 0;
  for (const e of g.edges) {
    if (!ids.has(e.from) && !ids.has(e.to)) continue;
    t += 4 * s.routing.crossings.crossedBy(e.id) + 5 * s.routing.overlaps.conflictsOf(e.id)
      + 0.25 * Math.max(0, (s.routing.routes.get(e.index)?.length ?? 2) - 4);
  }
  return t;
}

let filterOn = true;
export let BENT = 4;
export function setBent(n: number): void { BENT = n; }
/** Switch the trouble filter (tools measure without it); returns the previous setting. */
export function setTroubleFilter(on: boolean): boolean { const was = filterOn; filterOn = on; return was; }
/** Is the trouble filter on (families that gate themselves on the page read it, as `foldSpine` does)? */
export const troubleFilterOn = (): boolean => filterOn;

/** Moves that pay for the page, not for a connector: proposed whether or not their connectors are in trouble (each gates itself on the aspect band). */
const PAGE_MOVES = new Set<MoveKind>(['foldSpine', 'splitRank', 'mergeRank']);

/** A move made of fixed shifts, proposed only when it moves something, keeps the spacing rule and touches trouble. */
export function shiftMove(s: SolveState, kind: MoveKind, key: string, shifts: Map<NodeIx, [number, number]>): Move | null {
  // whole pixels, as the import places shapes; a shift that rounds to nothing is no move
  for (const [v, d] of shifts) {
    const r: [number, number] = [Math.round(d[0]), Math.round(d[1])];
    if (!r[0] && !r[1]) shifts.delete(v); else shifts.set(v, r);
  }
  if (!shifts.size) return null;
  if (filterOn && !PAGE_MOVES.has(kind) && !troubled(s, expand(s, shifts).keys())) return null;
  if (!keepsSpacing(s, shifts)) return null;
  const nodes = [...shifts.keys()].sort((a, b) => a - b);
  return { kind, key: `${kind}:${key}`, scope: { nodes, edges: [], phase: 'placement' }, apply: (st) => translateEach(st, shifts) };
}

export const ix = (s: SolveState, id: string): NodeIx => s.graph.nodeIndex.get(id)!;
export const sizeAcross = (s: SolveState, v: NodeIx): number => (s.graph.direction === 'down' || s.graph.direction === 'up' ? s.placement.w[v] : s.placement.h[v]);
export const sizeAlong = (s: SolveState, v: NodeIx): number => (s.graph.direction === 'down' || s.graph.direction === 'up' ? s.placement.h[v] : s.placement.w[v]);
/** +1 when the flow runs toward larger coordinates. */
export const flowSign = (s: SolveState): number => (s.graph.direction === 'up' || s.graph.direction === 'left' ? -1 : 1);
export const add = (a: [number, number], b: [number, number]): [number, number] => [a[0] + b[0], a[1] + b[1]];

/** `t` and the shapes it dominates, in its container (its branch's subtree), in index order. */
export function subtreeOf(s: SolveState, t: NodeIx, _stop: NodeIx): NodeIx[] {
  const g = s.graph, kids = structureOfGraph(s).domKids;
  const parent = g.nodes[t].parent;
  const out: NodeIx[] = [];
  const st = [g.nodes[t].id], seen = new Set(st);
  while (st.length) {
    const id = st.pop()!;
    const v = g.nodeIndex.get(id)!;
    if (!g.nodes[v].container && g.nodes[v].parent === parent) out.push(v);
    for (const k of kids.get(id) ?? []) if (!seen.has(k)) { seen.add(k); st.push(k); }
    if (out.length > 64) break;
  }
  return out.sort((a, b) => a - b);
}

/** The same shift for every shape of a block. */
export const block = (vs: readonly NodeIx[], d: [number, number]): Map<NodeIx, [number, number]> => new Map(vs.map((v) => [v, d]));

// ─────────────────────────────────────────── moveBranch (PR 6.3)

export const moveBranch: MoveGenerator = {
  kind: 'moveBranch',
  *propose(s) {
    const g = s.graph, gap = DEFAULT_SPACING.rankGap, side = DEFAULT_SPACING.nodeGap, sign = flowSign(s);
    for (const dg of s.analysis.decisions) {
      const d = ix(s, dg.decision);
      if (g.nodes[d].container) continue;
      const dc = centres(s, d);
      for (const b of [...new Set(dg.branches.map((x) => x.to))]) {
        const t = ix(s, b);
        if (t === d || g.nodes[t].container || g.nodes[t].parent !== g.nodes[d].parent) continue;
        if (s.analysis.idom.get(b) !== dg.decision) continue;     // a branch only it reaches
        const tree = subtreeOf(s, t, d);
        if (!tree.length || tree.length > 12) continue;
        const tc = centres(s, t);
        // below: on the decision's axis, the rank after it
        const below = add(along(s, dc.along + sign * (sizeAlong(s, d) / 2 + gap + sizeAlong(s, t) / 2) - tc.along), across(s, dc.across - tc.across));
        // beside: on its rank, on the side it leans to
        const lean = tc.across >= dc.across ? 1 : -1;
        const besideAt = (dir: number): [number, number] => add(along(s, dc.along - tc.along), across(s, dc.across + dir * (sizeAcross(s, d) / 2 + side + sizeAcross(s, t) / 2) - tc.across));
        // opposite: mirrored about the decision's axis
        const opposite = across(s, 2 * dc.across - 2 * tc.across);
        for (const [name, dlt] of [['below', below], ['beside', besideAt(lean)], ['besideOther', besideAt(-lean)], ['opposite', opposite]] as const) {
          const m = shiftMove(s, 'moveBranch', `${d}>${t}:${name}`, block(tree, dlt as [number, number]));
          if (m) yield m;
        }
      }
    }
  },
};

// ─────────────────────────────────────────── moveHub (PR 6.4)

export const moveHub: MoveGenerator = {
  kind: 'moveHub',
  *propose(s) {
    const g = s.graph;
    const { roles } = structureOfGraph(s);
    for (const hid of roles.hubs) {
      const h = ix(s, hid);
      if (g.nodes[h].container) continue;
      const nb = new Set<NodeIx>();
      for (const e of g.edges) {
        if (e.selfLoop) continue;
        if (e.from === hid) nb.add(ix(s, e.to)); else if (e.to === hid) nb.add(ix(s, e.from));
      }
      const ps = [...nb].filter((v) => !g.nodes[v].container);
      if (ps.length < 2) continue;
      const mean = ps.reduce((a, v) => a + centres(s, v).across, 0) / ps.length;
      const now = centres(s, h).across;
      for (const [name, t] of [['centroid', mean], ['half', (mean + now) / 2]] as const) {
        if (Math.abs(t - now) <= HALF) continue;
        const m = shiftMove(s, 'moveHub', `${h}:${name}`, block([h], across(s, t - now)));
        if (m) yield m;
      }
    }
  },
};

// ─────────────────────────────────────────── straightenSpine (PR 6.5)

export const straightenSpine: MoveGenerator = {
  kind: 'straightenSpine',
  *propose(s) {
    const g = s.graph, rank = s.structure.rank;
    const { spine } = structureOfGraph(s);
    const vs = spine.nodes.map((id) => ix(s, id));
    // each spine shape (with its subtree) onto its predecessor's axis, and the predecessor onto it
    for (let i = 1; i < vs.length; i++) {
      const a = vs[i - 1], b = vs[i];
      if (g.nodes[a].container || g.nodes[b].container || g.nodes[a].parent !== g.nodes[b].parent) continue;
      if (rank[a] < 0 || rank[b] < 0 || rank[b] === rank[a]) continue;
      const ca = centres(s, a).across, cb = centres(s, b).across;
      if (Math.abs(ca - cb) <= HALF) continue;
      const m1 = shiftMove(s, 'straightenSpine', `${b}:to-prev`, block([b], across(s, ca - cb)));
      if (m1) yield m1;
      const tree = subtreeOf(s, b, a);
      if (tree.length > 1 && tree.length <= 12) {
        const m2 = shiftMove(s, 'straightenSpine', `${b}:tree-to-prev`, block(tree, across(s, ca - cb)));
        if (m2) yield m2;
      }
      const m3 = shiftMove(s, 'straightenSpine', `${a}:to-next`, block([a], across(s, cb - ca)));
      if (m3) yield m3;
    }
    // runs of the spine within one container onto their median axis
    let start = 0;
    for (let i = 1; i <= vs.length; i++) {
      if (i < vs.length && g.nodes[vs[i]].parent === g.nodes[vs[start]].parent && !g.nodes[vs[i]].container) continue;
      const run = vs.slice(start, i).filter((v) => !g.nodes[v].container);
      start = i;
      if (run.length < 3) continue;
      const cs = run.map((v) => centres(s, v).across);
      if (Math.max(...cs) - Math.min(...cs) <= HALF) continue;
      const med = [...cs].sort((x, y) => x - y)[(cs.length - 1) >> 1];
      const m = shiftMove(s, 'straightenSpine', `run${run[0]}:median`, new Map(run.map((v, k) => [v, across(s, med - cs[k])])));
      if (m) yield m;
    }
  },
};

// ─────────────────────────────────────────── createReturnLane (PR 6.6)

export const createReturnLane: MoveGenerator = {
  kind: 'createReturnLane',
  *propose(s) {
    const g = s.graph;
    const { roles } = structureOfGraph(s);
    const lo = (v: NodeIx): number => centres(s, v).across - sizeAcross(s, v) / 2;
    const hi = (v: NodeIx): number => centres(s, v).across + sizeAcross(s, v) / 2;
    for (const eid of roles.returns) {
      const e = g.edges[g.edgeIndex.get(eid)!];
      const u = ix(s, e.from), v = ix(s, e.to);
      if (g.nodes[u].container || g.nodes[v].container || g.nodes[u].parent !== g.nodes[v].parent) continue;
      const parent = g.nodes[u].parent;
      const a0 = Math.min(centres(s, u).along, centres(s, v).along), a1 = Math.max(centres(s, u).along, centres(s, v).along);
      // the span: shapes of the container whose centre lies between the two ends along the flow
      const span = g.nodes.filter((x) => !x.container && x.parent === parent && centres(s, x.index).along >= a0 - HALF && centres(s, x.index).along <= a1 + HALF).map((x) => x.index);
      if (span.length < 2) continue;
      const left = Math.min(...span.map(lo)), right = Math.max(...span.map(hi));
      for (const [name, dir] of [['after', 1], ['before', -1]] as const) {
        // every sibling (or frame) beyond the span on that side moves out by a lane
        const beyond = g.nodes.filter((x) => x.parent === parent && !span.includes(x.index)
          && (dir > 0 ? (flowAcrossLo(s, x.index) >= right - HALF) : (flowAcrossHi(s, x.index) <= left + HALF))).map((x) => x.index);
        if (!beyond.length) continue;
        const m = shiftMove(s, 'createReturnLane', `${e.index}:${name}`, block(beyond, across(s, dir * RETURN_LANE)));
        if (m) yield m;
      }
    }
  },
};
/** Box edges across the flow (containers included, which `centres` reads by their box). */
function flowAcrossLo(s: SolveState, v: NodeIx): number { return s.graph.direction === 'down' || s.graph.direction === 'up' ? s.placement.x[v] : s.placement.y[v]; }
function flowAcrossHi(s: SolveState, v: NodeIx): number { return flowAcrossLo(s, v) + sizeAcross(s, v); }

// ─────────────────────────────────────────── foldSpine (PR 6.7)

export const foldSpine: MoveGenerator = {
  kind: 'foldSpine',
  *propose(s) {
    const g = s.graph, rank = s.structure.rank;
    // a frameless chart, every shape ranked
    if (g.nodes.some((v) => v.container || v.parent)) return;
    const leaves = g.nodes.map((v) => v.index);
    if (leaves.some((v) => rank[v] < 0)) return;
    const top = Math.max(...leaves.map((v) => rank[v]));
    if (top < 5) return;
    // a strip, not a tree: no rank wider than `FOLD_WIDTH` shapes (a fold wraps a long run; a wide
    // tree's page is its breadth, and folding one re-routes nearly all of it)
    if (s.structure.layers.some((l) => l.length > FOLD_WIDTH)) return;
    // a fold pays only for the page: proposed when the aspect is out of the review's band
    if (filterOn && !aspectTerm(s.page.aspect)) return;
    // a cut is a rank boundary: a decision row lies on one rank, so it moves whole
    const sign = flowSign(s), gap = DEFAULT_SPACING.nodeGap * 2;
    // where a set of shapes starts along the flow
    const startOf = (vs: NodeIx[]): number => (sign > 0
      ? Math.min(...vs.map((v) => centres(s, v).along - sizeAlong(s, v) / 2))
      : Math.max(...vs.map((v) => centres(s, v).along + sizeAlong(s, v) / 2)));
    for (let cut = Math.ceil(top / 4); cut <= Math.floor((3 * top) / 4); cut++) {
      const head = leaves.filter((v) => rank[v] <= cut), tail = leaves.filter((v) => rank[v] > cut);
      if (!tail.length || !head.length) continue;
      // the tail starts where the head starts along the flow, in a new column past the head
      const right = Math.max(...head.map((v) => centres(s, v).across + sizeAcross(s, v) / 2));
      const tailLeft = Math.min(...tail.map((v) => centres(s, v).across - sizeAcross(s, v) / 2));
      const dAcross = right + gap - tailLeft;
      const dAlong = startOf(head) - startOf(tail);
      const m = shiftMove(s, 'foldSpine', `rank${cut}`, block(tail, add(along(s, dAlong), across(s, dAcross))));
      if (m) yield m;
    }
    // the snake: every `k` consecutive ranks laid across the flow as one row, rows advancing along it,
    // alternate rows run back (boustrophedon) — so no connector runs against the declared direction
    const { spine } = structureOfGraph(s);
    const anchor = new Map<number, NodeIx>();
    for (const id of spine.nodes) { const v = g.nodeIndex.get(id)!; if (!anchor.has(rank[v])) anchor.set(rank[v], v); }
    for (const v of leaves) if (!anchor.has(rank[v])) anchor.set(rank[v], v);
    const alongPitch = Math.max(...leaves.map((v) => sizeAlong(s, v))) + DEFAULT_SPACING.rankGap;
    const acrossPitch = Math.max(...leaves.map((v) => sizeAcross(s, v))) + DEFAULT_SPACING.nodeGap;
    const a0 = anchor.get(0)!, base = centres(s, a0);
    for (const k of SNAKE_ROWS) {
      if (top + 1 <= k) continue;
      const shifts = new Map<NodeIx, [number, number]>();
      for (const v of leaves) {
        const r = rank[v], an = anchor.get(r)!, ca = centres(s, an);
        const row = Math.floor(r / k), col = row % 2 ? k - 1 - (r % k) : r % k;
        const ta = base.along + sign * row * alongPitch, tc = base.across + col * acrossPitch;
        shifts.set(v, add(along(s, ta - ca.along), across(s, tc - ca.across)));
      }
      const m = shiftMove(s, 'foldSpine', `snake${k}`, shifts);
      if (m) yield m;
    }
  },
};
/** Ranks per row of the snake fold (ours: two and three — a row wider than three reads as a new chart). */
export const SNAKE_ROWS = [2, 3];

/** The families, by name, in the order experiment C measures them (A0 §10, PR 6.3–6.7). */
export const FAMILIES: Readonly<Record<string, MoveGenerator>> = { moveBranch, moveHub, straightenSpine, createReturnLane, foldSpine };

/** The families the optimizer runs, in the order the search tries them (experiment C, A0 §10). */
export const SEARCH_ORDER: readonly MoveGenerator[] = [moveBranch, moveHub, straightenSpine, createReturnLane, foldSpine];
