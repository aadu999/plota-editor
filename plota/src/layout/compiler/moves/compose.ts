/**
 * The composition optimizer on the import path (A0 PR 6.8): the families
 * experiment C kept (`SEARCH_ORDER`), run on the import's finished drawing —
 * pasted Mermaid, imported files and Tidy all end in `docOfFlowIR` — under
 * the deterministic budget `budgetFor`, and shipped only when the review
 * prefers the result (`optimizeDoc`). A module switch lets tools measure with
 * it off or with another family list; the product never sets it.
 */
import type { Doc } from '../../../engine/types.ts';
import { COMPOSITION_WEIGHTS, compositionTerms } from './composition.ts';
import { SEARCH_ORDER } from './generators.ts';
import { BUDGET, budgetFor, LARGE_CHART, optimizeDoc, scaleBudget, type SearchStage } from './optimize.ts';
import type { SearchBudget } from './search.ts';
import type { LayoutPlan } from '../plan/types.ts';
import { changeRank, moveRegion, moveSection, swapBlocks } from './structural.ts';
import type { MoveGenerator } from './types.ts';

/**
 * The structural stage (A0 PR 8.10): where the shipped families stop, the
 * structural families that survived experiment C, one at a time in this
 * order, each with `STRUCTURAL_SHARE` of the first stage's budget, moves
 * generated only from the regions of the worst troubles (`troubles.ts`,
 * PR 8.8). Measured on the 79 (A0 §10): review 4.92 -> 4.82, no diagram
 * worse; one shared budget instead lost what the five found (4.95).
 */
export const STRUCTURAL_ORDER: readonly MoveGenerator[] = [moveSection, moveRegion, changeRank, swapBlocks];
export const STRUCTURAL_SHARE = 0.34;
let structural: readonly MoveGenerator[] | null = STRUCTURAL_ORDER;
/** Install the structural stage's families (null: none); returns the previous list. For tools and tests. */
export function setStructuralStage(gens: readonly MoveGenerator[] | null): readonly MoveGenerator[] | null {
  const was = structural; structural = gens; return was;
}
/** The budget of each structural stage for a chart of `connectors` connectors. */
export function structuralBudget(connectors: number): SearchBudget {
  // the routed share is of the small-chart budget even past `LARGE_CHART` (the large budget is paid for
  // by the finishing it bounds there, not by these stages; measured on phm: +8 s with the large one)
  const full = budgetFor(connectors);
  return scaleBudget({ steps: full.steps, routed: Math.min(full.routed, BUDGET.routings * connectors + BUDGET.routedMin) }, STRUCTURAL_SHARE);
}
/** How many structural stages are installed. */
export const structuralStageCount = (): number => (structural ?? []).length;
const stagesOf = (b: SearchBudget): SearchStage[] => (structural ?? []).map((g) => ({ gens: [g], budget: b, diagnostic: true }));
/** The stages after the first for a chart of `connectors` connectors (tools; the import's come from its plan). */
export function structuralStages(connectors: number): SearchStage[] {
  // not past `LARGE_CHART` connectors (measured on phm, 157: no structural move verified, +4 s)
  if (connectors > LARGE_CHART) return [];
  return stagesOf(structuralBudget(connectors));
}

let families: readonly MoveGenerator[] | null = SEARCH_ORDER;
/** Install the families the import runs (null: off); returns the previous list. For tools and tests. */
export function setComposition(gens: readonly MoveGenerator[] | null): readonly MoveGenerator[] | null {
  const was = families; families = gens; return was;
}

/** Does the import compose (a family list is installed)? The import bounds its whole-drawing finishing candidates when it does. */
export const compositionActive = (): boolean => !!families && families.length > 0;

/**
 * The import's finished document, composed under its plan's optimiser (A0 PR 9.1: the policy, the
 * budget and the stages are the planner's); the same document when nothing verified better.
 */
export function composeDoc(doc: Doc, dir: string | undefined, plan: LayoutPlan['optimiser']): Doc {
  if (!families || !families.length || plan.policy === 'none' || !plan.budget) return doc;
  const stages = plan.policy === 'staged' && plan.stageBudget ? stagesOf(plan.stageBudget) : [];
  return optimizeDoc(doc, { dir, gens: families, steps: plan.budget, extra: (s) => compositionTerms(s, COMPOSITION_WEIGHTS), stages }).doc;
}
