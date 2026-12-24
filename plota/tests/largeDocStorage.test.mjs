/**
 * Saving and crash recovery for documents too big for `localStorage`.
 *
 * Reproduced with a 17-page deck cloned to 21 / 91 pages: the library record
 * of a 21-page deck is 830 K characters (two such saves hit the library's 2 MB
 * cap), a 91-page one is 3.7 M — Save failed outright ("My diagrams storage
 * limit reached") and recovery was skipped ("too large for browser
 * recovery"). Large payloads now go to IndexedDB, with `localStorage` as the
 * fallback, and a visible error only when both refuse.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { memoryDocStore } from '../src/io/docStore.ts';
import {
  deleteFromLibrary, listLibrary, loadFromLibrary, saveToLibraryStore,
} from '../src/io/savedLibrary.ts';
import { saveDiagram, listSavedDiagrams } from '../src/io/savedDiagrams.ts';
import {
  MAX_RECOVERY_CHARS, newestRecovery, readRecovery, readRecoveryLarge,
  writeRecovery, writeRecoveryLarge, clearRecoveryLarge,
} from '../src/io/recovery.ts';

class MemoryStorage {
  values = new Map();
  constructor(limit = Infinity) { this.limit = limit; }
  get length() { return this.values.size; }
  key(i) { return [...this.values.keys()][i] ?? null; }
  getItem(k) { return this.values.get(k) ?? null; }
  setItem(k, v) {
    const used = [...this.values].reduce((a, [kk, vv]) => a + (kk === k ? 0 : kk.length + vv.length), 0);
    if (used + k.length + v.length > this.limit) throw new Error('QuotaExceededError');
    this.values.set(k, v);
  }
  removeItem(k) { this.values.delete(k); }
}

/** A deck shaped like the real one: ~40 KB of JSON per page (embedded images, a different one per page —
 * the same picture on every page is stored once, see the last test). */
const deck = (pages, id = `deck-${pages}`, title = `Deck ${pages}`) => ({
  id, version: 2, title, activePageId: 'p0',
  pages: Array.from({ length: pages }, (_, i) => ({
    id: `p${i}`, name: `Slide ${i + 1}`,
    doc: { id: `d${i}`, title: `Slide ${i + 1}`, nodes: { n: { id: 'n', image: `data:image/png;base64,${String(i).padStart(6, 'B')}${'A'.repeat(40_000)}` } } },
  })),
});

test('a 91-page deck saves to the library and loads back whole', async () => {
  const store = memoryDocStore();
  const storage = new MemoryStorage(5_000_000);
  const file = deck(91);
  const r = await saveToLibraryStore(file, { store, storage, now: 100 });
  assert.equal(r.where, 'indexeddb');
  assert.ok(r.size > MAX_RECOVERY_CHARS, `payload is genuinely large (${r.size})`);
  assert.deepEqual(await listLibrary({ store, storage }), [{ id: 'deck-91', title: 'Deck 91', updatedAt: 100, pageCount: 91 }]);
  assert.deepEqual(await loadFromLibrary('deck-91', { store, storage }), file);
  assert.equal(storage.getItem('plota.saved-diagrams.v1'), null, 'nothing pushed into the small budget');
});

test('many large saves coexist; nothing is silently evicted', async () => {
  const store = memoryDocStore();
  for (let i = 0; i < 25; i++) await saveToLibraryStore(deck(21, `d${i}`, `Deck ${i}`), { store, storage: null, now: i });
  const list = await listLibrary({ store, storage: null });
  assert.equal(list.length, 25);
  assert.equal(list[0].id, 'd24');
});

test('concurrent saves keep every index entry', async () => {
  const store = memoryDocStore();
  await Promise.all([1, 2, 3, 4].map((i) => saveToLibraryStore(deck(2, `c${i}`), { store, storage: null, now: i })));
  assert.deepEqual((await listLibrary({ store, storage: null })).map((s) => s.id), ['c4', 'c3', 'c2', 'c1']);
});

test('diagrams saved by an older build in localStorage stay listed and loadable', async () => {
  const store = memoryDocStore();
  const storage = new MemoryStorage();
  const old = deck(2, 'legacy', 'Legacy plan');
  saveDiagram(old, storage, 50);
  assert.deepEqual((await listLibrary({ store, storage })).map((s) => s.id), ['legacy']);
  assert.deepEqual(await loadFromLibrary('legacy', { store, storage }), old);
  // re-saving it moves it to IndexedDB and frees the old copy
  const edited = { ...old, title: 'Legacy plan v2' };
  await saveToLibraryStore(edited, { store, storage, now: 60 });
  assert.deepEqual(listSavedDiagrams(storage), []);
  assert.equal((await loadFromLibrary('legacy', { store, storage })).title, 'Legacy plan v2');
  assert.equal(await deleteFromLibrary('legacy', { store, storage }), true);
  assert.deepEqual(await listLibrary({ store, storage }), []);
});

test('IndexedDB refusing falls back to localStorage for a small document', async () => {
  const store = memoryDocStore({ failWrites: true });
  const storage = new MemoryStorage();
  const r = await saveToLibraryStore(deck(2), { store, storage, now: 1 });
  assert.equal(r.where, 'localstorage');
  assert.equal(listSavedDiagrams(storage).length, 1);
});

test('both stores refusing is a clear error naming the size and the way out — never silent', async () => {
  const store = memoryDocStore({ failWrites: true });
  const storage = new MemoryStorage(5_000_000);
  await assert.rejects(
    saveToLibraryStore(deck(91), { store, storage, now: 1 }),
    (err) => /91 pages, 3\.\d MB/.test(err.message) && /IndexedDB/.test(err.message) && /Export › JSON/.test(err.message),
  );
  await assert.rejects(saveToLibraryStore(deck(1), { store: null, storage: null }), /could not be saved/);
});

test('recovery: a snapshot too big for localStorage is kept in IndexedDB', async () => {
  const storage = new MemoryStorage(5_000_000);
  const store = memoryDocStore();
  const file = deck(91);
  assert.equal(writeRecovery(file, storage, 1000), 'too-big');
  assert.equal(await writeRecoveryLarge(file, store, 1000), 'written');
  const snap = newestRecovery(readRecovery(storage), await readRecoveryLarge(store));
  assert.equal(snap.pages, 91);
  assert.deepEqual(snap.file, file);
  await clearRecoveryLarge(store);
  assert.equal(await readRecoveryLarge(store), null);
  assert.equal(await writeRecoveryLarge(file, memoryDocStore({ failWrites: true }), 1), 'unavailable');
  assert.equal(await writeRecoveryLarge(file, null, 1), 'unavailable');
});

test('recovery: of two slots the newer snapshot wins', async () => {
  const storage = new MemoryStorage();
  const store = memoryDocStore();
  writeRecovery(deck(1, 'small', 'Small'), storage, 2000);
  await writeRecoveryLarge(deck(1, 'large', 'Large'), store, 1000);
  assert.equal(newestRecovery(readRecovery(storage), await readRecoveryLarge(store)).id, 'small');
  await writeRecoveryLarge(deck(1, 'large', 'Large'), store, 3000);
  assert.equal(newestRecovery(readRecovery(storage), await readRecoveryLarge(store)).id, 'large');
});

test('a picture repeated on every page is saved and recovered once (the file asset store)', async () => {
  const same = {
    ...deck(91, 'same', 'Same'),
    pages: Array.from({ length: 91 }, (_, i) => ({ id: `p${i}`, name: `Slide ${i + 1}`, doc: { id: `d${i}`, title: `Slide ${i + 1}`, nodes: { n: { id: 'n', image: `data:image/png;base64,${'A'.repeat(40_000)}` } } } })),
  };
  const store = memoryDocStore();
  const r = await saveToLibraryStore(same, { store, storage: null, now: 1 });
  assert.ok(r.size < 100_000, `${r.size}`);
  assert.deepEqual(await loadFromLibrary('same', { store, storage: null }), same);
  const storage = new MemoryStorage(5_000_000);
  assert.equal(writeRecovery(same, storage, 1), 'written');
  assert.deepEqual(readRecovery(storage).file, same);
});
