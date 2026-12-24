/**
 * The bundled templates ship tidy.
 *
 * Whole-diagram Tidy runs the Mermaid paste pipeline and applies it when the
 * routed drawing has fewer crossings + overlaps (`decidePipelineTidy`). Measured
 * on the gallery before this was pinned, five of the seven flow templates were
 * rearranged by a new user's first Tidy — every time to fewer conflicts:
 *
 *   aws-three-tier 1 → 0, microservices-queue 9 → 6, ecommerce-erd 1 → 0,
 *   order-state-machine 1 → 0, k8s-cluster 0 → 0 (routed length 3908 → 2496)
 *
 * so the demo a user opened was not the drawing the product considers clean.
 * Those five now say `layout: tidy` (see `tidyInto` in `src/dsl/build.ts`): the
 * compiled document *is* what Tidy would leave, with nothing baked, so it stays
 * a fixed point when the router or the pipeline change.
 *
 * Re-measured after returns were routed up the side (M10): the authored
 * `microservices-queue` now draws 2 conflicts against the pipeline's 6, and the
 * authored `k8s-cluster` ties on 0 and is shorter (3908 vs 4476), so both went
 * back to their authored layouts and dropped the directive. `aws-three-tier`
 * dropped it once Tidy charged area growth (the pipeline's 0-crossing drawing
 * was a column 2.9× the authored one), and took it back when compact sections
 * went on by default (M13): the pipeline's drawing is now compact, 0 crossings
 * against 1, and shorter. `microservices-queue` took it back when captioned
 * tiles stopped taking connectors at their caption (no bottom ports): the
 * authored layout went to 9 conflicts, the pipeline's is 7 and 35 % shorter. `cicd-pipeline` and
 * `incident-response` are already better than the pipeline (0 vs 0 shorter,
 * 0 vs 3) and are left as authored. The two sequence templates are structured
 * diagrams the pipeline does not take.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { TEMPLATES } from '../src/dsl/templates.ts';
import { codeToDoc, docToCode } from '../src/dsl/index.ts';
import { decidePipelineTidy, pipelineSkip } from '../src/layout/tidyPipeline.ts';

const docOf = (t) => codeToDoc(t.code).doc;
const overlap = (a, b) =>
  a.x < b.x + b.w - 1 && a.x + a.w > b.x + 1 && a.y < b.y + b.h - 1 && a.y + a.h > b.y + 1;
const inside = (c, f, slack = 2) =>
  c.x >= f.x - slack && c.y >= f.y - slack &&
  c.x + c.w <= f.x + f.w + slack && c.y + c.h <= f.y + f.h + slack;

/** every template the whole-diagram pipeline takes — the flow templates */
const FLOW = TEMPLATES.filter((t) => pipelineSkip(docOf(t)) === null);

test('the gallery still has the seven flow templates this is about', () => {
  assert.deepEqual(FLOW.map((t) => t.id).sort(), [
    'aws-three-tier', 'cicd-pipeline', 'ecommerce-erd', 'incident-response',
    'k8s-cluster', 'microservices-queue', 'order-state-machine',
  ]);
});

test('whole-diagram Tidy on every flow template says "Already tidy"', () => {
  for (const t of FLOW) {
    const d = decidePipelineTidy(docOf(t));
    assert.ok(!('skip' in d), `${t.id}: skipped (${d.skip})`);
    assert.equal(d.apply, false,
      `${t.id}: Tidy would rearrange it, conflicts ${d.before.crossings + d.before.overlaps}`
      + ` → ${d.after.crossings + d.after.overlaps}, length ${Math.round(d.before.length)}`
      + ` → ${Math.round(d.after.length)}`);
  }
});

test('the tidy templates are the pipeline\'s own drawing: a Tidy would change nothing', () => {
  for (const t of FLOW.filter((x) => /^layout:\s*tidy$/m.test(x.code))) {
    const d = decidePipelineTidy(docOf(t));
    assert.equal(d.changed, 0, `${t.id}: a Tidy would still move ${d.changed} shapes/connectors`);
  }
});

test('no two siblings overlap, and every child sits inside its frame', () => {
  for (const t of TEMPLATES) {
    const doc = docOf(t);
    const ns = Object.values(doc.nodes).filter((n) => n.kind !== 'lifeline');
    for (let i = 0; i < ns.length; i++) {
      for (let j = i + 1; j < ns.length; j++) {
        if ((ns[i].parent ?? '') !== (ns[j].parent ?? '')) continue;
        assert.ok(!overlap(ns[i], ns[j]), `${t.id}: ${ns[i].id} overlaps ${ns[j].id}`);
      }
    }
    for (const n of ns) {
      const f = n.parent && doc.nodes[n.parent];
      if (f) assert.ok(inside(n, f), `${t.id}: ${n.id} is outside ${n.parent}`);
    }
  }
});

test('the page holds the tidied drawing', () => {
  for (const t of TEMPLATES) {
    const doc = docOf(t);
    for (const n of Object.values(doc.nodes)) {
      assert.ok(n.x >= 0 && n.y >= 0 && n.x + n.w <= doc.width && n.y + n.h <= doc.height,
        `${t.id}: ${n.id} is off the ${doc.width}x${doc.height} page`);
    }
  }
});

test('`layout: tidy` survives the canonical re-print, so the round trip needs no pins', () => {
  for (const t of TEMPLATES.filter((x) => /^layout:\s*tidy$/m.test(x.code))) {
    const code = docToCode(docOf(t));
    assert.match(code, /^layout: tidy$/m, `${t.id} lost its layout directive`);
    assert.ok(!/\bat:\s*-?\d/.test(code), `${t.id} had to pin a position`);
  }
});

test('`layout: tidy` changes arrangement only: same shapes, text, styles, frames, connectors', () => {
  // a blank line in its place, so every statement keeps its line number
  const strip = (code) => code.replace(/^layout: tidy$/m, '');
  const content = (doc) => ({
    nodes: Object.values(doc.nodes).map((n) => {
      const { x, y, w, h, ...rest } = n;
      // a frame is re-fitted to its members; a leaf keeps its size exactly
      return n.meta?.dslGroup ? rest : { ...rest, w, h };
    }).sort((a, b) => a.id.localeCompare(b.id)),
    edges: Object.values(doc.edges).map((e) => {
      const { from, to, waypoints, ...rest } = e;
      return { ...rest, from: from.node, to: to.node };
    }).sort((a, b) => a.id.localeCompare(b.id)),
    order: doc.order, title: doc.title,
  });
  for (const t of TEMPLATES.filter((x) => /^layout:\s*tidy$/m.test(x.code))) {
    const tidy = docOf(t);
    const plain = codeToDoc(strip(t.code)).doc;
    const a = content(tidy), b = content(plain);
    assert.deepEqual(a, b, `${t.id}: content differs, not just arrangement`);
  }
});

test('an explicit pin and a stated port still win over `layout: tidy`', () => {
  const src = `mode: flowchart
layout: tidy

a "Start" [shape: start]
b "Middle" [at: 900 40]
c "End"

a > b [ports: e w]
b > c
a > c
`;
  const doc = codeToDoc(src).doc;
  assert.deepEqual([doc.nodes.b.x, doc.nodes.b.y], [900, 40]);
  const ab = Object.values(doc.edges).find((e) => e.from.node === 'a' && e.to.node === 'b');
  assert.deepEqual([ab.from.port, ab.to.port, !!ab.from.soft], ['e', 'w', false]);
});
