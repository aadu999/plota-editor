/**
 * The right rail: one scroll container, one gradient editor.
 *
 * ### Defect 1 — "the right side bar is not scroll able for colours"
 *
 * The rail's scroll was per-panel. Measured before the fix:
 * `grep -c panel-scroll` gave 1 in `src/ui/Inspector.tsx` and 1 in
 * `src/ai/CopilotPanel.tsx` and **0** in `src/colour/feature.tsx` and
 * `src/layout/feature.tsx` — the other two panels registered with
 * `side: 'right'`. Those two therefore overflowed the rail with no scrollbar
 * and everything below the fold was unreachable. The fix moves the scroll onto
 * the shared container in `ui/Shell.tsx` that renders whichever right-rail tab
 * is active, so a panel cannot forget it.
 *
 * ### Defects 2 and 3 — one gradient editor, and it can author stops
 *
 * Two gradient editors shipped in the same rail. The Colour tab's could
 * express exactly two stops of one base colour and could not read the
 * selection back; the Inspector's `ui/FillControl.tsx` reads the selection
 * through `readFill()` and edits stops one at a time. The Inspector's is the
 * one kept — it is also the control `tests/inspectorModel.test.mjs` holds
 * responsible for `fillGradient`/`fillFlat` — and the four presets moved into
 * it as quick starts.
 *
 * ### What these assertions are and are not
 *
 * Nothing here can render React or lay anything out: `node_modules` is empty.
 * These are source-level structural checks, the same kind
 * `edgeLayerPaintOrder.test.mjs` uses for the canvas. They prove the scroll
 * container **exists and encloses the tab body**, and that the CSS rule that
 * makes it scroll **is declared**. They do NOT prove anything visibly scrolls;
 * only a browser can show that.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

const SHELL = 'src/ui/Shell.tsx';
const CSS = 'src/ui/styles.css';
const FILL = 'src/ui/FillControl.tsx';
const COLOUR = 'src/colour/feature.tsx';

/** The body of a single CSS rule, by selector. */
function rule(css, selector) {
  const m = new RegExp(`(^|\\})\\s*${selector.replace('.', '\\.')}\\s*\\{([^}]*)\\}`, 'm').exec(css);
  return m ? m[2] : null;
}

// ───────────────────────────────────────────── defect 1: the scroll container
test('the right rail owns one scroll container, and it encloses the tab body', () => {
  const s = src(SHELL);
  // the wrapper may carry other attributes (id, role, aria-label) as long as it
  // is a <div> whose class is rail-body
  const open = s.search(/<div\b[^>]*\bclassName="rail-body"[^>]*>/);
  assert.ok(open >= 0, 'ui/Shell.tsx must wrap the right-rail tab body in .rail-body');
  const close = s.indexOf('</div>', open);
  const inner = s.slice(open, close);
  // whichever tab is active — a registered panel, or the built-in Inspector —
  // is rendered inside this one box, so the scroll is never the panel's job
  assert.match(inner, /\.render\(\)/, 'registered right panels must render inside .rail-body');
  assert.match(inner, /<Inspector \/>/, 'the built-in Inspector must render inside .rail-body');
});

test('.rail-body is declared to scroll, and to be allowed to', () => {
  const body = rule(src(CSS), '.rail-body');
  assert.ok(body, 'styles.css must declare .rail-body');
  assert.match(body, /overflow:\s*auto/);
  // without min-height:0 a flex item refuses to shrink below its content and
  // overflow:auto never fires — this pair is the whole mechanism, and it is
  // the same pair .panel-scroll uses
  assert.match(body, /min-height:\s*0/);
  assert.match(body, /flex:\s*1 1 auto/);
});

test('a panel with its own .panel-scroll still nests inside it without a second scrollbar', () => {
  // The inner box is flex:1 1 auto with min-height:0, so it sizes to .rail-body
  // exactly and .rail-body never overflows. Asserting the declarations that
  // make that true, not the rendered result.
  const css = src(CSS);
  assert.match(rule(css, '.panel-scroll'), /flex:\s*1 1 auto/);
  assert.match(rule(css, '.panel-scroll'), /min-height:\s*0/);
  // .inspector is the intermediate box between .rail-body and .panel-scroll
  assert.match(css, /\.inspector\s*\{[^}]*flex:\s*1 1 auto/);
});

// ───────────────────────────────────────────── defects 2 & 3: one editor
test('exactly one file in src/ edits gradient stops', () => {
  const files = ['src/ui/FillControl.tsx', 'src/colour/feature.tsx', 'src/ui/Inspector.tsx', 'src/style/StyleSections.tsx'];
  const editors = files.filter((f) => /\b(addStop|removeStop|setStop)\s*\(/.test(src(f)));
  assert.deepEqual(editors, [FILL],
    `stop editing must live in one place; found it in: ${editors.join(', ')}`);
});

test('the Colour tab no longer carries a second gradient editor', () => {
  const s = src(COLOUR);
  assert.ok(!/function GradientSection/.test(s), 'the duplicate editor must be gone, not merely unrendered');
  // GRADIENT_PRESETS is still read exactly once here — by the command
  // registrations (`colour.gradient.*`), which are one-click applications of a
  // preset, not an editor. A second occurrence means the panel grew one back.
  const uses = (s.match(/GRADIENT_PRESETS\.map/g) ?? []).length;
  assert.equal(uses, 1, `colour/feature.tsx renders GRADIENT_PRESETS ${uses} times; only the command list may`);
  assert.ok(!/applyGradientToSelection\(g\)/.test(s), 'no panel control may apply an editor-built gradient here');
  // and it points the user at the surviving one, because the Colour tab is
  // where they went looking for it
  // (the rail tab is labelled "Inspect", with Fill under its Style section)
  assert.match(s, /Inspect › Style › Fill/);
});

test('the surviving editor offers the presets as quick starts and real stop editing', () => {
  const s = src(FILL);
  assert.match(s, /GRADIENT_PRESETS\.map/, 'the four presets moved here');
  assert.match(s, /buildGradient\(flat, pr\.id\)/, 'a preset must re-ramp the colour already painted, via flatten()');
  for (const fn of ['addStop', 'removeStop', 'setStop']) {
    assert.match(s, new RegExp(`${fn}\\(`), `the editor must be able to ${fn}`);
  }
  // add/remove/recolour/reposition — a stop's offset slider is what reorders
  // them, because normaliseGradient sorts by offset
  assert.match(s, /Stop \$\{i \+ 1\} position/);
});
