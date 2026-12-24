/**
 * Picking the algorithm from the shape of the graph.
 *
 * This is what makes the one-button path work: a tree is laid out as a tree, a
 * DAG as layers, a mesh with forces, a ring on a circle, a lane diagram as
 * swimlanes, and a pile of shapes with no connectors as a grid. The classifier
 * is pure and its reasoning is returned as text, so the UI can say *why* it
 * chose what it chose instead of being a black box.
 */
import type { AlgorithmName, Direction, LayoutGraph, LayoutNode } from './types.ts';

export const LANE_KINDS = new Set(['lane', 'plane', 'bpmnLane', 'bpmnPool', 'figLaneHead']);

export interface GraphShape {
  nodes: number;
  edges: number;
  components: number;
  density: number;
  cyclic: boolean;
  /** every node has at most one incoming edge and there are no cycles */
  forest: boolean;
  maxDegree: number;
  /** degree of the busiest node over node count */
  hubRatio: number;
  /** every node has degree 2 and the graph is one cycle */
  ring: boolean;
  lanes: LayoutNode[];
  depth: number;
}

export function classify(graph: LayoutGraph): GraphShape {
  // A container only stops being a first-class node once its own children are
  // part of the same graph; at a level made *of* containers they are the nodes.
  const populated = new Set(graph.nodes.map((n) => n.parent).filter(Boolean) as string[]);
  const nodes = graph.nodes.filter((n) => !n.container || !populated.has(n.id));
  const ids = new Set(nodes.map((n) => n.id));
  const edges = graph.edges.filter((e) => e.from !== e.to && ids.has(e.from) && ids.has(e.to));
  const n = nodes.length;

  const deg = new Map<string, number>(nodes.map((x) => [x.id, 0]));
  const indeg = new Map<string, number>(nodes.map((x) => [x.id, 0]));
  const adj = new Map<string, string[]>(nodes.map((x) => [x.id, []]));
  const out = new Map<string, string[]>(nodes.map((x) => [x.id, []]));
  for (const e of edges) {
    deg.set(e.from, deg.get(e.from)! + 1);
    deg.set(e.to, deg.get(e.to)! + 1);
    indeg.set(e.to, indeg.get(e.to)! + 1);
    adj.get(e.from)!.push(e.to);
    adj.get(e.to)!.push(e.from);
    out.get(e.from)!.push(e.to);
  }

  // components
  let components = 0;
  const seen = new Set<string>();
  for (const x of nodes) {
    if (seen.has(x.id)) continue;
    components++;
    const q = [x.id];
    seen.add(x.id);
    while (q.length) {
      const id = q.shift()!;
      for (const nb of adj.get(id)!) if (!seen.has(nb)) { seen.add(nb); q.push(nb); }
    }
  }

  // cycles + longest path, on the directed graph
  const state = new Map<string, 0 | 1 | 2>(nodes.map((x) => [x.id, 0]));
  let cyclic = false;
  for (const start of nodes) {
    if (state.get(start.id) !== 0) continue;
    const stack: { id: string; i: number }[] = [{ id: start.id, i: 0 }];
    state.set(start.id, 1);
    while (stack.length) {
      const top = stack[stack.length - 1];
      const kids = out.get(top.id)!;
      if (top.i >= kids.length) { state.set(top.id, 2); stack.pop(); continue; }
      const nx = kids[top.i++];
      const s = state.get(nx) ?? 0;
      if (s === 1) cyclic = true;
      else if (s === 0) { state.set(nx, 1); stack.push({ id: nx, i: 0 }); }
    }
  }

  const maxDegree = Math.max(0, ...deg.values());
  const forest = !cyclic && nodes.every((x) => (indeg.get(x.id) ?? 0) <= 1);
  // A directed diamond (a->b, a->c, b->d, c->d) is also a 4-cycle undirected,
  // and it is emphatically not a ring - it is the archetypal layered DAG. So a
  // ring has to be cyclic as *directed* too.
  const ring = n >= 3 && components === 1 && cyclic &&
    edges.length === n && nodes.every((x) => deg.get(x.id) === 2);

  // longest path over the DAG-ish structure, cheap relaxation
  const level = new Map<string, number>(nodes.map((x) => [x.id, 0]));
  for (let pass = 0; pass < Math.min(n, 40); pass++) {
    let moved = false;
    for (const e of edges) {
      const want = level.get(e.from)! + 1;
      if (want > level.get(e.to)!) { level.set(e.to, want); moved = true; }
    }
    if (!moved) break;
  }

  return {
    nodes: n,
    edges: edges.length,
    components,
    density: n ? edges.length / n : 0,
    cyclic,
    forest,
    maxDegree,
    hubRatio: n ? maxDegree / n : 0,
    ring,
    lanes: graph.nodes.filter((x) => x.container && LANE_KINDS.has(x.kind ?? '')),
    depth: Math.max(0, ...level.values()) + 1,
  };
}

export interface Choice {
  algorithm: AlgorithmName;
  direction: Direction;
  why: string;
  /** runner-up worth scoring against the winner */
  alternative?: AlgorithmName;
}

/**
 * `hintDirection` is what `inferIntent` read off the drawing; it wins whenever
 * the chosen algorithm has a direction at all.
 */
export function chooseAlgorithm(graph: LayoutGraph, hintDirection?: Direction | null): Choice {
  const s = classify(graph);
  const dir = hintDirection ?? 'down';

  const laneChildren = new Set<string>();
  for (const n of graph.nodes) if (n.parent && s.lanes.some((l) => l.id === n.parent)) laneChildren.add(n.id);
  if (s.lanes.length >= 2 && laneChildren.size >= 2) {
    return {
      algorithm: 'swimlane',
      direction: hintDirection ?? 'right',
      why: `${s.lanes.length} lanes with ${laneChildren.size} shapes in them`,
      alternative: 'layered',
    };
  }

  if (s.nodes === 0) return { algorithm: 'grid', direction: dir, why: 'nothing to lay out' };
  if (s.edges === 0) {
    // nothing to rank and nothing to cross: a grid is the only honest answer
    return { algorithm: 'grid', direction: dir, why: 'no connectors, so nothing to rank' };
  }
  if (s.ring) {
    return { algorithm: 'circular', direction: dir, why: 'every shape has exactly two connectors: a ring', alternative: 'force' };
  }
  if (s.hubRatio >= 0.55 && s.nodes >= 6) {
    return { algorithm: 'radial', direction: dir, why: `one hub touches ${Math.round(s.hubRatio * 100)}% of the shapes`, alternative: 'force' };
  }
  if (s.forest && s.nodes >= 3) {
    return { algorithm: 'tree', direction: dir, why: 'the connectors form a tree', alternative: 'layered' };
  }
  if (!s.cyclic && s.density <= 2.2) {
    return { algorithm: 'layered', direction: dir, why: 'an acyclic flow, so it ranks into layers', alternative: 'tree' };
  }
  if (s.density > 1.6 || (s.cyclic && s.density > 1.1)) {
    return { algorithm: 'force', direction: dir, why: `a dense mesh (${s.density.toFixed(1)} connectors per shape)`, alternative: 'circular' };
  }
  return { algorithm: 'layered', direction: dir, why: 'a general graph; layers read best', alternative: 'force' };
}
