import assert from 'node:assert/strict';
import test from 'node:test';
import {
  rotatePoint, angleOf, angleDelta, normalizeAngle, snapAngle,
  rotatedBounds, localPoint, hitTestNode, rotationPlan, centreOfRect,
  scaleRect, scaleRectsPlan, resizeBox, bboxOf, unionRect, padRect, isContainerKind,
} from '../src/engine/transform.ts';

const near = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} !≈ ${b}`);
const nearPt = (p, q, tol = 1e-6) => { near(p.x, q.x, tol); near(p.y, q.y, tol); };

test('rotatePoint turns clockwise about the pivot, SVG convention', () => {
  const c = { x: 0, y: 0 };
  nearPt(rotatePoint({ x: 10, y: 0 }, c, 90), { x: 0, y: 10 });
  nearPt(rotatePoint({ x: 10, y: 0 }, c, 180), { x: -10, y: 0 });
  nearPt(rotatePoint({ x: 10, y: 0 }, c, -90), { x: 0, y: -10 });
  nearPt(rotatePoint({ x: 5, y: 5 }, { x: 5, y: 5 }, 37), { x: 5, y: 5 }, 1e-9);
  // a full turn is identity
  nearPt(rotatePoint({ x: 3, y: -7 }, c, 360), { x: 3, y: -7 }, 1e-9);
});

test('angleOf measures from 12 o\'clock, clockwise', () => {
  const c = { x: 100, y: 100 };
  near(angleOf(c, { x: 100, y: 0 }), 0);
  near(angleOf(c, { x: 200, y: 100 }), 90);
  near(angleOf(c, { x: 100, y: 200 }), 180);
  near(angleOf(c, { x: 0, y: 100 }), 270);
});

test('angle normalisation, shortest delta and 15° snapping', () => {
  assert.equal(normalizeAngle(-90), 270);
  assert.equal(normalizeAngle(450), 90);
  assert.equal(angleDelta(350, 10), 20, 'crosses zero the short way');
  assert.equal(angleDelta(10, 350), -20);
  assert.equal(angleDelta(0, 180), 180);
  assert.equal(snapAngle(7), 0);
  assert.equal(snapAngle(8), 15);
  assert.equal(snapAngle(38), 45);
  assert.equal(snapAngle(-8), 345);
  assert.equal(snapAngle(359), 0);
});

test('rotated bounds grow to the axis-aligned hull', () => {
  const n = { id: 'n', kind: 'process', x: 0, y: 0, w: 100, h: 100, rotation: 45 };
  const b = rotatedBounds(n);
  near(b.w, Math.SQRT2 * 100, 1e-6);
  near(b.h, Math.SQRT2 * 100, 1e-6);
  nearPt(centreOfRect(b), { x: 50, y: 50 }, 1e-6);
  // no rotation → the plain rect
  assert.deepEqual(rotatedBounds({ ...n, rotation: 0 }), { x: 0, y: 0, w: 100, h: 100 });
});

test('hit-testing respects the rotated frame, not the bounding box', () => {
  const n = { id: 'n', kind: 'process', x: 0, y: 0, w: 200, h: 40, rotation: 90 };
  // the node now reads as a tall 40x200 bar through its centre (100,20)
  assert.ok(hitTestNode(n, { x: 100, y: 100 }), 'inside the rotated bar');
  assert.ok(!hitTestNode(n, { x: 190, y: 20 }), 'inside the old AABB but outside the bar');
  assert.ok(hitTestNode(n, { x: 100, y: 20 }), 'centre always hits');
  // the corner of the un-rotated AABB is empty once rotated 45°
  const d = { id: 'd', kind: 'process', x: 0, y: 0, w: 100, h: 100, rotation: 45 };
  assert.ok(!hitTestNode(d, { x: 1, y: 1 }));
  nearPt(localPoint(d, { x: 50, y: 50 }), { x: 50, y: 50 }, 1e-9);
});

test('rotating one node about its own centre only changes rotation', () => {
  const nodes = { a: { id: 'a', kind: 'process', x: 10, y: 20, w: 100, h: 60, rotation: 30 } };
  const plan = rotationPlan(nodes, ['a'], centreOfRect(nodes.a), 45);
  assert.equal(plan.a.rotation, 75);
  near(plan.a.x, 10, 1e-6);
  near(plan.a.y, 20, 1e-6);
});

test('rotating a multi-selection orbits every centre about the pivot', () => {
  const nodes = {
    a: { id: 'a', kind: 'process', x: 0, y: 0, w: 100, h: 100 },
    b: { id: 'b', kind: 'process', x: 200, y: 0, w: 100, h: 100 },
  };
  const pivot = { x: 150, y: 50 };                 // centre of the pair
  const plan = rotationPlan(nodes, ['a', 'b'], pivot, 90);
  assert.equal(plan.a.rotation, 90);
  assert.equal(plan.b.rotation, 90);
  // a's centre (50,50) rotates 90° cw about (150,50) → (150,-50)
  nearPt(centreOfRect({ ...plan.a, w: 100, h: 100 }), { x: 150, y: -50 }, 0.01);
  nearPt(centreOfRect({ ...plan.b, w: 100, h: 100 }), { x: 150, y: 150 }, 0.01);
  // four quarter turns come back to the start
  let cur = { ...nodes };
  for (let i = 0; i < 4; i++) {
    const p = rotationPlan(cur, ['a', 'b'], pivot, 90);
    cur = { a: { ...cur.a, ...p.a }, b: { ...cur.b, ...p.b } };
  }
  nearPt(cur.a, { x: 0, y: 0 }, 0.02);
  assert.equal(cur.a.rotation, 0);
});

test('scaleRect maps a rect between boxes proportionally', () => {
  const from = { x: 0, y: 0, w: 100, h: 100 };
  const to = { x: 50, y: 0, w: 200, h: 50 };
  assert.deepEqual(scaleRect({ x: 50, y: 50, w: 10, h: 10 }, from, to),
    { x: 150, y: 25, w: 20, h: 5 });
  // degenerate source axis does not divide by zero
  assert.deepEqual(scaleRect({ x: 0, y: 0, w: 4, h: 4 }, { x: 0, y: 0, w: 0, h: 10 }, { x: 0, y: 0, w: 8, h: 20 }),
    { x: 0, y: 0, w: 4, h: 8 });
});

test('scaleRectsPlan scales every member of a multi-selection together', () => {
  const origs = {
    a: { x: 0, y: 0, w: 100, h: 50 },
    b: { x: 200, y: 100, w: 100, h: 50 },
  };
  const from = { x: 0, y: 0, w: 300, h: 150 };
  const to = { x: 0, y: 0, w: 600, h: 300 };
  const plan = scaleRectsPlan(origs, from, to);
  assert.deepEqual(plan.a, { x: 0, y: 0, w: 200, h: 100 });
  assert.deepEqual(plan.b, { x: 400, y: 200, w: 200, h: 100 });
  // minimum sizes are honoured
  const tiny = scaleRectsPlan(origs, from, { x: 0, y: 0, w: 1, h: 1 }, 8, 8);
  assert.equal(tiny.a.w, 8);
  assert.equal(tiny.a.h, 8);
});

test('resizeBox anchors the opposite edge, and honours Shift/Alt', () => {
  const box = { x: 100, y: 100, w: 200, h: 100 };
  // plain south-east drag
  assert.deepEqual(resizeBox(box, 'se', 50, 20), { x: 100, y: 100, w: 250, h: 120 });
  // north-west drag keeps the se corner put
  const nw = resizeBox(box, 'nw', 50, 20);
  assert.deepEqual(nw, { x: 150, y: 120, w: 150, h: 80 });
  assert.equal(nw.x + nw.w, 300);
  assert.equal(nw.y + nw.h, 200);
  // Shift preserves the aspect ratio
  const asp = resizeBox(box, 'se', 200, 0, { aspect: true });
  near(asp.w / asp.h, 2, 1e-9);
  assert.equal(asp.w, 400);
  // Alt scales about the centre
  const alt = resizeBox(box, 'e', 25, 0, { fromCentre: true });
  assert.equal(alt.w, 250);
  assert.equal(alt.x + alt.w / 2, 200);
  // minimums
  assert.equal(resizeBox(box, 'e', -1000, 0, { minW: 28 }).w, 28);
  // grid rounding
  assert.deepEqual(resizeBox(box, 'se', 7, 7, { grid: 10 }), { x: 100, y: 100, w: 210, h: 110 });
});

test('box helpers', () => {
  assert.deepEqual(bboxOf([{ x: 0, y: 0, w: 10, h: 10 }, { x: 20, y: -5, w: 10, h: 10 }]),
    { x: 0, y: -5, w: 30, h: 15 });
  assert.equal(bboxOf([]), null);
  assert.deepEqual(unionRect({ x: 0, y: 0, w: 10, h: 10 }, { x: 5, y: 5, w: 20, h: 2 }),
    { x: 0, y: 0, w: 25, h: 10 });
  assert.deepEqual(padRect({ x: 10, y: 10, w: 10, h: 10 }, 5), { x: 5, y: 5, w: 20, h: 20 });
  assert.ok(isContainerKind('group') && isContainerKind('lane') && isContainerKind('plane'));
  assert.ok(!isContainerKind('process'));
});
