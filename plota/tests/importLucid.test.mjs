import assert from 'node:assert/strict';
import test from 'node:test';

import { findLucidPayload, looksLikeLucid, lucidHtmlToDiagram, lucidPayloadToDiagram } from '../src/io/importLucid.ts';

// ─────────────────────────────────────────────── fixtures
/** The structured document Lucid hides in its clipboard HTML. */
const LUCID_DOC = {
  Version: 3,
  Title: 'Order flow',
  Blocks: {
    'b~1': {
      Class: 'ProcessBlock',
      BoundingBox: { x: 120, y: 80, w: 200, h: 90 },
      Properties: { Text: '<span>Receive order</span>', FillColor: '#DDEBF7', LineColor: '#2F5597', TextColor: '#0B1F3A', FontSize: 14 },
    },
    'b~2': {
      Class: 'DecisionBlock',
      BoundingBox: { x: 140, y: 240, w: 160, h: 120 },
      Properties: { Text: 'Payment ok?' },
    },
    'b~3': {
      Class: 'DatabaseBlock',
      BoundingBox: { x: 460, y: 250, w: 140, h: 100 },
      Text: 'Ledger',
    },
    'b~4': {
      Class: 'SomeBrandNewLucidShape',
      BoundingBox: { x: 460, y: 80, w: 180, h: 80 },
      Properties: { Text: 'Fraud check' },
    },
  },
  Lines: {
    'l~1': {
      Endpoint1: { Block: 'b~1', Position: { x: 0.5, y: 1 } },
      Endpoint2: { Block: 'b~2', Position: { x: 0.5, y: 0 } },
      Properties: { Text: 'submitted', LineColor: '#2F5597' },
    },
    'l~2': {
      Endpoint1: { Block: 'b~2' },
      Endpoint2: { Block: 'b~3' },
      Properties: { Text: 'yes', Shape: 'Straight' },
    },
    'l~3': {
      Endpoint1: { Block: 'b~2' },
      Endpoint2: { Position: { x: 700, y: 420 } },
    },
  },
};

/** URI-encoded flavour — what Chrome/Lucid ship most often. */
const LUCID_HTML_URI =
  `<meta charset="utf-8">` +
  `<div data-lucid-type="application/vnd.lucid.chart+json" ` +
  `data-lucid-content="${encodeURIComponent(JSON.stringify(LUCID_DOC)).replace(/"/g, '&quot;')}" ` +
  `style="background:#fff">` +
  `<img src="https://lucid.app/publicSegments/preview.png" alt="Order flow">` +
  `</div>`;

/** base64 flavour, under the older attribute name. */
const LUCID_HTML_B64 =
  `<meta charset='utf-8'>` +
  `<span data-lucid-clipboard='${Buffer.from(JSON.stringify(LUCID_DOC), 'utf8').toString('base64')}'>` +
  `Order flow</span>`;

// ─────────────────────────────────────────────── tests
test('finds the Lucid payload however it is encoded', () => {
  assert.ok(findLucidPayload(LUCID_HTML_URI));
  assert.ok(findLucidPayload(LUCID_HTML_B64));
  assert.ok(findLucidPayload(`<div data-lucid-content='${JSON.stringify(LUCID_DOC)}'></div>`));
  assert.equal(findLucidPayload('<p>just some copied text</p>'), null);
  assert.equal(looksLikeLucid(LUCID_HTML_URI), true);
  assert.equal(looksLikeLucid('<p>hello</p>'), false);
});

test('maps Lucid blocks to nodes with geometry, kinds and colours', () => {
  const r = lucidHtmlToDiagram(LUCID_HTML_URI);
  assert.equal(r.ok, true);
  const d = r.diagram;

  assert.equal(Object.keys(d.nodes).length, 4);
  assert.equal(d.nodes['b~1'].kind, 'process');
  assert.equal(d.nodes['b~1'].text, 'Receive order');
  assert.deepEqual(
    [d.nodes['b~1'].x, d.nodes['b~1'].y, d.nodes['b~1'].w, d.nodes['b~1'].h],
    [120, 80, 200, 90],
  );
  assert.equal(d.nodes['b~1'].style.fill, '#DDEBF7');
  assert.equal(d.nodes['b~1'].style.stroke, '#2F5597');
  assert.equal(d.nodes['b~1'].style.color, '#0B1F3A');
  assert.equal(d.nodes['b~1'].style.fontSize, 14);

  assert.equal(d.nodes['b~2'].kind, 'decision');
  assert.equal(d.nodes['b~2'].text, 'Payment ok?');
  assert.equal(d.nodes['b~3'].kind, 'store');
  assert.equal(d.nodes['b~3'].text, 'Ledger');

  // an unknown class degrades to a process rectangle instead of throwing
  assert.equal(d.nodes['b~4'].kind, 'process');
  assert.equal(d.nodes['b~4'].text, 'Fraud check');
  assert.ok(d.warnings.some((w) => /SomeBrandNewLucidShape/.test(w)));
});

test('maps Lucid lines to edges, including a dangling endpoint', () => {
  const { diagram } = lucidHtmlToDiagram(LUCID_HTML_B64);
  assert.equal(Object.keys(diagram.edges).length, 3);

  const l1 = diagram.edges['l~1'];
  assert.equal(l1.from.node, 'b~1');
  assert.equal(l1.to.node, 'b~2');
  assert.equal(l1.label, 'submitted');
  assert.equal(l1.style.stroke, '#2F5597');
  assert.equal(l1.routing, 'orthogonal');

  assert.equal(diagram.edges['l~2'].routing, 'straight');
  assert.equal(diagram.edges['l~2'].label, 'yes');

  assert.equal(diagram.edges['l~3'].from.node, 'b~2');
  assert.equal(diagram.edges['l~3'].to.node, undefined);
  assert.deepEqual(diagram.edges['l~3'].to.point, { x: 700, y: 420 });
});

test('accepts array-shaped and lower-cased payloads', () => {
  const r = lucidPayloadToDiagram({
    blocks: [
      { id: 'a', class: 'TerminatorBlock', bounds: { x: 0, y: 0, w: 120, h: 60 }, text: { Value: 'Start' } },
      { id: 'b', class: 'NoteBlock', BoundingBox: { x: 200, y: 0, w: 120, h: 60 } },
    ],
    lines: [{ id: 'z', Endpoint1: { Block: 'a' }, Endpoint2: { Block: 'b' } }],
  });
  assert.equal(r.ok, true);
  assert.equal(r.diagram.nodes.a.kind, 'start');
  assert.equal(r.diagram.nodes.a.text, 'Start');
  assert.equal(r.diagram.nodes.b.kind, 'note');
  assert.equal(r.diagram.edges.z.from.node, 'a');
  assert.equal(r.diagram.edges.z.to.node, 'b');
});

test('reports rather than throws when the payload is missing', () => {
  assert.equal(lucidHtmlToDiagram('<meta charset="utf-8"><div>no payload here</div>').ok, false);
  assert.equal(lucidPayloadToDiagram({ Blocks: {}, Lines: {} }).ok, false);
  assert.equal(lucidHtmlToDiagram('').ok, false);
});
