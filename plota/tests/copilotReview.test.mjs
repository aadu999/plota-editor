/**
 * The copilot's quality ruler: "Explain this layout" / "Improve layout" through the chat intent and the
 * panel actions, with the same score the MCP `review_diagram` reports; applied as a proposal whose note
 * carries the before and after score.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { directIntent } from '../src/ai/intents.ts';
import { applyPlan } from '../src/ai/ops.ts';
import { reviewProposal } from '../src/ai/reviewActions.ts';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { reviewSummary } from '../src/layout/reviewSummary.ts';

test('chat phrases for the quality ruler are intents; edits are not', () => {
  for (const t of ['explain this layout', 'Explain the layout', 'how good is the layout?', 'review the diagram', 'what is the layout score',
    'why is this diagram so messy']) {
    assert.deepEqual(directIntent(t), { kind: 'review', improve: false }, t);
  }
  for (const t of ['improve the layout', 'please improve this layout', 'clean up the layout']) {
    assert.deepEqual(directIntent(t), { kind: 'review', improve: true }, t);
  }
  for (const t of ['add a database node', 'make the boxes blue', 'export as png']) {
    assert.notEqual(directIntent(t)?.kind, 'review', t);
  }
});

function crossy() {
  const r = mermaidToDoc('flowchart LR\n  A --> D\n  A --> E\n  B --> D\n  B --> E\n  C --> D\n  C --> E', { direction: 'LR' });
  assert.ok(r.ok);
  const ids = Object.keys(r.doc.nodes);
  ids.forEach((id, i) => { r.doc.nodes[id].x = 100 + (i % 2) * 30; r.doc.nodes[id].y = 100 + i * 10; });
  return r.doc;
}

test('Tidy is the auto_layout op, with the review score before and after in the note', () => {
  const doc = crossy();
  const p = reviewProposal(doc, 'tidy');
  assert.equal(p.ops[0].op, 'auto_layout');
  const was = reviewSummary(doc).score;
  const now = reviewSummary(applyPlan(doc, p.ops).doc).score;
  assert.equal(p.notes[0].startsWith(`Review score ${was} → ${now} (`), true, p.notes[0]);
});

test('critique fixes are offered only when there are fixes', () => {
  const doc = crossy();
  const p = reviewProposal(doc, 'critique_fixes');
  if (p) assert.match(p.notes[0], /^Review score [\d.]+ → [\d.]+ \(/);
  const tidy = mermaidToDoc('flowchart LR\n  A --> B', { direction: 'LR' }).doc;
  assert.ok(reviewProposal(tidy, 'critique_fixes') === null || reviewProposal(tidy, 'critique_fixes').ops.length > 0);
});
