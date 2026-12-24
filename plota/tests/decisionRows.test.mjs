/**
 * Decision rows and the judge's form term (M23).
 *
 *   1. a two- or three-way decision's outcomes on its own rank, one each side
 *      (flat edges), leaves or not; what follows them on the next rank, the
 *      next decision centred under this one;
 *   2. the outcomes that may stand there: fed by the decision alone, not a
 *      branching decision, not too wide; with a south branch, one that
 *      carries on only when the south one is the decision's own way on;
 *   3. the merged ranking stays acyclic with a loop's return;
 *   4. the form term (rows, area, symmetry) and the tie-break rules;
 *   5. end to end: the reported request flow drawn as the 3 × 3 grid, and a
 *      code flowchart through the same conventions.
 *
 * Generic graphs, or a chart as a whole; no coordinate is pinned.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { layered } from '../src/layout/algorithms/layered.ts';
import { DEFAULT_SPACING } from '../src/layout/types.ts';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { codeToDoc } from '../src/dsl/index.ts';
import { compactWins, decisionRowsHeld, dominates, formOf, rowsMayWin } from '../src/layout/form.ts';
import { measureRoutedGeometry } from '../src/layout/routedMetrics.ts';
import { FIXTURES } from './corpus/fixtures.mjs';

const box = (id, w = 140, h = 60) => ({ id, x: 0, y: 0, w, h });
const run = (nodes, edges, branching, direction = 'down') => layered({
  nodes, edges: edges.map(([from, to], i) => ({ id: `e${i}`, from, to })), direction,
  spacing: DEFAULT_SPACING, originX: 0, originY: 0, coordinates: 'balanced',
  ...(branching ? { branching } : {}),
});
const at = (out, id) => out.placements.find((q) => q.id === id);
const cx = (out, id) => { const p = at(out, id); return p.x + p.w / 2; };
const cy = (out, id) => { const p = at(out, id); return p.y + p.h / 2; };

// the request flow's shape: two two-way decisions, a retry loop back
const REQUEST = {
  nodes: [box('a'), box('b', 170, 80), box('c'), box('d'), box('e', 170, 80), box('f'), box('g')],
  edges: [['a', 'b'], ['b', 'c'], ['b', 'd'], ['c', 'e'], ['e', 'f'], ['e', 'g'], ['g', 'c']],
  decisions: new Set(['b', 'e']),
};

test('a two-way decision\'s outcomes stand on its row, one each side; the next decision is centred under it', () => {
  const out = run(REQUEST.nodes, REQUEST.edges, { decisions: REQUEST.decisions, rows: true });
  for (const [d, x, y] of [['b', 'c', 'd'], ['e', 'f', 'g']]) {
    assert.equal(out.rank[x], out.rank[d], `${x} on ${d}'s rank`);
    assert.equal(out.rank[y], out.rank[d], `${y} on ${d}'s rank`);
    assert.ok((cx(out, x) - cx(out, d)) * (cx(out, y) - cx(out, d)) < 0, `${d}'s outcomes either side of it`);
  }
  assert.equal(out.rankCount, 3, 'start, and one row per decision');
  assert.equal(out.rank.e, out.rank.b + 1, 'the flow resumes on the next rank');
  assert.ok(Math.abs(cx(out, 'e') - cx(out, 'b')) <= 1, 'the next decision centred under this one');
  // the loop's return runs straight: the retry stands under the step it returns to
  assert.ok(Math.abs(cx(out, 'g') - cx(out, 'c')) <= 1, 'the side the retry takes is the side it returns to');
  // without the option nothing of this happens
  const plain = run(REQUEST.nodes, REQUEST.edges, { decisions: REQUEST.decisions });
  assert.ok(plain.rankCount > 3);
});

test('a three-way decision keeps its way on south and puts the two ends beside it', () => {
  const nodes = [box('s'), box('d', 160, 80), box('w'), box('m'), box('e'), box('next')];
  const edges = [['s', 'd'], ['d', 'w'], ['d', 'm'], ['d', 'e'], ['m', 'next']];
  const out = run(nodes, edges, { decisions: new Set(['d']), rows: true });
  assert.equal(out.rank.w, out.rank.d);
  assert.equal(out.rank.e, out.rank.d);
  assert.equal(out.rank.m, out.rank.d + 1, 'the one that carries on goes south');
  assert.ok(Math.abs(cx(out, 'm') - cx(out, 'd')) <= 1);
  assert.ok(cx(out, 'w') < cx(out, 'd') && cx(out, 'e') > cx(out, 'd'));
});

test('an outcome shared with another decision, a branching decision, or a wide shape stays off the row', () => {
  // `pg` is fed by two decisions; `q` is itself a two-way decision; `wide` is too wide
  const nodes = [box('r'), box('a', 160, 80), box('b', 160, 80), box('pg'), box('x'), box('q', 160, 80), box('q1'), box('q2'), box('wide', 400, 60)];
  const edges = [['r', 'a'], ['a', 'pg'], ['a', 'b'], ['b', 'pg'], ['b', 'x'], ['b', 'wide'], ['x', 'q'], ['q', 'q1'], ['q', 'q2']];
  const out = run(nodes, edges, { decisions: new Set(['a', 'b', 'q']), rows: true });
  assert.notEqual(out.rank.pg, out.rank.a, 'a shared outcome is not on either feeder\'s row');
  assert.notEqual(out.rank.pg, out.rank.b);
  assert.notEqual(out.rank.wide, out.rank.b, 'nor a shape wider than the row allows');
  assert.equal(out.rank.q1, out.rank.q, 'a decision further down makes its own row');
});

test('the main flow is not turned sideways for an end shared further down', () => {
  // each gate: pass carries on, fail goes to one shared sink — the pass must
  // not stand beside the gate with the shared failure below (a staircase)
  const nodes = [box('s'), box('g1', 160, 80), box('p1'), box('g2', 160, 80), box('p2'), box('fix'), box('done')];
  const edges = [['s', 'g1'], ['g1', 'p1'], ['g1', 'fix'], ['p1', 'g2'], ['g2', 'p2'], ['g2', 'fix'], ['p2', 'done']];
  const out = run(nodes, edges, { decisions: new Set(['g1', 'g2']), rows: true });
  assert.notEqual(out.rank.p1, out.rank.g1);
  assert.notEqual(out.rank.p2, out.rank.g2);
});

test('rows are ranked as one vertex, and a loop\'s return keeps the ranking acyclic', () => {
  // the retry returns to the decision's own outcome: merged, it must not cycle
  const nodes = [box('s'), box('d', 160, 80), box('ok'), box('retry'), box('end')];
  const edges = [['s', 'd'], ['d', 'ok'], ['d', 'retry'], ['retry', 's'], ['ok', 'end']];
  const out = run(nodes, edges, { decisions: new Set(['d']), rows: true });
  for (const p of out.placements) assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y));
  assert.equal(out.rank.ok, out.rank.d);
  assert.ok(out.rank.end > out.rank.d, 'what follows an outcome on the row goes below it');
  // deterministic
  assert.deepEqual(run(nodes, edges, { decisions: new Set(['d']), rows: true }), out);
});

test('across a left-to-right chart the outcomes stand above and below the decision', () => {
  const out = run(REQUEST.nodes, REQUEST.edges, { decisions: REQUEST.decisions, rows: true }, 'right');
  assert.equal(out.rank.c, out.rank.b);
  assert.ok((cy(out, 'c') - cy(out, 'b')) * (cy(out, 'd') - cy(out, 'b')) < 0);
  assert.ok(Math.abs(cx(out, 'c') - cx(out, 'b')) <= 1, 'on the decision\'s column');
});

const docOf = (shapes, edges) => ({
  nodes: Object.fromEntries(shapes.map((n) => [n.id, { kind: 'process', ...n }])),
  edges: Object.fromEntries(edges.map(([a, b], i) => [`e${i}`, { id: `e${i}`, from: { node: a }, to: { node: b } }])),
});

test('the form term counts rows, empty area and lopsided decisions', () => {
  const s = (id, x, y, kind) => ({ id, x, y, w: 100, h: 50, ...(kind ? { kind } : {}) });
  // one decision, its two outcomes on its row either side, against the same in a column with a spur
  const row = docOf([s('d', 200, 0, 'decision'), s('a', 0, 0), s('b', 400, 0)], [['d', 'a'], ['d', 'b']]);
  const col = docOf([s('d', 0, 0, 'decision'), s('a', 0, 150), s('b', 200, 150)], [['d', 'a'], ['d', 'b']]);
  const area = (d) => { const ns = Object.values(d.nodes); const x0 = Math.min(...ns.map((n) => n.x)), x1 = Math.max(...ns.map((n) => n.x + n.w)); const y0 = Math.min(...ns.map((n) => n.y)), y1 = Math.max(...ns.map((n) => n.y + n.h)); return (x1 - x0) * (y1 - y0); };
  assert.ok(formOf(row, area(row)) < formOf(col, area(col)), 'one row, symmetric, beats two rows, lopsided');
  assert.equal(decisionRowsHeld(row), 1);
  assert.equal(decisionRowsHeld(col), 0);
  // the axis follows the declared direction
  assert.equal(decisionRowsHeld(row, 'LR'), 0);
});

test('the tie-break rules: compact only when as readable, rows only within the allowance', () => {
  const v = (o) => ({ penalty: 0, conflicts: 0, titles: 0, labelHits: 0, bends: 10, length: 1000, area: 1e5, form: 10, shared: 0, hops: 0, aspect: 1, inBand: true, ...o });
  const base = v({});
  assert.ok(compactWins(v({ form: 9, bends: 12, length: 1090 }), base), 'a turn or two and 9 % for a row');
  assert.ok(!compactWins(v({ form: 9.8 }), base), 'not for less than half a row');
  assert.ok(!compactWins(v({ form: 5, conflicts: 1 }), base), 'never for a crossing');
  assert.ok(!compactWins(v({ form: 5, hops: 1 }), base), 'nor a crossing at a shared shape');
  assert.ok(!compactWins(v({ form: 5, bends: 14 }), base), 'nor past the bend allowance');
  assert.ok(!compactWins(v({ form: 5, inBand: false }), base), 'nor out of the page band');
  // a penalty win at equal trips is held to the allowance; fewer trips is not
  assert.ok(!rowsMayWin(v({ penalty: -1, bends: 15 }), base));
  assert.ok(rowsMayWin(v({ penalty: -1, bends: 15, conflicts: -1 }), base));
  assert.ok(rowsMayWin(v({ bends: 4, length: 1300 }), base), 'fewer bends at equal penalty is the ordinary rule');
  assert.ok(!rowsMayWin(v({ conflicts: -1, shared: 2 }), base), 'a crossing is not traded for a shared trunk');
  assert.ok(dominates(v({ bends: 8 }), base) && !dominates(v({ bends: 8, length: 1001 }), base));
});

test('the reported request flow is drawn as the compact grid: three rows, outcomes beside their decisions', () => {
  const f = FIXTURES.find((x) => x.id === 'request');
  const r = mermaidToDoc(f.src);
  assert.ok(r.ok);
  const n = r.doc.nodes;
  const shapes = Object.values(n).filter((s) => s.kind !== 'group');
  const rows = new Set(shapes.map((s) => Math.round(s.y + s.h / 2)));
  assert.equal(rows.size, 3, 'start, and one row for each decision');
  assert.equal(decisionRowsHeld(r.doc, 'TD'), 2);
  const c = (id) => n[id].x + n[id].w / 2;
  assert.ok(Math.abs(c('E') - c('B')) <= 1, 'the second decision centred under the first');
  const g = measureRoutedGeometry(r.doc);
  assert.equal(g.crossings + g.overlaps, 0);
  // the same chart with the conventions off is the stock five-row drawing
  const off = mermaidToDoc(f.src, { branching: false });
  assert.ok(new Set(Object.values(off.doc.nodes).map((s) => Math.round(s.y + s.h / 2))).size > 3);
});

test('a code flowchart gets the same conventions, judged', () => {
  const code = `title: Request
mode: flowchart

a "Start: request received" [shape: start]
b "Valid payload?" [shape: decision]
c "Process data"
d "Return 400" [shape: stop]
e "DB save successful?" [shape: decision]
f "Return 200" [shape: end]
g "Retry or fallback"

a > b
b > c: Yes
b > d: No
c > e
e > f: Yes
e > g: No
g > c: retry
`;
  const { doc } = codeToDoc(code);
  assert.equal(decisionRowsHeld(doc, 'TD'), 2, 'both decisions drawn with their outcomes on their row');
  const g = measureRoutedGeometry(doc);
  assert.equal(g.crossings + g.overlaps, 0);
  assert.deepEqual(codeToDoc(code).doc.nodes, doc.nodes, 'deterministic');
});
