import assert from 'node:assert/strict';
import test from 'node:test';

import { clipboardDiagramPayload } from '../src/ui/clipboardDiagram.ts';
import { importClipboardDiagram } from '../src/io/importClipboard.ts';
import { importedToDoc } from '../src/io/importedDiagram.ts';
import { mergeDiagramContent } from '../src/io/mergeDiagramContent.ts';
import { THEME } from '../src/engine/theme.ts';

const MX = `<mxGraphModel dx="800" dy="600" pageWidth="850" pageHeight="1100"><root>
  <mxCell id="0"/><mxCell id="1" parent="0"/>
  <mxCell id="A" value="Collector" style="rounded=1;whiteSpace=wrap;html=1;arcSize=12;fillColor=#EAF2F9;" vertex="1" parent="1">
    <mxGeometry x="40" y="40" width="180" height="70" as="geometry"/></mxCell>
  <mxCell id="B" value="Broker" style="shape=cylinder3;whiteSpace=wrap;html=1;" vertex="1" parent="1">
    <mxGeometry x="320" y="40" width="140" height="90" as="geometry"/></mxCell>
  <mxCell id="AB" value="MQTT" style="edgeStyle=orthogonalEdgeStyle;endArrow=classic;" edge="1" parent="1" source="A" target="B">
    <mxGeometry relative="1" as="geometry"/></mxCell>
</root></mxGraphModel>`;

const LUCID_HTML = `<meta charset="utf-8"><div data-lucid-content="${encodeURIComponent(JSON.stringify({
  Blocks: {
    p1: { Class: 'ProcessBlock', BoundingBox: { x: 0, y: 0, w: 160, h: 80 }, Properties: { Text: 'Plan' } },
    p2: { Class: 'TerminatorBlock', BoundingBox: { x: 240, y: 0, w: 160, h: 80 }, Properties: { Text: 'Ship' } },
  },
  Lines: { e1: { Endpoint1: { Block: 'p1' }, Endpoint2: { Block: 'p2' }, Properties: { Text: 'then' } } },
})).replace(/"/g, '&quot;')}"></div>`;

const existingDoc = () => ({
  id: 'cur', version: 1, title: 'Current page', width: 1280, height: 800,
  nodes: { keep: { id: 'keep', kind: 'process', x: 500, y: 500, w: 160, h: 70, text: 'Existing', layer: 'base' } },
  edges: {},
  order: ['keep'],
  layers: [{ id: 'base', name: 'Base', visible: true, locked: false }],
  theme: THEME,
});

test('sniffs every supported clipboard flavour', () => {
  assert.equal(clipboardDiagramPayload(MX, '').kind, 'drawio');
  assert.equal(clipboardDiagramPayload('', `<mxfile><diagram>x</diagram></mxfile>`).kind, 'drawio');
  assert.equal(clipboardDiagramPayload('', LUCID_HTML).kind, 'lucid');
  assert.equal(clipboardDiagramPayload('', '<svg xmlns="http://www.w3.org/2000/svg"></svg>').kind, 'svg');
  assert.equal(clipboardDiagramPayload('@startuml\nA --> B\n@enduml', '').kind, 'plantuml');
  assert.equal(clipboardDiagramPayload('flowchart LR\nA --> B', '').kind, 'mermaid');
  assert.equal(clipboardDiagramPayload('{"id":"x"}', '').kind, 'json');
  assert.equal(clipboardDiagramPayload('just some prose', ''), null);
});

test('importClipboardDiagram routes draw.io, Lucid and PlantUML', async () => {
  const drawio = await importClipboardDiagram(MX, '');
  assert.equal(drawio.ok, true);
  assert.equal(drawio.source, 'drawio');
  assert.equal(drawio.label, 'draw.io');
  assert.equal(Object.keys(drawio.diagram.nodes).length, 2);

  const lucid = await importClipboardDiagram('Plan Ship', LUCID_HTML);
  assert.equal(lucid.source, 'lucid');
  assert.equal(Object.keys(lucid.diagram.nodes).length, 2);
  assert.equal(lucid.diagram.nodes.p2.kind, 'start');

  const puml = await importClipboardDiagram('@startuml\nclass Order\nclass Invoice\nOrder --> Invoice : bills\n@enduml', '');
  assert.equal(puml.source, 'plantuml');
  assert.equal(puml.diagram.nodes.Order.kind, 'umlClass');
  assert.equal(Object.values(puml.diagram.edges)[0].label, 'bills');

  const nothing = await importClipboardDiagram('', '');
  assert.equal(nothing.ok, false);
});

test('foreign SVG lands as one image node with a data URL', async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><title>Visio drawing</title><rect x="1" y="1" width="80" height="40"/></svg>';
  const r = await importClipboardDiagram('', svg);
  assert.equal(r.source, 'svg-image');
  const node = Object.values(r.diagram.nodes)[0];
  assert.equal(node.kind, 'image');
  assert.match(node.image.src, /^data:image\/svg\+xml;base64,/);
  assert.equal(node.w, 400);
  assert.ok(r.warnings.length);
});

test('our own SVG export round-trips to the semantic model, not an image', async () => {
  // exactly what `docToSvg` writes: the document JSON inside <metadata id="plota-doc">
  const doc = existingDoc();
  doc.nodes.extra = { id: 'extra', kind: 'decision', x: 40, y: 40, w: 140, h: 90, text: 'Branch?', layer: 'base' };
  doc.order.push('extra');
  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 800" width="1280" height="800" role="img" aria-label="Current page">
<metadata id="legacy-doc" data-format="legacy-diagrammer/1"><![CDATA[${JSON.stringify(doc)}]]></metadata>
<g><g data-node-id="keep" data-kind="process"><rect x="500" y="500" width="160" height="70"/><text>Existing</text></g></g>
</svg>`;
  const r = await importClipboardDiagram(svg, '');
  assert.equal(r.source, 'svg');
  assert.equal(r.diagram.nodes.extra.kind, 'decision');
  assert.equal(r.diagram.nodes.keep.text, 'Existing');
});

test('a paste merges into the current page and reports the new selection', async () => {
  const target = existingDoc();
  const r = await importClipboardDiagram(MX, '');
  const added = mergeDiagramContent(target, importedToDoc(r.diagram), { x: 640, y: 400 });

  // existing content survives untouched
  assert.equal(target.title, 'Current page');
  assert.deepEqual(target.nodes.keep, existingDoc().nodes.keep);

  assert.equal(added.nodes.length, 2);
  assert.equal(added.edges.length, 1);
  assert.equal(Object.keys(target.nodes).length, 3);
  // ids are re-issued so a repeated paste never collides
  assert.ok(added.nodes.every((id) => id.startsWith('paste_') && id !== 'A' && id !== 'B'));
  const edge = target.edges[added.edges[0]];
  assert.ok(added.nodes.includes(edge.from.node));
  assert.ok(added.nodes.includes(edge.to.node));
  assert.equal(edge.label, 'MQTT');

  // pasted content is placed near the requested point, clear of what is there
  const pasted = added.nodes.map((id) => target.nodes[id]);
  assert.ok(pasted.every((n) => Math.abs(n.x - 640) < 700 && Math.abs(n.y - 400) < 700));
  for (const n of pasted) {
    const overlapsExisting = n.x < 660 && n.x + n.w > 500 && n.y < 570 && n.y + n.h > 500;
    assert.equal(overlapsExisting, false, 'pasted shapes do not sit on top of existing ones');
  }

  // a second paste of the same payload cascades rather than stacking
  const again = mergeDiagramContent(target, importedToDoc(r.diagram), { x: 640, y: 400 });
  assert.notEqual(target.nodes[again.nodes[0]].x, target.nodes[added.nodes[0]].x);
  assert.equal(Object.keys(target.nodes).length, 5);
});

test('kinds and colours survive the whole clipboard → merge pipeline', async () => {
  const target = existingDoc();
  const r = await importClipboardDiagram(MX, '');
  const added = mergeDiagramContent(target, importedToDoc(r.diagram), { x: 300, y: 300 });
  const kinds = added.nodes.map((id) => target.nodes[id].kind);
  assert.deepEqual(kinds, ['process', 'store']);
  assert.equal(target.nodes[added.nodes[0]].style.fill, '#EAF2F9');
  assert.equal(target.nodes[added.nodes[0]].text, 'Collector');
});
