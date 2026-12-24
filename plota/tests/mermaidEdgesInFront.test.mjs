/**
 * A frame must not swallow the connectors inside it.
 *
 * Reported as "the connectors are not coming in front while pasting the
 * mermaid", with a screenshot of a RAG architecture: two `subgraph` frames, a
 * twelve-node query path inside one of them, and not one visible arrow between
 * those twelve nodes.
 *
 * Nothing was missing. A Mermaid `subgraph` becomes a `group`, a `group` has an
 * opaque fill, and `Canvas.tsx` paints connectors *under* the shapes unless
 * `Doc.edgesOnTop` says otherwise. So every connector in the frame was drawn
 * first and then painted over by the frame it belonged to. `edgeLayers.ts`
 * documents this exact failure as the reason the setting exists; what was
 * missing is that an import never asked for it.
 *
 * `EDGES_ON_TOP_DEFAULT` is off so that no *saved* document changes appearance
 * when opened, which is right and is not in question here: an import has no
 * previous appearance to preserve.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { importClipboardDiagram } from '../src/io/importClipboard.ts';
import { importedToDoc } from '../src/io/importedDiagram.ts';
import { adoptEdgesInFront, edgesOnTop, splitEdgeLayers } from '../src/view/edgeLayers.ts';

const FRAMED = `flowchart LR
  subgraph ingestion [Ingestion]
    docs[/Source documents/] --> extract[Extract and clean text]
    extract --> chunk[Split into chunks]
  end
  chunk --> vdb[(Vector store)]`;

const PLAIN = 'flowchart LR\n  a[One] --> b[Two] --> c[Three]';

// ───────────────────────────────────────────── the reader asks for it

test('a chart with frames arrives with its connectors in front', () => {
  const r = mermaidToDoc(FRAMED);
  assert.ok(r.ok);
  assert.equal(r.doc.edgesOnTop, true);
  assert.equal(edgesOnTop(r.doc), true);
});

test('a chart without frames has its connectors in front too, by default', () => {
  // connectors are in front unless a document says otherwise — reported as
  // "bring the connectors to the front" across every kind of diagram
  const r = mermaidToDoc(PLAIN);
  assert.ok(r.ok);
  assert.equal(r.doc.edgesOnTop, undefined);
  assert.equal(edgesOnTop(r.doc), true);
});

test('every connector really does move into the over layer', () => {
  // The flag is only worth setting if it reaches the split the canvas makes.
  const r = mermaidToDoc(FRAMED);
  const es = Object.values(r.doc.edges);
  assert.ok(es.length >= 3);
  const { under, over } = splitEdgeLayers(es, edgesOnTop(r.doc));
  assert.equal(under.length, 0, 'nothing may be left under the frame');
  assert.equal(over.length, es.length);
});

test('the frame really is opaque — this is why the flag is needed', () => {
  // If a group ever becomes transparent by default, this test is the one that
  // says the flag has stopped earning its keep.
  const r = mermaidToDoc(FRAMED);
  const frame = Object.values(r.doc.nodes).find((n) => n.kind === 'group');
  assert.ok(frame, 'the subgraph should produce a group');
  const fill = r.doc.theme.node.group?.fill;
  assert.ok(fill && fill !== 'none' && fill !== 'transparent',
    `a group paints ${fill}, which would hide a connector under it`);
});

// ───────────────────────────────────────────── it survives the paste

test('the paste payload carries the request', async () => {
  const r = await importClipboardDiagram(FRAMED);
  assert.ok(r.ok);
  assert.equal(r.diagram.edgesOnTop, true);
  assert.equal(importedToDoc(r.diagram).edgesOnTop, true);
});

test('an unframed paste asks for nothing', async () => {
  const r = await importClipboardDiagram(PLAIN);
  assert.equal(r.diagram.edgesOnTop, undefined);
  assert.equal(importedToDoc(r.diagram).edgesOnTop, undefined);
});

// ───────────────────────────────────────────── first to speak wins

test('a page that has not chosen adopts it', () => {
  const page = {};
  assert.equal(adoptEdgesInFront(page, { edgesOnTop: true }), true);
  assert.equal(page.edgesOnTop, true);
});

test('a page that chose "no" keeps its answer', () => {
  // `edgesOnTop` has a toolbar toggle, so an explicit `false` is a decision
  // somebody made, not an absence. A paste must not overturn it.
  const page = { edgesOnTop: false };
  assert.equal(adoptEdgesInFront(page, { edgesOnTop: true }), false);
  assert.equal(page.edgesOnTop, false);
});

test('a page that already chose "yes" is left alone', () => {
  const page = { edgesOnTop: true };
  assert.equal(adoptEdgesInFront(page, { edgesOnTop: true }), false);
  assert.equal(page.edgesOnTop, true);
});

test('content that does not ask changes nothing', () => {
  const page = {};
  assert.equal(adoptEdgesInFront(page, {}), false);
  assert.equal(adoptEdgesInFront(page, undefined), false);
  assert.equal(page.edgesOnTop, undefined);
});

test('pasting a framed chart onto a blank canvas shows its connectors', async () => {
  const r = await importClipboardDiagram(FRAMED);
  const page = { edgesOnTop: undefined };
  assert.equal(adoptEdgesInFront(page, r.diagram), true);
  assert.equal(edgesOnTop(page), true);
});
