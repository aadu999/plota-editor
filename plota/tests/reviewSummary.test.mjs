/**
 * The quality ruler read out (`layout/reviewSummary.ts`): the score is the objective's score, never a
 * second one; the top terms are the review's terms with their weights; the worst ids come from the detectors.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { evaluateDoc, REVIEW_TERMS } from '../src/layout/compiler/objective/index.ts';
import { reviewSummary } from '../src/layout/reviewSummary.ts';

const CROSSY = `flowchart LR
  A --> D
  A --> E
  B --> D
  B --> E
  C --> D
  C --> E
  A --> F
  C --> F`;

function docOf(src) {
  const r = mermaidToDoc(src, { direction: 'LR' });
  assert.ok(r.ok);
  return r.doc;
}

test('the score is the objective\'s own', () => {
  const doc = docOf(CROSSY);
  const s = reviewSummary(doc);
  assert.equal(s.score, Math.round(evaluateDoc(doc).penalty.score * 100) / 100);
  assert.equal(s.connectors, 8);
});

test('top terms are review terms, with counts and weights, heaviest first', () => {
  const doc = docOf(CROSSY);
  // squash the shapes onto each other so there is something to name
  const ids = Object.keys(doc.nodes);
  for (const id of ids) { doc.nodes[id].x = 100 + (ids.indexOf(id) % 2) * 40; doc.nodes[id].y = 100 + ids.indexOf(id) * 6; }
  const s = reviewSummary(doc);
  assert.ok(s.score > 0 && s.top.length > 0);
  const keys = new Set(REVIEW_TERMS.map((t) => t.key));
  for (const t of s.top) {
    if (keys.has(t.key)) assert.equal(t.weight, REVIEW_TERMS.find((x) => x.key === t.key).w);
    assert.ok(t.count > 0 && t.points > 0 && t.what && t.what !== t.key);
  }
  for (let i = 1; i < s.top.length; i++) assert.ok(s.top[i - 1].points >= s.top[i].points);
  assert.ok(s.next.some((n) => n.action === 'tidy'));
  assert.match(s.words[0], /^Review score /);
});

test('a drawing with shapes struck by connectors names the connectors and shapes', () => {
  const doc = docOf('flowchart LR\n  A --> B\n  B --> C\n  A --> C');
  const [a, b, c] = ['A', 'B', 'C'].map((k) => Object.values(doc.nodes).find((n) => n.text === k));
  a.x = 0; a.y = 200; b.x = 300; b.y = 200; c.x = 600; c.y = 200;
  for (const e of Object.values(doc.edges)) e.routing = 'straight'; // A→C must pass B
  const s = reviewSummary(doc);
  assert.ok(s.worst.connectors.length > 0, JSON.stringify(s.top));
  assert.ok(s.worst.shapes.some((x) => x.id === b.id));
});

test('a large sectioned chart carries the split action', () => {
  const L = ['flowchart LR'];
  for (let s = 0; s < 4; s++) {
    L.push(`  subgraph S${s}[Section ${s}]`);
    for (let i = 1; i < 25; i++) L.push(`    N${s}_${i - 1}[Step ${s}.${i - 1}] --> N${s}_${i}[Step ${s}.${i}]`);
    L.push('  end');
    if (s) L.push(`  N${s - 1}_0 --> N${s}_0`);
  }
  const s = reviewSummary(docOf(L.join('\n')));
  assert.ok(s.split && s.split.sections === 4);
  assert.ok(s.next.some((n) => n.action === 'split_views'));
});

test('a small flowchart has no split action', () => {
  assert.equal(reviewSummary(docOf(CROSSY)).split, undefined);
});
