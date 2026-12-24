/**
 * Connector labels are painted above the shapes — in the file and on screen.
 *
 * The reported defect: "the labels are being hidden". Both renderers split
 * connectors into an under-group and an over-group by `edge.z` and painted the
 * under-group before the nodes, so an unlifted connector's *label* went down
 * with its line and any container over it swallowed it. Measured on the
 * bundled gallery, nineteen labels overlapped a shape that was painted after
 * them — six of them completely covered ("OrderPlaced" under *Request path*,
 * "consume" and "internal REST" under the k8s frames).
 *
 * A label is type: the line's z-order is a design choice, the label's
 * legibility is not. So the line keeps its group and the label moves to a
 * layer of its own above every shape.
 *
 * The two renderers must agree, which is this project's core invariant, so
 * both halves are pinned here: the exported paint order directly, and the
 * canvas's by the structure of `Canvas.tsx` and `EdgeView.tsx` — the same way
 * `regressionsHunt.test.mjs` pins the canvas's chip geometry, since `EdgeView`
 * is JSX and cannot be mounted from `node:test`.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import docToSvg, { edgeGeometry } from '../src/io/exportSvg.ts';
import { TEMPLATES } from '../src/dsl/templates.ts';
import { codeToDoc } from '../src/dsl/index.ts';
import { labelSpotFor } from '../src/routing/labels.ts';
import {
  EDGE_LABEL_BASELINE, EDGE_LABEL_LH, edgeLabelChip, edgeLabelWeight,
} from '../src/style/edgeLabelGeometry.ts';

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
// the exporter's own number format (`toFixed(1)`, trimmed): rounding the same
// value another way disagreed on an exact .x5 (249.95 -> 249.9 vs 250)
const { num } = await import('../src/io/text.ts');
const round1 = (v) => num(v);

/** the exported paint order, as one token per group */
function paintOrder(svg) {
  return [...svg.matchAll(/<g data-edge-id="[^"]+">|<g data-node-id="[^"]+"|<g data-edge-label="[^"]+">/g)]
    .map((m) => (m[0].includes('data-edge-label') ? 'label' : m[0].includes('data-node-id') ? 'node' : 'line'));
}

const overlaps = (a, b) =>
  a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

/** every labelled connector's chip, in document coordinates */
function chips(doc) {
  const edges = Object.values(doc.edges).filter((e) => !e.hidden);
  const fontOf = (e) => {
    const st = doc.theme.edge[e.styleKey ?? 'default'] ?? {};
    // the shared weight rule both renderers call (a preset may state its own)
    return { fs: st.fontSize ?? 11.5, weight: edgeLabelWeight(st) };
  };
  // `edgeGeometry`, not `routeEdge`: it is what BOTH renderers call, and it
  // adds the sequence-anchor and smart-route handling on top. Measuring the
  // bare router here put the chip on a different route from the one the file
  // actually draws, which failed as a parity break that was not one.
  return edges.filter((e) => e.label).map((e) => {
    const points = edgeGeometry(e, doc.nodes, edges).points;
    // the SPOT, not just the position along the path: a chip with nowhere
    // clear on the line is lifted off it, and both renderers apply both
    // numbers — measuring only `t` here reports a parity break that is not one
    const spot = labelSpotFor(e, {
      edges, nodes: doc.nodes,
      points: (x) => edgeGeometry(x, doc.nodes, edges).points,
      metrics: fontOf,
    });
    const { fs, weight } = fontOf(e);
    return { edge: e, ...edgeLabelChip(points, spot.t, e.label, fs, weight, spot) };
  });
}

// ─────────────────────────────────────────── the defect, measured

test('the gallery really does have labels lying under shapes', () => {
  // this is the measurement the fix is for: if it ever drops to zero the
  // documents changed, and the paint-order assertions below stop proving
  // anything, so it is pinned rather than assumed
  let hidden = 0;
  for (const t of TEMPLATES) {
    const doc = docOf(t.id);
    const nodes = Object.values(doc.nodes).filter((n) => !n.hidden);
    for (const c of chips(doc)) {
      if ((c.edge.z ?? 0) > 0) continue;
      if (nodes.some((n) => overlaps(c.rect, n))) hidden++;
    }
  }
  assert.ok(hidden >= 15, `only ${hidden} labels overlap a shape — the corpus changed`);
});

// ─────────────────────────────────────────── the export half

test('every exported connector label is painted after every shape', () => {
  let labels = 0;
  for (const t of TEMPLATES) {
    const order = paintOrder(docToSvg(docOf(t.id)));
    const lastNode = order.lastIndexOf('node');
    const firstLabel = order.indexOf('label');
    labels += order.filter((k) => k === 'label').length;
    if (firstLabel < 0) continue;
    assert.ok(firstLabel > lastNode,
      `${t.id}: a connector label is painted before a shape (${order.join(',')})`);
  }
  assert.ok(labels >= 50, `only ${labels} labels in the corpus`);
});

test('a connector line keeps its z-order — under the shapes, or over them', () => {
  const doc = docOf('microservices-queue');
  const ids = Object.keys(doc.edges);
  doc.edges[ids[0]].z = 2;
  const order = paintOrder(docToSvg(doc));
  const firstNode = order.indexOf('node');
  const lastNode = order.lastIndexOf('node');
  // lines both before and after the shapes: the under/over split still means
  // something, which is the whole reason the label moved instead of the line
  assert.ok(order.slice(0, firstNode).includes('line'), 'no connector paints under the shapes');
  assert.ok(order.slice(lastNode + 1).includes('line'), 'a lifted connector no longer paints over them');
});

test('the label group is the chip and the badge, and the line group is the path', () => {
  const doc = docOf('auth-sequence');
  Object.values(doc.edges)[0].meta = { ...Object.values(doc.edges)[0].meta, seq: 7 };
  const svg = docToSvg(doc);
  // the line group's first child is still the routed path: several tests and
  // every reader of an exported file rely on that
  for (const id of Object.keys(doc.edges)) {
    assert.ok(new RegExp(`<g data-edge-id="${id}"><path d="[^"]+"`).test(svg),
      `${id}: the connector group no longer opens with its path`);
    assert.ok(!new RegExp(`<g data-edge-id="${id}">[^]*?e-lbl-bg`).test(svg.split(`<g data-edge-id="${id}">`)[1]?.split('</g>')[0] ?? ''),
      `${id}: the label is still inside the line group`);
  }
  const first = Object.keys(doc.edges)[0];
  const group = svg.split(`<g data-edge-label="${first}">`)[1].split('</g>')[0];
  assert.ok(group.includes('class="e-lbl-bg"'), 'the label layer lost its chip background');
  assert.ok(group.includes('class="badge-c"'), 'the sequence badge did not travel with its label');
});

test('moving the label did not move the chip: it is still the shared geometry', () => {
  for (const id of ['aws-three-tier', 'microservices-queue', 'k8s-cluster', 'auth-sequence']) {
    const doc = docOf(id);
    const svg = docToSvg(doc);
    for (const c of chips(doc)) {
      const group = svg.split(`<g data-edge-label="${c.edge.id}">`)[1];
      assert.ok(group, `${id}/${c.edge.id}: no label group in the export`);
      const body = group.split('</g>')[0];
      assert.ok(body.includes(
        `<rect x="${round1(c.rect.x)}" y="${round1(c.rect.y)}" width="${round1(c.rect.w)}" ` +
        // (a chip inside a tinted frame carries that frame's fill — VISUAL-1)
        `height="${round1(c.rect.h)}" rx="3" class="e-lbl-bg"`),
        `${id}/${c.edge.id}: the chip is not where edgeLabelGeometry puts it`);
      c.lines.forEach((l, i) => {
        const x = round1(c.rect.x + c.rect.w / 2);
        const y = round1(c.rect.y + EDGE_LABEL_BASELINE + i * EDGE_LABEL_LH);
        assert.ok(body.includes(`<tspan x="${x}" y="${y}">${l}</tspan>`),
          `${id}/${c.edge.id}: line "${l}" is not at ${x},${y}`);
      });
    }
  }
});

// ─────────────────────────────────────────── the canvas half

test('the canvas paints the same four groups in the same order', () => {
  const canvas = src('src/canvas/Canvas.tsx');
  const under = canvas.indexOf('edgesUnder.map(');
  const nodesGroup = canvas.indexOf('nodes.map((n) => (');
  const over = canvas.indexOf('edgesOver.map(');
  const labels = canvas.indexOf('labelledEdges.map(');
  assert.ok(under > 0 && nodesGroup > under, 'the under-connector group no longer precedes the shapes');
  assert.ok(over > nodesGroup, 'the lifted connectors no longer follow the shapes');
  assert.ok(labels > over, 'the connector-label layer is not last — it can be hidden by a shape');
  assert.match(canvas.slice(under, nodesGroup), /part="line"/);
  assert.match(canvas.slice(over, labels), /part="line"/);
  assert.match(canvas.slice(labels), /part="label"/);
});

test('EdgeView draws the label only in its label half', () => {
  const view = src('src/canvas/EdgeView.tsx');
  assert.match(view, /part: 'line' \| 'label'/, 'EdgeView no longer has two halves');
  const split = view.indexOf("if (part === 'label') {");
  assert.ok(split > 0, 'EdgeView has no label branch');
  const lineHalf = view.slice(view.indexOf('data-edge-id={edge.id}'));
  assert.ok(!lineHalf.includes('EDGE_LABEL_BASELINE'),
    'the line half draws the label again — it would be painted twice, once beneath the shapes');
  assert.ok(!lineHalf.includes('badge.cx'), 'the sequence badge is still in the line half');
  // and the label half keeps the shared chip rather than an estimate of it
  const labelHalf = view.slice(split, view.indexOf('data-edge-id={edge.id}'));
  assert.match(labelHalf, /chip\.rect\.x/);
  assert.match(labelHalf, /EDGE_LABEL_BASELINE \+ i \* EDGE_LABEL_LH/);
});
