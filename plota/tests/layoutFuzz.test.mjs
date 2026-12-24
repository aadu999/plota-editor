/**
 * Validity (principle P1) on charts nobody wrote by hand.
 *
 * The corpus is a few dozen charts; a rule that only holds on them is not a
 * rule. This generates charts of sections plus free top-level shapes wired in
 * and out of them — the shape that found 76 free shapes drawn on top of a
 * frame they were not in (`pullFreeNodes` let a free shape land on a frame).
 * Deterministic: a fixed LCG.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mermaidToDoc } from '../src/io/mermaid.ts';

function chart(rnd) {
  const pick = (n) => Math.floor(rnd() * n);
  const dir = ['LR', 'TD'][pick(2)];
  const F = 2 + pick(4), free = 1 + pick(4);
  const L = [`flowchart ${dir}`];
  const ids = [];
  for (let f = 0; f < F; f++) {
    L.push(`  subgraph S${f}[Sec ${f}]`);
    const k = 2 + pick(4);
    for (let i = 0; i < k; i++) {
      L.push(`    S${f}N${i}[Node ${f}.${i}]`);
      ids.push(`S${f}N${i}`);
      if (i) L.push(`    S${f}N${i - 1} --> S${f}N${i}`);
    }
    L.push('  end');
  }
  for (let i = 0; i < free; i++) {
    const id = `X${i}`;
    L.push(`  ${id}[Free ${i}]`, `  ${ids[pick(ids.length)]} -->|x| ${id}`);
    if (rnd() < 0.5) L.push(`  ${id} --> ${ids[pick(ids.length)]}`);
    ids.push(id);
  }
  for (let f = 1; f < F; f++) L.push(`  S${f - 1}N0 --> S${f}N0`);
  return L.join('\n');
}

test('no two shapes that are not nested ever overlap, on 80 generated charts', () => {
  let seed = 1;
  const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  for (let t = 0; t < 80; t++) {
    const src = chart(rnd);
    const r = mermaidToDoc(src);
    assert.ok(r.ok, `chart ${t} did not parse`);
    const ns = Object.values(r.doc.nodes);
    const inside = (a, b) => { for (let n = a; n?.parent; n = r.doc.nodes[n.parent]) if (n.parent === b.id) return true; return false; };
    for (const a of ns) {
      for (const b of ns) {
        if (a.id >= b.id || inside(a, b) || inside(b, a)) continue;
        const hit = a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5;
        assert.ok(!hit, `chart ${t}: ${a.id} overlaps ${b.id}\n${src}`);
      }
    }
  }
});
