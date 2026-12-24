/**
 * Columns seated by their partners (round 5, `seatColumns` in
 * `layout/compiler/moves/optimize.ts`): a section of unlinked shapes in one
 * line across the flow is re-stacked in its partners' median order, routed,
 * reviewed and kept only when better and the guards hold.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { mermaidToDoc } from '../src/io/mermaid.ts';
import { seatColumns } from '../src/layout/compiler/moves/optimize.ts';
import { evaluateDoc } from '../src/layout/compiler/objective/index.ts';

// A data column fed from four stacked services.
const SRC = `flowchart LR
  subgraph A ["Apps"]
    a1["Alpha service"]
    a2["Beta service"]
    a3["Gamma service"]
    a4["Delta service"]
  end
  subgraph D ["Data"]
    d1[("Alpha DB")]
    d2[("Beta DB")]
    d3[("Gamma DB")]
    d4[("Delta DB")]
  end
  a1 --> d1
  a2 --> d2
  a3 --> d3
  a4 --> d4`;
const IDS = ['1', '2', '3', '4'];

test('a column stacked against its partners is re-seated level with them; a drawing with no column comes back as it was', () => {
  const doc = mermaidToDoc(SRC).doc;
  const n = doc.nodes;
  assert.equal(evaluateDoc(seatColumns(doc, 'LR'), { dir: 'LR' }).measures.crossings, 0);
  // the stores stacked in the reverse of their feeders' order
  const order = [...IDS].sort((p, q) => n['a' + p].y - n['a' + q].y);
  const ys = order.map((k) => n['d' + k].y);
  const nodes = { ...n };
  order.forEach((k, i) => { nodes['d' + k] = { ...n['d' + k], y: ys[order.length - 1 - i] }; });
  const scrambled = { ...doc, nodes };
  const s0 = evaluateDoc(scrambled, { dir: 'LR' });
  assert.ok(s0.measures.crossings >= 3, `scrambled: ${s0.measures.crossings} crossings`);
  const fixed = seatColumns(scrambled, 'LR');
  const s1 = evaluateDoc(fixed, { dir: 'LR' });
  assert.equal(s1.measures.crossings, 0);
  assert.ok(s1.penalty.score < s0.penalty.score);
  const cy = (id) => fixed.nodes[id].y + fixed.nodes[id].h / 2;
  for (const k of IDS) assert.ok(Math.abs(cy('a' + k) - cy('d' + k)) < 1, `d${k} level with a${k}`);
  const flat = mermaidToDoc('flowchart LR\n  a --> b\n  b --> c').doc;
  assert.equal(seatColumns(flat, 'LR'), flat);
});

test('seatColumns is deterministic', () => {
  const a = seatColumns(mermaidToDoc(SRC).doc, 'LR'), b = seatColumns(mermaidToDoc(SRC).doc, 'LR');
  assert.deepEqual(Object.values(a.nodes).map((n) => [n.id, n.x, n.y]), Object.values(b.nodes).map((n) => [n.id, n.x, n.y]));
});
