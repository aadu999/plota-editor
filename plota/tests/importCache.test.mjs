// A0 PR 10.1: a repeated import returns the identical drawing; the key holds
// everything that decides it; the caller's mutations never reach the cache.
import assert from 'node:assert/strict';
import test from 'node:test';
import { ImportCache } from '../src/io/importCache.ts';
import { mermaidToDocAsync, importCache } from '../src/io/mermaidAsync.ts';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { ALGORITHM_VERSION } from '../src/layout/fingerprint.ts';

const SRC = 'flowchart LR\n  A[Start] --> B{Ok?}\n  B -->|yes| C[Ship]\n  B -->|no| A';

test('a hit returns a document identical to a fresh import, and a copy each time', async () => {
  importCache.clear();
  const first = await mermaidToDocAsync(SRC);
  assert.equal(importCache.size, 1);
  first.doc.nodes[Object.keys(first.doc.nodes)[0]].x += 999;
  const again = await mermaidToDocAsync(SRC);
  assert.deepEqual(again, mermaidToDoc(SRC), 'identical to an uncached import');
  assert.notEqual(again.doc, (await mermaidToDocAsync(SRC)).doc, 'never the same object twice');
});

test('the key: source, options at any depth in any key order, and ALGORITHM_VERSION', () => {
  const k = ImportCache.key(SRC, { direction: 'LR', branching: { a: 1, b: 2 } });
  assert.equal(k, ImportCache.key(SRC, { branching: { b: 2, a: 1 }, direction: 'LR', macro: undefined }));
  assert.notEqual(k, ImportCache.key(SRC, { direction: 'TD', branching: { a: 1, b: 2 } }));
  assert.notEqual(k, ImportCache.key(SRC, { direction: 'LR', branching: { a: 1, b: 3 } }));
  assert.notEqual(k, ImportCache.key(SRC + ' ', { direction: 'LR', branching: { a: 1, b: 2 } }));
  assert.ok(k.startsWith(`${ALGORITHM_VERSION}\u0000`));
});

test('least recently used goes first; failures are not cached', async () => {
  const c = new ImportCache(2);
  c.set('a', { v: 1 }); c.set('b', { v: 2 });
  c.get('a');
  c.set('c', { v: 3 });
  assert.equal(c.get('b'), undefined);
  assert.deepEqual(c.get('a'), { v: 1 });
  importCache.clear();
  await mermaidToDocAsync('   ');
  assert.equal(importCache.size, 0);
});

test('the same chart imported twice at once: one cached result, and each caller its own copy', async () => {
  importCache.clear();
  const src = SRC.replace('Ship', 'Ship it');
  const [a, b] = await Promise.all([mermaidToDocAsync(src), mermaidToDocAsync(src)]);
  assert.deepEqual(a, b);
  assert.notEqual(a.doc, b.doc);
  assert.equal(importCache.size, 1);
});
