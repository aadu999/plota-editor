/**
 * Registers the AI assistant as a left library panel, beside Assets.
 * Idempotent, and registered again on the next tick for the same reason the
 * other feature bootstraps are (`assetsFeature.ts`).
 */
import { createElement } from 'react';
import { registerCommands, registerPanel } from './commandRegistry';
import { useUI } from './uiState';
import { AIPanelBody } from './AIPanel';

let started = false;

export function initAIFeatures(): void {
  if (started) return;
  started = true;

  const panel = {
    id: 'ai', title: 'AI', side: 'left' as const, order: 6, icon: 'ai' as const,
    render: () => createElement(AIPanelBody),
  };
  registerPanel(panel);
  if (typeof setTimeout === 'function') setTimeout(() => registerPanel(panel), 0);

  registerCommands([{
    id: 'ai.assistant', title: 'AI: open the assistant panel', group: 'AI', icon: 'ai',
    keywords: 'ai assistant suggest connections issues layout search critique',
    run: () => {
      const ui = useUI.getState();
      if (!ui.leftOpen) ui.toggleLeft();
      ui.setLeftTab('ai' as never);
    },
  }]);
}
