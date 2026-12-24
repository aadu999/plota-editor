/**
 * Rank strategies (A0 Phase 4, experiment A): integer ranks for an acyclic
 * edge set, each a drop-in for `assignRanks` in `layered.ts` (installed with
 * `setLayeredStrategy`, never by default).
 *
 * - `weightedRanks` — longest path, then each shape moved within its slack to
 *   the end its heavier side pulls toward: coordinate descent on the weighted
 *   edge length Σ w·(r(v) − r(u)), the objective network simplex solves
 *   exactly. A tie keeps today's rule (next to the earliest successor).
 * - `networkSimplexRanks` — the optimum of that objective, by network simplex
 *   (E. R. Gansner, E. Koutsofios, S. C. North, K.-P. Vo, "A technique for
 *   drawing directed graphs", IEEE TSE 19(3), 1993): a feasible tight tree,
 *   cut values, edge exchange until no cut value is negative, normalised and
 *   balanced.
 * - `minWidthRanks` — a width-bounded layering by Coffman–Graham (E. G.
 *   Coffman, R. L. Graham, "Optimal scheduling for two-processor systems",
 *   Acta Informatica 1, 1972) on the transitive reduction, at most `width`
 *   shapes a rank (P. Healy, N. S. Nikolov, "How to layer a directed acyclic
 *   graph", GD 2001, for width-bounded layering in drawing).
 *
 * Edge weights are the importance the import gives a connector (thick 2,
 * normal 1, dashed 0.5 — the spine's own, `SPINE_WEIGHT`, A0 PR 2.2), summed
 * over the connectors one layout edge stands for; an edge with none weighs 1.
 *
 * Pure and deterministic: every tie goes to the lower declaration index.
 */

export interface RankEdge { from: string; to: string; weight?: number }

const w = (e: RankEdge): number => e.weight ?? 1;

/** Successor and predecessor lists over `ids`, self-loops and unknown ends dropped, parallels merged (weights summed). */
function adjacency(ids: string[], edges: RankEdge[]): {
  index: Map<string, number>; succ: { to: number; w: number }[][]; pred: { to: number; w: number }[][];
} {
  const index = new Map(ids.map((id, i) => [id, i]));
  const succ: { to: number; w: number }[][] = ids.map(() => []);
  const pred: { to: number; w: number }[][] = ids.map(() => []);
  const at = new Map<string, { to: number; w: number }>();
  for (const e of edges) {
    const a = index.get(e.from), b = index.get(e.to);
    if (a === undefined || b === undefined || a === b) continue;
    const k = `${a} ${b}`;
    const s = at.get(k);
    if (s) {
      s.w += w(e);
      pred[b].find((p) => p.to === a)!.w += w(e);
      continue;
    }
    const arc = { to: b, w: w(e) };
    at.set(k, arc);
    succ[a].push(arc);
    pred[b].push({ to: a, w: w(e) });
  }
  return { index, succ, pred };
}

/** A topological order (Kahn), ties by declaration index. */
function topological(n: number, succ: { to: number }[][], pred: { to: number }[][]): number[] {
  const deg = pred.map((p) => p.length);
  const ready: number[] = [];
  for (let v = 0; v < n; v++) if (!deg[v]) ready.push(v);
  const out: number[] = [];
  while (ready.length) {
    // smallest index first
    let k = 0;
    for (let i = 1; i < ready.length; i++) if (ready[i] < ready[k]) k = i;
    const v = ready.splice(k, 1)[0];
    out.push(v);
    for (const s of succ[v]) if (--deg[s.to] === 0) ready.push(s.to);
  }
  // a cycle (the caller's set is meant to be acyclic): the rest in index order
  if (out.length < n) { const seen = new Set(out); for (let v = 0; v < n; v++) if (!seen.has(v)) out.push(v); }
  return out;
}

/** Longest path from the sources: each shape one rank below its latest predecessor. */
function longestPath(n: number, succ: { to: number }[][], pred: { to: number }[][]): Int32Array {
  const r = new Int32Array(n);
  for (const v of topological(n, succ, pred)) for (const p of pred[v]) r[v] = Math.max(r[v], r[p.to] + 1);
  return r;
}

const finish = (ids: string[], r: ArrayLike<number>, fixed?: Map<string, number>): Map<string, number> => {
  const rank = new Map<string, number>(ids.map((id, i) => [id, r[i]]));
  // as `assignRanks`: a rank the caller pins wins, then no rank is negative
  if (fixed?.size) for (const [id, k] of fixed) if (rank.has(id)) rank.set(id, k);
  const min = Math.min(0, ...rank.values());
  if (min < 0) for (const id of ids) rank.set(id, rank.get(id)! - min);
  return rank;
};

/**
 * Longest path, then weighted tightening: each shape with slack goes to the
 * end of it its heavier side pulls toward (in-weight above → as early as its
 * predecessors allow; out-weight above → as late as its successors allow;
 * equal → next to its earliest successor, today's rule). Repeated until
 * nothing moves; each move lowers Σ w·length or leaves it, so it ends.
 */
export function weightedRanks(ids: string[], edges: RankEdge[], fixed?: Map<string, number>): Map<string, number> {
  const n = ids.length;
  const { succ, pred } = adjacency(ids, edges);
  const r = longestPath(n, succ, pred);
  const order = [...Array(n).keys()].sort((a, b) => r[b] - r[a] || a - b);
  for (let pass = 0; pass <= n; pass++) {
    let moved = false;
    for (const v of order) {
      if (!succ[v].length && !pred[v].length) continue;
      const lo = pred[v].length ? Math.max(...pred[v].map((p) => r[p.to] + 1)) : -Infinity;
      const hi = succ[v].length ? Math.min(...succ[v].map((s) => r[s.to] - 1)) : Infinity;
      const win = pred[v].reduce((s, p) => s + p.w, 0);
      const wout = succ[v].reduce((s, p) => s + p.w, 0);
      const want = win > wout ? lo : hi;
      if (!Number.isFinite(want) || want === r[v] || want < lo || want > hi) continue;
      r[v] = want;
      moved = true;
    }
    if (!moved) break;
  }
  return finish(ids, r, fixed);
}

/**
 * Network simplex (Gansner et al. 1993, §2): minimise Σ w·(r(v) − r(u)) over
 * r(v) − r(u) ≥ 1. Per weakly connected component: initial ranks by longest
 * path, a feasible spanning tree of tight edges grown by shifting the tree
 * along its least-slack incident edge, then while a tree edge has a negative
 * cut value it leaves and the least-slack edge from its head component to its
 * tail component enters (ranks re-read off the tree). Cut values are
 * recomputed in full each exchange (O(V·E), ample for one level of a
 * diagram); the exchange count is capped as a guard against degenerate
 * cycling. Then normalised to rank 0 and balanced: a shape whose in- and
 * out-weights are equal moves to the feasible rank holding fewest shapes.
 */
export function networkSimplexRanks(ids: string[], edges: RankEdge[], fixed?: Map<string, number>): Map<string, number> {
  const n = ids.length;
  const { succ, pred } = adjacency(ids, edges);
  const r = longestPath(n, succ, pred);
  // weakly connected components, in declaration order of their first shape
  const comp = new Int32Array(n).fill(-1);
  const comps: number[][] = [];
  for (let s = 0; s < n; s++) {
    if (comp[s] >= 0) continue;
    const list = [s];
    comp[s] = comps.length;
    for (let i = 0; i < list.length; i++) {
      const v = list[i];
      for (const a of [...succ[v], ...pred[v]]) if (comp[a.to] < 0) { comp[a.to] = comps.length; list.push(a.to); }
    }
    comps.push(list.sort((a, b) => a - b));
  }
  for (const nodes of comps) if (nodes.length > 1) simplexComponent(nodes, succ, r);
  // balance (Gansner et al. §2.3): equal in/out weight → the feasible rank with fewest shapes
  const count = new Map<number, number>();
  for (let v = 0; v < n; v++) count.set(r[v], (count.get(r[v]) ?? 0) + 1);
  for (let v = 0; v < n; v++) {
    const win = pred[v].reduce((s, p) => s + p.w, 0);
    const wout = succ[v].reduce((s, p) => s + p.w, 0);
    if (win !== wout || (!pred[v].length && !succ[v].length)) continue;
    const lo = pred[v].length ? Math.max(...pred[v].map((p) => r[p.to] + 1)) : r[v];
    const hi = succ[v].length ? Math.min(...succ[v].map((s) => r[s.to] - 1)) : r[v];
    let best = r[v];
    for (let k = lo; k <= hi; k++) if ((count.get(k) ?? 0) < (count.get(best) ?? 0) - (best === r[v] ? 1 : 0)) best = k;
    if (best !== r[v]) {
      count.set(r[v], count.get(r[v])! - 1);
      count.set(best, (count.get(best) ?? 0) + 1);
      r[v] = best;
    }
  }
  return finish(ids, r, fixed);
}

/** Network simplex on one connected component, in place on `r`. */
function simplexComponent(nodes: number[], succ: { to: number; w: number }[][], r: Int32Array): void {
  const inC = new Set(nodes);
  const E: { a: number; b: number; w: number }[] = [];
  for (const a of nodes) for (const s of succ[a]) if (inC.has(s.to)) E.push({ a, b: s.to, w: s.w });
  const slack = (e: { a: number; b: number }): number => r[e.b] - r[e.a] - 1;
  // 1. a feasible tree of tight edges
  const inTree = new Set<number>([nodes[0]]);
  const tree = new Set<number>();                      // edge indices
  for (;;) {
    for (let grew = true; grew;) {
      grew = false;
      for (let i = 0; i < E.length; i++) {
        const e = E[i];
        if (inTree.has(e.a) === inTree.has(e.b) || slack(e) !== 0) continue;
        inTree.add(inTree.has(e.a) ? e.b : e.a);
        tree.add(i);
        grew = true;
      }
    }
    if (inTree.size === nodes.length) break;
    let pick = -1;
    for (let i = 0; i < E.length; i++) {
      const e = E[i];
      if (inTree.has(e.a) === inTree.has(e.b)) continue;
      if (pick < 0 || slack(e) < slack(E[pick])) pick = i;
    }
    const e = E[pick];
    const delta = inTree.has(e.a) ? slack(e) : -slack(e);
    for (const v of inTree) r[v] += delta;
  }
  // 2. exchange while a cut value is negative
  const adjT = new Map<number, number[]>(nodes.map((v) => [v, []]));
  const rebuild = (): void => {
    for (const v of nodes) adjT.get(v)!.length = 0;
    for (const i of tree) { adjT.get(E[i].a)!.push(i); adjT.get(E[i].b)!.push(i); }
  };
  const lim = new Map<number, number>(), low = new Map<number, number>(), parentEdge = new Map<number, number>();
  /** postorder numbering from the root: v's subtree is the shapes x with low(v) ≤ lim(x) ≤ lim(v) */
  const number = (): void => {
    lim.clear(); low.clear(); parentEdge.clear();
    let next = 0;
    const stack: { v: number; i: number; lo: number }[] = [{ v: nodes[0], i: 0, lo: 0 }];
    const seen = new Set([nodes[0]]);
    parentEdge.set(nodes[0], -1);
    while (stack.length) {
      const top = stack[stack.length - 1];
      if (top.i === 0) top.lo = next;
      const list = adjT.get(top.v)!;
      if (top.i < list.length) {
        const ei = list[top.i++];
        const u = E[ei].a === top.v ? E[ei].b : E[ei].a;
        if (seen.has(u)) continue;
        seen.add(u);
        parentEdge.set(u, ei);
        stack.push({ v: u, i: 0, lo: 0 });
        continue;
      }
      low.set(top.v, top.lo);
      lim.set(top.v, next++);
      stack.pop();
    }
  };
  const under = (x: number, v: number): boolean => low.get(v)! <= lim.get(x)! && lim.get(x)! <= lim.get(v)!;
  /** the child end of tree edge i (the one whose subtree it heads) */
  const childOf = (i: number): number => (parentEdge.get(E[i].a) === i ? E[i].a : E[i].b);
  /** cut value of tree edge i: weight from its tail side to its head side, less the weight back */
  const cutValue = (i: number): number => {
    const c = childOf(i);
    const tailIsChild = c === E[i].a;
    let cv = 0;
    for (const e of E) {
      const aIn = under(e.a, c), bIn = under(e.b, c);
      if (aIn === bIn) continue;
      // tail side = c's subtree when the tail is the child
      const fromTail = tailIsChild ? aIn : bIn;
      cv += fromTail ? e.w : -e.w;
    }
    return cv;
  };
  const reRank = (): void => {
    const base = r[nodes[0]];
    const stack = [nodes[0]];
    const seen = new Set(stack);
    r[nodes[0]] = base;
    while (stack.length) {
      const v = stack.pop()!;
      for (const i of adjT.get(v)!) {
        const e = E[i];
        const u = e.a === v ? e.b : e.a;
        if (seen.has(u)) continue;
        seen.add(u);
        r[u] = e.a === v ? r[v] + 1 : r[v] - 1;
        stack.push(u);
      }
    }
  };
  rebuild();
  const cap = 10 * E.length + 100;
  let cursor = 0;
  for (let iter = 0; iter < cap; iter++) {
    number();
    const treeList = [...tree].sort((a, b) => a - b);
    let leave = -1;
    for (let k = 0; k < treeList.length; k++) {
      const i = treeList[(cursor + k) % treeList.length];
      if (cutValue(i) < 0) { leave = i; cursor = (cursor + k + 1) % treeList.length; break; }
    }
    if (leave < 0) break;
    const c = childOf(leave);
    const tailIsChild = c === E[leave].a;
    // entering: a non-tree edge from the head component to the tail component, least slack
    let enter = -1;
    for (let i = 0; i < E.length; i++) {
      if (tree.has(i)) continue;
      const e = E[i];
      const aIn = under(e.a, c), bIn = under(e.b, c);
      if (aIn === bIn) continue;
      const aTail = tailIsChild ? aIn : !aIn;
      if (aTail) continue;                                 // must run head → tail
      if (enter < 0 || slack(e) < slack(E[enter])) enter = i;
    }
    if (enter < 0) break;
    tree.delete(leave);
    tree.add(enter);
    rebuild();
    // the entering edge is tight once ranks are read off the new tree
    reRank();
  }
  const min = Math.min(...nodes.map((v) => r[v]));
  for (const v of nodes) r[v] -= min;
}

/**
 * Coffman–Graham layering with at most `width` shapes a rank (dummies not
 * counted). Labels on the transitive reduction: the next label goes to the
 * ready shape whose predecessors' labels, highest first, are
 * lexicographically least; then ranks are filled from the sinks, highest
 * label first, a shape going on the current rank only when it has room and
 * every successor is on an earlier-filled rank.
 */
export function minWidthRanks(ids: string[], edges: RankEdge[], fixed: Map<string, number> | undefined, width: number): Map<string, number> {
  const n = ids.length;
  const { succ, pred } = adjacency(ids, edges);
  const topo = topological(n, succ, pred);
  // transitive reduction: drop (u, v) when v is reachable from another successor of u
  const reach: Set<number>[] = Array.from({ length: n }, () => new Set<number>());
  for (let i = n - 1; i >= 0; i--) {
    const v = topo[i];
    for (const s of succ[v]) { reach[v].add(s.to); for (const x of reach[s.to]) reach[v].add(x); }
  }
  const rs: number[][] = Array.from({ length: n }, () => []);
  const rp: number[][] = Array.from({ length: n }, () => []);
  for (let u = 0; u < n; u++) {
    for (const s of succ[u]) {
      if (succ[u].some((o) => o.to !== s.to && reach[o.to].has(s.to))) continue;
      rs[u].push(s.to);
      rp[s.to].push(u);
    }
  }
  // labels
  const label = new Int32Array(n).fill(0);
  const lessLex = (a: number[], b: number[]): boolean => {
    for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] < b[i];
    return a.length < b.length;
  };
  const key = (v: number): number[] => rp[v].map((p) => label[p]).sort((x, y) => y - x);
  for (let next = 1; next <= n; next++) {
    let pick = -1;
    let pk: number[] = [];
    for (let v = 0; v < n; v++) {
      if (label[v] || rp[v].some((p) => !label[p])) continue;
      const k = key(v);
      if (pick < 0 || lessLex(k, pk)) { pick = v; pk = k; }
    }
    if (pick < 0) { for (let v = 0; v < n; v++) if (!label[v]) { pick = v; break; } }
    label[pick] = next;
  }
  // layers from the sinks
  const layerOf = new Int32Array(n).fill(-1);
  let k = 0, size = 0;
  for (let placed = 0; placed < n; placed++) {
    let pick = -1;
    for (let v = 0; v < n; v++) {
      if (layerOf[v] >= 0 || rs[v].some((s) => layerOf[s] < 0)) continue;
      if (pick < 0 || label[v] > label[pick]) pick = v;
    }
    if (pick < 0) { for (let v = 0; v < n; v++) if (layerOf[v] < 0) { pick = v; break; } }
    if (size >= Math.max(1, width) || rs[pick].some((s) => layerOf[s] >= k)) { k++; size = 0; }
    layerOf[pick] = k;
    size++;
  }
  const top = Math.max(0, ...layerOf);
  return finish(ids, Array.from(layerOf, (l) => top - l), fixed);
}

/** The width bound `minWidthRanks` is run with: ⌈factor · √V⌉, at least 2. */
export const minWidthOf = (n: number, factor: number): number => Math.max(2, Math.ceil(factor * Math.sqrt(n)));
