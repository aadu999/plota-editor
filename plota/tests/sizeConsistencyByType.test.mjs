// D14-TYPES: the review's size-consistency term (D14) read a mind map's
// branches — each sized to its own words by design — and a sequence's notes
// and frames as "shape sizes inconsistent". It is type-aware now; a flowchart
// with uneven boxes is still flagged.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as C from './mermaidCorpus.mjs';
import { FIXTURES } from './conformanceFixtures.mjs';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { reviewSummary } from '../src/layout/reviewSummary.ts';

const keys = (src) => {
  const r = mermaidToDoc(src);
  assert.ok(r.ok, r.error);
  return { doc: r.doc, keys: reviewSummary(r.doc).top.map((t) => t.key) };
};

test('a mind map\'s text-sized branches are not "sizes inconsistent"', () => {
  assert.ok(!keys(C.MINDMAP).keys.includes('D14_size_inconsistent'));
  assert.ok(!keys(FIXTURES.mindmap.src).keys.includes('D14_size_inconsistent'));
});

test('a sequence\'s notes, frames and branch dividers are not "sizes inconsistent"', () => {
  assert.ok(!keys(FIXTURES.sequenceFull.src).keys.includes('D14_size_inconsistent'));
});

test('uneven process boxes in a flowchart are still flagged', () => {
  const { doc } = keys('flowchart LR\n  a[A] --> b[B] --> c[C] --> d[D]');
  const boxes = Object.values(doc.nodes).filter((n) => n.kind === 'process');
  assert.ok(boxes.length >= 3);
  boxes[0].w *= 1.8; boxes[1].h *= 1.6;
  assert.ok(reviewSummary(doc).top.map((t) => t.key).includes('D14_size_inconsistent'));
});
