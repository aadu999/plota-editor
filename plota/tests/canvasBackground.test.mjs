/** Dot / line / plain canvas ground: pitch adaptation and device-pixel snapping. */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BACKGROUND_LABEL, CANVAS_BACKGROUNDS, DARK_INK, DEFAULT_CANVAS_BACKGROUND,
  DOT_MIN_PX, LIGHT_INK, LINE_MIN_PX,
  backgroundOf, devicePitchPx, dotRadiusPx, gridGeometry, gridInk, gridPitch,
  isCanvasBackground, nextBackground, patternPhase,
} from '../src/view/canvasBackground.ts';

const ZOOMS = [0.2, 0.25, 0.35, 0.5, 0.75, 1, 1.5, 2, 3, 4];

test('a new document opens on the dot grid', () => {
  assert.equal(DEFAULT_CANVAS_BACKGROUND, 'dots');
  assert.equal(backgroundOf(undefined), 'dots');
  assert.equal(backgroundOf('nonsense'), 'dots');
  assert.equal(backgroundOf('lines'), 'lines');
  assert.equal(backgroundOf('plain'), 'plain');
});

test('the three grounds are named and cycle', () => {
  assert.deepEqual(CANVAS_BACKGROUNDS, ['dots', 'lines', 'plain']);
  assert.equal(nextBackground('dots'), 'lines');
  assert.equal(nextBackground('lines'), 'plain');
  assert.equal(nextBackground('plain'), 'dots');
  for (const b of CANVAS_BACKGROUNDS) {
    assert.ok(isCanvasBackground(b) && BACKGROUND_LABEL[b]);
  }
});

test('the pitch never falls below the legibility floor, 0.2x to 4x', () => {
  for (const zoom of ZOOMS) {
    const dots = gridGeometry('dots', 10, { x: 0, y: 0, zoom });
    const lines = gridGeometry('lines', 10, { x: 0, y: 0, zoom });
    assert.ok(dots.pitch * zoom >= DOT_MIN_PX - 1e-9, `dots at ${zoom}x: ${dots.pitch * zoom}px`);
    assert.ok(lines.pitch * zoom >= LINE_MIN_PX - 1e-9, `lines at ${zoom}x: ${lines.pitch * zoom}px`);
  }
});

test('it coarsens rather than crowding, and stays a superset of the finer lattice', () => {
  const at = (zoom) => gridPitch(20, zoom, DOT_MIN_PX);
  assert.equal(at(1), 20);
  assert.equal(at(0.5), 40);          // 20px would be 10px on screen
  assert.equal(at(0.25), 80);
  assert.equal(at(0.2), 80);
  // every coarser pitch is a power-of-two multiple, so dots drop out, none move
  for (const z of ZOOMS) assert.equal(at(z) % 20, 0, `${z}x`);
  // zooming out never makes the pitch finer
  let prev = 0;
  for (const z of [...ZOOMS].reverse()) {
    assert.ok(at(z) >= prev, `monotonic at ${z}x`);
    prev = at(z);
  }
});

test('it does not coarsen when it does not have to', () => {
  for (const zoom of [1, 1.5, 2, 3, 4]) {
    assert.equal(gridGeometry('dots', 10, { x: 0, y: 0, zoom }).pitch, 20, `${zoom}x`);
  }
});

test('the tile and its phase land on whole device pixels', () => {
  for (const dpr of [1, 1.5, 2, 3]) {
    for (const zoom of ZOOMS) {
      for (const offset of [0, 13.37, -200.5, 999.999]) {
        const g = gridGeometry('dots', 10, { x: offset, y: -offset, zoom }, dpr);
        for (const v of [g.pitchPx, g.phaseX, g.phaseY, g.radiusPx]) {
          assert.ok(Number.isFinite(v));
          assert.ok(Math.abs(v * dpr - Math.round(v * dpr)) < 1e-9,
            `dpr ${dpr} zoom ${zoom} offset ${offset}: ${v} is not a whole device pixel`);
        }
      }
    }
  }
});

test('the phase keeps the lattice pinned to the document as you pan', () => {
  const pitch = devicePitchPx(20, 1);
  assert.equal(patternPhase(0, pitch), 0);
  assert.equal(patternPhase(pitch, pitch), 0);
  assert.equal(patternPhase(pitch * 3 + 7, pitch), 7);
  // a negative pan wraps into [0, pitch), never negative
  for (const o of [-1, -7, -20, -33.3, -1000]) {
    const p = patternPhase(o, pitch);
    assert.ok(p >= 0 && p < pitch, `${o} → ${p}`);
  }
});

test('the tile is never degenerate, however far you zoom out', () => {
  for (const dpr of [1, 2]) {
    for (const zoom of [0.02, 0.05, 0.2]) {
      const g = gridGeometry('dots', 10, { x: 0, y: 0, zoom }, dpr);
      assert.ok(g.pitchPx >= 2 / dpr, `${zoom}x @${dpr}: ${g.pitchPx}`);
      assert.ok(g.radiusPx > 0 && g.radiusPx * 2 < g.pitchPx, 'dots do not touch');
    }
  }
});

test('dots fatten as the lattice opens up but stay sub-pixel-crisp', () => {
  assert.ok(dotRadiusPx(12) <= dotRadiusPx(20));
  assert.ok(dotRadiusPx(20) <= dotRadiusPx(40));
  assert.ok(dotRadiusPx(40) <= 2);
});

test('dark ink is chosen against the dark ground, not dimmed from the light one', () => {
  const lum = (hex) => {
    const n = parseInt(hex.slice(1), 16);
    const c = [(n >> 16) & 255, (n >> 8) & 255, n & 255]
      .map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const ratio = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
  const LIGHT_GROUND = '#FBFCFE', DARK_GROUND = '#0D141F';

  assert.equal(gridInk(false), LIGHT_INK);
  assert.equal(gridInk(true), DARK_INK);
  // light: ink is DARKER than its ground; dark: ink is LIGHTER than its ground
  assert.ok(lum(LIGHT_INK.dot) < lum(LIGHT_GROUND));
  assert.ok(lum(DARK_INK.dot) > lum(DARK_GROUND));
  // and both read at a comparable, deliberately quiet strength
  for (const [ink, ground] of [[LIGHT_INK, LIGHT_GROUND], [DARK_INK, DARK_GROUND]]) {
    const r = ratio(ink.dot, ground);
    assert.ok(r > 1.35 && r < 3.2, `dot contrast ${r.toFixed(2)} on ${ground}`);
    assert.ok(ratio(ink.line, ground) < r + 0.4, 'lines are no louder than dots');
  }
  // the dark values are not the light values dimmed
  assert.notEqual(DARK_INK.dot.toLowerCase(), LIGHT_INK.dot.toLowerCase());
});

test('the line grid keeps drawing every fifth snap step at 1x', () => {
  assert.equal(gridGeometry('lines', 10, { x: 0, y: 0, zoom: 1 }).pitch, 50);
});
