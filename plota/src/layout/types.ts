/**
 * The shared geometry model the layout half of the engine speaks.
 *
 * Everything below is plain data — no `Doc`, no store, no React — so every
 * algorithm in `src/layout/algorithms` is a pure function that unit-tests from
 * `node:test`. `graph.ts` is the only place that knows about `Doc`.
 *
 * The routing half (`src/engine/routing.ts`) consumes the *result* of a layout
 * run: `LayoutResult.positions` gives it final boxes, `LayoutResult.hints`
 * gives it the rank axis and per-edge span so orthogonal routing can pick
 * channels that agree with the placement. Neither half imports the other.
 */

import type { EdgeGeometry, StructureKind } from './structured.ts';

export type { EdgeGeometry, StructureKind };

// ───────────────────────────────────────────────────────── graph

export interface LayoutNode {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** container membership, mirrors `DNode.parent` */
  parent?: string | null;
  /** true for group/lane/plane/fragment */
  container?: boolean;
  /** locked shapes are hard-pinned and never moved */
  locked?: boolean;
  /** original shape kind, used by the classifier and the swimlane algorithm */
  kind?: string;
}

export interface LayoutEdge {
  id: string;
  from: string;
  to: string;
  /** importance summed over the connectors this edge stands for (A0 Phase 4); read only by an experimental rank strategy */
  weight?: number;
}

/** One flat level of the layout problem: the children of a single container. */
export interface LayoutGraph {
  nodes: LayoutNode[];
  edges: LayoutEdge[];
}

// ───────────────────────────────────────────────────────── options

export type Direction = 'down' | 'up' | 'right' | 'left';

export type AlgorithmName =
  | 'layered'
  | 'tree'
  | 'force'
  | 'radial'
  | 'circular'
  | 'grid'
  | 'orthogonal'
  | 'swimlane'
  | 'timeline';

export const ALGORITHMS: AlgorithmName[] = [
  'layered', 'tree', 'force', 'radial', 'circular', 'grid', 'orthogonal', 'swimlane', 'timeline',
];

export const ALGORITHM_LABEL: Record<AlgorithmName, string> = {
  layered: 'Hierarchical (layered)',
  tree: 'Tree',
  force: 'Force-directed',
  radial: 'Radial',
  circular: 'Circular',
  grid: 'Grid',
  orthogonal: 'Orthogonal',
  swimlane: 'Swimlane',
  timeline: 'Timeline',
};

export interface SpacingOptions {
  /** gap between two shapes inside one rank */
  nodeGap: number;
  /** gap between two ranks */
  rankGap: number;
  /** padding inside a container */
  padding: number;
  /** height of a container's title band */
  headerHeight: number;
}

export const DEFAULT_SPACING: SpacingOptions = {
  nodeGap: 56,
  rankGap: 84,
  padding: 26,
  headerHeight: 28,
};

export interface LayoutOptions {
  /** 'auto' asks `chooseAlgorithm` to pick from the graph's shape */
  algorithm?: AlgorithmName | 'auto';
  direction?: Direction;
  spacing?: Partial<SpacingOptions>;
  /** hard constraints — never violated by a successful run */
  constraints?: HardConstraint[];
  /** soft preferences — traded off against each other */
  preferences?: SoftPreference[];
  /**
   * Read the drawing the user already made and turn it into soft preferences
   * (alignment groups, flow direction, sibling clusters, modal spacing).
   * This is what makes "Tidy Up" feel like *their* diagram, tidied.
   */
  preserveIntent?: boolean;
  /** keep locked shapes exactly where they are (hard pins) */
  respectLocks?: boolean;
  /** lay each container's contents out on its own, bottom-up */
  containerAware?: boolean;
  /** translate the result so it sits where the old drawing sat */
  anchorToOriginal?: boolean;
  /** deterministic seed for the force layout */
  seed?: number;
  /** soft ceiling on iteration-heavy phases, ms */
  budgetMs?: number;
  originX?: number;
  originY?: number;
  /**
   * The page the result has to live on. A layout that runs off the sheet looks
   * ruined however few crossings it has, so the page is part of the quality
   * question, not a detail of presentation. `graph.ts` fills it in from the
   * document; a page-less caller keeps the old page-blind behaviour.
   */
  page?: { w: number; h: number };
  /**
   * What to do with a document whose structure a graph layout cannot express
   * (see `structured.ts`). The default refuses and says why, because that is
   * the only answer that is right for *every* caller — including ones that can
   * write node positions but not connector endpoints, which is exactly how a
   * sequence diagram gets shredded. `'rebuild'` opts into the structure's own
   * tidy and is only safe for a caller that applies `LayoutResult.edges` too.
   */
  structured?: 'refuse' | 'rebuild';
  /**
   * Coordinates along the rank in the layered algorithm (M21): `balanced`
   * (Brandes & Köpf, the default) or `relaxed` (the older median relaxation).
   */
  coordinates?: 'balanced' | 'relaxed';
  /** decision-aware layering in the layered algorithm (M22); see `BranchingOptions` */
  branching?: BranchingOptions;
}

/**
 * Decision-aware layering (M22): the standard flowchart conventions for a
 * shape whose branches leave by its vertices (a decision diamond).
 *
 * - each decision's south branch is chosen with the layout — the child it
 *   leads to sits on the decision's vertical (a fixed alignment in the
 *   balanced coordinates), its other children left and right of it, so the
 *   west, south and east vertices each carry one branch where they can;
 * - `lateral`: a leaf reached only from one decision may sit on the
 *   decision's own rank beside it, entered by a flat (same-rank) edge;
 * - `rows` (M23): a two- or three-way decision's outcomes stand on its own
 *   rank either side of it, whatever follows them going on below;
 * - `sinksLast`: sinks fed only by decisions go to the last rank, one row.
 *
 * Only `coordinates: 'balanced'` honours the alignments.
 */
export interface BranchingOptions {
  /** ids of the vertex shapes (decisions) */
  decisions: Set<string>;
  lateral?: boolean;
  /**
   * Decision rows (M23): a decision's two (or three) outcomes on its own rank,
   * one each side of it (flat edges), leaves or not; the flow resumes on the
   * next rank, the next decision centred under this one. Supersedes `lateral`.
   */
  rows?: boolean;
  sinksLast?: boolean;
  /** the room a flat branch `from → to` needs between the two shapes, px (its label), keyed `from to` */
  flatRoom?: Map<string, number>;
}

export const DEFAULT_OPTIONS: Required<Pick<LayoutOptions,
  'algorithm' | 'direction' | 'preserveIntent' | 'respectLocks' | 'containerAware' |
  'anchorToOriginal' | 'seed' | 'budgetMs' | 'originX' | 'originY'>> = {
  algorithm: 'auto',
  direction: 'down',
  preserveIntent: true,
  respectLocks: true,
  containerAware: true,
  anchorToOriginal: true,
  seed: 0x5eed,
  budgetMs: 1200,
  originX: 80,
  originY: 110,
};

// ───────────────────────────────────────────────────────── constraints

export type HardConstraint =
  /** never move this shape */
  | { type: 'pin'; id: string }
  /** `a`'s right edge stays left of `b`'s left edge */
  | { type: 'leftOf'; a: string; b: string; gap?: number }
  /** `a`'s bottom edge stays above `b`'s top edge */
  | { type: 'above'; a: string; b: string; gap?: number }
  /** these shapes stay adjacent — same rank, no stranger between them */
  | { type: 'together'; ids: string[] }
  /** this shape stays inside that container */
  | { type: 'inContainer'; id: string; container: string }
  /** identical centre-y */
  | { type: 'alignRow'; ids: string[] }
  /** identical centre-x */
  | { type: 'alignColumn'; ids: string[] };

export type SoftPreference =
  | { type: 'direction'; direction: Direction; weight?: number }
  | { type: 'alignRow'; ids: string[]; weight?: number }
  | { type: 'alignColumn'; ids: string[]; weight?: number }
  | { type: 'equalSpacing'; ids: string[]; axis: 'x' | 'y'; weight?: number }
  | { type: 'centered'; ids: string[]; axis: 'x' | 'y'; weight?: number }
  | { type: 'sibling'; ids: string[]; weight?: number }
  | { type: 'minimiseCrossings'; weight?: number }
  | { type: 'compact'; weight?: number }
  | { type: 'spacing'; nodeGap?: number; rankGap?: number; weight?: number };

export const weightOf = (p: { weight?: number }): number => p.weight ?? 1;

// ───────────────────────────────────────────────────────── result

export interface Placement {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** What the router needs to know about how the shapes were placed. */
export interface LayoutHints {
  algorithm: AlgorithmName;
  /** set when a rigid document structure placed the shapes instead */
  structure?: StructureKind;
  direction: Direction;
  /** the axis ranks advance along */
  rankAxis: 'x' | 'y';
  /** id → rank, for algorithms that have ranks */
  rank: Record<string, number>;
  /** id → order within its rank */
  order: Record<string, number>;
  spacing: SpacingOptions;
}

export interface QualityMetrics {
  /** pairs of edge segments that cross */
  crossings: number;
  /** total direction changes implied by the placement */
  bends: number;
  totalEdgeLength: number;
  meanEdgeLength: number;
  /** pairs of shapes whose boxes intersect */
  overlaps: number;
  overlapArea: number;
  /** 0..1 — share of shapes sharing an edge or centre line with another */
  alignmentScore: number;
  /** 0..1 — 1 when every neighbouring gap is the same */
  spacingConsistency: number;
  /** children outside their container, or containers overlapping */
  containerViolations: number;
  /** bounding-box aspect ratio, normalised to >= 1 */
  aspect: number;
  /** 0..1 — ink over bounding box */
  compactness: number;
  area: number;
  /**
   * Edge/shape pairs where a connector's straight run passes through a shape
   * that is neither of its ends. This is the single loudest kind of ugly — a
   * line struck through an unrelated card — and no other term here sees it:
   * crossings only compare lines with lines.
   */
  edgeOcclusions: number;
  /**
   * 0..1 — how much of the drawing lands on the page (1 = all of it). Always 1
   * when the caller gave no page size, so a page-less measurement scores the
   * same as it always did.
   */
  pageFit: number;
  /**
   * Edge labels sitting on top of a node box.
   *
   * `grep -n label src/layout/metrics.ts` used to return nothing: labels were
   * placed by `routing/labels.ts` on already-routed polylines, long after
   * scoring, so every collision a reader sees was invisible to the number that
   * chose the layout. This is the largest single gap between a score of 93.5
   * and a drawing that reads badly.
   *
   * 0 when the caller passed no `labels` — every existing call site keeps the
   * number it had.
   */
  labelNodeHits: number;
  /** Edge labels sitting on top of each other. See `labelNodeHits`. */
  labelLabelHits: number;
  /** 0..100 roll-up, higher is better */
  score: number;
}

/**
 * An edge label, as far as measurement is concerned.
 *
 * Deliberately not the real chip: the true geometry needs the router, which
 * needs a `Doc`. This is the cheap tier, for the inner candidate loop — a box
 * at a point along the straight centre-to-centre line. It **understates**
 * collisions, because the real router bends around obstacles and then
 * `planLabels` lifts the chip clear. Treat the counts as a floor.
 */
export interface LabelBox {
  /** `LayoutEdge.id` */
  edge: string;
  w: number;
  h: number;
  /** 0..1 along the edge; omitted = midpoint */
  t?: number;
}

/**
 * Which of the three answers the run gave.
 *
 * `algorithm` re-placed the shapes from the connectors; `tidied` kept the
 * arrangement the user drew and cleaned up its details; `unchanged` decided
 * the drawing was already the best of the candidates. The UI needs to tell
 * these apart: "0 shapes moved" reads as a broken button, while "already tidy"
 * is an answer.
 */
export type LayoutStrategy = 'algorithm' | 'tidied' | 'unchanged';

export interface LayoutResult {
  positions: Placement[];
  strategy: LayoutStrategy;
  hints: LayoutHints;
  before: QualityMetrics;
  after: QualityMetrics;
  /** how many shapes actually changed position */
  moved: number;
  /** mean distance a shape travelled, px */
  drift: number;
  /** hard constraints the run could not satisfy */
  violations: string[];
  elapsedMs: number;
  /**
   * New endpoint geometry for connectors a structured run carried with their
   * shapes. Only a sequence diagram produces these: its messages are pinned to
   * absolute points rather than to nodes, so moving an actor without them is
   * what leaves the arrows behind.
   */
  edges?: EdgeGeometry[];
  /**
   * Why the run declined to rearrange this document. Set instead of moving
   * anything; `positions` then holds the drawing exactly as it stands.
   */
  refusal?: string;
}
