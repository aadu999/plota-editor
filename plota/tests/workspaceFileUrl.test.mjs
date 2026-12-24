/**
 * What a `file://` page can actually do.
 *
 * The panel used to refuse the folder workspace to every `file://` document,
 * which is what the single-file build always is. That refusal was measured to
 * be wrong. In Chromium 1194, on
 * `file:///…/dist-single-clean/diagrammer.html`:
 *
 *   location.origin      "file://"    (a real origin, not an opaque one)
 *   isSecureContext      true
 *   showDirectoryPicker  function     headed: the promise stays pending —
 *                                     the native folder dialog is on screen
 *   showSaveFilePicker   function     headed: same, its own dialog opens
 *
 * The control is a sandboxed iframe on that same page, where the identical call
 * rejects immediately with `SecurityError: Sandboxed documents aren't allowed to
 * show a file picker`. A blocked call rejects; a `file://` call does not. These
 * tests pin the decision to those numbers so the refusal cannot come back by
 * assumption.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SERVE_COMMAND, SERVE_URL, detectWorkspaceCapability, hasFilePicker, withRuntimeBlock,
} from '../src/workspace/capability.ts';

/** Exactly what was sampled from the built file open on disk. */
const measuredFileUrl = { hasDirectoryPicker: true, isSecureContext: true, protocol: 'file:' };

test('the single-file build opened from disk gets a real folder workspace', () => {
  const cap = detectWorkspaceCapability(measuredFileUrl);
  assert.equal(cap.mode, 'folder');
  assert.equal(cap.reason, 'ok');
  assert.equal(cap.showServeRecipe, false, 'nothing to fix, so no recipe to print');
});

test('a browser that really cannot do it from a file still gets the file:// answer', () => {
  for (const env of [
    { ...measuredFileUrl, hasDirectoryPicker: false },
    { ...measuredFileUrl, isSecureContext: false },
  ]) {
    const cap = detectWorkspaceCapability(env);
    assert.equal(cap.mode, 'fallback');
    assert.equal(cap.reason, 'file-url');
    assert.match(cap.message, /localhost/);
    assert.equal(cap.showServeRecipe, true);
  }
});

test('the panel never states a limit without the action that lifts it', () => {
  for (const env of [
    { hasDirectoryPicker: false, isSecureContext: true, protocol: 'https:' },
    { hasDirectoryPicker: true, isSecureContext: false, protocol: 'http:' },
    { hasDirectoryPicker: false, isSecureContext: false, protocol: 'file:' },
  ]) {
    const cap = detectWorkspaceCapability(env);
    assert.equal(cap.mode, 'fallback');
    // either "serve it, here is how" or "this browser cannot, download instead"
    assert.ok(cap.showServeRecipe || /download/i.test(cap.message), cap.reason);
  }
});

test('a recipe is a command and a URL, not a suggestion to serve it somehow', () => {
  assert.match(SERVE_COMMAND, /^python3 -m http\.server \d+$/);
  assert.match(SERVE_URL, /^http:\/\/localhost:\d+\/diagrammer\.html$/);
  assert.equal(SERVE_URL.includes(SERVE_COMMAND.split(' ').pop()), true, 'the port must match the command');
});

test('a refusal discovered at the moment of the call overrides the optimistic answer', () => {
  const optimistic = detectWorkspaceCapability(measuredFileUrl);
  const blocked = withRuntimeBlock(optimistic, true);
  assert.equal(blocked.mode, 'fallback');
  assert.equal(blocked.reason, 'blocked');
  assert.equal(blocked.showServeRecipe, true);
  assert.match(blocked.message, /refused/);
  // and it is not sticky by accident
  assert.deepEqual(withRuntimeBlock(optimistic, false), optimistic);
});

test('a single named file is reachable wherever showSaveFilePicker is', () => {
  assert.equal(hasFilePicker({ showSaveFilePicker: () => {}, isSecureContext: true }), true);
  // measured: this is exactly the file:// case, and it is why "Save to file…"
  // is offered even when the folder half is not
  assert.equal(hasFilePicker({ isSecureContext: true }), false);
  assert.equal(hasFilePicker({ showSaveFilePicker: () => {}, isSecureContext: false }), false);
  assert.equal(hasFilePicker({}), false);
});
