/**
 * Chrome-only UI state (panels, tabs, overlays, transient toast).
 * Deliberately separate from the editor store — nothing here belongs in the
 * document or its history.
 */
import { create } from 'zustand';
import type { ViewGuide } from '../view/guides';
import {
  applyThemeMode, isThemeMode, nextThemeMode, watchSystemTheme, type ThemeMode,
} from './themeMode';
import { formFactor } from './responsive';

export type LeftTab = 'shapes' | 'icons' | 'images' | 'figures';
export type DialogState = {
  kind: 'confirm' | 'prompt';
  title: string;
  message: string;
  value?: string;
  placeholder?: string;
  confirmLabel?: string;
  resolve: (value: boolean | string | null) => void;
} | null;

/** Persisted view preferences (additive — owned by src/view). */
export interface ViewPrefs {
  minimapOpen: boolean;
  rulersOn: boolean;
  snapGuides: boolean;
  darkCanvas: boolean;
  /** light / dark / follow the OS — for the whole application chrome */
  themeMode: ThemeMode;
}

const VIEW_PREFS_KEY = 'plota.view.prefs';
const PANEL_WIDTHS_KEY = 'plota.panel.widths';
export const DEFAULT_LEFT_WIDTH = 291;
export const DEFAULT_RIGHT_WIDTH = 288;

function clampPanelWidth(w: number, min: number, max: number, def: number): number {
  const n = Math.round(w);
  if (!Number.isFinite(n)) return def;
  if (Math.abs(n - def) <= 6) return def;
  return Math.max(min, Math.min(max, n));
}

function loadPanelWidths(): { leftWidth: number; rightWidth: number } {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(PANEL_WIDTHS_KEY) : null;
    if (!raw) return { leftWidth: DEFAULT_LEFT_WIDTH, rightWidth: DEFAULT_RIGHT_WIDTH };
    const p = JSON.parse(raw) as { leftWidth?: number; rightWidth?: number };
    return {
      leftWidth: typeof p.leftWidth === 'number' ? clampPanelWidth(p.leftWidth, 236, 480, DEFAULT_LEFT_WIDTH) : DEFAULT_LEFT_WIDTH,
      rightWidth: typeof p.rightWidth === 'number' ? clampPanelWidth(p.rightWidth, 256, 520, DEFAULT_RIGHT_WIDTH) : DEFAULT_RIGHT_WIDTH,
    };
  } catch { return { leftWidth: DEFAULT_LEFT_WIDTH, rightWidth: DEFAULT_RIGHT_WIDTH }; }
}

function savePanelWidths(leftWidth: number, rightWidth: number): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(PANEL_WIDTHS_KEY, JSON.stringify({ leftWidth, rightWidth }));
  } catch { /* private mode */ }
}
const DEFAULT_VIEW_PREFS: ViewPrefs = {
  minimapOpen: false,
  rulersOn: false,
  snapGuides: true,
  darkCanvas: false,
  // dark is what this app has always looked like, so an existing user's first
  // launch after the update is unchanged; `system` is one click away
  themeMode: 'dark',
};

function loadViewPrefs(): ViewPrefs {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(VIEW_PREFS_KEY) : null;
    if (!raw) return { ...DEFAULT_VIEW_PREFS };
    const parsed = JSON.parse(raw) as Partial<ViewPrefs>;
    const merged = { ...DEFAULT_VIEW_PREFS, ...parsed };
    // a hand-edited or older preferences blob must not put a nonsense value on
    // <html>, where it would select no palette at all
    if (!isThemeMode(merged.themeMode)) merged.themeMode = DEFAULT_VIEW_PREFS.themeMode;
    return merged;
  } catch { return { ...DEFAULT_VIEW_PREFS }; }
}

function saveViewPrefs(p: ViewPrefs): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(VIEW_PREFS_KEY, JSON.stringify(p));
  } catch { /* private mode — preferences simply do not persist */ }
}

export interface UIState {
  /** collapse the library when the canvas is clicked and the inspector when nothing is selected */
  autoHidePanes: boolean;
  toggleAutoHidePanes(): void;
  leftOpen: boolean;
  leftWidth: number;
  setLeftWidth(w: number): void;
  leftTab: LeftTab;
  inspectorOpen: boolean;
  rightWidth: number;
  setRightWidth(w: number): void;
  /** Active right-rail tab: 'inspector' or a registered right panel's id. */
  rightTab: string;
  aiOpen: boolean;
  helpOpen: boolean;
  cmdOpen: boolean;
  toast: string | null;
  /** a one-click action beside the toast (an offer, never automatic) */
  toastAction: { label: string; run: () => void } | null;
  /** a long save or export in flight (page `done` of `total`), shown in the status bar */
  progress: { label: string; done: number; total: number } | null;
  dialog: DialogState;

  // ── view features (additive, owned by src/view) ────────────────
  /** bottom-right minimap expanded */
  minimapOpen: boolean;
  /** rulers along the canvas edges */
  rulersOn: boolean;
  /** dragged shapes snap to ruler guides */
  snapGuides: boolean;
  /** view-level dark canvas override (never touches the document theme) */
  darkCanvas: boolean;
  /** application chrome: light, dark, or follow the OS */
  themeMode: ThemeMode;
  /** persistent guide lines pulled off the rulers */
  viewGuides: ViewGuide[];
  /** full-screen presentation mode */
  presenting: boolean;
  /**
   * The presenter's flow step on the slide on screen: connectors before it
   * stay lit, its own comets play once, later ones wait. `null`: the flow
   * plays on its own (or not at all).
   */
  presentStep: number | null;
  /** find-in-diagram bar */
  findOpen: boolean;
  /** pause live edge flow playback without mutating the document */
  flowPaused: boolean;

  toggleLeft(): void;
  setLeftTab(t: LeftTab): void;
  toggleInspector(): void;
  setRightTab(t: string): void;
  setAI(v: boolean): void;
  setHelp(v: boolean): void;
  setCmd(v: boolean): void;
  notify(msg: string): void;
  /** a toast with one button; stays up longer so it can be read and clicked */
  notifyAction(msg: string, label: string, run: () => void, ms?: number): void;
  setProgress(p: { label: string; done: number; total: number } | null): void;
  confirm(title: string, message: string, confirmLabel?: string): Promise<boolean>;
  prompt(title: string, message: string, initial?: string, placeholder?: string): Promise<string | null>;
  closeDialog(): void;

  toggleMinimap(): void;
  toggleRulers(): void;
  toggleSnapGuides(): void;
  toggleDarkCanvas(): void;
  setThemeMode(mode: ThemeMode): void;
  cycleThemeMode(): void;
  setDarkCanvas(v: boolean): void;
  addGuide(g: ViewGuide): void;
  moveGuide(id: string, at: number): void;
  removeGuide(id: string): void;
  clearGuides(): void;
  setPresenting(v: boolean): void;
  setPresentStep(v: number | null): void;
  setFindOpen(v: boolean): void;
  setFlowPaused(v: boolean): void;
  toggleFlowPaused(): void;
}

/** Read the current guide list without subscribing (for non-React callers). */
export const viewGuides = (): ViewGuide[] => useUI.getState().viewGuides;

let toastTimer: ReturnType<typeof setTimeout> | undefined;

export const useUI = create<UIState>((set) => ({
  autoHidePanes: true,
  toggleAutoHidePanes() { set((s) => ({ autoHidePanes: !s.autoHidePanes })); },
  // on a phone or tablet the panels cover the drawing, so they start lowered
  leftOpen: formFactor() === 'desktop',
  ...loadPanelWidths(),
  leftTab: 'shapes',
  inspectorOpen: formFactor() === 'desktop',
  rightTab: 'inspector',
  aiOpen: false,
  helpOpen: false,
  cmdOpen: false,
  toast: null,
  toastAction: null,
  progress: null,
  dialog: null,
  ...loadViewPrefs(),
  viewGuides: [],
  presenting: false,
  presentStep: null,
  findOpen: false,
  flowPaused: false,

  toggleLeft() { set((s) => ({ leftOpen: !s.leftOpen })); },
  setLeftWidth(w) {
    set((s) => {
      const leftWidth = clampPanelWidth(w, 236, 480, DEFAULT_LEFT_WIDTH);
      savePanelWidths(leftWidth, s.rightWidth);
      return { leftWidth };
    });
  },
  setLeftTab(t) { set({ leftTab: t, leftOpen: true }); },
  toggleInspector() { set((s) => ({ inspectorOpen: !s.inspectorOpen })); },
  setRightWidth(w) {
    set((s) => {
      const rightWidth = clampPanelWidth(w, 256, 520, DEFAULT_RIGHT_WIDTH);
      savePanelWidths(s.leftWidth, rightWidth);
      return { rightWidth };
    });
  },
  setRightTab(t) { set({ rightTab: t, inspectorOpen: true }); },
  // the AI lives in the right rail's Copilot tab; opening it shows that tab
  setAI(v) { set(v ? { aiOpen: true, rightTab: 'copilot', inspectorOpen: true } : { aiOpen: false }); },
  setHelp(v) { set({ helpOpen: v }); },
  setCmd(v) { set({ cmdOpen: v }); },
  notify(msg) {
    set({ toast: msg, toastAction: null });
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => set({ toast: null }), 3200);
  },
  setProgress(p) { set({ progress: p }); },
  notifyAction(msg, label, run, ms = 12000) {
    set({ toast: msg, toastAction: { label, run } });
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => set({ toast: null, toastAction: null }), ms);
  },
  confirm(title, message, confirmLabel = 'Confirm') {
    return new Promise((resolve) => set((s) => {
      s.dialog?.resolve(null);
      return { dialog: { kind: 'confirm', title, message, confirmLabel, resolve: (value) => resolve(value === true) } };
    }));
  },
  prompt(title, message, value = '', placeholder = '') {
    return new Promise((resolve) => set((s) => {
      s.dialog?.resolve(null);
      return { dialog: { kind: 'prompt', title, message, value, placeholder, resolve: (result) => resolve(typeof result === 'string' ? result : null) } };
    }));
  },
  closeDialog() {
    set((s) => {
      s.dialog?.resolve(null);
      return { dialog: null };
    });
  },

  toggleMinimap() { set((s) => { const v = { ...prefsOf(s), minimapOpen: !s.minimapOpen }; saveViewPrefs(v); return v; }); },
  toggleRulers() { set((s) => { const v = { ...prefsOf(s), rulersOn: !s.rulersOn }; saveViewPrefs(v); return v; }); },
  toggleSnapGuides() { set((s) => { const v = { ...prefsOf(s), snapGuides: !s.snapGuides }; saveViewPrefs(v); return v; }); },
  toggleDarkCanvas() { set((s) => { const v = { ...prefsOf(s), darkCanvas: !s.darkCanvas }; saveViewPrefs(v); return v; }); },
  setThemeMode(mode) {
    set((s) => { const v = { ...prefsOf(s), themeMode: mode }; saveViewPrefs(v); return v; });
    applyThemeMode(mode);
  },
  cycleThemeMode() { useUI.getState().setThemeMode(nextThemeMode(useUI.getState().themeMode)); },
  setDarkCanvas(value) { set((s) => { const v = { ...prefsOf(s), darkCanvas: value }; saveViewPrefs(v); return v; }); },
  addGuide(g) { set((s) => ({ viewGuides: [...s.viewGuides, g] })); },
  moveGuide(id, at) { set((s) => ({ viewGuides: s.viewGuides.map((g) => (g.id === id ? { ...g, at } : g)) })); },
  removeGuide(id) { set((s) => ({ viewGuides: s.viewGuides.filter((g) => g.id !== id) })); },
  clearGuides() { set({ viewGuides: [] }); },
  setPresenting(v) { set(v ? { presenting: true } : { presenting: false, presentStep: null }); },
  setPresentStep(v) { set({ presentStep: v }); },
  setFindOpen(v) { set({ findOpen: v }); },
  setFlowPaused(v) {
    if (typeof document !== 'undefined') document.body.classList.toggle('dg-flow-paused', v);
    set({ flowPaused: v });
  },
  toggleFlowPaused() {
    set((s) => {
      const next = !s.flowPaused;
      if (typeof document !== 'undefined') document.body.classList.toggle('dg-flow-paused', next);
      return { flowPaused: next };
    });
  },
}));

const prefsOf = (s: UIState): ViewPrefs => ({
  minimapOpen: s.minimapOpen,
  rulersOn: s.rulersOn,
  snapGuides: s.snapGuides,
  darkCanvas: s.darkCanvas,
  themeMode: s.themeMode,
});

// the harnesses drive appearance the way a user does, through the store
if (typeof window !== 'undefined') (window as unknown as Record<string, unknown>).__ui = useUI;

// Put the stored mode on <html> as soon as this module loads, before React
// paints: doing it in an effect shows one frame of the wrong palette.
applyThemeMode(useUI.getState().themeMode);
watchSystemTheme(() => useUI.getState().themeMode, () => {
  // re-render anything reading the mode; the attribute is already set
  useUI.setState((s) => ({ ...s }));
});
