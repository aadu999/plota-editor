/**
 * Tidy Up on the whole diagram runs the import pipeline (`layout/tidyPipeline.ts`).
 *
 * Reported: "the tidy needs to improve a lot". A pasted chart came out clean
 * and the same chart, once dragged about, could not be tidied back: the
 * generic engine has none of the import's passes, and Tidy refused on
 * straight-line scores. So every corpus chart is imported, scrambled onto a
 * random grid, and tidied, and the result is held to the fresh import's
 * *routed* drawing.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { FIXTURES } from './corpus/fixtures.mjs';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { useEditor } from '../src/engine/store.ts';
import { measureRoutedGeometry } from '../src/layout/routedMetrics.ts';
import {
  applyTidyPlan, conflictsOf, decidePipelineTidy, pipelineSkip, tidyDirection,
} from '../src/layout/tidyPipeline.ts';
import { tidySelection } from '../src/interact/actions.ts';

const ed = () => useEditor.getState();

/** Numerical Recipes LCG: deterministic, so a failure reproduces. */
function lcg(seed) {
  let s = seed >>> 0;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32;
}

/**
 * Every top-level item to a distinct cell of a grid, in an order drawn from a
 * seeded LCG. Sizes are kept; a frame's contents travel with it, so the
 * scrambled drawing is still valid — just badly arranged.
 */
function scramble(doc, seed = 7) {
  const d = structuredClone(doc);
  const r = lcg(seed);
  const top = Object.values(d.nodes).filter((n) => !n.parent);
  const cw = Math.max(...top.map((n) => n.w)) + 40;
  const ch = Math.max(...top.map((n) => n.h)) + 40;
  const cols = Math.ceil(Math.sqrt(top.length)) + 1;
  const cells = [...Array(cols * cols).keys()];
  for (let i = cells.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [cells[i], cells[j]] = [cells[j], cells[i]];
  }
  const carry = (id, dx, dy) => {
    for (const n of Object.values(d.nodes)) {
      if (n.parent === id) { n.x += dx; n.y += dy; carry(n.id, dx, dy); }
    }
  };
  top.forEach((n, i) => {
    const c = cells[i];
    const x = 60 + (c % cols) * cw, y = 60 + Math.floor(c / cols) * ch;
    const dx = x - n.x, dy = y - n.y;
    n.x = x; n.y = y;
    carry(n.id, dx, dy);
  });
  return d;
}

const overlap = (a, b) =>
  a.x < b.x + b.w - 1 && a.x + a.w > b.x + 1 && a.y < b.y + b.h - 1 && a.y + a.h > b.y + 1;
const inside = (c, f) =>
  c.x >= f.x - 1 && c.y >= f.y - 1 && c.x + c.w <= f.x + f.w + 1 && c.y + c.h <= f.y + f.h + 1;

/** Everything about a document that is not geometry. */
function nonGeometry(doc) {
  const nodes = {};
  for (const [id, n] of Object.entries(doc.nodes)) {
    const { x, y, w, h, ...rest } = n;
    nodes[id] = rest;
  }
  const edges = {};
  for (const [id, e] of Object.entries(doc.edges)) {
    const { from, to, waypoints, ...rest } = e;
    edges[id] = { ...rest, from: from.node, to: to.node };
  }
  const { nodes: _n, edges: _e, ...docRest } = doc;
  return { nodes, edges, docRest };
}

/**
 * Allowance over the fresh import's routed conflicts: 1. The pipeline ignores
 * input positions, so on a Mermaid import the tidied drawing is the import's
 * own, translated to where the scrambled drawing starts — and the router's
 * channel choices are not strictly translation-invariant (it rounds to
 * integer coordinates). One conflict of slack covers that without letting a
 * real regression through; measured, the slack is never used.
 */
const ALLOWANCE = 1;

for (const f of FIXTURES) {
  test(`scrambled "${f.id}" tidies back to the import's quality`, () => {
    const fresh = mermaidToDoc(f.src).doc;
    const scrambled = scramble(fresh);
    const decision = decidePipelineTidy(scrambled);
    assert.ok(!('skip' in decision), `the pipeline takes a flowchart (skip: ${decision.skip})`);
    assert.ok(decision.apply, 'a scrambled chart is never "already tidy"');

    const tidied = structuredClone(scrambled);
    applyTidyPlan(tidied, decision.plan);

    // P1: siblings do not overlap, children stay in their frames
    const nodes = Object.values(tidied.nodes);
    const byParent = new Map();
    for (const n of nodes) {
      const k = n.parent ?? '';
      (byParent.get(k) ?? byParent.set(k, []).get(k)).push(n);
    }
    for (const [, sibs] of byParent) {
      for (let i = 0; i < sibs.length; i++) {
        for (let j = i + 1; j < sibs.length; j++) {
          assert.ok(!overlap(sibs[i], sibs[j]), `${sibs[i].id} overlaps ${sibs[j].id}`);
        }
      }
    }
    for (const n of nodes) {
      if (n.parent) assert.ok(inside(n, tidied.nodes[n.parent]), `${n.id} escapes ${n.parent}`);
    }

    // P9: judged on the routed drawing, against the fresh paste
    const want = conflictsOf(measureRoutedGeometry(fresh));
    const got = conflictsOf(measureRoutedGeometry(tidied));
    assert.ok(got <= want + ALLOWANCE, `routed conflicts ${got}, the import drew ${want}`);
    assert.ok(got < conflictsOf(decision.before) || conflictsOf(decision.before) === 0,
      'tidying a scrambled chart removes conflicts');

    // leaves keep their size, and nothing but geometry changed
    for (const n of nodes) {
      if (decision.plan.nodes.has(n.id) && !Object.values(tidied.nodes).some((k) => k.parent === n.id)) {
        assert.equal(n.w, scrambled.nodes[n.id].w, `${n.id} was resized`);
        assert.equal(n.h, scrambled.nodes[n.id].h, `${n.id} was resized`);
      }
    }
    assert.deepEqual(nonGeometry(tidied), nonGeometry(scrambled));
    for (const e of Object.values(tidied.edges)) {
      if (!decision.plan.edges.has(e.id)) continue;
      assert.ok(e.from.soft && e.to.soft, `${e.id} gets soft cardinal ports`);
      assert.ok(['n', 'e', 's', 'w'].includes(e.from.port) && ['n', 'e', 's', 'w'].includes(e.to.port));
    }
  });

  test(`tidying a fresh "${f.id}" import is idempotent`, () => {
    const fresh = mermaidToDoc(f.src).doc;
    const decision = decidePipelineTidy(fresh);
    assert.ok(!('skip' in decision));
    // either it reports "already tidy", or what it would do is no worse as drawn
    if (decision.apply) {
      assert.ok(conflictsOf(decision.after) <= conflictsOf(decision.before),
        'a second tidy never adds a routed conflict');
    }
  });
}

test('the Tidy button tidies a scrambled chart in one undo step, and says so', () => {
  const fresh = mermaidToDoc(FIXTURES.find((f) => f.id === 'parcel').src).doc;
  ed().loadDoc(scramble(fresh));
  ed().select({ nodes: [], edges: [] });
  const before = ed().past.length;
  const changed = tidySelection();
  assert.ok(changed > 0);
  assert.equal(ed().past.length, before + 1, 'one undo step');
  assert.equal(conflictsOf(measureRoutedGeometry(ed().doc)), conflictsOf(measureRoutedGeometry(fresh)));

  // and pressing it again on the result is "already tidy", with no history entry
  const again = tidySelection();
  assert.equal(again, 0);
  assert.equal(ed().past.length, before + 1);
});

test('a fresh import is already tidy: no undo step is spent', () => {
  ed().loadDoc(mermaidToDoc(FIXTURES.find((f) => f.id === 'aircraft').src).doc);
  ed().select({ nodes: [], edges: [] });
  const before = ed().past.length;
  assert.equal(tidySelection(), 0);
  assert.equal(ed().past.length, before);
});

test('a locked shape never moves: the drawing falls back to the lock-aware engine', () => {
  const fresh = mermaidToDoc(FIXTURES.find((f) => f.id === 'auth').src).doc;
  const doc = scramble(fresh);
  const pin = Object.values(doc.nodes)[2];
  pin.locked = true;
  assert.equal(pipelineSkip(doc), 'locked');
  const at = { x: pin.x, y: pin.y };
  ed().loadDoc(doc);
  ed().select({ nodes: [], edges: [] });
  tidySelection();
  assert.deepEqual({ x: ed().doc.nodes[pin.id].x, y: ed().doc.nodes[pin.id].y }, at);
});

test('a shape on a locked layer counts as locked', () => {
  const doc = scramble(mermaidToDoc(FIXTURES.find((f) => f.id === 'auth').src).doc);
  doc.layers = doc.layers.map((l) => ({ ...l, locked: true }));
  assert.equal(pipelineSkip(doc), 'locked');
});

test('a sequence diagram keeps its own tidy', () => {
  const r = mermaidToDoc('sequenceDiagram\n  Alice->>Bob: hi\n  Bob-->>Alice: hello\n');
  assert.ok(r.ok);
  assert.equal(pipelineSkip(r.doc), 'structured');
});

test('a mind map keeps the engine that serves trees', () => {
  const r = mermaidToDoc('mindmap\n  root((Plan))\n    A\n    B\n      C\n');
  assert.ok(r.ok);
  assert.equal(pipelineSkip(r.doc), 'mindmap');
});

test('a decorative caption inside a frame travels with the frame', () => {
  const fresh = mermaidToDoc(FIXTURES.find((f) => f.id === 'grouped').src).doc;
  const doc = scramble(fresh);
  const frame = Object.values(doc.nodes).find((n) => n.kind === 'group');
  const kid = Object.values(doc.nodes).find((n) => n.parent === frame.id);
  doc.nodes.cap = {
    id: 'cap', kind: 'text', x: kid.x, y: kid.y + kid.h + 4, w: 60, h: 20, text: 'note',
    parent: frame.id, layer: 'base',
  };
  doc.order.push('cap');
  const decision = decidePipelineTidy(doc);
  const out = structuredClone(doc);
  applyTidyPlan(out, decision.plan);
  const f0 = doc.nodes[frame.id], f1 = out.nodes[frame.id];
  assert.equal(out.nodes.cap.x - doc.nodes.cap.x, f1.x - f0.x);
  assert.equal(out.nodes.cap.y - doc.nodes.cap.y, f1.y - f0.y);
});

test('direction: declared, then read off the connectors, then the aspect', () => {
  const box = (x, y) => ({ x, y, w: 100, h: 50 });
  const boxes = new Map([['a', box(0, 0)], ['b', box(400, 0)], ['c', box(800, 20)]]);
  const edges = [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }];
  assert.deepEqual(tidyDirection({ meta: { direction: 'TD' } }, boxes, edges), { dir: 'TD', source: 'declared' });
  assert.deepEqual(tidyDirection({ meta: { dslDirection: 'right' } }, boxes, edges), { dir: 'LR', source: 'declared' });
  assert.deepEqual(tidyDirection({}, boxes, edges), { dir: 'LR', source: 'flow' });
  const col = new Map([['a', box(0, 0)], ['b', box(0, 300)]]);
  assert.deepEqual(tidyDirection({}, col, [{ from: 'a', to: 'b' }]), { dir: 'TD', source: 'flow' });
  const diag = new Map([['a', box(0, 0)], ['b', box(300, 300)], ['c', box(900, 0)]]);
  assert.equal(tidyDirection({}, diag, [{ from: 'a', to: 'b' }]).source, 'aspect');
  assert.equal(tidyDirection({}, diag, [{ from: 'a', to: 'b' }]).dir, 'LR');
});
