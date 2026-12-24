import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeShareHash, decodeShareHash, buildShareUrl } from '../src/io/shareLink.ts';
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
