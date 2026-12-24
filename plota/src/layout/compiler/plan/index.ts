/**
 * The layout plan (A0 Phase 9): features → capabilities → plan. The import
 * asks `planOfFlow` once per chart and every pass reads its decision from the
 * plan; `lastPlan` keeps the last one (tools, tests, "why this layout").
 */
import type { BuildOptions, FlowGraphIR } from '../../../io/mermaidFlowchart.ts';
import { compositionActive, structuralStageCount } from '../moves/compose.ts';
import { graphFeatures } from './features.ts';
import { planLayout } from './planner.ts';
import type { LayoutPlan } from './types.ts';

export type * from './types.ts';
export { graphFeatures, type MeasuredFeatures } from './features.ts';
export { explainPlan, planLayout, planName, planRepresentation, type PlanContext } from './planner.ts';
export { ARRANGE_ROUTINGS, CAPABILITIES, PROFILE, VIEWS_AUTO } from './profile.ts';

let last: LayoutPlan | null = null;
/** The plan of the last chart the import planned. */
export const lastPlan = (): LayoutPlan | null => last;

let override: ((p: LayoutPlan) => LayoutPlan) | null = null;
/**
 * Install a plan rewriter (tools measure alternative plans with it; the product never sets it);
 * returns the previous one.
 */
export function setPlanOverride(f: ((p: LayoutPlan) => LayoutPlan) | null): ((p: LayoutPlan) => LayoutPlan) | null {
  const was = override; override = f; return was;
}

/** The plan for a parsed flowchart under the reader's options and the tool switches installed (no side effect). */
export function planOf(ir: FlowGraphIR, options: BuildOptions): LayoutPlan {
  const p = planLayout(graphFeatures(ir), { options, optimiserInstalled: compositionActive(), structuralStages: structuralStageCount() });
  return override ? override(p) : p;
}

/** `planOf`, kept as the import's last plan. */
export function planOfFlow(ir: FlowGraphIR, options: BuildOptions): LayoutPlan {
  last = planOf(ir, options);
  return last;
}
