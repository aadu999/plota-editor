/**
 * Views (A0 PR 9.2): a sectioned chart decomposed into an overview and one
 * linked detail view per section, each drawn by the import's pipeline and
 * emitted as a page of one document. Opt-in: without `views` the import
 * makes exactly the single drawing it always made.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mermaidToDoc, mermaidToFile } from '../src/io/mermaid.ts';
import { parseFlowchartIR } from '../src/io/mermaidFlowchart.ts';
import { decomposeBySections, viewLinkOf, pageIdOf } from '../src/layout/compiler/views/index.ts';
import { planRepresentation } from '../src/layout/compiler/plan/index.ts';
import { FIXTURES } from './corpus/fixtures.mjs';

const SRC = `flowchart LR
  subgraph S1[One]
    A --> B
  end
  subgraph S2[Two]
    C --> D
  end
  subgraph S3[Three]
    E
  end
  B --> C
  B -->|again| D
  A --> D
  D --> E
  E --> F
  F --> A`;
const body = (s) => s.split('\n').slice(1);

test('the overview: sections as blocks, loose shapes as they are, connectors aggregated per pair', () => {
  const set = decomposeBySections(parseFlowchartIR(body(SRC)), 'LR');
  assert.ok(set);
  assert.equal(set.views.length, 4);
  const ov = set.views[0];
  assert.deepEqual([...ov.graph.nodes.keys()], ['S1', 'S2', 'S3', 'F']);
  assert.match(ov.graph.nodes.get('S1').label, /^One\n2 shapes$/);
  const pairs = ov.graph.edges.map((e) => `${e.from}>${e.to}${e.label ? ':' + e.label : ''}`);
  // B→C, B→D, A→D: three connectors from One to Two
  assert.deepEqual(pairs.sort(), ['F>S1', 'S1>S2:×3', 'S2>S3', 'S3>F'].sort());
  assert.deepEqual(ov.links.get('S2'), { view: 'detail:S2', nodes: [], kind: 'drill' });
});

test('a detail view: the section inside, a stub per outside shape and direction, linked', () => {
  const set = decomposeBySections(parseFlowchartIR(body(SRC)), 'LR');
  const two = set.views.find((v) => v.id === 'detail:S2');
  const stubs = [...two.stubs];
  assert.equal(stubs.length, 3); // from B, from A (in), to E (out)
  for (const s of stubs) assert.ok(two.links.get(s));
  const fromB = stubs.find((s) => two.links.get(s).nodes.includes('B'));
  assert.equal(two.links.get(fromB).view, 'detail:S1');
  const labels = two.graph.edges.filter((e) => e.label).map((e) => e.label);
  assert.deepEqual(labels, ['again']); // the original label is kept on the detail page
  // every connector with an end in Two is drawn on Two's page
  assert.equal(two.graph.edges.length, 5);
  const one = set.views.find((v) => v.id === 'detail:S1');
  const fromF = [...one.stubs].find((s) => one.links.get(s).nodes.includes('F'));
  assert.equal(one.links.get(fromF).view, 'overview'); // F is a loose shape: on the overview
});

test('pages: one per view, links as node metadata to the page that draws the shapes', () => {
  const r = mermaidToFile(SRC, { views: 'overview-detail' });
  assert.ok(r.ok);
  assert.equal(r.file.pages.length, 4);
  assert.equal(r.file.pages[0].name, 'Overview');
  const ids = new Set(r.file.pages.map((p) => p.id));
  for (const p of r.file.pages) {
    for (const n of Object.values(p.doc.nodes)) {
      const l = viewLinkOf(n.meta);
      if (l) assert.ok(ids.has(l.page), `${n.id} → ${l.page}`);
    }
  }
  assert.equal(viewLinkOf(r.file.pages[0].doc.nodes.S1.meta).page, pageIdOf('detail:S1'));
});

test('opt-in: without views the file holds exactly the single drawing', () => {
  const fx = FIXTURES.find((f) => f.id === 'grouped');
  const one = mermaidToDoc(fx.src).doc;
  const r = mermaidToFile(fx.src);
  assert.ok(r.ok);
  assert.equal(r.file.pages.length, 1);
  assert.equal(JSON.stringify(r.file.pages[0].doc), JSON.stringify(one));
  const single = mermaidToFile('flowchart TD\n  A --> B', { views: 'overview-detail' });
  assert.equal(single.file.pages.length, 1); // no sections: nothing to decompose by
});

test('the app\'s split: a canvas document gets an overview and detail pages, linked among themselves', async () => {
  const { viewsOfDoc } = await import('../src/layout/viewsOfDoc.ts');
  const doc = mermaidToDoc(SRC).doc;
  const r = viewsOfDoc(doc);
  assert.ok(r.ok);
  assert.equal(r.pages.length, 4);
  const ids = new Set(r.pages.map((p) => p.id));
  assert.ok(!ids.has(doc.id));
  for (const p of r.pages) {
    assert.equal(p.doc.id, p.id);
    for (const n of Object.values(p.doc.nodes)) { const l = viewLinkOf(n.meta); if (l) assert.ok(ids.has(l.page)); }
  }
  assert.equal(viewsOfDoc(mermaidToDoc('flowchart TD\n  A --> B').doc).ok, false);
});

test('the representation: asked, auto past the measured limit, single by default', () => {
  const f = (shapes, connectors, sections) => ({ shapes, connectors, sections });
  assert.equal(planRepresentation(f(105, 157, 12), undefined).representation, 'single');
  assert.equal(planRepresentation(f(105, 157, 12), 'auto').representation, 'overview-detail');
  assert.equal(planRepresentation(f(75, 82, 15), 'auto').representation, 'single');
  assert.equal(planRepresentation(f(10, 9, 3), 'overview-detail').representation, 'overview-detail');
  assert.equal(planRepresentation(f(200, 300, 1), 'overview-detail').representation, 'single');
});

const MUTUAL = `flowchart LR
  subgraph S1[One]
    A --> B
  end
  subgraph S2[Two]
    C --> D
  end
  subgraph S3[Three]
    E
  end
  B --> C
  D --> A
  C --> B
  D --> E`;

test('a pair linked both ways: the overview offers one two-headed connector as the judged alternative', () => {
  const set = decomposeBySections(parseFlowchartIR(body(MUTUAL)), 'LR');
  const ov = set.views[0];
  const pairs = (g) => g.edges.map((e) => `${e.from}${e.bidirectional ? '<>' : '>'}${e.to}${e.label ? ':' + e.label : ''}`);
  assert.deepEqual(pairs(ov.graph), ['S1>S2', 'S2>S1:×2', 'S2>S3']);
  assert.deepEqual(pairs(ov.alt), ['S1<>S2:×3', 'S2>S3']);
  assert.notEqual(ov.alt.nodes.get('S1'), ov.graph.nodes.get('S1'), 'the two drawings never share a node object');
  assert.equal(decomposeBySections(parseFlowchartIR(body(SRC)), 'LR').views[0].alt, undefined, 'no mutual pair, nothing to judge');
});

test('the judged overview is never worse than the separate one on the objective', async () => {
  const { evaluateDoc, comparePenalty } = await import('../src/layout/compiler/objective/index.ts');
  const { setDecompose, DECOMPOSE } = await import('../src/layout/compiler/views/index.ts');
  const page = (mutual) => {
    const was = setDecompose({ ...DECOMPOSE, mutual });
    try { return mermaidToFile(MUTUAL, { views: 'overview-detail' }).file.pages[0].doc; } finally { setDecompose(was); }
  };
  const judged = evaluateDoc(page('judged'), { dir: 'LR' }).penalty;
  for (const m of ['separate', 'merged']) {
    assert.ok(comparePenalty(judged, evaluateDoc(page(m), { dir: 'LR' }).penalty) <= 0, `judged ≤ ${m}`);
  }
});
