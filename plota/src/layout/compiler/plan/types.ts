/**
 * The layout plan (A0 Phase 9, PR 9.1): what drawing Plota decides to make
 * *before* it decides where the boxes go. Three declarative layers:
 *
 *  - `GraphFeatures` — what is measured on the chart (size, density, cycles,
 *    fan-out, longest path, labels, containers, frames, decisions);
 *  - `LayoutCapability` — what each component (a constructor, the
 *    optimiser, a finishing pass) is measured to pay for, as a declared
 *    domain of features;
 *  - `LayoutProfile` — the budget profile's numbers (what `export` spends);
 *
 * and the planner (`planner.ts`) derives a `LayoutPlan` from them, with a
 * trace of every decision and the measured value and bound that decided it
 * (the seed of "why this layout", A0 §8.2 PR 9.4).
 */

/** What is measured on a chart before any layout (`features.ts`). */
export interface GraphFeatures {
  /** shapes the reader declared (`ir.nodes`, a subgraph id used as a shape included) */
  shapes: number;
  /** connectors whose two ends exist (what the document draws) */
  connectors: number;
  /** containers (subgraphs), at any depth */
  containers: number;
  /** top-level containers: what the costlier passes are bounded by */
  sections: number;
  /** top-level items: sections and loose shapes */
  topItems: number;
  /** deepest container nesting (0: frameless; 1: sections only) */
  depth: number;
  /** connectors per shape */
  density: number;
  /** shapes on a directed cycle (in a strongly connected component of two or more) */
  cyclic: number;
  /** `cyclic` / shapes */
  cycleDensity: number;
  /** most connectors leaving one shape */
  maxFanOut: number;
  /** longest path in shapes through the condensation (cycles contracted) */
  longestPath: number;
  /** connectors with a label */
  labelled: number;
  /** `labelled` / connectors */
  labelDensity: number;
  /** shapes inside some container */
  framed: number;
  /** `framed` / shapes */
  frameDensity: number;
  /** decision shapes (diamonds) */
  decisions: number;
  /** connectors between two different top-level sections (or a section and a loose shape) */
  crossSection: number;
  /** top-level subgraphs participating in at least one bidirectional subgraph pair */
  bidirectionalSubgraphs?: number;
}

/** The constructors the plan can name: the legacy layered build, the compiler's (frameless), the compiler's hierarchical composition (frames). */
export type Construction = 'legacy' | 'compiler' | 'hierarchical';
/** How the composition optimiser searches (`moves/`): none, one greedy stage, greedy then the structural stages, or a bounded non-greedy stage. */
export type OptimiserPolicy = 'none' | 'greedy' | 'staged' | 'deep';
/** One drawing, or an overview with one detail view per section (Phase 9, PR 9.2: `views/`). */
export type Representation = 'single' | 'overview-detail';

/** A component's declared domain: the features it is measured to pay for (ours, by measurement; every bound cites its PR). */
export interface LayoutCapability {
  id: string;
  /** what it is */
  what: string;
  /** largest chart, in shapes (separately for framed charts when they differ) */
  maxShapes?: number;
  maxShapesFramed?: number;
  /** most top-level sections */
  maxSections?: number;
  /** fewest top-level sections */
  minSections?: number;
  /** most connectors */
  maxConnectors?: number;
  /** most top-level items */
  maxTopItems?: number;
  /** fewest top-level items */
  minTopItems?: number;
  /** most top-level items for the component to run unasked (it may be asked for up to `maxTopItems`) */
  defaultMaxTopItems?: number;
  /** why the bounds are where they are */
  measured: string;
}

/** A search budget, as `moves/optimize.ts` spends it. */
export interface PlanBudget { steps: number; routed: number }

/** One decision of the plan, for the trace: what was chosen, and the measured value against the bound that decided it. */
export interface PlanStep {
  decision: string;
  choice: string;
  because: string;
}

export interface LayoutPlan {
  /** a short name for the plan (its class): `<representation>/<construction>/<optimiser>[/large]` */
  name: string;
  representation: Representation;
  /** the constructor that builds the drawing, and the one judged against it (null: none) */
  construction: { primary: Construction; challenger: Construction | null };
  /** the rank strategy of each constructor (declared: the constructors fix them today) */
  ranking: { primary: string; challenger: string | null };
  /** the in-rank ordering of each constructor (declared) */
  ordering: { primary: string; challenger: string | null };
  /** coordinates along the rank (M21): both built and judged, or relaxed alone */
  coordinates: 'judged' | 'relaxed';
  /** M22 decision variants built and judged; and both coordinate builds finished before the verdict */
  variants: boolean;
  /** the legacy arrangement passes */
  arrangement: {
    /** M20 macro arrangement of sections proposed */
    macro: boolean;
    /** M13 line breaks of sections (the default; `compactSections` overrides) */
    compact: boolean;
    /** M16 finishing: off, one order finished, or both orders finished and judged */
    finishing: 'off' | 'one-order' | 'both-orders';
    /** M21 balanced interiors on a relaxed build */
    swap: boolean;
    /** whole-drawing finishing candidates bounded as past twelve sections */
    bounded: boolean;
    /** routings the arrangement search may spend */
    arrangeRoutings: number;
  };
  /** the composition optimiser */
  optimiser: { policy: OptimiserPolicy; budget: PlanBudget | null; stages: number; stageBudget: PlanBudget | null };
  /** routing: orthogonal everywhere; large charts score diamond vertices cheaply */
  routing: { mode: 'orthogonal'; cheapDiamondPorts: boolean };
  /** the profile the plan was made under, and whether the chart is past its large-chart line */
  budget: { profile: string; large: boolean };
  features: GraphFeatures;
  trace: PlanStep[];
}
