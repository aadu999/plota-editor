/** Placement phases of the layout compiler (A0 Phase 5): grid occupancy, corridors, expansion. */
export { buildGrid, copyPlacement, Grid, GRID_TOLERANCE, type GridAxis, type GridLine } from './grid.ts';
export { CORRIDOR_MARGIN, corridorNeeds, estimateTraffic, widenCorridors } from './corridors.ts';
