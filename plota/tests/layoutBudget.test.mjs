/**
 * Layout time budget — gap G9 in `60-production-plan.md`.
 *
 * Nothing in the suite would have noticed layout becoming a hundred times
 * slower. The same pipeline with a different macro search took 23.2 s on the
 * `aircraft` chart that ours lays out in ~45 ms. These budgets are roughly ten
 * times today's measured time — loose enough not to flake on a slow machine,
 * tight enough that a superlinear change fails here rather than in a user's
 * browser tab.
 *
 * Measured when written (Node 22, one warm run):
 *   corpus fixtures 1–45 ms · 20 frames × 8 = 109 ms · 30 frames × 10 = 280 ms
 *
 * The large generated charts are also checked for correctness, because they
 * are bigger than anything in the corpus: no overlaps, every shape inside its
 * frame, and an LR chart that comes out the right way round.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { FIXTURES } from './corpus/fixtures.mjs';
import { framedChart } from './corpus/generate.mjs';

/** Best of three: the suite runs files in parallel, and one slow run is load, not layout. */
const timed = (src) => {
  let best = Infinity, doc = null;
  for (let i = 0; i < 3; i++) {
    const t = performance.now();
    const r = mermaidToDoc(src);
    best = Math.min(best, performance.now() - t);
    assert.ok(r.ok, r.error);
    doc = r.doc;
  }
  return { doc, ms: best };
};

// warm the module graph so the first fixture is not charged for it
mermaidToDoc(FIXTURES[0].src);

/**
 * How loaded the machine is right now, as a factor over an idle one: a small
 * reference chart timed just before each measurement. The suite runs files in
 * parallel, and on a busy machine everything is slower in proportion — a
 * fixed wall-clock budget then fails on load, not on layout (aircraft: 0.92 s
 * alone, 2.4 s under the suite with three other builds running). Measured
 * idle, the reference takes ~85 ms; the factor never goes below 1, so on an
 * idle machine the budget is exactly the stated one.
 */
const REF = FIXTURES.find((f) => f.id === 'gen-flow-a').src;
const REF_IDLE_MS = 85;
const load = () => Math.max(1, timed(REF).ms / REF_IDLE_MS);

test('every corpus fixture lays out inside 2 s (scaled by machine load)', () => {
  for (const fx of FIXTURES) {
    const k = load();
    const { ms } = timed(fx.src);
    // 2 s idle: the routed guards (P9), compact sections (M13) and the
    // seating pass (M16) put aircraft at ~0.9 s warm. Still a tenth of what
    // a real regression — 23 s — was.
    assert.ok(ms < 2000 * k, `${fx.id} took ${Math.round(ms)} ms (load ×${k.toFixed(2)})`);
  }
});

const sound = (doc, label) => {
  const nodes = Object.values(doc.nodes);
  for (const n of nodes) {
    if (!n.parent) continue;
    const p = doc.nodes[n.parent];
    assert.ok(n.x >= p.x - 0.5 && n.y >= p.y - 0.5 && n.x + n.w <= p.x + p.w + 0.5 && n.y + n.h <= p.y + p.h + 0.5,
      `${label}: ${n.id} escapes ${p.id}`);
  }
  // siblings never overlap — shapes in one frame, or frames at one level
  const byParent = new Map();
  for (const n of nodes) {
    const k = n.parent ?? '';
    (byParent.get(k) ?? byParent.set(k, []).get(k)).push(n);
  }
  for (const [, list] of byParent) {
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i], b = list[j];
        const hit = a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5;
        assert.ok(!hit, `${label}: ${a.id} overlaps ${b.id}`);
      }
    }
  }
  const x0 = Math.min(...nodes.map((n) => n.x)), x1 = Math.max(...nodes.map((n) => n.x + n.w));
  const y0 = Math.min(...nodes.map((n) => n.y)), y1 = Math.max(...nodes.map((n) => n.y + n.h));
  assert.ok((x1 - x0) >= (y1 - y0), `${label}: an LR chart came out portrait`);
};

test('a 160-shape framed chart lays out inside 1.5 s, and soundly', () => {
  const { doc, ms } = timed(framedChart(20, 8));
  assert.ok(ms < 1500, `took ${Math.round(ms)} ms`);
  sound(doc, '20 × 8');
});

test('a 300-shape framed chart lays out inside 4 s, and soundly', () => {
  const { doc, ms } = timed(framedChart(30, 10));
  assert.ok(ms < 4000, `took ${Math.round(ms)} ms`);
  sound(doc, '30 × 10');
});
