/**
 * Notes and badges (NOTES-BADGES-2) — the model.
 *
 * A note is a first-class part of the document (`Doc.notes`), anchored to a
 * shape, a connector, a frame or the page. It carries a kind (info, warning,
 * risk, security, cost, SLA/latency, owner, version, to-do, decision), an
 * optional title, a rich multi-line body, an optional short badge and an
 * optional icon, and is numbered. Renderers draw a numbered marker on the
 * anchor (with the badge beside it) and the full text in the side-notes panel
 * (`notes/layout.ts`, `notes/svg.ts`).
 *
 * Documents written before this model kept a note as shape data (`Note`, its
 * chip numbered by `Note #` — MCP-NOTES). `migrateLegacyNotes` turns those into
 * notes on load; `effectiveNotes` reads them without mutating, so a renderer
 * handed an unmigrated document still draws them once.
 *
 * Pure: no DOM, no store. Edits return nothing and change the draft they are
 * handed, so the editor applies them inside `store.mutate` (undoable).
 */
import type { DEdge, DNode, DNote, Doc, ID, NoteAnchor, NoteKind, NotesPanelOptions } from '../engine/types.ts';
import { idMinter } from '../engine/ids.ts';
import { DATA_META, NOTE_NUM_PROP, NOTE_PROP, deleteProp, formatValue, readData, toMeta } from '../data/props.ts';

export type { DNote, NoteAnchor, NoteKind, NotesPanelOptions };

export const NOTE_KINDS: readonly NoteKind[] = [
  'info', 'warning', 'risk', 'security', 'cost', 'sla', 'owner', 'version', 'todo', 'decision',
];

/** What each kind is called in the panel and the editor. */
export const NOTE_KIND_LABEL: Record<NoteKind, string> = {
  info: 'Info', warning: 'Warning', risk: 'Risk', security: 'Security', cost: 'Cost',
  sla: 'SLA / latency', owner: 'Owner', version: 'Version', todo: 'To do', decision: 'Decision',
};

/** Short tag drawn in the panel, upper-cased there. */
export const NOTE_KIND_TAG: Record<NoteKind, string> = {
  info: 'Info', warning: 'Warning', risk: 'Risk', security: 'Security', cost: 'Cost',
  sla: 'SLA', owner: 'Owner', version: 'Version', todo: 'To do', decision: 'Decision',
};

/** Words an author (or an agent) may use for a kind. */
const KIND_ALIASES: Record<string, NoteKind> = {
  note: 'info', information: 'info', detail: 'info', purpose: 'info', flow: 'info', dataflow: 'info',
  warn: 'warning', caution: 'warning', alert: 'warning',
  danger: 'risk', issue: 'risk', limit: 'risk',
  sec: 'security', auth: 'security', boundary: 'security', compliance: 'security', iam: 'security',
  price: 'cost', pricing: 'cost', budget: 'cost', spend: 'cost',
  latency: 'sla', slo: 'sla', perf: 'sla', performance: 'sla', availability: 'sla', uptime: 'sla',
  team: 'owner', contact: 'owner', oncall: 'owner',
  release: 'version', tag: 'version',
  fixme: 'todo', 'to do': 'todo', 'to-do': 'todo', task: 'todo',
  adr: 'decision', choice: 'decision', rationale: 'decision',
};

/** A kind from any spelling, or 'info'. */
export function noteKindOf(raw: unknown): NoteKind {
  const s = String(raw ?? '').trim().toLowerCase();
  if ((NOTE_KINDS as readonly string[]).includes(s)) return s as NoteKind;
  return KIND_ALIASES[s] ?? 'info';
}

/** The longest body a note keeps. */
export const NOTE_BODY_MAX = 4000;
export const NOTE_TITLE_MAX = 120;
export const NOTE_BADGE_MAX = 14;

const FRAME_KINDS = new Set(['group', 'lane', 'plane', 'fragment', 'pool', 'container', 'bpmnPool', 'bpmnLane']);
export const isFrameNode = (n: DNode | undefined): boolean => !!n && FRAME_KINDS.has(n.kind);

const clean = (s: unknown, max: number): string | undefined => {
  if (typeof s !== 'string' && typeof s !== 'number') return undefined;
  const t = String(s).replace(/\r\n?/g, '\n').trim().slice(0, max);
  return t || undefined;
};

/** One note read from anything (a saved file, an MCP call), or null. Never throws. */
export function cleanNote(raw: unknown, fallbackId: string): DNote | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const a = (r.anchor && typeof r.anchor === 'object' ? r.anchor : {}) as Record<string, unknown>;
  const type = a.type === 'edge' || a.type === 'group' || a.type === 'page' || a.type === 'node' ? a.type : (typeof a.id === 'string' ? 'node' : 'page');
  const anchor: NoteAnchor = type === 'page' ? { type } : { type, id: typeof a.id === 'string' ? a.id : undefined };
  if (anchor.type !== 'page' && !anchor.id) return null;
  const n: DNote = {
    id: typeof r.id === 'string' && r.id ? r.id : fallbackId,
    anchor,
    kind: noteKindOf(r.kind),
  };
  const title = clean(r.title, NOTE_TITLE_MAX); if (title) n.title = title.replace(/\s*\n\s*/g, ' ');
  const body = clean(r.body, NOTE_BODY_MAX); if (body) n.body = body;
  const badge = clean(r.badge, NOTE_BADGE_MAX); if (badge) n.badge = badge.replace(/\s*\n\s*/g, ' ');
  const icon = clean(r.icon, 24); if (icon) n.icon = icon;
  const num = Number(r.number);
  if (r.number !== undefined && r.number !== null && Number.isInteger(num) && num > 0 && num < 10000) n.number = num;
  if (r.display === 'shape' && anchor.type !== 'page') n.display = 'shape';
  if (r.markerCorner === 'tr' || r.markerCorner === 'tl' || r.markerCorner === 'br' || r.markerCorner === 'bl') n.markerCorner = r.markerCorner;
  if (!n.title && !n.body && !n.badge && n.display !== 'shape') return null;
  return n;
}

/** `Doc.notes` read from a saved file: every usable note, ids unique. */
export function cleanNotes(raw: unknown): DNote[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: DNote[] = [];
  raw.forEach((r, i) => {
    const n = cleanNote(r, `note_${i + 1}`);
    if (!n) return;
    let id = n.id, k = 2;
    while (seen.has(id)) id = `${n.id}_${k++}`;
    seen.add(id);
    out.push({ ...n, id });
  });
  return out.length ? out : undefined;
}

export function cleanNotesPanel(raw: unknown): NotesPanelOptions | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const o: NotesPanelOptions = {};
  if (r.side === 'auto' || r.side === 'right' || r.side === 'left' || r.side === 'top' || r.side === 'bottom' || r.side === 'custom') o.side = r.side;
  if (r.align === 'start' || r.align === 'center' || r.align === 'end') o.align = r.align;
  if (r.side === 'custom' && typeof r.x === 'number' && Number.isFinite(r.x) && typeof r.y === 'number' && Number.isFinite(r.y)) {
    o.x = Math.round(r.x);
    o.y = Math.round(r.y);
  }
  if (r.leaders === 'auto' || r.leaders === 'all' || r.leaders === 'none') o.leaders = r.leaders;
  if (r.hidden === true) o.hidden = true;
  return Object.keys(o).length ? o : undefined;
}

// ───────────────────────────────────────────── legacy (shape-data) notes

/** The legacy note on a node (shape data `Note`), with its chip number, or null. */
function legacyNoteOf(n: DNode): { text: string; num?: number; chip: boolean } | null {
  const raw = (n.meta as Record<string, unknown> | undefined)?.[DATA_META] as { props?: Record<string, unknown> } | undefined;
  if (!raw || typeof raw !== 'object' || !raw.props || !(NOTE_PROP in raw.props)) return null;
  const data = readData(n);
  const text = formatValue(data.props[NOTE_PROP]).trim();
  if (!text) return null;
  const v = Number(formatValue(data.props[NOTE_NUM_PROP]));
  return { text, num: Number.isInteger(v) && v > 0 ? v : undefined, chip: data.badge === NOTE_NUM_PROP };
}

/** True when the node's `badge` chip is a legacy note number the notes layer now draws instead. */
export function badgeIsLegacyNote(n: DNode): boolean {
  return !!n.badge && !!legacyNoteOf(n)?.chip;
}

const legacyId = (nodeId: string): string => `note_${nodeId}`;

/**
 * Turn shape-data notes into document notes, in place. Idempotent. The `Note`
 * and `Note #` properties go, and so does the chip they numbered (the marker
 * replaces it); a node's own badge stays. Returns how many were moved.
 */
export function migrateLegacyNotes(doc: Doc): number {
  let moved = 0;
  const have = new Set((doc.notes ?? []).map((x) => x.id));
  for (const id of doc.order?.length ? doc.order : Object.keys(doc.nodes)) {
    const n = doc.nodes[id];
    if (!n) continue;
    const old = legacyNoteOf(n);
    if (!old) continue;
    let nid = legacyId(n.id), k = 2;
    while (have.has(nid)) nid = `${legacyId(n.id)}_${k++}`;
    have.add(nid);
    const note: DNote = { id: nid, anchor: { type: isFrameNode(n) ? 'group' : 'node', id: n.id }, kind: 'info', body: old.text.slice(0, NOTE_BODY_MAX) };
    if (old.num) note.number = old.num;
    (doc.notes ??= []).push(note);
    if (old.chip) delete n.badge;
    const data = deleteProp(deleteProp(readData(n), NOTE_PROP), NOTE_NUM_PROP);
    const meta = { ...(n.meta ?? {}) } as Record<string, unknown>;
    const payload = toMeta(data);
    if (payload) meta[DATA_META] = payload; else delete meta[DATA_META];
    if (Object.keys(meta).length) n.meta = meta; else delete n.meta;
    moved++;
  }
  return moved;
}

/**
 * The notes a renderer draws: `Doc.notes`, plus any legacy shape-data note not
 * yet migrated (read, never written). Order is the document's.
 */
/** Notes drawn as a marker and a panel entry (not the ones a note shape draws itself). */
export const markedNotes = (doc: Pick<Doc, 'notes' | 'nodes' | 'order'>): DNote[] => effectiveNotes(doc).filter((x) => x.display !== 'shape');

export function effectiveNotes(doc: Pick<Doc, 'notes' | 'nodes' | 'order'>): DNote[] {
  const out = [...(doc.notes ?? [])];
  const have = new Set(out.map((x) => x.id));
  const ids = doc.order?.length ? doc.order : Object.keys(doc.nodes ?? {});
  for (const id of ids) {
    const n = doc.nodes?.[id];
    if (!n || !n.meta) continue;
    const old = legacyNoteOf(n);
    if (!old || have.has(legacyId(n.id))) continue;
    const note: DNote = { id: legacyId(n.id), anchor: { type: isFrameNode(n) ? 'group' : 'node', id: n.id }, kind: 'info', body: old.text };
    if (old.num) note.number = old.num;
    out.push(note);
  }
  return out;
}

// ───────────────────────────────────────────── anchors and numbers

export type AnchorTarget =
  | { type: 'node' | 'group'; node: DNode }
  | { type: 'edge'; edge: DEdge }
  | { type: 'page' }
  | { type: 'orphan' };

/** What a note points at in this document; `orphan` when its anchor is gone or hidden. */
export function anchorTarget(doc: Pick<Doc, 'nodes' | 'edges'>, note: DNote): AnchorTarget {
  const a = note.anchor;
  if (a.type === 'page') return { type: 'page' };
  if (a.type === 'edge') {
    const e = a.id ? doc.edges?.[a.id] : undefined;
    return e ? { type: 'edge', edge: e } : { type: 'orphan' };
  }
  const n = a.id ? doc.nodes?.[a.id] : undefined;
  if (!n) return { type: 'orphan' };
  return { type: a.type === 'group' || isFrameNode(n) ? 'group' : 'node', node: n };
}

/** The anchor's own name, for the panel ("on Orders API"). */
export function anchorName(doc: Pick<Doc, 'nodes' | 'edges'>, note: DNote): string {
  const t = anchorTarget(doc, note);
  const one = (s: string | undefined): string => (s ?? '').replace(/\*\*|__|`|~~/g, '').replace(/\s+/g, ' ').trim();
  if (t.type === 'node' || t.type === 'group') return one(t.node.text) || t.node.id;
  if (t.type === 'edge') {
    const e = t.edge;
    const from = one(doc.nodes?.[e.from.node ?? '']?.text), to = one(doc.nodes?.[e.to.node ?? '']?.text);
    return one(e.label) || (from && to ? `${from} → ${to}` : 'connector');
  }
  return '';
}

/**
 * Each note with the number its marker shows: an explicit `number` is kept
 * (the first holder of a duplicate keeps it), the rest take the lowest free
 * numbers in document order. Sorted by number — the panel's order.
 */
export function numberNotes(notes: readonly DNote[]): { note: DNote; n: number }[] {
  const used = new Set<number>();
  const fixed = new Map<string, number>();
  for (const x of notes) {
    if (x.number && !used.has(x.number)) { used.add(x.number); fixed.set(x.id, x.number); }
  }
  let next = 1;
  const out = notes.map((note) => {
    let n = fixed.get(note.id);
    if (n === undefined) { while (used.has(next)) next++; n = next; used.add(n); }
    return { note, n };
  });
  return out.sort((a, b) => a.n - b.n);
}

/** The number each marked note shows, as the renderers number them (shape-drawn notes have none). */
export function noteNumbers(doc: Pick<Doc, 'notes'>): Map<ID, number> {
  const marked = (doc.notes ?? []).filter((x) => x.display !== 'shape');
  return new Map(numberNotes(marked).map(({ note, n }) => [note.id, n]));
}

// ───────────────────────────────────────────── edits (on a draft)

/**
 * A note id unique in `doc`: `note_1`, `note_2`, … Deterministic (no clock),
 * so the same edits give the same document — see `engine/ids.ts`.
 */
export function newNoteId(doc: Pick<Doc, 'notes'>): ID {
  return idMinter(null, (doc.notes ?? []).map((x) => x.id))('note');
}

export interface NoteInput {
  anchor?: NoteAnchor;
  kind?: NoteKind | string;
  title?: string;
  body?: string;
  badge?: string;
  icon?: string;
  number?: number;
  display?: 'marker' | 'shape';
  markerCorner?: DNote['markerCorner'];
}

/** Add a note to the draft; returns it (or null when it carries no words). */
export function addNote(doc: Doc, input: NoteInput & { id?: string }): DNote | null {
  const note = cleanNote({ ...input, id: input.id ?? newNoteId(doc), anchor: input.anchor ?? { type: 'page' } }, newNoteId(doc));
  if (!note) return null;
  if ((doc.notes ?? []).some((x) => x.id === note.id)) note.id = newNoteId(doc);
  (doc.notes ??= []).push(note);
  return note;
}

/** Patch a note; a field given as '' is removed. Returns false when the id is unknown. */
export function updateNote(doc: Doc, id: ID, patch: NoteInput): boolean {
  const i = (doc.notes ?? []).findIndex((x) => x.id === id);
  if (i < 0) return false;
  const cur = doc.notes![i];
  const merged: Record<string, unknown> = { ...cur, ...patch };
  for (const k of ['title', 'body', 'badge', 'icon'] as const) if (patch[k] === '') delete merged[k];
  if (patch.number !== undefined && !(Number(patch.number) > 0)) delete merged.number;
  const next = cleanNote(merged, cur.id);
  if (!next) { doc.notes!.splice(i, 1); if (!doc.notes!.length) delete doc.notes; return true; }
  doc.notes![i] = next;
  return true;
}

export function removeNote(doc: Doc, id: ID): boolean {
  const i = (doc.notes ?? []).findIndex((x) => x.id === id);
  if (i < 0) return false;
  doc.notes!.splice(i, 1);
  if (!doc.notes!.length) delete doc.notes;
  return true;
}

/** Notes anchored to `id` (a node, frame or connector), in document order. */
export function notesOn(doc: Pick<Doc, 'notes'>, id: ID): DNote[] {
  return (doc.notes ?? []).filter((x) => x.anchor.id === id);
}

/**
 * Drop the notes whose anchor no longer exists — a deleted shape takes its
 * notes with it, as it took its shape data. Returns how many went.
 */
export function pruneOrphanNotes(doc: Doc): number {
  if (!doc.notes?.length) return 0;
  const keep = doc.notes.filter((x) => anchorTarget(doc, x).type !== 'orphan');
  const gone = doc.notes.length - keep.length;
  if (gone) { if (keep.length) doc.notes = keep; else delete doc.notes; }
  return gone;
}

/** Point of an anchor used to order notes for reading (top to bottom, then left to right). */
function anchorSortKey(doc: Doc, note: DNote): [number, number] {
  const t = anchorTarget(doc, note);
  if (t.type === 'node' || t.type === 'group') return [t.node.y, t.node.x];
  if (t.type === 'edge') {
    const a = doc.nodes[t.edge.from.node ?? ''], b = doc.nodes[t.edge.to.node ?? ''];
    const pts = [a, b].filter(Boolean) as DNode[];
    if (pts.length) return [pts.reduce((s, n) => s + n.y + n.h / 2, 0) / pts.length, pts.reduce((s, n) => s + n.x + n.w / 2, 0) / pts.length];
  }
  return [Infinity, Infinity];
}

/** Number every note 1…n in reading order of its anchor (page notes last). */
export function renumberNotes(doc: Doc): void {
  if (!doc.notes?.length) return;
  const order = doc.notes.filter((x) => x.display !== 'shape').map((x, i) => ({ x, i, k: anchorSortKey(doc, x) }))
    .sort((a, b) => (a.k[0] - b.k[0]) || (a.k[1] - b.k[1]) || (a.i - b.i));
  order.forEach((o, i) => { o.x.number = i + 1; });
}

/** Plain text of a note for hover titles, search and the accessible description. */
export function notePlainText(note: DNote): string {
  const strip = (s: string): string => s.replace(/\[([^\]]*)\]\(([^)]*)\)/g, '$1 ($2)').replace(/\\([\\*_~`[\]])/g, '$1').replace(/\*\*|~~|`|(?<![A-Za-z0-9])[*_]|[*_](?![A-Za-z0-9])/g, '');
  return [note.title, note.badge, note.body].filter(Boolean).map((s) => strip(String(s))).join(' — ');
}
