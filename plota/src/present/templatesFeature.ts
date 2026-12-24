/**
 * Registers the Presentations panel (left rail) and the template commands of
 * the command palette: open the library, save as template, save a deck's
 * look, import, and one "New deck from template" / "Apply template" per
 * saved template (re-registered whenever the library changes). Idempotent;
 * registered twice like the other feature bootstraps (see assetsFeature.ts).
 */
import { createElement } from 'react';
import { registerCommands, registerPanel, type RegisteredCommand } from '../ui/commandRegistry';
import { useEditor } from '../engine/store';
import TemplatesPanel, { PANEL_CSS } from './TemplatesPanel';
import { PANEL_ID, applyToCurrent, importTemplateFile, newDeckFrom, saveCurrentAsTemplate, showTemplatesPanel } from './templateActions.ts';
import { TEMPLATE_LIBRARY_EVENT, listTemplates } from './templateLibrary.ts';
import { isDeck } from './templateKit.ts';

let started = false;
let dropSaved: (() => void) | null = null;

const KEYWORDS = 'presentation deck slides powerpoint pptx potx template theme brand corporate library';

function injectCss(): void {
  if (typeof document === 'undefined' || document.getElementById('dg-ptpl-css')) return;
  const el = document.createElement('style');
  el.id = 'dg-ptpl-css';
  el.textContent = PANEL_CSS;
  document.head.appendChild(el);
}

async function registerSaved(): Promise<void> {
  const list = await listTemplates().catch(() => []);
  dropSaved?.();
  const cmds: RegisteredCommand[] = [];
  for (const e of list) {
    cmds.push({
      id: `present.tpl.new.${e.id}`, title: `New deck from template: ${e.name}`, group: 'File', icon: 'play',
      keywords: `${KEYWORDS} new ${e.tags.join(' ')} ${e.description ?? ''}`, run: () => { void newDeckFrom(e.id); },
    });
    cmds.push({
      id: `present.tpl.apply.${e.id}`, title: `Apply template to this deck: ${e.name}`, group: 'File', icon: 'play',
      keywords: `${KEYWORDS} apply rebuild restyle ${e.tags.join(' ')}`,
      enabled: () => isDeck(useEditor.getState().diagramFile()), run: () => { void applyToCurrent(e.id); },
    });
  }
  dropSaved = registerCommands(cmds);
}

export function initTemplateFeatures(): void {
  if (started) return;
  started = true;
  injectCss();
  const panel = { id: PANEL_ID, title: 'Decks', side: 'left' as const, order: 36, icon: 'play' as const, render: () => createElement(TemplatesPanel) };
  registerPanel(panel);
  if (typeof setTimeout === 'function') setTimeout(() => registerPanel(panel), 0);
  registerCommands([
    { id: 'present.templates.show', title: 'Presentation templates: open the library', group: 'File', icon: 'play', keywords: `${KEYWORDS} open show panel my templates`, run: showTemplatesPanel },
    { id: 'present.template.save', title: 'Save as presentation template…', group: 'File', icon: 'save', keywords: `${KEYWORDS} save store keep reuse`, run: () => { void saveCurrentAsTemplate(); } },
    {
      id: 'present.template.saveDeck', title: 'Save this deck’s look as a template…', group: 'File', icon: 'save', keywords: `${KEYWORDS} save look style reuse`,
      enabled: () => isDeck(useEditor.getState().diagramFile()), run: () => { void saveCurrentAsTemplate(); },
    },
    { id: 'present.template.import', title: 'Import presentation template (.pptx, .potx, .diagram.json)…', group: 'File', icon: 'upload', keywords: `${KEYWORDS} import open load`, run: () => { void importTemplateFile(); } },
  ]);
  void registerSaved();
  if (typeof window !== 'undefined') window.addEventListener(TEMPLATE_LIBRARY_EVENT, () => { void registerSaved(); });
}
