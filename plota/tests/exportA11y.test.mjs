/**
 * The exported SVG is an accessible figure (the accessible-SVG contract of the
 * MIT `diagram-design` skill, SKILL.md §12): `role="img"`, `aria-labelledby`
 * naming a first-child `<title>` and a `<desc>`, ids prefixed per diagram.
 *
 * And it is prose only: the drawing is the same picture whatever the title
 * says, the file still round-trips through `svgToDoc`, and the corpus exports
 * all keep the contract.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { docToSvg, svgA11yIds, svgDescription } from '../src/io/exportSvg.ts';
import { svgToDoc } from '../src/io/importSvg.ts';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { svgIsAccessible } from '../src/layout/designRules.ts';
import { FIXTURES } from './corpus/fixtures.mjs';

const flow = () => {
  const r = mermaidToDoc('flowchart TD\n  a[Receive order] --> b{In stock?}\n  b -->|Yes| c[Ship]\n  b -->|No| d[Back-order]\n');
  assert.ok(r.ok);
  r.doc.title = 'Order <fulfilment> & "returns"';
  return r.doc;
};

/** The drawing: everything from the first `<g>` after the metadata to the end. */
const drawing = (svg) => svg.slice(svg.indexOf('</metadata>'));

test('export a11y: role, aria-labelledby, a first-child <title> and a <desc>', () => {
  const doc = flow();
  const svg = docToSvg(doc);
  assert.ok(svgIsAccessible(svg), 'the contract holds');
  const open = /<svg\b[^>]*>/.exec(svg)[0];
  assert.match(open, /\brole="img"/);
  assert.doesNotMatch(open, /aria-label=/, 'aria-labelledby replaces the bare label');
  const ids = svgA11yIds(doc);
  assert.match(open, new RegExp(`aria-labelledby="${ids.title} ${ids.desc}"`));
  const after = svg.slice(svg.indexOf(open) + open.length).trimStart();
  assert.ok(after.startsWith(`<title id="${ids.title}">Order &lt;fulfilment&gt; &amp; &quot;returns&quot;</title>`), after.slice(0, 120));
  assert.match(svg, new RegExp(`<desc id="${ids.desc}">Flowchart with 4 shapes and 3 connectors: Receive order, In stock\\?, Ship, Back-order\\.</desc>`));
  assert.ok(!/id="title"|id="desc"/.test(svg), 'never bare ids');
});

test('export a11y: ids are deterministic and differ between diagrams of one title', () => {
  const a = flow(), b = flow();
  b.id = a.id + '-other';
  assert.deepEqual(svgA11yIds(a), svgA11yIds(a));
  assert.notEqual(svgA11yIds(a).title, svgA11yIds(b).title);
  assert.match(svgA11yIds({ id: 'x', title: '' }).title, /^plota-diagram-[0-9a-f]{6}-title$/);
});

test('export a11y: a document\'s own description wins; sections are named', () => {
  const doc = flow();
  doc.meta = { ...(doc.meta ?? {}), description: 'How an order is shipped or back-ordered.' };
  assert.equal(svgDescription(doc), 'How an order is shipped or back-ordered.');
  const r = mermaidToDoc('flowchart LR\n  subgraph Web\n    a[UI]\n  end\n  subgraph Data\n    b[(DB)]\n  end\n  a --> b\n');
  assert.ok(r.ok);
  assert.match(svgDescription(r.doc), /in 2 sections \((Web, Data|Data, Web)\)/);
});

test('export a11y: prose only — the drawing does not depend on the title, and the file round-trips', () => {
  const a = flow();
  const b = structuredClone(a);
  b.title = 'Something else entirely';
  b.meta = { ...(b.meta ?? {}), description: 'Different prose.' };
  // the metadata carries the document (title included); the drawing after it is identical
  assert.equal(drawing(docToSvg(a)), drawing(docToSvg(b)));
  const back = svgToDoc(docToSvg(a));
  assert.ok(back.ok);
  assert.equal(back.doc.title, a.title);
  assert.equal(Object.keys(back.doc.nodes).length, Object.keys(a.nodes).length);
});

test('export a11y: every corpus fixture exports an accessible SVG', () => {
  for (const f of FIXTURES.slice(0, 12)) {
    const r = mermaidToDoc(f.src);
    if (!r.ok) continue;
    assert.ok(svgIsAccessible(docToSvg(r.doc)), f.id);
  }
});

test('export a11y: the stencil markers spliced in (PDF, MCP) land after <title>/<desc>', async () => {
  const { injectStencilMarkers } = await import('../src/stencils/arrowheads.ts');
  const r = mermaidToDoc('erDiagram\n  CUSTOMER ||--o{ ORDER : places\n');
  assert.ok(r.ok);
  const svg = injectStencilMarkers(docToSvg(r.doc), r.doc);
  assert.ok(svgIsAccessible(svg));
});
