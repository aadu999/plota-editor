/**
 * Saving to a place the user chose: one named file, and a folder of pages.
 *
 * Everything under test takes its pickers and handles as arguments, so this
 * needs no browser. What it does *not* mock is the serializer — a document goes
 * through `diagramFileToJson` into a fake file and comes back through
 * `jsonToDiagramFile`, which is the round-trip claim the panel makes in its
 * footer.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { fakeFile, fakePickers, domError } from './fakePickers.mjs';
import { fakeDirectory } from './fakeDirectory.mjs';
import {
  DIAGRAM_PICKER_TYPES, ensureFilePermission, isPickerAbort, pickDirectory, pickOpenFile,
  pickSaveFile, pickerErrorText, readFileHandle, writeFileHandle,
} from '../src/workspace/filePicker.ts';
import { pageFiles, pageFileNames } from '../src/workspace/pages.ts';
import { memoryFileHandleStore } from '../src/workspace/handleStore.ts';
import { diagramFileToJson, jsonToDiagramFile } from '../src/io/serialize.ts';
import { saveToFolder, existingNames } from '../src/workspace/folder.ts';

// ───────────────────────────────────────── a real document to move around
const page = (id, name, text) => ({
  id,
  name,
  doc: {
    id, version: 1, title: name,
    nodes: { n1: { id: 'n1', kind: 'process', x: 10, y: 20, w: 180, h: 84, text } },
    edges: {}, order: ['n1'],
  },
});

const docFile = (title = 'Plant overview', pages = [page('p1', 'Overview', 'Intake')]) => ({
  id: 'file_1', version: 2, title, pages, activePageId: pages[0].id,
});

// ───────────────────────────────────────── cancel vs refusal
test('a cancelled dialog is an abort, and a refusal is not', () => {
  // Measured in Chromium 1194: closing the picker gives AbortError, while a
  // sandboxed document gives SecurityError. Only the second one is news.
  assert.equal(isPickerAbort(domError('AbortError', "The user aborted a request.")), true);
  assert.equal(isPickerAbort(domError('SecurityError', "Sandboxed documents aren't allowed to show a file picker.")), false);
  assert.equal(isPickerAbort(domError('NotAllowedError', 'User activation is required to show a file picker.')), false);
  assert.equal(pickerErrorText(domError('SecurityError', 'nope')), 'SecurityError: nope');
});

// ───────────────────────────────────────── the single-file destination
test('Save to file… suggests a filename from the title and offers only .json', async () => {
  const pickers = fakePickers();
  const handle = await pickSaveFile(pickers, 'Plant overview / rev 2');
  assert.equal(pickers.calls[0][0], 'save');
  // the illegal "/" is replaced, not passed to the OS dialog
  assert.equal(pickers.calls[0][1].suggestedName, 'Plant overview - rev 2.json');
  assert.deepEqual(pickers.calls[0][1].types, DIAGRAM_PICKER_TYPES);
  // `id` is what makes Chromium reopen in the folder used last time
  assert.equal(pickers.calls[0][1].id, 'diagrammer-file');
  assert.equal(handle.kind, 'file');
});

test('writing to a handle replaces the whole file, so a shorter document leaves no tail', async () => {
  const handle = fakeFile('Plan.json', '{"old":"a very much longer previous document"}');
  await writeFileHandle(handle, '{"new":1}');
  assert.equal(await readFileHandle(handle), '{"new":1}');
  assert.equal(handle._state.writes, 1);
});

test('re-saving writes back to the same handle — no second picker, no new file', async () => {
  const pickers = fakePickers();
  const handle = await pickSaveFile(pickers, 'Plant overview');
  for (const text of ['{"v":1}', '{"v":2}', '{"v":3}']) await writeFileHandle(handle, text);
  assert.equal(await readFileHandle(handle), '{"v":3}');
  assert.equal(handle._state.writes, 3);
  assert.equal(pickers.calls.length, 1, 'the path is chosen once and only once');
});

test('a file handle restored after a restart is re-granted, not silently skipped', async () => {
  const handle = fakeFile('Plan.json', '{}', { permission: 'prompt' });
  const store = memoryFileHandleStore(handle);
  const back = await store.load();
  assert.equal(await ensureFilePermission(back, { request: false }), 'prompt');
  assert.equal(await ensureFilePermission(back), 'granted');
});

test('a handle whose file vanished reports denied rather than throwing', async () => {
  const broken = { kind: 'file', name: 'gone.json', queryPermission() { throw domError('NotFoundError', 'gone'); } };
  assert.equal(await ensureFilePermission(broken), 'denied');
});

test('a handle with no permission methods at all counts as granted', async () => {
  // showSaveFilePicker hands back a handle already authorised for writing;
  // older/simpler implementations expose no queryPermission at all.
  assert.equal(await ensureFilePermission(fakeFile()), 'granted');
});

test('a picker the browser refuses rejects with the refusal, not an empty result', async () => {
  const pickers = fakePickers({ throws: domError('SecurityError', 'blocked') });
  await assert.rejects(() => pickSaveFile(pickers, 'x'), /blocked/);
  await assert.rejects(() => pickOpenFile(pickers), /blocked/);
  await assert.rejects(() => pickDirectory(pickers), /blocked/);
});

test('a browser with no pickers says so instead of throwing something unreadable', async () => {
  await assert.rejects(() => pickSaveFile({}, 'x'), /no file picker/);
  await assert.rejects(() => pickOpenFile({}), /no file picker/);
  await assert.rejects(() => pickDirectory({}), /no folder picker/);
});

test('an open picker that returns nothing is an error, not a silent no-op', async () => {
  await assert.rejects(() => pickOpenFile({ showOpenFilePicker: async () => [] }), /no file chosen/);
});

// ───────────────────────────────────────── round trip
test('a document written to a file handle reopens unchanged', async () => {
  const original = docFile('Plant overview', [page('p1', 'Overview', 'Intake'), page('p2', 'Detail', 'Pump')]);
  const handle = fakeFile('Plant overview.json');
  await writeFileHandle(handle, diagramFileToJson(original));

  const parsed = jsonToDiagramFile(await readFileHandle(handle));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.file.title, 'Plant overview');
  assert.deepEqual(parsed.file.pages.map((p) => p.name), ['Overview', 'Detail']);
  assert.equal(parsed.file.pages[0].doc.nodes.n1.text, 'Intake');
  assert.equal(parsed.file.pages[1].doc.nodes.n1.text, 'Pump');
  assert.equal(parsed.file.activePageId, 'p1');

  // "Unchanged" has to hold for the content on every lap, and for the bytes
  // once the document has been through the loader once. It cannot hold for the
  // bytes of the *first* lap: the loader fills in defaults this fixture omits
  // (canvas size, layers, theme) — and, measured here, the first save also
  // reorders the theme keys. From the second save on, the file is a fixed
  // point, which is what matters for a file the user keeps re-saving.
  const laps = [diagramFileToJson(parsed.file)];
  for (let i = 0; i < 3; i += 1) {
    await writeFileHandle(handle, laps[laps.length - 1]);
    const back = jsonToDiagramFile(await readFileHandle(handle));
    assert.equal(back.ok, true, back.error);
    assert.deepEqual(back.file, parsed.file, 'the document itself never drifts');
    laps.push(diagramFileToJson(back.file));
  }
  assert.equal(laps[1], laps[2]);
  assert.equal(laps[2], laps[3]);
  assert.equal(await readFileHandle(handle), laps[2]);
});

test('a file written to a folder and one written to a handle are the same bytes', async () => {
  const file = docFile();
  const dir = fakeDirectory();
  const handle = fakeFile('Plant overview.json');
  await saveToFolder(dir, diagramFileToJson(file), { title: file.title });
  await writeFileHandle(handle, diagramFileToJson(file));
  assert.equal(dir._files.get('Plant overview.json').text, handle._text());
});

// ───────────────────────────────────────── one file per page
test('each page becomes a complete document that opens on its own', () => {
  const file = docFile('Plant', [page('p1', 'Overview', 'A'), page('p2', 'Detail', 'B')]);
  const out = pageFiles(file);
  assert.deepEqual(out.map((p) => p.name), ['Plant — Overview.json', 'Plant — Detail.json']);
  for (const p of out) {
    assert.equal(p.file.version, 2);
    assert.equal(p.file.pages.length, 1);
    assert.equal(p.file.activePageId, p.file.pages[0].id);
    const parsed = jsonToDiagramFile(JSON.stringify(p.file));
    assert.equal(parsed.ok, true, parsed.error);
    assert.equal(parsed.file.pages.length, 1);
  }
  assert.equal(out[1].file.pages[0].doc.nodes.n1.text, 'B');
});

test('a one-page document exports as itself, with no “— Page 1” nobody asked for', () => {
  assert.deepEqual(pageFileNames(docFile('Plant overview')), ['Plant overview.json']);
});

test('two pages with the same name cannot collide on disk', () => {
  const file = docFile('Plant', [page('p1', 'Overview', 'A'), page('p2', 'Overview', 'B')]);
  const names = pageFileNames(file);
  assert.deepEqual(names, ['Plant — Overview.json', 'Plant — Overview 2.json']);
  assert.equal(new Set(names).size, 2);
});

test('an export never lands on top of a file already in the folder', async () => {
  const dir = fakeDirectory('Diagrams', { 'Plant — Overview.json': '{"someone":"else"}' });
  const file = docFile('Plant', [page('p1', 'Overview', 'A'), page('p2', 'Detail', 'B')]);
  const out = pageFiles(file, await existingNames(dir));
  assert.equal(out[0].name, 'Plant — Overview 2.json');
  assert.equal(dir._files.get('Plant — Overview.json').text, '{"someone":"else"}');
});

test('page names that are illegal on a filesystem are made legal', () => {
  const file = docFile('Plant/rev 2', [page('p1', 'A:B', 'x'), page('p2', '', 'y')]);
  const names = pageFileNames(file);
  assert.deepEqual(names, ['Plant-rev 2 — A-B.json', 'Plant-rev 2 — Page 2.json']);
  for (const n of names) assert.equal(/[<>:"/\\|?*]/.test(n.slice(0, -5)), false, n);
});

test('every exported page survives a write-then-read cycle through a real folder', async () => {
  const dir = fakeDirectory();
  const file = docFile('Plant', [page('p1', 'Overview', 'A'), page('p2', 'Detail', 'B')]);
  for (const p of pageFiles(file)) await saveToFolder(dir, diagramFileToJson(p.file), { name: p.name, overwrite: true });
  assert.deepEqual(dir._names().sort(), ['Plant — Detail.json', 'Plant — Overview.json']);
  const back = jsonToDiagramFile(dir._files.get('Plant — Detail.json').text);
  assert.equal(back.ok, true);
  assert.equal(back.file.pages[0].doc.nodes.n1.text, 'B');
  assert.equal(back.file.title, 'Plant — Detail');
});
