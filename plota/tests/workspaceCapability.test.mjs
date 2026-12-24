import assert from 'node:assert/strict';
import test from 'node:test';
import {
  detectWorkspaceCapability, readWorkspaceEnv, browserWorkspaceCapability, MODE_LABEL,
} from '../src/workspace/capability.ts';

const chrome = { hasDirectoryPicker: true, isSecureContext: true, protocol: 'https:' };

test('a secure Chromium page gets the folder workspace', () => {
  const cap = detectWorkspaceCapability(chrome);
  assert.equal(cap.mode, 'folder');
  assert.equal(cap.reason, 'ok');
});

test('localhost over plain http is a secure context and still gets a folder', () => {
  const cap = detectWorkspaceCapability({ ...chrome, protocol: 'http:' });
  assert.equal(cap.mode, 'folder');
});

test('Firefox and Safari fall back, and the message names the reason', () => {
  const cap = detectWorkspaceCapability({ ...chrome, hasDirectoryPicker: false });
  assert.equal(cap.mode, 'fallback');
  assert.equal(cap.reason, 'no-api');
  assert.match(cap.message, /Firefox and Safari/);
  assert.match(cap.message, /download/);
});

test('a page served over plain http on a LAN address falls back', () => {
  const cap = detectWorkspaceCapability({ ...chrome, isSecureContext: false });
  assert.equal(cap.mode, 'fallback');
  assert.equal(cap.reason, 'insecure-context');
  assert.match(cap.message, /https:\/\//);
});

test('a file:// page is reported as file://, not as an unsupported browser', () => {
  // the single-file build is opened this way, and this is the one failure the
  // user can actually do something about
  const cap = detectWorkspaceCapability({
    hasDirectoryPicker: false, isSecureContext: false, protocol: 'file:',
  });
  assert.equal(cap.mode, 'fallback');
  assert.equal(cap.reason, 'file-url');
  assert.match(cap.message, /file:\/\//);
  assert.match(cap.message, /localhost/);
});

test('file:// wins even in a browser that has the API', () => {
  const cap = detectWorkspaceCapability({ ...chrome, protocol: 'file:', isSecureContext: false });
  assert.equal(cap.reason, 'file-url');
});

test('every mode has a label and a non-empty message', () => {
  for (const env of [
    chrome,
    { ...chrome, hasDirectoryPicker: false },
    { ...chrome, isSecureContext: false },
    { ...chrome, protocol: 'file:' },
  ]) {
    const cap = detectWorkspaceCapability(env);
    assert.ok(MODE_LABEL[cap.mode], cap.mode);
    assert.ok(cap.message.length > 20);
  }
});

test('the environment is sampled from the real globals, and node has no picker', () => {
  const env = readWorkspaceEnv({ location: { protocol: 'https:' }, isSecureContext: true });
  assert.deepEqual(env, { hasDirectoryPicker: false, isSecureContext: true, protocol: 'https:' });
  assert.equal(browserWorkspaceCapability({ location: { protocol: 'https:' }, isSecureContext: true }).reason, 'no-api');
});

test('a scope with no location at all still produces an answer', () => {
  assert.equal(readWorkspaceEnv({}).protocol, '');
  assert.equal(detectWorkspaceCapability(readWorkspaceEnv({})).mode, 'fallback');
});
