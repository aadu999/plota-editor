/**
 * The semantic graph IR of the layout compiler (A0, PR 1).
 *
 * "What exists", before anything is laid out: shapes with a role, a size, a
 * parent and their place in the source; connectors with their declared
 * direction, their label and how much they matter. Nothing here is geometry
 * the layout chose — sizes are the boxes the reader asked for, not positions.
 *
 * Invariants (checked by `validateSemanticGraph`, pinned by
 * `tests/compilerIR.test.mjs`):
 *
 *  - **topology preserved** (`00-pipeline.md`, "passes declare their topology
 *    effect"): every connector of the source is an edge here, with its own id
 *    — parallel edges stay separate and self-loops stay. `graphOfDoc` drops
 *    self-loops for the layout engine's sake; this IR does not, because a pass
 *    that cannot see a self-loop cannot leave room for it (WP-08).
 *  - **declared direction**: `from`/`to` are as written. A later phase that
 *    reverses an edge to break a cycle records it in its own state; the IR is
 *    never mutated.
 *  - **dense, stable indices**: `nodes[i].index === i` and
 *    `edges[i].index === i`; nodes and edges are in source order, so any
 *    iteration over them is deterministic.
 *  - **closed**: every edge end and every parent names a node of this graph.
 */

/**
 * What a shape *is* to the layout, not how it is drawn. Several shape kinds
 * share a role (a cylinder and a disk are both stores).
 */
export type NodeRole =
  | 'terminal'   // start / end / stop: where reading begins or ends
  | 'decision'   // a diamond: branches leave by its vertices (M22)
  | 'process'
  | 'data'       // input / output (parallelogram, document, display)
  | 'store'      // cylinder, database, queue
  | 'note'       // annotation, comment brace
  | 'actor'      // person, actor
  | 'container'  // a frame: group, lane, plane, subgraph
  | 'other';

/** How much a connector matters to the reading (drives weights in ranking and routing). */
export type EdgeImportance = 'primary' | 'normal' | 'secondary';

export interface SemanticNode {
  id: string;
  /** dense index, equal to the node's position in `SemanticGraph.nodes` */
  index: number;
  role: NodeRole;
  /** the shape kind as the document stores it */
  kind: string;
  label: string;
  /** the box the shape asks for, px (a container's is derived later: 0 here) */
  w: number;
  h: number;
  /** enclosing container's id, or null at the top level */
  parent: string | null;
  container: boolean;
  /** a locked shape is never moved by any phase */
  locked: boolean;
  /** position in the source (statement order for Mermaid, insertion order for a Doc) */
  order: number;
}

export interface SemanticEdge {
  id: string;
  /** dense index, equal to the edge's position in `SemanticGraph.edges` */
  index: number;
  /** declared source and target — never reversed in the IR */
  from: string;
  to: string;
  label: string | null;
  /** position in the source */
  order: number;
  /** arrowheads at both ends: the declared direction is a reading, not a flow */
  bidirectional: boolean;
  selfLoop: boolean;
  /** this edge's rank among edges with the same (from, to), in source order */
  parallelIndex: number;
  /** how many edges share this edge's (from, to) */
  parallelCount: number;
  importance: EdgeImportance;
  /** a style key the reader already derived (pass / fail / retry), if any */
  styleKey: string | null;
}

/** The declared reading direction; `down` when the source does not say. */
export type FlowDirection = 'down' | 'up' | 'right' | 'left';

export interface SemanticGraph {
  direction: FlowDirection;
  nodes: SemanticNode[];
  edges: SemanticEdge[];
  /** id → dense index */
  nodeIndex: ReadonlyMap<string, number>;
  edgeIndex: ReadonlyMap<string, number>;
  /** where the graph came from, for traces */
  source: 'flow' | 'doc' | 'test';
}

// ───────────────────────────────────────────────────────── analysis

/** One decision and its branches (M22/M23's unit). */
export interface DecisionGroup {
  decision: string;
  /** out-edges to other shapes, in source order */
  branches: { edge: string; to: string; label: string | null }[];
  /** branches that carry a label (Yes / No) */
  labelled: number;
}

/** A shape with many distinct partners on one side (a bus candidate, `routing/bus.ts`). */
export interface FanGroup {
  hub: string;
  /** the distinct partners, in source order of the first edge to each */
  partners: string[];
  edges: string[];
}

/** A maximal run of shapes each with exactly one way in and one way out. */
export interface Chain {
  /** the run, in flow order (every one in = out = 1) */
  nodes: string[];
  /** the shape feeding the first, and the one fed by the last (null on a pure cycle) */
  entry: string | null;
  exit: string | null;
  /** true when the run closes on itself */
  cycle: boolean;
}

/** A split whose branches meet again (single-entry/single-exit when `sese`). */
export interface Reconvergence {
  split: string;
  /** the split's immediate post-dominator */
  merge: string;
  /** true when the merge's immediate dominator is the split: a clean diamond region */
  sese: boolean;
}

export interface HierarchyInfo {
  /** container id → direct children, in source order ('' is the root) */
  children: ReadonlyMap<string, string[]>;
  /** node id → nesting depth (0 at the top level) */
  depth: ReadonlyMap<string, number>;
  /** edges whose ends are in different containers, with their lowest common container ('' the root) */
  crossing: { edge: string; lca: string }[];
}

export interface SemanticAnalysis {
  /** strongly connected components, each sorted by source order; listed in reverse topological order of the condensation (Tarjan) */
  sccs: string[][];
  /** node id → index into `sccs` */
  sccOf: ReadonlyMap<string, number>;
  /** components with more than one node, or one node with a self-loop */
  cyclic: number[];
  /** shapes nothing feeds / that feed nothing (self-loops ignored); containers excluded */
  sources: string[];
  sinks: string[];
  decisions: DecisionGroup[];
  fanOut: FanGroup[];
  fanIn: FanGroup[];
  chains: Chain[];
  reconvergences: Reconvergence[];
  /** node id → immediate dominator (from a virtual entry; absent for the roots) */
  idom: ReadonlyMap<string, string>;
  /** node id → immediate post-dominator (to a virtual exit; absent for the exits) */
  ipdom: ReadonlyMap<string, string>;
  hierarchy: HierarchyInfo;
}
