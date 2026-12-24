/**
 * Stable identity — WP-02.
 *
 * Identical input did not produce identical output. Three places minted a
 * document id with `Math.random()`, so pasting the same chart twice gave two
 * documents differing in a field nothing could see and everything downstream
 * keyed on. Any cache, snapshot test, CI diff or collaborative merge built on
 * that is unsound, and WP-13 (layout cache) cannot start until it is fixed.
 *
 * See `docs/internal/architecture/10-foundations.md`.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ALGORITHM_VERSION, contentId, fingerprint, fingerprintKey, hash32,
} from '../src/layout/fingerprint.ts';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { importedToDoc } from '../src/io/importedDiagram.ts';
import { importClipboardDiagram } from '../src/io/importClipboard.ts';

const CHART = `---
title: Parcel Delivery
---
flowchart LR
  order([Order placed]) --> pick[Pick and pack]
  pick --> depot[(Depot)]
  depot --> done([Delivered])`;

// ───────────────────────────────────────────── the hash

test('hash32 is stable, and different content differs', () => {
  assert.equal(hash32('hello'), hash32('hello'));
  assert.notEqual(hash32('hello'), hash32('hellp'));
  assert.match(hash32(''), /^[0-9a-f]{8}$/);
  assert.match(hash32('a'.repeat(10_000)), /^[0-9a-f]{8}$/);
});

test('hash32 stays inside 32 bits for long input', () => {
  // The FNV prime is applied by shifts because `h * 16777619` overflows the
  // range `|0` would then truncate differently across engines. This is the
  // test that would catch it going back to a multiply.
  for (const s of ['', 'x', 'x'.repeat(64), 'ÿĀ\u{1f600}']) {
    const h = Number.parseInt(hash32(s), 16);
    assert.ok(Number.isInteger(h) && h >= 0 && h <= 0xffffffff, `${s.length}: ${h}`);
  }
});

test('contentId is derived, not minted', () => {
  assert.equal(contentId('mmd', 'abc'), contentId('mmd', 'abc'));
  assert.notEqual(contentId('mmd', 'abc'), contentId('mmd', 'abd'));
  assert.match(contentId('imp', 'x'), /^imp_[0-9a-f]{8}$/);
});

test('occurrence separates two identical things in one document', () => {
  // Two `subgraph` blocks with the same title and the same children is not
  // exotic. Without this they collide onto one id and the second overwrites
  // the first.
  assert.notEqual(contentId('g', 'Ingestion'), contentId('g', 'Ingestion', 1));
  assert.notEqual(contentId('g', 'Ingestion', 1), contentId('g', 'Ingestion', 2));
  assert.equal(contentId('g', 'Ingestion', 0), contentId('g', 'Ingestion'));
});

// ───────────────────────────────────────────── the reason it exists

test('the same chart pasted twice is the same document', () => {
  const a = mermaidToDoc(CHART);
  const b = mermaidToDoc(CHART);
  assert.ok(a.ok && b.ok);
  assert.equal(a.doc.id, b.doc.id, 'the document id must not be random');
  assert.deepEqual(a.doc.nodes, b.doc.nodes);
  assert.deepEqual(a.doc.edges, b.doc.edges);
  assert.deepEqual(a.doc.order, b.doc.order);
});

test('two different charts are two different documents', () => {
  const a = mermaidToDoc(CHART);
  const b = mermaidToDoc(CHART.replace('Delivered', 'Returned'));
  assert.notEqual(a.doc.id, b.doc.id);
});

test('importedToDoc is derived too, and still overridable', async () => {
  const r = await importClipboardDiagram(CHART);
  assert.ok(r.ok);
  assert.equal(importedToDoc(r.diagram).id, importedToDoc(r.diagram).id);
  assert.equal(importedToDoc(r.diagram, 'chosen').id, 'chosen',
    'a caller that needs a distinct id must still be able to say so');
});

// ───────────────────────────────────────────── the layout fingerprint

const G = {
  nodes: [
    { id: 'a', x: 0, y: 0, w: 120, h: 60, parent: null, container: false },
    { id: 'b', x: 0, y: 0, w: 140, h: 60, parent: null, container: false },
  ],
  edges: [{ id: 'e0', from: 'a', to: 'b' }],
};
const clone = (g) => ({ nodes: g.nodes.map((n) => ({ ...n })), edges: g.edges.map((e) => ({ ...e })) });

test('the same graph and policy fingerprint alike', () => {
  assert.deepEqual(fingerprint(G), fingerprint(clone(G)));
  assert.equal(fingerprintKey(fingerprint(G)), fingerprintKey(fingerprint(clone(G))));
});

test('declaration order is not part of the identity', () => {
  // A layout does not depend on the order nodes were mentioned in, so two
  // graphs differing only in that must not miss the cache.
  const shuffled = { nodes: [...G.nodes].reverse(), edges: G.edges };
  assert.equal(fingerprint(G).graph, fingerprint(shuffled).graph);
});

test('a size change moves the graph hash — that is the point', () => {
  const wider = clone(G);
  wider.nodes[0].w = 200;
  assert.notEqual(fingerprint(G).graph, fingerprint(wider).graph,
    'node sizes are what the topology has to be arranged around');
});

test('a topology change moves the graph hash', () => {
  const extra = clone(G);
  extra.edges.push({ id: 'e1', from: 'b', to: 'a' });
  assert.notEqual(fingerprint(G).graph, fingerprint(extra).graph);
});

test('a policy change moves only the policy hash', () => {
  const a = fingerprint(G, { direction: 'right' });
  const b = fingerprint(G, { direction: 'down' });
  assert.notEqual(a.policy, b.policy);
  assert.equal(a.graph, b.graph, 'so a cache can keep the structural analysis');
  assert.equal(a.semantic, b.semantic);
});

test('spacing counts as policy', () => {
  assert.notEqual(
    fingerprint(G, { spacing: { rankGap: 84 } }).policy,
    fingerprint(G, { spacing: { rankGap: 120 } }).policy,
  );
});

test('text metrics are part of the fingerprint', () => {
  // The input that looks optional and is not: node sizes come from text
  // measurement, so a different font produces a different correct drawing. A
  // cache that omits this serves geometry computed for boxes of another size.
  assert.notEqual(fingerprint(G, {}, 'inter-400').metrics,
                  fingerprint(G, {}, 'georgia-400').metrics);
});

test('the algorithm version is carried, so cached geometry can be invalidated', () => {
  assert.equal(fingerprint(G).algorithmVersion, ALGORITHM_VERSION);
  assert.ok(ALGORITHM_VERSION.length, 'bump this by hand when output changes');
});

test('the seed is part of the identity', () => {
  assert.notEqual(fingerprintKey(fingerprint(G, { seed: 1 })),
                  fingerprintKey(fingerprint(G, { seed: 2 })));
});

test('fingerprinting is stable over a hundred generated graphs', () => {
  const drift = [];
  for (let n = 2; n < 102; n++) {
    const g = {
      nodes: Array.from({ length: (n % 9) + 2 }, (_, i) => ({
        id: `n${i}`, x: 0, y: 0, w: 100 + (i * n) % 80, h: 60,
        parent: null, container: false,
      })),
      edges: [],
    };
    for (let i = 1; i < g.nodes.length; i++) {
      g.edges.push({ id: `e${i}`, from: `n${i - 1}`, to: `n${i}` });
    }
    if (fingerprintKey(fingerprint(g)) !== fingerprintKey(fingerprint(clone(g)))) drift.push(n);
  }
  assert.deepEqual(drift, []);
});
