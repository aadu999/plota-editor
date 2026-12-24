/**
 * Tidy Up: does it make diagrams better, and does it know when to stop?
 *
 * Two reported defects are pinned here. On the container-heavy templates Tidy
 * either did nothing at all (every algorithm scored below the hand layout, and
 * the readout said "0 moved" as though the button were broken) or it ran the
 * whole page through an algorithm that discarded the grouping and produced
 * something the user called ruined — on `microservices-queue` it grew a
 * 1249x616 drawing into a 1428x1173 one, hanging off a 1399x796 page, while
 * the quality score went *up*, because nothing in the score could see the page
 * or see a connector struck through a card.
 *
 * So the assertions come in three groups: the new metric terms measure what
 * they claim to, the in-place tidy preserves the arrangement it is given, and
 * a corpus run over the whole gallery may never make a document worse by any
 * of the measures a reader actually notices.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  runLayout, layoutDoc, applyLayoutTo, graphOfDoc, measure, pageOf,
  tidyInPlace, repackLevel, countEdgeOcclusions, segmentHitsRect, pageFit,
  topLevelGraph, DEFAULT_SPACING,
} from '../src/layout/index.ts';
import { rowsOf } from '../src/layout/tidy.ts';
import { TEMPLATES } from '../src/dsl/templates.ts';
import { codeToDoc } from '../src/dsl/index.ts';

const N = (id, x, y, w = 110, h = 50, extra = {}) => ({ id, x, y, w, h, ...extra });
const E = (from, to) => ({ id: `${from}>${to}`, from, to });
const at = (list, id) => list.find((p) => p.id === id);
const B = (id, x, y, w, h) => ({ id, x, y, w, h });
const inside = (c, f, slack = 1) =>
  c.x >= f.x - slack && c.y >= f.y - slack &&
  c.x + c.w <= f.x + f.w + slack && c.y + c.h <= f.y + f.h + slack;
const overlap = (a, b) =>
  a.x < b.x + b.w - 1 && a.x + a.w > b.x + 1 && a.y < b.y + b.h - 1 && a.y + a.h > b.y + 1;
const docOf = (id) => codeToDoc(TEMPLATES.find((t) => t.id === id).code).doc;

// ─────────────────────────────────────────── the metric sees what a reader sees

test('a connector struck through an unrelated card is counted, a clear one is not', () => {
  const boxes = new Map([
    ['a', B('a', 0, 100, 80, 40)], ['b', B('b', 600, 100, 80, 40)], ['mid', B('mid', 300, 90, 80, 60)],
  ]);
  const nodes = [N('a', 0, 100, 80, 40), N('b', 600, 100, 80, 40), N('mid', 300, 90, 80, 60)];
  assert.equal(countEdgeOcclusions(nodes, boxes, [E('a', 'b')]), 1);

  boxes.set('mid', B('mid', 300, 400, 80, 60));
  nodes[2] = N('mid', 300, 400, 80, 60);
  assert.equal(countEdgeOcclusions(nodes, boxes, [E('a', 'b')]), 0);
});

test('a container is not counted as struck through: edges have to enter it', () => {
  const nodes = [
    N('frame', 200, 0, 400, 300, { container: true }),
    N('kid', 250, 100, 100, 50, { parent: 'frame' }),
    N('out', 0, 110, 80, 40),
  ];
  const boxes = new Map(nodes.map((n) => [n.id, B(n.id, n.x, n.y, n.w, n.h)]));
  assert.equal(countEdgeOcclusions(nodes, boxes, [E('out', 'kid')]), 0);
});

test('segmentHitsRect ignores a graze and catches a run straight through', () => {
  const r = B('r', 100, 100, 100, 100);
  assert.equal(segmentHitsRect(0, 150, 400, 150, r), true);
  assert.equal(segmentHitsRect(0, 100, 400, 100, r), false, 'a line along the top edge is a graze');
  assert.equal(segmentHitsRect(0, 0, 50, 50, r), false);
});

test('pageFit is 1 on the page, drops off it, and is 1 when no page is given', () => {
  const page = { w: 1000, h: 800 };
  assert.equal(pageFit([B('a', 100, 100, 200, 200)], page), 1);
  assert.equal(pageFit([B('a', 100, 100, 200, 200)]), 1);
  assert.ok(pageFit([B('a', 900, 100, 400, 200)], page) < 0.5, 'half off the right edge');
  assert.equal(pageFit([B('a', 1200, 900, 100, 100)], page), 0);
});

test('the score falls when a layout runs off the page, all else equal', () => {
  const nodes = [N('a', 100, 100), N('b', 100, 300)];
  const edges = [E('a', 'b')];
  const on = measure({ nodes, edges, page: { w: 800, h: 600 } });
  const off = measure({
    nodes, edges, page: { w: 800, h: 600 },
    positions: [{ id: 'a', x: 700, y: 100, w: 110, h: 50 }, { id: 'b', x: 700, y: 900, w: 110, h: 50 }],
  });
  assert.ok(off.score < on.score, `off-page scored ${off.score} vs ${on.score}`);
});

test('spacing consistency compares siblings, not shapes in different frames', () => {
  // two frames, evenly spaced inside; the gap *between* the frames is nothing
  // like the gap inside them, and that must not read as inconsistent spacing
  const nodes = [
    N('f1', 0, 0, 400, 200, { container: true }), N('f2', 700, 0, 400, 200, { container: true }),
    N('a', 20, 40, 100, 50, { parent: 'f1' }), N('b', 160, 40, 100, 50, { parent: 'f1' }),
    N('c', 300, 40, 100, 50, { parent: 'f1' }),
    N('d', 720, 40, 100, 50, { parent: 'f2' }), N('e', 860, 40, 100, 50, { parent: 'f2' }),
    N('f', 1000, 40, 100, 50, { parent: 'f2' }),
  ];
  assert.equal(measure({ nodes, edges: [] }).spacingConsistency, 1);
});

// ─────────────────────────────────────────── the in-place tidy

test('rowsOf reads a tall frame and the cards beside it as one row', () => {
  const rows = rowsOf([B('card', 0, 100, 100, 50), B('frame', 200, 60, 400, 300), B('below', 0, 500, 100, 50)]);
  assert.deepEqual(rows.map((r) => r.map((b) => b.id)), [['card', 'frame'], ['below']]);
});

test('rowsOf keeps left-to-right order inside a row and top-to-bottom between them', () => {
  const rows = rowsOf([B('c', 400, 10, 80, 40), B('a', 0, 10, 80, 40), B('b', 200, 10, 80, 40), B('z', 0, 200, 80, 40)]);
  assert.deepEqual(rows.map((r) => r.map((b) => b.id)), [['a', 'b', 'c'], ['z']]);
});

test('repackLevel equalises the gaps in a row without reordering it', () => {
  const packed = repackLevel([B('a', 0, 0, 100, 50), B('b', 130, 0, 100, 50), B('c', 400, 0, 100, 50)], 40, 60);
  const [a, b, c] = ['a', 'b', 'c'].map((id) => at(packed.items, id));
  assert.deepEqual([a.x < b.x, b.x < c.x], [true, true], 'order changed');
  assert.equal(b.x - (a.x + a.w), c.x - (b.x + b.w), 'gaps are still uneven');
});

test('repackLevel aligns columns when the level is a grid, and leaves a ragged one alone', () => {
  const grid = repackLevel([
    B('a', 0, 0, 100, 50), B('b', 140, 0, 100, 50),
    B('c', 6, 120, 100, 50), B('d', 150, 118, 100, 50),
  ], 40, 60);
  assert.equal(at(grid.items, 'a').x, at(grid.items, 'c').x, 'the column did not line up');
  assert.equal(at(grid.items, 'b').x, at(grid.items, 'd').x, 'the column did not line up');

  // a 500 px frame over a 90 px icon is not a column: aligning them would
  // stretch the level to the frame's width per column
  const ragged = repackLevel([
    B('icon', 0, 0, 90, 40), B('note', 120, 0, 90, 40),
    B('frame', 0, 200, 500, 300),
  ], 40, 60);
  assert.ok(ragged.w <= 500 + 1, `ragged level inflated to ${ragged.w}`);
});

test('tidyInPlace keeps children inside their frame and shrinks the frame onto them', () => {
  const graph = {
    nodes: [
      N('f', 0, 0, 900, 700, { container: true, kind: 'group' }),
      N('a', 40, 60, 100, 50, { parent: 'f' }), N('b', 300, 64, 100, 50, { parent: 'f' }),
      N('c', 40, 200, 100, 50, { parent: 'f' }), N('d', 300, 196, 100, 50, { parent: 'f' }),
    ],
    edges: [],
  };
  const out = tidyInPlace(graph, DEFAULT_SPACING);
  const frame = at(out, 'f');
  for (const id of ['a', 'b', 'c', 'd']) assert.ok(inside(at(out, id), frame), `${id} escaped`);
  assert.ok(frame.w < 900 && frame.h < 700, `the frame was not refitted: ${frame.w}x${frame.h}`);
});

test('tidyInPlace packs nested frames inside-out', () => {
  const graph = {
    nodes: [
      N('outer', 0, 0, 1200, 900, { container: true, kind: 'group' }),
      N('inner', 40, 60, 900, 700, { container: true, kind: 'group', parent: 'outer' }),
      N('a', 80, 120, 100, 50, { parent: 'inner' }), N('b', 300, 124, 100, 50, { parent: 'inner' }),
    ],
    edges: [],
  };
  const out = tidyInPlace(graph, DEFAULT_SPACING);
  const [outer, inner] = ['outer', 'inner'].map((id) => at(out, id));
  assert.ok(inside(at(out, 'a'), inner) && inside(at(out, 'b'), inner), 'a leaf left the inner frame');
  assert.ok(inside(inner, outer), 'the inner frame left the outer one');
  assert.ok(inner.w < 900 && outer.w < 1200, 'neither frame was refitted');
});

test('tidyInPlace leaves a locked shape exactly where it is', () => {
  const graph = {
    nodes: [
      N('a', 0, 0, 100, 50), N('b', 137, 3, 100, 50), N('c', 400, 0, 100, 50, { locked: true }),
    ],
    edges: [],
  };
  const out = tidyInPlace(graph, DEFAULT_SPACING);
  assert.deepEqual([at(out, 'c').x, at(out, 'c').y], [400, 0]);
});

test('tidyInPlace never separates a level into overlapping boxes', () => {
  const graph = {
    nodes: [N('a', 0, 0, 200, 100), N('b', 150, 10, 200, 100), N('c', 60, 90, 200, 100)],
    edges: [],
  };
  const out = tidyInPlace(graph, DEFAULT_SPACING);
  for (let i = 0; i < out.length; i++) {
    for (let j = i + 1; j < out.length; j++) {
      assert.ok(!overlap(out[i], out[j]), `${out[i].id} still overlaps ${out[j].id}`);
    }
  }
});

// ─────────────────────────────────────────── the algorithm is chosen for the right level

test('a page of frames is classified as a page of frames, not as its leaves', () => {
  const graph = graphOfDoc(docOf('k8s-cluster'));
  const top = topLevelGraph(graph);
  assert.deepEqual(top.nodes.map((n) => n.id).sort(),
    ['cluster', 'ingress', 'platform', 'state', 'users']);
  assert.ok(top.nodes.filter((n) => n.container).length === 3, 'the frames were dropped from their own level');
  assert.ok(top.edges.length > 0, 'no edge was lifted onto the frames');
});

// ─────────────────────────────────────────── the corpus

test('no bundled template is made worse by Tidy Up', () => {
  for (const t of TEMPLATES) {
    const doc = codeToDoc(t.code).doc;
    const r = layoutDoc(doc, {});
    // `r.before` is the same measurement `r.after` is, on the same axis: a
    // fresh measureDoc would count bends against the default axis instead
    const before = r.before;
    assert.ok(r.after.score >= before.score - 0.05,
      `${t.id}: quality ${before.score} -> ${r.after.score}`);
    assert.ok(r.after.pageFit >= before.pageFit - 0.001,
      `${t.id}: pushed off the page, fit ${before.pageFit} -> ${r.after.pageFit}`);
    assert.ok(r.after.overlaps <= before.overlaps,
      `${t.id}: overlaps ${before.overlaps} -> ${r.after.overlaps}`);
    assert.ok(r.after.containerViolations <= before.containerViolations,
      `${t.id}: children left their frames`);
  }
});

test('a tidied template still fits the page it was drawn on', () => {
  for (const t of TEMPLATES) {
    const doc = codeToDoc(t.code).doc;
    const page = pageOf(doc);
    const out = applied(doc);
    const boxes = Object.values(out.nodes);
    const x1 = Math.max(...boxes.map((n) => n.x + n.w));
    const y1 = Math.max(...boxes.map((n) => n.y + n.h));
    const x0 = Math.min(...boxes.map((n) => n.x));
    const y0 = Math.min(...boxes.map((n) => n.y));
    const grew = (x1 - x0) > (page.w * 1.05) || (y1 - y0) > (page.h * 1.05);
    assert.ok(!grew, `${t.id}: tidy grew the drawing to ${Math.round(x1 - x0)}x${Math.round(y1 - y0)} on a ${page.w}x${page.h} page`);
  }
});

function applied(doc) {
  const r = layoutDoc(doc, {});
  const out = structuredClone(doc);
  applyLayoutTo(out, r);
  return out;
}

test('every container still holds its children after a tidy of the gallery', () => {
  for (const t of TEMPLATES) {
    const out = applied(codeToDoc(t.code).doc);
    for (const n of Object.values(out.nodes)) {
      if (!n.parent) continue;
      const parent = out.nodes[n.parent];
      if (!parent) continue;
      assert.ok(inside(n, parent, 2), `${t.id}: ${n.id} is outside ${n.parent}`);
    }
  }
});

test('the Kubernetes template is left alone, and says so rather than reporting "0 moved"', () => {
  const r = layoutDoc(docOf('k8s-cluster'), {});
  assert.equal(r.strategy, 'unchanged');
  assert.equal(r.moved, 0);
  assert.deepEqual(r.after, r.before, 'an unchanged run must report the numbers it was given');
});

test('the microservices template is kept in place, not rebuilt off the page', () => {
  const doc = docOf('microservices-queue');
  const r = layoutDoc(doc, {});
  /**
   * The defect this pins is the *rebuild*: the grid algorithm used to win here
   * on aggregate score while wrecking the page. It still tries — measured, it
   * scores 68.3 against the drawing's 67.7 — but it now buys that 0.6 points
   * with page fit 1 -> 0.451 and overlaps 0 -> 5, and `runLayout` refuses a
   * candidate that regresses any of those three, so the arrangement survives.
   *
   * Which of the two in-place answers wins is geometry, not guarantee: since
   * the cloud templates draw their components as `cloudTile`s the hand layout
   * is already good enough that straightening it scores 67.6 — below the 67.7
   * it was given — so the run reports `unchanged` rather than `tidied`. Both
   * are "kept in place"; a rebuild is not.
   */
  assert.ok(r.strategy === 'tidied' || r.strategy === 'unchanged',
    `the arrangement was rebuilt: ${r.strategy}`);
  assert.ok(r.after.score >= r.before.score, `${r.before.score} -> ${r.after.score}`);
  assert.equal(r.after.pageFit, 1, 'the drawing hangs off the page');
  assert.ok(r.after.edgeOcclusions <= r.before.edgeOcclusions,
    `more connectors struck through shapes: ${r.before.edgeOcclusions} -> ${r.after.edgeOcclusions}`);
  assert.ok(r.after.overlaps <= r.before.overlaps, 'shapes were pushed into each other');
  // the arrangement survives: each frame keeps the row it was drawn in
  const before = graphOfDoc(doc);
  const rowsBefore = rowsOf(before.nodes.filter((n) => !n.parent).map((n) => B(n.id, n.x, n.y, n.w, n.h)));
  const byId = new Map(r.positions.map((p) => [p.id, p]));
  const rowsAfter = rowsOf(before.nodes.filter((n) => !n.parent).map((n) => {
    const p = byId.get(n.id);
    return B(n.id, p.x, p.y, p.w, p.h);
  }));
  assert.deepEqual(rowsAfter.map((r2) => r2.map((b) => b.id)), rowsBefore.map((r2) => r2.map((b) => b.id)));
});

test('a scattered mess is still rebuilt by an algorithm, not merely straightened', () => {
  let s = 7;
  const rnd = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
  const nodes = [];
  for (let i = 0; i < 18; i++) nodes.push(N(`n${i}`, Math.round(rnd() * 1400), Math.round(rnd() * 900)));
  const edges = [];
  for (let i = 1; i < 18; i++) edges.push(E(`n${Math.floor(rnd() * i)}`, `n${i}`));
  const r = runLayout({ nodes, edges }, {});
  assert.equal(r.strategy, 'algorithm');
  assert.ok(r.after.score > r.before.score);
  assert.ok(r.after.crossings <= r.before.crossings);
});
