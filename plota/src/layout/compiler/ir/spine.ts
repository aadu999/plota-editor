/**
 * The visual spine (A0 PR 2.2): the longest path by importance-weighted length
 * through the condensation of the semantic graph, ties by source order — the
 * run a reader follows first, and the alignment target later phases keep
 * straight (Brandes & Köpf's blocks; HOLA's "main path straight").
 *
 * The condensation (Tarjan's components, `analyze.ts`) is a DAG, so a longest
 * path over it is one pass in topological order. A component is crossed once:
 * entered at a shape some edge from outside reaches (any shape, for a
 * component nothing feeds), left at a shape with an edge out (any shape, for a
 * component that feeds nothing), and crossed between the two by the shortest
 * weighted path inside it — the spine goes round no loop. Its length counts
 * every edge it takes, inside a component or between two.
 *
 * Sources: longest paths in a DAG by dynamic programming over a topological
 * order (T. H. Cormen, C. E. Leiserson, R. L. Rivest, C. Stein, *Introduction
 * to Algorithms*, 3rd ed., MIT Press 2009, §24.2); shortest paths inside a
 * component by Dijkstra's algorithm (E. W. Dijkstra, "A note on two problems
 * in connexion with graphs", Numerische Mathematik 1, 1959); the condensation
 * by Tarjan 1972. The importance weights are our own (A0 §10, PR 2.2).
 *
 * Deterministic: every tie goes to the lower source order (shape, then edge).
 */
import type { EdgeImportance, SemanticAnalysis, SemanticEdge, SemanticGraph } from './types.ts';

/** Length of one edge on the spine, by importance. Ours: a thick connector counts double, a dashed one half. */
export const SPINE_WEIGHT: Readonly<Record<EdgeImportance, number>> = { primary: 2, normal: 1, secondary: 0.5 };

export interface SpineComponent {
  /** index into `SemanticAnalysis.sccs` (cyclic components only) */
  component: number;
  /** where the spine enters and leaves it — or, off the spine, its first entry and last exit in source order */
  entry: string;
  exit: string;
  onSpine: boolean;
}

export interface Spine {
  /** shapes, in reading order */
  nodes: string[];
  /** the edge taken between each consecutive pair (`nodes.length - 1` of them) */
  edges: string[];
  /** importance-weighted length */
  length: number;
  components: SpineComponent[];
}

interface Arc { to: number; w: number; edge: number }

/**
 * `weight`: per importance (the default), or per edge (A0 PR 7.2: the constructor's roles — a
 * negative length keeps the spine off an edge when a way round exists; a path is then never
 * extended through a negative prefix, it starts afresh).
 */
export function spineOf(g: SemanticGraph, a: SemanticAnalysis, weight: Readonly<Record<EdgeImportance, number>> | ((e: SemanticEdge) => number) = SPINE_WEIGHT): Spine {
  const lengthOf = typeof weight === 'function' ? weight : (e: SemanticEdge): number => weight[e.importance];
  const n = g.nodes.length;
  const comp = new Int32Array(n);
  for (const v of g.nodes) comp[v.index] = a.sccOf.get(v.id)!;
  // one arc per (from, to): the heaviest of the parallel edges, the first of equals
  const out: Arc[][] = Array.from({ length: n }, () => []);
  const into: { from: number; w: number; edge: number }[][] = Array.from({ length: n }, () => []);
  const arcAt = new Map<number, Arc>();
  for (const e of g.edges) {
    if (e.selfLoop) continue;
    const u = g.nodeIndex.get(e.from)!, v = g.nodeIndex.get(e.to)!;
    if (g.nodes[u].container || g.nodes[v].container) continue;
    const w = lengthOf(e), k = u * n + v;
    const have = arcAt.get(k);
    if (have) { if (w > have.w) { have.w = w; have.edge = e.index; } continue; }
    const arc = { to: v, w, edge: e.index };
    arcAt.set(k, arc);
    out[u].push(arc);
  }
  for (let u = 0; u < n; u++) for (const arc of out[u]) into[arc.to].push({ from: u, w: arc.w, edge: arc.edge });

  const comps = a.sccs.map((c) => c.map((id) => g.nodeIndex.get(id)!).filter((v) => !g.nodes[v].container));
  const entries: number[][] = comps.map((c, k) => {
    const fed = c.filter((v) => into[v].some((p) => comp[p.from] !== k));
    // a component nothing feeds is entered where the source starts it (its first shape): any shape
    // would let a long loop start the spine part-way round it (A0 PR 7.2: `retry` began at its backoff)
    return fed.length ? fed : c.slice(0, 1);
  });
  const exits: number[][] = comps.map((c, k) => {
    const leaves = c.filter((v) => out[v].some((x) => comp[x.to] !== k));
    return leaves.length ? leaves : c;
  });

  /** Dijkstra inside component k from v: distance and parent arc per shape (ties to the lower index). */
  const inside = (k: number, v: number): { dist: Map<number, number>; len: Map<number, number>; parent: Map<number, { from: number; edge: number }> } => {
    const dist = new Map<number, number>([[v, 0]]), len = new Map<number, number>([[v, 0]]);
    const parent = new Map<number, { from: number; edge: number }>();
    const done = new Set<number>();
    for (;;) {
      let u = -1;
      for (const [x, d] of dist) if (!done.has(x) && (u < 0 || d < dist.get(u)! || (d === dist.get(u)! && x < u))) u = x;
      if (u < 0) break;
      done.add(u);
      for (const arc of out[u]) {
        if (comp[arc.to] !== k || done.has(arc.to)) continue;
        const d = dist.get(u)! + Math.abs(arc.w); // (the shortest crossing by |length|: Dijkstra takes no negative cost; the spine counts the signed length)
        if (!dist.has(arc.to) || d < dist.get(arc.to)!) { dist.set(arc.to, d); len.set(arc.to, len.get(u)! + arc.w); parent.set(arc.to, { from: u, edge: arc.edge }); }
      }
    }
    return { dist, len, parent };
  };

  // DP in topological order of the condensation (`sccs` is reverse topological)
  const inBest = new Float64Array(n).fill(-Infinity), outBest = new Float64Array(n).fill(-Infinity);
  const inFrom = new Map<number, { from: number; edge: number }>();
  const outFrom = new Map<number, number>();
  const paths = new Map<number, ReturnType<typeof inside>>();
  for (let k = comps.length - 1; k >= 0; k--) {
    if (!comps[k].length) continue;
    for (const v of entries[k]) {
      let best = -Infinity, pick: { from: number; edge: number } | null = null;
      for (const p of into[v]) {
        if (comp[p.from] === k || outBest[p.from] === -Infinity) continue;
        const len = outBest[p.from] + p.w;
        if (len > best || (len === best && pick && (p.from < pick.from || (p.from === pick.from && p.edge < pick.edge)))) { best = len; pick = p; }
      }
      if (pick && best < 0) pick = null;
      inBest[v] = pick ? best : 0;
      if (pick) inFrom.set(v, pick);
    }
    for (const v of entries[k]) paths.set(v, inside(k, v));
    for (const x of exits[k]) {
      for (const v of entries[k]) {
        const d = paths.get(v)!.len.get(x);
        if (d === undefined) continue;
        const len = inBest[v] + d;
        if (len > outBest[x] || (len === outBest[x] && v < outFrom.get(x)!)) { outBest[x] = len; outFrom.set(x, v); }
      }
    }
  }

  let end = -1;
  for (let v = 0; v < n; v++) if (outBest[v] > -Infinity && (end < 0 || outBest[v] > outBest[end])) end = v;
  const nodes: number[] = [], edges: number[] = [];
  const crossed = new Map<number, { entry: number; exit: number }>();
  for (let x = end; x >= 0;) {
    const v = outFrom.get(x)!;
    crossed.set(comp[x], { entry: v, exit: x });
    // the walk inside the component, back from the exit to the entry
    const run: number[] = [x], via: number[] = [];
    for (let y = x; y !== v;) { const p = paths.get(v)!.parent.get(y)!; via.push(p.edge); run.push(p.from); y = p.from; }
    nodes.push(...run); edges.push(...via);
    const p = inFrom.get(v);
    if (!p) break;
    edges.push(p.edge);
    x = p.from;
  }
  nodes.reverse(); edges.reverse();

  const components: SpineComponent[] = [];
  for (const k of a.cyclic) {
    if (!comps[k].length) continue;
    const c = crossed.get(k);
    components.push({
      component: k,
      entry: g.nodes[c ? c.entry : entries[k][0]].id,
      exit: g.nodes[c ? c.exit : exits[k][exits[k].length - 1]].id,
      onSpine: !!c,
    });
  }
  return {
    nodes: nodes.map((v) => g.nodes[v].id), edges: edges.map((e) => g.edges[e].id),
    length: end < 0 ? 0 : outBest[end], components,
  };
}
