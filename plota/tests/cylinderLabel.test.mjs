/**
 * A cylinder's label must not be drawn on its lid.
 *
 * Visible on every database in the reported AWS architecture: "Amazon S3",
 * "DynamoDB", "Aurora PostgreSQL", "OpenSearch" and "ElastiCache" all had
 * their titles struck through by the cap ellipse.
 *
 * The cause was a shape whose decoration is asymmetric and whose text inset
 * was not. `cylLid` reaches `2 * ry` down from the top edge and the bottom
 * curve is half that, but the inset was `pad(r, 14, min(24, h*0.26))` — the
 * same padding top and bottom. On the default 160x96 database that is ry = 13,
 * so the lid ends at 26px while the text box began at 24px; a title with a
 * body line under it, vertically centred, spilled further up again.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { SHAPES } from '../src/engine/shapes.ts';

const LID_FRACTION = 0.18;
const LID_MAX = 13;
const ry = (h) => Math.min(LID_MAX, h * LID_FRACTION);

const CYLINDERS = ['store', 'database'];
const boxes = (w, h) => CYLINDERS.map((k) => ({ k, r: SHAPES[k].inset({ x: 0, y: 0, w, h }) }));

test('the text box starts below the lid, at every size', () => {
  for (const [w, h] of [[160, 96], [170, 92], [120, 60], [300, 200], [90, 40]]) {
    for (const { k, r } of boxes(w, h)) {
      assert.ok(
        r.y >= 2 * ry(h),
        `${k} at ${w}x${h}: text starts at y=${r.y.toFixed(1)} but the lid reaches `
        + `${(2 * ry(h)).toFixed(1)} — that is the title drawn across the cap`,
      );
    }
  }
});

test('the bottom curve is cleared too, but is not given the lid\'s clearance', () => {
  const h = 96;
  for (const { k, r } of boxes(160, h)) {
    const below = h - (r.y + r.h);
    assert.ok(below >= ry(h), `${k}: only ${below.toFixed(1)}px below the text, curve is ${ry(h).toFixed(1)}`);
    assert.ok(
      below < r.y,
      `${k}: the shape is asymmetric, so the padding must be — equal padding is the bug this file is about`,
    );
  }
});

test('a flat cylinder still has a usable text box', () => {
  // 2*ry + ry + padding can exceed a short node's height; the box must not
  // collapse to nothing or go negative, which would make the label vanish
  for (const h of [40, 30, 20, 12]) {
    for (const { k, r } of boxes(160, h)) {
      assert.ok(r.h > 0, `${k} at height ${h}: text box collapsed to ${r.h}`);
      assert.ok(r.h >= h / 3 - 0.001, `${k} at height ${h}: only ${r.h.toFixed(1)}px for text`);
    }
  }
});

test('the box stays inside the node horizontally', () => {
  for (const [w, h] of [[160, 96], [60, 96]]) {
    for (const { k, r } of boxes(w, h)) {
      assert.ok(r.x >= 0 && r.w >= 0, `${k} at ${w}x${h}: box is outside the node`);
      assert.ok(r.x + r.w <= w + 0.001, `${k} at ${w}x${h}: box overflows the right edge`);
    }
  }
});

test('both cylinder kinds share one definition', () => {
  // store and database drew the same path and had the inset written out twice;
  // one of them would have been fixed and the other left behind
  const a = SHAPES.store.inset({ x: 0, y: 0, w: 160, h: 96 });
  const b = SHAPES.database.inset({ x: 0, y: 0, w: 160, h: 96 });
  assert.deepEqual(a, b);
});

test('the inset is pure and does not move with the node', () => {
  const at0 = SHAPES.database.inset({ x: 0, y: 0, w: 160, h: 96 });
  const at100 = SHAPES.database.inset({ x: 100, y: 40, w: 160, h: 96 });
  assert.deepEqual(
    { x: at100.x - 100, y: at100.y - 40, w: at100.w, h: at100.h },
    at0,
    'both renderers call this with document coordinates; anything else is a parity break',
  );
});
