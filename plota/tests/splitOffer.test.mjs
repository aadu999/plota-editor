/**
 * The offer after a large Mermaid paste or import: the planner's `auto` rule says split, the app shows a
 * toast with one button, and nothing is split until it is clicked.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { importClipboardDiagram } from '../src/io/importClipboard.ts';
import { importDiagramFileText } from '../src/io/importFile.ts';
import { mermaidToDoc, viewsSuggestion } from '../src/io/mermaid.ts';
import { useEditor } from '../src/engine/store.ts';
import { useUI } from '../src/ui/uiState.ts';
import { offerSplit } from '../src/layout/splitViews.ts';

/** `sections` subgraphs of `per` chained shapes, the first shapes linked in a chain */
function chart(sections, per) {
  const L = ['flowchart LR'];
  for (let s = 0; s < sections; s++) {
    L.push(`  subgraph S${s}[Section ${s}]`);
    for (let i = 1; i < per; i++) L.push(`    N${s}_${i - 1}[Step ${s}.${i - 1}] --> N${s}_${i}[Step ${s}.${i}]`);
    L.push('  end');
    if (s) L.push(`  N${s - 1}_0 --> N${s}_0`);
  }
  return L.join('\n');
}

test('a sectioned chart past the limit is suggested, with the counts', () => {
  const s = viewsSuggestion(chart(4, 25));
  assert.ok(s);
  assert.equal(s.sections, 4);
  assert.equal(s.shapes, 100);
  assert.equal(s.limit.shapes, 80);
  assert.match(s.why, /4 sections, 100 shapes/);
});

test('small, unsectioned or non-flowchart sources are not suggested', () => {
  assert.equal(viewsSuggestion(chart(3, 3)), null);
  const flat = ['flowchart LR', ...Array.from({ length: 120 }, (_, i) => `  A${i} --> A${i + 1}`)].join('\n');
  assert.equal(viewsSuggestion(flat), null);
  assert.equal(viewsSuggestion('sequenceDiagram\n  A->>B: hi'), null);
  assert.equal(viewsSuggestion('not mermaid'), null);
});

test('paste and file import carry the offer for such a chart only', async () => {
  const big = chart(4, 25);
  const r = await importClipboardDiagram(big, '');
  assert.ok(r.ok && r.viewsOffer);
  assert.equal(r.viewsOffer.shapes, 100);
  const f = await importDiagramFileText('big.mmd', big);
  assert.ok(f.ok && f.viewsOffer);
  const small = await importClipboardDiagram(chart(2, 3), '');
  assert.ok(small.ok && !small.viewsOffer);
});

test('the toast offers a button; nothing is split until it is clicked', async () => {
  const m = mermaidToDoc(chart(4, 25), { direction: 'LR' });
  assert.ok(m.ok);
  useEditor.getState().loadDoc(m.doc);
  const pagesBefore = useEditor.getState().pages.length;
  offerSplit('4 sections, 100 shapes');
  const t = useUI.getState();
  assert.match(t.toast, /Large chart/);
  assert.equal(t.toastAction.label, 'Split into overview + details');
  assert.equal(useEditor.getState().pages.length, pagesBefore);
  t.toastAction.run();
  await new Promise((r) => setTimeout(r, 1500));
  assert.ok(useEditor.getState().pages.length > pagesBefore, 'the click added the overview and detail pages');
  useUI.setState({ toast: null, toastAction: null });
});
