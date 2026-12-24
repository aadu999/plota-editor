/**
 * Structural roles (A0 PR 2.3): what a shape or a connector *does* in the
 * drawing's structure, beyond the role its kind gives it (`NodeRole`).
 *
 *  - **hub** — a shape on the spine with a fan (at least `FAN_MIN` distinct
 *    partners on one side): the place a bus or a centred fan is drawn;
 *  - **gateway** — a cut vertex of the shapes' undirected graph on a
 *    container boundary (it has a neighbour in another container) whose
 *    removal separates shapes of different containers: the one door between
 *    sections, which later phases seat on the frame side its traffic uses;
 *  - **return** — a connector against the spine: a back edge of a depth-first
 *    walk of each cyclic component from the spine's entry into it, taking the
 *    spine's own successor first, so no spine edge is ever a return and
 *    removing the returns leaves the graph acyclic (self-loops aside: a loop
 *    on one shape runs against nothing). These are the edges P4 draws up the
 *    side.
 *
 * Sources: cut vertices by J. Hopcroft, R. E. Tarjan, "Efficient algorithms
 * for graph manipulation" (Algorithm 447), CACM 16(6), 1973 (iterative form
 * here); back edges of a depth-first search as the cycle-breaking set:
 * Tarjan 1972, Gansner et al. 1993 (§2.1, DFS-based reversal). The boundary
 * rule for a gateway is our own.
 *
 * Every rule reads indices and source order, never ids: renaming shapes and
 * connectors renames the roles and nothing else (pinned by
 * `tests/compilerSpine.test.mjs`).
 */
import type { SemanticAnalysis, SemanticGraph } from './types.ts';
import type { Spine } from './spine.ts';

export interface StructuralRoles {
  /** shapes, in source order */
  hubs: string[];
  /** shapes, in source order */
  gateways: string[];
  /** connectors, in source order */
  returns: string[];
}

/** Cut vertices of the undirected graph `adj` (Hopcroft–Tarjan, iterative). */
function cutVertices(adj: readonly (readonly number[])[]): boolean[] {
  const n = adj.length;
  const disc = new Int32Array(n).fill(-1), low = new Int32Array(n);
  const cut = new Array<boolean>(n).fill(false);
  let time = 0;
  for (let root = 0; root < n; root++) {
    if (disc[root] >= 0) continue;
    disc[root] = low[root] = time++;
    let rootChildren = 0;
    const stack: [number, number, number][] = [[root, -1, 0]];
    while (stack.length) {
      const top = stack[stack.length - 1];
      const [v, parent] = top;
      if (top[2] < adj[v].length) {
        const w = adj[v][top[2]++];
        if (disc[w] < 0) {
          disc[w] = low[w] = time++;
          if (v === root) rootChildren++;
          stack.push([w, v, 0]);
        } else if (w !== parent) low[v] = Math.min(low[v], disc[w]);
        continue;
      }
      stack.pop();
      if (parent >= 0) {
        low[parent] = Math.min(low[parent], low[v]);
        if (parent !== root && low[v] >= disc[parent]) cut[parent] = true;
      }
    }
    if (rootChildren > 1) cut[root] = true;
  }
  return cut;
}

export function structuralRoles(g: SemanticGraph, a: SemanticAnalysis, spine: Spine): StructuralRoles {
  const n = g.nodes.length;
  const ix = (id: string): number => g.nodeIndex.get(id)!;
  const onSpine = new Set(spine.nodes);
  const shape = (v: number): boolean => !g.nodes[v].container;

  // ── hubs
  const fanned = new Set<string>([...a.fanOut, ...a.fanIn].map((f) => f.hub));
  const hubs = g.nodes.filter((v) => onSpine.has(v.id) && fanned.has(v.id)).map((v) => v.id);

  // ── gateways: the shapes' undirected graph, one neighbour entry per pair
  const adj: number[][] = Array.from({ length: n }, () => []);
  const pair = new Set<number>();
  for (const e of g.edges) {
    const u = ix(e.from), v = ix(e.to);
    if (u === v || !shape(u) || !shape(v)) continue;
    const k = Math.min(u, v) * n + Math.max(u, v);
    if (pair.has(k)) continue;
    pair.add(k);
    adj[u].push(v); adj[v].push(u);
  }
  const cut = cutVertices(adj);
  const parentOf = (v: number): string => g.nodes[v].parent ?? '';
  // the containers each connected component holds
  const compOf = new Int32Array(n).fill(-1);
  const containers: Set<string>[] = [];
  for (let s = 0; s < n; s++) {
    if (compOf[s] >= 0 || !shape(s)) continue;
    const k = containers.length, set = new Set<string>();
    containers.push(set);
    const st = [s];
    compOf[s] = k;
    while (st.length) {
      const v = st.pop()!;
      set.add(parentOf(v));
      for (const w of adj[v]) if (compOf[w] < 0) { compOf[w] = k; st.push(w); }
    }
  }
  const gateways: string[] = [];
  for (let v = 0; v < n; v++) {
    if (!cut[v] || !shape(v)) continue;
    // its pieces, once it is removed, hold every other shape of its component: they
    // span two containers exactly when the component (v aside) does
    const others = new Set<string>();
    const st = adj[v].slice(), seen = new Set<number>([v, ...st]);
    while (st.length) {
      const u = st.pop()!;
      others.add(parentOf(u));
      for (const w of adj[u]) if (!seen.has(w)) { seen.add(w); st.push(w); }
    }
    if (others.size < 2) continue;
    if (adj[v].some((w) => parentOf(w) !== parentOf(v))) gateways.push(g.nodes[v].id);
  }

  // ── returns: back edges of a DFS of each cyclic component from its spine entry, spine first
  const comp = new Int32Array(n);
  for (const v of g.nodes) comp[v.index] = a.sccOf.get(v.id)!;
  const nextOnSpine = new Map<number, number>();
  for (let i = 0; i + 1 < spine.nodes.length; i++) nextOnSpine.set(ix(spine.nodes[i]), ix(spine.nodes[i + 1]));
  const outEdges: number[][] = Array.from({ length: n }, () => []);
  for (const e of g.edges) if (!e.selfLoop) outEdges[ix(e.from)].push(e.index);
  const isReturn = new Uint8Array(g.edges.length);
  for (const c of spine.components) {
    const k = c.component;
    const state = new Uint8Array(n); // 0 new, 1 on the stack, 2 done
    const order = (v: number): number[] => {
      const es = outEdges[v].filter((e) => comp[ix(g.edges[e].to)] === k);
      const nx = nextOnSpine.get(v);
      return nx === undefined ? es : [...es.filter((e) => ix(g.edges[e].to) === nx), ...es.filter((e) => ix(g.edges[e].to) !== nx)];
    };
    const root = ix(c.entry);
    const stack: [number, number[], number][] = [[root, order(root), 0]];
    state[root] = 1;
    while (stack.length) {
      const top = stack[stack.length - 1];
      if (top[2] < top[1].length) {
        const e = top[1][top[2]++];
        const w = ix(g.edges[e].to);
        if (state[w] === 1) isReturn[e] = 1;
        else if (state[w] === 0) { state[w] = 1; stack.push([w, order(w), 0]); }
        continue;
      }
      state[top[0]] = 2;
      stack.pop();
    }
  }
  const returns = g.edges.filter((e) => isReturn[e.index]).map((e) => e.id);
  return { hubs, gateways, returns };
}
