/**
 * Mermaid notes → document notes (NOTES-BADGES-2).
 *
 * - A sequence `Note …`, a class diagram's `note for X "…"` / `note "…"` and a
 *   state diagram's `note left of / right of X` stay drawn as note shapes where
 *   Mermaid puts them; each is also registered as a note of the model
 *   (`display: 'shape'`), so it is listed, typed and edited like any other — a
 *   leading `Warning:` / `Cost:` / `TODO:` … names its kind. Nothing is drawn twice.
 * - A flowchart has no notes, so comments carry them:
 *     %% note api: Validates and prices orders
 *     %% warning api [100 rps]: rate-limited per tenant
 *     %% cost db [$1.2k/mo] "Aurora Multi-AZ": two r6g.large
 *     %% sla a-->b: p99 under 300 ms          (on the connector a → b)
 *     %% note: applies to the whole page
 *   The first word is `note` or a kind (`NOTE_KINDS` or an alias); every other
 *   comment is a comment. `<br>` in the text is a line break. `notesToMermaid`
 *   writes the same lines back.
 */
import type { DNote, Doc, NoteAnchor } from '../engine/types.ts';
import { NOTE_KINDS, noteKindOf, cleanNote } from '../notes/model.ts';

const KIND_WORDS = new Set<string>([
  ...NOTE_KINDS, 'note', 'information', 'detail', 'purpose', 'warn', 'caution', 'alert', 'danger', 'issue',
  'sec', 'auth', 'boundary', 'compliance', 'iam', 'price', 'pricing', 'budget', 'spend', 'latency', 'slo',
  'perf', 'performance', 'availability', 'uptime', 'team', 'contact', 'oncall', 'release', 'tag', 'fixme',
  'task', 'adr', 'choice', 'rationale',
]);

/** A kind named by a leading `Word:` in a note's text, or null. */
export function prefixKind(text: string): DNote['kind'] | null {
  const m = /^\s*([A-Za-z][A-Za-z -]{0,14}?)\s*:/.exec(text);
  if (!m) return null;
  const w = m[1].trim().toLowerCase();
  return KIND_WORDS.has(w) ? noteKindOf(w === 'note' ? 'info' : w) : null;
}

/** Register every note shape of a sequence / class / state drawing as a `display: 'shape'` note. */
export function registerShapeNotes(doc: Doc): Doc {
  const add: DNote[] = [];
  const have = new Set((doc.notes ?? []).map((x) => x.anchor.id));
  const order = doc.order?.length ? doc.order : Object.keys(doc.nodes);
  for (const id of order) {
    const n = doc.nodes[id];
    if (!n || n.kind !== 'note' || have.has(n.id)) continue;
    const text = String(n.text ?? '').trim();
    const note = cleanNote({ id: `note_${n.id}`, anchor: { type: 'node', id: n.id }, kind: prefixKind(text) ?? 'info', body: text || undefined, display: 'shape' }, `note_${n.id}`);
    if (note) add.push(note);
  }
  if (!add.length) return doc;
  return { ...doc, notes: [...(doc.notes ?? []), ...add] };
}

const LINE = /^\s*%%\s*([A-Za-z][\w-]*)(?:\s+([A-Za-z0-9_][\w.-]*(?:\s*-{1,2}\.?-*>\s*[A-Za-z0-9_][\w.-]*)?))?(?:\s*\[([^\]]{1,14})\])?(?:\s*"([^"]{1,120})")?\s*:\s*(.+?)\s*$/;

export interface CommentNote { kind: DNote['kind']; id?: string; badge?: string; title?: string; body: string }

/** The note comments of a flowchart's lines (other comments are skipped). */
export function readCommentNotes(lines: readonly string[]): CommentNote[] {
  const out: CommentNote[] = [];
  for (const l of lines) {
    if (/^\s*%%\{/.test(l)) continue;
    const m = LINE.exec(l);
    if (!m) continue;
    const word = m[1].toLowerCase();
    if (!KIND_WORDS.has(word)) continue;
    const body = m[5].replace(/<br\s*\/?>/gi, '\n').trim();
    if (!body) continue;
    out.push({
      kind: noteKindOf(word === 'note' ? 'info' : word),
      ...(m[2] ? { id: m[2].replace(/\s+/g, '') } : {}),
      ...(m[3] ? { badge: m[3].trim() } : {}),
      ...(m[4] ? { title: m[4].trim() } : {}),
      body,
    });
  }
  return out;
}

/** Anchor the comment notes on a flowchart doc; an unknown id becomes a page note, with a warning. */
export function applyCommentNotes(doc: Doc, found: readonly CommentNote[], warn: (s: string) => void): Doc {
  if (!found.length) return doc;
  const notes: DNote[] = [...(doc.notes ?? [])];
  found.forEach((c, i) => {
    let anchor: NoteAnchor = { type: 'page' };
    if (c.id) {
      const arrow = /^(.+?)-{1,2}\.?-*>(.+)$/.exec(c.id);
      if (arrow) {
        const e = Object.values(doc.edges).find((x) => x.from.node === arrow[1] && x.to.node === arrow[2]);
        if (e) anchor = { type: 'edge', id: e.id };
        else warn(`note on ${arrow[1]} → ${arrow[2]}: no such connector, kept as a page note`);
      } else if (doc.nodes[c.id]) {
        anchor = { type: 'node', id: c.id };
      } else warn(`note on "${c.id}": no such shape, kept as a page note`);
    }
    const note = cleanNote({ id: `note_c${i + 1}`, anchor, kind: c.kind, title: c.title, badge: c.badge, body: c.body }, `note_c${i + 1}`);
    if (note) notes.push(note);
  });
  return notes.length ? { ...doc, notes } : doc;
}

/** A flowchart's marker notes as `%%` lines (`mmid` maps a node id to its Mermaid id). */
export function notesToMermaid(doc: Doc, mmid: (id: string) => string): string[] {
  const out: string[] = [];
  const one = (s: string): string => s.replace(/\r?\n/g, '<br>').replace(/\s+/g, ' ').trim();
  for (const n of doc.notes ?? []) {
    if (n.display === 'shape') continue;
    let where = '';
    if (n.anchor.type === 'node' || n.anchor.type === 'group') {
      if (!n.anchor.id || !doc.nodes[n.anchor.id]) continue;
      where = ` ${mmid(n.anchor.id)}`;
    } else if (n.anchor.type === 'edge') {
      const e = n.anchor.id ? doc.edges[n.anchor.id] : undefined;
      if (!e?.from.node || !e.to.node || !doc.nodes[e.from.node] || !doc.nodes[e.to.node]) continue;
      where = ` ${mmid(e.from.node)}-->${mmid(e.to.node)}`;
    }
    const badge = n.badge ? ` [${n.badge.replace(/[[\]]/g, '')}]` : '';
    const title = n.title ? ` "${n.title.replace(/"/g, "'")}"` : '';
    const body = one(n.body ?? n.title ?? '');
    if (!body) continue;
    out.push(`  %% ${n.kind}${where}${badge}${title}: ${body}`);
  }
  return out;
}
