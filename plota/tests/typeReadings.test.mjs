// TYPE-READINGS: what the readers dropped and the review misread, by type.
// A class diagram's `note for X "…"` and `note "…"` were skipped without a
// word; a mind map radiates from its root, so "connectors against the flow"
// (D12) is not a defect of one (C.MINDMAP reviewed 5.35, 3.75 of it D12).
import test from 'node:test';
import assert from 'node:assert/strict';
import * as C from './mermaidCorpus.mjs';
import { FIXTURES } from './conformanceFixtures.mjs';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { reviewSummary } from '../src/layout/reviewSummary.ts';

const read = (src) => {
  const r = mermaidToDoc(src);
  assert.ok(r.ok, r.error);
  return r;
};

test('class diagram notes are drawn, tied to their class', () => {
  const { doc, warnings } = read(`classDiagram
  class Duck {
    +swim()
  }
  class Animal
  Animal <|-- Duck
  note for Duck "can fly\\nand swim"
  note "all animals breathe"`);
  assert.deepEqual(warnings, []);
  const notes = Object.values(doc.nodes).filter((n) => n.kind === 'note');
  assert.deepEqual(notes.map((n) => n.text).sort(), ['all animals breathe', 'can fly\nand swim']);
  const duck = Object.values(doc.nodes).find((n) => n.text === 'Duck');
  const tied = notes.find((n) => n.text.startsWith('can fly'));
  assert.ok(Object.values(doc.edges).some((e) => e.from.node === tied.id && e.to.node === duck.id), 'tied to Duck');
});

test('a mind map is not read as running against a flow', () => {
  for (const src of [C.MINDMAP, FIXTURES.mindmap.src]) {
    const keys = reviewSummary(read(src).doc).top.map((t) => t.key);
    assert.ok(!keys.includes('D12_against_flow'), keys.join(', '));
  }
});

test('a flowchart edge running back against its flow is still flagged', () => {
  const { doc } = read('flowchart TD\n  a[A] --> b[B] --> c[C]\n  a --> d[D]');
  const d = Object.values(doc.nodes).find((n) => n.text === 'D');
  d.y -= 400;
  assert.ok(reviewSummary(doc).top.some((t) => t.key === 'D12_against_flow'));
});
