import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { computePageResizeFit } from '../src/engine/pageResize.ts';
import { BANNER_H } from '../src/branding/model.ts';

test('computePageResizeFit returns null for an empty document', () => {
  assert.equal(computePageResizeFit({}, true, 800, 600), null);
});

test('expanding the page keeps original node positions intact', () => {
  const orig = {
    a: { x: 60, y: 180, w: 140, h: 60 },
    b: { x: 260, y: 180, w: 140, h: 60 },
  };
  const fit = computePageResizeFit(orig, true, 1400, 900);
  assert.ok(fit);
  assert.equal(fit.reflowed, false);
  assert.deepEqual(fit.nodes, orig);
});

test('shrinking the page compacts gaps and keeps icons/shapes readable (>= 0.85x size)', () => {
  const orig = {
    a: { x: 48, y: 160, w: 148, h: 164 },
    b: { x: 500, y: 160, w: 148, h: 164 },
    c: { x: 950, y: 160, w: 148, h: 164 },
  };
  const fit = computePageResizeFit(orig, true, 760, 560);
  assert.ok(fit);
  for (const r of Object.values(fit.nodes)) {
    assert.ok(r.w >= Math.floor(148 * 0.85), `icon width ${r.w} stays readable`);
    assert.ok(r.h >= Math.floor(164 * 0.85), `icon height ${r.h} stays readable`);
    assert.ok(r.x >= 28);
    assert.ok(r.y >= BANNER_H + 28);
    assert.ok(r.x + r.w <= 760 - 28 + 1);
  }
});

test('shrinking the page narrower than a single row reflows nodes into multiple non-overlapping rows', () => {
  const orig = {
    n1: { x: 48, y: 160, w: 160, h: 70 },
    n2: { x: 260, y: 160, w: 160, h: 70 },
    n3: { x: 480, y: 160, w: 160, h: 70 },
    n4: { x: 700, y: 160, w: 160, h: 70 },
  };
  const fit = computePageResizeFit(orig, true, 460, 720);
  assert.ok(fit);
  assert.equal(fit.reflowed, true);

  const list = Object.values(fit.nodes);
  const distinctRows = new Set(list.map((r) => r.y));
  assert.ok(distinctRows.size >= 2, 'nodes wrapped into multiple rows');

  for (let i = 0; i < list.length; i++) {
    assert.ok(list[i].x + list[i].w <= 460 - 28 + 1);
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j];
      const overlap = a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
      assert.equal(overlap, false, 'reflowed nodes must not overlap');
    }
  }
});

test('Canvas.tsx wires pageResize handle to computePageResizeFit', () => {
  const src = fs.readFileSync('src/canvas/Canvas.tsx', 'utf8');
  assert.ok(src.includes("from '../engine/pageResize'"));
  assert.ok(src.includes('computePageResizeFit(mode.origNodes, !!doc.banner, width, height)'));
});
