/**
 * Light, dark, or whatever the machine is set to — for the whole application.
 *
 * Every colour in the chrome is a CSS variable declared once on `:root`, and
 * every one of those values was a dark one, so the toolbar, the panels, the
 * dialogs and the menus were dark and nothing could change them. The moon
 * button next to them re-maps only the *document canvas*
 * (`src/view/darkCanvas.ts`), which is why the reported symptom was "it only
 * changes for the diagram".
 *
 * The switch is a `data-theme` attribute on `<html>`, because `:root` is the
 * one selector every injected stylesheet in this app can also see — several
 * features add their own `<style>` at runtime, and none of them can be given a
 * React context.
 *
 * `system` is not a third palette: it resolves to one of the two and re-resolves
 * when the OS setting changes under it.
 */

export type ThemeMode = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';

export const THEME_MODES: ThemeMode[] = ['light', 'dark', 'system'];

export const THEME_LABEL: Record<ThemeMode, string> = {
  light: 'Light',
  dark: 'Dark',
  system: 'System',
};

/** The next mode in the cycle, for a single-button control. */
export const nextThemeMode = (m: ThemeMode): ThemeMode =>
  THEME_MODES[(THEME_MODES.indexOf(m) + 1) % THEME_MODES.length];

export const isThemeMode = (v: unknown): v is ThemeMode =>
  v === 'light' || v === 'dark' || v === 'system';

/** What the OS asks for. Defaults to dark when nothing can be asked. */
export function systemTheme(): ResolvedTheme {
  if (typeof matchMedia !== 'function') return 'dark';
  try {
    return matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

/** Which of the two palettes `mode` actually means right now. */
export const resolveTheme = (mode: ThemeMode, system: ResolvedTheme = systemTheme()): ResolvedTheme =>
  (mode === 'system' ? system : mode);

/**
 * Put the resolved theme on the document element.
 *
 * `color-scheme` goes with it so the browser's own furniture — form controls,
 * the scrollbar gutter, the caret — matches; without it a light page keeps
 * dark native widgets and the seams show.
 */
export function applyThemeMode(mode: ThemeMode): ResolvedTheme {
  const resolved = resolveTheme(mode);
  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    root.setAttribute('data-theme', resolved);
    root.setAttribute('data-theme-mode', mode);
    root.style.colorScheme = resolved;
  }
  return resolved;
}

/**
 * Watch the OS setting, so `system` keeps up with it.
 *
 * Returns an unsubscribe. The listener does nothing unless the current mode is
 * `system` — the caller passes a getter rather than a value so it does not have
 * to re-subscribe every time the mode changes.
 */
export function watchSystemTheme(getMode: () => ThemeMode, onChange: (t: ResolvedTheme) => void): () => void {
  if (typeof matchMedia !== 'function') return () => {};
  let mq: MediaQueryList;
  try {
    mq = matchMedia('(prefers-color-scheme: light)');
  } catch {
    return () => {};
  }
  const fire = (): void => {
    if (getMode() !== 'system') return;
    onChange(applyThemeMode('system'));
  };
  // Safari before 14 has only the deprecated form, and this app ships as a
  // single file people open in whatever browser they have.
  if (typeof mq.addEventListener === 'function') {
    mq.addEventListener('change', fire);
    return () => mq.removeEventListener('change', fire);
  }
  const legacy = mq as unknown as { addListener(f: () => void): void; removeListener(f: () => void): void };
  legacy.addListener(fire);
  return () => legacy.removeListener(fire);
}
