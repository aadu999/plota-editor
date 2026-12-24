/**
 * Notes and badges — the review's two terms (NOTES-BADGES-2), one ruler for
 * the audit (`tools/audit/detectors.mjs`, reading the boxes the exporter
 * writes as `data-nbox`) and the headless review (`objective/review.ts`,
 * reading `layoutNotes`):
 *
 *   N1_note_overlap  — a marker, badge, leader or the panel on something it
 *                      must not cover: another shape, a label chip, any text,
 *                      another note's marker or badge (the panel: anything);
 *   N2_note_orphaned — a note whose shape or connector is gone.
 *
 * A marker sits on its own shape's corner by design, so its own shape (and a
 * frame it sits inside) is not an overlap; its own text is.
 */
import type { Doc, Rect, Vec } from '../engine/types.ts';
import { anchorTarget, markedNotes } from './model.ts';

export interface NoteBox { part: 'marker' | 'badge' | 'panel'; rect: Rect; noteId?: string; anchorId?: string }
export interface NoteLeader { noteId: string; anchorId?: string; pts: Vec[] }
export interface NoteDefectInput {
  boxes: NoteBox[];
  leaders: NoteLeader[];
  /** every drawn shape: frames are covered only by the panel test */
  nodes: { id: string; rect: Rect; frame: boolean }[];
  chips: Rect[];
  /** text blocks (titles, captions) by shape id */
  texts: { id: string; rect: Rect }[];
  orphans: string[];
}
export interface NoteDefectItem { note?: string; part?: string; on?: string; sev?: number }

const SLACK = 1;
const overlap = (a: Rect, b: Rect): number => {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > SLACK && h > SLACK ? w * h : 0;
};
const segHits = (a: Vec, b: Vec, r: Rect): boolean => {
  const x0 = r.x + SLACK, x1 = r.x + r.w - SLACK, y0 = r.y + SLACK, y1 = r.y + r.h - SLACK;
  if (x1 <= x0 || y1 <= y0) return false;
  return Math.max(a.x, b.x) > x0 && Math.min(a.x, b.x) < x1 && Math.max(a.y, b.y) > y0 && Math.min(a.y, b.y) < y1;
};

export function noteDefects(I: NoteDefectInput): Record<'N1_note_overlap' | 'N2_note_orphaned', NoteDefectItem[]> {
  const N1: NoteDefectItem[] = [];
  const add = (note: string | undefined, part: string, on: string, sev: number) => N1.push({ note, part, on, sev });
  const solids = I.nodes.filter((n) => !n.frame);
  const marks = I.boxes.filter((b) => b.part !== 'panel');
  for (const b of marks) {
    for (const n of solids) if (n.id !== b.anchorId) { const o = overlap(b.rect, n.rect); if (o) add(b.noteId, b.part, n.id, o); }
    for (const c of I.chips) { const o = overlap(b.rect, c); if (o) add(b.noteId, b.part, 'label', o); }
    for (const t of I.texts) { const o = overlap(b.rect, t.rect); if (o) add(b.noteId, b.part, `text:${t.id}`, o); }
  }
  for (let i = 0; i < marks.length; i++) for (let j = i + 1; j < marks.length; j++) {
    if (marks[i].noteId === marks[j].noteId) continue;
    const o = overlap(marks[i].rect, marks[j].rect);
    if (o) add(marks[i].noteId, marks[i].part, `note:${marks[j].noteId}`, o);
  }
  for (const p of I.boxes.filter((b) => b.part === 'panel')) {
    for (const n of I.nodes) { const o = overlap(p.rect, n.rect); if (o) add(undefined, 'panel', n.id, o); }
    for (const c of I.chips) { const o = overlap(p.rect, c); if (o) add(undefined, 'panel', 'label', o); }
    for (const t of I.texts) { const o = overlap(p.rect, t.rect); if (o) add(undefined, 'panel', `text:${t.id}`, o); }
    for (const m of marks) { const o = overlap(p.rect, m.rect); if (o) add(m.noteId, 'panel', `note:${m.noteId}`, o); }
  }
  for (const l of I.leaders) {
    const segs: [Vec, Vec][] = [];
    for (let i = 1; i < l.pts.length; i++) segs.push([l.pts[i - 1], l.pts[i]]);
    const through = (r: Rect): boolean => segs.some(([a, b]) => segHits(a, b, r));
    for (const n of solids) if (n.id !== l.anchorId && through(n.rect)) add(l.noteId, 'leader', n.id, 1);
    for (const c of I.chips) if (through(c)) add(l.noteId, 'leader', 'label', 1);
  }
  return { N1_note_overlap: N1, N2_note_orphaned: I.orphans.map((note) => ({ note })) };
}

/** Parse what the exporter wrote (`notes/svg.ts`): the boxes and leaders of the notes layer. */
export function noteBoxesFromSvg(svg: string): { boxes: NoteBox[]; leaders: NoteLeader[] } {
  const boxes: NoteBox[] = [];
  const unq = (s: string): string => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const nbox = (v: string): Rect => { const [x, y, w, h] = v.split(',').map(Number); return { x, y, w, h }; };
  for (const m of svg.matchAll(/<g class="pn-(mark|badge)" data-note="([^"]*)" data-nanchor="([^"]*)" data-nbox="([^"]+)"/g)) {
    boxes.push({ part: m[1] === 'mark' ? 'marker' : 'badge', noteId: unq(m[2]), anchorId: unq(m[3]) || undefined, rect: nbox(m[4]) });
  }
  for (const m of svg.matchAll(/<g class="pn-panel" data-nbox="([^"]+)"/g)) boxes.push({ part: 'panel', rect: nbox(m[1]) });
  const leaders: NoteLeader[] = [];
  const anchorOf = new Map(boxes.filter((b) => b.part === 'marker').map((b) => [b.noteId, b.anchorId]));
  for (const m of svg.matchAll(/<path class="pn-leader" data-nleader="([^"]*)" data-npts="([^"]+)"/g)) {
    const id = unq(m[1]);
    leaders.push({ noteId: id, anchorId: anchorOf.get(id), pts: m[2].split(',').map((p) => { const [x, y] = p.trim().split(/\s+/).map(Number); return { x, y }; }) });
  }
  return { boxes, leaders };
}

/** Notes whose shape or connector is gone (the drawing-independent half of N2). */
export function orphanNoteIds(doc: Pick<Doc, 'notes' | 'nodes' | 'order' | 'edges'>): string[] {
  return markedNotes(doc).filter((x) => anchorTarget(doc, x).type === 'orphan').map((x) => x.id);
}
