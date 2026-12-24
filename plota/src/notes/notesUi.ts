/**
 * Notes and badges — editor chrome state and the verbs the canvas, the
 * inspector, the context menu and the notes panel share (NOTES-BADGES-2).
 *
 * Chrome only: which note is focused and which kind the panel filters by. The
 * notes themselves live in the document and change through the editor store,
 * so every edit is undoable.
 */
import { create } from 'zustand';
import type { ID, NoteAnchor, NoteKind } from '../engine/types';
import { useEditor } from '../engine/store';
import { useUI } from '../ui/uiState';
import { anchorTarget, isFrameNode } from './model';

export const NOTES_PANEL_ID = 'notes';

export interface NotesUIState {
  /** the note the panel and the inspector have open for editing */
  focusId: ID | null;
  /** the panel's kind filter; null = every kind */
  filter: NoteKind | null;
  setFocus(id: ID | null): void;
  setFilter(k: NoteKind | null): void;
}

export const useNotesUI = create<NotesUIState>((set) => ({
  focusId: null,
  filter: null,
  setFocus(id) { set({ focusId: id }); },
  setFilter(k) { set({ filter: k }); },
}));

/** Show the notes panel in the right rail, optionally with one note open. */
export function openNotesPanel(focus?: ID | null): void {
  if (focus !== undefined) useNotesUI.getState().setFocus(focus);
  try { useUI.getState().setRightTab(NOTES_PANEL_ID); } catch { /* headless */ }
}

/** The anchor a new note gets from a selection: one shape / frame / connector, else the page. */
export function anchorForSelection(sel: { nodes: ID[]; edges: ID[] }): NoteAnchor {
  const doc = useEditor.getState().doc;
  if (sel.nodes.length === 1 && !sel.edges.length) {
    const n = doc.nodes[sel.nodes[0]];
    if (n) return { type: isFrameNode(n) ? 'group' : 'node', id: n.id };
  }
  if (sel.edges.length === 1 && !sel.nodes.length && doc.edges[sel.edges[0]]) return { type: 'edge', id: sel.edges[0] };
  return { type: 'page' };
}

/**
 * Add a note to `anchor` (or to the current selection) and open it in the
 * panel. A new note starts with a heading so it is drawn at once; the author
 * writes over it.
 */
export function addNoteAndEdit(anchor?: NoteAnchor, kind: NoteKind = 'info'): ID | null {
  const st = useEditor.getState();
  const a = anchor ?? anchorForSelection(st.sel);
  const id = st.addNote({ anchor: a, kind, title: 'New note' });
  if (id) openNotesPanel(id);
  return id;
}

/** Select what a note is on and bring it into view; page notes only open the panel. */
export function jumpToNote(id: ID, centre = true): void {
  const st = useEditor.getState();
  const note = st.doc.notes?.find((x) => x.id === id);
  if (!note) return;
  useNotesUI.getState().setFocus(id);
  const t = anchorTarget(st.doc, note);
  let cx: number | null = null, cy: number | null = null;
  if (t.type === 'node' || t.type === 'group') {
    st.select({ nodes: [t.node.id], edges: [] });
    cx = t.node.x + t.node.w / 2; cy = t.node.y + t.node.h / 2;
  } else if (t.type === 'edge') {
    st.select({ nodes: [], edges: [t.edge.id] });
    const a = st.doc.nodes[t.edge.from.node ?? ''], b = st.doc.nodes[t.edge.to.node ?? ''];
    const pts = [a, b].filter(Boolean);
    if (pts.length) {
      cx = pts.reduce((s, n) => s + n!.x + n!.w / 2, 0) / pts.length;
      cy = pts.reduce((s, n) => s + n!.y + n!.h / 2, 0) / pts.length;
    }
  }
  if (!centre || cx === null || cy === null || typeof document === 'undefined') return;
  const el = document.querySelector('.dg-canvas');
  const r = el?.getBoundingClientRect();
  const w = r && r.width > 0 ? r.width : window.innerWidth;
  const h = r && r.height > 0 ? r.height : window.innerHeight;
  const z = st.view.zoom;
  st.setView({ x: w / 2 - cx * z, y: h / 2 - cy * z });
}
