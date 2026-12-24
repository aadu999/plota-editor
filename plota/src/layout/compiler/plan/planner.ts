/**
 * The planner (A0 Phase 9, PR 9.1): from the measured features and the
 * declared capabilities, which drawing to make and how to search for it —
 * the representation, the constructors (and the one judged against the
 * primary), the arrangement passes, the optimiser's policy and budget —
 * with a trace that says, for every decision, the measured value and the
 * bound that decided it.
 *
 * PR 9.1 replaces the thresholds the import read in five modules with this
 * one function and changes no choice: every chart of the corpus, the review
 * set, Alpha's sets and PHM imports byte-identical (`tools/compiler/identity.mjs`).
 */
import type { BuildOptions } from '../../../io/mermaidFlowchart.ts';
import { budgetFor } from '../moves/optimize.ts';
import { structuralBudget } from '../moves/compose.ts';
import type { MeasuredFeatures } from './features.ts';
import { ARRANGE_ROUTINGS, CAPABILITIES as C, PROFILE } from './profile.ts';
import type { Construction, GraphFeatures, LayoutPlan, OptimiserPolicy, PlanStep, Representation } from './types.ts';

/** What the planner reads besides the features: the reader's options, and the tool switches installed. */
export interface PlanContext {
  options: Pick<BuildOptions, 'compose' | 'construct' | 'compactSections' | 'macro' | 'seat' | 'coordinates' | 'branching'>;
  /** the optimiser's families are installed (`compositionActive()`; tools turn it off) */
  optimiserInstalled: boolean;
  /** how many structural stages are installed (`setStructuralStage`) */
  structuralStages: number;
}

const RANKING: Record<Construction, string> = {
  legacy: 'longest-path (layered)',
  compiler: 'network-simplex over edge-role contracts',
  hierarchical: 'network-simplex per frame, frames bottom-up',
};
const ORDERING: Record<Construction, string> = {
  legacy: 'median + transpose (judged variants)',
  compiler: 'barycentre + sifting + exact small layers',
  hierarchical: 'barycentre + sifting + exact small layers, ports between frames',
};

export function planLayout(f: MeasuredFeatures, ctx: PlanContext): LayoutPlan {
  const o = ctx.options;
  const trace: PlanStep[] = [];
  const step = (decision: string, choice: string, because: string): void => { trace.push({ decision, choice, because }); };
  const framed = f.containers > 0;
  const large = f.connectors > PROFILE.largeConnectors;
  const many = f.topFrames > PROFILE.manySections;
  step('budget', large ? 'large' : 'normal', `${f.connectors} connectors ${large ? '>' : '≤'} ${PROFILE.largeConnectors} (the large-chart line)`);

  // ── construction: the legacy layered build, and the compiler's judged against it inside its domain
  const cap = framed ? C.hierarchical : C.compiler;
  const capMax = framed ? C.hierarchical.maxShapesFramed : C.compiler.maxShapes;
  const eligible = f.sections <= cap.maxSections && f.shapes <= capMax;
  const kind: Construction = framed ? 'hierarchical' : 'compiler';
  let primary: Construction = 'legacy', challenger: Construction | null = null;
  if (o.construct === 'legacy') step('construction', 'legacy', 'forced (construct: legacy)');
  else if (o.construct === 'compiler') { primary = kind; step('construction', kind, 'forced (construct: compiler)'); }
  else if (eligible) { challenger = kind; step('construction', `legacy, ${kind} judged`, `${f.shapes} shapes ≤ ${capMax} and ${f.sections} sections ≤ ${cap.maxSections} (${cap.id} capability)`); }
  else step('construction', 'legacy', `${f.shapes} shapes / ${f.sections} sections outside the ${cap.id} capability (≤ ${capMax} shapes, ≤ ${cap.maxSections} sections): ${cap.measured}`);

  // ── coordinates and variants (M21, M22)
  const balancedMax = framed ? C.balanced.maxShapesFramed : C.balanced.maxShapes;
  const coordinates = f.shapes > balancedMax ? 'relaxed' : 'judged';
  step('coordinates', o.coordinates ?? coordinates, o.coordinates ? 'forced' : `${f.shapes} shapes ${f.shapes > balancedMax ? '>' : '≤'} ${balancedMax} (${framed ? 'framed' : 'frameless'})`);
  const variants = !framed || f.shapes <= C.variants.maxShapesFramed;
  step('variants', variants ? 'built and judged' : 'unfinished verdict', framed ? `${f.shapes} framed shapes ${variants ? '≤' : '>'} ${C.variants.maxShapesFramed}` : 'frameless');

  // ── arrangement passes
  const finishing = o.seat === false || f.shapes > C.finishing.maxShapes ? 'off'
    : f.connectors > C.bothOrders.maxConnectors ? 'one-order' : 'both-orders';
  step('finishing', finishing, o.seat === false ? 'off (seat: false)' : finishing === 'off' ? `${f.shapes} shapes > ${C.finishing.maxShapes}`
    : finishing === 'one-order' ? `${f.connectors} connectors > ${C.bothOrders.maxConnectors}` : 'inside both capabilities');
  const swap = o.seat !== false && f.shapes <= C.swap.maxShapes && f.topFrames <= C.swap.maxSections;
  const bidiMacro = (f.bidirectionalSubgraphs ?? 0) >= 2 && f.topFrames >= 2;
  const macro = framed && o.macro !== false && (f.topFrames >= C.macro.minSections || bidiMacro) && f.topFrames <= C.macro.maxSections && f.shapes <= C.macro.maxShapes;
  step('macro', macro ? 'proposed' : 'off', `${f.topFrames} sections in [${C.macro.minSections}, ${C.macro.maxSections}], ${f.shapes} shapes ≤ ${C.macro.maxShapes}${o.macro === false ? ' (macro: false)' : ''}`);
  const compact = (o.compactSections ?? f.topItems <= C.compact.defaultMaxTopItems) && framed && f.topItems >= C.compact.minTopItems && f.topItems <= C.compact.maxTopItems;
  step('compact', compact ? 'line breaks judged' : 'off', `${f.topItems} top-level items (default ≤ ${C.compact.defaultMaxTopItems}, at most ${C.compact.maxTopItems}, at least ${C.compact.minTopItems})`);

  // ── the optimiser
  const optimiserRuns = o.compose !== false && ctx.optimiserInstalled && f.shapes <= C.optimiser.maxShapes && f.sections <= C.optimiser.maxSections;
  const staged = optimiserRuns && ctx.structuralStages > 0 && f.connectors <= C.structural.maxConnectors;
  const policy: OptimiserPolicy = !optimiserRuns ? 'none' : staged ? 'staged' : 'greedy';
  step('optimiser', policy, !optimiserRuns ? (o.compose === false || !ctx.optimiserInstalled ? 'off' : `${f.shapes} shapes > ${C.optimiser.maxShapes} or ${f.sections} sections > ${C.optimiser.maxSections}`)
    : staged ? `${f.connectors} connectors ≤ ${C.structural.maxConnectors}: greedy, then the structural stages` : `${f.connectors} connectors > ${C.structural.maxConnectors}: ${C.structural.measured}`);
  // the whole-drawing finishing candidates are bounded past twelve sections, and wherever the
  // optimiser will run after the build (A0 PR 6.8) — its own gate, which reads no section count
  const bounded = many || (o.compose !== false && ctx.optimiserInstalled && f.shapes <= C.optimiser.maxShapes);

  const plan: LayoutPlan = {
    name: '',
    representation: 'single',
    construction: { primary, challenger },
    ranking: { primary: RANKING[primary], challenger: challenger && RANKING[challenger] },
    ordering: { primary: ORDERING[primary], challenger: challenger && ORDERING[challenger] },
    coordinates,
    variants,
    arrangement: { macro, compact, finishing, swap, bounded, arrangeRoutings: many ? ARRANGE_ROUTINGS.manySections : ARRANGE_ROUTINGS.normal },
    optimiser: {
      policy,
      budget: policy === 'none' ? null : budgetFor(f.connectors),
      stages: staged ? ctx.structuralStages : 0,
      stageBudget: staged ? structuralBudget(f.connectors) : null,
    },
    routing: { mode: 'orthogonal', cheapDiamondPorts: large },
    budget: { profile: PROFILE.name, large },
    features: f,
    trace,
  };
  plan.name = planName(plan);
  return plan;
}

/**
 * The representation (A0 PR 9.2): one drawing, or an overview with linked detail views. Asked for
 * ('overview-detail') it needs two top-level sections; under 'auto' the chart must also be past the
 * single drawing's measured limit (`VIEWS_AUTO`); unset or 'single', one drawing — the default.
 */
export function planRepresentation(f: GraphFeatures, asked: 'single' | 'overview-detail' | 'auto' | undefined): { representation: Representation; why: string[] } {
  const v = C.views;
  if (!asked || asked === 'single') return { representation: 'single', why: ['representation: single — the default'] };
  if (f.sections < v.minSections) return { representation: 'single', why: [`representation: single — ${f.sections} top-level sections < ${v.minSections}: nothing to decompose by`] };
  if (asked === 'overview-detail') return { representation: 'overview-detail', why: [`representation: overview-detail — asked for; ${f.sections} sections`] };
  const past = f.shapes > v.maxShapes || f.connectors > v.maxConnectors;
  return {
    representation: past ? 'overview-detail' : 'single',
    why: [`representation: ${past ? 'overview-detail' : 'single'} — ${f.shapes} shapes / ${f.connectors} connectors ${past ? 'past' : 'within'} the single drawing's limit (${v.maxShapes} / ${v.maxConnectors}, views capability)`],
  };
}

/** `<representation>/<construction>/<optimiser>/<finishing>[/large]` */
export function planName(p: LayoutPlan): string {
  const c = p.construction.challenger ? `${p.construction.primary}+${p.construction.challenger}` : p.construction.primary;
  return [p.representation, c, p.optimiser.policy, p.arrangement.finishing, ...(p.budget.large ? ['large'] : [])].join('/');
}

/** The trace as lines a reader can follow ("why this layout"). */
export const explainPlan = (p: LayoutPlan): string[] =>
  [`plan ${p.name}`, ...p.trace.map((s) => `${s.decision}: ${s.choice} — ${s.because}`)];
