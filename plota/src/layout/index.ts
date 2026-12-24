/**
 * The layout half of the geometry engine.
 *
 * Public surface, deliberately small:
 *
 *   runLayout(graph, options)   pure: a graph in, placements + quality out
 *   layoutDoc(doc, options)     the same run, straight off an editor document
 *   applyLayoutTo(doc, result)  write it back, inside one `mutate()`
 *   measureDoc(doc)             the quality readout with no layout run
 *   chooseAlgorithm(graph)      what one-click Tidy Up would pick, and why
 *   detectStructure(doc)        a rigid structure a graph layout cannot express
 *
 * The routing half (`src/engine/routing.ts`) composes with this through
 * `LayoutResult.hints`: the rank axis, per-node rank and order, and the spacing
 * that was actually used. Layout never touches connectors; routing never moves
 * shapes.
 */
export { runLayout, layoutLevel, topLevelGraph } from './engine.ts';
export { hierarchyOf } from './hierarchy.ts';
export type { Hierarchy } from './hierarchy.ts';
export { tidyInPlace, repackLevel } from './tidy.ts';
export { detectStructure, sequenceTidy, REFUSAL } from './structured.ts';
export type { StructureKind, StructuredPlan, EdgeGeometry } from './structured.ts';
export { chooseAlgorithm, classify, LANE_KINDS } from './choose.ts';
export { inferIntent, clusterBy, modalGap } from './infer.ts';
export { refine, separateBoxes } from './constraints.ts';
export {
  measure, metricLines, countCrossings, countBends, countOverlaps,
  alignmentScore, spacingConsistency, containerViolations, segmentsCross,
  countEdgeOcclusions, segmentHitsRect, pageFit,
} from './metrics.ts';
export {
  graphOfDoc, layoutDoc, applyLayoutTo, measureDoc, positionMap, pageOf, SKIP_KINDS,
} from './graph.ts';
export { layered, assignRanks, findBackEdges, bilayerCrossings } from './algorithms/layered.ts';
export { tree, forestOf } from './algorithms/tree.ts';
export { force, prng, separate } from './algorithms/force.ts';
export { radial } from './algorithms/radial.ts';
export { circular, circularCrossings } from './algorithms/circular.ts';
export { grid, orthogonal } from './algorithms/grid.ts';
export { swimlane, timeline, flowRanks } from './algorithms/swimlane.ts';
export * from './types.ts';
