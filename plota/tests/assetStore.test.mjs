// The file-level asset store (src/io/assetStore.ts): large data URIs written once per file.
import assert from 'node:assert/strict';
import test from 'node:test';
import { diagramFileToJson, jsonToDiagramFile, normalizeDoc } from '../src/io/serialize.ts';
import { stringifyWithAssets, resolveFileAssets, mergeAssetTables, remapImage, contentKey, STORE_MIN_CHARS } from '../src/io/assetStore.ts';
import { mergeDiagramContent } from '../src/io/mergeDiagramContent.ts';
import { deckToHtml } from '../src/present/deckHtml.ts';
import { parseRecovery, writeRecovery } from '../src/io/recovery.ts';

const pic = (seed, n = 6000) => 'data:image/png;base64,' + Buffer.from(Array.from({ length: n }, (_, i) => (i * seed + seed) & 255)).toString('base64');

function page(id, src, aid = 'as_img1') {
  const r = normalizeDoc({
    id, version: 1, title: id, width: 1280, height: 720,
    nodes: { p: { id: 'p', kind: 'image', x: 10, y: 10, w: 200, h: 100, image: { src: `asset:${aid}`, assetId: aid, fit: 'cover' } } },
    edges: {}, order: ['p'], layers: [{ id: 'base', name: 'Base', visible: true, locked: false }],
    meta: { assets: { [aid]: { id: aid, src, w: 10, h: 10, name: 'picture', mime: 'image/png' } } },
  });
  assert.ok(r.ok);
  return { id, name: id, doc: r.doc };
}

function file(pages) {
  return { id: 'f1', version: 2, title: 'Deck', pages, activePageId: pages[0].id };
}

test('a picture repeated on every page is written once, and loads back on every page', () => {
  const a = pic(3); const b = pic(7);
  const pages = Array.from({ length: 30 }, (_, i) => page(`S${i}`, i % 2 ? a : b));
  const json = diagramFileToJson(file(pages), 1);
  assert.equal(json.split(a).length - 1, 1);
  assert.equal(json.split(b).length - 1, 1);
  const raw = JSON.parse(json);
  assert.equal(Object.keys(raw.assets).length, 2);
  assert.match(raw.pages[0].doc.meta.assets.as_img1.src, /^asset:blob_/);
  const back = jsonToDiagramFile(json);
  assert.ok(back.ok);
  assert.deepEqual(back.warnings.filter((w) => /asset store/.test(w)), []);
  for (const [i, p] of back.file.pages.entries()) assert.equal(p.doc.meta.assets.as_img1.src, i % 2 ? a : b);
  // one shared string per picture in memory
  assert.ok(back.file.pages[1].doc.meta.assets.as_img1.src === back.file.pages[3].doc.meta.assets.as_img1.src);
  assert.equal('assets' in back.file, false);
  // saved again: the same store
  assert.deepEqual(JSON.parse(diagramFileToJson(back.file, 1)).assets, raw.assets);
});

test('compact and pretty output are both valid JSON with the store last', () => {
  const f = file([page('A', pic(5)), page('B', pic(5))]);
  for (const space of [0, 1, 2]) {
    const json = diagramFileToJson(f, space);
    const raw = JSON.parse(json);
    assert.equal(Object.keys(raw).at(-1), 'assets');
  }
  // nothing large: no store at all
  const small = file([page('A', 'data:image/png;base64,AAAA')]);
  assert.equal('assets' in JSON.parse(diagramFileToJson(small)), false);
});

test('files written before the store load unchanged, and their repeated pictures are shared on load', () => {
  const a = pic(11);
  const old = JSON.stringify({ id: 'f', version: 2, title: 'Old', pages: [page('A', a), page('B', a)], activePageId: 'A' });
  const back = jsonToDiagramFile(old);
  assert.ok(back.ok);
  assert.equal(back.file.pages[0].doc.meta.assets.as_img1.src, a);
  assert.equal(back.file.pages[1].doc.meta.assets.as_img1.src, a);
});

test('a reference to a missing asset is reported, not fatal', () => {
  const json = diagramFileToJson(file([page('A', pic(13))]));
  const raw = JSON.parse(json);
  raw.assets = {};
  const back = jsonToDiagramFile(JSON.stringify(raw));
  assert.ok(back.ok);
  assert.ok(back.warnings.some((w) => /missing from the file's asset store/.test(w)));
});

test('any large data URI is stored (node images, metadata, fonts), short ones stay inline', () => {
  const big = pic(17); const font = 'data:font/ttf;base64,' + 'A'.repeat(STORE_MIN_CHARS);
  const value = { a: { src: big }, b: [big, 'data:image/png;base64,AA'], meta: { fonts: [{ src: font }] } };
  const text = stringifyWithAssets(value);
  const raw = JSON.parse(text);
  assert.equal(Object.keys(raw.assets).length, 2);
  assert.equal(raw.b[1], 'data:image/png;base64,AA');
  const r = resolveFileAssets(raw);
  assert.equal(r.resolved, 3);
  assert.deepEqual(raw, value);
  assert.notEqual(contentKey(big), contentKey(big.slice(0, -1) + 'B'));
});

test('recovery snapshots use the store too', () => {
  const a = pic(19);
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v), removeItem: (k) => mem.delete(k) };
  const f = file([page('A', a), page('B', a), page('C', a)]);
  assert.equal(writeRecovery(f, storage, 1), 'written');
  const text = [...mem.values()][0];
  assert.equal(text.split(a).length - 1, 1);
  const snap = parseRecovery(text);
  assert.equal(snap.file.pages[2].doc.meta.assets.as_img1.src, a);
});

test('pasting merges pictures by content: reuse what the page holds, never collide on an id', () => {
  const a = pic(23); const b = pic(29);
  const table = { as_img1: { id: 'as_img1', src: a }, x: { id: 'x', src: b } };
  // same id, other picture → renamed; same picture under another id → mapped onto it
  const remap = mergeAssetTables(table, { as_img1: { id: 'as_img1', src: b }, y: { id: 'y', src: pic(31) } });
  assert.equal(remap.get('as_img1'), 'x');
  assert.equal(table.y.src, pic(31));
  assert.deepEqual(remapImage({ src: 'asset:as_img1', assetId: 'as_img1', fit: 'cover' }, remap), { src: 'asset:x', assetId: 'x', fit: 'cover' });
  const remap2 = mergeAssetTables(table, { as_img1: { id: 'as_img1', src: pic(37) } });
  const nid = remap2.get('as_img1');
  assert.ok(nid && nid !== 'as_img1' && table[nid].src === pic(37) && table[nid].id === nid);
  assert.equal(table.as_img1.src, a);

  // through mergeDiagramContent: a page from another deck with a clashing id
  const target = page('T', a).doc;
  const source = page('S', b).doc;
  const { nodes } = mergeDiagramContent(target, source, { x: 600, y: 400 });
  const n = target.nodes[nodes[0]];
  const ref = n.image.assetId;
  assert.equal(target.meta.assets[ref].src, b);
  assert.equal(target.meta.assets.as_img1.src, a);
});

test('the HTML deck writes a picture shown on many slides once', () => {
  const a = pic(41);
  const f = file(Array.from({ length: 12 }, (_, i) => page(`S${i}`, a)));
  const html = deckToHtml(f);
  const count = html.split(a).length - 1;
  assert.equal(count, 1);
  assert.equal((html.match(/data-a="blob_/g) ?? []).length, 12);
  assert.match(html, /id="plota-assets"/);
});
