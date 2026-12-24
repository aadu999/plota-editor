/** One small request must not hold the hosted server up for everyone else: time grows with the input, not its square. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mermaidToDoc } from '../src/io/mermaid.ts';

for (const [what, text] of [
  ['blank lines', '\n \t'.repeat(30000) + 'x'],
  ['an unclosed code fence', '```' + '\n'.repeat(30000) + 'x'],
  ['quote marks', 'flowchart LR\n a["' + '"'.repeat(20000)],
]) {
  test(`many ${what} cost little time`, () => {
    const t = performance.now();
    mermaidToDoc(text);
    const ms = performance.now() - t;
    assert.ok(ms < 4000, `${Math.round(ms)} ms`);
  });
}

test('indented Markdown and subgraph lines are still recognised', () => {
  const r = mermaidToDoc('flowchart LR\n\n   subgraph s[Zone]\n a-->b\n end');
  assert.ok(r.ok);
  assert.ok(Object.values(r.doc.nodes).some((n) => n.text === 'Zone'));
});
