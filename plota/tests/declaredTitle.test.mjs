/**
 * The name a document declares, from the paste to the page.
 *
 * Reported as "if mermaid has title the title shall get updated". The reader
 * was never at fault: `stripFrontMatter` has always parsed `title:` and
 * `titled()` has always written it onto `doc.title`. It was the paste that
 * dropped it. `docToImported` carries the title onto `ImportedDiagram`, and
 * then the merge path in `Shell.tsx` reads `nodes`, `edges` and `order` off it
 * and nothing else — so pasting
 *
 *     ---
 *     title: User authentication flow
 *     ---
 *     graph LR
 *       …
 *
 * onto a blank canvas gave eight correct shapes on a page still called
 * "Untitled diagram".
 *
 * The first fix was a plain first-to-speak rule, like `adoptDeclaredAxis`, and
 * it was too strict by exactly one case — reported straight away as "the title
 * updates only once; if I paste something else with a title it doesn't get
 * updated". Quite right: a name a *previous paste* chose is not somebody's
 * work, it is the last import's guess, and the next import's guess should
 * replace it.
 *
 * So there are three states, not two, and the middle one is the whole point:
 * unnamed, named by an import, named by a person. The first two are
 * replaceable and the third never is. `meta.titleFromImport` is what tells the
 * second from the third, and `clearImportedTitle` — called from every path that
 * edits the title by hand — is what moves a document from the second to the
 * third. Most of these tests are about that boundary.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { importClipboardDiagram } from '../src/io/importClipboard.ts';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import {
  adoptDeclaredTitle, clearImportedTitle, isUnnamed, FALLBACK_TITLE,
} from '../src/workspace/names.ts';

const TITLED = `---
title: User authentication flow
---
graph LR
  User[User] --> Login[Login Page]
  Login --> Dashboard[Dashboard]`;

const UNTITLED = 'graph LR\n  A --> B';

// ───────────────────────────────────────────── what counts as unnamed

test('the fallback names every part of the app settles on are all unnamed', () => {
  // Four places invent a title when nobody supplied one and they do not agree
  // on the wording: `emptyDoc` and the deserialiser say "Untitled diagram",
  // `emptyDiagram` says "Pasted diagram", the Mermaid reader says "Imported
  // flowchart". Any of them means the same thing, and missing one would make
  // a titled paste silently do nothing.
  for (const t of [FALLBACK_TITLE, 'Pasted diagram', 'Imported flowchart',
                   'Imported sequence', 'Pasted SVG']) {
    assert.equal(isUnnamed(t), true, `"${t}" should count as unnamed`);
    assert.equal(isUnnamed(t.toUpperCase()), true, 'and case must not matter');
  }
  assert.equal(isUnnamed(undefined), true);
  assert.equal(isUnnamed(''), true);
  assert.equal(isUnnamed('   '), true);
});

test('a name a person chose is not unnamed', () => {
  assert.equal(isUnnamed('Q3 rollout'), false);
  assert.equal(isUnnamed('Untitled diagram 2'), false,
    'a numbered copy is a name somebody kept — only the bare fallback is free');
});

// ───────────────────────────────────────────── unnamed, imported, or yours

test('arriving content names a sheet nobody has named', () => {
  const doc = { title: FALLBACK_TITLE };
  assert.equal(adoptDeclaredTitle(doc, { title: 'User authentication flow' }), true);
  assert.equal(doc.title, 'User authentication flow');
});

test('the second titled paste replaces the name the first one chose', () => {
  // Reported: "the title updates only once; if I paste something else with a
  // title it doesn't get updated". The first version of this rule was a plain
  // first-to-speak and was too strict by exactly this case — a name a previous
  // paste chose is not somebody's work, it is the last import's guess.
  const doc = { title: FALLBACK_TITLE, meta: {} };
  assert.equal(adoptDeclaredTitle(doc, { title: 'User authentication flow' }), true);
  assert.equal(adoptDeclaredTitle(doc, { title: 'Parcel Delivery' }), true);
  assert.equal(doc.title, 'Parcel Delivery');
  assert.equal(adoptDeclaredTitle(doc, { title: 'Data flow diagram' }), true,
    'and the third, and the tenth — there is no "once"');
  assert.equal(doc.title, 'Data flow diagram');
});

test('arriving content does not rename work the user has already titled', () => {
  const doc = { title: 'Q3 rollout' };
  assert.equal(adoptDeclaredTitle(doc, { title: 'User authentication flow' }), false,
    'pasting a titled fragment into a named diagram must not rename it');
  assert.equal(doc.title, 'Q3 rollout');
});

test('naming it by hand ends the paste\u2019s claim on it', () => {
  // This is what keeps the two halves apart. Without it, "replaceable" would
  // mean "replaceable forever", and a paste would overwrite a name somebody
  // typed — the exact failure the rule exists to prevent.
  const doc = { title: FALLBACK_TITLE, meta: {} };
  adoptDeclaredTitle(doc, { title: 'User authentication flow' });
  clearImportedTitle(doc);                     // the toolbar field, the Inspector
  doc.title = 'Q3 rollout';
  assert.equal(adoptDeclaredTitle(doc, { title: 'Parcel Delivery' }), false);
  assert.equal(doc.title, 'Q3 rollout');
});

test('clearing a name nobody imported is harmless', () => {
  const doc = { title: 'Q3 rollout' };
  clearImportedTitle(doc);
  clearImportedTitle({});
  assert.equal(doc.title, 'Q3 rollout');
});

test('content with no name of its own leaves the sheet alone', () => {
  const doc = { title: FALLBACK_TITLE };
  assert.equal(adoptDeclaredTitle(doc, { title: 'Pasted diagram' }), false,
    'a fallback name is not a declaration and must not be adopted');
  assert.equal(adoptDeclaredTitle(doc, { title: '   ' }), false);
  assert.equal(adoptDeclaredTitle(doc, {}), false);
  assert.equal(adoptDeclaredTitle(doc, undefined), false);
  assert.equal(doc.title, FALLBACK_TITLE);
});

test('a sheet with no title at all accepts one', () => {
  const doc = {};
  assert.equal(adoptDeclaredTitle(doc, { title: 'Parcel delivery' }), true);
  assert.equal(doc.title, 'Parcel delivery');
});

test('an adopted name is marked as adopted, and a typed one is not', () => {
  const doc = {};
  adoptDeclaredTitle(doc, { title: 'Parcel delivery' });
  assert.equal(doc.meta.titleFromImport, true,
    'the mark is what lets the next paste replace it');
  clearImportedTitle(doc);
  assert.equal(doc.meta.titleFromImport, undefined);
});

test('the adopted name is trimmed', () => {
  const doc = {};
  adoptDeclaredTitle(doc, { title: '  Spaced out  ' });
  assert.equal(doc.title, 'Spaced out');
});

// ───────────────────────────────────────────── end to end

test('front matter reaches the paste payload', async () => {
  const r = await importClipboardDiagram(TITLED);
  assert.ok(r.ok, 'the paste should import');
  assert.equal(r.diagram.title, 'User authentication flow',
    'ImportedDiagram must carry the declared name');
});

test('pasting a titled chart onto a blank canvas names the page', async () => {
  const r = await importClipboardDiagram(TITLED);
  const page = { title: FALLBACK_TITLE, meta: {} };
  assert.equal(adoptDeclaredTitle(page, r.diagram), true);
  assert.equal(page.title, 'User authentication flow');
});

test('pasting an untitled chart leaves the page name alone', async () => {
  const r = await importClipboardDiagram(UNTITLED);
  const page = { title: FALLBACK_TITLE, meta: {} };
  assert.equal(adoptDeclaredTitle(page, r.diagram), false);
  assert.equal(page.title, FALLBACK_TITLE);
});

test('the reader itself has always known the title — this was a paste bug', () => {
  // Worth pinning, because it says where the fix does *not* belong: if this
  // ever fails, the front-matter parser regressed and `adoptDeclaredTitle`
  // is not the thing to change.
  assert.equal(mermaidToDoc(TITLED).doc.title, 'User authentication flow');
  assert.equal(mermaidToDoc(UNTITLED).doc.title, 'Imported flowchart');
});

test('the declared title and the declared axis both survive one paste', async () => {
  const r = await importClipboardDiagram(TITLED);
  assert.equal(r.diagram.title, 'User authentication flow');
  assert.equal(r.diagram.direction, 'LR',
    'the two declarations travel on the same payload and are easy to drop together');
});
