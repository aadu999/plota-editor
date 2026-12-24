import assert from 'node:assert/strict';
import test from 'node:test';
import { fakeDirectory } from './fakeDirectory.mjs';
import {
  deleteWorkspaceFile, ensurePermission, existingNames, listWorkspace, readWorkspaceFile,
  renameWorkspaceFile, saveToFolder, writeWorkspaceFile,
} from '../src/workspace/folder.ts';
import { memoryHandleStore } from '../src/workspace/handleStore.ts';

const doc = (title) => JSON.stringify({ id: 'f1', version: 2, title, pages: [] });

test('the folder lists only diagram files, newest first', async () => {
  const dir = fakeDirectory('Diagrams', {
    'Old.json': { text: doc('Old'), lastModified: 100 },
    'New.json': { text: doc('New'), lastModified: 900 },
    'notes.txt': { text: 'hello', lastModified: 500 },
    '.DS_Store': { text: '', lastModified: 500 },
  }, { subdirectory: 'archive' });

  const entries = await listWorkspace(dir);
  assert.deepEqual(entries.map((e) => e.name), ['New.json', 'Old.json']);
  assert.equal(entries[0].title, 'New');
  assert.equal(entries[0].size, doc('New').length);
});

test('a document round-trips through the folder unchanged', async () => {
  const dir = fakeDirectory();
  await writeWorkspaceFile(dir, 'Plant overview.json', doc('Plant overview'));
  assert.equal(await readWorkspaceFile(dir, 'Plant overview.json'), doc('Plant overview'));
});

test('saving a new document derives its filename from the title', async () => {
  const dir = fakeDirectory();
  const res = await saveToFolder(dir, doc('Plant overview'), { title: 'Plant overview' });
  assert.deepEqual(res, { name: 'Plant overview.json', renamed: false });
  assert.deepEqual(dir._names(), ['Plant overview.json']);
});

test('saving a new document never overwrites a stranger in the folder', async () => {
  const dir = fakeDirectory('Diagrams', { 'Plant overview.json': doc('someone else') });
  const res = await saveToFolder(dir, doc('mine'), { title: 'Plant overview' });
  assert.deepEqual(res, { name: 'Plant overview 2.json', renamed: true });
  assert.equal(await readWorkspaceFile(dir, 'Plant overview.json'), doc('someone else'));
  assert.equal(await readWorkspaceFile(dir, 'Plant overview 2.json'), doc('mine'));
});

test('saving the file that is already open writes over that same file', async () => {
  const dir = fakeDirectory('Diagrams', { 'Plant overview.json': doc('v1') });
  const res = await saveToFolder(dir, doc('v2'), {
    name: 'Plant overview.json', title: 'Plant overview', overwrite: true,
  });
  assert.deepEqual(res, { name: 'Plant overview.json', renamed: false });
  assert.deepEqual(dir._names(), ['Plant overview.json']);
  assert.equal(await readWorkspaceFile(dir, 'Plant overview.json'), doc('v2'));
});

test('an untitled document still lands on a usable filename', async () => {
  const dir = fakeDirectory();
  const res = await saveToFolder(dir, doc(''), { title: '' });
  assert.equal(res.name, 'Untitled diagram.json');
});

test('rename moves the bytes and then removes the old file', async () => {
  const dir = fakeDirectory('Diagrams', { 'Old name.json': doc('x') });
  const res = await renameWorkspaceFile(dir, 'Old name.json', 'New name');
  assert.deepEqual(res, { name: 'New name.json', renamed: false });
  assert.deepEqual(dir._names(), ['New name.json']);
  assert.deepEqual(dir._log, ['write New name.json', 'remove Old name.json']);
});

test('rename to a taken name numbers up instead of destroying it', async () => {
  const dir = fakeDirectory('Diagrams', { 'A.json': doc('a'), 'B.json': doc('b') });
  const res = await renameWorkspaceFile(dir, 'A.json', 'B');
  assert.deepEqual(res, { name: 'B 2.json', renamed: true });
  assert.equal(await readWorkspaceFile(dir, 'B.json'), doc('b'));
});

test('renaming a file to the name it already has does nothing at all', async () => {
  const dir = fakeDirectory('Diagrams', { 'A.json': doc('a') });
  assert.deepEqual(await renameWorkspaceFile(dir, 'A.json', 'A'), { name: 'A.json', renamed: false });
  assert.deepEqual(dir._log, []);
});

test('delete removes the file from the folder', async () => {
  const dir = fakeDirectory('Diagrams', { 'A.json': doc('a'), 'B.json': doc('b') });
  await deleteWorkspaceFile(dir, 'A.json');
  assert.deepEqual(await existingNames(dir), ['B.json']);
});

test('a granted handle is not asked about again', async () => {
  const dir = fakeDirectory('Diagrams', {}, { permission: 'granted' });
  assert.equal(await ensurePermission(dir), 'granted');
  assert.deepEqual(dir._log, []);
});

test('a handle restored in the prompt state is re-requested', async () => {
  const dir = fakeDirectory('Diagrams', {}, { permission: 'prompt' });
  assert.equal(await ensurePermission(dir), 'granted');
  assert.deepEqual(dir._log, ['requestPermission']);
});

test('nothing is prompted on page load — restore asks without requesting', async () => {
  const dir = fakeDirectory('Diagrams', {}, { permission: 'prompt' });
  assert.equal(await ensurePermission(dir, 'readwrite', { request: false }), 'prompt');
  assert.deepEqual(dir._log, []);
});

test('a refused folder reports denied rather than pretending', async () => {
  const dir = fakeDirectory('Diagrams', {}, { permission: 'prompt', grantOnRequest: false });
  assert.equal(await ensurePermission(dir), 'denied');
});

test('a handle whose folder has gone away is treated as denied, not a crash', async () => {
  const broken = {
    kind: 'directory',
    name: 'gone',
    queryPermission() { throw new Error('NotFoundError'); },
  };
  assert.equal(await ensurePermission(broken), 'denied');
});

test('a handle store hands the same folder back after a reload', async () => {
  const store = memoryHandleStore();
  assert.equal(await store.load(), null);
  const dir = fakeDirectory('Diagrams');
  await store.save(dir);
  assert.equal((await store.load()).name, 'Diagrams');
  await store.clear();
  assert.equal(await store.load(), null);
});
