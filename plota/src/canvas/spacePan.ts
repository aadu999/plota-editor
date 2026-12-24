/**
 * Hold-Space to pan.
 *
 * The industry gesture: hold Space and the canvas becomes a grab hand, release
 * and you are back in whatever tool you were using — including mid-drag, where
 * the in-flight pan finishes on pointer-up but the tool is already restored.
 *
 * It is a two-state machine with exactly one piece of memory (the tool that was
 * active when Space went down), which is what makes "restore the previous tool
 * exactly" and "a tap of Space must not strand the canvas in pan mode" the same
 * rule rather than two special cases. Kept out of `Canvas.tsx` because a .tsx
 * cannot be unit tested here — `tests/spacePan.test.mjs` drives this directly.
 */
import type { Tool } from '../engine/types';

export interface SpacePanState {
  /** Space is currently held and the pan tool is on loan */
  active: boolean;
  /** the tool to put back on release; null while inactive */
  prevTool: Tool | null;
}

export const SPACE_PAN_IDLE: SpacePanState = { active: false, prevTool: null };

export interface SpacePanResult {
  state: SpacePanState;
  /** the tool the store should be set to, or null for "leave it alone" */
  setTool: Tool | null;
  /** whether the caller must call preventDefault (Space scrolls the page) */
  preventDefault: boolean;
}

const same = (state: SpacePanState): SpacePanResult => ({ state, setTool: null, preventDefault: false });

/** `event.key` values that mean the space bar. */
export const isSpaceKey = (key: string): boolean => key === ' ' || key === 'Spacebar' || key === 'Space';

interface TargetLike {
  tagName?: string;
  isContentEditable?: boolean;
  closest?: (sel: string) => unknown;
}

/**
 * Selectors for the places where Space means "type a space", not "pan":
 * every form field, the inline node text editor, and the DSL code pane.
 */
export const TYPING_SELECTORS = '.dg-text-edit, .dsl-pane, [contenteditable="true"], input, textarea, select';

export function isTypingTarget(t: unknown): boolean {
  const el = t as TargetLike | null;
  if (!el) return false;
  if (el.isContentEditable) return true;
  if (typeof el.tagName === 'string' && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return true;
  return typeof el.closest === 'function' && !!el.closest(TYPING_SELECTORS);
}

/**
 * Space pressed. `currentTool` is what the store holds right now.
 *
 * A key repeat while already active still swallows the keystroke (so the page
 * cannot scroll) but changes nothing — in particular it must never overwrite
 * the remembered tool with `'pan'`.
 */
export function spacePanDown(
  state: SpacePanState,
  ev: { key: string; repeat?: boolean; target?: unknown; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean },
  currentTool: Tool,
): SpacePanResult {
  if (!isSpaceKey(ev.key)) return same(state);
  if (ev.ctrlKey || ev.metaKey || ev.altKey) return same(state);
  if (isTypingTarget(ev.target)) return same(state);
  if (state.active) return { state, setTool: null, preventDefault: true };
  // Already in the pan tool (someone pressed H): remember that, so releasing
  // Space leaves them exactly where they were rather than snapping to select.
  return { state: { active: true, prevTool: currentTool }, setTool: 'pan', preventDefault: true };
}

/** Space released — hand the previous tool back. */
export function spacePanUp(
  state: SpacePanState,
  ev: { key: string },
): SpacePanResult {
  if (!isSpaceKey(ev.key)) return same(state);
  if (!state.active) return same(state);
  return { state: SPACE_PAN_IDLE, setTool: state.prevTool ?? 'select', preventDefault: true };
}

/**
 * The window lost focus (alt-tab, a devtools panel, the pointer leaving into
 * another app). The keyup will never arrive, so release here or the canvas is
 * stranded in pan mode.
 */
export function spacePanCancel(state: SpacePanState): SpacePanResult {
  if (!state.active) return same(state);
  return { state: SPACE_PAN_IDLE, setTool: state.prevTool ?? 'select', preventDefault: false };
}
