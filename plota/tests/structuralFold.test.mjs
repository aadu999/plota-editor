/**
 * Structural folding (A0 PR 5.4): decision rows survive the serpentine.
 *
 *   1. the snake lays a rank holding a decision row across its column's own
 *      flow, in order, when told which shapes are rows — and only then;
 *   2. `gen-flow-td` ships folded with its rows (more decisions hold a row
 *      across the way they are entered than across the declared axis), no
 *      routed crossing, inside the page band; with the fold off it is the
 *      drawing of ALGORITHM_VERSION 35;
 *   3. D12 in the objective: a connector on no cycle drawn back against the
 *      declared direction is counted, one on a cycle is not.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { snake, setStructuralFold } from '../src/layout/serpentine.ts';
import { decisionRowsHeld } from '../src/layout/form.ts';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { measureRoutedGeometry } from '../src/layout/routedMetrics.ts';
import { againstFlow } from '../src/layout/compiler/objective/evaluate.ts';
import { FIXTURES } from './corpus/fixtures.mjs';

test('the snake keeps a row rank across its column', () => {
  // six ranks left to right; rank 2 is a row: three shapes stacked across the flow
  const items = [];
  for (let r = 0; r < 6; r++) {
    const n = r === 2 ? 3 : 1;
    for (let i = 0; i < n; i++) items.push({ id: `r${r}-${i}`, x: r * 200, y: i * 100 - (n - 1) * 50, w: 120, h: 50 });
  }
  const input = { items, axis: 'x', gapAlong: 84, gapAcross: 56 };
  const rowOf = (s) => s.items.filter((p) => p.id.startsWith('r2-')).sort((a, b) => a.id.localeCompare(b.id));
  const plain = rowOf(snake(input, 3, 3));
  const kept = rowOf(snake({ ...input, rows: new Set(['r2-0', 'r2-1', 'r2-2']) }, 3, 3));
  // stacked, the row lies along the column (one x); kept, across it (one y, left to right in order)
  assert.equal(new Set(plain.map((p) => p.x)).size, 1);
  assert.equal(new Set(kept.map((p) => p.y + p.h / 2)).size, 1);
  assert.ok(kept[0].x < kept[1].x && kept[1].x < kept[2].x);
});

test('gen-flow-td ships folded with its decision rows', () => {
  const src = FIXTURES.find((f) => f.id === 'gen-flow-td').src;
  const on = mermaidToDoc(src, { construct: 'legacy' }).doc;
  const prev = setStructuralFold(false);
  let off;
  try { off = mermaidToDoc(src, { construct: 'legacy' }).doc; } finally { setStructuralFold(prev); }
  assert.ok(decisionRowsHeld(on, 'TD', true) > decisionRowsHeld(on, 'TD'), 'rows turned by the fold');
  assert.ok(decisionRowsHeld(on, 'TD', true) > decisionRowsHeld(off, 'TD', true), 'more rows than without the fold');
  assert.equal(measureRoutedGeometry(on).crossings, 0);
  const asp = on.width / on.height;
  assert.ok(asp >= 0.62 && asp <= 2.6, `aspect ${asp}`);
  assert.equal(JSON.stringify(mermaidToDoc(src, { construct: 'legacy' }).doc), JSON.stringify(on), 'deterministic');
});

test('D12: against the declared flow, cycles excepted', () => {
  const box = (id, x, y) => ({ id, kind: 'process', x, y, w: 100, h: 40 });
  const edge = (id, a, b) => ({ id, from: { node: a }, to: { node: b } });
  const doc = { nodes: { A: box('A', 0, 0), B: box('B', 0, 200), C: box('C', 0, 100), D: box('D', 300, 0) }, edges: {} };
  const es = [edge('ab', 'A', 'B'), edge('bc', 'B', 'C'), edge('ad', 'A', 'D')];
  assert.equal(againstFlow(doc, es, 'TD'), 1);           // B → C runs up
  assert.equal(againstFlow(doc, [...es, edge('cb', 'C', 'B')], 'TD'), 0); // on a cycle: a return, not a defect
  assert.equal(againstFlow(doc, es, 'BT'), 1);           // read upwards, A → B runs down
  assert.equal(againstFlow(doc, es, undefined), 0);
});
