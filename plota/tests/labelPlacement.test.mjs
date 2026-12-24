import assert from 'node:assert/strict';
import test from 'node:test';
import { labelLayout, labelBaseline, knockoutRect } from '../src/engine/labelPlacement.ts';
import { shapeInset } from '../src/engine/shapes.ts';
import { labelGeometry } from '../src/style/labelGeometry.ts';

const R = { x: 100, y: 200, w: 180, h: 80 };
const near = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} !≈ ${b}`);

test('inside is the default and keeps the shape inset', () => {
  const L = labelLayout('process', R, {});
  const box = shapeInset('process', R);
  assert.equal(L.placement, 'inside');
  assert.equal(L.knockout, false);
  assert.equal(L.anchor, 'middle');
  assert.deepEqual({ x: L.box.x, y: L.box.y, h: L.box.h }, { x: box.x, y: box.y, h: box.h });
  near(L.tx, box.x + box.w / 2);
});

test('inside honours align and the image gutter', () => {
  const box = shapeInset('process', R);
  const left = labelLayout('process', R, { align: 'left' });
  assert.equal(left.anchor, 'start');
  near(left.tx, box.x);
  const right = labelLayout('process', R, { align: 'right' });
  assert.equal(right.anchor, 'end');
  near(right.tx, box.x + box.w);
  const gut = labelLayout('process', R, {}, { gutter: 27 });
  near(gut.box.w, box.w - 27);
  near(gut.tx, box.x + box.w / 2 + 13.5);
});

test('border sits on the outline and asks for a knock-out chip', () => {
  for (const side of ['n', 's', 'e', 'w']) {
    const L = labelLayout('process', R, { labelPlacement: 'border', labelSide: side });
    assert.equal(L.knockout, true, side);
    assert.equal(L.placement, 'border');
    assert.equal(L.side, side);
  }
  const n = labelLayout('process', R, { labelPlacement: 'border', labelSide: 'n' });
  near(n.box.y, R.y);                       // exactly on the top outline
  near(n.tx, R.x + R.w / 2);
  assert.equal(n.anchor, 'middle');
  const s = labelLayout('process', R, { labelPlacement: 'border', labelSide: 's' });
  near(s.box.y, R.y + R.h);
  const e = labelLayout('process', R, { labelPlacement: 'border', labelSide: 'e' });
  near(e.box.x, R.x + R.w);
  near(e.box.y, R.y + R.h / 2);
  assert.equal(e.anchor, 'start');
  const w = labelLayout('process', R, { labelPlacement: 'border', labelSide: 'w' });
  assert.equal(w.anchor, 'end');
  near(w.box.x + w.box.w, R.x);
});

test('outside clears the outline by the gap on every side', () => {
  const GAP = 8;
  const n = labelLayout('process', R, { labelPlacement: 'outside', labelSide: 'n' });
  near(n.box.y, R.y - GAP);
  const s = labelLayout('process', R, { labelPlacement: 'outside', labelSide: 's' });
  near(s.box.y, R.y + R.h + GAP);
  const e = labelLayout('process', R, { labelPlacement: 'outside', labelSide: 'e' });
  near(e.box.x, R.x + R.w + GAP);
  const w = labelLayout('process', R, { labelPlacement: 'outside', labelSide: 'w' });
  near(w.box.x + w.box.w, R.x - GAP);
  assert.equal(n.knockout, false);
});

test('labelOffset pushes the label further out on each side', () => {
  const off = 12;
  const base = (side, extra) =>
    labelLayout('process', R, { labelPlacement: 'outside', labelSide: side, labelOffset: extra });
  near(base('n', off).box.y, base('n', 0).box.y - off);
  near(base('s', off).box.y, base('s', 0).box.y + off);
  near(base('e', off).box.x, base('e', 0).box.x + off);
  near(base('w', off).box.x, base('w', 0).box.x - off);
  // a negative offset moves it back towards the shape
  near(base('n', -6).box.y, base('n', 0).box.y + 6);
});

test('side labels are as wide as the nominal side column, n/s track the shape', () => {
  const n = labelLayout('process', R, { labelPlacement: 'outside', labelSide: 'n' });
  near(n.box.w, Math.max(R.w * 1.35, 90));
  near(n.box.x, R.x + R.w / 2 - n.box.w / 2);
  const e = labelLayout('process', R, { labelPlacement: 'outside', labelSide: 'e' });
  near(e.box.w, 170);
  const tiny = labelLayout('process', { x: 0, y: 0, w: 20, h: 20 }, { labelPlacement: 'outside', labelSide: 's' });
  near(tiny.box.w, 90);   // floor keeps short shapes readable
});

test('labelBaseline centres border blocks and clears outside ones', () => {
  const blockH = 30, asc = 13;
  const bn = labelLayout('process', R, { labelPlacement: 'border', labelSide: 'n' });
  near(labelBaseline(bn, blockH, asc), R.y - blockH / 2 + asc);
  const on = labelLayout('process', R, { labelPlacement: 'outside', labelSide: 'n' });
  near(labelBaseline(on, blockH, asc), R.y - 8 - blockH + asc);
  const os = labelLayout('process', R, { labelPlacement: 'outside', labelSide: 's' });
  near(labelBaseline(os, blockH, asc), R.y + R.h + 8 + asc);
  const oe = labelLayout('process', R, { labelPlacement: 'outside', labelSide: 'e' });
  near(labelBaseline(oe, blockH, asc), R.y + R.h / 2 - blockH / 2 + asc);
});

test('knockoutRect pads the text and follows the anchor', () => {
  const n = labelLayout('process', R, { labelPlacement: 'border', labelSide: 'n' });
  const c = knockoutRect(n, 100, 20);
  near(c.w, 112);
  near(c.h, 26);
  near(c.x, R.x + R.w / 2 - 56);
  near(c.y, R.y - 13);
  const e = knockoutRect(labelLayout('process', R, { labelPlacement: 'border', labelSide: 'e' }), 40, 16);
  near(e.x, R.x + R.w);            // start-anchored: chip grows to the right
  const w = knockoutRect(labelLayout('process', R, { labelPlacement: 'border', labelSide: 'w' }), 40, 16);
  near(w.x + w.w, R.x);            // end-anchored: chip grows to the left
});

// ── the geometry both renderers share ───────────────────────────────
test('labelGeometry reproduces the placement and wraps the label', () => {
  const node = { kind: 'process', ...R, text: 'Provisioning gateway' };
  const G = labelGeometry(node, { labelPlacement: 'border', labelSide: 'n', fontSize: 15.5 });
  assert.equal(G.layout.placement, 'border');
  assert.ok(G.chip, 'a border label gets a chip');
  near(G.chip.y + G.chip.h / 2, R.y);
  assert.ok(G.titleLines.length >= 1);
  near(G.titleY, R.y - G.blockH / 2 + 15.5 * 0.86);
});

test('labelGeometry: inside placement centres the block vertically', () => {
  const node = { kind: 'process', ...R, text: 'One' };
  const G = labelGeometry(node, { fontSize: 16 });
  const box = shapeInset('process', R);
  assert.equal(G.chip, null);
  near(G.titleY, box.y + (box.h - G.blockH) / 2 + 16 * 0.86);
  near(G.titleLH, 16 * 1.22);
});

test('labelGeometry honours lineHeight, letterSpacing, textCase and padding', () => {
  const node = { kind: 'process', ...R, text: 'secure boot' };
  const wide = labelGeometry(node, { fontSize: 16, lineHeight: 2 });
  near(wide.titleLH, 16 * 1.22 * 2);
  const upper = labelGeometry(node, { textCase: 'upper' });
  assert.equal(upper.titleLines.flat().map((r) => r.text).join(''), 'SECURE BOOT');
  const tracked = labelGeometry(node, { letterSpacing: 3 });
  assert.equal(tracked.letterSpacing, 3);
  const padded = labelGeometry(node, { padding: 30 });
  assert.ok(padded.box.w < labelGeometry(node, { padding: 12 }).box.w);
});

test('labelGeometry keeps rich runs and gives links the accent treatment', () => {
  const node = { kind: 'process', ...R, text: '**bold** and [link](https://example.com)' };
  const G = labelGeometry(node, {});
  const runs = G.titleLines.flat();
  assert.ok(runs.some((r) => r.bold && r.text === 'bold'));
  assert.ok(runs.some((r) => r.href === 'https://example.com'));
  assert.equal(runs.map((r) => r.text).join(''), 'bold and link');
});

test('a label that leaves the shape gets readable ink', async () => {
  const { labelInk, contrastRatio } = await import('../src/style/labelGeometry.ts');
  // white-on-navy terminator text would vanish on a near-white page
  assert.equal(labelInk('#FFFFFF', '#FBFCFE', false, false), '#0B1F3A');
  // inside the shape nothing changes
  assert.equal(labelInk('#FFFFFF', '#FBFCFE', true, false), '#FFFFFF');
  // an explicit per-node colour is always respected
  assert.equal(labelInk('#FFFFFF', '#FBFCFE', false, true), '#FFFFFF');
  // already readable colours are left alone
  assert.equal(labelInk('#0B1F3A', '#FBFCFE', false, false), '#0B1F3A');
  // on a dark canvas the fallback flips
  assert.equal(labelInk('#0C1420', '#0C1420', false, false), '#EEF4FA');
  assert.ok(contrastRatio('#000000', '#FFFFFF') > 20);
});

test('labelGeometry carries the resolved ink', async () => {
  const { labelGeometry } = await import('../src/style/labelGeometry.ts');
  const node = { kind: 'start', x: 0, y: 0, w: 200, h: 60, text: 'Activation requested' };
  const g = labelGeometry(node, { color: '#FFFFFF', labelPlacement: 'border', labelSide: 'n' },
    { canvasBg: '#FBFCFE' });
  assert.equal(g.colour, '#0B1F3A');
  const inside = labelGeometry(node, { color: '#FFFFFF' }, { canvasBg: '#FBFCFE' });
  assert.equal(inside.colour, '#FFFFFF');
});
