/**
 * Large exports are drawn, not left blank.
 *
 * Reported: a PNG export of the 15-frame aircraft chart came out 16 260 ×
 * 5 460 px with every pixel transparent. A single `drawImage` of the whole SVG
 * at 3× is past a desktop GPU's texture limit, and the browser draws nothing
 * without an error. Headless Chromium rasterises in software, so no browser
 * test here can reproduce the failure itself — this pins the structure that
 * prevents it: both raster exports draw through the tiler, tiles stay small,
 * the output is capped, and an empty result is an error rather than a file.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

test('PNG and PDF both rasterise through the tiler, never one whole-page drawImage', () => {
  const png = src('src/io/exportPng.ts');
  const pdf = src('src/io/exportPdf.ts');
  assert.match(png, /export async function drawSvgTiled\(/);
  assert.match(pdf, /await drawSvgTiled\(fctx, svg, full\.width, full\.height, box\)/);
  // the only drawImage of an SVG image left is the per-tile one
  const body = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  const draws = (s) => (body(s).match(/drawImage\(img\b/g) ?? []).length;
  assert.equal(draws(png), 1, 'exportPng: one drawImage(img…), inside the tile loop');
  assert.equal(draws(pdf), 0, 'exportPdf draws no whole-page image any more');
});

test('tiles are small and the output is capped', () => {
  const png = src('src/io/exportPng.ts');
  const tile = Number(/const TILE = (\d+)/.exec(png)[1]);
  assert.ok(tile <= 4096, `tile ${tile}px`);
  assert.match(png, /const MAX_PIXELS = [\d_]+;/);
  assert.match(png, /const MAX_SIDE = [\d_]+;/);
});

test('an empty raster is an error, not a saved file', () => {
  assert.match(src('src/io/exportPng.ts'), /canvasIsBlank\(canvas\)\) \{\s*throw new Error/);
  assert.match(src('src/io/exportPdf.ts'), /canvasIsBlank\(full\)\) \{\s*throw new Error/);
});
