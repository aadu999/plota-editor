/**
 * Actions for the canvas ground, shared by the View toolbar, the command
 * palette and the Shift+B shortcut.
 *
 * `showGrid` stays what it always was — the master "is there a grid at all"
 * switch that G toggles — and the document's `canvasBackground` says which
 * grid that is. `plain` is therefore not a fourth state: it *is* `showGrid`
 * off, which is why picking it and pressing G tell the same story.
 */
import { useEditor } from '../engine/store';
import { useUI } from '../ui/uiState';
import {
  BACKGROUND_LABEL, backgroundOf, nextBackground, type CanvasBackground,
} from './canvasBackground';

/** What the canvas is actually painting right now. */
export function currentBackground(): CanvasBackground {
  const ed = useEditor.getState();
  return ed.showGrid ? backgroundOf(ed.doc.canvasBackground) : 'plain';
}

export function setCanvasBackground(b: CanvasBackground, announce = true): void {
  const ed = useEditor.getState();
  if (b === 'plain') {
    if (ed.showGrid) ed.toggle('showGrid');
  } else {
    ed.setCanvasBackground(b);
    if (!useEditor.getState().showGrid) useEditor.getState().toggle('showGrid');
  }
  if (announce) useUI.getState().notify(`Canvas background: ${BACKGROUND_LABEL[b].toLowerCase()}`);
}

/** Cycle dots → lines → plain → dots. */
export function cycleCanvasBackground(): void {
  setCanvasBackground(nextBackground(currentBackground()));
}
