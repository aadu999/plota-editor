/** The layout compiler's solve state (A0 §4.4, PR 1.3). See `docs/internal/architecture/A0-layout-compiler.md`. */
export type * from './types.ts';
export { buildSolveState, emptyDirty, emptyTrace, endKey, flowAxis, structureOf, type BuildStateOptions } from './build.ts';
export {
  irEdgeKey, irNodeKey, irOrigin, passthroughEdge, passthroughNode, provenanceOf, seedProvenance, traceJSON,
  STEP_EMIT_DOC, STEP_EMIT_SCENE, STEP_STATE_DOC,
} from './trace.ts';
export {
  chipOn, edgesAt, framesOf, markMoved, measureState, moveNode, pageBoxOf, readState, refresh,
  type Refreshed, type Reroute, type StateMeasures,
} from './dirty.ts';
