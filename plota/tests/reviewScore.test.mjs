/**
 * The review harness (M14) is a ruler: it must give the same reading twice.
 *
 * Pinned here: the archetype generators give the same Mermaid text for the
 * same (class, seed, direction), without `Math.random`; the set covers what
 * the roadmap promises (8+ classes, LR and TD, three seeds, 8–90 shapes); and
 * the composite score is a pure function of the detector report — same input,
 * same penalty, whatever the key order. The score *values* are deliberately
 * not pinned: they move whenever the layout improves, which is the point.
 * See tools/review/README.md.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { ARCHETYPES, CLASSES, SEEDS, DIRS, archetype, rng } from './corpus/archetypes.mjs';
import { FIXTURES } from './corpus/fixtures.mjs';
import { scoreDiagram, describe, byClass, TERMS, PAGE_TERMS } from '../tools/review/score.mjs';
import { analyseDiagram } from '../tools/audit/detectors.mjs';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { docToSvg } from '../src/io/exportSvg.ts';

/** Shapes declared in a generated source: one per `  id[...]`-style line. */
const shapesIn = (src) => src.split('\n').filter((l) => /^\s+[A-Za-z]\w*(\[|\(|\{|@\{)/.test(l)).length;

test('archetypes: same seed, same source — and no Math.random', () => {
  const real = Math.random;
  Math.random = () => { throw new Error('archetypes must not use Math.random'); };
  try {
    for (const a of ARCHETYPES) {
      assert.equal(archetype(a.cls, a.seed, a.dir), a.src, `${a.id} regenerated differently`);
      assert.equal(archetype(a.cls, a.seed, a.dir), archetype(a.cls, a.seed, a.dir));
    }
  } finally { Math.random = real; }
});

test('archetypes: seeds and directions give different charts', () => {
  for (const cls of Object.keys(CLASSES)) {
    for (const dir of DIRS) {
      const srcs = SEEDS.map((s) => archetype(cls, s, dir));
      assert.equal(new Set(srcs).size, SEEDS.length, `${cls} ${dir}: two seeds gave one chart`);
    }
    assert.ok(archetype(cls, 1, 'LR').startsWith('flowchart LR'));
    assert.ok(archetype(cls, 1, 'TD').startsWith('flowchart TD'));
  }
});

test('archetypes: the promised coverage', () => {
  assert.ok(Object.keys(CLASSES).length >= 8);
  for (const k of ['microservices', 'etl', 'cicd', 'state', 'runbook', 'org', 'erd', 'swimlane']) assert.ok(CLASSES[k], k);
  assert.equal(ARCHETYPES.length, Object.keys(CLASSES).length * SEEDS.length * DIRS.length);
  const ids = ARCHETYPES.map((a) => a.id);
  assert.equal(new Set(ids).size, ids.length, 'archetype ids are unique');
  for (const id of ids) assert.ok(!FIXTURES.some((f) => f.id === id), `${id} must not be a regression fixture`);
  const sizes = ARCHETYPES.map((a) => shapesIn(a.src));
  assert.ok(Math.min(...sizes) >= 8 && Math.min(...sizes) <= 10, `smallest ${Math.min(...sizes)}`);
  assert.ok(Math.max(...sizes) >= 80 && Math.max(...sizes) <= 100, `largest ${Math.max(...sizes)}`);
  // decisions carry labelled branches; the sectioned classes have sections
  for (const cls of ['cicd', 'runbook', 'swimlane', 'etl']) assert.ok(ARCHETYPES.filter((a) => a.cls === cls).every((a) => /\{"[^"]+"\}/.test(a.src) && /-->\|(Yes|No)/.test(a.src)), cls);
  for (const a of ARCHETYPES.filter((x) => x.cls === 'microservices')) {
    const n = (a.src.match(/^\s*subgraph /gm) ?? []).length;
    assert.ok(n >= 6 && n <= 14, `${a.id}: ${n} sections`);
  }
});

test('archetypes: every one reads as a flowchart', () => {
  // the smallest of each class: the reader accepts the syntax the generators write
  for (const cls of Object.keys(CLASSES)) {
    const a = ARCHETYPES.find((x) => x.cls === cls && x.seed === 1 && x.dir === 'LR');
    const r = mermaidToDoc(a.src);
    assert.ok(r.ok, `${a.id}: ${r.error}`);
    assert.equal(Object.values(r.doc.nodes).filter((n) => !['group', 'lane'].includes(n.kind)).length, shapesIn(a.src), a.id);
  }
});

test('rng: a fixed stream per seed', () => {
  const a = rng(42), b = rng(42), c = rng(43);
  const sa = Array.from({ length: 20 }, () => a.next()), sb = Array.from({ length: 20 }, () => b.next());
  assert.deepEqual(sa, sb);
  assert.notDeepEqual(sa, Array.from({ length: 20 }, () => c.next()));
});

// ───────────────────────────── score

const report = () => ({
  id: 'x', edges: 14, crossings: { pairs: 3, points: 4, at: [{ a: 'a→b', b: 'c→d', x: 10, y: 20 }] },
  defects: {
    D2_title_crossed: [{ frame: 'Edge', edge: 'a→b', len: 30, sev: 30 }],
    D1_doubled: [{ a: 'a→b', b: 'a→c', gap: 8, ov: 300, sev: 300 }, { a: 'c→d', b: 'c→e', gap: 9, ov: 60, sev: 60 }],
    D4_jog: [{ edge: 'a→b', len: 4, sev: 8 }],
    D13b_shape_misaligned: Array.from({ length: 40 }, (_, i) => ({ a: 'p' + i, b: 'q' + i, d: 3, sev: 3 })),
    D7c_aspect: [{ aspect: 4.2, sev: 9.6 }],
    D7_page_empty: [{ pageFill: 55, sev: 45 }],
  },
});
const routed = { crossings: 3, overlaps: 1, crowd: 6, bends: 40, lifted: 2, labelEdgeHits: 1, labelNodeHits: 0, labelLabelHits: 0 };

test('score: a pure function of its input', () => {
  const a = scoreDiagram(report(), routed), b = scoreDiagram(report(), routed);
  assert.deepEqual(a, b);
  // through JSON (as analyse.mjs writes it) and with the defect keys in another order
  const r = report();
  const shuffled = { ...r, defects: Object.fromEntries(Object.entries(r.defects).reverse()) };
  assert.deepEqual(scoreDiagram(JSON.parse(JSON.stringify(shuffled)), { ...routed }), a);
  assert.ok(Number.isFinite(a.penalty) && a.penalty > 0);
  assert.equal(a.penalty, Math.round((a.connector + a.page) * 100) / 100);
  for (let i = 1; i < a.parts.length; i++) assert.ok(a.parts[i - 1].pts >= a.parts[i].pts, 'parts worst first');
});

test('score: nothing measured, nothing charged; more of a defect never scores better', () => {
  assert.equal(scoreDiagram({ id: 'x', edges: 10, crossings: { pairs: 0 }, defects: {} }, null).penalty, 0);
  const base = scoreDiagram(report(), routed).penalty;
  for (const t of TERMS) {
    const r = report();
    if (t.key === 'crossings') r.crossings.pairs += 1;
    else (r.defects[t.key] ??= []).push({ edge: 'a→b', ov: 100, len: 100, sev: 1 });
    const rr = { ...routed, overlaps: routed.overlaps + (t.key === 'overlap'), labelEdgeHits: routed.labelEdgeHits + (t.key === 'label_crossed') * 5, labelLabelHits: t.key === 'label_on_label' ? 3 : 0, labelNodeHits: t.key === 'label_on_shape' ? 3 : 0, lifted: routed.lifted + (t.key === 'lifted'), crowd: routed.crowd + (t.key === 'crowd'), bends: routed.bends + (t.key === 'bends') * 4 };
    assert.ok(scoreDiagram(r, rr).penalty >= base, `${t.key} lowered the penalty`);
  }
  // the worst tier outweighs the lightest
  const w = Object.fromEntries(TERMS.map((t) => [t.key, t.w]));
  assert.ok(w.D2_title_crossed > w.crossings && w.crossings > w.D4_jog && w.D9_through_shape >= w.D2_title_crossed);
  assert.ok(PAGE_TERMS.length > 0);
});

test('score: describe and byClass are deterministic', () => {
  const s = scoreDiagram(report(), routed);
  const names = { a: 'API gateway', b: 'Orders' };
  assert.deepEqual(s.parts.map((p) => describe(report(), p, names)), s.parts.map((p) => describe(report(), p, names)));
  assert.match(describe(report(), s.parts.find((p) => p.key === 'D2_title_crossed'), names), /API gateway → Orders/);
  const rows = [{ id: 'a', cls: 'k', score: { penalty: 2 } }, { id: 'b', cls: 'k', score: { penalty: 4 } }, { id: 'c', cls: 'm', score: { penalty: 1 } }];
  assert.deepEqual(byClass(rows), byClass(rows.slice()));
  assert.deepEqual(byClass(rows)[0], { cls: 'k', n: 2, mean: 3, median: 3, worst: 'b', worstPenalty: 4 });
});

test('score: the detectors and the score read one built archetype the same way twice', () => {
  // no browser here, so the outline-based detectors see no outlines; what is left must still
  // be a fixed function of the doc and its export
  const a = ARCHETYPES.find((x) => x.cls === 'cicd' && x.seed === 1 && x.dir === 'LR');
  const run = () => {
    const doc = mermaidToDoc(a.src).doc;
    const svg = docToSvg(doc);
    const d = analyseDiagram({ id: a.id, doc, svg, geom: { nodes: {}, chips: {} }, ink: {}, declared: 'R' });
    return { svg, d, s: scoreDiagram(d, null) };
  };
  const x = run(), y = run();
  assert.equal(x.svg, y.svg);
  assert.deepEqual(x.d, y.d);
  assert.deepEqual(x.s, y.s);
});
