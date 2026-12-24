/**
 * The safe-triangle submenu heuristic.
 *
 * The bug it exists to kill: `Arrange ▸` is hovered, its submenu opens to the
 * right, and the pointer sets off diagonally towards it. On the way it crosses
 * `More ▸` and `Delete`. Naively, `More ▸` steals the hover and the panel the
 * user was aiming at vanishes.
 *
 * The geometry is pure, so the whole mouse path can be replayed here — no
 * browser, no timing flake. `ctxverify` then repeats the same path with a real
 * pointer.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  pointInTriangle, safeTriangle, travellingToSubmenu, shouldKeepSubmenu,
  OPEN_DELAY_MS, CLOSE_DELAY_MS, GRACE_MS, MIN_TRAVEL_PX,
} from '../src/ui/submenuIntent.ts';

// a root panel at x 100..340, its `Arrange ▸` row at y 300, submenu to the right
const SUB = { left: 337, top: 260, right: 547, bottom: 560 };
const ROW = { x: 300, y: 310 };

test('the delays are short enough to feel instant and long enough to be intentional', () => {
  assert.ok(OPEN_DELAY_MS >= 40 && OPEN_DELAY_MS <= 150, `open delay ${OPEN_DELAY_MS}`);
  assert.ok(CLOSE_DELAY_MS >= 150 && CLOSE_DELAY_MS <= 400, `close delay ${CLOSE_DELAY_MS}`);
  assert.ok(GRACE_MS >= CLOSE_DELAY_MS);
});

test('pointInTriangle is orientation independent and inclusive on the edge', () => {
  const a = { x: 0, y: 0 };
  const b = { x: 10, y: 0 };
  const c = { x: 0, y: 10 };
  assert.equal(pointInTriangle({ x: 2, y: 2 }, a, b, c), true);
  assert.equal(pointInTriangle({ x: 2, y: 2 }, a, c, b), true, 'winding order must not matter');
  assert.equal(pointInTriangle({ x: 5, y: 5 }, a, b, c), true, 'the hypotenuse counts as inside');
  assert.equal(pointInTriangle({ x: 9, y: 9 }, a, b, c), false);
  assert.equal(pointInTriangle({ x: -1, y: 1 }, a, b, c), false);
});

test('the triangle spans the near edge of the submenu, padded at both corners', () => {
  const [apex, top, bottom] = safeTriangle(ROW, SUB, 12);
  assert.deepEqual(apex, ROW);
  assert.equal(top.x, SUB.left, 'the near edge is the left one when the row is to its left');
  assert.equal(bottom.x, SUB.left);
  assert.equal(top.y, SUB.top - 12);
  assert.equal(bottom.y, SUB.bottom + 12);
});

test('a submenu flipped to the left of its parent uses its right edge', () => {
  const flipped = { left: 60, top: 260, right: 280, bottom: 560 };
  const [, top] = safeTriangle({ x: 300, y: 310 }, flipped, 0);
  assert.equal(top.x, flipped.right);
});

test('the classic diagonal travel keeps the submenu open the whole way', () => {
  // the real path: down-and-right from the row towards the middle of the panel
  const path = [
    { x: 305, y: 315 }, { x: 312, y: 322 }, { x: 320, y: 334 },
    { x: 328, y: 350 }, { x: 334, y: 372 }, { x: 340, y: 398 },
  ];
  path.forEach((p, i) => {
    const keep = travellingToSubmenu({ origin: ROW, pointer: p, sub: SUB, elapsedMs: 30 * i });
    assert.equal(keep, true, `sample ${i} at ${p.x},${p.y} lost the submenu`);
  });
});

test('travelling straight down the parent menu, away from the panel, does not', () => {
  const path = [{ x: 298, y: 340 }, { x: 290, y: 380 }, { x: 280, y: 430 }, { x: 270, y: 500 }];
  const kept = path.map((p) => travellingToSubmenu({ origin: ROW, pointer: p, sub: SUB, elapsedMs: 40 }));
  assert.deepEqual(kept, [false, false, false, false]);
});

test('a pointer that dawdles inside the wedge eventually gives it up', () => {
  const p = { x: 320, y: 340 };
  assert.equal(travellingToSubmenu({ origin: ROW, pointer: p, sub: SUB, elapsedMs: 100 }), true);
  assert.equal(travellingToSubmenu({ origin: ROW, pointer: p, sub: SUB, elapsedMs: GRACE_MS + 1 }), false);
});

test('a pointer already over the panel is always safe, however long it took', () => {
  const inside = { x: 440, y: 400 };
  assert.equal(travellingToSubmenu({ origin: ROW, pointer: inside, sub: SUB, elapsedMs: 5 }), true);
  // past the grace window the wedge is gone, but the panel itself still counts
  assert.equal(shouldKeepSubmenu({
    origin: ROW, pointer: inside, sub: SUB, elapsedMs: 9999, overSub: true,
  }), true);
});

test('backtracking left, away from the panel, drops the wedge even inside the triangle', () => {
  // still geometrically inside the wedge, but further from the near edge
  const back = { x: 250, y: 330 };
  assert.equal(travellingToSubmenu({ origin: ROW, pointer: back, sub: SUB, elapsedMs: 50 }), false);
});

test('a stationary pointer is not evidence of travel — the apex is its own vertex', () => {
  // the trap: boundary events fire before the matching move, so the very first
  // sample after entering a new row can still read as "at the origin". Without
  // a minimum displacement that sample sits exactly on a triangle vertex and
  // counts as inside, and the submenu never closes again.
  assert.equal(travellingToSubmenu({ origin: ROW, pointer: { ...ROW }, sub: SUB, elapsedMs: 10 }), false);
  assert.equal(travellingToSubmenu({
    origin: ROW, pointer: { x: ROW.x + MIN_TRAVEL_PX - 1, y: ROW.y }, sub: SUB, elapsedMs: 10,
  }), false);
  assert.equal(travellingToSubmenu({
    origin: ROW, pointer: { x: ROW.x + MIN_TRAVEL_PX + 4, y: ROW.y + 2 }, sub: SUB, elapsedMs: 10,
  }), true);
});

test('straight down at the origin x is outside the wedge at every distance', () => {
  for (let dy = 4; dy < 300; dy += 17) {
    const keep = travellingToSubmenu({ origin: ROW, pointer: { x: ROW.x, y: ROW.y + dy }, sub: SUB, elapsedMs: 20 });
    assert.equal(keep, false, `straight down ${dy}px kept the submenu`);
  }
});

test('shouldKeepSubmenu short-circuits on the parent row and on the panel', () => {
  const far = { x: 100, y: 800 };
  assert.equal(shouldKeepSubmenu({ origin: ROW, pointer: far, sub: SUB, elapsedMs: 50 }), false);
  assert.equal(shouldKeepSubmenu({ origin: ROW, pointer: far, sub: SUB, elapsedMs: 50, overParentRow: true }), true);
  assert.equal(shouldKeepSubmenu({ origin: ROW, pointer: far, sub: SUB, elapsedMs: 50, overSub: true }), true);
});
