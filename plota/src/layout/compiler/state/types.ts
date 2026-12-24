/**
 * The solve state of the layout compiler (A0 §4.4, PR 1.3): one object that
 * every phase reads and every move edits — structure, placement, ports,
 * routes, labels, page, the objective and the trace.
 *
 * Indices are dense: a `NodeIx` is `SemanticNode.index` and an `EdgeIx` is
 * `SemanticEdge.index`, so per-node and per-edge quantities live in typed
 * arrays and every loop over them runs in source order (A0 §3.6).
 *
 * Deviations from the §4.4 sketch, each additive (recorded in A0 §10):
 *  - `PortAssignment.side` keeps a corner port exactly (a `Face` cannot);
 *  - `LabelState` chips carry the spot they were planned at (`t`, offset),
 *    so a re-routed connector's chip can be re-seated without re-planning;
 *  - `PageState.sheet` is the document's page size, written back by `emit/`;
 *  - `PageState.outside` and `RoutingState.framesOutside` hold what the page
 *    and the border-ride count read from elements the IR does not own
 *    (hidden frames, free-ended messages), so they can be re-measured from
 *    the state alone (PR 3.3);
 *  - `LabelState.index` (PR 3.4) measures every chip of the drawing, and
 *    `LabelState.outside` holds the chips, shapes and routes it reads that
 *    the IR does not own, for a from-scratch re-measure.
 */
import type { PortSide, Vec } from '../../../engine/types.ts';
import type { LabelSpot } from '../../../routing/labels.ts';
import type { SemanticAnalysis, SemanticGraph } from '../ir/types.ts';
import type { Band, PenaltyVector } from '../objective/penalty.ts';
import type { CrossingIndex } from '../routing/crossingIndex.ts';
import type { OverlapIndex } from '../routing/overlapIndex.ts';
import type { LabelIndex } from '../labels/labelIndex.ts';

export interface Box { x: number; y: number; w: number; h: number }

export type NodeIx = number;           // SemanticNode.index; dummies are ≥ graph.nodes.length
export type EdgeIx = number;           // SemanticEdge.index

export interface StructuralState {
  /** per EdgeIx: 1 when the edge runs against the ranks (S1 reversed it, or read back so) */
  reversed: Uint8Array;
  /** per NodeIx (dummies included); -1 for a container, which has no rank */
  rank: Int32Array;
  /** order within each rank, rank 0 at the source side of the declared direction */
  layers: NodeIx[][];
  /** S3: the dummy chain of a long edge (empty when read back from a Doc: Phase 4) */
  segments: Map<EdgeIx, NodeIx[]>;
  /** same-rank edges (decision rows, lateral leaves) */
  flat: Set<EdgeIx>;
  rows: { decision: NodeIx; before: NodeIx | null; after: NodeIx | null; south: NodeIx | null }[];
  /** fixed vertical alignments for B&K (M22): decision → the child centred under it */
  forced: Map<NodeIx, NodeIx>;
}

export interface GridOccupancy {
  pitch: number;                                   // px per column/row unit
  cols: Float64Array; rows: Float64Array;          // variable widths/heights (dynamic expansion)
  cellOf: Int32Array;                              // NodeIx → packed (col, row)
  occupant(col: number, row: number): NodeIx | -1;
  corridor(axis: 'h' | 'v', index: number): { width: number; traffic: number };
}

export interface PlacementState {
  /** per NodeIx, containers included */
  x: Float64Array; y: Float64Array; w: Float64Array; h: Float64Array;
  /** Phase 5 */
  grid: GridOccupancy | null;
}

export type Face = 'n' | 'e' | 's' | 'w';

export interface PortAssignment {
  face: Face;
  /** this end's place among the ends on its (shape, face), in edge order; `of` of them */
  slot: number; of: number;
  /** the router may slide the end along its face (`EdgeEnd.soft`) */
  soft: boolean;
  vertex?: Face;
  /** the exact side when the document pins a corner port (`ne`, …): lossless read-back */
  side?: PortSide;
}

/** Ends with a pinned face. An end with no entry floats: its side is chosen live. */
export interface PortState { ends: Map<string /* `${EdgeIx}:from|to` */, PortAssignment> }

export interface RoutingState {
  routes: Map<EdgeIx, Vec[]>;
  failed: Set<EdgeIx>;
  crossings: CrossingIndex;
  /** shared tracks, doubled lines, border rides (PR 3.2) */
  overlaps: OverlapIndex;
  /** frames the IR does not hold (hidden ones), still measured against for border rides */
  framesOutside: Box[];
  /** per corridor: history cost (PathFinder) — Phase 7; empty until then */
  congestion: Float64Array;
}

export interface LabelChip {
  x: number; y: number; w: number; h: number;
  lifted: boolean;
  /** where along its route the chip was planned, and its offset (`planLabels`) */
  spot: LabelSpot;
}
export interface LabelState {
  chips: Map<EdgeIx, LabelChip>;
  /** chips against shapes, routes and each other (PR 3.4), over the whole drawing */
  index: LabelIndex;
  /** what the index reads that the IR does not own: passthrough chips, solid shapes and routes */
  outside: {
    chips: { id: string; rect: Box; from?: string; to?: string; lifted: boolean }[];
    nodes: { id: string; rect: Box }[];
    routes: { id: string; points: Vec[] }[];
  };
}

export interface PageState {
  /** the content box: shapes and routes, as the objective reads the page */
  box: { x: number; y: number; w: number; h: number };
  aspect: number;
  /** the document's page size */
  sheet: { w: number; h: number };
  /** the extent of what the IR does not hold but the page reads (passthrough shapes and routes); null when nothing */
  outside: { x0: number; y0: number; x1: number; y1: number } | null;
}

export interface Dirty {
  structure: boolean; nodes: Set<NodeIx>; ports: Set<string>; routes: Set<EdgeIx>; labels: Set<EdgeIx>; page: boolean;
}

// ───────────────────────────────────────────── moves, trace and budget (A0 §4.5)

export type MoveKind =
  | 'swapInRank' | 'siftNode' | 'translateBlock' | 'alignChain' | 'foldChain' | 'compactBranch'
  | 'mirrorRow' | 'recentreFan' | 'straightenLongEdge' | 'reassignPort' | 'rerouteEdge'
  | 'ripUpReroute' | 'moveCorridor' | 'relabel'
  // the composition families (PR 6.3–6.7) and a plain translation (tests, tools)
  | 'moveBranch' | 'moveHub' | 'straightenSpine' | 'createReturnLane' | 'foldSpine' | 'translate'
  // the structural families (PR 8.1–8.7)
  | 'changeRank' | 'swapBlocks' | 'splitRank' | 'mergeRank' | 'orientDecision' | 'chooseSpine' | 'moveRegion' | 'moveSection';

/** Restores the state bit for bit (A0 §3.4). */
export type Undo = () => void;

export interface Budget { steps: number; ms: number; used: { steps: number; ms: number } }

export interface TraceEntry {
  step: number; move: string; kind: MoveKind; before: Band | null; accepted: boolean;
  delta: Partial<Record<Band, number>>;
}

/**
 * The compilation trace (WP-12/14 minimal): the moves the search made, and
 * for every emitted element the chain of keys that produced it — its IR
 * origin first (`ir:node:<index>`, `ir:edge:<index>`), then each step that
 * placed it. An element the solver does not own is `passthrough:<reason>`.
 */
export interface Trace { entries: TraceEntry[]; provenance: Map<string /* element id */, string[] /* move keys */> }

export interface SolveState {
  readonly graph: SemanticGraph; readonly analysis: SemanticAnalysis;
  structure: StructuralState; placement: PlacementState; ports: PortState;
  routing: RoutingState; labels: LabelState; page: PageState;
  penalty: PenaltyVector; dirty: Dirty; trace: Trace; budget: Budget;
}
