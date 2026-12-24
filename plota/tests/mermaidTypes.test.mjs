/**
 * Diagram-type coverage for the import path.
 *
 * The reported bug was "many mermaid diagrams are not parsed … I tried to paste
 * mermaid mindmap it did not work … also the markdown mind map (markmap) …".
 * Measured on `tests/mermaidCorpus.mjs` before this round: of 14 Mermaid
 * snippets 2 produced a Doc and both were wrong (`classDiagram` → 6 shapes, 0
 * connectors; `quadrantChart` → 9 shapes and 2 connectors made from its axis
 * lines), 3 markmap documents produced nothing, and every refusal read
 * "unsupported diagram type" or "no shapes found". These tests pin what moved.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import * as C from './mermaidCorpus.mjs';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { importClipboardDiagram } from '../src/io/importClipboard.ts';
import { importDiagramFileText } from '../src/io/importFile.ts';
import {
  clipboardDiagramPayload, looksLikeMarkdownMindmap, outlineStats,
} from '../src/io/sniffDiagram.ts';
import { docOfMindTree, parseMarkdownMindmap, parseMermaidMindmap } from '../src/io/mindmap.ts';
import { measure } from '../src/layout/metrics.ts';

const CONTAINER = new Set(['group', 'lane', 'plane']);
const quality = (doc) => measure({
  nodes: Object.values(doc.nodes).map((n) => ({
    id: n.id, x: n.x, y: n.y, w: n.w, h: n.h,
    parent: n.parent ?? null, container: CONTAINER.has(n.kind),
  })),
  edges: Object.values(doc.edges).map((e) => ({ id: e.id, from: e.from.node, to: e.to.node })),
});

const parse = (src) => {
  const r = mermaidToDoc(src);
  assert.ok(r.ok, `expected a Doc, got: ${r.error}`);
  return r;
};
const shapes = (doc) => Object.values(doc.nodes).filter((n) => !CONTAINER.has(n.kind));
const groups = (doc) => Object.values(doc.nodes).filter((n) => CONTAINER.has(n.kind));
const edgesOf = (doc) => Object.values(doc.edges);

/** parent-of map read off the edges, for the tree readers */
const treeOf = (doc) => {
  const up = new Map();
  for (const e of edgesOf(doc)) up.set(e.to.node, e.from.node);
  return (id) => {
    const path = [];
    for (let c = id, g = 0; c && g < 30; g++, c = up.get(c)) path.unshift(doc.nodes[c].text);
    return path.join(' / ');
  };
};

// ───────────────────────────────────────────── the coverage table

/**
 * Nine snippets that used to fail now import, three refusals now name the type
 * they saw, and the three false positives (`classDiagram` read as a flowchart,
 * `quadrantChart` read as anything at all) are gone. The counts are exact so a
 * reader that starts dropping nodes is caught here rather than on a canvas.
 */
const EXPECTED = [
  ['mindmap', 15, 14], ['mindmap (shapes)', 8, 7], ['classDiagram', 4, 4],
  ['stateDiagram-v2', 10, 9], ['erDiagram', 5, 4], ['journey', 7, 4],
  ['timeline', 9, 3], ['C4Context', 2, 1], ['requirementDiagram', 2, 1],
  ['gitGraph', 7, 5], ['block-beta', 7, 0],
  ['markmap (default doc)', 12, 11], ['markmap (headings only)', 7, 6],
  ['markmap (bullets only)', 8, 6],
];
const REFUSED = ['gantt', 'pie', 'quadrantChart'];
const NOT_A_DIAGRAM = ['plain prose', 'markdown table', 'markdown prose doc', 'markdown article'];

test('every corpus snippet lands in exactly one of parsed / named-refusal / not-a-diagram', async () => {
  const byName = new Map(C.CORPUS);
  for (const [name, nodes, edges] of EXPECTED) {
    const r = await importClipboardDiagram(byName.get(name), '');
    assert.ok(r.ok, `${name}: ${r.ok ? '' : r.error}`);
    assert.equal(r.diagram.order.length, nodes, `${name} nodes`);
    assert.equal(Object.keys(r.diagram.edges).length, edges, `${name} edges`);
  }
  for (const name of REFUSED) {
    const r = await importClipboardDiagram(byName.get(name), '');
    assert.equal(r.ok, false, `${name} must not be read as some other diagram`);
    // "no shapes found" is what a user cannot report; the type must be named
    assert.match(r.error, new RegExp(`Mermaid "${name}" diagrams are not supported yet`));
    assert.match(r.error, /mindmap/, 'the refusal lists what is supported');
  }
  for (const name of NOT_A_DIAGRAM) {
    const r = await importClipboardDiagram(byName.get(name), '');
    assert.equal(r.ok, false, `${name} must not become a diagram`);
  }
});

test('every parsed corpus diagram measures as a readable drawing', async () => {
  const byName = new Map(C.CORPUS);
  // the flowchart reader's own bar (tests/mermaidSubgraph.test.mjs) is 78;
  // measured here: 83.8 (timeline) to 100.0 (C4Context, requirementDiagram)
  for (const [name] of EXPECTED) {
    const r = await importClipboardDiagram(byName.get(name), '');
    assert.ok(r.ok, `${name}: ${r.ok ? '' : r.error}`);
    const m = quality(r.diagram);
    assert.ok(m.score >= 80, `${name} quality ${m.score}`);
    assert.equal(m.overlaps, 0, `${name} overlaps`);
    assert.equal(m.containerViolations, 0, `${name} container violations`);
    assert.ok(r.diagram.width <= 2400 && r.diagram.height <= 2400,
      `${name} canvas ${r.diagram.width}x${r.diagram.height}`);
  }
});

// ───────────────────────────────────────────── mermaid mindmap

test('a mermaid mindmap becomes the tree its indentation describes', () => {
  const { doc, warnings } = parse(C.MINDMAP);
  assert.equal(warnings.length, 0, JSON.stringify(warnings));
  assert.equal(shapes(doc).length, 15);
  assert.equal(groups(doc).length, 0, 'a mind map has no frames');
  const path = treeOf(doc);
  const byText = new Map(Object.values(doc.nodes).map((n) => [n.text, n.id]));
  assert.equal(path(byText.get('Argument mapping')),
    'mindmap / Research / On Automatic creation / Uses / Argument mapping');
  assert.equal(path(byText.get('Long history')), 'mindmap / Origins / Long history');
  assert.equal(path(byText.get('Pen and paper')), 'mindmap / Tools / Pen and paper');
  // `<br/>` inside a node is one label, not two nodes
  assert.ok(byText.has('On effectiveness and features'));
  // `::icon(fa fa-book)` decorates the node above it rather than nesting
  assert.equal(doc.nodes[byText.get('Long history')].meta.note, 'fa fa-book');
  // links are containment, not flow: no arrowheads
  for (const e of edgesOf(doc)) assert.equal(e.style.end, 'none');
});

test('every mermaid mindmap node shape is recognised', () => {
  const { doc } = parse(C.MINDMAP_SHAPES);
  const got = Object.fromEntries(Object.values(doc.nodes).map((n) => [n.text, `${n.kind}/${n.meta.mermaidShape}`]));
  assert.deepEqual(got, {
    'Root shape': 'cloud/cloud',
    Square: 'process/square',
    'Rounded square': 'process/rounded',
    Circle: 'ellipse/circle',
    Bang: 'ellipse/bang',
    Cloud: 'cloud/cloud',
    Hexagon: 'gate/hexagon',
    'I am the default shape': 'process/default',
  });
  // `:::urgent large` is a class line, not an eighth child
  assert.equal(shapes(doc).length, 8);
});

test('the mindmap placement search beats its own first candidate', () => {
  const tree = parseMermaidMindmap(C.MINDMAP.split('\n').slice(1));
  const searched = quality(docOfMindTree(tree, 't', 'mindmap')).score;
  // measured: `tree`/right (the pool's first entry) 88.8, `layered`/down 88.4
  assert.ok(searched >= 91, `searched ${searched}`);
});

// ───────────────────────────────────────────── markmap / markdown

test('outlineStats separates an outline from prose by measurable margin', () => {
  const s = (t) => outlineStats(t);
  assert.deepEqual(s(C.MARKMAP_DEFAULT), { outline: 12, lines: 13, levels: 5, table: false });
  assert.deepEqual(s(C.MARKMAP_HEADINGS), { outline: 7, lines: 7, levels: 3, table: false });
  assert.deepEqual(s(C.MARKMAP_BULLETS), { outline: 8, lines: 8, levels: 3, table: false });
  assert.deepEqual(s(C.PROSE), { outline: 0, lines: 5, levels: 0, table: false });
  assert.deepEqual(s(C.MARKDOWN_TABLE), { outline: 1, lines: 5, levels: 1, table: true });
  assert.deepEqual(s(C.MARKDOWN_PROSE_DOC), { outline: 1, lines: 4, levels: 1, table: false });
  // the hard one: four headings on two levels, so only the proportion rule
  // stands between an ordinary article and a mind map made of its headings
  assert.deepEqual(s(C.MARKDOWN_ARTICLE), { outline: 4, lines: 12, levels: 2, table: false });
});

test('the markdown mind-map heuristic rejects ordinary prose, tables and flat lists', () => {
  for (const good of [C.MARKMAP_DEFAULT, C.MARKMAP_HEADINGS, C.MARKMAP_BULLETS]) {
    assert.equal(looksLikeMarkdownMindmap(good), true);
  }
  assert.equal(looksLikeMarkdownMindmap(C.PROSE), false, 'a paragraph is not a mind map');
  assert.equal(looksLikeMarkdownMindmap(C.MARKDOWN_TABLE), false, 'a table is not a mind map');
  assert.equal(looksLikeMarkdownMindmap(C.MARKDOWN_PROSE_DOC), false, 'a heading over prose is not a mind map');
  // 4 outline lines of 12 = 33 %: clears the count and the level floors, and is
  // rejected only because most of the document is prose
  assert.equal(looksLikeMarkdownMindmap(C.MARKDOWN_ARTICLE), false, 'an article is not a mind map');
  assert.equal(clipboardDiagramPayload(C.MARKDOWN_ARTICLE, ''), null);
  // one level is a list, however long
  assert.equal(looksLikeMarkdownMindmap('- milk\n- eggs\n- bread\n- coffee'), false);
  // three items is the floor
  assert.equal(looksLikeMarkdownMindmap('# A\n\n## B'), false);
  assert.equal(looksLikeMarkdownMindmap('# A\n\n## B\n\n### C'), true);
  // and the paste handler agrees with the reader
  assert.equal(clipboardDiagramPayload(C.MARKMAP_DEFAULT, '').kind, 'markdown');
  assert.equal(clipboardDiagramPayload(C.PROSE, ''), null);
  assert.equal(clipboardDiagramPayload(C.MARKDOWN_TABLE, ''), null);
});

test('a markmap document becomes a mind map, headings over bullets', async () => {
  const r = await importClipboardDiagram(C.MARKMAP_DEFAULT, '');
  assert.ok(r.ok);
  assert.equal(r.source, 'markdown');
  assert.equal(r.label, 'Markdown mind map');
  const nodes = parseMarkdownMindmap(C.MARKMAP_DEFAULT).nodes;
  const by = new Map(nodes.map((n) => [n.label, n]));
  assert.equal(by.get('markmap').depth, 0);
  assert.equal(by.get('Links').depth, 1);
  assert.equal(by.get('Website').depth, 2);
  // a `###` under a `##` outranks the `##`'s own bullets — it never nests in one
  assert.equal(by.get('Lists').parent, by.get('Features').id);
  assert.equal(by.get('strong del italic highlight').parent, by.get('Lists').id);
  // inline markdown is stripped, but a link's target is kept
  assert.equal(by.get('Website').note, 'https://markmap.js.org/');
  assert.equal(by.get('inline code').label, 'inline code');
  // the prose sentence under `## Features` is context, not a branch
  assert.equal(nodes.length, 12);
});

test('a bullets-only outline still nests', () => {
  const by = new Map(parseMarkdownMindmap(C.MARKMAP_BULLETS).nodes.map((n) => [n.label, n]));
  assert.equal(by.get('Release 4.0').parent, null);
  assert.equal(by.get('Release 4.1').parent, null, 'two roots make a forest, not a chain');
  assert.equal(by.get('Auth rewrite').parent, by.get('Platform').id);
  assert.equal(by.get('Billing').parent, by.get('Release 4.1').id);
});

// ───────────────────────────────────────────── classDiagram

test('classDiagram members become UML compartments and arrows point at the base class', () => {
  const { doc, warnings } = parse(C.CLASS_DIAGRAM);
  assert.equal(warnings.length, 0, JSON.stringify(warnings));
  assert.equal(doc.nodes.Animal.kind, 'umlClass');
  // `stencils/uml.ts` draws the attribute/operation divider on the `--` line
  assert.equal(doc.nodes.Animal.body, '+int age\n+String gender\n--\n+isMammal()\n+mate()');
  assert.equal(doc.nodes.Fish.body, '-int sizeInFeet\n--\n-canEat()');
  const sig = edgesOf(doc).map((e) => `${e.from.node}->${e.to.node}:${e.style.end}:${e.label ?? ''}`).sort();
  assert.deepEqual(sig, [
    'Duck->Animal:generalization:',
    'Duck->Fish:arrow:1 eats *',
    'Fish->Animal:generalization:',
    'Zebra->Animal:generalization:',
  ]);
});

test('classDiagram relation operators keep their heads and their direction', () => {
  const rel = (line) => {
    const { doc } = parse(`classDiagram\n  ${line}`);
    const e = edgesOf(doc)[0];
    return `${e.from.node}->${e.to.node}:${e.style?.end ?? 'none'}:${e.style?.strokeStyle ?? 'solid'}`;
  };
  assert.equal(rel('A <|-- B'), 'B->A:generalization:solid');
  assert.equal(rel('A --|> B'), 'A->B:generalization:solid');
  assert.equal(rel('A *-- B'), 'B->A:composition:solid');
  assert.equal(rel('A o-- B'), 'B->A:aggregation:solid');
  assert.equal(rel('A ..|> B'), 'A->B:generalization:dashed');
  assert.equal(rel('A ..> B'), 'A->B:arrow:dashed');
  assert.equal(rel('A --> B'), 'A->B:arrow:solid');
  assert.equal(rel('A -- B'), 'A->B:none:solid');
});

// ───────────────────────────────────────────── stateDiagram

test('a composite state nests like a subgraph and terminals are unlabelled pips', () => {
  const { doc, warnings } = parse(C.STATE_DIAGRAM);
  assert.equal(warnings.length, 0, JSON.stringify(warnings));
  assert.equal(groups(doc).length, 1);
  assert.equal(doc.nodes.Moving.kind, 'group');
  for (const id of ['Rolling', 'Sliding']) assert.equal(doc.nodes[id].parent, 'Moving');
  assert.equal(doc.nodes.Still.parent, undefined, 'a top-level state has no frame');
  const inner = doc.nodes.Rolling;
  const frame = doc.nodes.Moving;
  assert.ok(inner.x >= frame.x && inner.x + inner.w <= frame.x + frame.w, 'Rolling is inside Moving');
  const terms = shapes(doc).filter((n) => n.kind === 'start' || n.kind === 'stop');
  assert.equal(terms.length, 5, 'one node per `[*]` occurrence, not one shared node');
  for (const t of terms) assert.equal(t.text, '', 'a terminal pip carries no text');
  assert.equal(terms.filter((t) => t.parent === 'Moving').length, 2, 'the composite has its own two');
  assert.equal(edgesOf(doc).find((e) => e.label === 'slippery').from.node, 'Rolling');
});

// ───────────────────────────────────────────── erDiagram

test('erDiagram reuses the app ERD model — crow’s feet and PK-marked attributes', () => {
  const { doc, warnings } = parse(C.ER_DIAGRAM);
  assert.equal(warnings.length, 0, JSON.stringify(warnings));
  for (const n of shapes(doc)) assert.equal(n.kind, 'erdEntity');
  // mermaid writes `type name PK`; the app's ERD stencil reads `PK name: type`
  assert.equal(doc.nodes.CUSTOMER.body, 'name: string\nPK custNumber: string\nsector: string');
  assert.equal(doc.nodes['ORDER-ITEM'].body, 'quantity: int\nprice: float');
  const sig = edgesOf(doc).map((e) => `${e.from.node}-${e.to.node}:${e.style.start}/${e.style.end}`).sort();
  assert.deepEqual(sig, [
    'CUSTOMER-DELIVERY-ADDRESS:crowOne/crowOneMany',
    'CUSTOMER-ORDER:crowOne/crowZeroMany',
    'ORDER-ORDER-ITEM:crowOne/crowOneMany',
    'PRODUCT-ORDER-ITEM:crowOne/crowZeroMany',
  ]);
  assert.equal(edgesOf(doc).find((e) => e.from.node === 'PRODUCT').label, 'ordered in');
});

// ───────────────────────────────────────────── journey / timeline / C4 / requirement

test('a journey keeps its sections, its order and its scores', () => {
  const { doc, warnings } = parse(C.JOURNEY);
  assert.equal(warnings.length, 0, JSON.stringify(warnings));
  assert.equal(doc.title, 'My working day');
  assert.deepEqual(groups(doc).map((g) => g.text), ['Go to work', 'Go home']);
  const tasks = shapes(doc);
  assert.deepEqual(tasks.map((t) => t.text),
    ['Make tea', 'Go upstairs', 'Do work', 'Go downstairs', 'Sit down']);
  assert.equal(tasks[2].body, 'Me, Cat  ·  1/5');
  assert.equal(tasks[0].parent, groups(doc)[0].id);
  assert.equal(tasks[3].parent, groups(doc)[1].id);
  // the steps are chained, so the drawing reads in the order the journey runs
  assert.equal(edgesOf(doc).length, 4);
});

test('a timeline keeps one frame per period and its events inside it', () => {
  const { doc, warnings } = parse(C.TIMELINE);
  assert.equal(warnings.length, 0, JSON.stringify(warnings));
  assert.equal(doc.title, 'History of Social Media Platform');
  assert.deepEqual(groups(doc).map((g) => g.text), ['2002', '2004', '2005', '2006']);
  // `2004 : Facebook : Google` is two events in one period, not one label
  const y2004 = groups(doc)[1];
  assert.deepEqual(shapes(doc).filter((n) => n.parent === y2004.id).map((n) => n.text),
    ['Facebook', 'Google']);
  // periods run left to right in source order
  const xs = groups(doc).map((g) => g.x);
  assert.deepEqual([...xs].sort((a, b) => a - b), xs, `periods at ${xs}`);
});

test('C4 elements keep their kind, description and relationship', () => {
  const { doc, warnings } = parse(C.C4CONTEXT);
  assert.equal(warnings.length, 0, JSON.stringify(warnings));
  assert.equal(doc.title, 'System Context diagram for Internet Banking System');
  assert.equal(doc.nodes.customerA.kind, 'person');
  assert.equal(doc.nodes.customerA.text, 'Banking Customer A');
  assert.equal(doc.nodes.SystemAA.body, 'Allows customers to view information.');
  // the commas inside the quoted description must not split the argument list
  assert.equal(edgesOf(doc)[0].label, 'Uses');
});

test('requirementDiagram keeps its fields and the relation word', () => {
  const { doc, warnings } = parse(C.REQUIREMENT);
  assert.equal(warnings.length, 0, JSON.stringify(warnings));
  assert.equal(doc.nodes.test_req.body, 'id: 1\ntext: the test text.\nrisk: high\nverifymethod: test');
  assert.equal(doc.nodes.test_entity.body, 'element\ntype: simulation');
  const e = edgesOf(doc)[0];
  assert.equal(e.label, 'satisfies');
  assert.equal(e.from.node, 'test_entity');
  assert.equal(e.to.node, 'test_req');
});

// ───────────────────────────────────────────── the file importer says the same

test('a file import names the type it saw instead of burying it', async () => {
  // it used to read "not recognised as a diagram — tried draw.io, Lucidchart,
  // SVG, Mermaid, PlantUML and Plota JSON (…)", which contradicts the reader
  const gantt = await importDiagramFileText('plan.mmd', C.GANTT);
  assert.equal(gantt.ok, false);
  assert.equal(gantt.error, '\u201Cplan.mmd\u201D: Mermaid "gantt" diagrams are not supported yet — '
    + 'flowchart/graph, sequenceDiagram, mindmap, classDiagram, stateDiagram-v2, erDiagram, '
    + 'journey, timeline, C4Context, C4Container, C4Component, C4Dynamic, C4Deployment, '
    + 'requirementDiagram, architecture-beta, block-beta, gitGraph, '
    + 'and indented-Markdown (markmap) outlines are');

  const arch = parse(`architecture-beta
    group api(cloud)[API Layer]
    service gw(server)[Gateway] in api
    service db(database)[Database] in api
    gw:R --> L:db`);
  assert.equal(arch.doc.nodes.gw.parent, 'api');
  assert.equal(arch.doc.nodes.db.kind, 'store');
  assert.equal(edgesOf(arch.doc).length, 1);

  const article = await importDiagramFileText('notes.md', C.MARKDOWN_ARTICLE);
  assert.equal(article.ok, false);
  assert.match(article.error, /not an outline a mind map can be built from/);
  assert.doesNotMatch(article.error, /not recognised as a diagram/);

  // and a `.md` outline is a first-class import, titled from the file
  const map = await importDiagramFileText('roadmap.md', C.MARKMAP_BULLETS);
  assert.ok(map.ok, map.ok ? '' : map.error);
  assert.equal(map.source, 'markdown');
  assert.equal(map.diagram.title, 'roadmap');
  assert.equal(map.diagram.order.length, 8);
});
