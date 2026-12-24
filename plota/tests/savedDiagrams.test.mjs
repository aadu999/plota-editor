import assert from 'node:assert/strict';
import test from 'node:test';
import {
  deleteSavedDiagram,
  listSavedDiagrams,
  loadSavedDiagram,
  saveDiagram,
} from '../src/io/savedDiagrams.ts';

class MemoryStorage {
  values = new Map();

  getItem(key) { return this.values.get(key) ?? null; }
  setItem(key, value) { this.values.set(key, value); }
  removeItem(key) { this.values.delete(key); }
}

const diagram = (title = 'Plant overview') => ({
  id: 'file-1',
  version: 2,
  title,
  activePageId: 'page-2',
  pages: [
    { id: 'page-1', name: 'Overview', doc: { id: 'doc-1', title: 'Overview' } },
    { id: 'page-2', name: 'Detail', doc: { id: 'doc-2', title: 'Detail' } },
  ],
});

test('saves and restores the complete multi-page diagram', () => {
  const storage = new MemoryStorage();
  saveDiagram(diagram(), storage, 100);

  assert.deepEqual(listSavedDiagrams(storage), [{
    id: 'file-1', title: 'Plant overview', updatedAt: 100, pageCount: 2,
  }]);
  assert.deepEqual(loadSavedDiagram('file-1', storage), diagram());
});

test('saving the same diagram updates its existing library entry', () => {
  const storage = new MemoryStorage();
  saveDiagram(diagram(), storage, 100);
  saveDiagram(diagram('Plant overview revised'), storage, 200);

  assert.deepEqual(listSavedDiagrams(storage), [{
    id: 'file-1', title: 'Plant overview revised', updatedAt: 200, pageCount: 2,
  }]);
});

test('malformed browser data is treated as an empty library', () => {
  const storage = new MemoryStorage();
  storage.setItem('plota.saved-diagrams.v1', '{broken');

  assert.deepEqual(listSavedDiagrams(storage), []);
  assert.equal(loadSavedDiagram('missing', storage), null);
});

test('deletes a saved diagram', () => {
  const storage = new MemoryStorage();
  saveDiagram(diagram(), storage, 100);

  assert.equal(deleteSavedDiagram('file-1', storage), true);
  assert.deepEqual(listSavedDiagrams(storage), []);
  assert.equal(deleteSavedDiagram('file-1', storage), false);
});

test('refuses to load a saved file with no valid pages', () => {
  const storage = new MemoryStorage();
  storage.setItem('plota.saved-diagrams.v1', JSON.stringify([{
    id: 'bad-file', title: 'Broken', updatedAt: 100,
    file: { id: 'bad-file', version: 2, title: 'Broken', pages: [] },
  }]));

  assert.equal(loadSavedDiagram('bad-file', storage), null);
});

test('retains only the newest 20 saved diagrams', () => {
  const storage = new MemoryStorage();
  for (let index = 0; index < 22; index += 1) {
    saveDiagram({ ...diagram(`Diagram ${index}`), id: `file-${index}` }, storage, index);
  }

  const saved = listSavedDiagrams(storage);
  assert.equal(saved.length, 20);
  assert.equal(saved[0].id, 'file-21');
  assert.equal(saved.at(-1).id, 'file-2');
});

test('rejects oversized browser data before parsing', () => {
  const storage = new MemoryStorage();
  storage.setItem('plota.saved-diagrams.v1', `["${'x'.repeat(2_000_001)}"]`);

  assert.deepEqual(listSavedDiagrams(storage), []);
});