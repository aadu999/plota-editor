/**
 * Decision-aware layout (M22): the flowchart conventions for a shape whose
 * branches leave by its vertices, as an ordering and alignment constraint of
 * the layered layout, not a port pick afterwards.
 *
 *   1. a decision's south branch is chosen with the layout: its child on the
 *      decision's vertical (a fixed alignment in Brandes & Köpf), the other
 *      children left and right of it;
 *   2. a leaf fed by one decision alone may sit on the decision's rank,
 *      beside it, entered by a flat edge;
 *   3. sinks fed only by decisions on the last rank;
 *   4. more branches than vertices: the overflow shares a side vertex, a
 *      lane apart, judged on the whole routed drawing;
 *   5. a branch's label next to the vertex it leaves by.
 *
 * Every test is on a generic graph or on the reported decision tree as a
 * whole — none pins a coordinate.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { layered } from '../src/layout/algorithms/layered.ts';
import { balancedCoordinates } from '../src/layout/algorithms/brandesKoepf.ts';
import { DEFAULT_SPACING } from '../src/layout/types.ts';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { spreadDiamondPorts } from '../src/io/mermaidFlowchart.ts';
import { measureRoutedGeometry } from '../src/layout/routedMetrics.ts';
import { planLabels, sourceCandidates, LABEL_CANDIDATES } from '../src/routing/labels.ts';
import { edgeLabelChipRect } from '../src/style/edgeLabelGeometry.ts';
import { FIXTURES } from './corpus/fixtures.mjs';

const box = (id, w = 140, h = 60) => ({ id, x: 0, y: 0, w, h });
const run = (nodes, edges, branching, extra = {}) => layered({
  nodes, edges: edges.map(([from, to], i) => ({ id: `e${i}`, from, to })), direction: 'down',
  spacing: DEFAULT_SPACING, originX: 0, originY: 0, coordinates: 'balanced',
  ...(branching ? { branching } : {}), ...extra,
});
const cx = (out, id) => { const p = out.placements.find((q) => q.id === id); return p.x + p.w / 2; };
const cy = (out, id) => { const p = out.placements.find((q) => q.id === id); return p.y + p.h / 2; };

test('balanced coordinates honour a fixed vertical alignment and keep every separation', () => {
  // three cells over three: without the pair, b sits over the middle of its children
  const layers = [
    [{ id: 'a', along: 100, real: true }, { id: 'b', along: 100, real: true }],
    [{ id: 'x', along: 100, real: true }, { id: 'y', along: 100, real: true }, { id: 'z', along: 100, real: true }],
  ];
  const between = [[['a', 'x'], ['b', 'y'], ['b', 'z']]];
  const plain = balancedCoordinates(layers, between, 40);
  const forced = balancedCoordinates(layers, between, 40, 'median', { forced: [['b', 'z']] });
  assert.notEqual(plain.get('b'), plain.get('z'));
  assert.equal(forced.get('b'), forced.get('z'), 'the forced pair shares one vertical');
  for (const layer of layers) {
    for (let i = 1; i < layer.length; i++) {
      assert.ok(forced.get(layer[i].id) - forced.get(layer[i - 1].id) >= 140 - 1e-6, 'separation holds');
    }
  }
  // a pair crossing one already forced is refused, not drawn crossed
  const both = balancedCoordinates(layers, between, 40, 'median', { forced: [['b', 'x'], ['a', 'y']] });
  assert.ok(both.get('a') < both.get('b') && both.get('x') < both.get('y'));
});

test('a decision sits over the child its south branch leads to; the others go west and east of it', () => {
  const nodes = [box('s'), box('d', 160, 80), box('w'), box('m'), box('e'), box('end')];
  const edges = [['s', 'd'], ['d', 'w'], ['d', 'm'], ['d', 'e'], ['m', 'end']];
  const decisions = new Set(['d']);
  const out = run(nodes, edges, { decisions });
  assert.equal(cx(out, 'd'), cx(out, 'm'), 'the middle child is under the decision');
  assert.ok(cx(out, 'w') < cx(out, 'd') && cx(out, 'e') > cx(out, 'd'));
  assert.equal(cx(out, 'm'), cx(out, 'end'), 'and the chain carries on straight');
  // with two children, the one that carries the flow on goes south, not the outcome
  const out2 = run([box('d', 160, 80), box('leaf'), box('next'), box('after')],
    [['d', 'leaf'], ['d', 'next'], ['next', 'after']], { decisions });
  assert.equal(cx(out2, 'd'), cx(out2, 'next'));
});

test('a south branch leads to the child fed by it alone, not to an outcome shared with other decisions', () => {
  // `pg` is fed by three decisions: each decision's own child goes south,
  // and `pg` stays between its feeders
  const nodes = ['r', 'a', 'b', 'c', 'pg', 'x', 'y', 'z'].map((id) => box(id));
  const edges = [['r', 'a'], ['r', 'b'], ['r', 'c'], ['a', 'pg'], ['b', 'pg'], ['c', 'pg'], ['a', 'x'], ['b', 'y'], ['c', 'z']];
  const out = run(nodes, edges, { decisions: new Set(['a', 'b', 'c']) });
  for (const [d, own] of [['a', 'x'], ['b', 'y'], ['c', 'z']]) assert.equal(cx(out, d), cx(out, own), `${d} over ${own}`);
  assert.ok(cx(out, 'pg') > cx(out, 'a') && cx(out, 'pg') < cx(out, 'c'));
});

test('a leaf fed by one decision alone sits beside it on its rank, the branch a flat run long enough for its label', () => {
  const nodes = [box('s'), box('d', 160, 80), box('stop'), box('go'), box('end')];
  const edges = [['s', 'd'], ['d', 'go'], ['d', 'stop'], ['go', 'end']];
  const flatRoom = new Map([['d stop', 180]]);
  const out = run(nodes, edges, { decisions: new Set(['d']), lateral: true, flatRoom });
  assert.equal(out.rank.stop, out.rank.d, 'same rank');
  assert.equal(cy(out, 'stop'), cy(out, 'd'), 'one horizontal line');
  assert.deepEqual(out.lateral, { stop: 'after' }, 'declared after the branch that carries on: east');
  const d = out.placements.find((p) => p.id === 'd'), l = out.placements.find((p) => p.id === 'stop');
  assert.ok(l.x - (d.x + d.w) >= 180 - 1, 'the run between them holds the label');
  assert.equal(cx(out, 'go'), cx(out, 'd'), 'the branch that carries on goes south');
  // off by default
  const plain = run(nodes, edges, { decisions: new Set(['d']) });
  assert.notEqual(plain.rank.stop, plain.rank.d);
});

test('outcomes fed only by decisions stand on the last rank', () => {
  const nodes = ['q1', 'q2', 'q3', 'o1', 'o2', 'o3', 'o4', 'p', 'step'].map((id) => box(id));
  const edges = [['q1', 'o1'], ['q1', 'q2'], ['q2', 'o2'], ['q2', 'q3'], ['q3', 'o3'], ['q3', 'o4'], ['q1', 'p'], ['p', 'step']];
  const out = run(nodes, edges, { decisions: new Set(['q1', 'q2', 'q3']), sinksLast: true });
  const last = Math.max(...Object.values(out.rank));
  for (const o of ['o1', 'o2', 'o3', 'o4']) assert.equal(out.rank[o], last, `${o} on the last rank`);
  assert.notEqual(out.rank.step, last, 'a sink fed by a step is not moved');
  // and no rank is left empty
  assert.deepEqual([...new Set(Object.values(out.rank))].sort((a, b) => a - b), [...Array(last + 1).keys()]);
});

test('branching is deterministic and leaves graphs without decisions untouched', () => {
  const nodes = ['a', 'b', 'c', 'd', 'e'].map((id) => box(id));
  const edges = [['a', 'b'], ['a', 'c'], ['b', 'd'], ['c', 'd'], ['d', 'e']];
  const none = run(nodes, edges, null);
  const empty = run(nodes, edges, { decisions: new Set(), lateral: true, sinksLast: true });
  assert.deepEqual(empty.placements, none.placements);
  const br = { decisions: new Set(['a']), lateral: true, sinksLast: true };
  assert.deepEqual(run(nodes, edges, br).placements, run(nodes, edges, br).placements);
});

test('five ends on a decision: no apex takes more than two, and a shared vertex is kept only when the routed drawing holds', () => {
  const n = (id, kind, x, y, w = 140, h = 60) => ({ id, kind, x, y, w, h, text: id });
  const nodes = {
    top: n('top', 'process', 380, 20),
    d: n('d', 'decision', 360, 160, 180, 80),
    a: n('a', 'process', 40, 360), b: n('b', 'process', 240, 360),
    c: n('c', 'process', 520, 360), e: n('e', 'process', 720, 360),
  };
  const mk = (id, from, to) => ({ id, from: { node: from, port: 's', soft: true }, to: { node: to, port: 'n', soft: true }, routing: 'orthogonal' });
  const edges = Object.fromEntries([
    mk('in', 'top', 'd'), mk('da', 'd', 'a'), mk('db', 'd', 'b'), mk('dc', 'd', 'c'), mk('de', 'd', 'e'),
  ].map((e) => [e.id, e]));
  const routed = () => measureRoutedGeometry({ nodes, edges, order: Object.keys(nodes) });
  const before = routed();
  spreadDiamondPorts(nodes, edges);
  const at = {};
  for (const e of Object.values(edges)) {
    const end = e.from.node === 'd' ? e.from : e.to;
    at[end.port] = (at[end.port] ?? 0) + 1;
  }
  assert.ok(Object.values(at).every((k) => k <= 2), `at most two per vertex: ${JSON.stringify(at)}`);
  assert.ok(Object.keys(at).length >= 3, 'the ends are spread over the vertices');
  const after = routed();
  assert.ok(after.crossings + after.overlaps <= before.crossings + before.overlaps);
});

test("a decision's branch label is placed at the vertex it leaves by", () => {
  // candidates start where the chip clears the shape and stay on the first run
  const pts = [{ x: 0, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 200 }];
  const c = sourceCandidates(pts, { w: 40, h: 15 });
  assert.ok(c[0] < 0.1, 'first spot near the source');
  assert.ok(c.slice(0, c.indexOf(0.5)).every((t, i, a) => i === 0 || t > a[i - 1]));
  for (const t of LABEL_CANDIDATES) assert.ok(c.includes(t), 'the usual spots stay as the fallback');
  // on a document: the label of a long branch out of a decision is nearer its source
  const nodes = {
    d: { id: 'd', kind: 'decision', x: 0, y: 0, w: 160, h: 80, text: 'd' },
    p: { id: 'p', kind: 'process', x: 560, y: 10, w: 140, h: 60, text: 'p' },
    q: { id: 'q', kind: 'process', x: 0, y: 280, w: 140, h: 60, text: 'q' },
    r: { id: 'r', kind: 'process', x: 560, y: 290, w: 140, h: 60, text: 'r' },
  };
  const edges = [
    { id: 'e1', from: { node: 'd', port: 'e' }, to: { node: 'p', port: 'w' }, label: 'No', routing: 'orthogonal' },
    { id: 'e2', from: { node: 'q', port: 'e' }, to: { node: 'r', port: 'w' }, label: 'No', routing: 'orthogonal' },
  ];
  const line = (e) => e.id === 'e1' ? [{ x: 160, y: 40 }, { x: 560, y: 40 }] : [{ x: 140, y: 310 }, { x: 560, y: 310 }];
  const plan = planLabels({ edges, nodes, points: line, metrics: () => ({ fs: 11, weight: 500 }) });
  assert.ok(plan.e1.t < 0.25, `decision branch label near its vertex (t ${plan.e1.t})`);
  assert.equal(plan.e2.t, 0.5, 'any other connector keeps the midpoint');
  const chip = edgeLabelChipRect(line(edges[0]), plan.e1.t, 'No', 11, 500, plan.e1);
  assert.ok(chip.x >= nodes.d.x + nodes.d.w, 'clear of the diamond');
});

test('the reported decision tree: branches on distinct vertices or lanes, a straight south chain, outcomes on one row', () => {
  const fx = FIXTURES.find((f) => f.id === 'datastore');
  const doc = mermaidToDoc(fx.src).doc;
  const nodes = doc.nodes;
  const cxOf = (id) => nodes[id].x + nodes[id].w / 2;
  const cyOf = (id) => nodes[id].y + nodes[id].h / 2;
  // every decision: no vertex carries more than two ends, two only on a side vertex
  for (const d of Object.values(nodes).filter((n) => n.kind === 'decision')) {
    const at = {};
    for (const e of Object.values(doc.edges)) {
      if (e.from.node === d.id) at[e.from.port] = (at[e.from.port] ?? 0) + 1;
      if (e.to.node === d.id) at[e.to.port] = (at[e.to.port] ?? 0) + 1;
    }
    for (const [v, k] of Object.entries(at)) {
      assert.ok(k === 1 || (k === 2 && (v === 'e' || v === 'w')), `${d.id}: ${JSON.stringify(at)}`);
    }
  }
  // the main path down the middle is one vertical
  const chain = ['start', 'data', 'access', 'product', 'search'];
  for (const id of chain) assert.ok(Math.abs(cxOf(id) - cxOf('start')) <= 1, `${id} on the main vertical`);
  // the outcomes (stores) stand on one row
  const stores = ['vec', 'pg', 'kv', 'search', 'wh', 'obj'];
  for (const id of stores) assert.ok(Math.abs(cyOf(id) - cyOf('pg')) <= 1, `${id} on the outcome row`);
  const g = measureRoutedGeometry(doc);
  assert.ok(g.crossings + g.overlaps <= 1, `routed crossings ${g.crossings}, overlaps ${g.overlaps}`);
  assert.ok(g.bends < 25, `bends ${g.bends} (25 before M22)`);
});
