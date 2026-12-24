/**
 * Balanced coordinate assignment (M21) — Brandes & Köpf, "Fast and simple
 * horizontal coordinate assignment" (GD 2001), with the 2020 erratum
 * (Brandes, Walter, Zink): four median alignments with type-1 conflicts,
 * block compaction by classes, balanced. `src/layout/algorithms/brandesKoepf.ts`.
 *
 * The algorithm's own promises are pinned on `layered` directly (a parent
 * centred over a symmetric fan, a merge under its parents, a long chain on
 * one line, separation always, determinism); the import's promise — that the
 * balanced drawing ships only where it routes no worse (P9) — on charts.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { layered } from '../src/layout/algorithms/layered.ts';
import { balancedCoordinates, markType1Conflicts } from '../src/layout/algorithms/brandesKoepf.ts';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { measureRoutedGeometry } from '../src/layout/routedMetrics.ts';
import { FIXTURES } from './corpus/fixtures.mjs';
import { ARCHETYPES } from './corpus/archetypes.mjs';

const SPACING = { nodeGap: 40, rankGap: 60, padding: 20, headerHeight: 20 };
const box = (id, w = 120, h = 50) => ({ id, x: 0, y: 0, w, h });
const run = (nodes, links, extra = {}) => layered({
  nodes, edges: links.map(([from, to], i) => ({ id: `e${i}`, from, to })),
  direction: 'down', spacing: SPACING, originX: 0, originY: 0, coordinates: 'balanced', ...extra,
});
const cx = (out, id) => { const p = out.placements.find((q) => q.id === id); return p.x + p.w / 2; };
const cy = (out, id) => { const p = out.placements.find((q) => q.id === id); return p.y + p.h / 2; };

test('a symmetric fan centres its parent over its children', () => {
  for (const k of [2, 3, 4, 5]) {
    const kids = Array.from({ length: k }, (_, i) => `c${i}`);
    const out = run([box('p'), ...kids.map((id) => box(id))], kids.map((c) => ['p', c]));
    const xs = kids.map((c) => cx(out, c));
    assert.equal(cx(out, 'p'), (Math.min(...xs) + Math.max(...xs)) / 2, `fan of ${k}`);
  }
});

test('a merge is centred under its parents', () => {
  const out = run(['a', 'b', 'c', 'm'].map((id) => box(id)), [['a', 'm'], ['b', 'm'], ['c', 'm']]);
  assert.equal(cx(out, 'm'), cx(out, 'b'));
  assert.equal(cx(out, 'b') - cx(out, 'a'), cx(out, 'c') - cx(out, 'b'));
});

test('a long chain runs on one straight line, beside a long edge and a side branch', () => {
  const ids = ['s', 'x1', 'x2', 'x3', 't', 'y'];
  const links = [['s', 'x1'], ['x1', 'x2'], ['x2', 'x3'], ['x3', 't'], ['s', 't'], ['s', 'y']];
  const out = run(ids.map((id) => box(id)), links);
  const chain = ['x1', 'x2', 'x3'].map((id) => cx(out, id));
  assert.ok(chain.every((x) => x === chain[0]), `chain at ${chain.join(', ')}`);
  // the relaxation this replaces drew the same chain on three lines
  const old = run(ids.map((id) => box(id)), links, { coordinates: 'relaxed' });
  assert.ok(new Set(['x1', 'x2', 'x3'].map((id) => cx(old, id))).size > 1);
  // left to right, too
  const lr = run(ids.map((id) => box(id)), links, { direction: 'right' });
  const ys = ['x1', 'x2', 'x3'].map((id) => cy(lr, id));
  assert.ok(ys.every((y) => y === ys[0]), `LR chain at ${ys.join(', ')}`);
});

test('a segment crossing a long edge is marked, so the long edge stays straight (type 1)', () => {
  const cell = (id, real = true) => ({ id, along: 40, real });
  const layers2 = [[cell('u'), cell('d0', false)], [cell('d1', false), cell('v')]];
  const between2 = [[['u', 'v'], ['d0', 'd1']]];      // u → v crosses the inner d0 → d1
  assert.deepEqual([...markType1Conflicts(layers2, between2)], ['u\u0000v']);
  const x = balancedCoordinates(layers2, between2, 10);
  assert.equal(x.get('d0'), x.get('d1'), 'the long edge is vertical');
});

test('separation holds on random graphs, both directions, any box sizes', () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let t = 0; t < 120; t++) {
    const n = 3 + Math.floor(rnd() * 28);
    const nodes = Array.from({ length: n }, (_, i) => box(`n${i}`, 40 + Math.floor(rnd() * 160), 30 + Math.floor(rnd() * 40)));
    const links = [];
    for (let k = 0; k < n * 1.4; k++) {
      const a = Math.floor(rnd() * n), b = Math.floor(rnd() * n);
      if (a !== b) links.push([`n${a}`, `n${b}`]);
    }
    for (const direction of ['down', 'right']) {
      const ps = run(nodes, links, { direction }).placements;
      for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) {
        const a = ps[i], b = ps[j];
        assert.ok(!(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h),
          `graph ${t} ${direction}: ${a.id} overlaps ${b.id}`);
      }
    }
  }
});

test('deterministic: the same graph is the same drawing, and the same import the same document', () => {
  const nodes = Array.from({ length: 14 }, (_, i) => box(`n${i}`, 60 + (i % 4) * 30));
  const links = [[0, 1], [0, 2], [0, 3], [1, 4], [2, 4], [3, 5], [4, 6], [5, 6], [0, 6], [6, 7], [2, 8], [8, 9], [9, 10], [1, 11], [11, 12], [12, 13]]
    .map(([a, b]) => [`n${a}`, `n${b}`]);
  assert.deepEqual(run(nodes, links).placements, run(nodes, links).placements);
  const src = ARCHETYPES.find((a) => a.id === 'x-state-td-3').src;
  const pos = (d) => Object.values(d.nodes).map((n) => [n.id, n.x, n.y, n.w, n.h]);
  assert.deepEqual(pos(mermaidToDoc(src).doc), pos(mermaidToDoc(src).doc));
});

test('the import ships balanced coordinates only where the routed drawing is no worse', () => {
  const small = FIXTURES.filter((f) => !/subgraph/.test(f.src));
  for (const f of [...small, ...ARCHETYPES.filter((a) => /x-(state|cicd|erd)-td-3/.test(a.id))]) {
    const g = measureRoutedGeometry(mermaidToDoc(f.src).doc);
    const r = measureRoutedGeometry(mermaidToDoc(f.src, { coordinates: 'relaxed' }).doc);
    assert.ok(g.crossings + g.overlaps <= r.crossings + r.overlaps,
      `${f.id}: conflicts ${r.crossings}+${r.overlaps} relaxed, ${g.crossings}+${g.overlaps} shipped`);
  }
});

test('an order state machine: the balanced drawing ships, without the crossings', () => {
  // measured (review sheet, M21): relaxed 2 crossings + 1 shared track, 751 px
  // wide; balanced none, 599 px, the main path Packed → Returned on one line
  const src = ARCHETYPES.find((a) => a.id === 'x-state-td-3').src;
  // M21's choice by the legacy constructor (A0 PR 7.2), before the composition optimizer (PR 6.8)
  const d = mermaidToDoc(src, { compose: false, construct: 'legacy' }).doc;
  const g = measureRoutedGeometry(d);
  assert.equal(g.crossings + g.overlaps, 0);
  const r = mermaidToDoc(src, { coordinates: 'relaxed', compose: false, construct: 'legacy' }).doc;
  assert.ok(d.width < r.width, `width ${r.width} → ${d.width}`);
});
