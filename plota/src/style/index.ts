/**
 * Entry point for the text / labelling / styling feature.
 *
 * `initStyleFeatures()` is idempotent and is called from the Inspector, so the
 * feature registers itself without any shared chrome file having to know it
 * exists: commands go into `ui/commandRegistry`, the two format-painter
 * shortcuts go on `window`.
 */
import { registerCommands } from '../ui/commandRegistry';
import { useEditor } from '../engine/store';
import { useUI } from '../ui/uiState';
import { canPasteStyle, copyStyle, pasteStyle } from './formatPainter';
import { applyStylePreset, applyTheme, resetTheme, BUILT_IN_THEMES, STYLE_PRESETS } from './themes';
import { THEME } from '../engine/theme';
import { patchStyle } from './patch';
import type { NodeStyle } from '../engine/types';

export * from './richText';
export * from './labelGeometry';
export { copyStyle, pasteStyle } from './formatPainter';

let started = false;

const selNodes = (): string[] => useEditor.getState().sel.nodes;

function setPlacement(placement: NonNullable<NodeStyle['labelPlacement']>, side?: NodeStyle['labelSide']): void {
  const ids = selNodes();
  if (!ids.length) return;
  patchStyle(ids, side ? { labelPlacement: placement, labelSide: side } : { labelPlacement: placement },
    'Label placement');
}

export function initStyleFeatures(): void {
  if (started) return;
  started = true;

  // The colour feature (gradients, "Colour by …", "Make it colourful", the
  // picker, the colour-blind simulation and the colour lint) brings up its own
  // panel, commands and canvas <defs> overlay. Loaded from here, lazily and
  // only in a browser, for the same reason auto layout is loaded from the
  // registry: it keeps the bootstrap out of shared chrome files, and keeps this
  // module importable from `node:test`.
  if (typeof document !== 'undefined') {
    void import('../colour/feature.tsx')
      .then((m) => m.initColourFeatures())
      .catch(() => { /* colour is additive; the editor works without it */ });
  }
  const notify = (m: string) => useUI.getState().notify(m);

  registerCommands([
    {
      id: 'style.copy',
      title: 'Copy style',
      group: 'Style',
      hint: 'Ctrl+Alt+C',
      icon: 'copy',
      keywords: 'format painter clone appearance',
      enabled: () => {
        const { sel } = useEditor.getState();
        return sel.nodes.length > 0 || sel.edges.length > 0;
      },
      run: () => {
        const c = copyStyle();
        notify(c ? `Style copied from ${c.from}` : 'Select a node or connector first');
      },
    },
    {
      id: 'style.paste',
      title: 'Paste style',
      group: 'Style',
      hint: 'Ctrl+Alt+V',
      icon: 'plus',
      keywords: 'format painter apply appearance',
      enabled: canPasteStyle,
      run: () => {
        const n = pasteStyle();
        notify(n ? `Style pasted onto ${n} object${n === 1 ? '' : 's'}` : 'Nothing to paste onto');
      },
    },
    {
      id: 'style.label.inside',
      title: 'Label inside the shape',
      group: 'Style',
      keywords: 'label placement',
      enabled: () => selNodes().length > 0,
      run: () => setPlacement('inside'),
    },
    {
      id: 'style.label.border',
      title: 'Label on the border',
      group: 'Style',
      keywords: 'label placement knock out chip',
      enabled: () => selNodes().length > 0,
      run: () => setPlacement('border'),
    },
    {
      id: 'style.label.outside',
      title: 'Label outside the shape',
      group: 'Style',
      keywords: 'label placement external',
      enabled: () => selNodes().length > 0,
      run: () => setPlacement('outside'),
    },
    ...STYLE_PRESETS.map((p) => ({
      id: `style.preset.${p.id}`,
      title: `Style: ${p.name}`,
      group: 'Style',
      keywords: 'style preset technical classic calm thin lines theme',
      run: () => { applyStylePreset(p.id); notify(`Style “${p.name}” applied`); },
    })),
    ...BUILT_IN_THEMES.map((t) => ({
      id: `style.theme.${t.id}`,
      title: `Theme: ${t.name}`,
      group: 'Style',
      keywords: 'theme palette colours',
      run: () => { applyTheme(t.id); notify(`Theme “${t.name}” applied`); },
    })),
    {
      id: 'style.theme.reset',
      title: `Reset theme to ${THEME.name}`,
      group: 'Style',
      keywords: 'theme reset default palette',
      run: () => { resetTheme(); notify(`Theme reset to ${THEME.name}`); },
    },
  ]);

  if (typeof window === 'undefined') return;
  window.addEventListener('keydown', (e: KeyboardEvent) => {
    if (!(e.ctrlKey || e.metaKey) || !e.altKey) return;
    const t = e.target as HTMLElement | null;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    const k = e.key.toLowerCase();
    if (k === 'c') {
      e.preventDefault();
      const c = copyStyle();
      notify(c ? `Style copied from ${c.from}` : 'Select a node or connector first');
    } else if (k === 'v') {
      e.preventDefault();
      const n = pasteStyle();
      notify(n ? `Style pasted onto ${n} object${n === 1 ? '' : 's'}` : 'Nothing to paste onto');
    }
  }, true);
}
