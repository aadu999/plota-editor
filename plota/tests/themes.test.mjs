/**
 * Every built-in theme is a whole theme.
 *
 * The three properties asserted here are the ones a hand-written theme gets
 * wrong, and the ones the picker cannot show you before you commit:
 *
 * 1. **Completeness.** A theme missing one node or edge key renders a hole —
 *    the shape falls back to nothing at all. Every theme must answer for every
 *    key the reference theme answers for, and carry the full nine-colour
 *    accent series.
 * 2. **Readability.** Label and body text on a filled shape must clear WCAG AA
 *    (4.5:1) against *that shape's own fill*, not against the canvas.
 * 3. **Dark-canvas safety.** `src/view/darkCanvas.ts` dims fills lighter than
 *    L 0.72 and lifts text darker than L 0.5. A fill between those two
 *    thresholds keeps its daylight colour while its dark label is flipped to
 *    white — unreadable. No text-bearing fill may land in that band.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AA, BUILT_IN_THEMES, THEME_SPECS, THEME_BLURBS, VIBRANT_THEMES, TEXT_KINDS,
  buildTheme, contrastRatio, hexToHsl, themeById,
} from '../src/style/themes.ts';
import { THEME } from '../src/engine/theme.ts';

/** The band `darkCanvas.ts` neither dims nor leaves alone. */
const BAND_LO = 0.5;
const BAND_HI = 0.72;

const textPairs = (theme) => {
  const out = [];
  for (const kind of TEXT_KINDS) {
    const s = theme.node[kind];
    if (!s || !s.fill || s.fill === 'none') continue;
    for (const role of ['color', 'bodyColor']) {
      const c = s[role];
      if (!c || c === 'none') continue;
      out.push({ kind, role, fg: c, bg: s.fill, ratio: contrastRatio(c, s.fill) });
    }
  }
  return out;
};

test('every built-in theme has a unique id and a name', () => {
  const ids = BUILT_IN_THEMES.map((t) => t.id);
  assert.equal(new Set(ids).size, ids.length, `duplicate theme ids: ${ids}`);
  for (const t of BUILT_IN_THEMES) {
    assert.ok(t.name && t.name.trim().length, `${t.id} has no display name`);
    assert.equal(themeById(t.id), t, `themeById cannot find ${t.id}`);
  }
});

test('the vibrant set is in BUILT_IN_THEMES and every spec has a blurb', () => {
  for (const t of VIBRANT_THEMES) {
    assert.ok(BUILT_IN_THEMES.includes(t), `${t.id} is built but never offered`);
  }
  for (const spec of THEME_SPECS) {
    assert.ok(THEME_BLURBS[spec.id]?.length, `${spec.id} has no blurb for the picker`);
  }
});

for (const theme of BUILT_IN_THEMES) {
  test(`theme “${theme.name}” is complete`, () => {
    for (const key of Object.keys(THEME.node)) {
      const s = theme.node[key];
      assert.ok(s, `${theme.id} is missing node style “${key}”`);
      // a style that answers for nothing is as bad as a missing one
      assert.ok(
        s.fill !== undefined || s.stroke !== undefined || s.color !== undefined,
        `${theme.id}.node.${key} carries no paint at all`,
      );
    }
    for (const key of Object.keys(THEME.edge)) {
      assert.ok(theme.edge[key], `${theme.id} is missing edge style “${key}”`);
    }
    assert.equal(
      theme.palette.length, THEME.palette.length,
      `${theme.id} accent series is ${theme.palette.length}, expected ${THEME.palette.length}`,
    );
    for (const c of theme.palette) assert.match(c, /^#[0-9A-Fa-f]{6}$/, `${theme.id} palette entry ${c}`);
    assert.ok(hexToHsl(theme.canvasBg), `${theme.id} canvasBg is not a colour`);
    assert.ok(hexToHsl(theme.gridColor), `${theme.id} gridColor is not a colour`);
  });

  test(`theme “${theme.name}” body text clears WCAG AA on its own fill`, () => {
    const pairs = textPairs(theme);
    assert.ok(pairs.length > 10, `${theme.id} exposes almost no readable text (${pairs.length} pairs)`);
    const fails = pairs.filter((p) => p.ratio < AA);
    assert.deepEqual(
      fails.map((p) => `${p.kind}.${p.role} ${p.fg} on ${p.bg} = ${p.ratio.toFixed(2)}:1`),
      [],
    );
  });

  test(`theme “${theme.name}” survives the dark canvas`, () => {
    const stuck = [];
    for (const kind of TEXT_KINDS) {
      const s = theme.node[kind];
      if (!s?.fill || s.fill === 'none') continue;
      const hsl = hexToHsl(s.fill);
      if (!hsl) continue;
      if (hsl.l > BAND_LO && hsl.l < BAND_HI) stuck.push(`${kind} ${s.fill} L=${hsl.l.toFixed(3)}`);
    }
    assert.deepEqual(stuck, [], `${theme.id}: fills in the dark-canvas dead band`);

    // A fill that gets dimmed must carry ink that gets lifted with it, and a
    // fill that is left alone must carry ink that is left alone — otherwise
    // one half of the pair moves and the contrast asserted above evaporates
    // the moment the dark canvas is switched on.
    for (const { kind, role, fg, bg } of textPairs(theme)) {
      const ink = hexToHsl(fg);
      const surface = hexToHsl(bg);
      if (!ink || !surface) continue;
      assert.equal(
        ink.l <= 0.5, surface.l >= BAND_HI,
        `${theme.id}.${kind}.${role}: ${fg} on ${bg} — only one of the pair is remapped by the dark canvas`,
      );
    }
  });
}

test('buildTheme cannot produce a partial theme', () => {
  // a spec whose families are all the same grey still has to answer for
  // every key — the ramp, not the source colours, decides completeness
  const flat = buildTheme({
    id: 'test-flat',
    name: 'Flat',
    blurb: 'test',
    canvasBg: '#FFFFFF',
    gridColor: '#EEEEEE',
    ink: '#111111',
    inkOnDark: '#FFFFFF',
    families: {
      primary: '#555555', info: '#555555', success: '#555555', warning: '#555555',
      danger: '#555555', accent2: '#555555', neutral: '#555555',
    },
    palette: THEME.palette.map(() => '#555555'),
  });
  assert.deepEqual(Object.keys(flat.node).sort(), Object.keys(THEME.node).sort());
  assert.deepEqual(Object.keys(flat.edge).sort(), Object.keys(THEME.edge).sort());
  for (const { ratio } of textPairs(flat)) assert.ok(ratio >= AA, 'flat theme text is unreadable');
});
