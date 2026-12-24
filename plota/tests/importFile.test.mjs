/**
 * The Import button must read everything the paste path reads.
 *
 * Detection is by *content*, so each format is also checked under a wrong or
 * missing extension (a `.txt` holding mxGraph XML is the canonical case), and
 * every failure has to name the format it recognised.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { deflateRawSync } from 'node:zlib';
import { importDiagramFileText, isImageImportFile, IMPORT_ACCEPT } from '../src/io/importFile.ts';
import { docToDrawio } from '../src/io/exportDrawio.ts';
import { docToJson, diagramFileToJson } from '../src/io/serialize.ts';
import { THEME } from '../src/engine/theme.ts';
import { DEFAULT_EXPORT } from '../src/engine/types.ts';

// ─────────────────────────────────────────────── fixtures
const MX = `<mxGraphModel dx="900" dy="600" grid="1" pageWidth="850" pageHeight="1100">
  <root>
    <mxCell id="0" /><mxCell id="1" parent="0" />
    <mxCell id="n1" value="Order received" style="rounded=1;whiteSpace=wrap;html=1;arcSize=50;" vertex="1" parent="1">
      <mxGeometry x="160" y="80" width="160" height="60" as="geometry" />
    </mxCell>
    <mxCell id="n2" value="Ship it" style="rounded=1;whiteSpace=wrap;html=1;" vertex="1" parent="1">
      <mxGeometry x="160" y="240" width="160" height="60" as="geometry" />
    </mxCell>
    <mxCell id="e1" value="then" style="edgeStyle=orthogonalEdgeStyle;html=1;" edge="1" parent="1" source="n1" target="n2">
      <mxGeometry relative="1" as="geometry" />
    </mxCell>
  </root>
</mxGraphModel>`;

const MXFILE_PLAIN = `<mxfile host="app.diagrams.net" type="device"><diagram id="a" name="Page-1">${MX}</diagram></mxfile>`;
const MXFILE_PACKED = (() => {
  const packed = deflateRawSync(Buffer.from(encodeURIComponent(MX), 'utf8')).toString('base64');
  return `<mxfile host="app.diagrams.net" type="device"><diagram id="a" name="Page-1">${packed}</diagram></mxfile>`;
})();
const MXLIBRARY = `<mxlibrary>${JSON.stringify([
  { xml: Buffer.from(deflateRawSync(Buffer.from(encodeURIComponent(MX), 'utf8'))).toString('base64'), w: 160, h: 60, title: 'Order' },
])}</mxlibrary>`;

const LUCID_DOC = {
  Version: 3, Title: 'Order flow',
  Blocks: {
    'b~1': { Class: 'ProcessBlock', BoundingBox: { x: 120, y: 80, w: 200, h: 90 }, Properties: { Text: 'Receive order' } },
    'b~2': { Class: 'DecisionBlock', BoundingBox: { x: 140, y: 240, w: 160, h: 120 }, Properties: { Text: 'Payment ok?' } },
  },
  Lines: { 'l~1': { Endpoint1: { Block: 'b~1' }, Endpoint2: { Block: 'b~2' }, Properties: { Text: 'submitted' } } },
};
const LUCID_HTML =
  `<!doctype html><meta charset="utf-8">` +
  `<div data-lucid-type="application/vnd.lucid.chart+json" ` +
  `data-lucid-content="${encodeURIComponent(JSON.stringify(LUCID_DOC)).replace(/"/g, '&quot;')}"></div>`;

const MERMAID = 'flowchart LR\n  A[Start] --> B[Middle]\n  B --> C[Done]';
const PLANTUML = '@startuml\n(*) --> "Collect"\n"Collect" --> "Verify"\n@enduml';

const doc = () => ({
  id: 'd1', version: 1, title: 'Round trip', banner: true, width: 900, height: 600,
  nodes: {
    a: { id: 'a', kind: 'process', x: 100, y: 200, w: 160, h: 70, text: 'Alpha', layer: 'base' },
    b: { id: 'b', kind: 'process', x: 520, y: 330, w: 160, h: 70, text: 'Beta', layer: 'base' },
  },
  edges: { e1: { id: 'e1', from: { node: 'a' }, to: { node: 'b' }, routing: 'orthogonal' } },
  order: ['a', 'b'],
  layers: [{ id: 'base', name: 'Base', visible: true, locked: false }],
  theme: THEME,
  exportOptions: { ...DEFAULT_EXPORT },
});

const shapes = (r) => Object.keys(r.diagram.nodes).length;
const links = (r) => Object.keys(r.diagram.edges).length;

// ─────────────────────────────────────────────── format matrix
const CASES = [
  ['plain mxGraphModel .drawio', 'flow.drawio', MX, 'drawio', 2, 1],
  ['mxfile .drawio', 'flow.drawio', MXFILE_PLAIN, 'drawio', 2, 1],
  ['compressed mxfile .xml', 'flow.xml', MXFILE_PACKED, 'drawio', 2, 1],
  ['mxlibrary .xml', 'lib.xml', MXLIBRARY, 'drawio', 2, 1],
  ['mxGraph XML under a .txt name', 'notes.txt', MX, 'drawio', 2, 1],
  ['Lucidchart .html export', 'lucid.html', LUCID_HTML, 'lucid', 2, 1],
  ['Mermaid .mmd', 'chart.mmd', MERMAID, 'mermaid', 3, 2],
  ['Mermaid in a .txt', 'chart.txt', MERMAID, 'mermaid', 3, 2],
  ['fenced Mermaid', 'chart.md', '```mermaid\n' + MERMAID + '\n```', 'mermaid', 3, 2],
  ['PlantUML .puml', 'flow.puml', PLANTUML, 'plantuml', 2, 2],
  ['PlantUML under .txt', 'flow.txt', PLANTUML, 'plantuml', 2, 2],
];

for (const [label, name, text, source, nodes, edges] of CASES) {
  test(`imports ${label}`, async () => {
    const r = await importDiagramFileText(name, text);
    assert.equal(r.ok, true, r.ok ? '' : r.error);
    assert.equal(r.source, source);
    assert.equal(shapes(r), nodes, `${label}: node count`);
    assert.ok(links(r) >= Math.min(1, edges), `${label}: at least one connector`);
  });
}

test('imports our own single-page JSON as a full document', async () => {
  const r = await importDiagramFileText('page.json', docToJson(doc()));
  assert.equal(r.ok, true, r.ok ? '' : r.error);
  // a bare single-page Doc now takes the same whole-document path as the
  // multi-page envelope (so title/notes/titleBar/meta survive), wrapped as a
  // one-page file
  assert.equal(r.source, 'diagram-file');
  assert.equal(r.file.pages.length, 1);
  assert.ok(r.doc, 'a whole Doc is offered for the replace flow');
  assert.equal(r.doc.title, 'Round trip');
  assert.equal(shapes(r), 2);
});

test('imports a multi-page .diagram.json as a whole file', async () => {
  const file = {
    id: 'f1', version: 2, title: 'Two pager', activePageId: 'p1',
    pages: [
      { id: 'p1', name: 'One', doc: { ...doc(), id: 'p1' } },
      { id: 'p2', name: 'Two', doc: { ...doc(), id: 'p2', title: 'Second' } },
    ],
  };
  const r = await importDiagramFileText('book.json', diagramFileToJson(file));
  assert.equal(r.ok, true, r.ok ? '' : r.error);
  assert.equal(r.source, 'diagram-file');
  assert.equal(r.file.pages.length, 2);
  assert.equal(shapes(r), 2, 'the active page is what a merge would land');
});

/** What `docToSvg` writes: the artwork plus the document in a <metadata> block.
 *  Built by hand here because the SVG renderer is browser-only — the Playwright
 *  pass exports a real one and re-imports it. */
const roundTripSvg = (d) =>
  '<?xml version="1.0" encoding="UTF-8"?>\n' +
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${d.width} ${d.height}" width="${d.width}" height="${d.height}">` +
  `<metadata id="legacy-doc" data-format="legacy-diagrammer/1"><![CDATA[${docToJson(d, 0)}]]></metadata>` +
  '<g/></svg>';

test('imports our own SVG export as real shapes, not a picture', async () => {
  const r = await importDiagramFileText('figure.svg', roundTripSvg(doc()));
  assert.equal(r.ok, true, r.ok ? '' : r.error);
  assert.equal(r.source, 'svg');
  assert.equal(shapes(r), 2);
  assert.equal(r.doc.nodes.a.text, 'Alpha');
});

test('imports a foreign SVG as a single image node', async () => {
  const foreign = '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200"><circle cx="50" cy="50" r="40"/></svg>';
  const r = await importDiagramFileText('logo.svg', foreign);
  assert.equal(r.ok, true, r.ok ? '' : r.error);
  assert.equal(r.source, 'svg-image');
  assert.equal(shapes(r), 1);
  const node = Object.values(r.diagram.nodes)[0];
  assert.equal(node.kind, 'image');
  assert.match(node.image.src, /^data:image\/svg\+xml;base64,/);
  assert.ok(r.warnings.length);
});

test('a draw.io export of ours re-imports through the file path', async () => {
  const r = await importDiagramFileText('ours.drawio', docToDrawio(doc()));
  assert.equal(r.ok, true, r.ok ? '' : r.error);
  assert.equal(r.source, 'drawio');
  assert.ok(shapes(r) >= 2);
});

// ─────────────────────────────────────────────── failures are specific
test('an empty file says so', async () => {
  const r = await importDiagramFileText('empty.drawio', '   \n');
  assert.equal(r.ok, false);
  assert.match(r.error, /empty/i);
});

test('draw.io XML with no cells names draw.io', async () => {
  const r = await importDiagramFileText('broken.drawio', '<mxGraphModel><root></root></mxGraphModel>');
  assert.equal(r.ok, false);
  assert.match(r.error, /draw\.io XML but no cells were found/);
});

test('a Lucid HTML export with no payload names Lucidchart', async () => {
  const r = await importDiagramFileText('lucid.html', '<!doctype html><html><body>lucid.app export failed</body></html>');
  assert.equal(r.ok, false);
  assert.match(r.error, /Lucidchart/);
});

test('non-mx XML explains what a draw.io file must contain', async () => {
  const r = await importDiagramFileText('data.xml', '<?xml version="1.0"?><catalog><item/></catalog>');
  assert.equal(r.ok, false);
  assert.match(r.error, /mxGraphModel/);
});

test('broken JSON names JSON', async () => {
  const r = await importDiagramFileText('doc.json', '{ "nodes": ');
  assert.equal(r.ok, false);
  assert.match(r.error, /JSON/);
});

test('prose is refused with the list of formats tried', async () => {
  const r = await importDiagramFileText('notes.txt', 'Just some meeting notes, nothing to see.');
  assert.equal(r.ok, false);
  assert.match(r.error, /draw\.io, Lucidchart, SVG, Mermaid, Terraform, Docker Compose, SQL DDL, Markdown outlines, PlantUML and Plota JSON/);
});

// ─────────────────────────────────────────────── plumbing
test('bitmaps are recognised as images, SVG is not', () => {
  assert.equal(isImageImportFile('shot.png', 'image/png'), true);
  assert.equal(isImageImportFile('shot.JPEG', ''), true);
  assert.equal(isImageImportFile('photo', 'image/webp'), true);
  assert.equal(isImageImportFile('figure.svg', 'image/svg+xml'), false);
  assert.equal(isImageImportFile('flow.drawio', ''), false);
});

test('the accept list covers every supported extension', () => {
  for (const ext of ['.json', '.svg', '.drawio', '.xml', '.mmd', '.mermaid', '.puml', '.plantuml', '.txt', '.html', '.png', '.jpg', '.webp']) {
    assert.ok(IMPORT_ACCEPT.includes(ext), `${ext} is offered by the file chooser`);
  }
});
