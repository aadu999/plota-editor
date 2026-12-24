/**
 * Notes and badges — feature registration (NOTES-BADGES-2): the right-rail
 * Notes panel and the commands (palette, context menu "More").
 */
import { createElement } from 'react';
import { registerCommands, registerPanel } from '../ui/commandRegistry';
import { useEditor } from '../engine/store';
import NotesPanel, { NOTES_CSS, addBadgeOnly } from './NotesPanel';
import { NOTES_PANEL_ID, addNoteAndEdit, openNotesPanel } from './notesUi';

let ready = false;

function injectCss(): void {
  if (typeof document === 'undefined' || document.getElementById('dg-notes-css')) return;
  const el = document.createElement('style');
  el.id = 'dg-notes-css';
  el.textContent = NOTES_CSS;
  document.head.appendChild(el);
}

export function initNotesFeatures(): void {
  if (ready) return;
  ready = true;
  injectCss();
  const panel = {
    id: NOTES_PANEL_ID, title: 'Notes', side: 'right' as const, order: 30, icon: 'info' as const,
    render: () => createElement(NotesPanel),
  };
  registerPanel(panel);
  if (typeof setTimeout === 'function') setTimeout(() => registerPanel(panel), 0);

  registerCommands([
    { id: 'notes.show', title: 'Notes panel', group: 'Notes', icon: 'info',
      keywords: 'notes badges side notes callouts legend annotations comments', run: () => openNotesPanel() },
    { id: 'notes.add', title: 'Add note', group: 'Notes', icon: 'plus',
      keywords: 'note badge callout annotation comment cost sla security risk owner decision',
      run: () => { addNoteAndEdit(); } },
    { id: 'notes.addBadge', title: 'Add badge to selected node (badge only)', group: 'Notes', icon: 'info',
      keywords: 'badge chip pill circle tag counter label status position color',
      run: () => { addBadgeOnly(); openNotesPanel(); } },
    { id: 'notes.configureBadge', title: 'Configure badge parameters', group: 'Notes', icon: 'info',
      keywords: 'badge color position shape size text style pill circle',
      run: () => { openNotesPanel(); } },
    { id: 'notes.renumber', title: 'Notes: renumber in reading order', group: 'Notes',
      keywords: 'notes markers numbers order',
      enabled: () => (useEditor.getState().doc.notes?.length ?? 0) > 1,
      run: () => useEditor.getState().renumberNotes() },
  ]);
}
