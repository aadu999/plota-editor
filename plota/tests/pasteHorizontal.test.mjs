/**
 * Paste and import lay a flowchart out horizontally by default, whatever it
 * declares; the toolbar's Vertical turns it back (`setOrientation`).
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { mermaidToDoc } from '../src/io/mermaid.ts';

const SRC = 'flowchart TD\n  A[Start] --> B[Check]\n  B --> C[Ship]\n  C --> D[Done]\n';

test('a pasted or imported flowchart lays out left to right, whatever it declares', () => {
  // both entry points ask the reader for LR (io/index.ts imports the UI, so read its source)
  for (const f of ['src/io/index.ts', 'src/io/importClipboard.ts']) {
    assert.match(readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'), /mermaidToDoc(Async)?\(\w+, \{ direction: 'LR' \}\)/, f);
  }
  const r = mermaidToDoc(SRC, { direction: 'LR' });
  assert.ok(r.ok);
  const ns = Object.values(r.doc.nodes).sort((a, b) => a.x - b.x);
  assert.ok(ns.every((n, i) => i === 0 || n.x > ns[i - 1].x + ns[i - 1].w - 1), 'shapes not in a row');
  assert.ok(Math.max(...ns.map((n) => n.y)) - Math.min(...ns.map((n) => n.y)) < 1, 'shapes not on one row');
});

test('the reader keeps the declared direction when no override is asked for', () => {
  const r = mermaidToDoc(SRC);
  const ys = Object.values(r.doc.nodes).map((n) => n.y);
  assert.ok(Math.max(...ys) - Math.min(...ys) > 100);
});
