import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc } from '../src/engine/store.ts';
import { diagramFileToJson, jsonToDiagramFile } from '../src/io/serialize.ts';
import { docToSvg } from '../src/io/exportSvg.ts';
import { isSafeImageUri, normalizeNodeImage } from '../src/io/normalizeNodeImage.ts';

const SAMPLE_SVG_URI = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" fill="#FF9900"/></svg>',
);

test('Saved figures preserve inline data:image/svg+xml and asset: icons across normalizeDoc and docToSvg', () => {
  const doc = emptyDoc('Icon Roundtrip');
  doc.canvasBackground = 'dots';
  doc.edgesOnTop = false;
  doc.flow = 'packets';
  doc.flowMode = 'sequential';
  doc.exportOptions = { ...doc.exportOptions, edgeJumps: true };
  doc.meta = {
    assets: {
      a_icon1: { src: SAMPLE_SVG_URI, w: 24, h: 24, name: 'Lambda', mime: 'image/svg+xml' },
    },
  };
  doc.nodes = {
    n1: {
      id: 'n1', kind: 'icon', x: 40, y: 40, w: 92, h: 92, text: 'Lambda',
      styleKey: 'icon', layer: 'base',
      image: { src: 'asset:a_icon1', assetId: 'a_icon1', fit: 'contain', alt: 'Lambda', naturalW: 24, naturalH: 24 },
    },
    n2: {
      id: 'n2', kind: 'cloudTile', x: 200, y: 40, w: 92, h: 92, text: 'S3',
      styleKey: 'cloudTile', layer: 'base',
      image: { src: SAMPLE_SVG_URI, fit: 'contain', alt: 'S3', naturalW: 24, naturalH: 24 },
    },
  };
  doc.order = ['n1', 'n2'];

  const json = diagramFileToJson({
    id: 'file_test', version: 2, title: 'Icon Roundtrip', activePageId: 'p1',
    pages: [{ id: 'p1', name: 'Page 1', doc }],
  });
  const parsed = jsonToDiagramFile(json);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  const reopened = parsed.file.pages[0].doc;
  assert.equal(reopened.nodes.n1.image?.src, 'asset:a_icon1');
  assert.equal(reopened.nodes.n2.image?.src, SAMPLE_SVG_URI);
  assert.equal(reopened.edgesOnTop, false);
  assert.equal(reopened.canvasBackground, 'dots');
  assert.equal(reopened.flow, 'packets');
  assert.equal(reopened.flowMode, 'sequential');
  assert.equal(reopened.exportOptions?.edgeJumps, true);

  const svg = docToSvg(reopened);
  const imageTags = svg.match(/<image\b/g) ?? [];
  assert.equal(imageTags.length, 2, 'Both asset: and inline SVG icons must render in SVG export');
});

test('Named-style gradient fills emit gradient defs in docToSvg', () => {
  const doc = emptyDoc('Named Gradient');
  doc.theme.node.hero = {
    fill: '#0F4C81',
    fillGradient: { kind: 'linear', angle: 90, stops: [{ offset: 0, color: '#0F4C81' }, { offset: 1, color: '#5EDCF5' }] },
  };
  doc.nodes = {
    n1: { id: 'n1', kind: 'process', x: 20, y: 20, w: 120, h: 60, text: 'Hero', styleKey: 'hero', layer: 'base' },
  };
  doc.order = ['n1'];
  const svg = docToSvg(doc);
  assert.match(svg, /<linearGradient\b/);
});

test('isSafeImageUri rejects unsafe SVG vectors and javascript: URIs', () => {
  assert.equal(isSafeImageUri('javascript:alert(1)'), false);
  assert.equal(normalizeNodeImage({ src: 'data:image/svg+xml;utf8,<svg><script>alert(1)</script></svg>' }), undefined);
  assert.equal(normalizeNodeImage({ src: 'data:image/svg+xml;utf8,<svg onload="alert(1)"></svg>' }), undefined);
  assert.equal(normalizeNodeImage({ src: 'data:image/svg+xml;utf8,<svg><foreignObject/></svg>' }), undefined);
});

test('importDiagramFileText preserves title and notes for single-page MCP Plota JSON', async () => {
  const { emptyDoc } = await import('../src/engine/store.ts');
  const { docToJson } = await import('../src/io/serialize.ts');
  const { importDiagramFileText } = await import('../src/io/importFile.ts');

  const doc = emptyDoc('MCP Architecture');
  doc.nodes = {
    n1: { id: 'n1', kind: 'process', x: 40, y: 40, w: 140, h: 64, text: 'API Gateway', layer: 'base' },
  };
  doc.order = ['n1'];
  doc.notes = [
    { id: 'note_1', anchor: { type: 'node', id: 'n1' }, kind: 'security', title: 'Auth', body: 'JWT required', badge: 'JWT' },
  ];

  const json = docToJson(doc, 1);
  const res = await importDiagramFileText('unrelated-filename.json', json);
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.doc?.title, 'MCP Architecture');
  assert.equal(res.doc?.notes?.length, 1);
  assert.equal(res.doc?.notes?.[0].title, 'Auth');
  assert.equal(res.file?.title, 'MCP Architecture');
});

test('multi-page navigation preserves per-page undo history and viewport', async () => {
  const { useEditor } = await import('../src/engine/store.ts');
  const st = useEditor.getState();
  st.newDocument('Page 1');
  const p1Id = useEditor.getState().activePageId;
  st.addNode('process', { x: 100, y: 100 }, 'Alpha');
  st.zoomTo(1.5);
  assert.equal(useEditor.getState().past.length, 1);

  st.addPage('Page 2');
  const p2Id = useEditor.getState().activePageId;
  assert.notEqual(p1Id, p2Id);
  assert.equal(useEditor.getState().past.length, 0);
  st.addNode('decision', { x: 200, y: 200 }, 'Beta');
  assert.equal(useEditor.getState().past.length, 1);

  // Switching back to Page 1 restores Page 1's undo stack and zoom
  st.switchPage(p1Id);
  assert.equal(useEditor.getState().past.length, 1);
  assert.equal(Math.round(useEditor.getState().view.zoom * 10), 15);
  st.undo();
  assert.equal(Object.keys(useEditor.getState().doc.nodes).length, 0);

  // Switching back to Page 2 keeps Page 2's node and undo stack intact
  st.switchPage(p2Id);
  assert.equal(Object.keys(useEditor.getState().doc.nodes).length, 1);
  assert.equal(useEditor.getState().past.length, 1);
});

test('docToMermaid preserves direction, nested subgraphs, and arrowheads', async () => {
  const { emptyDoc } = await import('../src/engine/store.ts');
  const { docToMermaid } = await import('../src/io/mermaid.ts');
  const doc = emptyDoc('Subgraph Export');
  doc.meta = { direction: 'LR' };
  doc.nodes = {
    g1: { id: 'g1', kind: 'group', x: 20, y: 20, w: 300, h: 200, text: 'VPC', layer: 'base' },
    a: { id: 'a', kind: 'process', x: 40, y: 60, w: 120, h: 56, text: 'API', parent: 'g1', layer: 'base' },
    b: { id: 'b', kind: 'database', x: 400, y: 60, w: 120, h: 56, text: 'DB', layer: 'base' },
  };
  doc.order = ['g1', 'a', 'b'];
  doc.edges = {
    e1: { id: 'e1', from: { node: 'a' }, to: { node: 'b' }, routing: 'orthogonal', style: { start: 'arrow', end: 'arrow' }, layer: 'base' },
  };
  const mmd = docToMermaid(doc);
  assert.match(mmd, /^flowchart LR/m);
  assert.match(mmd, /subgraph g1\["VPC"\]/);
  assert.match(mmd, /a\["API"\]/);
  assert.match(mmd, /a <--> b/);
});
