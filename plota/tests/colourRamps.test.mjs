/**
 * Ramps, and the guarantees they are sold with.
 *
 * Every ramp this feature can generate, on every built-in theme, has to satisfy
 * the same four properties. They are asserted exhaustively rather than
 * sampled, because the failure is silent: a ramp that fails AA on the seventh
 * class of the Midnight theme looks perfectly fine in the six-class Citrus Pop
 * screenshot somebody checked it against.
 *
 *   1. AA on the fill (over the whole ramp for gradients);
 *   2. dark-canvas consistency, the same predicate `style/themes.ts` enforces;
 *   3. measured colour-blind separation at or above the published floor;
 *   4. determinism — same theme and count, same colours.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { BUILT_IN_THEMES } from '../src/style/themes.ts';
import {
  themeColours, categoricalRamp, sequentialRamp, divergingRamp, categoricalFloor,
  rampFloor, rampIsSafe, chooseScale, rampFor, tintOf, shadeOf, semanticSwatch, swatchOf,
  sequentialFloor,
} from '../src/colour/ramps.ts';
import { contrast, deltaE, AA, hslLightness, worstDeltaE } from '../src/colour/space.ts';
import {
  darkSafe, DARK_SURFACE_MIN_L, DARK_INK_MAX_L, MIN_SEQUENTIAL_DE, separation,
} from '../src/colour/guardrails.ts';

const COUNTS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 12];

const check = (theme, name, ramp) => {
  for (const s of ramp) {
    const r = contrast(s.ink, s.fill);
    assert.ok(r >= AA,
      `${theme.id} ${name}: ${s.ink} on ${s.fill} is ${r.toFixed(2)}:1, under AA`);
    assert.ok(darkSafe(s.ink, s.fill),
      `${theme.id} ${name}: ${s.ink} on ${s.fill} breaks on the dark canvas ` +
      `(fill L ${hslLightness(s.fill).toFixed(2)}, ink L ${hslLightness(s.ink).toFixed(2)})`);
    assert.ok(s.stroke && s.stroke !== s.fill, `${theme.id} ${name}: no derived border`);
  }
};

test('every categorical ramp is readable and dark-canvas safe on every theme', () => {
  for (const theme of BUILT_IN_THEMES) {
    const tc = themeColours(theme);
    for (const n of COUNTS) check(theme, `categorical(${n})`, categoricalRamp(n, tc));
  }
});

test('every categorical ramp clears its published colour-blind floor', () => {
  const measured = {};
  for (const theme of BUILT_IN_THEMES) {
    const tc = themeColours(theme);
    for (const n of COUNTS) {
      const floor = rampFloor(categoricalRamp(n, tc));
      measured[n] = Math.min(measured[n] ?? Infinity, floor);
      assert.ok(floor >= categoricalFloor(n),
        `${theme.id}: ${n} classes separate by only ΔE ${floor.toFixed(1)}, ` +
        `floor is ${categoricalFloor(n)}`);
    }
  }
  // the floor has to fall with n or it would be a lie; check it does, monotonically
  for (let i = 1; i < COUNTS.length; i++) {
    assert.ok(categoricalFloor(COUNTS[i]) <= categoricalFloor(COUNTS[i - 1]));
  }
  // and eight classes really do stay clearly apart under all three dichromacies
  assert.ok(measured[8] >= 11, `eight-class floor regressed to ΔE ${measured[8]}`);
});

test('categorical ramps are deterministic and prefix-anchored on the theme', () => {
  for (const theme of BUILT_IN_THEMES.slice(0, 4)) {
    const tc = themeColours(theme);
    const a = categoricalRamp(7, tc).map((s) => s.fill);
    const b = categoricalRamp(7, tc).map((s) => s.fill);
    assert.deepEqual(a, b, `${theme.id}: categorical ramp is not deterministic`);
    assert.equal(a[0], categoricalRamp(1, tc)[0].fill, `${theme.id}: first class is not the theme's own`);
  }
});

test('sequential ramps are readable, ordered, and step over the dead band', () => {
  for (const theme of BUILT_IN_THEMES) {
    const tc = themeColours(theme);
    for (const n of [3, 5, 7, 9]) {
      const ramp = sequentialRamp(tc.primary, n, tc);
      check(theme, `sequential(${n})`, ramp);
      assert.equal(ramp.length, n);
      // monotone in lightness — a sequential scale that is not ordered is a
      // categorical scale wearing a hat
      for (let i = 1; i < ramp.length; i++) {
        assert.ok(hslLightness(ramp[i].fill) < hslLightness(ramp[i - 1].fill) + 1e-6,
          `${theme.id}: sequential(${n}) step ${i} got lighter, not darker`);
        assert.ok(deltaE(ramp[i].fill, ramp[i - 1].fill) >= sequentialFloor(n),
          `${theme.id}: sequential(${n}) steps ${i - 1}/${i} are only ` +
          `ΔE ${deltaE(ramp[i].fill, ramp[i - 1].fill).toFixed(1)} apart, ` +
          `floor for ${n} steps is ${sequentialFloor(n)}`);
      }
      // the published floor must fall with n, and must not be a fiction: a
      // short ramp really does step much further than a long one
      assert.ok(sequentialFloor(n) <= sequentialFloor(n - 2));
      assert.ok(sequentialFloor(3) >= 15 && sequentialFloor(5) >= 8.5 && sequentialFloor(7) >= MIN_SEQUENTIAL_DE);
      // nothing may sit in the band the dark canvas neither dims nor leaves
      for (const s of ramp) {
        const L = hslLightness(s.fill);
        const inkDark = hslLightness(s.ink) <= DARK_INK_MAX_L;
        assert.equal(L >= DARK_SURFACE_MIN_L, inkDark,
          `${theme.id}: ${s.fill} sits on the wrong side of the dark-canvas threshold`);
      }
    }
  }
});

test('diverging ramps are symmetric about a pale pivot and readable throughout', () => {
  for (const theme of BUILT_IN_THEMES) {
    const tc = themeColours(theme);
    for (const n of [5, 7, 9]) {
      const ramp = divergingRamp(tc.danger, tc.info, n, tc);
      check(theme, `diverging(${n})`, ramp);
      assert.equal(ramp.length, n);
      const mid = Math.floor(n / 2);
      // the pivot is the palest point; the two ends are the darkest
      for (let i = 0; i < n; i++) {
        if (i === mid) continue;
        assert.ok(hslLightness(ramp[mid].fill) >= hslLightness(ramp[i].fill) - 1e-6,
          `${theme.id}: diverging(${n}) pivot is not the palest step`);
      }
      assert.ok(worstDeltaE(ramp[0].fill, ramp[n - 1].fill) > 20,
        `${theme.id}: diverging(${n}) ends are not tellable apart`);
    }
  }
});

test('tints and shades stay in their band by construction', () => {
  for (const theme of BUILT_IN_THEMES) {
    const tc = themeColours(theme);
    for (const t of [0, 0.25, 0.5, 0.75, 1]) {
      const tint = tintOf(tc.primary, t, tc);
      assert.ok(hslLightness(tint) >= DARK_SURFACE_MIN_L,
        `${theme.id}: tint(${t}) = ${tint} fell below the surface threshold`);
      assert.ok(contrast(tc.ink, tint) >= AA, `${theme.id}: tint(${t}) cannot carry dark ink`);
      const shade = shadeOf(tc.primary, t, tc);
      assert.ok(hslLightness(shade) < DARK_SURFACE_MIN_L,
        `${theme.id}: shade(${t}) = ${shade} rose above the surface threshold`);
      assert.ok(contrast(tc.inkOnDark, shade) >= AA, `${theme.id}: shade(${t}) cannot carry light ink`);
    }
  }
});

test('the reserved semantic swatches are readable in every theme', () => {
  for (const theme of BUILT_IN_THEMES) {
    const tc = themeColours(theme);
    for (const k of ['success', 'warning', 'danger', 'info', 'accent', 'neutral']) {
      for (const strength of ['tint', 'strong']) {
        const s = semanticSwatch(k, tc, strength);
        assert.ok(contrast(s.ink, s.fill) >= AA, `${theme.id} ${k}/${strength} fails AA`);
        assert.ok(darkSafe(s.ink, s.fill), `${theme.id} ${k}/${strength} breaks in dark mode`);
      }
    }
  }
});

// ───────────────────────────────────────────── scale selection
test('numbers straddling zero choose a diverging scale about zero', () => {
  const c = chooseScale(['-40', '-12', '0', '18', '55']);
  assert.equal(c.kind, 'diverging');
  assert.equal(c.pivot, 0);
  assert.equal(c.min, -40);
  assert.equal(c.max, 55);
  assert.deepEqual(c.domain, ['-40', '-12', '0', '18', '55']);
});

test('numbers on one side of zero choose a sequential scale, sorted numerically', () => {
  const c = chooseScale(['100', '9', '25']);
  assert.equal(c.kind, 'sequential');
  assert.deepEqual(c.domain, ['9', '25', '100'], 'string sort would have put 100 first');
});

test('formatted numbers are still numbers', () => {
  assert.equal(chooseScale(['1,200', '340', '90']).kind, 'sequential');
  assert.equal(chooseScale(['12%', '4%', '88%']).kind, 'sequential');
});

test('a recognised ordinal vocabulary is sequential, in its own order', () => {
  const c = chooseScale(['High', 'Low', 'Medium']);
  assert.equal(c.kind, 'sequential');
  assert.deepEqual(c.domain, ['Low', 'Medium', 'High'], 'alphabetical order would be wrong');
  assert.equal(chooseScale(['P1', 'P3', 'P2']).kind, 'sequential');
  assert.deepEqual(chooseScale(['P1', 'P3', 'P2']).domain, ['P3', 'P2', 'P1']);
});

test('unordered strings are categorical, in first-seen order', () => {
  const c = chooseScale(['Payments', 'Identity', 'Ledger', 'Payments']);
  assert.equal(c.kind, 'categorical');
  assert.deepEqual(c.domain, ['Payments', 'Identity', 'Ledger']);
});

test('booleans are two categories, not a ramp', () => {
  assert.equal(chooseScale([true, false, true]).kind, 'categorical');
  assert.equal(chooseScale(['yes', 'no']).kind, 'categorical');
});

test('an empty field does not crash and asks for nothing', () => {
  const c = chooseScale(['', '  ']);
  assert.equal(c.domain.length, 0);
  assert.equal(rampFor(c, themeColours(BUILT_IN_THEMES[0])).length, 1);
});

test('rampFor builds the scale the choice asked for, and it is safe', () => {
  const tc = themeColours(BUILT_IN_THEMES[0]);
  for (const values of [['1', '2', '3', '4'], ['-5', '0', '5'], ['a', 'b', 'c', 'd', 'e']]) {
    const c = chooseScale(values);
    const ramp = rampFor(c, tc);
    assert.ok(rampIsSafe(ramp), `${c.kind} ramp for ${values} is not safe`);
    assert.equal(ramp.length, Math.max(c.kind === 'diverging' ? 3 : 1, c.domain.length));
  }
});

test('separation() reports the pair that actually collapses', () => {
  // ΔE 59 apart in normal vision, indistinguishable under deuteranopia — the
  // exact failure `separation` exists to catch, and the one an eyeballed
  // palette never catches
  const r = separation(['#C0392B', '#488518', '#1F4E9C'], 12);
  assert.equal(r.ok, false, 'a red/green pair is not colour-blind safe');
  assert.deepEqual(new Set(r.worstPair), new Set(['#C0392B', '#488518']));
  assert.ok(r.minDeltaE > 40, 'the pair is far apart in normal vision');
  assert.ok(r.minCvdDeltaE < r.minDeltaE);
});

test('a swatch always brings an ink and a border with it', () => {
  const tc = themeColours(BUILT_IN_THEMES[0]);
  const s = swatchOf('#0F4C81', tc);
  assert.ok(contrast(s.ink, s.fill) >= AA);
  assert.notEqual(s.stroke, s.fill);
});
