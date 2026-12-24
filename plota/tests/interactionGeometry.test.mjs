/**
 * Geometry behind the editor's direct-manipulation affordances: where the
 * contextual toolbar goes, where a quick-add ghost lands, and what counts as
 * a run of aligned shapes.
 *
 * These are the claims the UI makes ("it never covers the selection", "it
 * flips at the edge", "the gap is the layout engine's own spacing") stated as
 * assertions rather than as screenshots.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DIRS, MIN_RUN_GAP, QUICK_ADD_GAP, RUN_TOL, TOOLBAR_GAP, TOOLBAR_MARGIN,
  findRun, gapRects, placeToolbar, quickAddRect, respacePlan, runsOf,
} from '../src/interact/geometry.ts';
import { DEFAULT_SPACING } from '../src/layout/types.ts';

const VP = { w: 1200, h: 800 };
const BAR = { w: 260, h: 34 };

const overlaps = (a, b) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const inside = (r, vp, m = TOOLBAR_MARGIN) =>
  r.x >= m && r.y >= m && r.x + r.w <= vp.w - m && r.y + r.h <= vp.h - m;

const barRect = (p) => ({ x: p.x, y: p.y, w: BAR.w, h: BAR.h });

// ───────────────────────────────────────────── floating toolbar

test('the toolbar sits above a selection with room, and never on it', () => {
  const sel = { x: 500, y: 400, w: 180, h: 84 };
  const p = placeToolbar(sel, BAR, VP);
  assert.equal(p.side, 'above');
  assert.equal(p.overlaps, false);
  assert.equal(p.y + BAR.h, sel.y - TOOLBAR_GAP);
  assert.ok(!overlaps(barRect(p), sel), 'toolbar must not cover the selection');
  assert.ok(inside(barRect(p), VP));
  // centred on the selection
  assert.equal(Math.round(p.x + BAR.w / 2), Math.round(sel.x + sel.w / 2));
});

test('it flips below when the selection is against the top of the viewport', () => {
  const sel = { x: 500, y: 6, w: 180, h: 84 };
  const p = placeToolbar(sel, BAR, VP);
  assert.equal(p.side, 'below');
  assert.equal(p.y, sel.y + sel.h + TOOLBAR_GAP);
  assert.ok(!overlaps(barRect(p), sel));
  assert.ok(inside(barRect(p), VP));
});

test('it goes to the side when the selection is taller than the viewport allows', () => {
  const sel = { x: 400, y: 4, w: 200, h: 792 };
  const p = placeToolbar(sel, BAR, VP);
  assert.equal(p.side, 'right');
  assert.equal(p.x, sel.x + sel.w + TOOLBAR_GAP);
  assert.ok(!overlaps(barRect(p), sel));
  assert.ok(inside(barRect(p), VP));
});

test('it takes the left side when the right one has no room', () => {
  const sel = { x: 900, y: 4, w: 288, h: 792 };
  const p = placeToolbar(sel, BAR, VP);
  assert.equal(p.side, 'left');
  assert.ok(!overlaps(barRect(p), sel));
  assert.ok(inside(barRect(p), VP));
});

test('x is clamped into the viewport for a selection at the far left', () => {
  const p = placeToolbar({ x: -40, y: 400, w: 120, h: 60 }, BAR, VP);
  assert.equal(p.x, TOOLBAR_MARGIN);
  assert.ok(inside(barRect(p), VP));
});

test('a selection that fills the viewport is flagged rather than hidden', () => {
  const sel = { x: 0, y: 0, w: 1200, h: 800 };
  const p = placeToolbar(sel, BAR, VP);
  assert.equal(p.overlaps, true, 'no clear side exists — the caller must be told');
  assert.ok(inside(barRect(p), VP), 'and it is still fully on screen');
});

test('every selection position in a sweep of the viewport keeps the bar on screen', () => {
  let overlapping = 0;
  for (let x = -100; x <= 1300; x += 50) {
    for (let y = -100; y <= 900; y += 50) {
      const sel = { x, y, w: 180, h: 84 };
      const p = placeToolbar(sel, BAR, VP);
      assert.ok(inside(barRect(p), VP), `off screen at ${x},${y}`);
      if (overlaps(barRect(p), sel)) overlapping++;
    }
  }
  assert.equal(overlapping, 0, 'the bar covered the selection somewhere in the sweep');
});

// ───────────────────────────────────────────── quick add

test('a quick-add sibling uses the layout engine spacing and lands on the grid', () => {
  const src = { x: 200, y: 200, w: 180, h: 80 };
  // the grid wins the last few pixels: the gap is the engine's spacing rounded
  // onto the grid, never something unrelated to it
  const east = quickAddRect(src, 'e', [], 10);
  assert.equal(QUICK_ADD_GAP.x, DEFAULT_SPACING.nodeGap);
  assert.ok(Math.abs((east.x - (src.x + src.w)) - DEFAULT_SPACING.nodeGap) <= 5,
            `east gap ${east.x - (src.x + src.w)}`);
  assert.equal(east.y, src.y);

  const south = quickAddRect(src, 's', [], 10);
  assert.equal(QUICK_ADD_GAP.y, DEFAULT_SPACING.rankGap);
  assert.ok(Math.abs((south.y - (src.y + src.h)) - DEFAULT_SPACING.rankGap) <= 5,
            `south gap ${south.y - (src.y + src.h)}`);

  for (const dir of DIRS) {
    const r = quickAddRect(src, dir, [], 10);
    assert.ok(r.x % 10 === 0, `${dir} x off grid: ${r.x}`);
    assert.ok(r.y % 10 === 0, `${dir} y off grid: ${r.y}`);
    assert.equal(r.w, src.w);
    assert.equal(r.h, src.h);
  }
});

test('a quick-add ghost steps past whatever is already in that direction', () => {
  const src = { x: 200, y: 200, w: 180, h: 80 };
  const blocker = { x: 440, y: 200, w: 180, h: 80 };
  const r = quickAddRect(src, 'e', [blocker], 10);
  assert.ok(!overlaps(r, blocker), 'landed on top of the existing shape');
  assert.ok(r.x > blocker.x, 'and it went further out, not backwards');
});

test('quick add centres the sibling across the direction of travel', () => {
  const src = { x: 100, y: 100, w: 200, h: 60 };
  const north = quickAddRect(src, 'n', [], 1, { w: 80, h: 40 });
  assert.equal(north.x + 40, src.x + src.w / 2);
  assert.equal(north.y + 40, src.y - DEFAULT_SPACING.rankGap);
});

// ───────────────────────────────────────────── spacing runs

const n = (id, x, y, w = 100, h = 60) => ({ id, kind: 'process', x, y, w, h });

test('a row of centre-aligned shapes is one run, with its gaps measured', () => {
  const nodes = [n('a', 0, 100), n('b', 160, 100), n('c', 320, 100)];
  const run = findRun(nodes, nodes[1], 'h');
  assert.deepEqual(run.ids, ['a', 'b', 'c']);
  assert.deepEqual(run.gaps, [60, 60]);
});

test('a shape off the shared centre line by more than the tolerance is not in the run', () => {
  const nodes = [n('a', 0, 100), n('b', 160, 100 + RUN_TOL + 4), n('c', 320, 100)];
  const run = findRun(nodes, nodes[0], 'h');
  assert.deepEqual(run.ids, ['a', 'c']);
});

test('an overlapping neighbour breaks the row, and the seed keeps its own half', () => {
  // b sits on top of a; c and d are a clean pair further along
  const nodes = [n('a', 0, 100), n('b', 50, 100), n('c', 300, 100), n('d', 460, 100)];
  assert.equal(findRun(nodes, nodes[0], 'h'), null, 'a has no clean neighbour: no run there');
  assert.deepEqual(findRun(nodes, nodes[2], 'h').ids, ['b', 'c', 'd'],
                   'the chain after the break is intact and holds the seed');
});

test('runsOf reports both axes, most populated first', () => {
  const nodes = [n('a', 0, 100), n('b', 160, 100), n('c', 320, 100), n('a2', 0, 300)];
  const runs = runsOf(nodes, nodes[0]);
  assert.equal(runs[0].axis, 'h');
  assert.equal(runs[0].ids.length, 3);
  assert.equal(runs[1].axis, 'v');
  assert.deepEqual(runs[1].ids, ['a', 'a2']);
});

test('one grip per gap, drawn inside the clear space between the two shapes', () => {
  const nodes = [n('a', 0, 100), n('b', 160, 100), n('c', 320, 100)];
  const byId = Object.fromEntries(nodes.map((x) => [x.id, x]));
  const run = findRun(nodes, nodes[0], 'h');
  const grips = gapRects(run, byId);
  assert.equal(grips.length, 2);
  assert.equal(grips[0].rect.x, 100);
  assert.equal(grips[0].rect.w, 60);
  assert.equal(grips[0].rect.y, 100);
  assert.equal(grips[0].rect.h, 60);
});

test('re-spacing a run makes every gap equal and never moves its head', () => {
  const nodes = [n('a', 0, 100), n('b', 160, 100), n('c', 400, 100)];
  const byId = Object.fromEntries(nodes.map((x) => [x.id, x]));
  const run = findRun(nodes, nodes[0], 'h');
  const plan = respacePlan(run, byId, 40);
  assert.equal(plan.a, undefined, 'the first shape is the anchor');
  assert.equal(plan.b.x, 140);
  assert.equal(plan.c.x, 280);
  assert.equal(plan.b.y, 100, 'the cross axis is untouched');
});

test('re-spacing clamps at the minimum gap instead of stacking shapes', () => {
  const nodes = [n('a', 0, 100), n('b', 160, 100)];
  const byId = Object.fromEntries(nodes.map((x) => [x.id, x]));
  const run = findRun(nodes, nodes[0], 'h');
  const plan = respacePlan(run, byId, -500);
  assert.equal(plan.b.x, 100 + MIN_RUN_GAP);
});

test('re-spacing is idempotent, so a drag can replay it every pointermove', () => {
  const nodes = [n('a', 0, 100), n('b', 160, 100), n('c', 400, 100)];
  const byId = Object.fromEntries(nodes.map((x) => [x.id, x]));
  const run = findRun(nodes, nodes[0], 'h');
  const once = respacePlan(run, byId, 55);
  for (const [id, p] of Object.entries(once)) Object.assign(byId[id], p);
  const twice = respacePlan(run, byId, 55);
  assert.deepEqual(twice, once);
});

test('a vertical run is re-spaced down the y axis', () => {
  const nodes = [n('a', 100, 0), n('b', 100, 200), n('c', 100, 500)];
  const byId = Object.fromEntries(nodes.map((x) => [x.id, x]));
  const run = findRun(nodes, nodes[0], 'v');
  assert.deepEqual(run.ids, ['a', 'b', 'c']);
  const plan = respacePlan(run, byId, 80);
  assert.equal(plan.b.y, 140);
  assert.equal(plan.c.y, 280);
  assert.equal(plan.b.x, 100);
});
