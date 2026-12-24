/**
 * Room on the page for the notes (NOTES-BADGES-2): the side-notes panel and
 * any marker past the drawing sit on the sheet with a margin, the footer note
 * below them. The editor calls this after every edit of a document that has
 * notes, so the canvas page holds what the export draws; the export grows its
 * own page the same way (`io/exportSvg.ts` `notesPage`).
 *
 * Placed without connector routes (the store has none): the panel sits beside
 * the shapes and their captions, which is where the export puts it unless a
 * connector runs past the outermost shape — then the export's page is a few
 * pixels larger still. Grows only, so it never takes away a page the author set.
 */
import type { Doc } from '../engine/types.ts';
import { noteRoom } from '../io/pageFit.ts';
import { layoutNotes } from './layout.ts';
import { markedNotes } from './model.ts';

export const NOTES_MARGIN = 32;

/** The page `doc` needs for its notes, or null when it already has it. Pure. */
export function notesRoomTarget(doc: Doc): { w: number; h: number } | null {
  if (!markedNotes(doc).length) return null;
  const ex = layoutNotes(doc).extent;
  if (!ex) return null;
  const legend = (doc.meta as { legend?: unknown } | undefined)?.legend;
  const below = noteRoom(doc) + (Array.isArray(legend) && legend.length ? 40 : 0);
  const w = Math.max(doc.width, Math.ceil(ex.x + ex.w + NOTES_MARGIN));
  const h = Math.max(doc.height, Math.ceil(ex.y + ex.h + NOTES_MARGIN + below));
  return w !== doc.width || h !== doc.height ? { w, h } : null;
}

/** Grow the page so the notes fit. Returns whether it changed. */
export function ensureNotesRoom(doc: Doc): boolean {
  const t = notesRoomTarget(doc);
  if (!t) return false;
  doc.width = t.w;
  doc.height = t.h;
  return true;
}
