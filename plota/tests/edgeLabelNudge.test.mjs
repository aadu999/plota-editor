/**
 * Connector labels must not sit on shapes — even when the line has nowhere
 * clear along it.
 *
 * Reported as "connectors overlapping the shapes, icons and boxes". Measured on
 * this project's own AWS builder output, with the obstacle-avoiding router on
 * so that ZERO connectors crossed a shape: 2 of 11 labels still landed on one.
 * Sliding a chip along its path is a one-dimensional search, and on a dense
 * diagram every position on the line is blocked — the label between two
 * adjacent tiles has nowhere on the line to go.
 *
 * So the search gained a second dimension: lift the chip off the line. The
 * ordering matters as much as the fix — every position ALONG the path is tried
 * at zero displacement before anything is lifted, so a diagram that already had
 * room is placed on exactly the pixel it was before.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  LABEL_CANDIDATES, LABEL_NUDGES, placeLabel, planLabels, clearLabelPlan,
} from '../src/routing/labels.ts';
import { edgeLabelChipRect, edgeLabelNormal } from '../src/style/edgeLabelGeometry.ts';

const chipAt = (rects) => (t, nudge) => {
  const base = rects[t] ?? { x: 0, y: 0, w: 60, h: 18 };
  return { ...base, x: base.x + (nudge?.dx ?? 0), y: base.y + (nudge?.dy ?? 0) };
};
const overlaps = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

// ───────────────────────────────────────────── the search
test('a clear position on the line is taken with no displacement', () => {
  const placed = placeLabel(() => ({ x: 0, y: 0, w: 40, h: 18 }), []);
  assert.equal(placed.t, LABEL_CANDIDATES[0], 'the midpoint, as before');
  assert.deepEqual(placed.nudge, { dx: 0, dy: 0 },
    'a diagram with room must be placed exactly where it was before the second dimension existed');
});

test('every candidate on the line is tried before anything is lifted', () => {
  // only the LAST candidate along the path is clear: it must still win over
  // lifting the chip at the midpoint
  const rects = {};
  for (const t of LABEL_CANDIDATES) rects[t] = { x: 0, y: 0, w: 40, h: 18 };
  const clear = LABEL_CANDIDATES[LABEL_CANDIDATES.length - 1];
  rects[clear] = { x: 500, y: 500, w: 40, h: 18 };
  const placed = placeLabel(chipAt(rects), [{ x: -10, y: -10, w: 100, h: 100 }],
    LABEL_CANDIDATES, () => ({ x: 0, y: 1 }));
  assert.equal(placed.t, clear);
  assert.deepEqual(placed.nudge, { dx: 0, dy: 0 },
    'sliding is less disruptive than lifting, so it is exhausted first');
});

test('when the whole line is blocked the chip is lifted off it', () => {
  const blocker = { x: 0, y: 0, w: 200, h: 40 };
  const placed = placeLabel(
    (_t, n) => ({ x: 50 + (n?.dx ?? 0), y: 10 + (n?.dy ?? 0), w: 40, h: 18 }),
    [blocker], LABEL_CANDIDATES, () => ({ x: 0, y: 1 }),
  );
  assert.notDeepEqual(placed.nudge, { dx: 0, dy: 0 }, 'it had to move off the line');
  assert.equal(placed.overlap, 0, 'and it found somewhere clear');
  assert.ok(!overlaps(placed.rect, blocker));
});

test('the lift is perpendicular to the run, and no further than it must be', () => {
  const blocker = { x: 0, y: 0, w: 200, h: 40 };
  const placed = placeLabel(
    (_t, n) => ({ x: 50 + (n?.dx ?? 0), y: 10 + (n?.dy ?? 0), w: 40, h: 18 }),
    [blocker], LABEL_CANDIDATES, () => ({ x: 0, y: 1 }),
  );
  assert.equal(placed.nudge.dx, 0, 'a horizontal run is cleared vertically');
  assert.ok(Math.abs(placed.nudge.dy) <= Math.max(...LABEL_NUDGES.map(Math.abs)));
  // the smallest step that ACTUALLY clears it: a label further out than it
  // needs to be stops reading as belonging to its connector
  const chip = (dy) => ({ x: 50, y: 10 + dy, w: 40, h: 18 });
  const smaller = LABEL_NUDGES
    .filter((n) => Math.abs(n) < Math.abs(placed.nudge.dy))
    .filter((n) => !overlaps(chip(n), blocker));
  assert.deepEqual(smaller, [], `a smaller lift (${smaller.join(', ')}) would also have cleared it`);
});

test('a vertical run is cleared horizontally', () => {
  const blocker = { x: 0, y: 0, w: 40, h: 200 };
  const placed = placeLabel(
    (_t, n) => ({ x: 10 + (n?.dx ?? 0), y: 50 + (n?.dy ?? 0), w: 18, h: 40 }),
    [blocker], LABEL_CANDIDATES, () => ({ x: 1, y: 0 }),
  );
  assert.equal(placed.nudge.dy, 0);
  assert.notEqual(placed.nudge.dx, 0);
});

test('nowhere clear at all still returns the least-bad position', () => {
  const everywhere = [{ x: -10000, y: -10000, w: 20000, h: 20000 }];
  const placed = placeLabel((t) => ({ x: t * 10, y: 0, w: 40, h: 18 }), everywhere,
    LABEL_CANDIDATES, () => ({ x: 0, y: 1 }));
  assert.ok(placed, 'a label with nowhere to go is still drawn somewhere deterministic');
  assert.ok(placed.overlap > 0, 'and it reports honestly that it is overlapping');
});

test('the normal matches what the chip geometry does with it', () => {
  // horizontal run: the chip sits above the line, so the free axis is y
  assert.deepEqual(edgeLabelNormal([{ x: 0, y: 0 }, { x: 100, y: 0 }], 0.5), { x: 0, y: 1 });
  // vertical run: the chip sits to the right, so the free axis is x
  assert.deepEqual(edgeLabelNormal([{ x: 0, y: 0 }, { x: 0, y: 100 }], 0.5), { x: 1, y: 0 });
});

test('a nudge moves the chip rect by exactly that much', () => {
  const pts = [{ x: 0, y: 0 }, { x: 200, y: 0 }];
  const plain = edgeLabelChipRect(pts, 0.5, 'Verify token', 11.5, 600);
  const lifted = edgeLabelChipRect(pts, 0.5, 'Verify token', 11.5, 600, { dx: 0, dy: -19 });
  assert.equal(lifted.x, plain.x);
  assert.equal(lifted.y, plain.y - 19);
  assert.equal(lifted.w, plain.w, 'lifting must not resize or rewrap the chip');
  assert.equal(lifted.h, plain.h);
});

test('omitting the nudge is identical to a zero nudge', () => {
  const pts = [{ x: 0, y: 0 }, { x: 200, y: 0 }];
  assert.deepEqual(
    edgeLabelChipRect(pts, 0.5, 'x', 11.5, 600),
    edgeLabelChipRect(pts, 0.5, 'x', 11.5, 600, { dx: 0, dy: 0 }),
    'every existing caller passes nothing and must be unaffected',
  );
});

// ───────────────────────────────────────────── through the planner
test('the planner returns both numbers for every labelled edge', () => {
  clearLabelPlan();
  const nodes = {
    a: { id: 'a', kind: 'process', x: 0, y: 0, w: 100, h: 60 },
    b: { id: 'b', kind: 'process', x: 400, y: 0, w: 100, h: 60 },
  };
  const edges = [{ id: 'e1', label: 'calls', from: { node: 'a' }, to: { node: 'b' } }];
  const plan = planLabels({
    edges, nodes,
    points: () => [{ x: 100, y: 30 }, { x: 400, y: 30 }],
    metrics: () => ({ fs: 11.5, weight: 600 }),
  });
  assert.equal(typeof plan.e1.t, 'number');
  assert.equal(typeof plan.e1.dx, 'number');
  assert.equal(typeof plan.e1.dy, 'number');
});

test('a hand-placed label is never lifted', () => {
  clearLabelPlan();
  const nodes = { a: { id: 'a', kind: 'process', x: 0, y: 0, w: 100, h: 60 } };
  const edges = [{ id: 'e1', label: 'pinned', labelPos: 0.3, from: { node: 'a' }, to: { node: 'a' } }];
  const plan = planLabels({
    edges, nodes,
    points: () => [{ x: 0, y: 0 }, { x: 200, y: 0 }],
    metrics: () => ({ fs: 11.5, weight: 600 }),
  });
  assert.equal(plan.e1, undefined, 'a pinned label is reserved, not re-planned — the user placed it');
});
