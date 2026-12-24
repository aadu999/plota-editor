/**
 * Dragging a connector's segment. Reported: "when I try to move it, it is not
 * moving the connector seamlessly — it creates many more random waypoints and
 * breaks it; even if the connector overlaps itself it doesn't subtract that
 * and form a clean shorter path." `moveSegment` / `normalizeOrthogonal`.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { moveSegment, normalizeOrthogonal } from '../src/engine/routing.ts';

const P = (x, y) => ({ x, y });
const orthogonal = (pts) => pts.every((p, i) => i === 0 || Math.abs(p.x - pts[i - 1].x) < 0.5 || Math.abs(p.y - pts[i - 1].y) < 0.5);
const noCollinear = (pts) => {
  for (let i = 1; i + 1 < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], c = pts[i + 1];
    if ((a.x === b.x && b.x === c.x) || (a.y === b.y && b.y === c.y)) return false;
  }
  return true;
};

test('a middle run moves and nothing redundant is stored', () => {
  const route = [P(0, 0), P(100, 0), P(100, 200), P(300, 200)];
  const wp = moveSegment(route, 1, 'v', P(150, 100));
  const full = [route[0], ...wp, route[3]];
  assert.ok(orthogonal(full) && noCollinear(full), JSON.stringify(full));
  assert.deepEqual(wp, [P(150, 0), P(150, 200)]);
});

test('dragging the first run keeps the anchor, with a right-angled elbow, no diagonal', () => {
  const route = [P(0, 0), P(200, 0), P(200, 300)];
  const wp = moveSegment(route, 0, 'h', P(100, 60));
  const full = [route[0], ...wp, route[2]];
  assert.deepEqual(full[0], P(0, 0), 'the anchor did not move');
  assert.ok(orthogonal(full), `diagonal piece: ${JSON.stringify(full)}`);
  assert.ok(noCollinear(full));
  assert.ok(full.some((p) => p.y === 60), 'the run is where it was dragged');
});

test('dragging the last run keeps its anchor too', () => {
  const route = [P(0, 0), P(0, 200), P(300, 200)];
  const wp = moveSegment(route, 1, 'h', P(150, 260));
  const full = [route[0], ...wp, route[2]];
  assert.deepEqual(full[full.length - 1], P(300, 200));
  assert.ok(orthogonal(full) && noCollinear(full), JSON.stringify(full));
});

test('a run dragged back over its own line folds into the shorter path', () => {
  // out to x=300, down, and back to x=100 on the same axis: a spike
  const spiky = [P(0, 0), P(300, 0), P(100, 0), P(100, 200)];
  assert.deepEqual(normalizeOrthogonal(spiky), [P(0, 0), P(100, 0), P(100, 200)]);
  // a zero-length piece and a collinear point
  assert.deepEqual(normalizeOrthogonal([P(0, 0), P(50, 0), P(50, 0), P(120, 0), P(120, 80)]), [P(0, 0), P(120, 0), P(120, 80)]);
});
