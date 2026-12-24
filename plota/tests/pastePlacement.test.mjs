/**
 * "When a diagram is imported or pasted it should go onto the canvas after the
 * kicker, and the canvas should resize accordingly." — `placeArrival` in
 * `io/pageFit.ts`, used by every paste and import door that merges a diagram.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { mergeDiagramContent } from '../src/io/mergeDiagramContent.ts';
import { placeArrival, AUTO_MARGIN, ARRIVAL_GAP, nodesBounds } from '../src/io/pageFit.ts';
import { routedExtent } from '../src/layout/routedMetrics.ts';
import { BANNER_H } from '../src/branding/model.ts';
import { FIXTURES } from './corpus/fixtures.mjs';

const blank = (extra = {}) => ({
  id: 'd', version: 1, title: 'Untitled', width: 1400, height: 900, banner: true,
  nodes: {}, edges: {}, order: [], layers: [{ id: 'base', name: 'Base', visible: true, locked: false }],
  theme: mermaidToDoc(FIXTURES[0].src).doc.theme, autoPage: { on: true, baseW: 1400, baseH: 900 }, ...extra,
});
const chart = (id) => mermaidToDoc(FIXTURES.find((f) => f.id === id).src).doc;

test('onto an empty page: after the banner, at the margin, and the page fits the drawing', () => {
  for (const id of ['chain', 'ecommerce', 'aircraft']) {
    const doc = blank();
    // pasted while the view was scrolled far away
    const added = mergeDiagramContent(doc, chart(id), { x: 3000, y: 2500 });
    assert.equal(placeArrival(doc, added, BANNER_H, { extent: routedExtent }), 'fitted');
    const b = nodesBounds(doc, added.nodes);
    assert.equal(Math.round(b.x), AUTO_MARGIN, `${id}: left edge`);
    assert.equal(Math.round(b.y), BANNER_H + AUTO_MARGIN, `${id}: starts after the banner`);
    const far = routedExtent(doc);
    assert.ok(doc.width >= far.x + AUTO_MARGIN - 1 && doc.height >= far.y + AUTO_MARGIN - 1, `${id}: everything drawn is on the page`);
    assert.ok(doc.height <= Math.max(b.y + b.h, far.y) + AUTO_MARGIN + 1, `${id}: no empty band below (${doc.height})`);
    assert.deepEqual([doc.autoPage.baseW, doc.autoPage.baseH], [doc.width, doc.height], `${id}: the automatic page re-bases`);
  }
});

test('a small chart shrinks a new 1400 × 900 page instead of sitting in its corner', () => {
  const doc = blank();
  const added = mergeDiagramContent(doc, chart('chain'), { x: 700, y: 450 });
  placeArrival(doc, added, BANNER_H, { extent: routedExtent });
  assert.ok(doc.height < 900, `page ${doc.width}×${doc.height}`);
});

test('without a banner the drawing starts one margin from the top', () => {
  const doc = blank({ banner: false });
  const added = mergeDiagramContent(doc, chart('chain'), { x: 0, y: 0 });
  placeArrival(doc, added, BANNER_H);
  assert.equal(Math.round(nodesBounds(doc, added.nodes).y), AUTO_MARGIN);
});

test('onto a page with a drawing: below it, left-aligned, nothing overlaps, the page grows', () => {
  const doc = blank();
  const first = mergeDiagramContent(doc, chart('chain'), { x: 700, y: 450 });
  placeArrival(doc, first, BANNER_H, { extent: routedExtent });
  const before = nodesBounds(doc, first.nodes);
  const second = mergeDiagramContent(doc, chart('tree'), { x: 700, y: 450 });
  assert.equal(placeArrival(doc, second, BANNER_H), 'below');
  const b = nodesBounds(doc, second.nodes);
  assert.equal(Math.round(b.x), Math.round(before.x), 'left-aligned with the drawing');
  assert.equal(Math.round(b.y), Math.round(before.y + before.h + ARRIVAL_GAP), 'one gap below it');
  // the existing drawing did not move
  assert.deepEqual(nodesBounds(doc, first.nodes), before);
});

test('a drop at the pointer stays where it was dropped', () => {
  const doc = blank();
  const first = mergeDiagramContent(doc, chart('chain'), { x: 700, y: 450 });
  placeArrival(doc, first, BANNER_H);
  const second = mergeDiagramContent(doc, chart('tree'), { x: 900, y: 1600 });
  const at = nodesBounds(doc, second.nodes);
  assert.equal(placeArrival(doc, second, BANNER_H, { dropped: true }), 'dropped');
  assert.deepEqual(nodesBounds(doc, second.nodes), at);
});

test('every paste and import door seats what arrives with placeArrival', () => {
  for (const f of ['src/ui/Shell.tsx', 'src/ui/exporters.ts']) {
    const text = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
    const merges = [...text.matchAll(/mergeDiagramContent\(/g)].length;
    const seats = [...text.matchAll(/placeArrival\(/g)].length;
    assert.ok(merges > 0 && seats >= merges, `${f}: ${merges} merges, ${seats} placeArrival calls`);
  }
});
