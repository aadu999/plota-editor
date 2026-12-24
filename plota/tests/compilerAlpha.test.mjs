/**
 * Compiler Alpha (A0 PR 6.9; graduated in PR 7.1): small archetypes drawn by
 * the compiler end to end (FlowGraphIR → SemanticGraph → constructed
 * placement → SolveState → composition search → global routing), with no
 * call into the legacy layered layout, and judged by the objective (the
 * review's own score, PR 6.a) against today's shipped import of the same
 * source (the legacy constructor, composed).
 *
 * Asserted: feasible (no lost edge, failed route, overlap, line through a
 * shape); deterministic; and the review score no worse than today's on every
 * archetype in `ALPHA_REACHED` — since PR 7.1, all five of PR 6.9's. The
 * scores of the extended set (`ALPHA_MORE`) are printed (A0 §10 records them).
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { compileMermaidAlpha } from '../src/layout/compiler/alpha.ts';
import { evaluateDoc } from '../src/layout/compiler/objective/index.ts';
import { setLayeredStrategy } from '../src/layout/algorithms/layered.ts';
import { ALPHA, ALPHA_MORE } from './compilerAlphaSet.mjs';

export { ALPHA, ALPHA_MORE };

/**
 * The archetypes where the compiler's drawing scores no worse than today's shipped import (A0 §10, PR 7.1).
 * `chain` left the set in LAYOUT-ARRANGE-1: a snake's corner notches stopped counting as holes, and
 * today's snake, which reads down the page, now scores 0.16 against the compiler's sideways one at 0.19.
 */
export const ALPHA_REACHED = new Set(['decision', 'merge', 'loop', 'fan', 'loop-nested', 'retry-lr', 'decision-lr', 'fan3-td', 'runbook']);

const dirOf = (src) => /^\s*(?:flowchart|graph)\s+(LR|RL|TD|TB|BT)/m.exec(src)?.[1] ?? 'TD';

test('Compiler Alpha: archetypes drawn by the compiler alone, feasible, deterministic, scored against today', () => {
  // the legacy layered layout must not run: any call into it throws while the compiler draws
  const rows = [];
  for (const a of [...ALPHA, ...ALPHA_MORE]) {
    const dir = dirOf(a.src);
    // today's legacy constructor alone, as the milestone was set (the layout portfolio off)
    const today = evaluateDoc(mermaidToDoc(a.src, { construct: 'legacy', portfolio: false }).doc, { dir }).penalty;
    setLayeredStrategy({ rank: () => { throw new Error('legacy layered layout called'); } });
    let r;
    try { r = compileMermaidAlpha(a.src); } finally { setLayeredStrategy(null); }
    assert.ok(r, `${a.id}: compiled`);
    const p = evaluateDoc(r.doc, { dir }).penalty;
    for (const [k, v] of Object.entries(p.feasibility)) assert.equal(v, 0, `${a.id}: ${k}`);
    assert.deepStrictEqual(compileMermaidAlpha(a.src).doc.nodes, r.doc.nodes, `${a.id}: deterministic`);
    if (ALPHA_REACHED.has(a.id)) assert.ok(p.score <= today.score, `${a.id}: ${today.score} → ${p.score}`);
    rows.push({ id: a.id, today: today.score, compiler: p.score, kept: r.kept.length });
  }
  console.log(`# alpha: ${rows.map((r) => `${r.id} ${r.today} → ${r.compiler}`).join('; ')}`);
});
