/**
 * Edge labels, measured — WP-01.
 *
 * `measure()` did not model labels at all: they were placed by
 * `routing/labels.ts` on already-routed polylines, long after scoring, so every
 * collision a reader sees was invisible to the number that chose the layout.
 *
 * Two tiers, and the distinction is the point. The cheap one puts a box at the
 * midpoint of the straight centre-to-centre line and is fast enough for the
 * candidate loop; it **understates**. The true one routes for real, runs the
 * same `planLabels` the canvas runs, and measures the chips that came out.
 *
 * See `docs/internal/architecture/10-foundations.md`.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { measure } from '../src/layout/metrics.ts';
import { measureRouted } from '../src/layout/routedMetrics.ts';
import { mermaidToDoc } from '../src/io/mermaid.ts';

const node = (id, x, y, w = 100, h = 60) =>
  ({ id, x, y, w, h, parent: null, container: false });

// ───────────────────────────────────────────── the cheap tier

test('no labels means no label terms, and an unchanged score', () => {
  // The guard that this is additive. Every existing call site passes no
  // `labels`, and every one of them must keep the number it had.
  const input = {
    nodes: [node('a', 0, 0), node('b', 300, 0)],
    edges: [{ id: 'e', from: 'a', to: 'b' }],
    axis: 'x',
  };
  const bare = measure(input);
  const withEmpty = measure({ ...input, labels: [] });
  assert.equal(bare.labelNodeHits, 0);
  assert.equal(bare.labelLabelHits, 0);
  assert.deepEqual(bare, withEmpty);
});

test('a label landing on a third shape is counted', () => {
  const m = measure({
    // `c` sits exactly at the midpoint of a→b, so the chip lands on it
    nodes: [node('a', 0, 0), node('b', 600, 0), node('c', 300, 0)],
    edges: [{ id: 'e', from: 'a', to: 'b' }],
    labels: [{ edge: 'e', w: 40, h: 18 }],
    axis: 'x',
  });
  assert.equal(m.labelNodeHits, 1);
});

test('a label resting on its own endpoint is not a collision', () => {
  // That is where a caption legitimately lives. Counting it would make every
  // short edge look broken.
  const m = measure({
    nodes: [node('a', 0, 0), node('b', 120, 0)],
    edges: [{ id: 'e', from: 'a', to: 'b' }],
    labels: [{ edge: 'e', w: 40, h: 18 }],
    axis: 'x',
  });
  assert.equal(m.labelNodeHits, 0);
});

test('two labels on the same spot count once as a pair', () => {
  const m = measure({
    // two parallel connectors between the same pair share a midpoint exactly,
    // which is the cleanest way to state "these two chips are on top of
    // each other" without a third shape confusing the node term
    nodes: [node('a', 0, 0), node('b', 600, 0)],
    edges: [{ id: 'e1', from: 'a', to: 'b' }, { id: 'e2', from: 'a', to: 'b' }],
    labels: [{ edge: 'e1', w: 60, h: 18 }, { edge: 'e2', w: 60, h: 18 }],
    axis: 'x',
  });
  assert.equal(m.labelLabelHits, 1, 'one pair, not two hits');
});

test('`t` moves the chip along the edge', () => {
  const base = {
    nodes: [node('a', 0, 0), node('b', 900, 0), node('c', 200, 0)],
    edges: [{ id: 'e', from: 'a', to: 'b' }],
    axis: 'x',
  };
  // `c` is near the start, so a chip at t=0.25 hits it and one at t=0.75 does not
  assert.equal(measure({ ...base, labels: [{ edge: 'e', w: 40, h: 18, t: 0.28 }] }).labelNodeHits, 1);
  assert.equal(measure({ ...base, labels: [{ edge: 'e', w: 40, h: 18, t: 0.75 }] }).labelNodeHits, 0);
});

test('a label on an edge that is not in the graph is ignored', () => {
  const m = measure({
    nodes: [node('a', 0, 0), node('b', 300, 0)],
    edges: [{ id: 'e', from: 'a', to: 'b' }],
    labels: [{ edge: 'ghost', w: 40, h: 18 }],
    axis: 'x',
  });
  assert.equal(m.labelNodeHits, 0);
  assert.equal(m.labelLabelHits, 0);
});

// ───────────────────────────────────────────── the true tier

const LABELLED = `flowchart LR
  A[Start] -->|first| B[Middle]
  B -->|second| C[End]`;

test('measureRouted counts the labels a chart really has', () => {
  const r = mermaidToDoc(LABELLED);
  assert.ok(r.ok);
  const m = measureRouted(r.doc);
  assert.equal(m.labelled, 2);
  assert.equal(typeof m.lifted, 'number');
});

test('an unlabelled chart measures clean', () => {
  const r = mermaidToDoc('flowchart LR\n  A --> B --> C');
  const m = measureRouted(r.doc);
  assert.deepEqual(m, { labelNodeHits: 0, labelLabelHits: 0, lifted: 0, reseated: 0, labelled: 0, labelEdgeHits: 0 });
});

test('a crowded chart is measured on the routes the canvas draws', () => {
  // `lifted` is the measurement the cheap tier cannot make at all: a lift means
  // every candidate position along the path at zero offset was blocked.
  //
  // This asserted `lifted > 0` until `measureRouted` was made to route the way
  // the canvas does (G3 in `60-production-plan.md`). It had been routing with
  // no obstacles, so its connectors ran straight through shapes and each other
  // and its labels collided with lines the reader never sees. With avoidance
  // on, the router spaces this chart's connectors apart and no label needs
  // lifting — which is the drawing the user actually gets.
  const r = mermaidToDoc(`flowchart LR
    A[Order placed] --> B[Pick and pack]
    B --> C{Address found?}
    C -->|No| B
    C -->|Yes| D{Someone in?}
    D -->|No| E[Leave a card]
    D -->|Yes| F[Take a signature]
    E --> G{Customer option?}
    G -->|Redeliver| B
    G -->|Collect| H[Hold at the shop]
    F --> I([Delivered])
    H --> I`);
  assert.ok(r.ok);
  const m = measureRouted(r.doc);
  assert.ok(m.labelled >= 6, `expected several labels, got ${m.labelled}`);
  assert.equal(m.lifted, 0, 'the avoidance-routed chart has room on every line');
  assert.equal(m.labelNodeHits, 0);
});

test('the true tier sees pressure the cheap tier reports as zero', () => {
  // The whole reason both exist. On the reported delivery chart the cheap
  // model finds nothing — straight-line midpoints rarely land on a box — while
  // the router has to push labels off the line to place them.
  const r = mermaidToDoc(`---
title: Parcel Delivery
---
flowchart LR
  order([Order placed]) --> pick[Pick and pack]
  pick --> depot[(Depot)]
  pick -. prints .-> label@{ shape: doc, label: "Shipping label" }
  depot --> van[Load onto the van]
  van --> attempt[Attempt delivery]
  attempt --> found{Address found?}
  found -. No .-> depot
  found -- Yes --> in{Someone in?}
  in -- Yes --> sign[Take a signature]
  sign --> damaged{Damaged?}
  damaged -. Yes .-> pick
  damaged -- No --> done([Delivered])
  in -- No --> card[Leave a card]
  card --> choice{Customer option?}
  choice -- Redeliver --> van
  choice -- Collect --> shop[Hold at the local shop]
  shop --> picked{Picked up?}
  picked -- Yes --> done
  picked -- No --> back([Returned to sender])`);
  assert.ok(r.ok);
  const m = measureRouted(r.doc);
  assert.equal(m.labelled, 11, 'eleven labelled edges is what makes this the pressure case');
  // Measured on the canvas's routes: one label has no clear spot on its usual
  // side and none lands on a shape. (On the obstacle-free routes this used to
  // measure, it was four lifts and three hits — pressure the reader never
  // saw.) Since M18 that label is seated on the far side of its own line
  // rather than lifted off it, so the pressure is `reseated`, not `lifted`.
  assert.ok(m.lifted + m.reseated >= 1,
    `the avoidance pass should be working here; lifted=${m.lifted} reseated=${m.reseated}`);
  assert.equal(m.lifted, 0, 'and it stays at its line');
  assert.equal(m.labelNodeHits, 0);
});

test('measureRouted survives an edge the router cannot place', () => {
  // A connector with a dangling endpoint is a routing failure, not a label
  // failure, and must not throw out of a measurement.
  const r = mermaidToDoc(LABELLED);
  const doc = { ...r.doc, edges: { ...r.doc.edges } };
  const first = Object.keys(doc.edges)[0];
  doc.edges[first] = { ...doc.edges[first], to: { node: 'nowhere' } };
  assert.doesNotThrow(() => measureRouted(doc));
});
