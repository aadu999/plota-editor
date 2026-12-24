/** The hold-Space pan state machine. */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SPACE_PAN_IDLE, isSpaceKey, isTypingTarget,
  spacePanCancel, spacePanDown, spacePanUp,
} from '../src/canvas/spacePan.ts';

const el = (tagName, extra = {}) => ({ tagName, closest: () => null, ...extra });
const inside = (tagName, sel) => ({ tagName, closest: (q) => (q.includes(sel) ? {} : null) });

test('what counts as the space bar', () => {
  assert.ok(isSpaceKey(' '));
  assert.ok(isSpaceKey('Spacebar'));
  assert.ok(isSpaceKey('Space'));
  assert.ok(!isSpaceKey('s'));
  assert.ok(!isSpaceKey('Enter'));
});

test('hold Space: pan on, previous tool remembered, page scroll suppressed', () => {
  const r = spacePanDown(SPACE_PAN_IDLE, { key: ' ', target: el('DIV') }, 'connect');
  assert.equal(r.setTool, 'pan');
  assert.equal(r.preventDefault, true);
  assert.deepEqual(r.state, { active: true, prevTool: 'connect' });
});

test('release restores the exact tool that was active', () => {
  for (const tool of ['select', 'connect', 'text', 'shape', 'pan']) {
    const down = spacePanDown(SPACE_PAN_IDLE, { key: ' ', target: el('DIV') }, tool);
    const up = spacePanUp(down.state, { key: ' ' });
    assert.equal(up.setTool, tool, tool);
    assert.deepEqual(up.state, SPACE_PAN_IDLE);
  }
});

test('key repeat never overwrites the remembered tool with pan', () => {
  let s = spacePanDown(SPACE_PAN_IDLE, { key: ' ', target: el('DIV') }, 'shape');
  for (let i = 0; i < 5; i++) {
    const r = spacePanDown(s.state, { key: ' ', repeat: true, target: el('DIV') }, 'pan');
    assert.equal(r.setTool, null, 'a repeat changes nothing');
    assert.equal(r.preventDefault, true, 'a repeat still swallows the keystroke');
    s = r;
  }
  assert.equal(spacePanUp(s.state, { key: ' ' }).setTool, 'shape');
});

test('a tap with no drag cannot strand the canvas in pan mode', () => {
  const down = spacePanDown(SPACE_PAN_IDLE, { key: ' ', target: el('DIV') }, 'select');
  const up = spacePanUp(down.state, { key: ' ' });
  assert.equal(up.state.active, false);
  assert.equal(up.setTool, 'select');
});

test('losing the window releases the hold — the keyup goes somewhere else', () => {
  const down = spacePanDown(SPACE_PAN_IDLE, { key: ' ', target: el('DIV') }, 'text');
  const blur = spacePanCancel(down.state);
  assert.equal(blur.setTool, 'text');
  assert.deepEqual(blur.state, SPACE_PAN_IDLE);
  // and a late keyup afterwards is inert
  assert.equal(spacePanUp(blur.state, { key: ' ' }).setTool, null);
});

test('cancel while idle does nothing at all', () => {
  const r = spacePanCancel(SPACE_PAN_IDLE);
  assert.equal(r.setTool, null);
  assert.equal(r.preventDefault, false);
  assert.deepEqual(r.state, SPACE_PAN_IDLE);
});

test('Space types a space in every editable surface instead of panning', () => {
  const typing = [
    el('INPUT'), el('TEXTAREA'), el('SELECT'),
    el('DIV', { isContentEditable: true }),
    inside('DIV', '.dg-text-edit'),      // the inline node text editor
    inside('DIV', '.dsl-pane'),          // the DSL code pane
  ];
  for (const t of typing) {
    assert.ok(isTypingTarget(t), t.tagName);
    const r = spacePanDown(SPACE_PAN_IDLE, { key: ' ', target: t }, 'select');
    assert.equal(r.setTool, null);
    assert.equal(r.preventDefault, false, 'the space must reach the field');
    assert.deepEqual(r.state, SPACE_PAN_IDLE);
  }
});

test('an ordinary canvas element is not a typing target', () => {
  assert.ok(!isTypingTarget(el('DIV')));
  assert.ok(!isTypingTarget(el('svg')));
  assert.ok(!isTypingTarget(null));
});

test('modified Space is left to the browser (Ctrl/Cmd/Alt Space)', () => {
  for (const mod of ['ctrlKey', 'metaKey', 'altKey']) {
    const r = spacePanDown(SPACE_PAN_IDLE, { key: ' ', target: el('DIV'), [mod]: true }, 'select');
    assert.equal(r.setTool, null, mod);
    assert.equal(r.preventDefault, false, mod);
  }
});

test('a non-space key never touches the machine', () => {
  const down = spacePanDown(SPACE_PAN_IDLE, { key: ' ', target: el('DIV') }, 'select');
  assert.deepEqual(spacePanDown(down.state, { key: 'a', target: el('DIV') }, 'select').state, down.state);
  assert.equal(spacePanUp(down.state, { key: 'a' }).setTool, null);
  assert.equal(spacePanUp(down.state, { key: 'a' }).state.active, true);
});
