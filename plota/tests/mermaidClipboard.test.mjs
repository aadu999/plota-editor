import assert from 'node:assert/strict';
import test from 'node:test';
import { clipboardDiagramPayload, isEditablePasteTarget } from '../src/ui/clipboardDiagram.ts';

test('detects plain and fenced Mermaid clipboard scripts', () => {
  assert.deepEqual(clipboardDiagramPayload('flowchart LR\nA[Start] --> B[Done]', ''), {
    kind: 'mermaid', text: 'flowchart LR\nA[Start] --> B[Done]',
  });
  assert.deepEqual(clipboardDiagramPayload('```mermaid\nsequenceDiagram\nA->>B: Hello\n```', ''), {
    kind: 'mermaid', text: 'sequenceDiagram\nA->>B: Hello',
  });
  assert.deepEqual(clipboardDiagramPayload('A --> B', ''), {
    kind: 'mermaid', text: 'A --> B',
  });
});

test('ignores ordinary text and editable field paste targets', () => {
  assert.equal(clipboardDiagramPayload('Meeting notes', ''), null);
  assert.equal(clipboardDiagramPayload('Draft --- Final', ''), null);
  assert.equal(clipboardDiagramPayload('The transition A --> B is described below.', ''), null);
  assert.equal(isEditablePasteTarget({ tagName: 'INPUT', isContentEditable: false }), true);
  assert.equal(isEditablePasteTarget({ tagName: 'DIV', isContentEditable: true }), true);
  assert.equal(isEditablePasteTarget({ tagName: 'SVG', isContentEditable: false }), false);
});