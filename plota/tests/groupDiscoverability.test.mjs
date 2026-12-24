/**
 * "Also no option to group/ungroup."
 *
 * Both actions existed and worked: `menuActions.group`/`ungroup` call the
 * store, the right-click menu lists them, the command palette lists them, and
 * Canvas binds ⌘G / ⌘⇧G. What did not exist was anything *visible* — nothing
 * on the toolbar, which is where a user looks for an action on the selection.
 * An action you have to already know about is not an option, and that is what
 * the report was about.
 *
 * So this pins the surfaces, not the store: the toolbar offers both, wired to
 * the same `menuActions` ids everything else uses (one implementation, one
 * undo label), enabled only when the selection can take them, and drawn with
 * glyphs that exist. JSX cannot be mounted from `node:test`, so the toolbar is
 * pinned by the structure of its source, the same way
 * `edgeLayerPaintOrder.test.mjs` pins `Canvas.tsx`.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { MENU_ACTION_IDS } from '../src/ui/menuModel.ts';
import { ALL_SHORTCUTS } from '../src/ui/shortcuts.ts';
import { canonSrc } from './sourceText.mjs';

// quote style and line breaks normalised away — see tests/sourceText.mjs
const toolbar = canonSrc('src/ui/Toolbar.tsx');
const icons = canonSrc('src/ui/icons.tsx');
const menus = canonSrc('src/ui/menuModel.ts');

test('the toolbar actually renders the buttons, not merely defines them', () => {
  // the failure this guards against is a real one: a component that exists,
  // compiles, is tested by name - and is never placed in the header
  const at = toolbar.indexOf("<header className='toolbar'");
  assert.ok(at >= 0, 'the toolbar still has a header');
  const header = toolbar.slice(at);
  assert.match(header, /<GroupButtons \/>/,
    'GroupButtons has to be inside the rendered header to be an option at all');
});

test('the toolbar offers both actions', () => {
  for (const id of ['group', 'ungroup']) {
    assert.match(toolbar, new RegExp(`runMenuAction\\('${id}'`),
      `the toolbar must reach '${id}' — a keyboard shortcut is not an option, it is a secret`);
    assert.match(toolbar, new RegExp(`icon='${id}'`), `'${id}' needs a glyph of its own`);
  }
});

test('the toolbar runs the same action the context menu runs', () => {
  // not its own copy of the store call: two implementations drift, and the
  // undo entry would read differently depending on which one the user used
  assert.ok(!/groupSelection\(\)/.test(toolbar) && !/ungroupSelection\(\)/.test(toolbar),
    'the toolbar must delegate to menuActions, not call the store itself');
  for (const id of ['group', 'ungroup']) {
    assert.ok(MENU_ACTION_IDS.includes(id), `'${id}' is a real menu action`);
    assert.match(menus, new RegExp(`action: '${id}'`), 'and the context menu still lists it');
  }
});

test('both buttons state when they are unavailable rather than failing silently', () => {
  assert.match(toolbar, /canGroup = TF\.topLevelSelection\(nodes, sel\)\.length > 1/,
    'group needs two or more top-level shapes — the same test the command palette uses');
  assert.match(toolbar, /canUngroup = sel\.some\(\(id\) => TF\.isContainer\(nodes\[id\]\)\)/,
    'ungroup needs a container in the selection');
  assert.match(toolbar, /disabled=\{!canGroup\}/);
  assert.match(toolbar, /disabled=\{!canUngroup\}/);
});

test('the glyphs the buttons ask for exist and are drawable', () => {
  for (const id of ['group', 'ungroup']) {
    const m = icons.match(new RegExp(`[ {]${id}: '([^']+)'`));
    assert.ok(m, `icons.tsx defines a '${id}' path`);
    assert.ok(m[1].length > 20, `'${id}' has real path data, not a placeholder`);
    assert.match(icons, new RegExp(`'${id}'`), `'${id}' is a declared IconName`);
  }
});

test('the shortcut the button advertises is the one the app binds', () => {
  const byId = Object.fromEntries(ALL_SHORTCUTS.map((s) => [s.id, s]));
  assert.equal(byId.group.combo, 'mod+g');
  assert.equal(byId.ungroup.combo, 'mod+shift+g');
  assert.notEqual(byId.group.boundIn, 'unbound');
  assert.notEqual(byId.ungroup.boundIn, 'unbound');
  // and the button's tooltip quotes them, so the toolbar teaches the shortcut
  assert.match(toolbar, /Group selection \(\$\{mod\(\)\}G\)/);
  assert.match(toolbar, /Ungroup \(\$\{mod\(\)\}⇧G\)/);
});

test('the context menu uses the same two glyphs, so one action looks like one action', () => {
  assert.match(menus, /id: 'group', label: 'Group', icon: 'group'/);
  assert.match(menus, /id: 'ungroup', label: 'Ungroup', icon: 'ungroup'/);
});
