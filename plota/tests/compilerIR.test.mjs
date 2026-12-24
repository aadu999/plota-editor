/**
 * The layout compiler's semantic graph IR and its analysis (A0, PR 1).
 *
 *   1. adapters: every connector kept — parallel edges and self-loops
 *      included — from the Mermaid flow IR and from a Doc; ids line up with
 *      the connectors the import draws;
 *   2. SCCs equal brute-force mutual reachability on random DAGs and cyclic
 *      graphs; a DAG's components are singletons;
 *   3. dominators and post-dominators equal brute force (remove d: is v still
 *      reachable from the entries?);
 *   4. decisions, fans, chains, reconvergence and hierarchy on small
 *      hand-made graphs;
 *   5. determinism: the same input gives the same analysis, twice, on the
 *      whole corpus and the archetypes.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  analyzeSemantics, buildSemanticGraph, immediateDominators, semanticGraphOfDoc, semanticGraphOfFlow,
  stronglyConnected, validateSemanticGraph,
} from '../src/layout/compiler/ir/index.ts';
import { parseFlowchartIR } from '../src/io/mermaidFlowchart.ts';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { FIXTURES } from './corpus/fixtures.mjs';
import { ARCHETYPES } from './corpus/archetypes.mjs';

// ── deterministic random graphs (the LCG of tests/corpus/generate.mjs)
function lcg(seed) {
  let s = seed >>> 0;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
}
function randomGraph(seed, { n = 12, p = 0.2, dag = false, selfLoops = 0.05, parallel = 0.05 } = {}) {
  const r = lcg(seed);
  const nodes = Array.from({ length: n }, (_, i) => ({ id: `n${i}`, kind: r() < 0.2 ? 'decision' : 'process', w: 120, h: 60 }));
  const edges = [];
  let k = 0;
  for (let a = 0; a < n; a++) {
    for (let b = 0; b < n; b++) {
      if (a === b) { if (!dag && r() < selfLoops) edges.push({ id: `e${k++}`, from: `n${a}`, to: `n${b}` }); continue; }
      if (dag && b <= a) continue;
      if (r() < p) {
        edges.push({ id: `e${k++}`, from: `n${a}`, to: `n${b}`, label: r() < 0.3 ? 'Yes' : null });
        if (r() < parallel) edges.push({ id: `e${k++}`, from: `n${a}`, to: `n${b}` });
      }
    }
  }
  // shuffle the edge order so source order is not index order
  for (let i = edges.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [edges[i], edges[j]] = [edges[j], edges[i]]; }
  return buildSemanticGraph(nodes, edges, 'down', 'test');
}

const succOf = (g) => {
  const s = g.nodes.map(() => []);
  for (const e of g.edges) if (!e.selfLoop) {
    const a = g.nodeIndex.get(e.from), b = g.nodeIndex.get(e.to);
    if (!s[a].includes(b)) s[a].push(b);
  }
  return s;
};
const reach = (succ, from, banned = -1) => {
  const seen = new Set();
  const st = [...from].filter((v) => v !== banned);
  for (const v of st) seen.add(v);
  while (st.length) { const v = st.pop(); for (const w of succ[v]) if (w !== banned && !seen.has(w)) { seen.add(w); st.push(w); } }
  return seen;
};

const SEEDS = Array.from({ length: 40 }, (_, i) => i + 1);

test('SCCs equal brute-force mutual reachability (random cyclic graphs)', () => {
  for (const seed of SEEDS) {
    const g = randomGraph(seed, { n: 4 + (seed % 14), p: 0.08 + (seed % 5) * 0.05 });
    const a = analyzeSemantics(g);
    const succ = succOf(g);
    const R = g.nodes.map((_, v) => reach(succ, [v]));
    for (let u = 0; u < g.nodes.length; u++) {
      for (let v = 0; v < g.nodes.length; v++) {
        const same = R[u].has(v) && R[v].has(u);
        assert.equal(a.sccOf.get(g.nodes[u].id) === a.sccOf.get(g.nodes[v].id), same, `seed ${seed}: ${u} ${v}`);
      }
    }
    // a partition, each component sorted by source order
    assert.equal(a.sccs.flat().length, g.nodes.length);
    for (const c of a.sccs) assert.deepEqual(c, [...c].sort((x, y) => g.nodeIndex.get(x) - g.nodeIndex.get(y)));
    // reverse topological: no edge from an earlier component to a later one
    for (const e of g.edges) assert.ok(a.sccOf.get(e.from) >= a.sccOf.get(e.to), `seed ${seed}: ${e.id} goes forward in Tarjan order`);
    // cyclic = more than one node, or a self-loop
    for (let k = 0; k < a.sccs.length; k++) {
      const loop = g.edges.some((e) => e.selfLoop && a.sccOf.get(e.from) === k);
      assert.equal(a.cyclic.includes(k), a.sccs[k].length > 1 || loop);
    }
  }
});

test('a DAG has singleton components and no cyclic one', () => {
  for (const seed of SEEDS) {
    const g = randomGraph(seed, { n: 15, p: 0.25, dag: true });
    const a = analyzeSemantics(g);
    assert.ok(a.sccs.every((c) => c.length === 1));
    assert.deepEqual(a.cyclic, []);
    assert.deepEqual(stronglyConnected(3, [[1], [2], []]), [[2], [1], [0]]);
  }
});

test('dominators and post-dominators equal brute force', () => {
  for (const seed of SEEDS) {
    const g = randomGraph(seed, { n: 5 + (seed % 12), p: 0.15, dag: seed % 2 === 0 });
    const a = analyzeSemantics(g);
    const n = g.nodes.length;
    const succ = succOf(g);
    const pred = g.nodes.map(() => []);
    succ.forEach((s, v) => s.forEach((w) => pred[w].push(v)));
    // entries: the nodes of components nothing outside feeds (as the analysis defines them)
    const comp = (v) => a.sccOf.get(g.nodes[v].id);
    const fedFromOutside = new Set(), feedsOutside = new Set();
    for (let v = 0; v < n; v++) for (const w of succ[v]) if (comp(v) !== comp(w)) { fedFromOutside.add(comp(w)); feedsOutside.add(comp(v)); }
    const entries = [...Array(n).keys()].filter((v) => !fedFromOutside.has(comp(v)));
    const exits = [...Array(n).keys()].filter((v) => !feedsOutside.has(comp(v)));
    for (const [adj, roots, map, what] of [[succ, entries, a.idom, 'idom'], [pred, exits, a.ipdom, 'ipdom']]) {
      const dominates = (d, v) => d === v || !reach(adj, roots, d).has(v);
      for (let v = 0; v < n; v++) {
        const strict = [...Array(n).keys()].filter((d) => d !== v && dominates(d, v));
        const got = map.get(g.nodes[v].id);
        if (!strict.length) { assert.equal(got, undefined, `seed ${seed} ${what}(${v})`); continue; }
        const gi = g.nodeIndex.get(got);
        assert.ok(strict.includes(gi), `seed ${seed} ${what}(${v}) = ${gi} not a strict dominator`);
        for (const d of strict) assert.ok(dominates(d, gi), `seed ${seed} ${what}(${v}): ${d} does not dominate ${gi}`);
      }
    }
    // the exported primitive on a diamond: 0 → 1, 2 → 3
    assert.deepEqual(immediateDominators(4, [[1, 2], [3], [3], []], [0]), [4, 0, 0, 0]);
  }
});

test('every edge preserved: parallel edges and self-loops kept, numbered, in source order', () => {
  for (const seed of SEEDS) {
    const g = randomGraph(seed, { n: 10, p: 0.3, selfLoops: 0.3, parallel: 0.3 });
    assert.deepEqual(validateSemanticGraph(g), []);
    const pairs = new Map();
    for (const e of g.edges) {
      const k = `${e.from}>${e.to}`;
      const seen = pairs.get(k) ?? 0;
      assert.equal(e.parallelIndex, seen);
      pairs.set(k, seen + 1);
      assert.equal(e.selfLoop, e.from === e.to);
    }
    for (const e of g.edges) assert.equal(e.parallelCount, pairs.get(`${e.from}>${e.to}`));
  }
  assert.throws(() => buildSemanticGraph([{ id: 'a', kind: 'process' }], [{ id: 'x', from: 'a', to: 'b' }], 'down', 'test'));
  assert.throws(() => buildSemanticGraph([{ id: 'a', kind: 'process' }, { id: 'a', kind: 'process' }], [], 'down', 'test'));
});

const SRC = `flowchart TD
  A([Start]) --> B{Valid?}
  B -->|Yes| C[Process]
  B -->|No| D[Reject]
  C --> E[Save]
  C --> E
  E --> E
  E -.->|retry| C
  subgraph S[Section]
    F[Inside] --> G[Also]
  end
  D --> F
  G --> H([End])
  E --> H`;

test('flow adapter keeps every connector, with the ids the import draws', () => {
  const ir = parseFlowchartIR(SRC.split('\n').slice(1));
  const g = semanticGraphOfFlow(ir, 'TD');
  assert.equal(g.direction, 'down');
  assert.equal(g.edges.length, ir.edges.length);
  const loops = g.edges.filter((e) => e.selfLoop);
  assert.equal(loops.length, 1);
  const ce = g.edges.filter((e) => e.from === 'C' && e.to === 'E');
  assert.deepEqual(ce.map((e) => [e.parallelIndex, e.parallelCount]), [[0, 2], [1, 2]]);
  assert.equal(g.edges.find((e) => e.label === 'retry').importance, 'secondary');
  assert.equal(g.nodes.find((n) => n.id === 'S').role, 'container');
  assert.equal(g.nodes.find((n) => n.id === 'F').parent, 'S');
  assert.equal(g.nodes.find((n) => n.id === 'B').role, 'decision');
  assert.equal(g.nodes.find((n) => n.id === 'A').role, 'terminal');
  assert.ok(g.nodes.filter((n) => !n.container).every((n) => n.w > 0 && n.h > 0));
  // the import's connectors carry the same ids (self-loop included)
  const r = mermaidToDoc(SRC);
  assert.ok(r.ok);
  const drawn = new Set(Object.keys(r.doc.edges));
  for (const e of g.edges) assert.ok(drawn.has(e.id), `${e.id} drawn`);
  // and the Doc adapter sees the same topology back, self-loop included (graphOfDoc drops it)
  const gd = semanticGraphOfDoc(r.doc, 'TD');
  assert.deepEqual(gd.edges.map((e) => e.id).sort(), g.edges.map((e) => e.id).sort());
  assert.equal(gd.edges.filter((e) => e.selfLoop).length, 1);
});

test('analysis on a hand-made flow: decisions, chains, reconvergence, hierarchy', () => {
  const ir = parseFlowchartIR(SRC.split('\n').slice(1));
  const a = analyzeSemantics(semanticGraphOfFlow(ir, 'TD'));
  assert.deepEqual(a.sources, ['A']);
  assert.deepEqual(a.sinks, ['H']);
  assert.deepEqual(a.decisions.map((d) => [d.decision, d.branches.map((b) => b.to), d.labelled]), [['B', ['C', 'D'], 2]]);
  // C and E feed each other: one cyclic component
  const k = a.sccOf.get('C');
  assert.equal(a.sccOf.get('E'), k);
  assert.ok(a.cyclic.includes(k));
  // D → F → G is a run of single-in single-out shapes
  assert.deepEqual(a.chains.map((c) => c.nodes), [['D', 'F', 'G']]);
  assert.equal(a.chains[0].entry, 'B');
  assert.equal(a.chains[0].exit, 'H');
  // the decision's branches meet again at the end
  assert.deepEqual(a.reconvergences.find((r) => r.split === 'B'), { split: 'B', merge: 'H', sese: true });
  assert.equal(a.idom.get('H'), 'B');
  assert.equal(a.ipdom.get('A'), 'B');
  assert.deepEqual(a.hierarchy.children.get('S'), ['F', 'G']);
  assert.equal(a.hierarchy.depth.get('F'), 1);
  assert.deepEqual(a.hierarchy.crossing.map((c) => c.edge.replace(/_\d+$/, '')).sort(), ['e_D_F', 'e_G_H']);
  assert.ok(a.hierarchy.crossing.every((c) => c.lca === ''));
});

test('fans and pure-cycle chains', () => {
  const nodes = ['h', 'a', 'b', 'c', 'x', 'y', 'z'].map((id) => ({ id, kind: 'process' }));
  const edges = [['h', 'a'], ['h', 'b'], ['h', 'c'], ['h', 'a'], ['x', 'y'], ['y', 'z'], ['z', 'x']]
    .map(([from, to], i) => ({ id: `e${i}`, from, to }));
  const a = analyzeSemantics(buildSemanticGraph(nodes, edges, 'down', 'test'));
  assert.deepEqual(a.fanOut.map((f) => [f.hub, f.partners, f.edges.length]), [['h', ['a', 'b', 'c'], 4]]);
  assert.deepEqual(a.fanIn, []);
  assert.deepEqual(a.chains.map((c) => [c.nodes, c.cycle]), [[['x', 'y', 'z'], true]]);
});

test('deterministic and complete over the corpus and the archetypes', () => {
  const sources = [...FIXTURES.map((f) => f.src), ...ARCHETYPES.map((x) => x.src)];
  let flows = 0;
  for (const src of sources) {
    const lines = src.split('\n');
    const at = lines.findIndex((l) => /^\s*(flowchart|graph)\b/.test(l));
    if (at < 0) continue;
    const dir = /^\s*(?:flowchart|graph)\s+(\w+)/.exec(lines[at])?.[1];
    const ir = parseFlowchartIR(lines.slice(at + 1));
    const g1 = semanticGraphOfFlow(ir, dir), g2 = semanticGraphOfFlow(parseFlowchartIR(lines.slice(at + 1)), dir);
    assert.deepEqual(validateSemanticGraph(g1), []);
    assert.deepEqual(g1.edges, g2.edges);
    const a1 = analyzeSemantics(g1), a2 = analyzeSemantics(g2);
    assert.deepEqual(a1, a2);
    // every declared connector between declared shapes is an edge
    const known = new Set(g1.nodes.map((n) => n.id));
    assert.equal(g1.edges.length, ir.edges.filter((e) => known.has(e.from) && known.has(e.to)).length);
    flows++;
  }
  assert.ok(flows >= 60, `${flows} flows analysed`);
});
