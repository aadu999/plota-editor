// The guided tour of a slide: whole items (box, icon and words together), in
// reading order, on every layout. A card's words are shapes of their own on a
// slide; they once stayed dimmed while the empty card was lit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildDeck } from '../src/present/deck.ts';
import { deckToHtml } from '../src/present/deckHtml.ts';
import { layoutSample } from '../src/present/layoutSamples.ts';
import { buildTour } from '../src/present/motion/tour.ts';

const NAMES = [...readFileSync(new URL('../src/present/layoutSamples.ts', import.meta.url), 'utf8').matchAll(/^  (\w+): \{/gm)].map((m) => m[1]).filter((n) => layoutSample(n));
const page = (layout, theme = 'studio') => buildDeck({ theme, slides: [layoutSample(layout)] }).file.pages[0].doc;
const titles = (layout) => buildTour(page(layout)).filter((s) => s.kind === 'stop').map((s) => s.title);

test('on every layout and in light and dark themes, what is written on a lit card is lit with it', () => {
  assert.ok(NAMES.length >= 26);
  for (const theme of ['studio', 'midnight']) for (const name of NAMES) {
    const doc = page(name, theme);
    const frame = Object.values(doc.nodes).find((n) => n.meta?.role === 'slide-frame');
    for (const s of buildTour(doc)) {
      if (!s.nodes.length) continue;
      const lit = new Set(s.nodes);
      assert.ok(s.keep.includes(frame.id), `${name}: the slide's background stays`);
      assert.ok(s.title, `${name}: a stop has a title`);
      assert.ok(!/^(\d{1,2}|[A-Z]{1,2})$/.test(s.title), `${name}: "${s.title}" is a marker, not a title`);
      for (const c of s.nodes.map((id) => doc.nodes[id])) {
        if (c.meta?.role || c.kind !== 'rect' || !c.style?.fill || c.style.fill === 'none') continue;
        for (const n of Object.values(doc.nodes)) {
          if (!n.text || n.x < c.x || n.y < c.y || n.x + n.w > c.x + c.w || n.y + n.h > c.y + c.h) continue;
          assert.ok(lit.has(n.id), `${name} (${theme}), "${s.title}": "${n.text}" stays dimmed on a lit card`);
        }
      }
    }
  }
});

test('stops go in reading order, the conclusion last', () => {
  assert.deepEqual(titles('cards'), ['First idea', 'Second idea', 'Third idea', 'State the conclusion the audience should remember.']);
  assert.deepEqual(titles('timeline'), ['Kick-off', 'First version', 'Feedback round', 'Ready', 'Launch']);
  assert.deepEqual(titles('steps'), ['Write the draft', 'Gather feedback', 'Revise', 'Decide']);
  assert.deepEqual(titles('matrix'), ['Quick win', 'Big project', 'Small task', 'Avoid']);
  assert.deepEqual(titles('dashboard'), ['210k · Sales', '+18% · Growth', '94% · Retention', 'Sales by month', 'Sales by region']);
  assert.deepEqual(titles('table').slice(1, 4), ['Option A', 'Option B', 'Option C']);
  assert.equal(titles('bullets').length, 5);
  assert.equal(titles('kpis')[0], '120 · Customers');
});

test('a stop is captioned by what its card says; one idea set as text is seen whole', () => {
  const [, first] = buildTour(page('cards'));
  assert.equal(first.caption, 'What it is and the result it brings, in one or two lines.');
  const process = buildTour(page('process')).find((s) => s.kind === 'path');
  assert.equal(process.title, 'Request → Review');
  assert.equal(process.caption, 'Who checks it and against what');
  for (const l of ['cover', 'statement', 'quote', 'section']) assert.equal(buildTour(page(l)).length, 1, l);
});

test('the HTML deck tours content slides too, and keeps their background', () => {
  const html = deckToHtml(buildDeck({ slides: [layoutSample('cover'), layoutSample('cards')] }).file);
  const [cover, cards] = JSON.parse(/id="plota-deck">([^<]*)</.exec(html)[1]).slides;
  assert.equal(cover.tour, undefined);
  assert.equal(cards.tour.length, 6);
  assert.ok(cards.tour[1].keep.length >= 1);
});

test('an agent directs the tour by naming cards: the whole card is lit, in the order it chose', () => {
  const doc = buildDeck({ slides: [{ ...layoutSample('kpis'), tour: { stops: [
    { focus: ['Open risks'], caption: 'Start with what could go wrong' }, { focus: ['Customers', 'Retention'] },
  ] } }] }).file.pages[0].doc;
  const [risk, both] = buildTour(doc);
  assert.equal(risk.caption, 'Start with what could go wrong');
  assert.equal(risk.title, '2 · Open risks');
  assert.ok(risk.nodes.length >= 4);
  assert.ok(both.nodes.length >= 8);
});
