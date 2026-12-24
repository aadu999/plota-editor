import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDeck } from '../src/present/deck.ts';
import { LAYOUT_ORDER, convertSlide, sampleSlide, withSlide, slideOfPage, currentDeckSpec, linesOf } from '../src/present/slideLayout.ts';
import { checkSlide } from '../src/present/spec.ts';
import { applyTemplate, builtInLook } from '../src/present/templateKit.ts';
import { LAYOUT_NAMES } from '../src/present/layouts.ts';

const deck = () => buildDeck({
  theme: 'aero',
  meta: { title: 'Plan', footer: 'Plan | 2027' },
  slides: [
    { layout: 'cover', title: 'The plan' },
    { layout: 'bullets', title: 'Why we move now', points: ['Costs grow every quarter', 'Customers ask for it', 'The team is ready'], notes: 'Say it slowly' },
    { layout: 'closing', title: 'Thank you' },
  ],
}).file;

test('the picker offers every layout, each with a valid sample', () => {
  assert.deepEqual([...LAYOUT_ORDER].sort(), [...LAYOUT_NAMES].sort());
  for (const l of LAYOUT_ORDER) {
    const errs = checkSlide(sampleSlide(l), 1).filter((i) => i.severity === 'error');
    assert.equal(errs.length, 0, `${l}: ${errs.map((e) => e.message).join('; ')}`);
  }
});

test('every layout converts to every other layout into a valid slide that builds', () => {
  for (const a of LAYOUT_ORDER) {
    for (const b of LAYOUT_ORDER) {
      const out = convertSlide(sampleSlide(a), b);
      assert.equal(out.layout, b);
      const errs = checkSlide(out, 1).filter((i) => i.severity === 'error');
      assert.equal(errs.length, 0, `${a} → ${b}: ${errs.map((e) => e.message).join('; ')}`);
      assert.doesNotThrow(() => buildDeck({ slides: [out] }), `${a} → ${b}`);
    }
  }
});

test('changing the layout carries the title, the notes and the points', () => {
  const s = convertSlide({ layout: 'bullets', title: 'Why we move now', points: ['Costs grow | every quarter', 'Customers ask for it'], notes: 'Say it' }, 'cards');
  assert.equal(s.title, 'Why we move now');
  assert.equal(s.notes, 'Say it');
  assert.deepEqual(s.items.map((i) => i.title), ['Costs grow', 'Customers ask for it']);
  assert.equal(s.items[0].body, 'every quarter');
  const t = convertSlide(s, 'timeline');
  assert.deepEqual(t.events.map((e) => e.title), ['Costs grow', 'Customers ask for it']);
  assert.deepEqual(linesOf(t).map((l) => l.title), ['Costs grow', 'Customers ask for it']);
});

test('withSlide re-lays out one page in place and keeps the source in step', () => {
  const f = deck();
  const target = f.pages[1];
  const keepId = target.id;
  const { file, pageId } = withSlide(f, target.id, convertSlide(slideOfPage(f, target.id), 'cards'));
  assert.equal(pageId, keepId);
  assert.equal(file.pages.length, 3);
  assert.equal(file.pages[1].id, keepId);
  assert.equal(slideOfPage(file, keepId).layout, 'cards');
  assert.deepEqual(currentDeckSpec(file).slides.map((s) => s.layout), ['cover', 'cards', 'closing']);
  assert.ok(Object.values(file.pages[1].doc.nodes).some((n) => typeof n.text === 'string' && n.text.includes('Costs grow')));
  // the other pages are untouched
  assert.equal(file.pages[0].doc.meta.slideIndex, 0);
  assert.equal(file.pages[2].name, f.pages[2].name);
});

test('withSlide inserts a new slide after the page, numbered where it sits', () => {
  const f = deck();
  const { file, pageId } = withSlide(f, f.pages[1].id, sampleSlide('kpis'), { insert: true });
  assert.equal(file.pages.length, 4);
  assert.equal(file.pages[2].id, pageId);
  assert.deepEqual(currentDeckSpec(file).slides.map((s) => s.layout), ['cover', 'bullets', 'kpis', 'closing']);
  assert.deepEqual(file.pages.map((p) => p.doc.meta.slideIndex), [0, 1, 3, 2]);
  assert.match(file.pages[2].name, /^03 · /);
});

test('undoing a page edit (its old slideIndex back) brings back its old slide, even in a reordered deck', () => {
  const f = deck();
  const moved = { ...f, pages: [f.pages[0], f.pages[2], f.pages[1]] };
  const target = moved.pages[2];
  const { file } = withSlide(moved, target.id, convertSlide(slideOfPage(moved, target.id), 'steps'));
  assert.equal(slideOfPage(file, target.id).layout, 'steps');
  // what Ctrl+Z does: the page's doc as it was before
  const undone = { ...file, pages: file.pages.map((p) => (p.id === target.id ? target : p)) };
  assert.equal(slideOfPage(undone, target.id).layout, 'bullets');
  assert.deepEqual(currentDeckSpec(undone).slides.map((s) => s.layout), ['cover', 'closing', 'bullets']);
});

test('a reordered deck keeps each page tied to its own slide, and Apply template follows the pages', () => {
  const f = deck();
  const moved = { ...f, pages: [f.pages[0], f.pages[2], f.pages[1]] };
  assert.equal(slideOfPage(moved, f.pages[2].id).layout, 'closing');
  assert.deepEqual(currentDeckSpec(moved).slides.map((s) => s.layout), ['cover', 'closing', 'bullets']);
  const res = applyTemplate(moved, builtInLook('aero'));
  assert.deepEqual(res.file.meta.deckSpec.slides.map((s) => s.layout), ['cover', 'closing', 'bullets']);
});

test('a hand-made page in a deck (no source) is read back from what it shows', () => {
  const f = deck();
  const extra = { id: 'p_hand', name: 'Hand', doc: { ...structuredClone(f.pages[1].doc), id: 'p_hand', meta: {} } };
  const g = { ...f, pages: [...f.pages, extra] };
  const spec = currentDeckSpec(g);
  assert.equal(spec.slides.length, 4);
  assert.ok(spec.slides[3].layout);
});

test('every new-slide sample draws clean in every theme (no lint warning at all)', async () => {
  const { THEME_IDS } = await import('../src/present/themes.ts');
  for (const t of THEME_IDS) for (const l of LAYOUT_ORDER) {
    const issues = buildDeck({ theme: t, slides: [sampleSlide(l)] }).issues.filter((i) => i.severity !== 'info');
    assert.deepEqual(issues.map((i) => `${i.code} ${i.message}`), [], `${t} / ${l}`);
  }
});

test('a layout change never adds an overflow, overlap, broken word or off-slide shape', () => {
  for (const a of LAYOUT_ORDER) for (const b of LAYOUT_ORDER) {
    const bad = buildDeck({ slides: [convertSlide(sampleSlide(a), b)] }).issues.filter((i) => ['OVERFLOW', 'OVERLAP', 'WORDBREAK', 'OFFSLIDE'].includes(i.code));
    assert.deepEqual(bad.map((i) => i.message), [], `${a} → ${b}`);
  }
});
