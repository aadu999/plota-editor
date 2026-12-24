import assert from 'node:assert/strict';
import test from 'node:test';
import { viewportZoomBlocked, viewportZoomKey, viewportZoomWheel } from '../src/ui/viewportZoomInput.ts';

test('maps browser zoom shortcuts to canvas zoom actions', () => {
  assert.equal(viewportZoomKey('+', true), 'in');
  assert.equal(viewportZoomKey('=', true), 'in');
  assert.equal(viewportZoomKey('-', true), 'out');
  assert.equal(viewportZoomKey('0', true), 'reset');
});

test('does not intercept typing or ordinary interface scrolling', () => {
  assert.equal(viewportZoomKey('+', false), null);
  assert.equal(viewportZoomKey('s', true), null);
  assert.equal(viewportZoomWheel(false, false), false);
  assert.equal(viewportZoomWheel(true, false), true);
  assert.equal(viewportZoomWheel(false, true), true);
});

test('blocks canvas zoom behind every modal overlay', () => {
  assert.equal(viewportZoomBlocked(false, false, false), false);
  assert.equal(viewportZoomBlocked(true, false, false), true);
  assert.equal(viewportZoomBlocked(false, true, false), true);
  assert.equal(viewportZoomBlocked(false, false, true), true);
});