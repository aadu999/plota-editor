/**
 * The page versus what is on it.
 *
 * Two defects were reported as one ("the blank area appears" in exports), and
 * they are opposite drifts of the same quantity: a page larger than its
 * content exports the empty remainder, and a shape past the page is dropped
 * from the file with no warning. Both were measured on the real templates
 * before this module existed — see the header of `src/io/pageFit.ts`.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  contentBounds, diagnosePage, pageNotice, MIN_PAGE, DEFAULT_MARGIN,
} from '../src/io/pageFit.ts';

const node = (id, x, y, w = 100, h = 60, extra = {}) => ({
  id, kind: 'process', x, y, w, h, text: id, layer: 'base', ...extra,
});
const doc = (width, height, nodes) => ({
  id: 'd', version: 1, title: 't', width, height,
  nodes: Object.fromEntries(nodes.map((n) => [n.id, n])),
  edges: {}, order: nodes.map((n) => n.id), theme: { node: {}, edge: {} },
});

test('content bounds are the union of the visible shapes', () => {
  const b = contentBounds(doc(1000, 800, [node('a', 100, 100), node('b', 300, 500, 200, 100)]));
  assert.deepEqual(b, { x: 100, y: 100, w: 400, h: 500 });
});

test('a hidden shape is not content — it is not exported either', () => {
  const b = contentBounds(doc(1000, 800, [node('a', 100, 100), node('h', 900, 700, 50, 50, { hidden: true })]));
  assert.deepEqual(b, { x: 100, y: 100, w: 100, h: 60 });
});

test('an empty page is reported as empty, not as 100% blank', () => {
  const d = diagnosePage(doc(1000, 800, []));
  assert.equal(d.blocked, 'empty');
  assert.equal(d.suggestion, null);
  assert.equal(d.fits, false);
  assert.equal(pageNotice(d), '', 'nothing to say about a blank new page');
});

test('dead space is measured as exactly what a fit would remove', () => {
  // content occupies 200×560 of a 700×1100 page, so a fit reclaims 85% of it
  const d = diagnosePage(doc(700, 1100, [node('a', 100, 100), node('b', 100, 500)]));
  assert.ok(d.blank > 0.85 && d.blank < 0.86, `blank ${d.blank}`);
  assert.equal(d.clipped, 0);
  assert.match(pageNotice(d), /85% of the page is empty/);
  assert.deepEqual(d.suggestion, { w: 200 + DEFAULT_MARGIN, h: 560 + DEFAULT_MARGIN });
  assert.equal(d.fits, true);
});

test('a shape past the page is reported as clipped, because the export drops it', () => {
  const d = diagnosePage(doc(1095, 1058, [node('a', 150, 110), node('stray', 1050, 1400)]));
  assert.equal(d.clipped, 1);
  assert.match(pageNotice(d), /^1 shape extends past the 1095×1058 page/);
  assert.match(pageNotice(d), /cut off/);
  assert.ok(d.suggestion.h >= 1460, `fit must cover the stray shape, got ${d.suggestion.h}`);
});

test('clipping is reported ahead of dead space — it loses work, the other only wastes paper', () => {
  const d = diagnosePage(doc(600, 2000, [node('a', 10, 10), node('b', 700, 20)]));
  assert.ok(d.clipped >= 1);
  assert.ok(d.blank >= 0.12, 'this page is also mostly empty');
  assert.match(pageNotice(d), /cut off/, 'the message names the loss, not the waste');
});

test('content above or left of the origin is refused, not silently moved', () => {
  const d = diagnosePage(doc(800, 600, [node('a', -40, 100)]));
  assert.equal(d.blocked, 'negative');
  assert.equal(d.suggestion, null, 'resizing the page cannot reach it');
  assert.equal(d.fits, false);
  assert.match(pageNotice(d), /Move them/);
});

test('a page that already fits says nothing at all', () => {
  // both dimensions above MIN_PAGE, so the clamp is not what settles it
  const d = diagnosePage(doc(400 + DEFAULT_MARGIN, 360 + DEFAULT_MARGIN, [node('a', 100, 100, 300, 260)]));
  assert.equal(d.clipped, 0);
  assert.equal(d.fits, false);
  assert.equal(pageNotice(d), '');
});

test('a suggestion is never smaller than a usable page', () => {
  const d = diagnosePage(doc(4000, 4000, [node('tiny', 0, 0, 10, 10)]));
  assert.equal(d.suggestion.w, MIN_PAGE);
  assert.equal(d.suggestion.h, MIN_PAGE);
});

test('the margin is honoured and settles in one pass', () => {
  const one = diagnosePage(doc(900, 900, [node('a', 100, 100)]), 40);
  assert.deepEqual(one.suggestion, { w: 240, h: 200 });
  // applying the suggestion must leave a page that no longer wants fitting
  const settled = diagnosePage(doc(one.suggestion.w, one.suggestion.h, [node('a', 100, 100)]), 40);
  assert.equal(settled.fits, false, 'fit is idempotent');
  assert.equal(settled.clipped, 0);
});
