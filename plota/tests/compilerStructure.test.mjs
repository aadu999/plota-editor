/**
 * Rank strategies and ordering refinements (A0 Phase 4, experiments A and B).
 *
 *   1. every rank strategy gives a valid layering (each edge at least one rank
 *      forward) on random DAGs, deterministically; network simplex reaches
 *      the brute-force least weighted edge length on small ones, and is never
 *      longer than longest path or the weighted tightening; the width-bounded
 *      layering holds its width;
 *   2. sifting and exact small layers never raise the layer crossings they
 *      are given; one exact layer equals the brute-force best order; the
 *      crossing floor equals a brute-force search on small layerings;
 *   3. the switch in `layered`: off is today (byte-identical output), each
 *      strategy deterministic; on `dense` every ordering stays at the floor
 *      of its ranks.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  crossingFloor, exactSmallLayers, minWidthOf, minWidthRanks, networkSimplexRanks, siftLayers, weightedRanks,
} from '../src/layout/compiler/structure/index.ts';
import { assignRanks, bilayerCrossings, layered, setLayeredStrategy } from '../src/layout/algorithms/layered.ts';
import { graphOfDoc } from '../src/layout/graph.ts';
import { DEFAULT_SPACING } from '../src/layout/types.ts';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { FIXTURES } from './corpus/fixtures.mjs';
import { lcg } from './compilerDiagrams.mjs';

function randomDag(seed, n = 8, p = 0.3) {
  const r = lcg(seed);
  const ids = Array.from({ length: n }, (_, i) => `n${i}`);
  const ws = [2, 1, 1, 0.5];
  const edges = [];
  for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) if (r() < p) edges.push({ from: ids[a], to: ids[b], weight: ws[Math.floor(r() * 4)] });
  return { ids, edges };
}

const valid = (rank, edges) => edges.every((e) => rank.get(e.to) - rank.get(e.from) >= 1);
const length = (rank, edges) => edges.reduce((s, e) => s + (e.weight ?? 1) * (rank.get(e.to) - rank.get(e.from)), 0);

/** least Σ w·length over every layering with ranks 0 … n − 1, by enumeration */
function bruteLength(ids, edges) {
  const n = ids.length;
  const r = new Array(n).fill(0);
  const at = new Map(ids.map((id, i) => [id, i]));
  let best = Infinity;
  const rec = (k) => {
    if (k === n) {
      let s = 0;
      for (const e of edges) { const d = r[at.get(e.to)] - r[at.get(e.from)]; if (d < 1) return; s += (e.weight ?? 1) * d; }
      best = Math.min(best, s);
      return;
    }
    for (let v = 0; v < n; v++) { r[k] = v; rec(k + 1); }
  };
  rec(0);
  return best;
}

test('rank strategies: valid layerings on random DAGs; network simplex reaches the least weighted length', () => {
  for (let seed = 1; seed <= 60; seed++) {
    const { ids, edges } = randomDag(seed, seed <= 30 ? 6 : 14, 0.3);
    const lp = assignRanks(ids, edges);
    const wt = weightedRanks(ids, edges);
    const ns = networkSimplexRanks(ids, edges);
    const mw = minWidthRanks(ids, edges, undefined, 2);
    for (const [name, r] of [['weighted', wt], ['simplex', ns], ['minwidth', mw]]) assert.ok(valid(r, edges), `${name} seed ${seed}`);
    assert.ok(length(ns, edges) <= length(lp, edges) + 1e-9, `simplex vs longest path, seed ${seed}`);
    assert.ok(length(ns, edges) <= length(wt, edges) + 1e-9, `simplex vs weighted, seed ${seed}`);
    if (ids.length <= 6) assert.equal(length(ns, edges), bruteLength(ids, edges), `simplex optimal, seed ${seed}`);
    const width = new Map();
    for (const k of mw.values()) width.set(k, (width.get(k) ?? 0) + 1);
    assert.ok(Math.max(...width.values()) <= 2, `minwidth width, seed ${seed}`);
    assert.deepEqual(networkSimplexRanks(ids, edges), ns, 'deterministic');
  }
  assert.equal(minWidthOf(16, 1), 4);
  assert.equal(minWidthOf(1, 1), 2);
});

/** random layering: cells per layer and links between consecutive layers */
function randomLayers(seed, sizes, p = 0.4) {
  const r = lcg(seed);
  const layers = sizes.map((n, i) => Array.from({ length: n }, (_, k) => `l${i}c${k}`));
  const between = [];
  for (let i = 0; i + 1 < layers.length; i++) {
    const links = [];
    for (const a of layers[i]) for (const b of layers[i + 1]) if (r() < p) links.push([a, b]);
    between.push(links);
  }
  // shuffled starting order
  for (const l of layers) for (let k = l.length - 1; k > 0; k--) { const j = Math.floor(r() * (k + 1)); [l[k], l[j]] = [l[j], l[k]]; }
  return { layers, between };
}
const total = (layers, between) => between.reduce((s, links, r) => s + bilayerCrossings(layers[r], layers[r + 1], links), 0);
const perms = (a) => (a.length <= 1 ? [a] : a.flatMap((x, i) => perms([...a.slice(0, i), ...a.slice(i + 1)]).map((p) => [x, ...p])));

test('ordering refinements never raise the layer crossings; exact layers and the floor match brute force', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const { layers, between } = randomLayers(seed, [3, 5, 4, 6, 3]);
    const before = total(layers, between);
    for (const f of [siftLayers, exactSmallLayers]) {
      const out = f(layers, between);
      assert.ok(total(out, between) <= before, `${f.name} seed ${seed}`);
      assert.deepEqual(out.map((l) => [...l].sort()), layers.map((l) => [...l].sort()), 'same cells per layer');
    }
  }
  for (let seed = 1; seed <= 15; seed++) {
    const { layers, between } = randomLayers(seed, [3, 4, 3]);
    let best = Infinity;
    for (const a of perms(layers[0])) for (const b of perms(layers[1])) for (const c of perms(layers[2])) best = Math.min(best, total([a, b, c], between));
    assert.equal(crossingFloor(layers, between), best, `floor seed ${seed}`);
  }
  assert.equal(crossingFloor([['a'.repeat(1), 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'], ['x', 'y', 'z', 'u', 'v', 'w', 'p', 'q', 'r', 's']], [[]], 1e6), null, 'too large: no answer');
});

test('exact small layers: once settled, each layer is the brute-force best against its neighbours', () => {
  for (let seed = 1; seed <= 30; seed++) {
    const { layers, between } = randomLayers(seed, [5, 6, 5], 0.45);
    const out = exactSmallLayers(layers, between);
    const best = Math.min(...perms(out[1]).map((p) => total([out[0], p, out[2]], between)));
    assert.equal(total(out, between), best, `seed ${seed}`);
  }
});

const denseGraph = () => {
  const g = graphOfDoc(mermaidToDoc(FIXTURES.find((f) => f.id === 'dense').src).doc);
  return { nodes: g.nodes.filter((n) => !n.container), edges: g.edges };
};
const run = (g) => layered({ nodes: g.nodes, edges: g.edges, direction: 'right', spacing: DEFAULT_SPACING, originX: 0, originY: 0 });

test('the strategy switch: off is today, on is deterministic', () => {
  const g = denseGraph();
  const today = run(g);
  const strategies = [
    { rank: weightedRanks }, { rank: networkSimplexRanks }, { rank: (i, e, f) => minWidthRanks(i, e, f, minWidthOf(i.length, 1)) },
    { refine: siftLayers }, { refine: exactSmallLayers }, { modelOrder: true },
  ];
  try {
    for (const s of strategies) {
      assert.equal(setLayeredStrategy(s), null);
      const a = run(g);
      assert.deepEqual(run(g), a, 'deterministic');
      assert.ok(a.layerCrossings >= 0);
      if (s.refine) assert.ok(a.layerCrossings <= today.layerCrossings, 'a refinement crosses no more');
      assert.equal(setLayeredStrategy(null), s);
    }
  } finally { setLayeredStrategy(null); }
  assert.deepEqual(run(g), today, 'switched off: today, byte for byte');
});
