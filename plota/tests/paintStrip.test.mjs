/**
 * Colour maths and the recently-used list.
 *
 * The strip is only trustworthy if the colours in it come from the document
 * theme and every one of them can be *said out loud* — a `menuitemradio` whose
 * whole content is a background colour is, to a screen reader, a button with
 * no name. So: derivation, naming, and the MRU reducer.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  hexToRgb, rgbToHex, normaliseHex, mixHex, luminance, isLight, colourName,
  fillPalette, strokePalette, FILL_TINT, STRIP_COLUMNS,
} from '../src/ui/palette.ts';
import { pushRecent, RECENT_MAX } from '../src/ui/recentColours.ts';

const THEME = { palette: ['#0F4C81', '#0E7490', '#15803D', '#B45309', '#B91C1C', '#6D28D9', '#4B5C6E', '#0B1F3A', '#5EDCF5'] };

// ───────────────────────────────────────────────── conversion
test('hex parsing accepts long, short and un-hashed forms', () => {
  assert.deepEqual(hexToRgb('#0F4C81'), [15, 76, 129]);
  assert.deepEqual(hexToRgb('0f4c81'), [15, 76, 129]);
  assert.deepEqual(hexToRgb('#fff'), [255, 255, 255]);
  assert.equal(hexToRgb('rgb(1,2,3)'), null);
  assert.equal(hexToRgb('none'), null);
});

test('round-tripping a colour normalises it to upper-case #RRGGBB', () => {
  assert.equal(rgbToHex([15, 76, 129]), '#0F4C81');
  assert.equal(normaliseHex('#0f4c81'), '#0F4C81');
  assert.equal(normaliseHex('#fff'), '#FFFFFF');
  assert.equal(normaliseHex('none'), 'none');
  assert.equal(normaliseHex(undefined), '');
});

test('mixHex interpolates and clamps at both ends', () => {
  assert.equal(mixHex('#000000', '#FFFFFF', 0), '#000000');
  assert.equal(mixHex('#000000', '#FFFFFF', 1), '#FFFFFF');
  assert.equal(mixHex('#000000', '#FFFFFF', 0.5), '#808080');
  assert.equal(mixHex('#000000', '#FFFFFF', 5), '#FFFFFF', 'out of range clamps');
  assert.equal(mixHex('nonsense', '#FFFFFF', 0.5), 'nonsense', 'garbage in, unchanged out');
});

test('luminance orders black, mid and white, and isLight splits them', () => {
  assert.ok(luminance('#000000') < luminance('#808080'));
  assert.ok(luminance('#808080') < luminance('#FFFFFF'));
  assert.equal(isLight('#FFFFFF'), true);
  assert.equal(isLight('#0B1F3A'), false);
});

// ───────────────────────────────────────────────── naming
test('every theme colour has a spoken name', () => {
  for (const c of THEME.palette) {
    const n = colourName(c);
    assert.ok(n && n.trim().length > 1, `${c} has no name`);
  }
  assert.equal(colourName('#0F4C81'), 'Deep blue');
  assert.equal(colourName('#15803D'), 'Green');
  assert.equal(colourName('#FFFFFF'), 'White');
});

test('unknown colours are named by hue and lightness, greys by lightness alone', () => {
  assert.equal(colourName('#FF0000'), 'Red');
  assert.equal(colourName('#00FF00'), 'Light green');
  assert.equal(colourName('#15803D'), 'Green');
  assert.equal(colourName('#0000FF'), 'Deep blue');
  assert.equal(colourName('#3B82F6'), 'Blue');
  assert.equal(colourName('#EAF2F9'), 'Pale blue');
  assert.equal(colourName('#7F7F7F'), 'Grey');
  assert.equal(colourName('#F2F2F2'), 'White');
  assert.equal(colourName('#0A0A0A'), 'Black');
  assert.equal(colourName('none'), 'No colour');
});

test('colourName never returns an empty string, whatever it is handed', () => {
  for (const v of ['', 'not a colour', '#12', '#GGGGGG', 'rgb(0,0,0)']) {
    assert.ok(colourName(v).trim().length > 0, `empty name for ${JSON.stringify(v)}`);
  }
});

// ───────────────────────────────────────────────── derivation
test('the stroke row is the theme palette, verbatim and in order', () => {
  const s = strokePalette(THEME);
  assert.deepEqual(s.map((e) => e.value), THEME.palette.slice(0, STRIP_COLUMNS - 2));
  assert.ok(s.every((e) => e.name.trim().length > 0));
});

test('the fill row is white plus the palette mixed towards paper', () => {
  const f = fillPalette(THEME);
  assert.equal(f[0].value, '#FFFFFF');
  assert.equal(f[1].value, mixHex(THEME.palette[0], '#FFFFFF', FILL_TINT));
  assert.ok(f.every((e) => isLight(e.value)), 'a fill must stay readable behind dark label text');
});

test('both rows leave two cells for the transparent and custom chips', () => {
  // spread far enough apart that the tinted fills stay distinct after rounding
  const wide = { palette: Array.from({ length: 30 }, (_, i) => `#${(i * 8).toString(16).padStart(2, '0')}00${(i * 5).toString(16).padStart(2, '0')}`) };
  assert.equal(fillPalette(wide).length, STRIP_COLUMNS - 2);
  assert.equal(strokePalette(wide).length, STRIP_COLUMNS - 2);
});

test('a duplicated or malformed palette entry is dropped rather than rendered twice', () => {
  const messy = { palette: ['#0F4C81', '#0f4c81', 'chartreuse', '', '#15803D'] };
  assert.deepEqual(strokePalette(messy).map((e) => e.value), ['#0F4C81', '#15803D']);
  const fills = fillPalette(messy);
  assert.equal(new Set(fills.map((e) => e.value)).size, fills.length);
});

test('a theme with no palette at all still yields a usable white fill row', () => {
  assert.deepEqual(fillPalette(undefined).map((e) => e.value), ['#FFFFFF']);
  assert.deepEqual(strokePalette({}), []);
});

// ───────────────────────────────────────────────── recents
test('the recents reducer is newest-first, de-duplicated and capped', () => {
  let l = [];
  l = pushRecent(l, '#111111');
  l = pushRecent(l, '#222222');
  l = pushRecent(l, '#111111');
  assert.deepEqual(l, ['#111111', '#222222'], 'a repeat moves to the front, it does not duplicate');
  assert.equal(pushRecent(l, '#111111').length, 2);
});

test('recents ignore case when de-duplicating and normalise what they store', () => {
  const l = pushRecent(pushRecent([], '#aabbcc'), '#AABBCC');
  assert.deepEqual(l, ['#AABBCC']);
});

test('recents stop at the cap, discarding the oldest', () => {
  let l = [];
  for (let i = 0; i < RECENT_MAX + 5; i++) l = pushRecent(l, `#${i.toString(16).padStart(2, '0')}0000`);
  assert.equal(l.length, RECENT_MAX);
  assert.equal(l[0], `#${(RECENT_MAX + 4).toString(16).padStart(2, '0').toUpperCase()}0000`);
});

test('"no fill" is never remembered as a colour', () => {
  assert.deepEqual(pushRecent(['#111111'], 'none'), ['#111111']);
  assert.deepEqual(pushRecent(['#111111'], ''), ['#111111']);
});
