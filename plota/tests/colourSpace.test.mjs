/**
 * The colour maths everything else is measured with.
 *
 * If this file is wrong then every guardrail in the feature is wrong in the
 * same direction and none of the other tests would notice, so the primitives
 * are checked against published reference values rather than against
 * themselves: OKLab round-trips, CIELAB values for known greys, CIEDE2000 at
 * its fixed points, and the CVD matrices behaving the way each deficiency is
 * defined to behave.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parseHex, toHex, contrast, luminance, AA, rgbToOklab, oklabToRgb, hexToOklch, oklchToHex,
  withLightness, mix, over, hexToLab, deltaE, simulateCvd, worstDeltaE, cvdMatrixValues,
  hslLightness, hslSaturation, CVD_KINDS, isHex,
} from '../src/colour/space.ts';

test('hex parsing accepts the forms a document actually contains', () => {
  assert.deepEqual(parseHex('#fff'), [255, 255, 255]);
  assert.deepEqual(parseHex('#0F4C81'), [15, 76, 129]);
  assert.deepEqual(parseHex('  #0f4c81 '), [15, 76, 129]);
  assert.equal(parseHex('url(#g)'), null);
  assert.equal(parseHex('none'), null);
  assert.equal(parseHex(undefined), null);
  assert.equal(isHex('#123456'), true);
  assert.equal(isHex('rebeccapurple'), false);
});

test('WCAG luminance and contrast hit their defined fixed points', () => {
  assert.equal(luminance('#FFFFFF'), 1);
  assert.equal(luminance('#000000'), 0);
  assert.equal(contrast('#FFFFFF', '#000000'), 21);
  assert.equal(contrast('#123456', '#123456'), 1);
  // the canonical "mid grey" that sits at 4.5:1 against white
  assert.ok(contrast('#767676', '#FFFFFF') >= AA);
  assert.ok(contrast('#777777', '#FFFFFF') < AA);
});

test('OKLab round-trips every channel of the sRGB cube', () => {
  for (const hex of ['#000000', '#FFFFFF', '#FF0000', '#00FF00', '#0000FF',
    '#0F4C81', '#B45309', '#5EDCF5', '#4B5C6E']) {
    const back = toHex(oklabToRgb(rgbToOklab(parseHex(hex))));
    assert.equal(back, hex.toUpperCase(), `${hex} did not round-trip (got ${back})`);
  }
});

test('OKLCh round-trips and keeps hue when it has to gamut-map', () => {
  const lch = hexToOklch('#0F4C81');
  assert.equal(oklchToHex(lch), '#0F4C81');
  // a chroma sRGB cannot show: the answer must still be that hue, not clipped
  const wild = oklchToHex({ L: lch.L, C: 0.9, h: lch.h });
  const got = hexToOklch(wild);
  assert.ok(Math.abs(got.h - lch.h) < 2, `hue drifted from ${lch.h} to ${got.h}`);
  assert.ok(got.C < 0.9);
});

test('withLightness moves lightness and holds hue', () => {
  const c = withLightness('#0F4C81', 0.9);
  assert.ok(hexToOklch(c).L > 0.85);
  assert.ok(Math.abs(hexToOklch(c).h - hexToOklch('#0F4C81').h) < 6);
});

test('mix and over behave at their endpoints', () => {
  assert.equal(mix('#000000', '#FFFFFF', 0), '#000000');
  assert.equal(mix('#000000', '#FFFFFF', 1), '#FFFFFF');
  assert.equal(over('#FF0000', '#FFFFFF', 1), '#FF0000');
  assert.equal(over('#FF0000', '#FFFFFF', 0), '#FFFFFF');
  // 50 % red over white is the pink the eye actually sees
  assert.equal(over('#FF0000', '#FFFFFF', 0.5), '#FF8080');
});

test('CIELAB matches published values for the reference greys', () => {
  const white = hexToLab('#FFFFFF');
  assert.ok(Math.abs(white.L - 100) < 0.01);
  assert.ok(Math.abs(white.a) < 0.02 && Math.abs(white.b) < 0.02);
  assert.ok(Math.abs(hexToLab('#000000').L) < 0.01);
  // sRGB 128/128/128 is L* 53.585
  assert.ok(Math.abs(hexToLab('#808080').L - 53.585) < 0.05);
});

test('CIEDE2000 is a metric at its fixed points', () => {
  assert.equal(deltaE('#123456', '#123456'), 0);
  assert.ok(Math.abs(deltaE('#000000', '#FFFFFF') - 100) < 0.01);
  assert.ok(Math.abs(deltaE('#FF0000', '#00FF00') - deltaE('#00FF00', '#FF0000')) < 1e-9);
  // a pair that is obviously different, and one that obviously is not
  assert.ok(deltaE('#0F4C81', '#B91C1C') > 40);
  assert.ok(deltaE('#0F4C81', '#0F4C83') < 1);
});

test('deuteranopia collapses red against green, and does not touch blue against yellow', () => {
  const redGreen = deltaE(simulateCvd('#C0392B', 'deuteranopia'), simulateCvd('#27AE60', 'deuteranopia'));
  assert.ok(redGreen < deltaE('#C0392B', '#27AE60') / 2,
    `red/green should collapse under deuteranopia, got ΔE ${redGreen}`);
  const blueYellow = deltaE(simulateCvd('#1F4E9C', 'deuteranopia'), simulateCvd('#F1C40F', 'deuteranopia'));
  assert.ok(blueYellow > 40, `blue/yellow should survive deuteranopia, got ΔE ${blueYellow}`);
});

test('tritanopia collapses blue against green, not red against green', () => {
  const blueGreen = deltaE(simulateCvd('#1F6FEB', 'tritanopia'), simulateCvd('#1FA97C', 'tritanopia'));
  assert.ok(blueGreen < deltaE('#1F6FEB', '#1FA97C'));
  assert.ok(deltaE(simulateCvd('#C0392B', 'tritanopia'), simulateCvd('#27AE60', 'tritanopia')) > 25);
});

test('greys are unchanged by every simulation', () => {
  for (const k of CVD_KINDS) {
    for (const g of ['#000000', '#FFFFFF', '#808080', '#333333']) {
      assert.ok(deltaE(simulateCvd(g, k), g) < 1.5, `${g} moved under ${k}`);
    }
  }
});

test('worstDeltaE is never above the normal-vision distance', () => {
  for (const [a, b] of [['#C0392B', '#27AE60'], ['#0F4C81', '#5EDCF5'], ['#000000', '#FFFFFF']]) {
    assert.ok(worstDeltaE(a, b) <= deltaE(a, b) + 1e-9);
  }
});

test('the feColorMatrix values are a well-formed 20-number matrix', () => {
  for (const k of CVD_KINDS) {
    const v = cvdMatrixValues(k).split(' ');
    assert.equal(v.length, 20);
    assert.ok(v.every((n) => Number.isFinite(Number(n))));
    assert.equal(Number(v[18]), 1);         // alpha passes through untouched
  }
});

test('HSL lightness matches the definition the dark canvas thresholds on', () => {
  assert.equal(hslLightness('#FFFFFF'), 1);
  assert.equal(hslLightness('#000000'), 0);
  assert.equal(hslLightness('#FF0000'), 0.5);
  assert.equal(hslSaturation('#808080'), 0);
  assert.equal(hslSaturation('#FF0000'), 1);
});
