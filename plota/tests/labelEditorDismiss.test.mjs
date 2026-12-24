/**
 * Clicking away ends a label edit.
 *
 * `TextEditor`'s unmount flush is written on the stated assumption that "a
 * click on empty canvas clears `editingText`, which unmounts us" — and nothing
 * did. Measured before the fix: double-click a shape, type, click the canvas,
 * and the editor stays open indefinitely with the draft uncommitted
 * (`editing: <id>, editorOpen: true`, shape text unchanged). Recoverable three
 * other ways, so not data loss, but the affordance was broken.
 *
 * The risk in fixing it is double-committing against the blur that may follow,
 * so that latch is what this pins.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const CANVAS = readFileSync(new URL('../src/canvas/Canvas.tsx', import.meta.url), 'utf8');
const EDITOR = readFileSync(new URL('../src/canvas/TextEditor.tsx', import.meta.url), 'utf8');

/** The body of `onSurfaceDown`, up to the next top-level handler. */
function surfaceDown() {
  const at = CANVAS.indexOf('const onSurfaceDown =');
  assert.ok(at > 0, 'onSurfaceDown not found');
  const end = CANVAS.indexOf('const onNodeDown =', at);
  return CANVAS.slice(at, end > 0 ? end : at + 4000);
}

test('a press on the canvas surface ends any open label edit', () => {
  assert.match(surfaceDown(), /if \(editingText\) st\.setEditingText\(null\)/,
    'nothing closes the editor, so it stays open over the drawing');
});

test('it does so before the gesture branches, so every tool ends the edit', () => {
  const body = surfaceDown();
  const clear = body.indexOf('setEditingText(null)');
  for (const branch of ["tool === 'pan'", "tool === 'shape'", "tool === 'text'", "t: 'marquee'"]) {
    const at = body.indexOf(branch);
    assert.ok(at > clear, `${branch} is handled before the edit is closed`);
  }
});

test('it does not return, so the marquee still starts on that same press', () => {
  const body = surfaceDown();
  const clear = body.indexOf('if (editingText) st.setEditingText(null);');
  const line = body.slice(clear, clear + 120);
  assert.doesNotMatch(line.split('\n').slice(0, 2).join('\n'), /return/,
    'returning here would cost the user the first frame of every marquee');
});

test('the commit is latched, so unmount and blur cannot both write', () => {
  // the unmount flush and the container blur can both fire for one dismissal
  assert.match(EDITOR, /if \(done\.current\) return;\s*\n\s*done\.current = true;/,
    'the unmount flush must latch before committing');
  assert.match(EDITOR, /const onContainerBlur[\s\S]{0,200}if \(done\.current\) return;/,
    'the blur handler must respect the same latch');
});

test('an unchanged draft writes nothing at all', () => {
  assert.match(EDITOR,
    /if \(t\.trim\(\) !== was\.text\.trim\(\) \|\| bd\.trim\(\) !== was\.body\.trim\(\)\) fn\(/,
    'closing an untouched editor must not create an undo entry');
});
