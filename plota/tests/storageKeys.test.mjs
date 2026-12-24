/**
 * Carrying a user's data over from the storage keys an earlier build used.
 *
 * Every `localStorage` key the app owns begins `plota.`; earlier builds wrote
 * the same values under another first segment. Renaming keys is a data-loss
 * bug unless something carries the old values across: the app stops looking
 * where a user's saved diagrams, recent colours and model settings are.
 *
 * What is pinned here is the behaviour a user depends on: their data survives,
 * a current value is never overwritten by a stale one, the old copy is left
 * alone so an older build or a rollback still works, and a browser that
 * refuses storage does not take the app down with it.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { LS, migrateLegacyKeys } from '../src/storageKeys.ts';

/** A localStorage-shaped object. */
function fakeStore(seed = {}) {
  const m = new Map(Object.entries(seed));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    key: (i) => [...m.keys()][i] ?? null,
    get length() { return m.size; },
    get size() { return m.size; },
    dump: () => Object.fromEntries(m),
  };
}

test('every key the app owns is named for the product', () => {
  for (const [name, key] of Object.entries(LS)) {
    assert.ok(key.startsWith('plota.'), `${name} is "${key}"`);
  }
  const keys = Object.values(LS);
  assert.equal(new Set(keys).size, keys.length, 'two settings share a storage key');
});

test('a returning user keeps their diagrams, colours and model settings', () => {
  const s = fakeStore({
    'acme.saved-diagrams.v1': '[{"name":"Network"}]',
    'acme.ai.provider': '{"provider":"ollama"}',
    'acme.colour.recent': '["#0F4C81"]',
  });
  const moved = migrateLegacyKeys(s);

  assert.equal(s.getItem(LS.savedDiagrams), '[{"name":"Network"}]');
  assert.equal(s.getItem(LS.aiProvider), '{"provider":"ollama"}');
  assert.equal(s.getItem(LS.colourRecent), '["#0F4C81"]');
  assert.deepEqual(moved.sort(), [LS.aiProvider, LS.colourRecent, LS.savedDiagrams].sort());
});

test('the old copy is left in place, so an older build still finds it', () => {
  const s = fakeStore({ 'acme.view.prefs': '{"grid":true}' });
  migrateLegacyKeys(s);
  assert.equal(s.getItem('acme.view.prefs'), '{"grid":true}',
    'deleting it would strand anyone who rolls back');
});

test('a value written since the rename is never clobbered by the old one', () => {
  const s = fakeStore({
    'acme.ai.provider': '{"provider":"ollama"}',
    [LS.aiProvider]: '{"provider":"anthropic"}',
  });
  const moved = migrateLegacyKeys(s);
  assert.equal(s.getItem(LS.aiProvider), '{"provider":"anthropic"}', 'the current choice wins');
  assert.deepEqual(moved, []);
});

test('running twice changes nothing the second time', () => {
  const s = fakeStore({ 'acme.dsl.pane': 'open' });
  assert.deepEqual(migrateLegacyKeys(s), [LS.dslPane]);
  assert.deepEqual(migrateLegacyKeys(s), [], 'idempotent — startup may call it every load');
});

test('nothing to carry across is not an event', () => {
  const s = fakeStore();
  assert.deepEqual(migrateLegacyKeys(s), []);
  assert.equal(s.size, 0, 'a first-time user gets no empty keys written for them');
});

test('a browser that refuses storage does not break startup', () => {
  const hostile = {
    getItem() { throw new Error('SecurityError'); },
    setItem() { throw new Error('QuotaExceededError'); },
    removeItem() { throw new Error('nope'); },
  };
  assert.deepEqual(migrateLegacyKeys(hostile), [], 'private mode is a supported way to run this');
});

test('with no storage at all it is a no-op rather than a crash', () => {
  assert.deepEqual(migrateLegacyKeys(null ?? undefined), []);
});
