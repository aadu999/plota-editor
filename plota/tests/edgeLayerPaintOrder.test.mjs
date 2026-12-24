/**
 * "there is no option to bring all connectors to front over the shape."
 *
 * A `group`/`lane`/`plane` is painted with an opaque fill, and both renderers
 * paint unlifted connectors *before* the shapes, so every connector crossing a
 * container was painted out by it. Per-edge `z` could lift one at a time;
 * nothing could lift the lot. Measured on the bundled gallery, 32 connectors
 * run through a container that is painted after them — 11 in `aws-three-tier`,
 * 11 in `microservices-queue`, 10 in `k8s-cluster`.
 *
 * `Doc.edgesOnTop` is the document-level switch. Absent means off, so every
 * existing document is byte-identical to what it was. The split is one pure
 * function, `view/edgeLayers.ts`, called by `io/exportSvg.ts` and
 * `canvas/Canvas.tsx` — this project's core invariant is that the file and the
 * screen agree, so both halves are pinned here: the export by its actual
 * element order, the canvas by the structure of `Canvas.tsx`, the same way
 * `edgeLabelPaintOrder.test.mjs` does (JSX cannot be mounted from node:test).
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import docToSvg, { edgeGeometry } from '../src/io/exportSvg.ts';
import { TEMPLATES } from '../src/dsl/templates.ts';
import { codeToDoc } from '../src/dsl/index.ts';
import { edgesOnTop, splitEdgeLayers, EDGES_ON_TOP_DEFAULT } from '../src/view/edgeLayers.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
// the templates as a sample of framed drawings, with the switch turned off:
// connectors are in front unless a document says `false`, and this file tests
// the switch itself
const docOf = (id) => {
  const doc = codeToDoc(TEMPLATES.find((t) => t.id === id).code).doc;
  doc.edgesOnTop = false;
  return doc;
};

/** the exported element order: one entry per painted edge/node group */
function elements(svg) {
  return [...svg.matchAll(/<g data-edge-id="([^"]+)">|<g data-node-id="([^"]+)"|<g data-edge-label="([^"]+)">/g)]
    .map((m) => (m[3] !== undefined ? { kind: 'label', id: m[3] }
      : m[2] !== undefined ? { kind: 'node', id: m[2] }
        : { kind: 'line', id: m[1] }));
}
const indexOf = (els, kind, id) => els.findIndex((e) => e.kind === kind && e.id === id);

const CONTAINERS = new Set(['plane', 'group', 'fragment', 'lane']);

/** every (edge, container) pair where the connector's route runs inside the container */
function crossings(doc) {
  const nodes = Object.values(doc.nodes).filter((n) => !n.hidden);
  const conts = nodes.filter((n) => CONTAINERS.has(n.kind));
  const edges = Object.values(doc.edges).filter((e) => !e.hidden);
  const out = [];
  for (const e of edges) {
    const pts = edgeGeometry(e, doc.nodes, edges).points;
    for (const c of conts) {
      if (pts.some((p) => p.x >= c.x && p.x <= c.x + c.w && p.y >= c.y && p.y <= c.y + c.h)) {
        out.push({ edge: e.id, node: c.id });
      }
    }
  }
  return out;
}

// ─────────────────────────────────────────── the default cannot move

test('the setting is on unless the document says otherwise', () => {
  assert.equal(EDGES_ON_TOP_DEFAULT, true);
  assert.equal(edgesOnTop(undefined), true);
  assert.equal(edgesOnTop({}), true);
  assert.equal(edgesOnTop({ edgesOnTop: false }), false);
  assert.equal(edgesOnTop({ edgesOnTop: true }), true);
});

test('with the setting off the per-edge z split is exactly what it always was', () => {
  const edges = [{ id: 'a' }, { id: 'b', z: 2 }, { id: 'c', z: 0 }, { id: 'd', z: 1 }];
  const off = splitEdgeLayers(edges, false);
  assert.deepEqual(off.under.map((e) => e.id), ['a', 'c']);
  assert.deepEqual(off.over.map((e) => e.id), ['b', 'd']);
  const on = splitEdgeLayers(edges, true);
  assert.deepEqual(on.under, []);
  // order preserved, so which connector wins where two overlap is unchanged
  assert.deepEqual(on.over.map((e) => e.id), ['a', 'b', 'c', 'd']);
});

test('a document with the switch off exports exactly the drawing it always did', () => {
  // everything but the embedded round-trip metadata, which necessarily carries
  // whatever fields the document has
  const drawing = (svg) => svg.replace(/<metadata id="[a-z]+-doc"[^]*?<\/metadata>/, '');
  for (const t of ['aws-three-tier', 'microservices-queue', 'k8s-cluster']) {
    const plain = drawing(docToSvg(docOf(t)));
    for (const v of [false]) {
      const off = drawing(docToSvg(Object.assign(docOf(t), { edgesOnTop: v })));
      assert.equal(off, plain, `${t}: edgesOnTop=${v} is not the historical drawing`);
    }
    const on = drawing(docToSvg(Object.assign(docOf(t), { edgesOnTop: true })));
    assert.notEqual(on, plain, `${t}: turning it on changed nothing`);
  }
});

test('the store stores the on state as absent, and off as false', () => {
  // a file must serialise identically after the user toggles and untoggles
  const store = src('src/engine/store.ts');
  assert.match(store, /d\.edgesOnTop = v \? undefined : false;/);
});

// ─────────────────────────────────────────── the defect, measured

test('the gallery really does have connectors running under opaque containers', () => {
  let hidden = 0;
  for (const t of TEMPLATES) {
    const doc = docOf(t.id);
    const els = elements(docToSvg(doc));
    for (const c of crossings(doc)) {
      if (indexOf(els, 'line', c.edge) < indexOf(els, 'node', c.node)) hidden++;
    }
  }
  // 32 on the bundled gallery when this was written; pinned so the assertions
  // below cannot quietly stop proving anything if the corpus changes
  assert.ok(hidden >= 25, `only ${hidden} connectors are painted before a container they cross`);
});

// ─────────────────────────────────────────── the export half

test('edgesOnTop moves every crossing connector after the container it crosses', () => {
  for (const t of ['aws-three-tier', 'microservices-queue', 'k8s-cluster']) {
    const off = elements(docToSvg(docOf(t)));
    const on = elements(docToSvg(Object.assign(docOf(t), { edgesOnTop: true })));
    const pairs = crossings(docOf(t));
    assert.ok(pairs.length > 0, `${t}: no connector crosses a container`);
    for (const c of pairs) {
      const eOff = indexOf(off, 'line', c.edge);
      const nOff = indexOf(off, 'node', c.node);
      const eOn = indexOf(on, 'line', c.edge);
      const nOn = indexOf(on, 'node', c.node);
      assert.ok(eOn > nOn,
        `${t}: with edgesOnTop the connector ${c.edge} (#${eOn}) still precedes ${c.node} (#${nOn})`);
      // and with it off nothing moved: the unlifted connector is still under
      if (!((docOf(t).edges[c.edge].z ?? 0) > 0)) {
        assert.ok(eOff < nOff,
          `${t}: with the setting off ${c.edge} (#${eOff}) no longer precedes ${c.node} (#${nOff})`);
      }
    }
  }
});

test('with edgesOnTop no connector line is painted before any shape', () => {
  for (const t of TEMPLATES) {
    const els = elements(docToSvg(Object.assign(docOf(t.id), { edgesOnTop: true })));
    const firstNode = els.findIndex((e) => e.kind === 'node');
    if (firstNode < 0) continue;
    const early = els.slice(0, firstNode).filter((e) => e.kind === 'line');
    assert.equal(early.length, 0,
      `${t.id}: ${early.length} connector(s) still paint under the shapes`);
    const lines = els.filter((e) => e.kind === 'line');
    assert.equal(lines.length, Object.values(docOf(t.id).edges).filter((e) => !e.hidden).length,
      `${t.id}: a connector was dropped or drawn twice`);
  }
});

test('labels still paint above the lines, whichever way the setting is set', () => {
  for (const on of [false, true]) {
    const els = elements(docToSvg(Object.assign(docOf('microservices-queue'), { edgesOnTop: on })));
    const lastLine = els.map((e) => e.kind).lastIndexOf('line');
    const firstLabel = els.map((e) => e.kind).indexOf('label');
    assert.ok(firstLabel > lastLine,
      `edgesOnTop=${on}: a connector label is painted before a connector line`);
  }
});

// ─────────────────────────────────────────── the canvas half (parity)

test('both renderers make the split with the same shared function', () => {
  const exporter = src('src/io/exportSvg.ts');
  const canvas = src('src/canvas/Canvas.tsx');
  for (const [name, code] of [['exportSvg.ts', exporter], ['Canvas.tsx', canvas]]) {
    assert.match(code, /from '(\.\.\/view|\.\.\/view)\/edgeLayers'/,
      `${name} no longer imports the shared split`);
    assert.match(code, /splitEdgeLayers\(/, `${name} no longer calls splitEdgeLayers`);
    assert.match(code, /edgesOnTop\(/, `${name} no longer reads the document setting`);
  }
  // and neither renderer kept a private copy of the old per-edge test
  assert.ok(!/\(e\.z \?\? 0\) > 0/.test(canvas.slice(canvas.indexOf('const edgeLayers'))),
    'Canvas.tsx still splits the connectors by hand');
});

test('the canvas paint order is still under-lines, shapes, over-lines, labels', () => {
  const canvas = src('src/canvas/Canvas.tsx');
  const under = canvas.indexOf('edgesUnder.map(');
  const nodesGroup = canvas.indexOf('nodes.map((n) => (');
  const over = canvas.indexOf('edgesOver.map(');
  const labels = canvas.indexOf('labelledEdges.map(');
  assert.ok(under > 0 && nodesGroup > under && over > nodesGroup && labels > over,
    'the four canvas layers are no longer in the exporter’s order');
});

test('a framed template arrives with its connectors in front', () => {
  for (const t of TEMPLATES) {
    const doc = codeToDoc(t.code).doc;
    const framed = Object.values(doc.nodes).some((n) => n.kind === 'group');
    if (framed && doc.meta?.dslDialect !== 'figure') assert.equal(doc.edgesOnTop, true, t.id);
  }
});
