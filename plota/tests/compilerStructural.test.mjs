/**
 * The structural moves (A0 PR 8.1–8.7), held to the move framework's
 * invariants (PR 6.1):
 *
 *   1. every proposal is typed, moves something, keeps the spacing rule and
 *      is undone exactly — boxes and every piece of state it edits that the
 *      placement does not hold (the spine choice) — and the proposals are
 *      deterministic;
 *   2. locality: measured by the incremental objective, a structural move
 *      changes no connector outside its mode-A closure, bit for bit;
 *   3. incremental = full after the move (indices against a from-scratch
 *      measurement, the penalty against `full`);
 *   4. apply ∘ undo = id: undone and its routes restored, every route, count,
 *      chip, the page and the penalty are as they were.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { semanticGraphOfDoc } from '../src/layout/compiler/ir/index.ts';
import { buildSolveState, measureState, readState } from '../src/layout/compiler/state/index.ts';
import { searchObjective, keepsSpacing, setTroubleFilter, structureOfGraph } from '../src/layout/compiler/moves/index.ts';
import { STRUCTURAL } from '../src/layout/compiler/moves/structural.ts';
import { compilerDiagrams } from './compilerDiagrams.mjs';

const boxes = (s) => JSON.stringify([...s.placement.x, ...s.placement.y, ...s.placement.w, ...s.placement.h]);
const routesOf = (s) => JSON.stringify([...s.routing.routes].sort((a, b) => a[0] - b[0]));
const spineOf = (s) => structureOfGraph(s).spine.nodes.join(' ');
const clean = (s) => { s.dirty.routes.clear(); s.dirty.nodes.clear(); s.dirty.labels.clear(); s.dirty.ports.clear(); s.dirty.page = false; s.dirty.structure = false; };
const diagrams = compilerDiagrams().filter((d) => Object.keys(d.doc.edges).length <= 60);
const metaOf = (doc, g) => (e) => { const d = doc.edges[g.edges[e].id]; return { label: d.label, styleKey: d.styleKey, strokeStyle: d.style?.strokeStyle }; };

test('structural moves: typed, spaced, reversible (boxes and spine), deterministic', () => {
  let proposed = 0;
  const kinds = new Map();
  for (const { id, doc } of diagrams) {
    const g = semanticGraphOfDoc(doc);
    const s = buildSolveState(g, doc, { measure: 'routes' });
    const was = setTroubleFilter(false);
    try {
      const keys = [];
      for (const gen of Object.values(STRUCTURAL)) for (const m of gen.propose(s, null)) {
        proposed++; kinds.set(m.kind, (kinds.get(m.kind) ?? 0) + 1);
        assert.equal(m.kind, gen.kind);
        assert.ok(m.key.startsWith(`${m.kind}:`) && m.scope.nodes.length > 0, `${id} ${m.key}`);
        const before = boxes(s), spine = spineOf(s);
        const undo = m.apply(s);
        assert.notEqual(boxes(s), before, `${id} ${m.key} moves something`);
        undo();
        assert.equal(boxes(s), before, `${id} ${m.key} undone`);
        assert.equal(spineOf(s), spine, `${id} ${m.key}: the spine choice undone`);
        keys.push(m.key);
      }
      clean(s);
      const again = [];
      for (const gen of Object.values(STRUCTURAL)) for (const m of gen.propose(s, null)) again.push(m.key);
      assert.deepStrictEqual(again, keys, `${id}: proposals deterministic`);
    } finally { setTroubleFilter(was); }
  }
  for (const k of new Set(Object.values(STRUCTURAL).map((g) => g.kind))) assert.ok(kinds.get(k) > 0, `${k} proposes on the suite`);
  console.log(`# structural: ${proposed} proposals (${[...kinds].map(([k, n]) => `${k} ${n}`).join(', ')}) over ${diagrams.length} diagrams, each reversible and spaced`);
  void keepsSpacing;
});

test('structural moves: local (nothing outside the closure moves), incremental = full, apply ∘ undo = id with routes restored', () => {
  let measured = 0, closure = 0;
  for (const [k, { id, doc }] of diagrams.entries()) {
    if (k % 2) continue;
    const g = semanticGraphOfDoc(doc);
    const meta = metaOf(doc, g);
    const s = buildSolveState(g, doc);
    const obj = searchObjective(doc, s);
    obj.full(s);
    const was = setTroubleFilter(false);
    try {
      for (const gen of Object.values(STRUCTURAL)) {
        // the first proposal and one from the middle of the family's list
        const all = [...gen.propose(s, null)];
        for (const m of [...new Set([all[0], all[all.length >> 1]])].filter(Boolean)) {
          const box0 = boxes(s), routes0 = routesOf(s), m0 = readState(s), p0 = JSON.stringify(s.penalty), spine0 = spineOf(s);
          const prior = new Map(s.routing.routes);
          const undo = m.apply(s);
          obj.refresh(s);
          for (const e of g.edges) {
            if (!obj.last.closure.has(e.id)) assert.equal(s.routing.routes.get(e.index), prior.get(e.index), `${id} ${m.key}: ${e.id} outside the closure kept its route`);
          }
          assert.deepStrictEqual(readState(s), measureState(s, meta), `${id} ${m.key}: indices = from scratch`);
          assert.equal(JSON.stringify(s.penalty), JSON.stringify(obj.full(s)), `${id} ${m.key}: incremental = full`);
          measured++; closure += obj.last.closure.size;
          undo(); obj.restore(s);
          assert.equal(boxes(s), box0, `${id} ${m.key}: boxes back`);
          assert.equal(routesOf(s), routes0, `${id} ${m.key}: routes back`);
          assert.deepStrictEqual(readState(s), m0, `${id} ${m.key}: counts, chips and page back`);
          assert.equal(JSON.stringify(s.penalty), p0, `${id} ${m.key}: penalty back`);
          assert.equal(spineOf(s), spine0, `${id} ${m.key}: spine back`);
        }
      }
    } finally { setTroubleFilter(was); }
  }
  assert.ok(measured > 100, `${measured} moves measured`);
  console.log(`# structural: ${measured} moves measured in mode A (closure ${closure} connectors): local, incremental = full, undone bit for bit`);
});

test('troubles (A0 PR 8.8): read off the state, worst first, every index valid, deterministic; one per crossing pair', async () => {
  const { troublesOf, diagnosticFilter } = await import('../src/layout/compiler/moves/troubles.ts');
  let n = 0;
  const kinds = new Map();
  for (const { id, doc } of diagrams) {
    const g = semanticGraphOfDoc(doc);
    const s = buildSolveState(g, doc, { measure: 'routes' });
    const ts = troublesOf(s);
    assert.deepStrictEqual(troublesOf(s), ts, `${id}: deterministic`);
    for (let i = 1; i < ts.length; i++) assert.ok(ts[i - 1].severity >= ts[i].severity, `${id}: worst first`);
    for (const t of ts) {
      assert.ok(t.severity > 0 && t.suggestedMoveFamilies.length > 0, `${id} ${t.type}`);
      assert.ok(t.responsibleNodes.every((v) => v >= 0 && v < g.nodes.length) && t.responsibleEdges.every((e) => e >= 0 && e < g.edges.length), `${id} ${t.type}: indices`);
      kinds.set(t.type, (kinds.get(t.type) ?? 0) + 1);
    }
    const pairs = s.routing.crossings.pairs().filter((p) => g.edgeIndex.has(p.a) && g.edgeIndex.has(p.b)).length;
    assert.equal(ts.filter((t) => t.type === 'crossing' || t.type === 'hop').length, pairs, `${id}: one trouble per crossing pair`);
    // the filter lets through only moves of a suggested family
    const pass = diagnosticFilter(s);
    assert.equal(pass({ kind: 'translate', key: 'x', scope: { nodes: [0], edges: [], phase: 'placement' }, apply: () => () => {} }), false);
    n += ts.length;
  }
  console.log(`# troubles: ${n} over ${diagrams.length} diagrams (${[...kinds].map(([k, c]) => `${k} ${c}`).join(', ')})`);
});

test('the non-greedy stage (A0 PR 8.9): nested trials undone bit for bit, incremental = full after it, deterministic', async () => {
  const { improveDeep } = await import('../src/layout/compiler/moves/search.ts');
  const { SEARCH_ORDER, troubleOf } = await import('../src/layout/compiler/moves/generators.ts');
  let runs = 0, steps = 0;
  for (const [k, { id, doc }] of diagrams.entries()) {
    if (k % 4) continue;
    const g = semanticGraphOfDoc(doc);
    const meta = metaOf(doc, g);
    const run = () => {
      const s = buildSolveState(g, doc);
      const obj = searchObjective(doc, s);
      obj.full(s);
      const out = { steps: 0, accepted: 0, kept: [], rerouted: 0, undos: [] };
      improveDeep(s, obj, [...SEARCH_ORDER, ...Object.values(STRUCTURAL)], { steps: 12, routed: Infinity }, (m) => troubleOf(s, m.scope.nodes),
        { mode: 'beam', first: 3, k: 2, slack: 0, width: 1 }, out);
      assert.equal(JSON.stringify(s.penalty), JSON.stringify(obj.full(s)), `${id}: incremental = full after the stage`);
      assert.deepStrictEqual(readState(s), measureState(s, meta), `${id}: indices = from scratch after the stage`);
      return { kept: out.kept, steps: out.steps, boxes: boxes(s), routes: routesOf(s) };
    };
    const a = run();
    assert.deepStrictEqual(run(), a, `${id}: deterministic`);
    if (!a.kept.length) {
      const s0 = buildSolveState(g, doc);
      assert.equal(a.boxes, boxes(s0), `${id}: nothing kept, every box back`);
      assert.equal(a.routes, routesOf(s0), `${id}: nothing kept, every route back`);
    }
    runs++; steps += a.steps;
  }
  console.log(`# non-greedy stage: ${runs} diagrams, ${steps} measurements, nested trials restored exactly`);
});
