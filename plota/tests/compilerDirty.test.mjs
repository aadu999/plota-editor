/**
 * Routing state and dirty propagation (A0, PR 3.3): the dirty closure test.
 *
 * On every corpus fixture, code template and one seed of each archetype: a
 * deterministic sequence of random single moves (a shape translated by up to
 * 120 px). Each move marks its dirty set; `refresh` re-routes the dirty
 * connectors only — through the canvas's own router run on the moved drawing
 * — and re-measures the dirty set only. After every move the state must
 * equal a from-scratch measurement of itself (`measureState`: fresh crossing
 * and overlap indices, every chip re-seated, the page box recomputed), so
 * anything the closure misses shows. Then the move is undone and refreshed:
 * apply ∘ undo is the identity on routes, chips, page and every count.
 *
 * Measured on the way (not asserted, reported): how often the whole-graph
 * router moves a connector the closure did not dirty — the locality Phase 7's
 * route-aware moves will have to provide.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { semanticGraphOfDoc } from '../src/layout/compiler/ir/index.ts';
import { buildSolveState, measureState, moveNode, pageBoxOf, readState, refresh } from '../src/layout/compiler/state/index.ts';
import { emitDoc } from '../src/layout/compiler/emit/index.ts';
import { routedPolylines } from '../src/routing/render.ts';
import { compilerDiagrams, lcg } from './compilerDiagrams.mjs';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

test('dirty closure: re-measuring the dirty set only equals a full re-measure, after random single moves; undo restores', () => {
  let diagrams = 0, moves = 0, dirtied = 0, connectors = 0, pages = 0, movedOutside = 0;
  for (const { id, doc } of compilerDiagrams()) {
    const g = semanticGraphOfDoc(doc);
    const s = buildSolveState(g, doc);
    const meta = (e) => { const d = doc.edges[g.edges[e].id]; return { label: d.label, styleKey: d.styleKey, strokeStyle: d.style?.strokeStyle }; };
    assert.deepStrictEqual(pageBoxOf(s), s.page.box, `${id}: page box from the state`);
    const initial = readState(s);
    assert.deepStrictEqual(initial, measureState(s, meta), `${id}: built state measures`);
    const routes0 = new Map(s.routing.routes);

    // the canvas's router on the drawing as the state now has it; one routing per refresh
    let global = null;
    const reroute = (st, e) => {
      if (!global) {
        const d = emitDoc(st, doc);
        global = routedPolylines(Object.values(d.edges), d.nodes, Object.values(d.nodes).filter((n) => !n.hidden), true);
      }
      return global[g.edges[e].id] ?? [];
    };
    const leaves = g.nodes.filter((v) => !v.container).map((v) => v.index);
    const r = lcg(diagrams + 31);
    const count = Math.min(3, leaves.length);
    for (let m = 0; m < count; m++) {
      const v = leaves[Math.floor(r() * leaves.length)];
      const dx = Math.round((r() - 0.5) * 240), dy = Math.round((r() - 0.5) * 240);
      const undo = moveNode(s, v, dx, dy);
      const marked = new Set(s.dirty.routes);
      global = null;
      const done = refresh(s, reroute);
      assert.deepStrictEqual(readState(s), measureState(s, meta), `${id} move ${m}: dirty-only = full`);
      // what the whole-graph router changed outside the closure (locality, reported)
      for (const e of global ? g.edges : []) {
        if (!marked.has(e.index) && !same(global[e.id] ?? [], s.routing.routes.get(e.index))) movedOutside++;
      }
      moves++; dirtied += done.routes; connectors += g.edges.length; if (done.page) pages++;
      undo();
      global = null;
      refresh(s, reroute);
      assert.deepStrictEqual(readState(s), initial, `${id} move ${m}: undo restores the measures`);
      for (const [e, pts] of routes0) assert.deepStrictEqual(s.routing.routes.get(e), pts, `${id} move ${m}: undo restores ${g.edges[e].id}`);
    }
    diagrams++;
  }
  assert.ok(diagrams >= 45 && moves > 120, `${diagrams} diagrams, ${moves} moves`);
  console.log(`# dirty closure: ${diagrams} diagrams, ${moves} moves; ${dirtied} of ${connectors} connector-moves re-routed (${(100 * dirtied / connectors).toFixed(1)} %), page re-measured on ${pages}; the whole-graph router also moved ${movedOutside} connectors outside the closure`);
});
