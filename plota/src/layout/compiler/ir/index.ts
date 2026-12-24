/** The layout compiler's semantic graph IR (A0 PR 1). See `docs/internal/architecture/A0-layout-compiler.md`. */
export type * from './types.ts';
export { buildSemanticGraph, validateSemanticGraph, roleOf, type RawEdge, type RawNode } from './build.ts';
export { declaredDirection, semanticGraphOfDoc, semanticGraphOfFlow, flowDirection } from './adapters.ts';
export { analyzeSemantics, stronglyConnected, immediateDominators, FAN_MIN, CHAIN_MIN } from './analyze.ts';
export { spineOf, SPINE_WEIGHT, type Spine, type SpineComponent } from './spine.ts';
export { structuralRoles, type StructuralRoles } from './roles.ts';
