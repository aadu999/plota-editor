/**
 * Registers the unified Assets library: one left panel and the commands that
 * reach every library from the command palette. Idempotent, and registered
 * twice on the next tick for the same reason the other feature bootstraps do —
 * the Shell subscribes to the registry in its own effect and the two orders
 * are not guaranteed.
 */
import { createElement } from 'react';
import { registerCommands, registerPanel } from './commandRegistry';
import { useUI } from './uiState';
import AssetsPanel from './AssetsPanel';
import { clearRecents } from './assetLibrary';

let started = false;

const show = (tab: string): void => {
  const ui = useUI.getState();
  if (!ui.leftOpen) ui.toggleLeft();
  ui.setLeftTab(tab as never);
};

export function initAssetFeatures(): void {
  if (started) return;
  started = true;

  const panel = {
    id: 'assets', title: 'Assets', side: 'left' as const, order: 5, icon: 'shape' as const,
    render: () => createElement(AssetsPanel),
  };
  registerPanel(panel);
  if (typeof setTimeout === 'function') setTimeout(() => registerPanel(panel), 0);

  registerCommands([
    {
      id: 'assets.show', title: 'Assets: search every library', group: 'Assets', icon: 'shape',
      keywords: 'assets library shapes stencils icons images figures styles search',
      run: () => show('assets'),
    },
    { id: 'assets.shapes', title: 'Assets: shape palette', group: 'Assets', icon: 'shape', keywords: 'shapes palette', run: () => show('shapes') },
    { id: 'assets.stencils', title: 'Assets: stencil libraries', group: 'Assets', icon: 'grid', keywords: 'bpmn uml erd network stencils', run: () => show('stencils') },
    { id: 'assets.icons', title: 'Assets: icon browser', group: 'Assets', icon: 'ai', keywords: 'icons lucide tabler simple iconify', run: () => show('icons') },
    { id: 'assets.images', title: 'Assets: images and uploads', group: 'Assets', icon: 'upload', keywords: 'image upload picture background removal', run: () => show('images') },
    { id: 'assets.figures', title: 'Assets: figures and saved diagrams', group: 'Assets', icon: 'copy', keywords: 'figures saved diagrams library', run: () => show('figures') },
    {
      id: 'assets.docimages', title: 'Assets: the document’s own figure images', group: 'Assets', icon: 'upload',
      keywords: 'document images a9 specification original figure png webp picture trace underlay',
      run: () => show('figures'),
    },
    {
      id: 'assets.recents.clear', title: 'Assets: clear recently used', group: 'Assets', icon: 'history',
      keywords: 'recent history clear assets',
      run: () => { clearRecents(); useUI.getState().notify('Recently used assets cleared'); },
    },
  ]);
}
