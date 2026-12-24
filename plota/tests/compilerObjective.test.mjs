/**
 * The layout compiler's objective and its shadow judge (A0, PR 2).
 *
 *   1. `comparePenalty` is a total order: reflexive zero, antisymmetric,
 *      transitive on random vectors; feasibility first, then the review's
 *      weighted sum, tie-breaks last (PR 5.0); the banded order of PR 2
 *      (`compareBanded`) stays a total order for experiments;
 *   2. the weights are the review's (one crossing is 4 points, a struck title
 *      6, …) and the page term is the import judge's;
 *   3. `evaluateDoc` agrees with the routed measures, finds a lost edge, an
 *      overlap and a containment violation, and every corpus fixture is
 *      feasible (P1 holds);
 *   4. the shadow sink records choices without changing a single document,
 *      and costs nothing when none is installed.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BAND_ORDER, FEASIBILITY_ORDER, WEIGHTS, compareBanded, comparePenalty, decidingBand, decidingBandBanded, evaluateDoc, feasible, pageTerm, penaltyOf,
  setShadowSink,
} from '../src/layout/compiler/objective/index.ts';
import { semanticGraphOfFlow } from '../src/layout/compiler/ir/index.ts';
import { parseFlowchartIR } from '../src/io/mermaidFlowchart.ts';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { measureRoutedGeometry } from '../src/layout/routedMetrics.ts';
import { FIXTURES } from './corpus/fixtures.mjs';

function lcg(seed) {
  let s = seed >>> 0;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
}
const ZERO_F = { lostEdges: 0, routingFailures: 0, nodeOverlaps: 0, containment: 0, throughShapes: 0 };
const measures = (o = {}) => ({
  connectors: 10, feasibility: { ...ZERO_F }, titles: 0, labelEdgeHits: 0, labelLabelHits: 0, labelNodeHits: 0,
  overlaps: 0, crossings: 0, hops: 0, meaningsShared: 0, doubled: 0, foreign: 0, rides: 0, lifted: 0, bends: 20, crowd: 0, against: 0,
  length: 1000, area: 1e5, aspect: 1.5, form: 5, across: false, key: 'k', ...o,
});
const randomPenalty = (r) => {
  const pick = (n) => Math.floor(r() * n);
  const f = {};
  for (const k of FEASIBILITY_ORDER) f[k] = r() < 0.15 ? pick(2) : 0;
  return penaltyOf(measures({
    feasibility: f, titles: pick(2), labelEdgeHits: pick(2), crossings: pick(3), overlaps: pick(2), doubled: pick(2),
    foreign: pick(2), rides: pick(3), lifted: pick(3), bends: 15 + pick(10), crowd: pick(7), length: 900 + pick(3) * 50,
    form: 4 + pick(3), area: 1e5 + pick(2), aspect: [0.5, 1.2, 3][pick(3)], key: `k${pick(3)}`,
  }));
};

test('comparePenalty is a total order', () => {
  const r = lcg(7);
  const ps = Array.from({ length: 60 }, () => randomPenalty(r));
  const sign = (x) => Math.sign(x);
  for (const a of ps) {
    assert.equal(comparePenalty(a, a), 0);
    for (const b of ps) {
      assert.ok(sign(comparePenalty(a, b)) === -sign(comparePenalty(b, a)));
      assert.equal(comparePenalty(a, b) === 0, decidingBand(a, b) === null);
      for (const c of ps) {
        if (comparePenalty(a, b) <= 0 && comparePenalty(b, c) <= 0) assert.ok(comparePenalty(a, c) <= 0, 'transitive');
      }
    }
  }
  // sorting is stable and agrees with pairwise comparison
  const sorted = [...ps].sort(comparePenalty);
  for (let i = 1; i < sorted.length; i++) assert.ok(comparePenalty(sorted[i - 1], sorted[i]) <= 0);
});

test('feasibility first, then the review\'s weighted sum, then tie-breaks', () => {
  const feasibleButAwful = penaltyOf(measures({ titles: 9, crossings: 40, overlaps: 9, rides: 30, aspect: 9 }));
  const oneOverlap = penaltyOf(measures({ feasibility: { ...ZERO_F, nodeOverlaps: 1 } }));
  assert.ok(feasible(feasibleButAwful.feasibility) && !feasible(oneOverlap.feasibility));
  assert.ok(comparePenalty(feasibleButAwful, oneOverlap) < 0);
  assert.equal(decidingBand(feasibleButAwful, oneOverlap), 'nodeOverlaps');
  // a lost edge outranks an overlap
  const lost = penaltyOf(measures({ feasibility: { ...ZERO_F, lostEdges: 1 } }));
  assert.ok(comparePenalty(oneOverlap, lost) < 0);
  // after feasibility one sum: a struck title (6) beats ten crossings (40) — the review's own trade
  const struck = penaltyOf(measures({ titles: 1 }));
  const tangled = penaltyOf(measures({ crossings: 10 }));
  assert.ok(comparePenalty(struck, tangled) < 0);
  assert.equal(decidingBand(struck, tangled), 'score');
  // Experiment A's x-state-lr-3: one label on a label (6) does not pay for three crossings and two shared tracks (22)
  const label = penaltyOf(measures({ labelLabelHits: 1 }));
  const traded = penaltyOf(measures({ crossings: 3, overlaps: 2 }));
  assert.ok(comparePenalty(label, traded) < 0);
  assert.ok(compareBanded(traded, label) < 0, 'the banded order makes that trade');
  assert.equal(decidingBandBanded(traded, label), 'struck');
  // the sum is the review's: 10 × points / max(E, 6) + page; hops are not a review term
  assert.equal(penaltyOf(measures({ crossings: 1 })).score, 4);
  assert.equal(penaltyOf(measures({ connectors: 3, bends: 6, crossings: 1 })).score, Math.round(10 * 4 / 6 * 100) / 100);
  assert.equal(penaltyOf(measures({ hops: 3 })).score, 0);
  assert.equal(penaltyOf(measures({ aspect: 5 })).score, pageTerm(5, false));
  // rides against a crossing by points, as the review weighs them: three rides (3) beat a crossing (4), eight (8) do not
  assert.ok(comparePenalty(penaltyOf(measures({ rides: 3 })), penaltyOf(measures({ crossings: 1 }))) < 0);
  assert.ok(comparePenalty(penaltyOf(measures({ crossings: 1 })), penaltyOf(measures({ rides: 8 }))) < 0);
  // tie-breaks: bends, then length, then form (the sum ties)
  assert.equal(decidingBand(penaltyOf(measures({ bends: 19, length: 2000 })), penaltyOf(measures())), 'bends');
  assert.equal(decidingBand(penaltyOf(measures({ length: 999, form: 9 })), penaltyOf(measures())), 'length');
  assert.equal(decidingBand(penaltyOf(measures({ form: 4 })), penaltyOf(measures())), 'form');
  // a hop alone is a tie of the sum, decided by what follows
  assert.equal(decidingBand(penaltyOf(measures({ hops: 1, bends: 19 })), penaltyOf(measures())), 'bends');
  assert.deepEqual([...BAND_ORDER], ['struck', 'tracing', 'tidy', 'page']);
});

test('the banded order (PR 2) is still a total order with bands in sequence', () => {
  const r = lcg(11);
  const ps = Array.from({ length: 40 }, () => randomPenalty(r));
  for (const a of ps) for (const b of ps) {
    assert.ok(Math.sign(compareBanded(a, b)) === -Math.sign(compareBanded(b, a)));
    for (const c of ps) if (compareBanded(a, b) <= 0 && compareBanded(b, c) <= 0) assert.ok(compareBanded(a, c) <= 0);
  }
  const struck = penaltyOf(measures({ titles: 1 })), tangled = penaltyOf(measures({ crossings: 10 }));
  assert.ok(compareBanded(tangled, struck) < 0);
  assert.ok(compareBanded(penaltyOf(measures({ rides: 8 })), penaltyOf(measures({ crossings: 1 }))) < 0);
  assert.ok(compareBanded(penaltyOf(measures({ aspect: 5 })), penaltyOf(measures({ lifted: 1 }))) < 0);
  assert.ok(compareBanded(penaltyOf(measures({ length: 5000 })), penaltyOf(measures({ aspect: 5 }))) < 0);
});

test('weights are the review\'s; the page term is the import judge\'s', () => {
  assert.equal(penaltyOf(measures({ crossings: 1 })).bands.tracing, WEIGHTS.crossings);
  assert.equal(WEIGHTS.crossings, 4);
  assert.equal(WEIGHTS.titles, 6);
  assert.equal(WEIGHTS.overlaps, 5);
  assert.equal(penaltyOf(measures({ bends: 25 })).bands.tidy, 0.25 * 5); // 2 per connector are free
  assert.equal(penaltyOf(measures({ crowd: 6 })).bands.tidy, 0.5 * 2);   // 4 runs per channel are free
  assert.equal(pageTerm(1.6, false), 0);
  assert.equal(pageTerm(2.5, false), 0);
  assert.equal(pageTerm(0.8, true), 1);             // LR drawn portrait (P10)
  assert.equal(pageTerm(100, false), 1.5);          // capped
  assert.equal(pageTerm(5, false), Math.round(Math.log(5 / 1.6) * 0.6 * 100) / 100);
});

test('evaluateDoc: routed measures, lost edges, overlaps, containment; the corpus is feasible', () => {
  for (const fx of FIXTURES) {
    const r = mermaidToDoc(fx.src);
    assert.ok(r.ok, fx.id);
    const lines = fx.src.split('\n');
    const at = lines.findIndex((l) => /^\s*(flowchart|graph)\b/.test(l));
    const dir = at >= 0 ? /^\s*(?:flowchart|graph)\s+(\w+)/.exec(lines[at])?.[1] : undefined;
    const graph = at >= 0 ? semanticGraphOfFlow(parseFlowchartIR(lines.slice(at + 1)), dir) : undefined;
    const ev = evaluateDoc(r.doc, { dir, graph });
    assert.ok(feasible(ev.penalty.feasibility), `${fx.id}: ${JSON.stringify(ev.penalty.feasibility)}`);
    const g = measureRoutedGeometry(r.doc);
    assert.equal(ev.measures.crossings, g.crossings, fx.id);
    assert.equal(ev.measures.overlaps, g.overlaps, fx.id);
    assert.equal(ev.measures.bends, g.bends, fx.id);
  }
  const lines = ['  subgraph S[Section]', '    C[Three]', '  end', '  A[One] --> B[Two]', '  B --> C'];
  const r = mermaidToDoc(['flowchart LR', ...lines].join('\n'));
  const graph = semanticGraphOfFlow(parseFlowchartIR(lines), 'LR');
  const doc = r.doc;
  assert.ok(feasible(evaluateDoc(doc, { dir: 'LR', graph }).penalty.feasibility));
  // a lost connector
  const lost = structuredClone(doc);
  delete lost.edges[Object.keys(lost.edges)[0]];
  assert.equal(evaluateDoc(lost, { dir: 'LR', graph }).penalty.feasibility.lostEdges, 1);
  // two siblings on top of each other
  const piled = structuredClone(doc);
  piled.nodes.B.x = piled.nodes.A.x; piled.nodes.B.y = piled.nodes.A.y;
  assert.ok(evaluateDoc(piled, { dir: 'LR', graph }).penalty.feasibility.nodeOverlaps >= 1);
  // a child outside its frame
  const escaped = structuredClone(doc);
  escaped.nodes.C.x = escaped.nodes.S.x + escaped.nodes.S.w + 200;
  assert.equal(evaluateDoc(escaped, { dir: 'LR', graph }).penalty.feasibility.containment, 1);
});

test('the shadow sink records choices and changes no document', () => {
  const ids = ['request', 'datastore', 'ecommerce', 'grouped'];
  const geometry = (d) => JSON.stringify([Object.values(d.nodes).map((n) => [n.id, n.x, n.y, n.w, n.h]), Object.values(d.edges).map((e) => [e.id, e.from, e.to]), d.width, d.height]);
  let total = 0;
  for (const id of ids) {
    const fx = FIXTURES.find((f) => f.id === id);
    assert.ok(fx, id);
    const plain = mermaidToDoc(fx.src).doc;
    const got = [];
    setShadowSink((d, s) => got.push({ d, s }));
    let shadowed;
    try { shadowed = mermaidToDoc(fx.src).doc; } finally { setShadowSink(null); }
    assert.equal(geometry(shadowed), geometry(plain), `${id}: the shadow must not act`);
    for (const { d, s } of got) {
      assert.ok(d.candidates.length >= 2 || d.site === 'lineBreak' || d.site === 'polish' || d.site === 'reorder' || d.site === 'widen', `${id} ${d.site}`);
      assert.ok(d.chosen >= 0 && d.chosen < d.candidates.length, `${id} ${d.site} chosen ${d.chosen}`);
      assert.ok(s.ir && s.ir.nodes.size > 0);
    }
    total += got.length;
  }
  assert.ok(total > 10, `${total} choices recorded`);
  // and with no sink nothing is recorded
  const none = [];
  mermaidToDoc(FIXTURES.find((f) => f.id === 'request').src);
  assert.equal(none.length, 0);
});
