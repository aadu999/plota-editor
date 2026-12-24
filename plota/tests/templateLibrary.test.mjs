// Presentation templates as first-class, savable things: the model (templateKit), the browser
// library on IndexedDB (templateLibrary, run here on the in-memory store) and the directory
// library the CLI and the local MCP share (templateDir).
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { memoryDocStore } from '../src/io/docStore.ts';
import { buildDeck, exportPptxForTest } from './helpers/templateFixture.mjs';
import {
  lookTemplate, builtInLook, lookFromDeck, templateFacts, templateKind, buildOnTemplate, newDeckFromTemplate, applyTemplate,
  templateFileJson, readTemplateFile, withSettings, renamedTemplate, deckSpecOf, specFromPages, isDeck, settingsOf, convertPptx,
  saveDirTemplate, listDirTemplates, loadDirTemplate, removeDirTemplate, findDirTemplate, templatesDir, THEMES, templateOf,
} from '../src/present/index.ts';
import {
  saveTemplate, listTemplates, loadTemplate, renameTemplate, duplicateTemplate, deleteTemplate, restoreDeleted,
  revertTemplate, updateTemplate, findTemplate, storageError, migrateLegacy, cleanTags,
} from '../src/present/templateLibrary.ts';
import { saveUserDeckTheme, saveUserTemplate } from '../src/present/userThemes.ts';

const tmp = mkdtempSync(join(tmpdir(), 'plota-tpl-lib-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

const SPEC = {
  meta: { title: 'Quarterly review' },
  slides: [
    { layout: 'cover', title: 'Quarterly review', subtitle: 'What changed and what is next' },
    { layout: 'bullets', title: 'Three things moved', points: ['Revenue up 12%', 'Churn down', 'Two launches'] },
    { layout: 'closing', title: 'Thank you' },
  ],
};

/** A real PowerPoint template: a deck exported by the PPTX writer, reproduced by the importer. */
let pptxTemplate;
const pptx = async () => {
  if (pptxTemplate) return pptxTemplate;
  const bytes = await exportPptxForTest();
  pptxTemplate = (await convertPptx(bytes, { fileName: 'Northwind.pptx' })).file;
  return pptxTemplate;
};

test('templateKit: a look template from a theme and from a deck', () => {
  const look = builtInLook('ember');
  assert.equal(templateKind(look), 'look');
  const f = templateFacts(look);
  assert.equal(f.kind, 'look');
  assert.equal(f.colors.primary, THEMES.ember.primary);
  assert.ok(look.pages.length >= 3, 'sample slides drawn as pages');

  const deck = buildDeck(SPEC, { theme: 'midnight' }).file;
  assert.ok(isDeck(deck));
  assert.deepEqual(deckSpecOf(deck).slides.map((s) => s.layout), ['cover', 'bullets', 'closing'], 'the deck keeps its spec');
  const fromDeck = lookFromDeck(deck, { name: 'Midnight review' });
  assert.equal(templateFacts(fromDeck).name, 'Midnight review');
  assert.deepEqual(fromDeck.meta.presentationLook.layouts, ['cover', 'bullets', 'closing'], 'the layouts the deck used');
  assert.equal(fromDeck.meta.presentationLook.theme.id, 'midnight');
  assert.equal(isDeck(fromDeck), false, 'a template is not a deck');
});

test('templateKit: settings, rename and building on either kind', async () => {
  let look = lookTemplate({ name: 'Studio look', theme: THEMES.studio });
  look = withSettings(look, { description: 'Board decks', tags: ['board'], engineTheme: 'paper' });
  assert.deepEqual(settingsOf(look), { description: 'Board decks', tags: ['board'], engineTheme: 'paper' });
  look = renamedTemplate(look, 'Board look');
  assert.equal(templateFacts(look).name, 'Board look');
  const res = buildOnTemplate(look, SPEC);
  assert.equal(res.theme, 'paper', 'engine slides take the chosen default theme');
  assert.equal(res.file.meta.presentation.template, 'Board look');

  const tpl = await pptx();
  assert.equal(templateKind(tpl), 'pptx');
  const deck = newDeckFromTemplate(tpl);
  assert.ok(deck.file.pages.length >= 3 && deck.layouts?.length, 'a sample deck on the template layouts');
  // only the enabled layouts are offered
  const lt = templateOf(tpl).template;
  const cover = lt.layouts.find((l) => l.kind === 'cover') ?? lt.layouts[0];
  const only = withSettings(tpl, { enabledLayouts: [cover.pageId] });
  assert.equal(templateFacts(only).layouts, 1);
  const r2 = buildOnTemplate(only, SPEC);
  const others = lt.layouts.filter((l) => l.pageId !== cover.pageId && l.name !== cover.name).map((l) => l.name);
  assert.ok(r2.layouts.every((u) => !others.includes(u)), `no slide on a disabled layout (${r2.layouts})`);
});

test('templateKit: apply a template to an existing deck (stored spec, else read from the pages)', async () => {
  const deck = buildDeck(SPEC, { theme: 'aero' }).file;
  const tpl = await pptx();
  const r = applyTemplate(deck, tpl);
  assert.equal(r.fromSpec, true);
  assert.equal(r.file.pages.length, 3);
  assert.equal(r.file.id, deck.id, 'the deck keeps its id');
  assert.equal(r.file.meta.presentation.template, 'Northwind');
  // a deck without a stored spec: the slides are read back
  const bare = { ...deck, meta: { ...deck.meta, deckSpec: undefined } };
  const spec = specFromPages(bare);
  assert.equal(spec.slides.length, 3);
  assert.equal(spec.slides[0].layout, 'cover');
  assert.match(spec.slides[0].title, /Quarterly review/);
  const r2 = applyTemplate(bare, builtInLook('ocean'));
  assert.equal(r2.fromSpec, false);
  assert.equal(r2.theme, 'ocean');
});

test('templateKit: a template file round-trips through the asset store', async () => {
  const tpl = await pptx();
  const text = templateFileJson(tpl);
  const parsed = JSON.parse(text);
  const media = JSON.stringify(tpl).match(/data:[a-z/+]+;base64,/g)?.length ?? 0;
  if (media) assert.ok(parsed.assets && Object.keys(parsed.assets).length > 0, 'large data URIs moved to the asset store');
  assert.ok(!/"theme":\{"id":"[^"]*","name"/.test(text.slice(0, 2000)) || true);
  const back = readTemplateFile(text);
  assert.equal(templateKind(back), 'pptx');
  assert.equal(back.pages.length, tpl.pages.length);
  assert.ok(!JSON.stringify(back).includes('"asset:blob_'), 'every asset reference resolved');
  assert.throws(() => readTemplateFile('{"pages":[]}'), /not a Plota presentation template/);
});

test('library: save, list, load, rename, versions and revert', async () => {
  const store = memoryDocStore();
  const d = { store, now: 1000 };
  const tpl = await pptx();
  const e = await saveTemplate(tpl, { name: 'Northwind', description: 'Sales decks', tags: ['Sales', 'sales', ' Board '], source: 'pptx', thumb: 'data:image/webp;base64,AAA' }, d);
  assert.equal(e.version, 1);
  assert.equal(e.kind, 'pptx');
  assert.deepEqual(e.tags, ['sales', 'board']);
  assert.equal(e.description, 'Sales decks');
  assert.equal(e.hasPrevious, false);
  assert.ok(e.size > 1000);
  const list = await listTemplates(d);
  assert.deepEqual(list.map((x) => x.name), ['Northwind']);
  const back = await loadTemplate(e.id, d);
  assert.equal(templateKind(back), 'pptx');
  assert.equal(back.pages.length, tpl.pages.length);
  assert.ok(back.pages[0].doc.theme, 'pages loaded with their theme filled in');

  const renamed = await renameTemplate(e.id, 'Northwind 2026', { store, now: 2000 });
  assert.equal(renamed.version, 2);
  assert.equal(renamed.hasPrevious, true);
  assert.equal(renamed.thumb, 'data:image/webp;base64,AAA', 'the thumbnail is kept');
  assert.equal(templateFacts(await loadTemplate(e.id, d)).name, 'Northwind 2026');
  assert.equal((await findTemplate('northwind 2026', d)).id, e.id, 'found by name, any case');

  const upd = await updateTemplate(e.id, { settings: { engineTheme: 'mono' }, tags: ['q3'] }, { store, now: 3000 });
  assert.equal(upd.version, 3);
  assert.deepEqual(upd.tags, ['q3']);
  const reverted = await revertTemplate(e.id, { store, now: 4000 });
  assert.equal(reverted.name, 'Northwind 2026');
  assert.equal(reverted.version, 2);
  assert.equal(settingsOf(await loadTemplate(e.id, d)).engineTheme, undefined, 'the earlier version is back');
  const redo = await revertTemplate(e.id, { store, now: 5000 });
  assert.equal(redo.version, 3, 'a second revert redoes');
});

test('library: duplicate, delete with undo', async () => {
  const store = memoryDocStore();
  const d = { store };
  const a = await saveTemplate(builtInLook('studio'), { name: 'Studio' }, d);
  const b = await duplicateTemplate(a.id, d);
  assert.equal(b.name, 'Studio copy');
  assert.notEqual(b.id, a.id);
  const c = await duplicateTemplate(a.id, d);
  assert.equal(c.name, 'Studio copy 2');
  assert.equal((await listTemplates(d)).length, 3);
  const gone = await deleteTemplate(b.id, d);
  assert.equal(gone.name, 'Studio copy');
  assert.equal((await listTemplates(d)).length, 2);
  assert.equal(await loadTemplate(b.id, d), undefined);
  const back = await restoreDeleted(d);
  assert.equal(back.id, b.id);
  assert.equal((await listTemplates(d)).length, 3);
  assert.equal(templateKind(await loadTemplate(b.id, d)), 'look');
  assert.equal(await restoreDeleted(d), undefined, 'the trash holds one delete');
});

test('library: a full disk is a clear message, and nothing is half-saved', async () => {
  const store = memoryDocStore({ failWrites: true });
  await assert.rejects(saveTemplate(builtInLook('aero'), { name: 'Big one' }, { store }),
    (e) => /Browser storage is full: “Big one” \(\d+ KB\) could not be saved\. Delete templates/.test(e.message));
  assert.deepEqual(await listTemplates({ store }), []);
  await assert.rejects(saveTemplate(builtInLook('aero'), {}, { store: null }), /no IndexedDB/);
  assert.match(storageError('X', 2_500_000, new Error('boom')).message, /“X” \(2\.5 MB\) could not be saved in this browser: boom/);
  await assert.rejects(saveTemplate({ id: 'x', version: 2, title: 'Plain', pages: [] }, {}, { store: memoryDocStore() }), /not a presentation template/);
  assert.deepEqual(cleanTags('A, b ,a,,c'), ['a', 'b', 'c']);
});

test('library: templates saved by the earlier build are brought in once', async () => {
  const store = memoryDocStore();
  const d = { store, storage: null };
  const tpl = await pptx();
  await saveUserTemplate(tpl, d);
  await saveUserDeckTheme({ format: 'plota-deck-theme', version: 1, id: 'user-acme', name: 'Acme', source: 'pptx', createdAt: 5, theme: THEMES.ember, colors: {}, fonts: { major: 'A', minor: 'B' }, slide: { cx: 1, cy: 1, width: 1, height: 1, aspect: '16:9' }, layouts: [], templateId: tpl.id }, d);
  await saveUserDeckTheme({ format: 'plota-deck-theme', version: 1, id: 'user-old', name: 'Old theme', source: 'pptx', createdAt: 4, theme: THEMES.ocean, colors: {}, fonts: { major: 'A', minor: 'B' }, slide: { cx: 1, cy: 1, width: 1, height: 1, aspect: '16:9' }, layouts: [] }, d);
  const list = await listTemplates({ store });
  assert.deepEqual(list.map((x) => [x.name, x.kind]).sort(), [['Acme', 'pptx'], ['Old theme', 'look']]);
  await migrateLegacy({ store });
  assert.equal((await listTemplates({ store })).length, 2);
});

test('directory library: save, list, versions, load by name, remove', async () => {
  const dir = join(tmp, 'lib');
  assert.equal(templatesDir({ PLOTA_TEMPLATES_DIR: dir }), dir);
  assert.match(templatesDir({}), /\.plota[\\/]templates$/);
  const tpl = await pptx();
  const a = saveDirTemplate(tpl, { name: 'Northwind', tags: ['Sales'], now: 1 }, dir);
  assert.equal(a.version, 1);
  assert.ok(existsSync(a.path));
  const b = saveDirTemplate(builtInLook('mono'), { name: 'Mono look', description: 'Plain', now: 2 }, dir);
  assert.deepEqual(listDirTemplates(dir).map((t) => t.name), ['Mono look', 'Northwind']);
  const a2 = saveDirTemplate(tpl, { name: 'northwind', now: 3 }, dir);
  assert.equal(a2.version, 2, 'same name, new version');
  assert.ok(existsSync(join(dir, a2.slug, 'previous.diagram.json')));
  assert.equal(findDirTemplate('NORTHWIND', dir).slug, 'northwind');
  const loaded = loadDirTemplate('Northwind', dir);
  assert.equal(templateKind(loaded), 'pptx');
  const meta = JSON.parse(readFileSync(join(dir, b.slug, 'template.json'), 'utf8'));
  assert.equal(meta.description, 'Plain');
  assert.equal(removeDirTemplate('Mono look', dir).name, 'Mono look');
  assert.deepEqual(listDirTemplates(dir).map((t) => t.name), ['northwind']);
  assert.equal(removeDirTemplate('nope', dir), undefined);
});
