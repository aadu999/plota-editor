/**
 * Artwork must survive an import that merges into the open page.
 *
 * A node never carries its picture: it carries `image.src = 'asset:<id>'` and
 * the bytes live once in `Doc.meta.assets`. `ImportedDiagram` had no field for
 * that table and `importedToDoc` hardcoded `meta: { source }`, so the merge
 * path produced live nodes pointing at ids that no longer existed. Measured on
 * the shipped build with a three-icon document: "Import into this page" gave
 * 3 shapes, 0 assets, 0 painted <image> elements; "Import as new document",
 * which hands the whole Doc to `loadFile` instead, gave 3 and 3 from the same
 * file. These tests pin the merge path to the same guarantee.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { docToImported } from '../src/io/importClipboard.ts';
import { importedToDoc } from '../src/io/importedDiagram.ts';
import { mergeDiagramContent } from '../src/io/mergeDiagramContent.ts';

const ART = 'data:image/svg+xml;charset=utf-8,%3Csvg%2F%3E';

/** A document shaped like one the MCP server writes: artwork only in meta. */
function iconDoc(n = 3) {
  const nodes = {}, order = [], assets = {};
  for (let i = 0; i < n; i++) {
    const aid = `a_${i}`, nid = `ico_${i}`;
    nodes[nid] = {
      id: nid, kind: 'icon', x: 64 + i * 200, y: 120, w: 112, h: 112,
      text: `Service ${i}`,
      image: { src: `asset:${aid}`, assetId: aid, fit: 'contain', naturalW: 24, naturalH: 24 },
    };
    assets[aid] = { id: aid, src: ART, w: 24, h: 24, name: `Service ${i}`, mime: 'image/svg+xml' };
    order.push(nid);
  }
  return { id: 'd', version: 1, title: 'Icons', width: 800, height: 400,
    nodes, edges: {}, order, layers: [], theme: {}, meta: { assets } };
}

const emptyTarget = () => ({ id: 't', version: 1, title: 'Untitled diagram',
  width: 1400, height: 900, nodes: {}, edges: {}, order: [], layers: [], theme: {}, meta: {} });

test('docToImported carries the asset table off the source document', () => {
  const d = docToImported(iconDoc(3));
  assert.equal(Object.keys(d.assets ?? {}).length, 3);
});

test('importedToDoc puts the artwork back into meta.assets', () => {
  const doc = importedToDoc(docToImported(iconDoc(3)));
  assert.equal(Object.keys(doc.meta?.assets ?? {}).length, 3);
  assert.equal(doc.meta?.source, 'clipboard-import', 'existing meta.source is kept');
});

test('every asset id a merged node points at resolves to artwork', () => {
  const target = emptyTarget();
  const added = mergeDiagramContent(target, importedToDoc(docToImported(iconDoc(3))), { x: 400, y: 300 });
  assert.equal(added.nodes.length, 3);

  const table = target.meta?.assets ?? {};
  const dangling = added.nodes.filter((id) => {
    const im = target.nodes[id].image;
    if (!im?.src) return false;
    const aid = im.assetId ?? im.src.slice('asset:'.length);
    return !table[aid]?.src;
  });
  assert.deepEqual(dangling, [], 'no merged node may point at a missing asset');
});

test('merging into a page that already has assets keeps both sets', () => {
  const target = emptyTarget();
  const OTHER = 'data:image/svg+xml;charset=utf-8,%3Csvg%20id%3D%22x%22%2F%3E';
  target.meta.assets = { keep_me: { id: 'keep_me', src: OTHER, w: 1, h: 1 } };
  mergeDiagramContent(target, importedToDoc(docToImported(iconDoc(2))), { x: 400, y: 300 });
  const ids = Object.keys(target.meta.assets).sort();
  // the two source icons are the same picture: stored once
  assert.deepEqual(ids, ['a_0', 'keep_me']);
});

test('merging a picture the page already holds reuses it (content dedupe)', () => {
  const target = emptyTarget();
  target.meta.assets = { keep_me: { id: 'keep_me', src: ART, w: 1, h: 1 } };
  const added = mergeDiagramContent(target, importedToDoc(docToImported(iconDoc(2))), { x: 400, y: 300 });
  assert.deepEqual(Object.keys(target.meta.assets), ['keep_me']);
  for (const id of added.nodes) assert.equal(target.nodes[id].image.assetId, 'keep_me');
});

test('a document with no artwork does not gain an empty asset table', () => {
  const plain = { ...iconDoc(1), meta: {} };
  delete plain.nodes.ico_0.image;
  const d = docToImported(plain);
  assert.equal(d.assets, undefined);
  assert.equal(importedToDoc(d).meta?.assets, undefined);
});
