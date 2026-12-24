/**
 * A quoted label may run over several source lines (Mermaid allows it). Read
 * line by line, each continuation became a node: the reported 105-node PHM
 * chart (tests/corpus/phm.mmd) read as 423 shapes and took 144 s.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { joinQuotedLines, mermaidToDoc } from '../src/io/mermaid.ts';

test('a quoted label over several lines is one node', () => {
  const src = 'flowchart LR\n  A["Oven<br/>\n    Coffee maker<br/>\n    Chiller"]\n  B["Done"]\n  A --> B\n';
  const r = mermaidToDoc(src);
  assert.ok(r.ok);
  assert.equal(Object.keys(r.doc.nodes).length, 2);
  assert.match(Object.values(r.doc.nodes).find((n) => n.id === 'A').text, /Coffee maker/);
});

test('every PHM node is read once, and nothing else', () => {
  const lines = joinQuotedLines(readFileSync(new URL('./corpus/phm.mmd', import.meta.url), 'utf8').split('\n'));
  const starts = lines.filter((l) => /^\s*[A-Z_]+\s*[[{(]/.test(l));
  assert.equal(starts.length, 105);
  assert.ok(lines.every((l) => (l.match(/"/g) ?? []).length % 2 === 0), 'a quote left open');
});

test('an unclosed quote leaves the source as it was', () => {
  assert.deepEqual(joinQuotedLines(['A["open', 'B --> C']), ['A["open', 'B --> C']);
});
