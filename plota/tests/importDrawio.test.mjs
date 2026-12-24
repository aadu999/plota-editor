import assert from 'node:assert/strict';
import test from 'node:test';
import { deflateRawSync } from 'node:zlib';

import {
  drawioTextToDiagram, drawioXmlToDiagram, extractDrawioXml, parseStyle, styleToKind,
} from '../src/io/importDrawio.ts';
import { docToDrawio } from '../src/io/exportDrawio.ts';
import { THEME } from '../src/engine/theme.ts';

// ─────────────────────────────────────────────── fixtures
/** What draw.io actually puts on the clipboard when you copy four cells. */
const MX_GRAPH_MODEL = `<mxGraphModel dx="1102" dy="758" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="850" pageHeight="1100" math="0" shadow="0">
  <root>
    <mxCell id="0" />
    <mxCell id="1" parent="0" />
    <mxCell id="start-1" value="Order received" style="rounded=1;whiteSpace=wrap;html=1;arcSize=50;fillColor=#d5e8d4;strokeColor=#82b366;fontColor=#1a1a1a;fontSize=14;" vertex="1" parent="1">
      <mxGeometry x="160" y="80" width="160" height="60" as="geometry" />
    </mxCell>
    <mxCell id="dec-1" value="&lt;b&gt;In stock?&lt;/b&gt;" style="rhombus;whiteSpace=wrap;html=1;fillColor=#fff2cc;strokeColor=#d6b656;" vertex="1" parent="1">
      <mxGeometry x="170" y="200" width="140" height="90" as="geometry" />
    </mxCell>
    <mxCell id="db-1" value="Inventory&lt;br&gt;&lt;span style=&quot;font-size:12px&quot;&gt;Postgres&lt;/span&gt;" style="shape=cylinder3;boundedLbl=1;backgroundOutline=1;size=13;whiteSpace=wrap;html=1;fillColor=#dae8fc;strokeColor=#6c8ebf;strokeWidth=2;" vertex="1" parent="1">
      <mxGeometry x="420" y="200" width="120" height="90" as="geometry" />
    </mxCell>
    <mxCell id="note-1" value="SLA 2h" style="shape=note;whiteSpace=wrap;html=1;size=14;dashed=1;fontColor=#7f5f00;verticalAlign=top;align=left;" vertex="1" parent="1">
      <mxGeometry x="600" y="80" width="120" height="70" as="geometry" />
    </mxCell>
    <mxCell id="e-1" value="always" style="edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;strokeColor=#456079;strokeWidth=2;endArrow=classic;exitX=0.5;exitY=1;entryX=0.5;entryY=0;" edge="1" parent="1" source="start-1" target="dec-1">
      <mxGeometry relative="1" as="geometry" />
    </mxCell>
    <mxCell id="e-2" value="yes" style="edgeStyle=none;html=1;dashed=1;endArrow=open;startArrow=diamond;fontSize=12;" edge="1" parent="1" source="dec-1" target="db-1">
      <mxGeometry relative="1" as="geometry">
        <Array as="points"><mxPoint x="360" y="245" /></Array>
      </mxGeometry>
    </mxCell>
  </root>
</mxGraphModel>`;

const MX_FILE_PLAIN = `<mxfile host="app.diagrams.net" modified="2026-05-04T10:22:01.000Z" agent="Mozilla/5.0" version="24.7.5" type="device">
  <diagram id="Rf2h9k" name="Page-1">${MX_GRAPH_MODEL}</diagram>
</mxfile>`;

const compressedMxFile = () => {
  const packed = deflateRawSync(Buffer.from(encodeURIComponent(MX_GRAPH_MODEL), 'utf8')).toString('base64');
  return `<mxfile host="app.diagrams.net" type="device"><diagram id="Rf2h9k" name="Page-1">${packed}</diagram></mxfile>`;
};

// ─────────────────────────────────────────────── tests
test('parses a bare mxGraphModel clipboard payload', () => {
  const r = drawioXmlToDiagram(MX_GRAPH_MODEL);
  assert.equal(r.ok, true);
  const d = r.diagram;

  // 4 vertices — the two structural cells (id 0/1) are not vertices
  assert.equal(Object.keys(d.nodes).length, 4);
  assert.equal(Object.keys(d.edges).length, 2);

  assert.equal(d.nodes['start-1'].kind, 'start');
  assert.equal(d.nodes['start-1'].text, 'Order received');
  assert.deepEqual(
    [d.nodes['start-1'].x, d.nodes['start-1'].y, d.nodes['start-1'].w, d.nodes['start-1'].h],
    [160, 80, 160, 60],
  );
  assert.equal(d.nodes['start-1'].style.fill, '#d5e8d4');
  assert.equal(d.nodes['start-1'].style.stroke, '#82b366');
  assert.equal(d.nodes['start-1'].style.fontSize, 14);

  // HTML in `value` is stripped into text/body
  assert.equal(d.nodes['dec-1'].kind, 'decision');
  assert.equal(d.nodes['dec-1'].text, 'In stock?');
  assert.equal(d.nodes['db-1'].kind, 'store');
  assert.equal(d.nodes['db-1'].text, 'Inventory');
  assert.equal(d.nodes['db-1'].body, 'Postgres');
  assert.equal(d.nodes['db-1'].style.strokeWidth, 2);

  assert.equal(d.nodes['note-1'].kind, 'note');
  assert.equal(d.nodes['note-1'].style.strokeStyle, 'dashed');
  assert.equal(d.nodes['note-1'].style.color, '#7f5f00');
  assert.equal(d.nodes['note-1'].style.align, 'left');
  assert.equal(d.nodes['note-1'].style.valign, 'top');
});

test('maps edge endpoints, ports, labels, arrows and waypoints', () => {
  const { diagram } = drawioXmlToDiagram(MX_GRAPH_MODEL);
  const e1 = diagram.edges['e-1'];
  assert.equal(e1.from.node, 'start-1');
  assert.equal(e1.to.node, 'dec-1');
  assert.equal(e1.from.port, 's');
  assert.equal(e1.to.port, 'n');
  assert.equal(e1.label, 'always');
  assert.equal(e1.routing, 'orthogonal');
  assert.equal(e1.style.stroke, '#456079');
  assert.equal(e1.style.end, 'arrow');

  const e2 = diagram.edges['e-2'];
  assert.equal(e2.routing, 'straight');
  assert.equal(e2.style.strokeStyle, 'dashed');
  assert.equal(e2.style.end, 'open');
  assert.equal(e2.style.start, 'diamond');
  assert.deepEqual(e2.waypoints, [{ x: 360, y: 245 }]);
});

test('unwraps an <mxfile> with uncompressed inner XML', async () => {
  assert.deepEqual(extractDrawioXml(MX_FILE_PLAIN).xml.startsWith('<mxGraphModel'), true);
  const r = await drawioTextToDiagram(MX_FILE_PLAIN);
  assert.equal(r.ok, true);
  assert.equal(Object.keys(r.diagram.nodes).length, 4);
});

test('inflates an <mxfile> with a deflate+base64+URI encoded diagram', async () => {
  const text = compressedMxFile();
  const found = extractDrawioXml(text);
  assert.ok(found.compressed, 'payload detected as compressed');
  const r = await drawioTextToDiagram(text);
  assert.equal(r.ok, true);
  assert.equal(Object.keys(r.diagram.nodes).length, 4);
  assert.equal(r.diagram.nodes['dec-1'].kind, 'decision');
});

test('reads <object> label wrappers and free-floating edges', () => {
  const xml = `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>
    <object label="Gateway &amp; router" tooltip="edge device" id="obj-1">
      <mxCell style="shape=mxgraph.networks.router;html=1;" vertex="1" parent="1">
        <mxGeometry x="10" y="20" width="80" height="80" as="geometry"/>
      </mxCell>
    </object>
    <mxCell id="free" style="edgeStyle=orthogonalEdgeStyle;" edge="1" parent="1">
      <mxGeometry relative="1" as="geometry">
        <mxPoint x="10" y="10" as="sourcePoint"/><mxPoint x="200" y="120" as="targetPoint"/>
      </mxGeometry>
    </mxCell></root></mxGraphModel>`;
  const { diagram } = drawioXmlToDiagram(xml);
  assert.equal(diagram.nodes['obj-1'].kind, 'netRouter');
  assert.equal(diagram.nodes['obj-1'].text, 'Gateway & router');
  assert.deepEqual(diagram.edges.free.from.point, { x: 10, y: 10 });
  assert.deepEqual(diagram.edges.free.to.point, { x: 200, y: 120 });
});

test('style vocabulary maps onto our shape kinds', () => {
  const kind = (style) => styleToKind(parseStyle(style));
  assert.equal(kind('rounded=1;whiteSpace=wrap;arcSize=12'), 'process');
  assert.equal(kind('rounded=0;whiteSpace=wrap'), 'rect');
  assert.equal(kind('ellipse;whiteSpace=wrap'), 'ellipse');
  assert.equal(kind('ellipse;shape=cloud'), 'cloud');
  assert.equal(kind('rhombus'), 'decision');
  assert.equal(kind('triangle;direction=north'), 'triangle');
  assert.equal(kind('shape=hexagon;perimeter=hexagonPerimeter2'), 'gate');
  assert.equal(kind('shape=cylinder3;boundedLbl=1'), 'store');
  assert.equal(kind('shape=datastore'), 'bpmnDataStore');
  assert.equal(kind('shape=parallelogram;fixedSize=1'), 'data');
  assert.equal(kind('shape=document'), 'document');
  assert.equal(kind('shape=note;size=14'), 'note');
  assert.equal(kind('shape=step;perimeter=stepPerimeter'), 'gate');
  assert.equal(kind('shape=card'), 'card');
  assert.equal(kind('shape=umlActor;verticalLabelPosition=bottom'), 'person');
  assert.equal(kind('shape=actor'), 'person');
  assert.equal(kind('shape=folder;tabWidth=80'), 'umlPackage');
  assert.equal(kind('swimlane;startSize=40;horizontal=0'), 'lane');
  assert.equal(kind('swimlane;childLayout=stackLayout'), 'umlClass');
  assert.equal(kind('shape=process;rounded=1;arcSize=50'), 'queue');
  assert.equal(kind('shape=mxgraph.bpmn.shape;outline=standard;symbol=general'), 'bpmnStart');
  assert.equal(kind('shape=mxgraph.bpmn.shape;outline=end;symbol=general'), 'bpmnEnd');
  assert.equal(kind('shape=mxgraph.bpmn.shape;symbol=exclusiveGw'), 'bpmnGatewayExclusive');
  assert.equal(kind('shape=mxgraph.networks.firewall;html=1'), 'netFirewall');
  assert.equal(kind('shape=mxgraph.networks.unheard_of;html=1'), 'netServer');
  assert.equal(kind('text;html=1;strokeColor=none'), 'text');
  assert.equal(kind('shape=module;jettyWidth=14'), 'component');
  assert.equal(kind('shape=umlFrame'), 'fragment');
  assert.equal(kind('anything=we=do=not=know'), 'rect');
});

test('round-trips our own draw.io export', () => {
  const doc = {
    id: 'rt', version: 1, title: 'Round trip', width: 900, height: 600,
    nodes: {
      a: { id: 'a', kind: 'process', x: 40, y: 40, w: 180, h: 70, text: 'Ingest', layer: 'base' },
      b: { id: 'b', kind: 'decision', x: 300, y: 30, w: 160, h: 90, text: 'Valid?', layer: 'base' },
      c: { id: 'c', kind: 'store', x: 560, y: 40, w: 150, h: 80, text: 'Warehouse', layer: 'base' },
      d: { id: 'd', kind: 'ellipse', x: 300, y: 220, w: 140, h: 80, text: 'Reject', layer: 'base' },
      e: { id: 'e', kind: 'gate', x: 60, y: 240, w: 160, h: 70, text: 'Merge', layer: 'base' },
      f: { id: 'f', kind: 'netFirewall', x: 560, y: 240, w: 90, h: 90, text: 'Edge FW', layer: 'base' },
    },
    edges: {
      e1: { id: 'e1', from: { node: 'a', port: 'e' }, to: { node: 'b', port: 'w' }, routing: 'orthogonal', label: 'raw' },
      e2: { id: 'e2', from: { node: 'b', port: 'e' }, to: { node: 'c', port: 'w' }, routing: 'orthogonal', label: 'ok' },
      e3: { id: 'e3', from: { node: 'b', port: 's' }, to: { node: 'd', port: 'n' }, routing: 'straight' },
    },
    order: ['a', 'b', 'c', 'd', 'e', 'f'],
    layers: [{ id: 'base', name: 'Base', visible: true, locked: false }],
    theme: THEME,
  };

  const xml = docToDrawio(doc);
  const r = drawioXmlToDiagram(xml);
  assert.equal(r.ok, true);
  const back = r.diagram;

  assert.equal(Object.keys(back.nodes).length, 6);
  assert.equal(Object.keys(back.edges).length, 3);
  for (const id of doc.order) {
    assert.equal(back.nodes[id].kind, doc.nodes[id].kind, `kind survived for ${id}`);
    assert.equal(back.nodes[id].text, doc.nodes[id].text, `text survived for ${id}`);
    assert.equal(back.nodes[id].x, doc.nodes[id].x);
    assert.equal(back.nodes[id].w, doc.nodes[id].w);
  }
  for (const id of ['e1', 'e2', 'e3']) {
    assert.equal(back.edges[id].from.node, doc.edges[id].from.node);
    assert.equal(back.edges[id].to.node, doc.edges[id].to.node);
    assert.equal(back.edges[id].from.port, doc.edges[id].from.port);
    assert.equal(back.edges[id].to.port, doc.edges[id].to.port);
    assert.equal(back.edges[id].routing, doc.edges[id].routing);
  }
  assert.equal(back.edges.e1.label, 'raw');
});

test('rejects payloads that are not draw.io', async () => {
  assert.equal(extractDrawioXml('hello world'), null);
  assert.equal(drawioXmlToDiagram('<svg></svg>').ok, false);
  assert.equal((await drawioTextToDiagram('flowchart LR\nA-->B')).ok, false);
  const broken = '<mxfile><diagram id="x" name="p">!!!not-base64!!!</diagram></mxfile>';
  assert.equal((await drawioTextToDiagram(broken)).ok, false);
});

test('promotes child geometry inside a swimlane to absolute coordinates', () => {
  const xml = `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>
    <mxCell id="pool" value="Fulfilment" style="swimlane;html=1;startSize=30;horizontal=0;" vertex="1" parent="1">
      <mxGeometry x="200" y="100" width="600" height="240" as="geometry"/></mxCell>
    <mxCell id="task" value="Pick items" style="rounded=1;whiteSpace=wrap;html=1;arcSize=12;" vertex="1" parent="pool">
      <mxGeometry x="60" y="40" width="160" height="60" as="geometry"/></mxCell>
  </root></mxGraphModel>`;
  const { diagram } = drawioXmlToDiagram(xml);
  assert.equal(diagram.nodes.pool.kind, 'lane');
  assert.equal(diagram.nodes.task.parent, 'pool');
  assert.equal(diagram.nodes.task.x, 260);
  assert.equal(diagram.nodes.task.y, 140);
});

test('reads an mxlibrary whose entries carry plain uncompressed XML', () => {
  const entry = '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>'
    + '<mxCell id="a" value="Stencil" style="rounded=1;" vertex="1" parent="1">'
    + '<mxGeometry x="0" y="0" width="120" height="60" as="geometry"/></mxCell></root></mxGraphModel>';
  const payload = '<mxlibrary>' + JSON.stringify([{ xml: entry }]) + '</mxlibrary>';
  const found = extractDrawioXml(payload);
  assert.ok(found && 'xml' in found, 'library should yield plain xml');
  assert.ok(!found.xml.includes('\\"'), 'must not return the JSON-escaped copy');
  const r = drawioXmlToDiagram(found.xml);
  assert.equal(r.ok, true);
  assert.equal(Object.keys(r.diagram.nodes).length, 1);
  assert.equal(Object.values(r.diagram.nodes)[0].text, 'Stencil');
});
