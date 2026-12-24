/**
 * Layout robustness (LAYOUT-ROBUST-1): the shrunk repro of every defect the fuzzer found, and a
 * seeded quick run of the fuzzer itself (`tools/fuzz/`; the long runner is `tools/fuzz/run.mjs`).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runCase, invariants, xmlProblem, build } from '../tools/fuzz/check.mjs';

const { normalizeDoc } = await import('../src/io/serialize.ts');
const { tidyWholeDoc } = await import('../src/layout/tidyWhole.ts');
const { docToSvg } = await import('../src/io/exportSvg.ts');

test('a shape inside itself, or a ring of frames, is read as top level and Tidy lays it out', () => {
  // fuzz seed 119 (shrunk): Tidy threw "semantic graph: containment cycle"; seed 123: stack overflow
  const raw = {
    id: 'cyc', version: 1, title: 't', width: 800, height: 600,
    nodes: [
      { id: 'n0', kind: 'store', x: 461, y: 881, w: 185, h: 37, text: 'A', parent: 'n0' },
      { id: 'n2', kind: 'note', x: 488, y: 1206, w: 196, h: 93, text: 'B' },
      { id: 'g1', kind: 'group', x: 0, y: 0, w: 300, h: 200, text: 'G1', parent: 'g2' },
      { id: 'g2', kind: 'group', x: 0, y: 0, w: 300, h: 200, text: 'G2', parent: 'g1' },
      { id: 'c', kind: 'process', x: 10, y: 10, w: 100, h: 40, text: 'C', parent: 'g1' },
    ],
    edges: [{ id: 'e4', from: { node: 'n2' }, to: { node: 'n0' }, routing: 'elbow' }, { id: 'e5', from: { node: 'c' }, to: { node: 'n2' }, routing: 'orthogonal' }],
  };
  const r = normalizeDoc(raw);
  assert.ok(r.ok);
  assert.equal(r.doc.nodes.n0.parent, undefined);
  assert.ok(!(r.doc.nodes.g1.parent && r.doc.nodes.g2.parent), 'the ring is broken');
  assert.equal(r.doc.nodes.c.parent, 'g1', 'a shape outside the ring keeps its frame');
  assert.ok(r.warnings.some((w) => /inside itself/.test(w)));
  tidyWholeDoc(r.doc);
  const svg = docToSvg(r.doc);
  assert.deepEqual(invariants(r.doc, svg, { strict: false }), []);
});

test('a label with a control character or a lone surrogate still exports well-formed XML', async () => {
  // fuzz seeds 135 / 146 (shrunk): the export carried U+0001 or U+D800 and no XML parser read it
  for (const label of ['ctl\u0001char', 'lone \uD800 surrogate', 'end \uDC00', 'ff\uFFFF']) {
    const r = build({ format: 'mermaid', src: `flowchart LR\n  A["${label}"] -->|"${label}"| B\n  subgraph S["${label}"]\n    B\n  end` });
    assert.ok(r.parsed);
    assert.equal(xmlProblem(r.svg), null, JSON.stringify(label));
  }
  // the embedded document still reads back exactly
  const { svgToDoc } = await import('../src/io/importSvg.ts');
  const r = build({ format: 'mermaid', src: 'flowchart LR\n  A["ff\uFFFF"] --> B' });
  const back = svgToDoc(r.svg);
  assert.ok(back.ok);
  assert.equal(back.doc.nodes.A.text, 'ff\uFFFF');
});

test('a chain past one very deep shape is folded without drawing two shapes on one spot', () => {
  // fuzz seed 189 (shrunk): beside a 594 px deep shape, two 78 px shapes one rank apart were read
  // as one rank and the snake drew them on top of each other, the connector between them one point
  const long = Array(60).fill('Validate input').join(' ');
  const src = `flowchart TB\n  n7{{"x"}}\n  n8{"x"}\n  n10(["${long}"])\n  n5 -->|"x"| n6\n  n6 --> n7\n  n7 -.-> n8\n  n8 -->|"x"| n9\n  n9 --o n10\n  n10 --> n11`;
  const r = build({ format: 'mermaid', src });
  assert.deepEqual(invariants(r.doc, r.svg), []);
});

test('a long connector across a large drawing is routed in bounded time, ends on its shapes', async () => {
  // LAYOUT-ROBUST-1: windows round long connectors reached 0.57 M lattice cells; a 500-shape
  // routing took 240 s. Past WINDOW_CELLS_MAX the router falls back to a simpler route.
  const { routeOrthogonal, WINDOW_CELLS_MAX } = await import('../src/engine/router.ts');
  assert.ok(WINDOW_CELLS_MAX >= 18_618, 'above the largest window the review set uses');
  const obstacles = [];
  for (let i = 0; i < 70; i++) for (let j = 0; j < 70; j++) obstacles.push({ x: i * 200, y: j * 120, w: 132, h: 58 });
  const t0 = performance.now();
  const r = routeOrthogonal({ from: { x: 132, y: 29 }, fromDir: { x: 1, y: 0 }, to: { x: 69 * 200, y: 69 * 120 + 29 }, toDir: { x: -1, y: 0 }, obstacles });
  assert.ok(performance.now() - t0 < 10_000);
  assert.deepEqual(r.points[0], { x: 132, y: 29 });
  assert.deepEqual(r.points[r.points.length - 1], { x: 69 * 200, y: 69 * 120 + 29 });
  assert.ok(r.points.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)));
});

test('the SVG export routes the drawing once, not once per connector', async () => {
  // LAYOUT-ROBUST-1: each connector built a fresh obstacle list, which missed the router's memo and
  // re-digested the document per connector — 1 030 connectors exported in 30 s
  const { routingWorkDone } = await import('../src/engine/routing.ts');
  const lines = ['flowchart LR'];
  for (let i = 0; i < 80; i++) lines.push(`  a${i} --> a${i + 1}`, `  a${i} --> b${i % 7}`);
  const r = build({ format: 'mermaid', src: lines.join('\n') });
  const doc = structuredClone(r.doc);
  const w0 = routingWorkDone();
  docToSvg(doc);
  const work = routingWorkDone() - w0;
  assert.ok(work <= 4 * Object.keys(doc.edges).length, `export routed ${work} connectors for ${Object.keys(doc.edges).length}`);
});

test('a very large chart is drawn the plain way, soundly and in bounded time', async () => {
  // LAYOUT-ROBUST-1: 500 shapes in 100 sections took 650 s; past VERY_LARGE the import skips the
  // judged refinements (each a whole routing) and still draws a valid chart
  const { VERY_LARGE } = await import('../src/layout/compiler/plan/profile.ts');
  const lines = ['flowchart TD'];
  for (let i = 0; i < 110; i++) lines.push(`  a${i} --> b${i}`, `  b${i} -->|"step ${i}"| c${i}`, `  c${i} --> a${i + 1}`);
  const src = lines.join('\n');
  const edges = lines.length - 1;
  assert.ok(edges > VERY_LARGE.connectors, `${edges} connectors`);
  const t0 = performance.now();
  const r = build({ format: 'mermaid', src });
  const ms = performance.now() - t0;
  assert.ok(r.parsed);
  assert.ok(ms < 60_000, `${Math.round(ms)} ms`);
  assert.deepEqual(invariants(r.doc, r.svg), []);
});

test('a shape a billion pixels away is exported and reviewed in bounded time', async () => {
  // fuzz seed 212 (shrunk to its cause): a labelled diagonal to a far shape sampled 5·10⁸ points per
  // label spot (export never finished); the review's hole search asked for 10¹⁵ cells
  const raw = {
    id: 'far', version: 1, title: 't', width: 800, height: 600,
    nodes: [{ id: 'a', kind: 'process', x: 0, y: 0, w: 120, h: 60, text: 'A' }, { id: 'b', kind: 'process', x: 300, y: 1e9, w: 120, h: 60, text: 'B' }, { id: 'c', kind: 'process', x: 300, y: 0, w: 120, h: 60, text: 'C' }],
    edges: [{ id: 'e1', from: { node: 'a' }, to: { node: 'b' }, routing: 'straight', label: 'far away' }, { id: 'e2', from: { node: 'a' }, to: { node: 'c' }, routing: 'straight', label: 'near' }],
  };
  const doc = normalizeDoc(raw).doc;
  const t0 = performance.now();
  const svg = docToSvg(doc);
  const { evaluateDoc } = await import('../src/layout/compiler/objective/evaluate.ts');
  evaluateDoc(doc, { dir: 'LR' });
  assert.ok(performance.now() - t0 < 20_000);
  assert.equal(xmlProblem(svg), null);
});

test('ranksOf never puts two boxes that do not overlap along the axis on one rank', async () => {
  const { ranksOf } = await import('../src/layout/ranks.ts');
  const items = [
    { id: 'a', x: 0, y: 0, w: 100, h: 594 }, { id: 'b', x: 0, y: 700, w: 100, h: 594 },
    { id: 'c', x: 0, y: 1400, w: 100, h: 78 }, { id: 'd', x: 0, y: 1562, w: 100, h: 78 },
    { id: 'e', x: 200, y: 1408, w: 60, h: 62 },
  ];
  const r = ranksOf(items, 'y');
  assert.notEqual(r.get('c'), r.get('d'));
  assert.equal(r.get('c'), r.get('e'), 'a smaller shape centred in the same band is one rank');
});

test('the fuzzer, quick: 30 seeded inputs of every family keep every invariant', async () => {
  // the long runner is tools/fuzz/run.mjs <from> <to>; this is its quick, in-suite slice
  const { caseFor } = await import('../tools/fuzz/gen.mjs');
  const failed = [];
  for (let seed = 1000; seed < 1030; seed++) {
    const c = caseFor(seed, { maxN: 8 });
    // under the suite's parallel load only a hang-sized budget is meaningful
    const r = runCase(c, { budget: () => 30_000 });
    if (!r.ok) failed.push(`seed ${seed} (${c.family}/${c.shape ?? c.type}): ${r.problems.slice(0, 2).join('; ')}`);
  }
  assert.deepEqual(failed, []);
});
