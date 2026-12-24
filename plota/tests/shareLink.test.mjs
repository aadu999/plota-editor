import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeShareHash, decodeShareFile, decodeShareHash, buildShareUrl, shareBase } from '../src/io/shareLink.ts';
import { mermaidToDoc } from '../src/io/mermaid.ts';

test('shareLink round-trips a Mermaid diagram via #d= deflate-raw base64url', async () => {
  const res = mermaidToDoc(`flowchart LR
    gw[API Gateway] --> risk{Risk OK?}
    risk -->|Pass| auth[Capture]
  `, { title: 'Order Flow' });
  assert.ok(res.ok && res.doc);

  const hash = await encodeShareHash(res.doc);
  assert.ok(hash.startsWith('#d='));
  const payload = hash.slice(3);
  assert.ok(!payload.includes('+') && !payload.includes('/') && !payload.includes('='));

  const decoded = await decodeShareHash(hash);
  assert.ok(decoded);
  assert.equal(Object.keys(decoded.nodes).length, Object.keys(res.doc.nodes).length);
  assert.equal(Object.keys(decoded.edges).length, Object.keys(res.doc.edges).length);

  const url = await buildShareUrl(res.doc, 'https://editor.plota.live/');
  assert.ok(url.startsWith('https://editor.plota.live/#d='));
});

test('decodeShareHash returns null for empty or corrupt hashes', async () => {
  assert.equal(await decodeShareHash(''), null);
  assert.equal(await decodeShareHash('#other=123'), null);
  assert.equal(await decodeShareHash('#d=not_valid_deflate_payload'), null);
});

test('a link holds every page, and opens where others can reach it', async () => {
  const one = (id) => ({ id, name: `P ${id}`, doc: { version: 1, id, title: id, width: 400, height: 300, nodes: { a: { id: 'a', kind: 'process', x: 0, y: 0, w: 100, h: 50, text: id } }, edges: {}, order: ['a'], layers: [{ id: 'base', name: 'Base', visible: true, locked: false }] } });
  const hash = await encodeShareHash({ id: 'f', version: 2, title: 'Set', pages: [one('p1'), one('p2')], activePageId: 'p2' });
  const file = await decodeShareFile(hash);
  assert.deepEqual(file.pages.map((p) => p.name), ['P p1', 'P p2']);
  assert.equal(file.activePageId, 'p2');
  assert.equal((await decodeShareHash(hash)).title, 'p2');
  // a link from before: one page
  assert.equal((await decodeShareFile(await encodeShareHash(one('p1').doc))).pages.length, 1);
  for (const local of ['http://127.0.0.1:17650/', 'http://localhost:5173/x', 'http://[::1]:4000/', 'file:///tmp/e.html']) assert.equal(shareBase(local), 'https://editor.plota.live/');
  for (const own of ['https://editor.plota.live/', 'https://draw.example.com/a']) assert.equal(shareBase(own), own);
});
