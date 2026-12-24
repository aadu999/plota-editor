import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ALL_SHORTCUTS, CHROME_SHORTCUTS, OTHER_SHORTCUTS, matchShortcut, displayCombo,
} from '../src/ui/shortcuts.ts';

const key = (k, o = {}) => ({ key: k, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...o });
const ctrl = (k, o = {}) => key(k, { ctrlKey: true, ...o });
const cmd = (k, o = {}) => key(k, { metaKey: true, ...o });

test('nothing the UI advertises is left unbound', () => {
  const orphans = ALL_SHORTCUTS.filter((s) => s.boundIn === 'unbound');
  assert.deepEqual(orphans, [], `unbound: ${orphans.map((s) => s.combo).join(', ')}`);
});

test('the table has no duplicate ids or duplicate combos', () => {
  const ids = ALL_SHORTCUTS.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length);
  const combos = CHROME_SHORTCUTS.map((s) => s.combo);
  assert.equal(new Set(combos).size, combos.length);
});

test('the clipboard trio and paste-in-place match', () => {
  assert.equal(matchShortcut(ctrl('x')), 'cut');
  assert.equal(matchShortcut(ctrl('c')), 'copy');
  assert.equal(matchShortcut(ctrl('v')), 'paste');
  assert.equal(matchShortcut(ctrl('v', { shiftKey: true })), 'pasteInPlace');
  assert.equal(matchShortcut(ctrl('V', { shiftKey: true })), 'pasteInPlace');
});

test('⌘ counts as the modifier too', () => {
  assert.equal(matchShortcut(cmd('c')), 'copy');
  assert.equal(matchShortcut(cmd('x')), 'cut');
});

test('the z-order pairs match, including the shifted bracket glyphs', () => {
  assert.equal(matchShortcut(ctrl(']')), 'bringToFront');
  assert.equal(matchShortcut(ctrl('[')), 'sendToBack');
  assert.equal(matchShortcut(ctrl('}', { shiftKey: true })), 'bringForward');
  assert.equal(matchShortcut(ctrl('{', { shiftKey: true })), 'sendBackward');
  assert.equal(matchShortcut(ctrl(']', { shiftKey: true })), 'bringForward');
});

test('the export dialog and the import picker match', () => {
  assert.equal(matchShortcut(ctrl('e', { shiftKey: true })), 'exportDialog');
  assert.equal(matchShortcut(ctrl('o')), 'importDiagram');
});

test('unmodified keys and Alt combos are left to their own owners', () => {
  assert.equal(matchShortcut(key('c')), null);
  assert.equal(matchShortcut(key('v')), null);
  assert.equal(matchShortcut(ctrl('c', { altKey: true })), null, 'Ctrl+Alt+C belongs to the format painter');
  assert.equal(matchShortcut(ctrl('v', { altKey: true })), null, 'Ctrl+Alt+V belongs to the format painter');
});

test('shortcuts owned elsewhere never match the chrome table', () => {
  // these are bound by Canvas / the view feature / the palette and must fall through
  const foreign = [ctrl('z'), ctrl('z', { shiftKey: true }), ctrl('a'), ctrl('d'), ctrl('g'),
    ctrl('g', { shiftKey: true }), ctrl('l'), ctrl('k'), ctrl('f'), ctrl('1'), ctrl('2'), ctrl('i'),
    ctrl('h', { shiftKey: true }), key('F5'), key('Delete'), key('Enter'), key('ArrowLeft')];
  for (const e of foreign) assert.equal(matchShortcut(e), null, `${e.key} leaked into the chrome table`);
});

test('every chrome shortcut in the table is reachable through matchShortcut', () => {
  const reachable = new Set();
  const letters = 'abcdefghijklmnopqrstuvwxyz0123456789[]{}+-=';
  for (const k of letters) {
    for (const shift of [false, true]) {
      const hit = matchShortcut(ctrl(k, { shiftKey: shift }));
      if (hit) reachable.add(hit);
    }
  }
  for (const s of CHROME_SHORTCUTS) assert.ok(reachable.has(s.id), `${s.id} (${s.combo}) is unreachable`);
});

test('combos print for both platforms', () => {
  assert.equal(displayCombo('mod+shift+v', false), 'Ctrl+⇧+v');
  assert.equal(displayCombo('mod+shift+v', true), '⌘⇧v');
  assert.equal(displayCombo('alt+r', false), 'Alt+r');
});

test('the audit table names a real owner for every entry', () => {
  // must match the ShortcutOwner union in src/ui/shortcuts.ts, minus 'unbound'
  const owners = new Set(['Shell.useChromeShortcuts', 'Canvas', 'CommandPalette',
    'view/index', 'style/index', 'ai/CommandBar', 'ui/ColourStrip', 'dsl']);
  for (const s of [...CHROME_SHORTCUTS, ...OTHER_SHORTCUTS]) {
    assert.ok(owners.has(s.boundIn), `${s.id}: ${s.boundIn}`);
    assert.ok(s.label.trim().length > 0);
    assert.ok(s.combo.trim().length > 0);
  }
});
