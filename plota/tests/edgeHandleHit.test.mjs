/**
 * Handle priority where a connector's label chip covers its own handles.
 *
 * The measured regression: a 202x21 chip centred on the same x as the middle
 * segment's drag pill. Rendered last (so it stays visible) the chip used to
 * swallow the whole overlap and the segment could not be moved at all.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  GRAB, handleSpots, inRect, pickEdgeHandle,
} from '../src/canvas/edgeHandleHit.ts';
import { segmentsOf } from '../src/engine/routing.ts';

// A two-bend orthogonal route: A → right → down → right → B.
const POINTS = [
  { x: 100, y: 100 },
  { x: 200, y: 100 },
  { x: 200, y: 300 },
  { x: 320, y: 300 },
];
const segs = () => segmentsOf(POINTS);
const spots = (k = 1) => handleSpots(POINTS, segs(), POINTS.slice(1, -1), k);

/** the reported case: a 202x21 chip centred on the middle segment's midpoint */
const midSeg = () => segs().find((s) => s.movable);
const chipOver = (c) => ({ x: c.x - 101, y: c.y - 10.5, w: 202, h: 21 });

test('the reported geometry really does overlap', () => {
  const m = midSeg().mid;
  const chip = chipOver(m);
  assert.ok(inRect(chip, m), 'the chip covers the segment pill');
});

test('the segment pill wins inside its own footprint even under the chip', () => {
  const m = midSeg().mid;
  const pick = pickEdgeHandle(spots(), m, chipOver(m));
  assert.equal(pick.kind, 'segment');
  assert.equal(pick.index, midSeg().index);
  assert.equal(pick.axis, midSeg().axis);
});

test('the label still wins everywhere else on the same chip', () => {
  const m = midSeg().mid;
  const chip = chipOver(m);
  for (const dx of [-90, -30, 30, 90]) {
    const p = { x: m.x + dx, y: m.y };
    assert.ok(inRect(chip, p), `x+${dx} is on the chip`);
    assert.equal(pickEdgeHandle(spots(), p, chip).kind, 'label', `x+${dx} drags the label`);
  }
});

test('both stay usable: the pill is a small island in a chip the label owns', () => {
  const m = midSeg().mid;
  const chip = chipOver(m);
  let label = 0, segment = 0;
  for (let dx = -100; dx <= 100; dx += 2) {
    const pick = pickEdgeHandle(spots(), { x: m.x + dx, y: m.y }, chip);
    if (pick.kind === 'label') label++;
    if (pick.kind === 'segment') segment++;
  }
  assert.ok(segment >= 5, `the pill is grabbable (${segment} sample points)`);
  assert.ok(label > segment * 4, `the label still owns most of the chip (${label} vs ${segment})`);
});

test('a vertical segment gets a tall, narrow footprint and a horizontal one the reverse', () => {
  const v = spots().find((s) => s.kind === 'segment' && s.axis === 'v');
  assert.ok(v);
  assert.equal(v.hw, GRAB.segmentShort);
  assert.equal(v.hh, GRAB.segmentLong);
  // just outside the narrow axis is not a hit
  assert.equal(pickEdgeHandle([v], { x: v.x + GRAB.segmentShort + 0.5, y: v.y }, null), null);
  // well along the long axis still is
  assert.equal(pickEdgeHandle([v], { x: v.x, y: v.y + GRAB.segmentLong - 0.5 }, null).kind, 'segment');
});

test('endpoints and waypoints beat a segment they sit on top of', () => {
  const all = spots();
  const end = all.find((s) => s.kind === 'endpoint' && s.end === 'to');
  const wp = all.find((s) => s.kind === 'waypoint');
  assert.equal(pickEdgeHandle(all, { x: end.x, y: end.y }, null).kind, 'endpoint');
  assert.equal(pickEdgeHandle(all, { x: wp.x, y: wp.y }, null).kind, 'waypoint');
});

test('overlapping precise handles resolve by relative distance, not list order', () => {
  const a = { kind: 'segment', index: 0, axis: 'h', x: 0, y: 0, hw: 11, hh: 7 };
  const b = { kind: 'waypoint', index: 0, x: 6, y: 0, hw: 8, hh: 8 };
  // dead centre of b, still inside a: b is the nearer of the two
  assert.equal(pickEdgeHandle([a, b], { x: 6, y: 0 }, null).kind, 'waypoint');
  // dead centre of a, still inside b: a wins
  assert.equal(pickEdgeHandle([a, b], { x: 0, y: 0 }, null).kind, 'segment');
});

test('footprints scale with 1/zoom so the grab area matches the drawn glyph', () => {
  const k = 4;                                  // zoom 0.25
  const zoomed = spots(k);
  const m = midSeg().mid;
  const far = { x: m.x + GRAB.segmentLong * 2, y: m.y };
  assert.equal(pickEdgeHandle(spots(1), far, null), null, 'out of reach at 1x');
  assert.equal(pickEdgeHandle(zoomed, far, null).kind, 'segment', 'in reach at 0.25x');
});

test('a point on neither the chip nor a handle picks nothing', () => {
  assert.equal(pickEdgeHandle(spots(), { x: 900, y: 900 }, chipOver(midSeg().mid)), null);
});

test('an unlabelled connector has no chip and still resolves its handles', () => {
  const m = midSeg().mid;
  assert.equal(pickEdgeHandle(spots(), m, null).kind, 'segment');
  assert.equal(pickEdgeHandle(spots(), { x: m.x + 60, y: m.y }, null), null);
});

test('non-movable end runs are not grabbable as segments', () => {
  const fixed = segs().filter((s) => !s.movable);
  assert.ok(fixed.length, 'the route has fixed end runs');
  for (const f of fixed) {
    const pick = pickEdgeHandle(spots(), f.mid, null);
    assert.notEqual(pick && pick.kind === 'segment' && pick.index, f.index);
  }
});
