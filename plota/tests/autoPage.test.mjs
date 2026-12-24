/**
 * The page sizes itself to the drawing.
 *
 * Two reported defects, one quantity: a shape dragged past the declared page
 * is on the canvas and absent from every export (measured on
 * `fig01-architecture-context`: a node moved to 1400,1500 on a 1050×922.6 page
 * left the export's viewBox at "0 0 1050 922.6" with the shape outside it),
 * and a page left over from a bigger diagram exports the empty remainder.
 *
 * The rule that ends both is stated in full at the foot of `src/io/pageFit.ts`.
 * This file asserts every clause of it, including the two that are easy to get
 * wrong: that the resize is part of the *same* undo step as the gesture that
 * caused it, and that a banner sized from the page cannot make the page grow
 * for ever.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { useEditor, emptyDoc } from '../src/engine/store.ts';
import {
  AUTO_MARGIN, AUTO_OUTLIER_GAP, AUTO_STEP, MIN_PAGE, autoPageExtent, autoPageTarget,
  bodyExtent, diagnosePage, pageNotice, growPageForNodes,
} from '../src/io/pageFit.ts';
import { docToSvg } from '../src/io/exportSvg.ts';
import { DEFAULT_EXPORT } from '../src/engine/types.ts';
import { THEME } from '../src/engine/theme.ts';
import { SKIP_WITHOUT_PACK } from './figurePack.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ed = () => useEditor.getState();

const node = (id, x, y, w = 160, h = 70, extra = {}) => ({
  id, kind: 'process', x, y, w, h, text: id, styleKey: 'process', layer: 'base', ...extra,
});

/** A fresh auto-sizing document with `nodes` on it and a clean history. */
function load(nodes = [], patch = {}) {
  const d = emptyDoc('auto page');
  for (const n of nodes) { d.nodes[n.id] = n; d.order.push(n.id); }
  Object.assign(d, patch);
  ed().loadDoc(d);
  return ed();
}

// ───────────────────────────────────────────── the pure rule
test('a page bigger than its content is left alone; content past it pushes it out', () => {
  const d = { width: 1400, height: 900, nodes: {} };
  assert.deepEqual(autoPageTarget(d, { w: 1400, h: 900 }), { w: 1400, h: 900 });

  d.nodes = { a: node('a', 100, 100) };
  assert.deepEqual(autoPageTarget(d, { w: 1400, h: 900 }), { w: 1400, h: 900 },
    'a small drawing does not shrink the page below the size the user chose');

  d.nodes = { a: node('a', 1500, 100) };
  const t = autoPageTarget(d, { w: 1400, h: 900 });
  assert.equal(t.w, Math.ceil((1660 + AUTO_MARGIN) / AUTO_STEP) * AUTO_STEP);
  assert.equal(t.h, 900, 'only the axis that overflowed moves');
  assert.ok(t.w >= 1660 + AUTO_MARGIN, 'the shape and its margin fit inside the new page');
});

test('the floor is the base, and never less than a page worth of pixels', () => {
  const d = { width: 300, height: 300, nodes: { a: node('a', 0, 0, 10, 10) } };
  assert.deepEqual(autoPageTarget(d, { w: 10, h: 10 }), { w: MIN_PAGE, h: MIN_PAGE });
});

test('applying the target twice changes nothing — the fit is idempotent', () => {
  const d = { width: 1400, height: 900, nodes: { a: node('a', 2000, 1400) } };
  const once = autoPageTarget(d, { w: 1400, h: 900 });
  const twice = autoPageTarget({ ...d, ...{ width: once.w, height: once.h } }, { w: 1400, h: 900 });
  assert.deepEqual(twice, once);
});

// ───────────────────────────────────────────── through the store
test('dragging a shape off the page grows the page, in one undo step', () => {
  const st = load([node('a', 100, 100)]);
  assert.deepEqual([st.doc.width, st.doc.height], [1400, 900]);

  // a drag is a run of quiet mutations sealed by one commit
  for (const x of [600, 1200, 1900]) ed().mutateQuiet((d) => { d.nodes.a.x = x; });
  ed().commit('Move');

  assert.equal(ed().doc.width, 2100, '1900 + 160 wide + a 40 margin, snapped to 20');
  assert.equal(ed().past.length, 1, 'the page resize is part of the move, not a second entry');
  assert.equal(diagnosePage(ed().doc).clipped, 0, 'nothing is clipped out of the export any more');

  ed().undo();
  assert.deepEqual([ed().doc.width, ed().doc.height, ed().doc.nodes.a.x], [1400, 900, 100],
    'one undo takes back both the move and the page it caused');
  ed().redo();
  assert.equal(ed().doc.width, 2100);
});

test('the grown page is what the export actually writes', () => {
  load([node('a', 100, 100)]);
  ed().mutate('Move', (d) => { d.nodes.a.x = 1900; d.nodes.a.y = 1500; });
  const doc = ed().doc;
  const svg = docToSvg(doc, { ...DEFAULT_EXPORT, includeHeader: false });
  assert.match(svg, new RegExp(`viewBox="0 0 ${doc.width} ${doc.height}"`));
  assert.ok(doc.width >= 1900 + 160 && doc.height >= 1500 + 70,
    'the shape that used to fall outside the file is inside it');
});

test('an inserted or pasted shape past the edge grows the page too', () => {
  load([node('a', 100, 100)]);
  const before = ed().past.length;
  ed().addNode('process', { x: 2400, y: 200 });
  assert.ok(ed().doc.width > 2400, `page grew to ${ed().doc.width}`);
  assert.equal(ed().past.length, before + 1, 'still one entry for the insert');
});

test('when the drawing retreats the page comes back to its natural size', () => {
  load([node('a', 100, 100)]);
  ed().mutate('Move out', (d) => { d.nodes.a.x = 2600; d.nodes.a.y = 1800; });
  assert.deepEqual([ed().doc.width, ed().doc.height], [2800, 1920]);
  ed().mutate('Move home', (d) => { d.nodes.a.x = 200; d.nodes.a.y = 200; });
  assert.deepEqual([ed().doc.width, ed().doc.height], [1400, 900], 'back to the default page');
});

test('the page never shrinks under the content', () => {
  load([node('a', 100, 100), node('big', 100, 100, 2600, 1700)]);
  ed().mutate('Nudge', (d) => { d.nodes.a.x = 120; });
  const { width, height } = ed().doc;
  assert.ok(width >= 2700 && height >= 1800, `${width}×${height} still holds the big shape`);
  assert.equal(diagnosePage(ed().doc).clipped, 0);
});

test('a shape that spans the page from its left edge is read as chrome', () => {
  // The documented cost of clause (6): anchored at x ≤ 0 and running past the
  // right edge is exactly what a banner looks like, and guessing the other way
  // makes the page ratchet. Nudge it off the edge and it is measured again.
  load([node('span', 0, 0, 2600, 300)]);
  ed().mutate('Nudge', (d) => { d.nodes.span.y = 10; });
  assert.equal(ed().doc.width, 1400, 'left alone while it spans the sheet');
  ed().mutate('Off the edge', (d) => { d.nodes.span.x = 40; });
  assert.ok(ed().doc.width >= 2640, `now measured: ${ed().doc.width}`);
});

test('a page the user sets by hand becomes the size it returns to', () => {
  load([node('a', 100, 100)]);
  ed().mutate('Canvas size', (d) => { d.width = 2000; d.height = 1200; });
  assert.deepEqual([ed().doc.autoPage.baseW, ed().doc.autoPage.baseH], [2000, 1200]);

  ed().mutate('Move out', (d) => { d.nodes.a.x = 2600; });
  assert.ok(ed().doc.width > 2600);
  ed().mutate('Move home', (d) => { d.nodes.a.x = 100; });
  assert.deepEqual([ed().doc.width, ed().doc.height], [2000, 1200],
    'it returns to the hand-set page, not to the 1400×900 it started life with');
});

test('dragging the page handle is never fought by the auto-fit', () => {
  load([node('a', 100, 100)]);
  // what Canvas.tsx does for a page-resize gesture
  for (const w of [1500, 1700, 1900]) ed().mutateQuiet((d) => { d.width = w; d.height = 1000; });
  ed().commit('Canvas size');
  assert.deepEqual([ed().doc.width, ed().doc.height], [1900, 1000]);
  assert.equal(ed().past.length, 1);
});

test('switching auto-sizing on adopts the page it finds as the size to return to', () => {
  // what the Inspector's toggle does to a document that arrived with its own
  // page — an import, or a figure whose author now wants it to follow the art
  const imported = { ...emptyDoc('imported'), width: 1050, height: 700, autoPage: undefined };
  imported.nodes.a = node('a', 100, 100);
  imported.order.push('a');
  ed().loadDoc(imported);
  ed().mutate('Move', (d) => { d.nodes.a.x = 2000; });
  assert.equal(ed().doc.width, 1050, 'off means off');

  ed().mutate('Auto-size page', (d) => {
    d.autoPage = { on: true, baseW: Math.round(d.width), baseH: Math.round(d.height) };
  });
  assert.deepEqual([ed().doc.autoPage.baseW, ed().doc.autoPage.baseH], [1050, 700]);
  assert.equal(ed().doc.width, 2200, 'and the shape that was hanging off the page is now on it');
  ed().mutate('Move home', (d) => { d.nodes.a.x = 100; });
  assert.deepEqual([ed().doc.width, ed().doc.height], [1050, 700], 'back to the page it had');
});

// ───────────────────────────────────────────── the feedback loop
test('a banner sized from the page cannot inflate the page for ever', () => {
  // the loop the A9 documents would create: the banner spans the sheet, so a
  // wider sheet is a wider banner, which — measured naively — asks for a wider
  // sheet again. Full-bleed chrome is therefore not measured.
  const banner = node('bn', 0, 0, 1400, 105, { kind: 'figBanner', styleKey: 'figBanner' });
  load([banner, node('a', 100, 300)]);

  const sizes = [];
  for (let i = 0; i < 12; i++) {
    // the derived pass every figure document runs: the banner follows the page
    ed().mutate('Sync banner', (d) => { d.nodes.bn.w = d.width; });
    sizes.push(ed().doc.width);
  }
  assert.deepEqual(new Set(sizes), new Set([1400]), 'fixed point on the first pass');

  // and the same once something really does push the page out
  ed().mutate('Move out', (d) => { d.nodes.a.x = 2000; });
  const grown = [];
  for (let i = 0; i < 12; i++) {
    ed().mutate('Sync banner', (d) => { d.nodes.bn.w = d.width; });
    grown.push(ed().doc.width);
  }
  assert.equal(new Set(grown).size, 1, `converged, not runaway: ${grown.join(',')}`);
  assert.equal(ed().doc.nodes.bn.w, ed().doc.width, 'and the banner still spans the page');
});

test('full-bleed chrome is excluded from the measurement, ordinary shapes are not', () => {
  const d = {
    width: 1000, height: 600,
    nodes: {
      bn: node('bn', 0, 0, 1000, 100),
      body: node('body', 40, 200, 500, 100),
      tall: node('tall', 0, 0, 30, 600),
    },
  };
  assert.deepEqual(autoPageExtent(d), { right: 540, bottom: 300 },
    'the full-width banner and the full-height rail set neither extent');
});

// ───────────────────────────────────────────── the hand-tuned figures
test('the 31 bundled figures do not opt in, and are never resized', { skip: SKIP_WITHOUT_PACK }, () => {
  const dir = path.join(ROOT, 'src/figures');
  const files = readdirSync(dir).filter((f) => /^fig\d+.*\.json$/.test(f));
  assert.equal(files.length, 31);

  for (const f of files) {
    const doc = JSON.parse(readFileSync(path.join(dir, f), 'utf8'));
    assert.equal(doc.autoPage, undefined, `${f} must not opt in to auto page sizing`);
    doc.theme = doc.theme ?? THEME;

    const [w, h] = [doc.width, doc.height];
    ed().loadDoc(doc);
    const first = Object.keys(ed().doc.nodes)[0];
    ed().mutate('Nudge', (d) => { d.nodes[first].x += 1; });
    assert.deepEqual([ed().doc.width, ed().doc.height], [w, h], `${f} kept its declared page`);

    // and even if such a figure were opted in, its full-bleed banner alone
    // would not move the page
    assert.deepEqual(
      autoPageTarget(doc, { w, h }), { w: Math.round(w), h: Math.round(h) },
      `${f} is already its own auto-fit fixed point`,
    );
  }
});

// ───────────────────────────────────────────── clause (7): the body, not the outlier
test('growth follows the body of the drawing and leaves an outlier behind', () => {
  const body = [node('a', 100, 100), node('b', 100, 300), node('c', 100, 500)];
  const far = node('far', 100 + 160 + AUTO_OUTLIER_GAP + 1, 300);
  const d = { width: 1400, height: 900, nodes: Object.fromEntries([...body, far].map((n) => [n.id, n])) };

  assert.equal(autoPageExtent(d).right, 260, 'the body ends where the three shapes end');
  assert.deepEqual(autoPageTarget(d, { w: 1400, h: 900 }), { w: 1400, h: 900 },
    'and one shape 600 px out into blank page does not drag the sheet after it');

  const dg = diagnosePage({ ...d, nodes: d.nodes });
  assert.equal(dg.clipped, 0, 'this one still fits — it is beyond the body, not beyond the page');

  // move it past the page too, and the outlier is reported rather than chased
  const past = { ...d, nodes: { ...d.nodes, far: { ...far, x: 2000 } } };
  assert.deepEqual(autoPageTarget(past, { w: 1400, h: 900 }), { w: 1400, h: 900 });
  assert.match(pageNotice(diagnosePage(past)), /1 shape extends past the 1400×900 page/);
});

test('an ordinary spread-out drawing is never mistaken for an outlier', () => {
  // a four-rank flow at the layout engine's own pitch: consecutive shapes are
  // 440 apart edge to edge, well inside the gap, so nothing is dropped
  const flow = [0, 600, 1200, 1800].map((x, i) => node('n' + i, x, 100));
  const d = { width: 1400, height: 900, nodes: Object.fromEntries(flow.map((n) => [n.id, n])) };
  assert.equal(autoPageExtent(d).right, 1960);
  assert.ok(autoPageTarget(d, { w: 1400, h: 900 }).w >= 2000, 'the whole flow is on the page');
});

test('half a drawing is not a minority, however far out it sits', () => {
  // the guard that stops clause (7) truncating a wide two-column diagram, and
  // the two-shape case where "the far one" and "the drawing" are the same size
  const two = { a: node('a', 0, 0), b: node('b', 3000, 0) };
  assert.equal(bodyExtent([{ near: 0, far: 160 }, { near: 3000, far: 3160 }]), 3160);
  assert.ok(autoPageTarget({ width: 1400, height: 900, nodes: two }, { w: 1400, h: 900 }).w >= 3200);

  const columns = {};
  for (let i = 0; i < 4; i++) columns['l' + i] = node('l' + i, 0, i * 200);
  for (let i = 0; i < 4; i++) columns['r' + i] = node('r' + i, 3000, i * 200);
  assert.equal(autoPageExtent({ width: 1400, height: 900, nodes: columns }).right, 3160,
    'four shapes out of eight are half the drawing, not an outlier');
});

test('the body measurement is order-independent and idempotent', () => {
  const spans = [{ near: 0, far: 160 }, { near: 900, far: 1060 }, { near: 40, far: 200 }];
  const shuffled = [spans[2], spans[0], spans[1]];
  assert.equal(bodyExtent(spans), bodyExtent(shuffled));
  assert.equal(bodyExtent(spans), 200, 'one of three, 700 px out, is dropped');

  // clause (7) reads only the nodes, so it cannot re-open clause (6)'s loop
  const banner = node('bn', 0, 0, 1400, 105, { kind: 'figBanner', styleKey: 'figBanner' });
  load([banner, node('a', 100, 300), node('b', 100, 500), node('c', 2600, 300)]);
  const sizes = [];
  for (let i = 0; i < 8; i++) {
    ed().mutate('Sync banner', (d) => { d.nodes.bn.w = d.width; });
    sizes.push(ed().doc.width);
  }
  assert.deepEqual(new Set(sizes), new Set([1400]), `fixed point: ${sizes.join(',')}`);
});

// ═════════════════════════════════════ arriving content makes room for itself
/**
 * `growPageForNodes` is the paste half of the rule (`io/pageFit.ts`, foot).
 * Its pure behaviour is asserted in `pasteMakesRoom.test.mjs`; what needs the
 * store is that it coexists with THE RULE above — that a grown page does not
 * spring back on the next edit, and that the drift rule agrees with it.
 */
test('a paste far from the drawing grows the page — the reported case', () => {
  load([node('a', 100, 100)], { width: 1400, height: 900 });
  let added;
  ed().mutate('Paste', (d) => {
    d.nodes.p1 = node('p1', 2882, 1108);
    d.order.push('p1');
    added = growPageForNodes(d, ['p1']);
  });
  assert.ok(added, 'the paste reports the page it needed');
  assert.ok(ed().doc.width >= 2882 + 160 + AUTO_MARGIN, 'the pasted shape is on the page');
  assert.ok(ed().doc.height >= 1108 + 70 + AUTO_MARGIN);
});

test('the grown page survives the next edit instead of springing back', () => {
  // this is the clause that fails if the growth is applied outside `mutate`:
  // `autoPageDraft` would read the page as unchanged and fit it back to base
  load([node('a', 100, 100)], { width: 1400, height: 900 });
  ed().mutate('Paste', (d) => {
    d.nodes.p1 = node('p1', 2882, 1108);
    d.order.push('p1');
    growPageForNodes(d, ['p1']);
  });
  const grown = { w: ed().doc.width, h: ed().doc.height };
  ed().mutate('Nudge', (d) => { d.nodes.a.x += 1; });
  assert.deepEqual({ w: ed().doc.width, h: ed().doc.height }, grown,
    'the page the paste asked for became the size the document returns to');
});

test('it works on a document that never opted in to auto page sizing', () => {
  // an imported or library document leaves `autoPage` absent (pageFit clause 1)
  const st = load([node('a', 100, 100)], { width: 1400, height: 900 });
  st.mutate('clear autoPage', (d) => { delete d.autoPage; });
  assert.equal(ed().doc.autoPage, undefined);
  ed().mutate('Paste', (d) => {
    d.nodes.p1 = node('p1', 2400, 200);
    d.order.push('p1');
    growPageForNodes(d, ['p1']);
  });
  assert.ok(ed().doc.width >= 2400 + 160 + AUTO_MARGIN,
    'a paste is the user speaking, not drift — the opt-in does not gate it');
});

test('it does not fight the drift rule: a grown page is already a fixed point', () => {
  load([node('a', 100, 100)], { width: 1400, height: 900 });
  ed().mutate('Paste', (d) => {
    d.nodes.p1 = node('p1', 2400, 200);
    d.order.push('p1');
    growPageForNodes(d, ['p1']);
  });
  const d = ed().doc;
  const t = autoPageTarget(d, { w: d.autoPage.baseW, h: d.autoPage.baseH });
  assert.deepEqual(t, { w: d.width, h: d.height },
    'the drift rule agrees with the page the paste produced, so nothing twitches');
});
