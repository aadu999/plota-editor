import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  AUTO_HIDE_LEAVE_MS,
  createAutoHideController,
  isEditableElement,
} from '../src/ui/autoHidePanes.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeHarness(overrides = {}) {
  const state = {
    autoHidePanes: true,
    leftOpen: true,
    inspectorOpen: true,
    rightTab: 'inspector',
    hasSelection: false,
    inspectorFollowsSelection: true,
    editingLeft: false,
    editingRight: false,
    ...overrides,
  };

  let nextId = 1;
  const timers = new Map();

  const ctrl = createAutoHideController({
    read: () => ({
      autoHidePanes: state.autoHidePanes,
      leftOpen: state.leftOpen,
      inspectorOpen: state.inspectorOpen,
      rightTab: state.rightTab,
      hasSelection: state.hasSelection,
      inspectorFollowsSelection: state.inspectorFollowsSelection,
    }),
    collapseLeft: () => {
      state.leftOpen = false;
      ctrl.onPaneOpenChange('left', false);
    },
    collapseInspector: () => {
      state.inspectorOpen = false;
      ctrl.onPaneOpenChange('right', false);
    },
    expandInspector: () => {
      state.inspectorOpen = true;
      ctrl.onPaneOpenChange('right', true);
    },
    isEditing: (side) => (side === 'left' ? state.editingLeft : state.editingRight),
    schedule: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { fn, ms });
      return id;
    },
    cancel: (id) => {
      timers.delete(id);
    },
  });

  const flushTimers = () => {
    const pending = [...timers.entries()];
    timers.clear();
    for (const [, entry] of pending) entry.fn();
  };

  return { state, ctrl, timers, flushTimers };
}

test('clicking canvas collapses both leftOpen and inspectorOpen when nothing is selected', () => {
  const { state, ctrl } = makeHarness();
  ctrl.onCanvasPointerDown();
  assert.equal(state.leftOpen, false, 'left panel collapses on canvas pointerdown');
  assert.equal(state.inspectorOpen, true, 'right panel waits until after selection check');
  ctrl.onCanvasInteractAfterSelect();
  assert.equal(state.inspectorOpen, false, 'inspector collapses when nothing is selected');
});

test('clicking a node on canvas collapses leftOpen and keeps/reopens inspectorOpen on desktop', () => {
  const { state, ctrl } = makeHarness();
  // First click on empty canvas hides both
  ctrl.onCanvasPointerDown();
  ctrl.onCanvasInteractAfterSelect();
  assert.equal(state.leftOpen, false);
  assert.equal(state.inspectorOpen, false);

  // Reopen left panel, then click a node on canvas
  state.leftOpen = true;
  ctrl.onPaneOpenChange('left', true);
  ctrl.onCanvasPointerDown();
  state.hasSelection = true;
  ctrl.onSelectionChange(true);
  ctrl.onCanvasInteractAfterSelect();

  assert.equal(state.leftOpen, false, 'left panel collapses on canvas interaction');
  assert.equal(state.inspectorOpen, true, 'inspector reopens when selection becomes non-empty');
});

test('pressing Escape collapses both leftOpen and inspectorOpen when nothing is selected', () => {
  const { state, ctrl } = makeHarness();
  ctrl.onEscape();
  assert.equal(state.leftOpen, false);
  assert.equal(state.inspectorOpen, false);
});

test('auto-hide works for non-inspector rightTab values when idle or clicking canvas', () => {
  const { state, ctrl, flushTimers } = makeHarness({ rightTab: 'colour' });
  ctrl.onCanvasPointerDown();
  ctrl.onCanvasInteractAfterSelect();
  assert.equal(state.leftOpen, false);
  assert.equal(state.inspectorOpen, false);

  // Reopen right panel on colour tab, hover and leave
  state.inspectorOpen = true;
  ctrl.onPaneOpenChange('right', true);
  ctrl.onPanelEnter('right');
  ctrl.onPanelLeave('right');
  flushTimers();
  assert.equal(state.inspectorOpen, false, 'non-inspector rightTab collapses when moving away');
});

test('hovering inside a panel keeps it open; moving away collapses it after delay', () => {
  const { state, ctrl, timers, flushTimers } = makeHarness();
  ctrl.onPanelEnter('left');
  ctrl.onPanelLeave('left');
  assert.equal(timers.size, 1, 'leave schedules hide timer');
  assert.equal([...timers.values()][0].ms, AUTO_HIDE_LEAVE_MS);
  assert.equal(state.leftOpen, true, 'still open before timer fires');

  // Re-entering cancels the timer
  ctrl.onPanelEnter('left');
  assert.equal(timers.size, 0, 're-entering cancels pending hide timer');
  flushTimers();
  assert.equal(state.leftOpen, true, 'stays open while hovered');

  // Leaving again without re-entering collapses after timer fires
  ctrl.onPanelLeave('left');
  flushTimers();
  assert.equal(state.leftOpen, false, 'collapses after moving away');
});

test('focusing an editable control inside a panel keeps it open even when pointer leaves', () => {
  const { state, ctrl, timers, flushTimers } = makeHarness({ editingLeft: true });
  ctrl.onPanelEnter('left');
  ctrl.onPanelFocusIn('left');
  ctrl.onPanelLeave('left');
  assert.equal(timers.size, 0, 'no hide timer scheduled while editing inside panel');
  flushTimers();
  assert.equal(state.leftOpen, true, 'panel stays open while editing');

  // Escape/canvas click also respects active editing
  ctrl.onEscape();
  assert.equal(state.leftOpen, true, 'Escape does not collapse panel while actively editing');

  // Blurring editable control schedules collapse
  state.editingLeft = false;
  ctrl.onPanelFocusOut('left');
  assert.equal(timers.size, 1, 'blurring schedules hide timer');
  flushTimers();
  assert.equal(state.leftOpen, false, 'collapses after blurring when not hovered');
});

test('inspector stays open when selection is non-empty even after pointer leaves', () => {
  const { state, ctrl, timers, flushTimers } = makeHarness({ hasSelection: true });
  ctrl.onPanelEnter('right');
  ctrl.onPanelLeave('right');
  assert.equal(timers.size, 0);
  flushTimers();
  assert.equal(state.inspectorOpen, true);
});

test('manually closed inspector stays closed when selecting a node', () => {
  const { state, ctrl } = makeHarness({ inspectorOpen: false });
  state.hasSelection = true;
  ctrl.onSelectionChange(true);
  assert.equal(state.inspectorOpen, false, 'only inspector hidden by auto-hide reopens on selection');
});

test('disabled autoHidePanes never collapses panels', () => {
  const { state, ctrl, flushTimers } = makeHarness({ autoHidePanes: false });
  ctrl.onCanvasPointerDown();
  ctrl.onCanvasInteractAfterSelect();
  ctrl.onEscape();
  ctrl.onPanelLeave('left');
  ctrl.onPanelLeave('right');
  flushTimers();
  assert.equal(state.leftOpen, true);
  assert.equal(state.inspectorOpen, true);
});

test('isEditableElement identifies inputs, textareas, selects, and contenteditable', () => {
  assert.equal(isEditableElement(null), false);
  assert.equal(isEditableElement({ tagName: 'BUTTON', isContentEditable: false }), false);
  assert.equal(isEditableElement({ tagName: 'INPUT', isContentEditable: false }), true);
  assert.equal(isEditableElement({ tagName: 'TEXTAREA', isContentEditable: false }), true);
  assert.equal(isEditableElement({ tagName: 'SELECT', isContentEditable: false }), true);
  assert.equal(isEditableElement({ tagName: 'DIV', isContentEditable: true }), true);
});

test('Shell.tsx wires LeftPanel, RightPanel, Escape, and canvas pointerdown to autoHidePanes', () => {
  const shell = readFileSync(path.join(ROOT, 'src/ui/Shell.tsx'), 'utf8');
  assert.match(shell, /paneHoverFocusProps\('left'\)/);
  assert.match(shell, /paneHoverFocusProps\('right'\)/);
  assert.match(shell, /onPanelActivity/);
  assert.match(shell, /\.closest\?\.\('\.canvas-wrap, \.dg-canvas'\)/);
  assert.match(shell, /ctrl\.onEscape\(\)/);
});

test('sidebar stays open while actively used (onPanelActivity or rightBusy) even on pointer leave', () => {
  const state = {
    autoHidePanes: true,
    leftOpen: true,
    inspectorOpen: true,
    rightTab: 'copilot',
    hasSelection: false,
    inspectorFollowsSelection: true,
    rightBusy: true,
  };
  let collapsed = 0;
  let nextTimer = 1;
  const scheduled = new Map();
  const ctrl = createAutoHideController({
    read: () => ({ ...state }),
    collapseLeft: () => { state.leftOpen = false; },
    collapseInspector: () => { state.inspectorOpen = false; collapsed++; },
    expandInspector: () => { state.inspectorOpen = true; },
    isEditing: () => false,
    schedule: (fn) => { const id = nextTimer++; scheduled.set(id, fn); return id; },
    cancel: (id) => { scheduled.delete(id); },
  });

  ctrl.onPanelActivity('right');
  ctrl.onPanelLeave('right');
  for (const fn of scheduled.values()) fn();
  assert.equal(state.inspectorOpen, true);
  assert.equal(collapsed, 0);

  // Even after rightBusy finishes, activeUse keeps sidebar open until canvas click
  state.rightBusy = false;
  ctrl.onPanelLeave('right');
  for (const fn of scheduled.values()) fn();
  assert.equal(state.inspectorOpen, true);

  // Clicking canvas clears activeUse and collapses idle right sidebar
  ctrl.onCanvasPointerDown();
  ctrl.onCanvasInteractAfterSelect();
  assert.equal(state.inspectorOpen, false);
});

test('CommandPalette.tsx integrates Iconify live keyword search and selection', () => {
  const palette = readFileSync(path.join(ROOT, 'src/ui/CommandPalette.tsx'), 'utf8');
  assert.match(palette, /iconifySearch/);
  assert.match(palette, /tryIconifySVG/);
  assert.match(palette, /iconifySvgUrl/);
});
