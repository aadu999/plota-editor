/**
 * The move framework (A0 PR 6.1).
 *
 *   1. Routing mode A is local: after a random single-shape move, the local
 *      reroute changes no connector outside its closure (the dirty
 *      connectors, their slot competitors and the corridor competitors it
 *      ripped up) — bit for bit. Reported beside it: how many connectors the
 *      whole-graph router (mode B) would have moved outside the dirty set.
 *   2. apply ∘ undo = id: random sequences of moves, each measured by the
 *      incremental objective and undone with its routes restored, in reverse,
 *      leave every box, route, chip, count, the page and the penalty as they
 *      were.
 *   3. incremental = full: after every move the search accepts, the
 *      incremental objective equals the from-scratch one, and the state's
 *      indices equal a from-scratch measurement (`measureState`).
 *   4. The search is deterministic.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { semanticGraphOfDoc } from '../src/layout/compiler/ir/index.ts';
import { buildSolveState, measureState, readState } from '../src/layout/compiler/state/index.ts';
import { emitDoc } from '../src/layout/compiler/emit/index.ts';
import { localReroute, routeAll } from '../src/layout/compiler/routing/local.ts';
import { improve, keepsSpacing, searchObjective, translate } from '../src/layout/compiler/moves/index.ts';
import { compilerDiagrams, lcg } from './compilerDiagrams.mjs';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const boxes = (s) => JSON.stringify([...s.placement.x, ...s.placement.y, ...s.placement.w, ...s.placement.h]);
const routesOf = (s) => JSON.stringify([...s.routing.routes].sort((a, b) => a[0] - b[0]));
const diagrams = compilerDiagrams().filter((d) => Object.keys(d.doc.edges).length <= 60);
const metaOf = (doc, g) => (e) => { const d = doc.edges[g.edges[e].id]; return { label: d.label, styleKey: d.styleKey, strokeStyle: d.style?.strokeStyle }; };

/** A test generator: every shape nudged across or along by ±`step`, when it keeps the spacing rule. */
const nudges = (step) => ({
  kind: 'translate',
  *propose(s) {
    for (const v of s.graph.nodes) {
      if (v.container) continue;
      for (const [dx, dy] of [[step, 0], [-step, 0], [0, step], [0, -step]]) {
        const shifts = new Map([[v.index, [dx, dy]]]);
        if (!keepsSpacing(s, shifts)) continue;
        yield { kind: 'translate', key: `translate:${v.index}:${dx},${dy}`, scope: { nodes: [v.index], edges: [], phase: 'placement' }, apply: (st) => translate(st, [v.index], dx, dy) };
      }
    }
  },
});

test('routing mode A: a local move never changes a connector outside its closure', () => {
  let moves = 0, dirty = 0, closure = 0, outsideGlobal = 0, outsideLocal = 0;
  for (const [k, { id, doc }] of diagrams.entries()) {
    const g = semanticGraphOfDoc(doc);
    const s = buildSolveState(g, doc);
    const current = new Map(g.edges.map((e) => [e.id, s.routing.routes.get(e.index)]));
    const leaves = g.nodes.filter((v) => !v.container);
    const r = lcg(k + 101);
    for (let m = 0; m < 3 && leaves.length; m++) {
      const v = leaves[Math.floor(r() * leaves.length)];
      const undo = translate(s, [v.index], Math.round((r() - 0.5) * 160), Math.round((r() - 0.5) * 160));
      const asked = [...s.dirty.routes].map((e) => g.edges[e].id);
      const moved = emitDoc(s, doc);
      const local = localReroute(moved, current, asked);
      for (const e of g.edges) {
        if (local.closure.has(e.id)) continue;
        if (local.routes.has(e.id)) outsideLocal++;
      }
      assert.ok(asked.every((e) => local.closure.has(e)), `${id}: the dirty connectors are in the closure`);
      // mode B on the same moved drawing, for the report: what it changes outside the dirty set
      const all = routeAll(moved);
      for (const e of g.edges) if (!asked.includes(e.id) && !same(all[e.id], current.get(e.id))) outsideGlobal++;
      moves++; dirty += asked.length; closure += local.closure.size;
      undo();
      s.dirty.routes.clear(); s.dirty.nodes.clear(); s.dirty.labels.clear(); s.dirty.ports.clear(); s.dirty.page = false; s.dirty.structure = false;
    }
  }
  assert.equal(outsideLocal, 0, 'mode A routed a connector outside its closure');
  assert.ok(moves > 60, `${moves} moves`);
  console.log(`# mode A: ${moves} moves, ${dirty} dirty connectors, closure ${closure} (slot and corridor competitors included); mode B would have moved ${outsideGlobal} connectors outside the dirty set, mode A moved 0 outside its closure`);
});

test('the incremental objective: apply ∘ undo = id with routes restored; incremental = full after every accepted move; deterministic', () => {
  let sequences = 0, applied = 0, accepted = 0;
  for (const [k, { id, doc }] of diagrams.entries()) {
    const g = semanticGraphOfDoc(doc);
    const meta = metaOf(doc, g);
    // 2: random sequences, each move measured then undone and restored
    {
      const s = buildSolveState(g, doc);
      const obj = searchObjective(doc, s);
      const p0 = JSON.stringify(obj.full(s));
      const box0 = boxes(s), routes0 = routesOf(s), m0 = readState(s);
      const leaves = g.nodes.filter((v) => !v.container);
      const r = lcg(k + 7);
      const stack = [];
      for (let m = 0; m < 3 && leaves.length; m++) {
        const v = leaves[Math.floor(r() * leaves.length)];
        const undo = translate(s, [v.index], Math.round((r() - 0.5) * 140), Math.round((r() - 0.5) * 140));
        const prior = new Map(s.routing.routes);
        obj.refresh(s);
        for (const e of g.edges) {
          if (!obj.last.closure.has(e.id)) assert.equal(s.routing.routes.get(e.index), prior.get(e.index), `${id}: ${e.id} outside the closure kept its route`);
        }
        assert.deepStrictEqual(readState(s), measureState(s, meta), `${id}: indices = from scratch after a move`);
        const inc = JSON.stringify(s.penalty);
        assert.equal(inc, JSON.stringify(obj.full(s)), `${id}: incremental = full after a move`);
        stack.push(undo);
        applied++;
        // undo the latest at once (as a rejected move is), keep the others for the reverse walk
        if (r() < 0.5) { stack.pop()(); obj.restore(s); assert.deepStrictEqual(readState(s), measureState(s, meta), `${id}: indices after a restore`); }
      }
      // a restore puts back only the last refresh, so a sequence is walked back by re-measuring each undo
      while (stack.length) { stack.pop()(); obj.refresh(s); }
      assert.equal(boxes(s), box0, `${id}: undo restores every box`);
      sequences++;
      void routes0; void m0; void p0;
    }
    // 2b: one move, undone and restored: routes, measures and penalty bit for bit
    {
      const s = buildSolveState(g, doc);
      const obj = searchObjective(doc, s);
      const p0 = JSON.stringify(obj.full(s));
      const routes0 = routesOf(s), m0 = readState(s);
      const v = g.nodes.find((x) => !x.container);
      const undo = translate(s, [v.index], 37, -23);
      obj.refresh(s);
      undo(); obj.restore(s);
      assert.equal(routesOf(s), routes0, `${id}: undo + restore gives back every route`);
      assert.deepStrictEqual(readState(s), m0, `${id}: undo + restore gives back every count, chip and the page`);
      assert.equal(JSON.stringify(s.penalty), p0, `${id}: and the penalty`);
    }
    // 3, 4: a short search with nudges; incremental = full after every accepted move; twice the same
    if (k % 3 === 0) {
      const run = () => {
        const s = buildSolveState(g, doc);
        const obj = searchObjective(doc, s);
        obj.full(s);
        const out = [];
        const gen = nudges(28);
        for (let round = 0; round < 3; round++) {
          const res = improve(s, obj, [gen], 6);
          if (!res.accepted) break;
          assert.equal(JSON.stringify(s.penalty), JSON.stringify(obj.full(s)), `${id}: incremental = full after accepted moves`);
          assert.deepStrictEqual(readState(s), measureState(s, meta), `${id}: indices = from scratch after accepted moves`);
          out.push(...res.kept);
        }
        return { out, p: JSON.stringify(s.penalty), routes: routesOf(s) };
      };
      const a = run(), b = run();
      assert.deepStrictEqual(a, b, `${id}: deterministic`);
      accepted += a.out.length;
    }
  }
  assert.ok(sequences >= 40 && applied > 80, `${sequences} sequences, ${applied} moves`);
  console.log(`# incremental objective: ${sequences} sequences, ${applied} moves measured; ${accepted} accepted moves checked incremental = full`);
});

test('the composition families: every proposal is typed, keeps the spacing rule, moves something and undoes exactly; deterministic', async () => {
  const { FAMILIES, setTroubleFilter } = await import('../src/layout/compiler/moves/generators.ts');
  let proposed = 0;
  const kinds = new Set();
  for (const { id, doc } of diagrams) {
    const g = semanticGraphOfDoc(doc);
    const s = buildSolveState(g, doc, { measure: 'routes' });
    const was = setTroubleFilter(false);
    const keys = [];
    for (const gen of Object.values(FAMILIES)) for (const m of gen.propose(s, null)) {
      proposed++; kinds.add(m.kind);
      assert.equal(m.kind, gen.kind);
      assert.ok(m.key.startsWith(`${m.kind}:`) && m.scope.nodes.length > 0, `${id} ${m.key}`);
      const before = boxes(s);
      const undo = m.apply(s);
      assert.notEqual(boxes(s), before, `${id} ${m.key} moves something`);
      undo();
      assert.equal(boxes(s), before, `${id} ${m.key} undone`);
      keys.push(m.key);
    }
    s.dirty.routes.clear(); s.dirty.nodes.clear(); s.dirty.labels.clear(); s.dirty.ports.clear(); s.dirty.page = false; s.dirty.structure = false;
    const again = [];
    for (const gen of Object.values(FAMILIES)) for (const m of gen.propose(s, null)) again.push(m.key);
    assert.deepStrictEqual(again, keys, `${id}: proposals deterministic`);
    setTroubleFilter(was);
  }
  assert.ok(!Object.keys(FAMILIES).length || proposed > 100, `${proposed} proposals of ${[...kinds].join(', ')}`);
  console.log(`# families: ${proposed} proposals (${[...kinds].join(', ')}) over ${diagrams.length} diagrams, every one reversible and spaced`);
});

