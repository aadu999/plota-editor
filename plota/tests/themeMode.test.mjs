/**
 * Light, dark, and following the machine — for the whole application.
 *
 * Reported as "the doesn't have a solid light dark mode it only changes for
 * the diagram": every chrome colour was a dark literal on `:root`, and the one
 * button that looked like a theme switch re-mapped the document canvas only.
 * The two properties that matter are asserted here — the mode resolves and
 * persists correctly, and the light palette is *complete*, since a token
 * declared for dark and forgotten for light silently keeps its dark value and
 * reads as a hole in the panel.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  THEME_MODES, THEME_LABEL, isThemeMode, nextThemeMode, resolveTheme,
} from '../src/ui/themeMode.ts';
import { canonSrc } from './sourceText.mjs';

const CSS = readFileSync(new URL('../src/ui/styles.css', import.meta.url), 'utf8');

/** Every `--c-*` custom property declared inside one selector's block. */
function tokensIn(selector) {
  const at = CSS.indexOf(selector);
  assert.ok(at >= 0, `${selector} not found in styles.css`);
  const open = CSS.indexOf('{', at);
  const close = CSS.indexOf('\n}', open);
  const block = CSS.slice(open, close);
  return new Set([...block.matchAll(/^\s*(--c-[\w-]+)\s*:/gm)].map((m) => m[1]));
}

test('the light palette declares every colour the dark one does', () => {
  const dark = tokensIn(':root {');
  const light = tokensIn(":root[data-theme='light']");
  assert.ok(dark.size >= 25, `expected a real palette, found ${dark.size} tokens`);
  const missing = [...dark].filter((t) => !light.has(t));
  assert.deepEqual(missing, [],
    `light mode would inherit these dark values: ${missing.join(', ')}`);
  // and nothing invented only for light, which would be dead in dark
  const extra = [...light].filter((t) => !dark.has(t));
  assert.deepEqual(extra, [], `declared for light only: ${extra.join(', ')}`);
});

test('light mode redefines the shadow, not just the colours', () => {
  const at = CSS.indexOf(":root[data-theme='light']");
  const block = CSS.slice(at, CSS.indexOf('\n}', at));
  assert.match(block, /--shadow:/, 'a dark drop shadow on a white panel reads as dirt');
});

test('the cycle visits every mode and returns', () => {
  let m = THEME_MODES[0];
  const seen = [m];
  for (let i = 0; i < THEME_MODES.length; i++) { m = nextThemeMode(m); seen.push(m); }
  assert.deepEqual(seen, [...THEME_MODES, THEME_MODES[0]]);
  for (const mode of THEME_MODES) assert.ok(THEME_LABEL[mode], `${mode} has no label`);
});

test('"system" is resolved to one of the two palettes, never used as a third', () => {
  assert.equal(resolveTheme('system', 'light'), 'light');
  assert.equal(resolveTheme('system', 'dark'), 'dark');
  // an explicit choice ignores the machine
  assert.equal(resolveTheme('light', 'dark'), 'light');
  assert.equal(resolveTheme('dark', 'light'), 'dark');
});

test('a stored value that is not a mode is rejected rather than put on <html>', () => {
  for (const good of THEME_MODES) assert.equal(isThemeMode(good), true);
  for (const bad of ['Dark', '', null, undefined, 0, {}, 'auto']) {
    assert.equal(isThemeMode(bad), false, `${JSON.stringify(bad)} must not pass`);
  }
});

test('applyThemeMode marks the root and sets color-scheme', async () => {
  // a minimal document stand-in: the module must not reach for anything else
  const attrs = {};
  const style = {};
  globalThis.document = {
    documentElement: { setAttribute: (k, v) => { attrs[k] = v; }, style },
  };
  try {
    const { applyThemeMode } = await import('../src/ui/themeMode.ts?apply');
    const got = applyThemeMode('light');
    assert.equal(got, 'light');
    assert.equal(attrs['data-theme'], 'light');
    assert.equal(attrs['data-theme-mode'], 'light');
    assert.equal(style.colorScheme, 'light', 'native widgets have to follow, or the seams show');
    applyThemeMode('dark');
    assert.equal(attrs['data-theme'], 'dark');
    // the *mode* is recorded separately from what it resolved to
    applyThemeMode('system');
    assert.equal(attrs['data-theme-mode'], 'system');
    assert.ok(['light', 'dark'].includes(attrs['data-theme']));
  } finally {
    delete globalThis.document;
  }
});

test('no chrome rule outside the palette blocks hard-codes an opaque surface', () => {
  // the light palette cannot reach a literal, so a literal surface is a hole:
  // these are the exact values that were found and tokenised
  const body = CSS.slice(CSS.indexOf('/* ── reset-ish'));
  for (const gone of ['#253044', '#05070B', '#36516B', 'rgba(4, 8, 14, .55)', 'rgba(14, 20, 32, 0.94)']) {
    assert.ok(!body.includes(gone), `${gone} is a hard-coded surface — use a token`);
  }
});

// ───────────────────────────────── one control, not three
test('the toolbar has exactly one appearance control', () => {
  const bar = readFileSync(new URL('../src/view/ViewToolbar.tsx', import.meta.url), 'utf8');
  // Reported as "the dark light mode switch appears multiple places": the app
  // theme and the dark-canvas preview were two adjacent buttons drawing
  // near-identical crescents, next to Presentation. Both still exist — one is
  // now inside the other's menu.
  assert.equal((bar.match(/<AppearanceMenu\s*\/>/g) ?? []).length, 1,
    'the appearance menu is mounted once, or not at all');
  assert.ok(!/icon="contrast"/.test(bar),
    'the dark-canvas toggle is back in the toolbar as its own button');
  assert.ok(!/cycleThemeMode\(\)/.test(bar),
    'the cycle button is back — appearance is a menu, so the modes are named');
  // the three app modes are rendered from THEME_MODES, so the attribute is a
  // binding rather than three literals — assert the binding and the source
  assert.match(bar, /data-appearance=\{m\}/, 'the app modes are not tagged for the harness');
  assert.match(bar, /THEME_MODES\.map/, 'the modes are not rendered from the one list');
  for (const item of ['data-appearance="canvas"', 'data-appearance="document"']) {
    assert.ok(bar.includes(item), `${item} is missing from the appearance menu`);
  }
});

test('the menu says which "dark" is which', () => {
  const bar = readFileSync(new URL('../src/view/ViewToolbar.tsx', import.meta.url), 'utf8');
  // the three are only tellable apart by what the menu says about them
  assert.match(bar, /This app/, 'the app group is unlabelled');
  assert.match(bar, /This drawing/, 'the drawing group is unlabelled');
  assert.match(bar, /exports keep the document/i, 'the preview does not say it is screen-only');
  assert.match(bar, /exports change too/i, 'applying to the document does not say it changes exports');
});

test('a toolbar dropdown closes on a press anywhere, including the canvas', () => {
  // The canvas calls `stopPropagation` on its own pointerdown, so a
  // bubble-phase listener on `window` never saw a click on the drawing and the
  // menu stayed open behind it. Every dropdown listens in the capture phase.
  for (const rel of ['src/view/ViewToolbar.tsx', 'src/ui/Toolbar.tsx']) {
    // quote style is the formatter's business — see tests/sourceText.mjs
    const f = canonSrc(rel);
    const bubble = f.match(/addEventListener\('pointerdown', onDown\)(?!\s*,)/g) ?? [];
    assert.deepEqual(bubble, [], `${rel}: a dropdown still dismisses in the bubble phase`);
    assert.ok(/addEventListener\('pointerdown', onDown, true\)/.test(f), `${rel}: no capture-phase dismissal`);
  }
});
