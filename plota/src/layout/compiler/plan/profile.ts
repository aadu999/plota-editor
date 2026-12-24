/**
 * The declared capabilities of the layout components and the `export`
 * profile's numbers (A0 Phase 9, PR 9.1). Before this file the same numbers
 * were thresholds scattered over the import (`FRAMELESS_MAX`, `FRAMED_MAX`,
 * `FINISH_SHAPES`, `LARGE_EDGES`, `LARGE_CHART`, `MACRO_SECTIONS`,
 * `COMPACT_SECTIONS`, `BALANCED_MAX_SECTIONED`, `BALANCED_FULL_SHAPES`, the
 * twelve-section line…); they are kept here, each with the measurement that
 * set it, and the old names re-export them. Every value is ours, by
 * measurement on our corpus (the PR cited); none is from another product.
 *
 * Nothing here depends on the import, so the planner, the import and the
 * optimiser can all read it.
 */
import type { LayoutCapability } from './types.ts';

/** The `export` profile: the numbers the planner decides with. */
export const PROFILE = {
  name: 'export',
  /**
   * Past this many connectors a chart is *large*: the import trades judged refinements for time —
   * one finishing order, cheap diamond-vertex scoring, the optimiser's large budget and no
   * structural stages (measured on `phm`, 157 connectors: A0 §10 PR 6.8, PR 8.10).
   */
  largeConnectors: 100,
  /**
   * Past this many top-level sections the finishing candidates are cut to their first ones and
   * the optimiser does not run (measured on `aircraft` and `gen-arch-c`: +450 and +40 ms, no
   * review gain — A0 §10 PR 6.8).
   */
  manySections: 12,
} as const;

/**
 * Past this a chart is *very large* (LAYOUT-ROBUST-1): the import draws it the plain way — one
 * ranked placement, relaxed coordinates, no judged variant, section arrangement, portfolio,
 * optimiser, seating, fan buses or loop re-facing — because each of those routes the whole
 * drawing again and a routing grows faster than the chart. Measured: a 500-shape chart in 100
 * sections took 650 s, 500 shapes with 1 030 connectors 450 s. Set above everything measured
 * on the review set (90 shapes), the 300-shape framed budget chart (315 connectors) and PHM
 * (423 shapes, 157 connectors), none of which it changes.
 */
export const VERY_LARGE = { shapes: 600, connectors: 320 } as const;

/**
 * Under `views: 'auto'` a sectioned chart is split into views when it is past the single drawing's
 * limit: more shapes or more connectors than this (A0 PR 9.3 — the threshold is set there by
 * measurement).
 */
export const VIEWS_AUTO = { shapes: 80, connectors: 100 } as const;

/**
 * The components and the domains they are measured to pay for. The planner reads these; nothing
 * else should hold a size threshold for the Mermaid import.
 */
export const CAPABILITIES = {
  /** A0 PR 7.2 */
  compiler: {
    id: 'compiler', what: "the compiler's constructor (frameless), judged against the legacy drawing",
    maxShapes: 22, maxSections: 12,
    measured: 'past 22 frameless shapes it verified better on none of the 84 (incident, gen-flow-a, the large runbook, CI/CD and org charts) and only cost the import its construction and two reviews (A0 §10 PR 7.2)',
  },
  /** A0 PR 7.2 */
  hierarchical: {
    id: 'hierarchical', what: "the compiler's hierarchical composition of frames, judged against the legacy drawing",
    maxShapesFramed: 40, maxSections: 12,
    measured: 'past 40 framed shapes it verified better on none of the 84 (gen-arch-*, aircraft, the large microservice and swimlane charts) (A0 §10 PR 7.2)',
  },
  /** A0 PR 6.8 (bounded as the finishing pass is) */
  optimiser: {
    id: 'optimiser', what: 'the composition optimiser on the finished drawing',
    maxShapes: 120, maxSections: 12,
    measured: 'bounded as finishing is; past twelve sections no review gain at +40..+450 ms (aircraft, gen-arch-c; A0 §10 PR 6.8)',
  },
  /** A0 PR 8.10 */
  structural: {
    id: 'structural', what: 'the structural stages after the greedy stage',
    maxConnectors: PROFILE.largeConnectors,
    measured: 'on phm (157 connectors) no structural move verified, +4 s (A0 §10 PR 8.10)',
  },
  /** M16 */
  finishing: {
    id: 'finishing', what: 'the finishing pass (seating by outside partners, alignment)',
    maxShapes: 120,
    measured: 'each candidate is a routing of the whole document; on the 300-shape chart it more than doubled the import, 2.5 → 5.9 s (M16)',
  },
  /** M16: both orders finished and judged */
  bothOrders: {
    id: 'bothOrders', what: 'both finishing orders (seated first, reordered first) finished and judged',
    maxConnectors: PROFILE.largeConnectors,
    measured: 'past the large-chart line one order is finished, for time (M16); the twelve-section bound it also had was lifted by measurement (A0 PR 9.1b: gen-arch-c 4.64 → 3.93, +0.14 s; aircraft and the two 14-section microservice charts unchanged)',
  },
  /** M21 */
  balanced: {
    id: 'balanced', what: 'balanced coordinates (Brandes & Köpf) built beside the relaxed ones and judged',
    maxShapes: 120, maxShapesFramed: 48,
    measured: 'a sectioned chart past 48 shapes builds relaxed only: the second arrangement took aircraft ~1.0 → ~1.6 s, past the compact budget (M21); frameless bounded as finishing',
  },
  /** M22, M21 */
  variants: {
    id: 'variants', what: 'decision variants built, and both coordinate builds finished before the verdict',
    maxShapesFramed: 32,
    measured: 'each finishing is a few whole routings (ecommerce, 27 shapes, ~0.75 s); past 32 framed shapes the arrangements are judged unfinished (M21/M22)',
  },
  /** M21 swap */
  swap: {
    id: 'swap', what: 'balanced interiors on a finished relaxed document',
    maxShapes: 120, maxSections: 12,
    measured: 'a routing of the whole document: bounded as finishing is, and past twelve sections for its budget (aircraft never took it) (M21)',
  },
  /** M20 */
  macro: {
    id: 'macro', what: 'the macro arrangement of sections',
    minSections: 5, maxSections: 24, maxShapes: 120,
    measured: 'proposed from five top-level sections (M20); bounded as finishing is',
  },
  /** M13 */
  compact: {
    id: 'compact', what: 'section line breaks (on by default)',
    minTopItems: 4, maxTopItems: 24, defaultMaxTopItems: 16,
    measured: 'up to 16 top-level items it costs at most a few hundred milliseconds; a bigger chart (to 24) asks for it explicitly (M13)',
  },
  /** A0 PR 9.2–9.3 */
  views: {
    id: 'views', what: 'an overview (sections as blocks) and one linked detail page per section',
    minSections: 2, maxShapes: VIEWS_AUTO.shapes, maxConnectors: VIEWS_AUTO.connectors,
    measured: 'decomposition needs two top-level sections; under `auto` a chart is split only past the single drawing\'s measured limit (`VIEWS_AUTO`, A0 PR 9.3)',
  },
} as const satisfies Record<string, LayoutCapability>;

/** Routings the arrangement search may spend: ~35 ms each on the largest charts (M20). */
export const ARRANGE_ROUTINGS = { normal: 10, manySections: 3 } as const;
