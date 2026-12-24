/**
 * Structural analysis of a semantic graph (A0, PR 1): the facts every later
 * phase of the compiler asks about and today's import re-derives locally —
 * `branchVariants` scans for decisions and their leaves, `findBackEdges`
 * walks for cycles, `macro.ts` finds hubs, `bus.ts` finds fans.
 *
 * Pure and deterministic: every loop runs in source order (`order`), no
 * recursion (a 300-shape chain must not blow the stack), no clock.
 *
 * Sources:
 *  - strongly connected components: R. E. Tarjan, "Depth-first search and
 *    linear graph algorithms", SIAM J. Computing 1(2), 1972 (iterative form);
 *  - dominators: K. D. Cooper, T. J. Harvey, K. Kennedy, "A simple, fast
 *    dominance algorithm", Software Practice & Experience 4, 2001 (the
 *    iterative algorithm over reverse postorder); T. Lengauer, R. E. Tarjan,
 *    "A fast algorithm for finding dominators in a flowgraph", ACM TOPLAS 1(1),
 *    1979 is the near-linear alternative, not needed at our sizes (≤ 300
 *    shapes: the iterative form converges in two or three sweeps);
 *  - post-dominators and split/merge regions: the same on the reverse graph,
 *    as for single-entry single-exit regions in program structure trees
 *    (R. Johnson, D. Pearson, K. Pingali, "The program structure tree", PLDI
 *    1994).
 */
import type {
  Chain, DecisionGroup, FanGroup, HierarchyInfo, Reconvergence, SemanticAnalysis, SemanticGraph,
} from './types.ts';

/** Fewest distinct partners that make a fan: the router's own bus threshold (`BUS_MIN`, `routing/bus.ts`). */
export const FAN_MIN = 3;
/** Shortest chain reported. */
export const CHAIN_MIN = 2;

/** Adjacency over dense indices: distinct successors, in the order of the first edge to each. */
interface Adjacency { succ: number[][]; pred: number[][] }

function adjacency(g: SemanticGraph): Adjacency {
  const n = g.nodes.length;
  const succ: number[][] = Array.from({ length: n }, () => []);
  const pred: number[][] = Array.from({ length: n }, () => []);
  const seen = new Set<number>();
  for (const e of g.edges) {
    if (e.selfLoop) continue;
    const a = g.nodeIndex.get(e.from)!, b = g.nodeIndex.get(e.to)!;
    const k = a * n + b;
    if (seen.has(k)) continue;
    seen.add(k);
    succ[a].push(b); pred[b].push(a);
  }
  return { succ, pred };
}

/**
 * Tarjan's strongly connected components, iterative. Components come out in
 * reverse topological order of the condensation; each is returned sorted by
 * source order. Exported for the property tests.
 */
export function stronglyConnected(n: number, succ: readonly (readonly number[])[]): number[][] {
  const index = new Array<number>(n).fill(-1), low = new Array<number>(n).fill(0);
  const on = new Array<boolean>(n).fill(false);
  const stack: number[] = [];
  const out: number[][] = [];
  let next = 0;
  for (let root = 0; root < n; root++) {
    if (index[root] !== -1) continue;
    const call: [number, number][] = [[root, 0]];
    index[root] = low[root] = next++; stack.push(root); on[root] = true;
    while (call.length) {
      const top = call[call.length - 1];
      const v = top[0];
      if (top[1] < succ[v].length) {
        const w = succ[v][top[1]++];
        if (index[w] === -1) {
          index[w] = low[w] = next++; stack.push(w); on[w] = true;
          call.push([w, 0]);
        } else if (on[w]) low[v] = Math.min(low[v], index[w]);
        continue;
      }
      call.pop();
      if (call.length) { const u = call[call.length - 1][0]; low[u] = Math.min(low[u], low[v]); }
      if (low[v] === index[v]) {
        const comp: number[] = [];
        let w: number;
        do { w = stack.pop()!; on[w] = false; comp.push(w); } while (w !== v);
        out.push(comp.sort((a, b) => a - b));
      }
    }
  }
  return out;
}

/**
 * Immediate dominators from a virtual root `n` with edges to `roots`
 * (Cooper, Harvey & Kennedy 2001). Returns `idom[v]` for every node (`n` for
 * a node only the virtual root dominates; `-1` if unreachable). Exported for
 * the property tests.
 */
export function immediateDominators(n: number, succ: readonly (readonly number[])[], roots: readonly number[]): number[] {
  const R = n;
  const out = (v: number): readonly number[] => (v === R ? roots : succ[v]);
  // postorder by iterative DFS, successors in order
  const post = new Array<number>(n + 1).fill(-1);
  const order: number[] = [];
  const visited = new Array<boolean>(n + 1).fill(false);
  const call: [number, number][] = [[R, 0]];
  visited[R] = true;
  while (call.length) {
    const top = call[call.length - 1];
    const s = out(top[0]);
    if (top[1] < s.length) {
      const w = s[top[1]++];
      if (!visited[w]) { visited[w] = true; call.push([w, 0]); }
      continue;
    }
    call.pop();
    post[top[0]] = order.length; order.push(top[0]);
  }
  const preds: number[][] = Array.from({ length: n + 1 }, () => []);
  for (const r of roots) preds[r].push(R);
  for (let v = 0; v < n; v++) for (const w of succ[v]) preds[w].push(v);
  const idom = new Array<number>(n + 1).fill(-1);
  idom[R] = R;
  const intersect = (a: number, b: number): number => {
    while (a !== b) {
      while (post[a] < post[b]) a = idom[a];
      while (post[b] < post[a]) b = idom[b];
    }
    return a;
  };
  const rpo = [...order].reverse();
  let changed = true;
  while (changed) {
    changed = false;
    for (const b of rpo) {
      if (b === R) continue;
      let nd = -1;
      for (const p of preds[b]) {
        if (idom[p] === -1) continue;
        nd = nd === -1 ? p : intersect(p, nd);
      }
      if (nd !== idom[b]) { idom[b] = nd; changed = true; }
    }
  }
  return idom.slice(0, n);
}

export function analyzeSemantics(g: SemanticGraph): SemanticAnalysis {
  const n = g.nodes.length;
  const id = (i: number): string => g.nodes[i].id;
  const { succ, pred } = adjacency(g);

  // ── components
  const comps = stronglyConnected(n, succ);
  const compOf = new Array<number>(n);
  comps.forEach((c, k) => { for (const v of c) compOf[v] = k; });
  const selfLooped = new Set<number>();
  for (const e of g.edges) if (e.selfLoop) selfLooped.add(g.nodeIndex.get(e.from)!);
  const cyclic = comps.map((c, k) => (c.length > 1 || selfLooped.has(c[0]) ? k : -1)).filter((k) => k >= 0);
  const sccOf = new Map<string, number>();
  comps.forEach((c, k) => { for (const v of c) sccOf.set(id(v), k); });

  // ── sources and sinks (shapes; self-loops ignored)
  const sources: string[] = [], sinks: string[] = [];
  for (let v = 0; v < n; v++) {
    if (g.nodes[v].container) continue;
    if (!pred[v].length) sources.push(id(v));
    if (!succ[v].length) sinks.push(id(v));
  }

  // ── dominators from the initial components, post-dominators to the terminal ones
  const hasIn = new Array<boolean>(comps.length).fill(false), hasOut = new Array<boolean>(comps.length).fill(false);
  for (let v = 0; v < n; v++) for (const w of succ[v]) {
    if (compOf[v] !== compOf[w]) { hasOut[compOf[v]] = true; hasIn[compOf[w]] = true; }
  }
  const entries: number[] = [], exits: number[] = [];
  for (let v = 0; v < n; v++) {
    if (!hasIn[compOf[v]]) entries.push(v);
    if (!hasOut[compOf[v]]) exits.push(v);
  }
  const dom = immediateDominators(n, succ, entries);
  const pdom = immediateDominators(n, pred, exits);
  const idom = new Map<string, string>(), ipdom = new Map<string, string>();
  for (let v = 0; v < n; v++) {
    if (dom[v] >= 0 && dom[v] < n) idom.set(id(v), id(dom[v]));
    if (pdom[v] >= 0 && pdom[v] < n) ipdom.set(id(v), id(pdom[v]));
  }

  // ── decisions, fans
  const decisions: DecisionGroup[] = [];
  const outEdges = new Map<string, typeof g.edges[number][]>(), inEdges = new Map<string, typeof g.edges[number][]>();
  for (const e of g.edges) {
    if (e.selfLoop) continue;
    (outEdges.get(e.from) ?? outEdges.set(e.from, []).get(e.from)!).push(e);
    (inEdges.get(e.to) ?? inEdges.set(e.to, []).get(e.to)!).push(e);
  }
  for (let v = 0; v < n; v++) {
    const node = g.nodes[v];
    if (node.role !== 'decision' || succ[v].length < 2) continue;
    const branches = (outEdges.get(node.id) ?? []).map((e) => ({ edge: e.id, to: e.to, label: e.label }));
    decisions.push({ decision: node.id, branches, labelled: branches.filter((b) => b.label).length });
  }
  const fans = (side: number[][], es: Map<string, typeof g.edges[number][]>, end: 'to' | 'from'): FanGroup[] => {
    const outF: FanGroup[] = [];
    for (let v = 0; v < n; v++) {
      if (side[v].length < FAN_MIN) continue;
      const list = es.get(id(v)) ?? [];
      const partners: string[] = [];
      for (const e of list) if (!partners.includes(e[end])) partners.push(e[end]);
      outF.push({ hub: id(v), partners, edges: list.map((e) => e.id) });
    }
    return outF;
  };
  const fanOut = fans(succ, outEdges, 'to');
  const fanIn = fans(pred, inEdges, 'from');

  // ── chains: maximal runs of shapes with exactly one edge in and one out
  const degIn = new Array<number>(n).fill(0), degOut = new Array<number>(n).fill(0);
  for (const e of g.edges) { degOut[g.nodeIndex.get(e.from)!]++; degIn[g.nodeIndex.get(e.to)!]++; }
  const link = (v: number): boolean => !g.nodes[v].container && !selfLooped.has(v) && degIn[v] === 1 && degOut[v] === 1;
  const nextOf = (v: number): number => succ[v][0];
  const prevOf = (v: number): number => pred[v][0];
  const chains: Chain[] = [];
  const done = new Array<boolean>(n).fill(false);
  const walk = (start: number, cycle: boolean): void => {
    const run: number[] = [];
    let v = start;
    while (link(v) && !done[v]) { done[v] = true; run.push(v); v = nextOf(v); }
    if (run.length < CHAIN_MIN) return;
    chains.push({
      nodes: run.map(id), cycle,
      entry: cycle ? null : id(prevOf(run[0])), exit: cycle ? null : id(nextOf(run[run.length - 1])),
    });
  };
  for (let v = 0; v < n; v++) if (link(v) && !done[v] && !link(prevOf(v))) walk(v, false);
  // what is left of the links lies on a pure cycle: start each at its first shape in source order
  for (let v = 0; v < n; v++) if (link(v) && !done[v]) walk(v, true);

  // ── reconvergence: each split's immediate post-dominator
  const reconvergences: Reconvergence[] = [];
  for (let v = 0; v < n; v++) {
    if (succ[v].length < 2) continue;
    const m = pdom[v];
    if (m < 0 || m >= n) continue;
    reconvergences.push({ split: id(v), merge: id(m), sese: dom[m] === v });
  }

  return {
    sccs: comps.map((c) => c.map(id)), sccOf, cyclic, sources, sinks, decisions, fanOut, fanIn, chains,
    reconvergences, idom, ipdom, hierarchy: hierarchyOf(g),
  };
}

function hierarchyOf(g: SemanticGraph): HierarchyInfo {
  const children = new Map<string, string[]>([['', []]]);
  const parentOf = new Map<string, string>();
  for (const v of g.nodes) {
    const p = v.parent ?? '';
    parentOf.set(v.id, p);
    (children.get(p) ?? children.set(p, []).get(p)!).push(v.id);
  }
  const depth = new Map<string, number>();
  const depthOf = (x: string): number => {
    let d = 0;
    for (let c = parentOf.get(x) ?? ''; c !== ''; c = parentOf.get(c) ?? '') d++;
    return d;
  };
  for (const v of g.nodes) depth.set(v.id, depthOf(v.id));
  const chain = (x: string): string[] => {
    const out: string[] = [];
    for (let c = parentOf.get(x) ?? ''; c !== ''; c = parentOf.get(c) ?? '') out.push(c);
    out.push('');
    return out;
  };
  const crossing: { edge: string; lca: string }[] = [];
  for (const e of g.edges) {
    const pa = parentOf.get(e.from) ?? '', pb = parentOf.get(e.to) ?? '';
    if (pa === pb) continue;
    const up = new Set(chain(e.from));
    const lca = chain(e.to).find((c) => up.has(c)) ?? '';
    crossing.push({ edge: e.id, lca });
  }
  return { children, depth, crossing };
}
