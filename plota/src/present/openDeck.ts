/**
 * Open a presentation template as the working document: a bundled one (by
 * id), or a starter deck in a theme the user imported from PowerPoint (the
 * theme itself, or its stored id). Asks first when the current document has
 * unsaved work, since this replaces it.
 */
import { useEditor } from '../engine/store';
import { useUI } from '../ui/uiState';
import { DECK_TEMPLATES, FEATURED_DECKS, loadDeckTemplate } from './templates/index.ts';
import type { UserDeckTheme } from './pptxTemplate.ts';

export { DECK_TEMPLATES, FEATURED_DECKS };

export async function openDeckTemplate(template: string | UserDeckTheme): Promise<boolean> {
  const ed = useEditor.getState();
  const ui = useUI.getState();
  const hasWork = ed.dirty && ed.pages.some((p) => Object.keys(p.doc.nodes).length > 0);
  if (hasWork) {
    const ok = await ui.confirm('Start a presentation', 'This replaces the open document, which has unsaved changes.', 'Open template');
    if (!ok) return false;
  }
  try {
    let user = typeof template === 'object' ? template : undefined;
    if (!user && typeof template === 'string' && !DECK_TEMPLATES.some((x) => x.id === template)) {
      const { listUserDeckThemes } = await import('./userThemes.ts');
      user = (await listUserDeckThemes()).find((x) => x.id === template);
      if (!user) throw new Error(`unknown deck template "${template}"`);
    }
    if (user) {
      const { buildStarterDeck } = await import('./pptxTemplate.ts');
      let template: unknown;
      if (user.templateId) {
        const { loadUserTemplate } = await import('./userThemes.ts');
        template = await loadUserTemplate(user.templateId);
      }
      const { file } = buildStarterDeck(user, template);
      useEditor.getState().loadFile(file);
      ui.notify(`${user.name} deck · ${file.pages.length} slides in your template · F5 to present, G for all slides`);
      return true;
    }
    const id = template as string;
    const file = await loadDeckTemplate(id);
    useEditor.getState().loadFile(file);
    const t = DECK_TEMPLATES.find((x) => x.id === id);
    ui.notify(`${t?.title.split('—').pop()?.trim() ?? 'Presentation'} deck · ${file.pages.length} slides · F5 to present, G for all slides`);
    return true;
  } catch (err) {
    ui.notify(`Could not open the template: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}
