import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DIAGRAM_EXT, FALLBACK_TITLE, diagramFileName, isDiagramFileName, safeStem,
  stripExt, titleFromFileName, uniqueFileName,
} from '../src/workspace/names.ts';

test('a title becomes a filename a person can read in a file manager', () => {
  assert.equal(diagramFileName('Plant overview'), 'Plant overview.json');
  assert.equal(diagramFileName('Order flow — v2'), 'Order flow — v2.json');
});

test('characters no filesystem accepts are replaced, spaces are kept', () => {
  assert.equal(safeStem('a/b\\c:d*e?f"g<h>i|j'), 'a-b-c-d-e-f-g-h-i-j');
  assert.equal(safeStem('two   spaces'), 'two spaces');
});

test('names that would vanish or hide are made safe', () => {
  assert.equal(safeStem(''), FALLBACK_TITLE);
  assert.equal(safeStem('   '), FALLBACK_TITLE);
  assert.equal(safeStem('///'), '---');
  assert.equal(safeStem('.hidden'), 'hidden');
  // Windows drops trailing dots and spaces, so we drop them first and the name
  // we ask for is the name that appears
  assert.equal(safeStem('Draft...'), 'Draft');
  assert.equal(safeStem('Draft   '), 'Draft');
  // and it still refuses these, extension or not
  assert.equal(diagramFileName('CON'), 'CON-diagram.json');
  assert.equal(diagramFileName('lpt1'), 'lpt1-diagram.json');
});

test('very long titles are cut to something a filesystem will take', () => {
  const name = diagramFileName('x'.repeat(400));
  assert.ok(name.length <= 80 + DIAGRAM_EXT.length, name.length);
  assert.ok(name.endsWith('.json'));
});

test('deriving a filename is idempotent', () => {
  assert.equal(diagramFileName('Plant overview.json'), 'Plant overview.json');
  assert.equal(diagramFileName(diagramFileName('Plant overview')), 'Plant overview.json');
  assert.equal(stripExt('Plant overview.JSON'), 'Plant overview');
});

test('the list shows the filename without its extension', () => {
  assert.equal(titleFromFileName('Plant overview.json'), 'Plant overview');
  assert.equal(titleFromFileName('.json'), FALLBACK_TITLE);
});

test('only plain .json files are listed', () => {
  assert.equal(isDiagramFileName('a.json'), true);
  assert.equal(isDiagramFileName('a.JSON'), true);
  assert.equal(isDiagramFileName('a.svg'), false);
  assert.equal(isDiagramFileName('.DS_Store'), false);
  assert.equal(isDiagramFileName('.hidden.json'), false);
});

test('a clash gets the next free number, never a silent overwrite', () => {
  const folder = ['Plant overview.json'];
  assert.equal(uniqueFileName('Plant overview.json', folder), 'Plant overview 2.json');
  folder.push('Plant overview 2.json');
  assert.equal(uniqueFileName('Plant overview.json', folder), 'Plant overview 3.json');
});

test('numbering continues from a name that is already numbered', () => {
  const folder = ['Plan 2.json', 'Plan 3.json'];
  assert.equal(uniqueFileName('Plan 2.json', folder), 'Plan 4.json');
});

test('collisions are case-insensitive, because macOS and Windows are', () => {
  assert.equal(uniqueFileName('Plant Overview.json', ['plant overview.json']), 'Plant Overview 2.json');
});

test('the file already open keeps its own name', () => {
  const folder = ['Plant overview.json', 'Other.json'];
  assert.equal(uniqueFileName('Plant overview.json', folder, 'Plant overview.json'), 'Plant overview.json');
  assert.equal(uniqueFileName('Other.json', folder, 'Plant overview.json'), 'Other 2.json');
});

test('a free name is returned unchanged', () => {
  assert.equal(uniqueFileName('New.json', ['Old.json']), 'New.json');
  assert.equal(uniqueFileName('New.json', []), 'New.json');
});
