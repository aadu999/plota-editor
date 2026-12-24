/** Typed moves on the solve state and the composition search (A0 §4.5, Phase 6). See `docs/internal/architecture/A0-layout-compiler.md`. */
export type * from './types.ts';
export { aspectTerm, searchObjective, type ExtraTerms, type SearchObjective, type SearchObjectiveOptions } from './objective.ts';
export { across, along, centres, closureOf, expand, keepsSpacing, translate, translateEach, type Shifts } from './primitives.ts';
export { improve, judgeMove, type SearchBudget, type SearchResult } from './search.ts';
export { BUDGET, budgetFor, LARGE, LARGE_CHART, optimizeDoc, scaleBudget, STAGE_FALLBACK, WALK_BACK, type OptimizeOptions, type OptimizeResult, type SearchStage } from './optimize.ts';
export { improveDeep, type DeepOptions } from './search.ts';
export { DIAGNOSE_TOP, diagnosticFilter, FAMILIES_FOR, troublesOf, type Trouble, type TroubleType } from './troubles.ts';
export { changeRank, chooseSpine, chooseSpinePolar, mergeRank, moveRegion, moveSection, orientDecision, polarity, splitRank, STRUCTURAL, swapBlocks } from './structural.ts';
export { createReturnLane, FAMILIES, FOLD_WIDTH, foldSpine, moveBranch, moveHub, RETURN_LANE, SEARCH_ORDER, setTroubleFilter, SNAKE_ROWS, straightenSpine, structureOfGraph, troubled, troubleOf } from './generators.ts';
export { COMPOSITION_WEIGHTS, compositionCounts, compositionTerms, type CompositionCounts, type CompositionWeights } from './composition.ts';
