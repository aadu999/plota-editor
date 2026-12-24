/**
 * The copilot's "Improve layout" actions as plain functions (so they run headless): the op plan an action
 * stands for, and the review score of the page before and after it. The store turns the result into a
 * proposal the person previews and applies as one undo step.
 */
import type { Doc } from '../engine/types.ts';
import { reviewSummary } from '../layout/reviewSummary.ts';
import type { ReviewNextAction } from '../layout/reviewSummary.ts';
import { critiqueDoc } from './critique.ts';
import { applyPlan } from './ops.ts';
import type { ApplyOptions, Op } from './ops.ts';

/** What each action is called in a sentence ("I can tidy the layout, …"). */
export const ACTION_TITLE: Record<ReviewNextAction['action'], string> = {
  tidy: 'tidy the layout', critique_fixes: 'apply the critique fixes', split_views: 'split it into an overview and detail pages',
};

export interface ReviewProposal { title: string; ops: Op[]; notes: string[] }

/**
 * Tidy (the `auto_layout` op, the engine Tidy Up uses) or every critique fix, with a note carrying the
 * review score before and after. Null when there is nothing to run. `split_views` adds pages, which no op
 * can express, so it is not here.
 */
export function reviewProposal(doc: Doc, action: 'tidy' | 'critique_fixes', opts: ApplyOptions = {}): ReviewProposal | null {
  let ops: Op[];
  let title: string;
  if (action === 'tidy') {
    ops = [{ op: 'auto_layout', args: { algorithm: 'auto' } }];
    title = 'Tidy the layout';
  } else {
    const fixable = critiqueDoc(doc).filter((f) => f.ops.length);
    if (!fixable.length) return null;
    ops = fixable.flatMap((f) => f.ops);
    title = `Apply ${fixable.length} critique fixes`;
  }
  const was = reviewSummary(doc).score;
  const now = reviewSummary(applyPlan(doc, ops, opts).doc).score;
  const verdict = now < was ? 'lower is better' : now === was ? 'no change in the score' : 'the score would rise — look at the preview before applying';
  return { title, ops, notes: [`Review score ${was} → ${now} (${verdict}).`] };
}
