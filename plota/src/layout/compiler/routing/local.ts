/**
 * The two routing modes of the composition search (A0 PR 6.1, Phase 7.2's
 * "a move re-routes only its dirty connectors").
 *
 *  - **(A) local reroute** — for the search: only a move's dirty connectors
 *    and their immediate competitors are routed again; every other connector
 *    keeps its route bit for bit. The competitors are (1) *slot competitors*:
 *    every connector with an end on the face a dirty connector ends on — the
 *    whole-graph router shares a face's slots among them (`routeGraph` pass
 *    2), so they are routed together or not at all; and (2) *corridor
 *    competitors*: a fixed connector that a re-routed one now lies on or
 *    beside (one track, or a doubled line 3–9 px apart) is ripped up and
 *    routed again with the closure, at most `CORRIDOR_ROUNDS` times — the
 *    rip-up-and-reroute step of negotiated routing (L. McMurchie, C. Ebeling,
 *    "PathFinder: a negotiation-based performance-driven router for FPGAs",
 *    FPGA 1995), without its history costs. The closure is routed by the
 *    canvas's own code (`routedPolylines` → `routeGraph` over the closure
 *    only), so ports, slots, lanes, buses and stubs are decided the canvas's
 *    way among the connectors that may move.
 *  - **(B) global normalisation** — once, after the search: every connector
 *    routed together, exactly as the canvas draws the document (`routeAll`).
 *    The verifier (A0 §5.4) judges this, never mode A's routes.
 *
 * PR 3.3 measured that a moved shape made the whole-graph router move about
 * one connector outside the dirty set for every two it was asked to move;
 * mode A moves none by construction, which `tests/compilerMoves.test.mjs`
 * checks on random moves (a connector outside the closure is bit-identical).
 */
import type { DEdge, DNode, Doc, Vec } from '../../../engine/types.ts';
import { routedPolylines } from '../../../routing/render.ts';
import { routeEdge, routeGraph } from '../../../engine/routing.ts';
import { runsOf, type Run } from '../../../routing/overlap.ts';

/** How many times a local reroute may rip up the fixed connectors it now lies on (ours: 2 — a third round added none on the review set). */
export const CORRIDOR_ROUNDS = 1;

/** Every connector of `doc` routed together, as the canvas draws it (mode B). */
export function routeAll(doc: Doc): Record<string, Vec[]> {
  return routedPolylines(Object.values(doc.edges), doc.nodes, Object.values(doc.nodes).filter((n) => !n.hidden), true);
}

/**
 * The canvas's routing of `edges` alone (`routedPolylines` without its
 * memos): the whole-graph router over the subset, and each connector it does
 * not route (waypoints, straight or curved ones) as `routeEdge` routes it. A
 * search's subsets are routed once each, so they are kept out of the graph
 * router's small cache (`GRAPH_CACHE_MAX` documents), where they would evict
 * the drawing the canvas is about to ask for.
 */
function routeSubset(edges: DEdge[], nodes: Record<string, DNode>, obstacles: DNode[]): Record<string, Vec[]> {
  const graph = routeGraph(edges, nodes, obstacles);
  const out: Record<string, Vec[]> = {};
  for (const e of edges) {
    if (e.hidden) continue;
    out[e.id] = graph[e.id]?.points ?? routeEdge(e, nodes, { obstacles, avoid: true, edges, soloPass: true }).points;
  }
  return out;
}

/** Two runs on one track (collinear within 3 px for > 4 px) or doubled (3–9 px apart for > 20 px). */
function conflict(a: Run, b: Run): boolean {
  if (a.axis !== b.axis) return false;
  const gap = Math.abs(a.c - b.c), over = Math.min(a.hi, b.hi) - Math.max(a.lo, b.lo);
  return (gap < 3 && over > 4) || (gap <= 9 && over > 20);
}

export interface LocalRoutes {
  /** the new route of every connector in the closure */
  routes: Map<string, Vec[]>;
  /** the connectors routed again: the dirty ones and their competitors */
  closure: Set<string>;
}

/**
 * Mode A: route `dirty` again on `doc` (the moved drawing), with their slot
 * competitors and, round by round, the fixed connectors they come to lie on.
 * `current` holds every connector's route as the state has it; nothing
 * outside the returned closure is routed.
 */
export function localReroute(doc: Doc, current: ReadonlyMap<string, readonly Vec[]>, dirty: Iterable<string>): LocalRoutes {
  const edges = Object.values(doc.edges).filter((e) => !e.hidden);
  const byNode = new Map<string, DEdge[]>();
  for (const e of edges) for (const id of [e.from.node, e.to.node]) {
    if (id) (byNode.get(id) ?? byNode.set(id, []).get(id)!).push(e);
  }
  const closure = new Set<string>();
  for (const id of dirty) {
    const e = doc.edges[id];
    if (!e || e.hidden) continue;
    closure.add(id);
  }
  // slot competitors: the connectors on the face a dirty connector ends on (its current end's
  // face; a face it moves to is found by the corridor round below)
  const faceOf = (id: string, which: 'from' | 'to'): string | null => {
    const e = doc.edges[id], n = e[which].node ? doc.nodes[e[which].node!] : undefined;
    const pts = current.get(id);
    if (!n || !pts || pts.length < 2) return null;
    const q = which === 'from' ? pts[0] : pts[pts.length - 1];
    const d = [Math.abs(q.y - n.y), Math.abs(n.x + n.w - q.x), Math.abs(n.y + n.h - q.y), Math.abs(q.x - n.x)];
    return `${n.id}:${'nesw'[d.indexOf(Math.min(...d))]}`;
  };
  const competitors = (id: string): string[] => {
    const e = doc.edges[id], out: string[] = [];
    for (const which of ['from', 'to'] as const) {
      const n = e[which].node;
      if (!n) continue;
      const f = faceOf(id, which);
      for (const o of byNode.get(n) ?? []) {
        if (o.id === id) continue;
        const ends = (['from', 'to'] as const).filter((w) => o[w].node === n);
        if (f === null || ends.some((w) => faceOf(o.id, w) === f)) out.push(o.id);
      }
    }
    return out;
  };
  for (const id of [...closure]) for (const o of competitors(id)) closure.add(o);
  const obstacles: DNode[] = Object.values(doc.nodes).filter((n) => !n.hidden);
  let routes = new Map<string, Vec[]>();
  for (let round = 0; ; round++) {
    const subset = edges.filter((e) => closure.has(e.id));
    const out = closure.size ? routeSubset(subset, doc.nodes, obstacles) : {};
    routes = new Map(subset.map((e) => [e.id, out[e.id] ?? []]));
    if (round >= CORRIDOR_ROUNDS) break;
    // corridor competitors: fixed connectors a re-routed one now lies on or beside
    const mine = [...routes.values()].map((p) => runsOf(p));
    const add: string[] = [];
    for (const e of edges) {
      if (closure.has(e.id)) continue;
      const theirs = runsOf((current.get(e.id) ?? []) as Vec[]);
      if (theirs.some((r) => mine.some((rs) => rs.some((m) => conflict(m, r))))) add.push(e.id);
    }
    if (!add.length) break;
    for (const id of add) {
      closure.add(id);
      for (const o of competitors(id)) closure.add(o);
    }
  }
  return { routes, closure };
}
