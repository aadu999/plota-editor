/**
 * LAYOUT-LOOPS-1: sections closed up along the flow (`moves/arrange.ts`), loop-backs measured
 * (`layout/unloop.ts`), and the review's connector-length term (D16c) read off the shapes.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { compactedDoc } from '../src/layout/compiler/moves/arrange.ts';
import { overshoot } from '../src/layout/unloop.ts';
import { reviewDefects, reviewGeometry } from '../src/layout/compiler/objective/index.ts';
import { routedPolylines } from '../src/routing/render.ts';

const frame = (id, x, y, w, h) => ({ id, kind: 'group', x, y, w, h, text: id });
const box = (id, parent, x, y) => ({ id, kind: 'process', x, y, w: 120, h: 60, text: id, parent });
const edge = (id, a, b) => ({ id, from: { node: a, port: 's', soft: true }, to: { node: b, port: 'n', soft: true } });

/** Four sections: A over B on the left, C on the right below a room A's row leaves empty, D under both. */
function fourSections() {
  const nodes = {
    A: frame('A', 0, 0, 200, 140), a: box('a', 'A', 40, 50),
    B: frame('B', 0, 220, 200, 140), b: box('b', 'B', 40, 270),
    C: frame('C', 300, 440, 200, 140), c: box('c', 'C', 340, 490),
    D: frame('D', 0, 660, 500, 140), d: box('d', 'D', 40, 710),
  };
  const edges = { e1: edge('e1', 'a', 'b'), e2: edge('e2', 'a', 'c'), e3: edge('e3', 'b', 'd'), e4: edge('e4', 'c', 'd') };
  return { nodes, edges, width: 600, height: 900 };
}

test('closed up: a section with room above it rises to the gap after its feeder, nothing else moves across the flow', () => {
  const doc = fourSections();
  const d = compactedDoc(doc, 'TD');
  assert.ok(d, 'C can rise');
  assert.equal(d.nodes.C.y, doc.nodes.A.y + doc.nodes.A.h + 80, 'C stands the drawing\'s own gap after A, which feeds it');
  assert.equal(d.nodes.c.y - d.nodes.C.y, doc.nodes.c.y - doc.nodes.C.y, 'its shape moves with it');
  for (const id of Object.keys(doc.nodes)) assert.equal(d.nodes[id].x, doc.nodes[id].x, `${id} keeps its place across the flow`);
  assert.ok(d.nodes.D.y >= d.nodes.B.y + d.nodes.B.h, 'D stays after B');
  assert.equal(compactedDoc(fourSections(), 'BT'), null, 'a flow against the page is left alone');
});

test('a route past both its ends and back is measured by how far it runs past', () => {
  assert.equal(overshoot([{ x: 0, y: 0 }, { x: 0, y: 100 }]), 0);
  assert.equal(overshoot([{ x: 0, y: 0 }, { x: -34, y: 0 }, { x: -34, y: 100 }, { x: 0, y: 100 }]), 34);
});

test('crossed connectors re-faced: dense crosses less and reads no worse, deterministically (LAYOUT-LARGE-1)', async () => {
  const { mermaidToDoc } = await import('../src/io/mermaid.ts');
  const { evaluateDoc } = await import('../src/layout/compiler/objective/index.ts');
  const { reviewOnlyPoints } = await import('../src/layout/compiler/objective/penalty.ts');
  const { FIXTURES } = await import('./corpus/fixtures.mjs');
  const src = FIXTURES.find((f) => f.id === 'dense').src;
  const off = mermaidToDoc(src, { unloop: false }).doc, on = mermaidToDoc(src).doc;
  const ev = (d) => evaluateDoc(d, { dir: 'R' });
  const a = ev(off), b = ev(on);
  assert.ok(b.measures.crossings + b.measures.hops < a.measures.crossings + a.measures.hops, `${a.measures.crossings}+${a.measures.hops} → ${b.measures.crossings}+${b.measures.hops}`);
  assert.ok(b.penalty.score + reviewOnlyPoints(b.measures.review) < a.penalty.score + reviewOnlyPoints(a.measures.review));
  assert.deepStrictEqual(mermaidToDoc(src).doc.edges, on.edges, 'deterministic');
});

test('D9c: a connector along a shape\'s outline is read as riding it, once per connector', () => {
  const doc = fourSections();
  const e = doc.edges.e1;
  const a = doc.nodes.a, b = doc.nodes.b, c = doc.nodes.c;
  // a's connector to b drawn along c's top edge, then down
  const R = Object.fromEntries(Object.values(doc.edges).map((x) => [x.id, [{ x: 0, y: 0 }, { x: 1, y: 1 }]]));
  R[e.id] = [{ x: a.x + a.w, y: a.y + 30 }, { x: c.x - 20, y: a.y + 30 }, { x: c.x - 20, y: c.y }, { x: c.x + c.w + 20, y: c.y }, { x: c.x + c.w + 20, y: b.y + 30 }, { x: b.x + b.w, y: b.y + 30 }];
  const rides = (reviewDefects(reviewGeometry(doc, R), 'D').defects.D9c_rides_shape_outline ?? []).length;
  assert.equal(rides, 1);
});

test('D16c reads how far apart connected shapes stand, not which faces their connectors use', () => {
  const doc = fourSections();
  const near = { ...doc, nodes: { ...doc.nodes } };
  const ratio = (d, ports) => {
    const edges = Object.fromEntries(Object.entries(d.edges).map(([k, e]) => [k, ports ? { ...e, from: { ...e.from, port: ports[0] }, to: { ...e.to, port: ports[1] } } : e]));
    const x = { ...d, edges };
    const R = routedPolylines(Object.values(x.edges), x.nodes, Object.values(x.nodes), true);
    return (reviewDefects(reviewGeometry(x, R), 'D').defects.D16c_long_connectors ?? [])[0]?.sev ?? 0;
  };
  assert.equal(ratio(doc), ratio(doc, ['e', 'w']), 'the same shapes, other faces: the same travel');
  // spread apart, the same connectors read as longer
  for (const id of ['C', 'c']) near.nodes[id] = { ...doc.nodes[id], x: doc.nodes[id].x + 1200 };
  assert.ok(ratio(near) > ratio(doc));
});
