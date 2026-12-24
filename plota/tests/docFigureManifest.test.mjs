/**
 * Integrity of the generated document-image pack.
 *
 * This is the guard against a half-regenerated pack: a manifest entry whose
 * .webp never got written, two entries claiming the same figure number, a
 * cross-link pointing at a vector figure that does not exist. All of those
 * would look fine in `tsc` and break only in the browser.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { DOC_FIGURE_LIST, DOC_FIGURE_MANIFEST } from '../src/docFigures/manifest.ts';
import { SKIP_WITHOUT_PACK, DOC_VECTOR_INDEX } from './figurePack.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MEDIA = path.join(ROOT, 'src/docFigures/media');
// the document pack's vectors only — a bundled showcase figure (its own `num`
// sequence) is not a counterpart of any document image
const VECTORS = DOC_VECTOR_INDEX;

const EXPECTED = 31;

// This one runs with or without the pack, and is the assertion that actually
// caught something: the published manifest said `count: 31` beside an empty
// `figures`, so anything trusting the header advertised 31 pictures and had
// none to show. A count that disagrees with the list is always a bug.
test('the manifest never claims a count its own list cannot back', () => {
  assert.equal(DOC_FIGURE_MANIFEST.count, DOC_FIGURE_LIST.length);
});

test('the pack holds one entry per figure in the specification', { skip: SKIP_WITHOUT_PACK }, () => {
  assert.equal(DOC_FIGURE_LIST.length, EXPECTED);
  assert.deepEqual(
    DOC_FIGURE_LIST.map((f) => f.num),
    Array.from({ length: EXPECTED }, (_, i) => i + 1),
    'figure numbers must be 1..31 with no gaps and no duplicates, in order',
  );
});

test('no two entries claim the same figure number, slug, file or relationship id', () => {
  for (const key of ['num', 'slug', 'file', 'rid']) {
    const seen = new Set(DOC_FIGURE_LIST.map((f) => f[key]));
    assert.equal(seen.size, DOC_FIGURE_LIST.length, `duplicate ${key} in the manifest`);
  }
});

test('every referenced asset exists on disk and is a non-empty WebP', () => {
  for (const f of DOC_FIGURE_LIST) {
    const p = path.join(MEDIA, f.file);
    assert.ok(existsSync(p), `Figure ${f.num}: ${f.file} is missing from src/docFigures/media`);
    const size = statSync(p).size;
    assert.ok(size > 1024, `Figure ${f.num}: ${f.file} is only ${size} bytes`);
    assert.equal(size, f.bytes, `Figure ${f.num}: manifest says ${f.bytes} bytes, file is ${size}`);
    // RIFF....WEBP
    const head = readFileSync(p).subarray(0, 12);
    assert.equal(head.subarray(0, 4).toString('latin1'), 'RIFF');
    assert.equal(head.subarray(8, 12).toString('latin1'), 'WEBP');
  }
});

test('every entry carries a caption, a title and a usable inline thumbnail', () => {
  for (const f of DOC_FIGURE_LIST) {
    assert.match(f.caption, new RegExp(`^Figure ${f.num}\\. `), `Figure ${f.num} caption: ${f.caption}`);
    assert.ok(f.title.length > 3, `Figure ${f.num} has no title`);
    assert.ok(f.caption.endsWith(f.title), 'the title must be the caption minus its prefix');
    assert.match(f.thumb, /^data:image\/webp;base64,[A-Za-z0-9+/=]+$/);
    assert.ok(f.thumb.length < 40_000, `Figure ${f.num}'s inline thumbnail is ${f.thumb.length} chars`);
  }
});

test('sizes are sane: downscaled, aspect-preserving, and within the display budget', () => {
  const longEdge = DOC_FIGURE_MANIFEST.displayLongEdge;
  let total = 0;
  for (const f of DOC_FIGURE_LIST) {
    total += f.bytes;
    assert.ok(Math.max(f.width, f.height) <= longEdge, `Figure ${f.num} is larger than the ${longEdge}px budget`);
    assert.ok(f.width > 0 && f.height > 0);
    const srcRatio = f.sourceWidth / f.sourceHeight;
    assert.ok(Math.abs(f.width / f.height - srcRatio) < 0.02, `Figure ${f.num} changed aspect ratio`);
    assert.ok(f.docWidthPx > 0 && f.docHeightPx > 0, `Figure ${f.num} has no document layout size`);
  }
  assert.ok(total < 8 * 1024 * 1024, `the pack is ${(total / 1e6).toFixed(1)} MB, over the 8 MB budget`);
});

test('every document image cross-links to a bundled editable figure of the same number', () => {
  const byNum = new Map(VECTORS.map((v) => [v.num, v]));
  for (const f of DOC_FIGURE_LIST) {
    assert.ok(f.vectorSlug, `Figure ${f.num} has no editable counterpart`);
    const v = byNum.get(f.num);
    assert.ok(v, `there is no bundled vector figure ${f.num}`);
    assert.equal(f.vectorSlug, v.slug);
    assert.equal(f.vectorTitle, v.title);
    assert.ok(existsSync(path.join(ROOT, 'src/figures', `${v.slug}.json`)), `${v.slug}.json is missing`);
  }
});

test('the two collections cover exactly the same figure numbers', () => {
  assert.deepEqual(
    DOC_FIGURE_LIST.map((f) => f.num).sort((a, b) => a - b),
    VECTORS.map((v) => v.num).sort((a, b) => a - b),
  );
});
