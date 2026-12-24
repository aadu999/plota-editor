/**
 * The quality ruler, read out for people and agents: the review's score of a drawing, its top defect
 * terms with counts and weights, the worst connectors and shapes, and the next actions that usually
 * lower it. One function for the MCP `review_diagram`, the copilot's "Explain this layout" and the
 * WebMCP `review_diagram`. It reimplements nothing: `evaluateDoc` measures, `reviewScore` weighs,
 * `REVIEW_TERMS` names the terms.
 */
import type { Doc } from '../engine/types.ts';
import { critiqueDoc } from '../ai/critique.ts';
import { graphFeatures, planRepresentation, VIEWS_AUTO } from './compiler/plan/index.ts';
import {
  evaluateDoc, REVIEW_PAGE_TERMS, REVIEW_TERMS, reviewScore, type EvaluationContext, type ReviewReport,
} from './compiler/objective/index.ts';
import { flowIROfDoc, pipelineSkip } from './tidyPipeline.ts';

/** What each term means, in the words a person would use. */
export const TERM_WORDS: Record<string, string> = {
  D9_through_shape: 'connectors running through a shape',
  D9b_through_own_shape: 'connectors running through their own shape',
  D2_title_crossed: 'connectors crossing a frame title',
  label_crossed: 'connector labels sitting on a line',
  label_on_label: 'connector labels on top of each other',
  label_on_shape: 'connector labels on a shape',
  D5e_chip_on_title: 'connector labels on a frame title',
  D18_text_overflows_shape: 'text overflowing its shape',
  overlap: 'connectors sharing one track',
  crossings: 'connector crossings',
  D10_shared_track: 'connectors of different meaning sharing a trunk',
  D1_doubled: 'connectors drawn on top of each other',
  D5c_chip_ambiguous: 'labels that could belong to two connectors',
  D3_end_gap: 'connector ends that do not touch their shape',
  D6_through_foreign_frame: 'connectors crossing a frame they do not belong to',
  D8b_heads_same_point: 'arrowheads landing on the same point',
  D5_chip_far: 'labels far from their connector',
  D16_detour: 'connectors with a long detour',
  D12_against_flow: 'connectors running against the reading direction',
  D2b_in_title_band: 'connectors running in a frame title band',
  D6b_rides_frame_border: 'connectors riding a frame border',
  D4_jog: 'tiny jogs in connectors',
  D4b_head_after_bend: 'arrowheads right after a bend',
  D8a_head_on_corner: 'arrowheads on a shape corner',
  D11_decision_off_vertex: 'connectors leaving a diamond off its corner',
  D15_lifeline_detached: 'lifelines detached from their head',
  D8c_heads_crowded: 'crowded arrowheads',
  lifted: 'labels pushed off their connector',
  D13_frame_misaligned: 'frames almost, but not quite, aligned',
  D13b_shape_misaligned: 'shapes almost, but not quite, aligned',
  crowd: 'crowded connector bundles',
  bends: 'extra bends',
  D7_page_empty: 'a page mostly empty',
  D7c_aspect: 'a page of an awkward shape',
  D7d_empty_hole: 'a large empty hole',
  D7e_frame_slack: 'frames with slack space',
  D7b_sparse_frame: 'sparsely filled frames',
  D12b_frame_against_flow: 'frames out of reading order',
  D14_size_inconsistent: 'shapes of one kind in different sizes',
};

export interface ReviewTermLine {
  key: string;
  /** plain words for the term */
  what: string;
  /** instances found */
  count: number;
  /** points per instance (page terms: 1) */
  weight: number;
  /** this term's share of the score */
  points: number;
}

/** A next action, named by the surface that runs it (`tidy`, `critique_fixes`, `split_views`). */
export interface ReviewNextAction {
  action: 'tidy' | 'critique_fixes' | 'split_views';
  why: string;
}

export interface ReviewSummary {
  /** the review's penalty: lower is better, 0 is nothing measured against the drawing */
  score: number;
  connectors: number;
  /** a score under 1 per 10 connectors: nothing to fix by hand */
  verdict: 'clean' | 'fair' | 'rough';
  /** heaviest first */
  top: ReviewTermLine[];
  worst: { connectors: { id: string; points: number }[]; shapes: { id: string; hits: number }[] };
  critique: { findings: number; fixable: number };
  /** present when the planner would split this chart into an overview and detail pages */
  split?: { sections: number; shapes: number; connectors: number; limit: { shapes: number; connectors: number } };
  next: ReviewNextAction[];
  /** the score and the top defects as sentences */
  words: string[];
}

const r2 = (v: number): number => Math.round(v * 100) / 100;

/** The review's reading of a document, with every number from the shared objective. */
export function reviewSummary(doc: Doc, ctx: EvaluationContext = {}, topN = 5): ReviewSummary {
  const ev = evaluateDoc(doc, ctx);
  const m = ev.measures;
  const report: ReviewReport = m.review ?? { edges: m.connectors, crossings: m.crossings, defects: {} };
  const { score, parts } = reviewScore(report, m);

  const lines: ReviewTermLine[] = [];
  for (const t of REVIEW_TERMS) {
    const points = parts[t.key];
    if (!points) continue;
    lines.push({ key: t.key, what: TERM_WORDS[t.key] ?? t.key, count: t.n(report, m), weight: t.w, points });
  }
  for (const t of REVIEW_PAGE_TERMS) {
    const points = parts[t.key];
    if (!points) continue;
    lines.push({ key: t.key, what: TERM_WORDS[t.key] ?? t.key, count: report.defects[t.key]?.length ?? 0, weight: 1, points });
  }
  lines.sort((a, b) => b.points - a.points || a.key.localeCompare(b.key));
  const top = lines.slice(0, topN);

  // worst connectors and shapes: the detectors' own ids, weighted by the term's points per instance
  const wEdge = new Map<string, number>(), wShape = new Map<string, number>();
  const weights = new Map(REVIEW_TERMS.map((t) => [t.key, t.w]));
  for (const [key, items] of Object.entries(report.defects)) {
    const w = weights.get(key);
    if (!w) continue;
    for (const it of items) {
      for (const id of it.ids ?? []) wEdge.set(id, (wEdge.get(id) ?? 0) + w);
      for (const id of it.shapes ?? []) wShape.set(id, (wShape.get(id) ?? 0) + 1);
    }
  }
  const worst = {
    connectors: [...wEdge].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5).map(([id, points]) => ({ id, points: r2(points) })),
    shapes: [...wShape].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5).map(([id, hits]) => ({ id, hits })),
  };

  let findings: ReturnType<typeof critiqueDoc> = [];
  try { findings = critiqueDoc(doc); } catch { /* advice only */ }
  const fixable = findings.filter((f) => f.ops.length > 0).length;

  let split: ReviewSummary['split'];
  try {
    if (!pipelineSkip(doc)) {
      const f = graphFeatures(flowIROfDoc(doc).ir);
      if (planRepresentation(f, 'auto').representation === 'overview-detail') {
        split = { sections: f.sections, shapes: f.shapes, connectors: f.connectors, limit: { shapes: VIEWS_AUTO.shapes, connectors: VIEWS_AUTO.connectors } };
      }
    }
  } catch { /* not a flowchart the planner reads */ }

  const per10 = report.edges ? (score / Math.max(1, report.edges)) * 10 : score;
  const verdict: ReviewSummary['verdict'] = score <= 0.5 ? 'clean' : per10 > 8 || score > 6 ? 'rough' : 'fair';

  const next: ReviewNextAction[] = [];
  if (score > 0) next.push({ action: 'tidy', why: 'a fresh arrangement and routing, kept only if it measures better' });
  if (fixable) next.push({ action: 'critique_fixes', why: `${fixable} critique finding${fixable === 1 ? '' : 's'} carry a ready fix` });
  if (split) next.push({ action: 'split_views', why: `${split.sections} sections, ${split.shapes} shapes and ${split.connectors} connectors are past what one drawing holds (${split.limit.shapes} / ${split.limit.connectors})` });

  const words = [
    `Review score ${r2(score)} (${verdict}; lower is better, ${report.edges} connector${report.edges === 1 ? '' : 's'}).`,
    ...(top.length ? top.map((t) => `${t.count || ''} ${t.what}`.trim() + ` — ${t.points} pts (${t.weight} each)`) : ['No defects measured.']),
  ];
  return { score: r2(score), connectors: report.edges, verdict, top, worst, critique: { findings: findings.length, fixable }, ...(split ? { split } : {}), next, words };
}
