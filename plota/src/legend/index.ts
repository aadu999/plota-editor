/**
 * The live legend — feature registration.
 *
 * The legend is regenerated from the document on every settled change, through
 * `applyDerived` so it stays out of the undo stack. Its nodes are ordinary
 * nodes, which is what makes it export: `docToSvg` needs no knowledge of this
 * feature at all.
 */
import { createElement } from 'react';
import { registerCommands, registerPanel } from '../ui/commandRegistry.ts';
import { useUI } from '../ui/uiState.ts';
import { useEditor } from '../engine/store.ts';
import { applyDerived, onDocSettled } from '../branding/derived.ts';
import LegendPanel from './LegendPanel.tsx';
import { legendConfig } from './derive.ts';
import { syncLegendDraft } from './sync.ts';
import type { LegendPlacement } from './place.ts';

let ready = false;
/** so the "no room" warning is said once, not on every keystroke */
let warnedOverflow = false;

const showPanel = (): void => {
  const u = useUI.getState();
  if (!u.leftOpen) u.toggleLeft();
  u.setLeftTab('legend' as never);
};

/** Bring the open document's legend nodes in line with what is drawn. */
export function syncLegendNow(): boolean {
  let placed: LegendPlacement | null = null;
  const changed = applyDerived((d) => { syncLegendDraft(d, (p) => { placed = p; }); });
  // the one case the placement cannot solve on its own is a full page: say so
  // rather than quietly hanging the panel over the edge where export clips it
  const overflow = (placed as LegendPlacement | null)?.overflow === true;
  if (overflow && !warnedOverflow) {
    useUI.getState().notify('No clear space left for the legend — the page grew to hold it below the drawing.');
  }
  warnedOverflow = overflow;
  return changed;
}

export function setLegendEnabled(on: boolean): void {
  useEditor.getState().mutate(on ? 'Show legend' : 'Hide legend', (d) => {
    const cfg = legendConfig(d);
    cfg.enabled = on;
    if (!d.meta) d.meta = {};
    d.meta.legendPanel = cfg;
  });
  syncLegendNow();
}

function injectCss(): void {
  if (typeof document === 'undefined' || document.getElementById('dg-legend-css')) return;
  const el = document.createElement('style');
  el.id = 'dg-legend-css';
  el.textContent =
    '.legend-rows{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:4px}' +
    '.legend-row{display:flex;align-items:center;gap:5px}' +
    '.legend-row .inp{flex:1;min-width:0}' +
    '.legend-sw{flex:none;width:14px;height:14px;border-radius:3px;box-sizing:border-box}' +
    '[data-panel="branding"] .dropzone img{display:block;margin:0 auto 4px}';
  document.head.appendChild(el);
}

export function initLegendFeatures(): void {
  if (ready) return;
  ready = true;
  injectCss();

  const panel = {
    id: 'legend', title: 'Legend', side: 'left' as const, order: 20, icon: 'info' as const,
    render: () => createElement(LegendPanel),
  };
  registerPanel(panel);
  if (typeof setTimeout === 'function') setTimeout(() => registerPanel(panel), 0);

  registerCommands([
    { id: 'legend.show', title: 'Legend: open the panel', group: 'Legend', icon: 'info',
      keywords: 'legend key swatch caption colour meaning', run: showPanel },
    { id: 'legend.toggle', title: 'Legend: show it on the canvas', group: 'Legend', icon: 'info',
      keywords: 'legend key toggle show hide canvas export',
      run: () => {
        const on = !legendConfig(useEditor.getState().doc).enabled;
        setLegendEnabled(on);
        useUI.getState().notify(on
          ? 'Legend on — it builds itself as you draw.'
          : 'Legend removed from the canvas.');
      } },
  ]);

  onDocSettled(() => { syncLegendNow(); });
}
