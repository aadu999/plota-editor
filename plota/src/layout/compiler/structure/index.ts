/** Structure phases of the layout compiler (A0 Phase 4): rank strategies and ordering refinements. */
export { minWidthOf, minWidthRanks, networkSimplexRanks, weightedRanks, type RankEdge } from './rank.ts';
export { crossingFloor, EXACT_MAX, exactSmallLayers, siftLayers } from './order.ts';
