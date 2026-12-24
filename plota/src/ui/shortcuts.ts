/**
 * The keyboard-shortcut table.
 *
 * Every hint string the chrome prints somewhere is listed here together with
 * the module that actually binds it, so "the menu advertises it" and "the app
 * implements it" can be checked mechanically (`tests/shortcuts.test.mjs`
 * asserts that nothing is left `unbound`).
 *
 * `CHROME_SHORTCUTS` is the subset bound by `Shell.useChromeShortcuts` through
 * `matchShortcut`; the rest are bound by the module named in `boundIn`.
 */

export type ShortcutOwner =
  | 'Shell.useChromeShortcuts'
  | 'Canvas'
  | 'CommandPalette'
  | 'view/index'
  | 'style/index'
  | 'ai/CommandBar'
  | 'ui/ColourStrip'
  | 'dsl'
  | 'unbound';

export interface ShortcutSpec {
  id: string;
  /** canonical combo, `mod` = ⌘ on macOS / Ctrl elsewhere */
  combo: string;
  label: string;
  boundIn: ShortcutOwner;
}

/** Combos handled by `Shell.useChromeShortcuts` via `matchShortcut`. */
export const CHROME_SHORTCUTS: ShortcutSpec[] = [
  { id: 'cut', combo: 'mod+x', label: 'Cut', boundIn: 'Shell.useChromeShortcuts' },
  { id: 'copy', combo: 'mod+c', label: 'Copy', boundIn: 'Shell.useChromeShortcuts' },
  { id: 'paste', combo: 'mod+v', label: 'Paste', boundIn: 'Shell.useChromeShortcuts' },
  { id: 'pasteInPlace', combo: 'mod+shift+v', label: 'Paste in place', boundIn: 'Shell.useChromeShortcuts' },
  { id: 'bringToFront', combo: 'mod+]', label: 'Bring to front', boundIn: 'Shell.useChromeShortcuts' },
  { id: 'sendToBack', combo: 'mod+[', label: 'Send to back', boundIn: 'Shell.useChromeShortcuts' },
  { id: 'bringForward', combo: 'mod+shift+]', label: 'Bring forward', boundIn: 'Shell.useChromeShortcuts' },
  { id: 'sendBackward', combo: 'mod+shift+[', label: 'Send backward', boundIn: 'Shell.useChromeShortcuts' },
  { id: 'exportDialog', combo: 'mod+shift+e', label: 'Export dialog', boundIn: 'Shell.useChromeShortcuts' },
  { id: 'importDiagram', combo: 'mod+o', label: 'Import diagram', boundIn: 'Shell.useChromeShortcuts' },
];

/** Everything else the UI advertises, with the module that binds it. */
export const OTHER_SHORTCUTS: ShortcutSpec[] = [
  { id: 'save', combo: 'mod+s', label: 'Save to My diagrams', boundIn: 'Shell.useChromeShortcuts' },
  { id: 'newDoc', combo: 'mod+n', label: 'New diagram', boundIn: 'Shell.useChromeShortcuts' },
  { id: 'zoomFitViewport', combo: 'mod+shift+f', label: 'Zoom to fit viewport', boundIn: 'Shell.useChromeShortcuts' },
  { id: 'zoomIn', combo: 'mod++', label: 'Zoom in', boundIn: 'Shell.useChromeShortcuts' },
  { id: 'zoomOut', combo: 'mod+-', label: 'Zoom out', boundIn: 'Shell.useChromeShortcuts' },
  { id: 'zoomReset', combo: 'mod+0', label: 'Zoom to 100%', boundIn: 'Shell.useChromeShortcuts' },
  { id: 'fontUp', combo: 'shift++', label: 'Increase font size', boundIn: 'Shell.useChromeShortcuts' },
  { id: 'fontDown', combo: '-', label: 'Decrease font size', boundIn: 'Shell.useChromeShortcuts' },
  { id: 'toolSelect', combo: 'v', label: 'Select tool', boundIn: 'Shell.useChromeShortcuts' },
  { id: 'panHold', combo: 'Space', label: 'Hold to pan (releases back to the current tool)', boundIn: 'Canvas' },
  { id: 'toolPan', combo: 'h', label: 'Pan tool (sticky toggle)', boundIn: 'Shell.useChromeShortcuts' },
  { id: 'toolConnect', combo: 'c', label: 'Connect tool', boundIn: 'Shell.useChromeShortcuts' },
  { id: 'toolText', combo: 't', label: 'Text tool', boundIn: 'Shell.useChromeShortcuts' },
  { id: 'toolShape', combo: 's', label: 'Shape tool', boundIn: 'Shell.useChromeShortcuts' },
  { id: 'grid', combo: 'g', label: 'Show grid', boundIn: 'Shell.useChromeShortcuts' },
  { id: 'canvasBackground', combo: 'shift+b', label: 'Canvas background: dots / lines / plain', boundIn: 'Canvas' },
  { id: 'snap', combo: 'shift+g', label: 'Snap to grid', boundIn: 'Shell.useChromeShortcuts' },
  { id: 'smartRoute', combo: 'r', label: 'Smart route', boundIn: 'Shell.useChromeShortcuts' },
  { id: 'crossovers', combo: 'j', label: 'Crossovers', boundIn: 'Shell.useChromeShortcuts' },
  { id: 'flow', combo: 'f', label: 'Animate flow', boundIn: 'Shell.useChromeShortcuts' },
  { id: 'leftPanel', combo: '[', label: 'Toggle library panel', boundIn: 'Shell.useChromeShortcuts' },
  { id: 'rightPanel', combo: ']', label: 'Toggle inspector', boundIn: 'Shell.useChromeShortcuts' },

  { id: 'undo', combo: 'mod+z', label: 'Undo', boundIn: 'Canvas' },
  { id: 'redo', combo: 'mod+shift+z', label: 'Redo', boundIn: 'Canvas' },
  { id: 'redoY', combo: 'mod+y', label: 'Redo', boundIn: 'Canvas' },
  { id: 'selectAll', combo: 'mod+a', label: 'Select all', boundIn: 'Canvas' },
  { id: 'duplicate', combo: 'mod+d', label: 'Duplicate', boundIn: 'Canvas' },
  { id: 'group', combo: 'mod+g', label: 'Group', boundIn: 'Canvas' },
  { id: 'ungroup', combo: 'mod+shift+g', label: 'Ungroup', boundIn: 'Canvas' },
  { id: 'lock', combo: 'mod+l', label: 'Lock / unlock', boundIn: 'Canvas' },
  { id: 'hide', combo: 'mod+shift+h', label: 'Hide / show', boundIn: 'Canvas' },
  { id: 'delete', combo: 'Delete', label: 'Delete selection', boundIn: 'Canvas' },
  { id: 'editText', combo: 'Enter', label: 'Edit text', boundIn: 'Canvas' },
  { id: 'nudge', combo: 'Arrow keys', label: 'Nudge selection', boundIn: 'Canvas' },

  { id: 'palette', combo: 'mod+k', label: 'Command palette', boundIn: 'CommandPalette' },
  { id: 'find', combo: 'mod+f', label: 'Find in diagram', boundIn: 'view/index' },
  { id: 'fitDoc', combo: 'mod+1', label: 'Zoom to fit document', boundIn: 'view/index' },
  { id: 'fitSel', combo: 'mod+2', label: 'Zoom to selection', boundIn: 'view/index' },
  { id: 'present', combo: 'F5', label: 'Presentation mode (then ? for its keys)', boundIn: 'view/index' },
  { id: 'walkthrough', combo: 'shift+F5', label: 'Interactive walkthrough and guided tour', boundIn: 'view/index' },
  { id: 'presentSteps', combo: 'S', label: 'Presenting: flow on click, step by step', boundIn: 'view/index' },
  { id: 'presentTour', combo: 'T', label: 'Presenting: guided tour of the slide', boundIn: 'view/index' },
  { id: 'presentConsole', combo: 'P', label: 'Presenting: presenter view (next slide, notes, timers)', boundIn: 'view/index' },
  { id: 'presentKiosk', combo: 'K', label: 'Presenting: auto-play, looping', boundIn: 'view/index' },
  { id: 'presentRehearse', combo: 'R', label: 'Presenting: rehearse timings', boundIn: 'view/index' },
  { id: 'presentInk', combo: 'L / H', label: 'Presenting: laser pointer / highlighter', boundIn: 'view/index' },
  { id: 'rulers', combo: 'alt+r', label: 'Toggle rulers', boundIn: 'view/index' },
  { id: 'minimap', combo: 'alt+m', label: 'Toggle minimap', boundIn: 'view/index' },
  { id: 'darkCanvas', combo: 'alt+d', label: 'Toggle dark canvas', boundIn: 'view/index' },

  { id: 'copyStyle', combo: 'mod+alt+c', label: 'Copy style', boundIn: 'style/index' },
  { id: 'pasteStyle', combo: 'mod+alt+v', label: 'Paste style', boundIn: 'style/index' },

  { id: 'aiBar', combo: 'mod+i', label: 'AI command bar', boundIn: 'ai/CommandBar' },
  { id: 'colourStrip', combo: 'alt+c', label: 'Colour strip', boundIn: 'ui/ColourStrip' },
];

export const ALL_SHORTCUTS: ShortcutSpec[] = [...CHROME_SHORTCUTS, ...OTHER_SHORTCUTS];

export interface KeyEventLike {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
}

/** Bracket keys arrive as `}`/`{` on many layouts once Shift is held. */
const NORMALISE: Record<string, string> = { '}': ']', '{': '[' };

/**
 * Match one keyboard event against `CHROME_SHORTCUTS`.
 * Returns the shortcut id, or null when nothing in the chrome table applies.
 */
export function matchShortcut(e: KeyEventLike): string | null {
  const mod = !!(e.ctrlKey || e.metaKey);
  if (!mod || e.altKey) return null;
  const raw = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  const key = NORMALISE[raw] ?? raw;
  const shift = !!e.shiftKey;

  for (const s of CHROME_SHORTCUTS) {
    const parts = s.combo.split('+');
    const wantShift = parts.includes('shift');
    const wantKey = parts[parts.length - 1];
    if (wantShift !== shift) continue;
    if (wantKey !== key) continue;
    return s.id;
  }
  return null;
}

/** Pretty-print a combo for the running platform. */
export const displayCombo = (combo: string, mac: boolean): string => {
  // Split on '+' as a SEPARATOR only. A trailing '+' is the literal plus key
  // (`mod++` = zoom in), and naive splitting drops it.
  const parts = combo.split('+');
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p === '' ) { if (i > 0 && i === parts.length - 1) out.push('+'); continue; }
    out.push(p === 'mod' ? (mac ? '⌘' : 'Ctrl') : p === 'shift' ? '⇧' : p === 'alt' ? (mac ? '⌥' : 'Alt') : p);
  }
  return out.join(mac ? '' : '+');
};
