/**
 * Notes and badges — the editor (NOTES-BADGES-2).
 *
 *   - `NoteEditor`: every field of one note (kind, title, badge, rich body,
 *     icon, number), committed through the store so each change is undoable;
 *   - `NotesSection`: the Inspector's "Notes" section for the selected shape,
 *     frame or connector (the page when nothing is selected);
 *   - `NotesPanel`: the right-rail panel listing every note on the page, with
 *     a kind filter, jump-to-anchor, inline editing and renumbering.
 */
import type { JSX } from 'react';
import type { BadgePosition, BadgeShape, BadgeStyle, DNote, Doc, NoteAnchor, NoteKind } from '../engine/types';
import { useEditor } from '../engine/store';
import { useUI } from '../ui/uiState';
import { Button, Empty, Field, IconButton, NumInput, Row, Section, SelectInput, TextArea, TextInput } from '../ui/bits';
import {
  NOTE_BADGE_MAX, NOTE_KINDS, NOTE_KIND_LABEL, NOTE_KIND_TAG, anchorName, anchorTarget, noteNumbers,
} from './model';
import { NOTE_GLYPHS, noteInks } from './style';
import { addNoteAndEdit, jumpToNote, useNotesUI } from './notesUi';

/**
 * The editor chrome the list is drawn on (light or dark), not the page: a kind's tag in the
 * dark right rail read at 2.6:1 when its ink was chosen against the white page.
 */
function chromeGround(): string {
  if (typeof document === 'undefined') return '#FFFFFF';
  return document.documentElement.getAttribute('data-theme') === 'dark' ? '#0F1724' : '#FFFFFF';
}

const KIND_OPTIONS = NOTE_KINDS.map((k) => ({ value: k, label: NOTE_KIND_LABEL[k] }));
const ICON_OPTIONS = [{ value: '', label: 'Kind’s own' }, ...Object.keys(NOTE_GLYPHS).map((g) => ({ value: g, label: g }))];


/** A note's marker as the drawing paints it (kind colour, number). */
export function NoteChip({ kind, n }: { kind: NoteKind; n?: number }): JSX.Element {
  const ink = noteInks(kind, chromeGround());
  return (
    <span className="note-chip" aria-hidden="true"
          style={{ background: ink.fill, color: ink.onFill }}>{n ?? '•'}</span>
  );
}

const firstLine = (s: string | undefined): string =>
  (s ?? '').split('\n').map((l) => l.replace(/^\s*([-*•]|\d+[.)])\s+/, '').trim()).find(Boolean) ?? '';

export function NoteEditor({ note }: { note: DNote }): JSX.Element {
  const st = useEditor.getState();
  const set = (patch: Parameters<typeof st.updateNote>[1]): void => useEditor.getState().updateNote(note.id, patch);
  return (
    <div className="note-edit" data-note-edit={note.id}>
      <Field label="Kind">
        <SelectInput value={note.kind} options={KIND_OPTIONS} onChange={(v) => set({ kind: v as NoteKind })} />
      </Field>
      <Field label="Title" wide>
        <TextInput value={note.title ?? ''} placeholder="Heading (the shape’s name if empty)"
                   onCommit={(v) => set({ title: v })} />
      </Field>
      {note.display === 'shape' ? null : (
        <Field label="Badge" wide>
          <TextInput value={note.badge ?? ''} placeholder={`Short chip, ≤ ${NOTE_BADGE_MAX} characters`}
                     title="Drawn beside the marker on the shape, e.g. $1.2k/mo or p99 < 300 ms"
                     onCommit={(v) => set({ badge: v.slice(0, NOTE_BADGE_MAX) })} />
        </Field>
      )}
      <Field label="Body" wide>
        <TextArea value={note.body ?? ''} rows={4}
                  placeholder={'Details. **bold**, *italic*, `code`, [link](url)\n- a list item'}
                  onCommit={(v) => set({ body: v })} />
      </Field>
      {note.display === 'shape' ? null : (
        <Row>
          <Field label="Icon">
            <SelectInput value={note.icon ?? ''} options={ICON_OPTIONS} onChange={(v) => set({ icon: v })} />
          </Field>
          <Field label="Number">
            <NumInput value={note.number} min={1} max={9999} placeholder="auto"
                      title="The marker’s number; empty numbers it automatically"
                      onCommit={(v) => set({ number: Math.round(v) })} />
          </Field>
          {note.anchor.type === 'node' || note.anchor.type === 'group' ? (
            <Field label="Pin corner">
              <SelectInput
                value={note.markerCorner ?? 'auto'}
                options={[
                  { value: 'auto', label: 'Auto' },
                  { value: 'tr', label: 'Top right' },
                  { value: 'tl', label: 'Top left' },
                  { value: 'br', label: 'Bottom right' },
                  { value: 'bl', label: 'Bottom left' },
                ]}
                onChange={(v) => set({ markerCorner: v as DNote['markerCorner'] })} />
            </Field>
          ) : null}
        </Row>
      )}
      <Row>
        <Button small kind="danger" onClick={() => useEditor.getState().removeNote(note.id)}>Delete note</Button>
      </Row>
    </div>
  );
}

function NoteRow({ note, n, doc, open, onToggle, showAnchor }: {
  note: DNote; n?: number; doc: Doc; open: boolean; onToggle: () => void; showAnchor?: boolean;
}): JSX.Element {
  const t = anchorTarget(doc, note);
  const about = t.type === 'page' ? 'Page' : t.type === 'orphan' ? 'Anchor missing' : anchorName(doc, note);
  const ink = noteInks(note.kind, chromeGround());
  return (
    <li className={'note-row' + (open ? ' open' : '')} data-note-row={note.id}>
      <div className="note-row-h">
        <button type="button" className="note-row-main" title="Show it on the canvas"
                onClick={() => { jumpToNote(note.id); if (!open) onToggle(); }}>
          <NoteChip kind={note.kind} n={note.display === 'shape' ? undefined : n} />
          <span className="note-row-txt">
            <span className="note-row-t">{note.title || firstLine(note.body) || NOTE_KIND_LABEL[note.kind]}</span>
            <span className="note-row-m">
              <span className="note-row-k" style={{ color: ink.tag }}>{NOTE_KIND_TAG[note.kind]}</span>
              {note.badge ? <span className="note-row-b">{note.badge}</span> : null}
              {showAnchor ? <span className="note-row-a">{about}</span> : null}
            </span>
            {note.title && firstLine(note.body) ? <span className="note-row-d">{firstLine(note.body)}</span> : null}
          </span>
        </button>
        <IconButton icon={open ? 'chevronUp' : 'chevronDown'} title={open ? 'Close the editor' : 'Edit this note'} onClick={onToggle} />
      </div>
      {open ? <NoteEditor note={note} /> : null}
    </li>
  );
}

/** The Inspector's section: the notes on one anchor (or on the page). */
export function NotesSection({ anchor }: { anchor: NoteAnchor }): JSX.Element {
  const doc = useEditor((s) => s.doc);
  const focus = useNotesUI((s) => s.focusId);
  const setFocus = useNotesUI((s) => s.setFocus);
  const nums = noteNumbers(doc);
  const list = (doc.notes ?? []).filter((x) =>
    anchor.type === 'page' ? x.anchor.type === 'page' : x.anchor.id === anchor.id);
  const what = anchor.type === 'page' ? 'page' : anchor.type === 'edge' ? 'connector' : anchor.type === 'group' ? 'frame' : 'shape';
  return (
    <Section title={`Notes${list.length ? ` (${list.length})` : ''}`} defaultOpen={list.length > 0}
             right={<IconButton icon="plus" title={`Add a note to this ${what}`} onClick={() => { addNoteAndEdit(anchor); }} />}>
      {list.length ? (
        <ul className="note-list" data-notes-section={anchor.id ?? 'page'}>
          {list.map((x) => (
            <NoteRow key={x.id} note={x} n={nums.get(x.id)} doc={doc} open={focus === x.id}
                     onToggle={() => setFocus(focus === x.id ? null : x.id)} />
          ))}
        </ul>
      ) : (
        <Empty>No notes on this {what}. A note carries a kind, a title, a badge and detailed text — drawn as a numbered marker and an entry in the side-notes panel.</Empty>
      )}
      <Row>
        <Button small onClick={() => addNoteAndEdit(anchor)}>Add note</Button>
      </Row>
    </Section>
  );
}

const BADGE_SWATCHES = ['#0F4C81', '#16A34A', '#D97706', '#DC2626', '#7C3AED', '#0891B2', '#334155'];
const BADGE_PRESETS = ['1', '2', '3', 'NEW', 'API', 'PROD'];

/** Add a standalone badge chip to the selected node(s) without creating a note. */
export function addBadgeOnly(defaultText = '1'): boolean {
  const st = useEditor.getState();
  const nodeIds = st.sel.nodes.filter((id) => !!st.doc.nodes[id]);
  if (!nodeIds.length) {
    useUI.getState().notify('Select a shape or icon first to add a badge');
    return false;
  }
  st.mutate('Add badge', (d) => {
    for (const id of nodeIds) {
      const n = d.nodes[id];
      if (n && !n.badge) n.badge = defaultText;
    }
  });
  return true;
}

/** Standalone badge configuration for selected node(s) (no note required). */
export function NodeBadgeSection(): JSX.Element | null {
  const selNodes = useEditor((s) => s.sel.nodes);
  const doc = useEditor((s) => s.doc);
  const nodes = selNodes.map((id) => doc.nodes[id]).filter(Boolean);
  if (!nodes.length) return null;
  const first = nodes[0];
  const bs = first.badgeStyle ?? {};
  const badgeVal = first.badge ?? '';
  const hasBadge = nodes.some((n) => !!n.badge?.trim());

  const updateBadgeText = (v: string) => {
    useEditor.getState().mutate('Badge text', (d) => {
      for (const n of nodes) {
        const target = d.nodes[n.id];
        if (!target) continue;
        if (v) target.badge = v;
        else { delete target.badge; delete target.badgeStyle; }
      }
    });
  };

  const updateBadgeStyle = (patch: Partial<BadgeStyle>) => {
    useEditor.getState().mutate('Badge style', (d) => {
      for (const n of nodes) {
        const target = d.nodes[n.id];
        if (!target) continue;
        if (!target.badge) target.badge = '1';
        const next: BadgeStyle = { ...(target.badgeStyle ?? {}), ...patch };
        if (next.shape === 'auto') delete next.shape;
        if (next.scale === 1) delete next.scale;
        target.badgeStyle = Object.keys(next).length ? next : undefined;
      }
    });
  };

  return (
    <Section title={nodes.length > 1 ? `Badge (${nodes.length} selected)` : 'Node badge (badge only)'}>
      <Field label="Text" wide>
        <TextInput value={badgeVal} placeholder="e.g. 1, NEW, API" onCommit={updateBadgeText} />
      </Field>
      <Row wrap>
        {BADGE_PRESETS.map((p) => (
          <Button key={p} small onClick={() => updateBadgeText(p)} title={`Set badge to "${p}"`}>{p}</Button>
        ))}
        {hasBadge ? (
          <Button small onClick={() => updateBadgeText('')} title="Remove badge">Clear</Button>
        ) : null}
      </Row>
      {hasBadge ? (
        <>
          <Field label="Position" wide>
            <SelectInput
              value={bs.position ?? 'top-left'}
              options={[
                { value: 'top-left', label: 'Top left' },
                { value: 'top-right', label: 'Top right' },
                { value: 'bottom-left', label: 'Bottom left' },
                { value: 'bottom-right', label: 'Bottom right' },
              ]}
              onChange={(v) => updateBadgeStyle({ position: v as BadgePosition })}
            />
          </Field>
          <Field label="Shape" wide>
            <SelectInput
              value={bs.shape ?? 'auto'}
              options={[
                { value: 'auto', label: 'Auto (circle ≤2 chars, else pill)' },
                { value: 'circle', label: 'Circle' },
                { value: 'pill', label: 'Pill' },
              ]}
              onChange={(v) => updateBadgeStyle({ shape: v as BadgeShape })}
            />
          </Field>
          <Field label="Colour" wide>
            <Row wrap>
              {BADGE_SWATCHES.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  title={hex}
                  onClick={() => updateBadgeStyle({ color: hex })}
                  style={{
                    width: 18, height: 18, borderRadius: 9, border: (bs.color ?? '#0F4C81') === hex ? '2px solid var(--c-accent, #5EDCF5)' : '1px solid var(--c-line)',
                    background: hex, cursor: 'pointer', padding: 0,
                  }}
                />
              ))}
              <input
                type="color"
                aria-label="Custom badge colour"
                value={bs.color ?? '#0F4C81'}
                onChange={(e) => updateBadgeStyle({ color: e.target.value })}
                style={{ width: 24, height: 20, padding: 0, border: 'none', background: 'transparent', cursor: 'pointer' }}
              />
            </Row>
          </Field>
          <Field label="Text ink" wide>
            <SelectInput
              value={bs.textColor ?? '#ffffff'}
              options={[
                { value: '#ffffff', label: 'White (#FFFFFF)' },
                { value: '#0F172A', label: 'Dark slate (#0F172A)' },
              ]}
              onChange={(v) => updateBadgeStyle({ textColor: v })}
            />
          </Field>
          <Field label="Scale" wide>
            <NumInput
              value={bs.scale ?? 1}
              min={0.7}
              max={1.6}
              step={0.1}
              onCommit={(v) => updateBadgeStyle({ scale: v })}
            />
          </Field>
        </>
      ) : null}
    </Section>
  );
}

/** The right-rail panel: every note on the page. */
export default function NotesPanel(): JSX.Element {
  const doc = useEditor((s) => s.doc);
  const focus = useNotesUI((s) => s.focusId);
  const setFocus = useNotesUI((s) => s.setFocus);
  const filter = useNotesUI((s) => s.filter);
  const setFilter = useNotesUI((s) => s.setFilter);
  const nums = noteNumbers(doc);
  const all = [...(doc.notes ?? [])].sort((a, b) => (nums.get(a.id) ?? 1e9) - (nums.get(b.id) ?? 1e9));
  const list = filter ? all.filter((x) => x.kind === filter) : all;
  const kinds = NOTE_KINDS.filter((k) => all.some((x) => x.kind === k));
  const panelOn = doc.notesPanel?.hidden !== true;
  return (
    <div className="panel-scroll" data-panel="notes">
      <Section title={all.length ? `Notes and badges (${all.length})` : 'Notes and badges'}>
          <Row wrap>
            <Button small kind="primary" onClick={() => addNoteAndEdit()}
                    title="On the selected shape or connector, else on the page">Add note</Button>
            <Button small onClick={() => addBadgeOnly()}
                    title="Add a badge chip to the selected node without creating a note">Add badge</Button>
            <Button small disabled={all.length < 2} onClick={() => useEditor.getState().renumberNotes()}
                    title="Number the markers top to bottom, left to right">Renumber in reading order</Button>
          </Row>
          {kinds.length > 1 ? (
            <Field label="Show" wide>
              <SelectInput value={filter ?? ''} onChange={(v) => setFilter((v || null) as NoteKind | null)}
                           options={[{ value: '', label: 'Every kind' }, ...kinds.map((k) => ({ value: k, label: NOTE_KIND_LABEL[k] }))]} />
            </Field>
          ) : null}
          <Field label="Placement" wide>
            <SelectInput
              value={panelOn ? (doc.notesPanel?.side ?? 'auto') : 'hidden'}
              options={[
                { value: 'auto', label: 'Auto (best clear margin)' },
                { value: 'right', label: 'Right of diagram' },
                { value: 'left', label: 'Left of diagram' },
                { value: 'top', label: 'Above diagram' },
                { value: 'bottom', label: 'Under diagram' },
                ...(doc.notesPanel?.side === 'custom' ? [{ value: 'custom', label: 'Custom (dragged on canvas)' }] : []),
                { value: 'hidden', label: 'Markers only' },
              ]}
              onChange={(v) => useEditor.getState().mutate('Notes panel', (d) => {
                const o = { ...(d.notesPanel ?? {}) };
                if (v === 'hidden') o.hidden = true;
                else {
                  delete o.hidden;
                  o.side = v as NonNullable<Doc['notesPanel']>['side'];
                  if (v !== 'custom') { delete o.x; delete o.y; }
                }
                if (o.side === 'auto') delete o.side;
                d.notesPanel = Object.keys(o).length ? o : undefined;
              })} />
          </Field>
          {panelOn && doc.notesPanel?.side !== 'custom' ? (
            <Field label="Align" wide>
              <SelectInput
                value={doc.notesPanel?.align ?? 'start'}
                options={[
                  { value: 'start', label: 'Start (top / left edge)' },
                  { value: 'center', label: 'Centered' },
                  { value: 'end', label: 'End (bottom / right edge)' },
                ]}
                onChange={(v) => useEditor.getState().mutate('Notes alignment', (d) => {
                  const o = { ...(d.notesPanel ?? {}) };
                  if (v === 'start') delete o.align; else o.align = v as 'center' | 'end';
                  d.notesPanel = Object.keys(o).length ? o : undefined;
                })} />
            </Field>
          ) : null}
          {panelOn && doc.notesPanel?.side === 'custom' ? (
            <Row>
              <Button small onClick={() => useEditor.getState().mutate('Reset notes panel', (d) => {
                const o = { ...(d.notesPanel ?? {}) };
                delete o.side; delete o.x; delete o.y;
                d.notesPanel = Object.keys(o).length ? o : undefined;
              })}>Snap to best spot</Button>
            </Row>
          ) : null}
          <Field label="Leader lines" wide>
            <SelectInput
              value={doc.notesPanel?.leaders ?? 'auto'}
              options={[
                { value: 'auto', label: 'Where they stay clear' },
                { value: 'all', label: 'Every note' },
                { value: 'none', label: 'None' },
              ]}
              onChange={(v) => useEditor.getState().mutate('Leader lines', (d) => {
                const o = { ...(d.notesPanel ?? {}) };
                if (v === 'auto') delete o.leaders; else o.leaders = v as 'all' | 'none';
                d.notesPanel = Object.keys(o).length ? o : undefined;
              })} />
          </Field>
        </Section>
        <NodeBadgeSection />
        {list.length ? (
          <ul className="note-list" data-notes-panel="">
            {list.map((x) => (
              <NoteRow key={x.id} note={x} n={nums.get(x.id)} doc={doc} open={focus === x.id} showAnchor
                       onToggle={() => setFocus(focus === x.id ? null : x.id)} />
            ))}
          </ul>
        ) : (
          <Empty>
            {all.length ? 'No notes of this kind.' : 'No notes yet. Select a shape or a connector and add one — or right-click it, More → Add note.'}
          </Empty>
        )}
    </div>
  );
}

/** Scoped styles for the notes editor (injected once by the feature). */
export const NOTES_CSS =
  '.dg-notes{pointer-events:none}.dg-notes [data-note],.dg-notes [data-notes-panel-drag]{pointer-events:auto}' +
  '.note-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px}' +
  '.note-row{border:1px solid var(--c-line-soft,rgba(127,127,127,.25));border-radius:10px;padding:6px 8px;background:color-mix(in srgb,var(--c-panel-2) 55%,transparent)}' +
  '.note-row.open{border-color:var(--c-accent-line,var(--c-accent))}' +
  '.note-row-h{display:flex;align-items:flex-start;gap:4px}' +
  '.note-row-main{flex:1;min-width:0;display:flex;gap:8px;align-items:flex-start;background:none;border:0;padding:2px 0;color:inherit;text-align:left;cursor:pointer;font:inherit}' +
  '.note-chip{flex:none;display:inline-flex;align-items:center;justify-content:center;min-width:18px;height:18px;padding:0 4px;box-sizing:border-box;border-radius:9px;font-size:10px;font-weight:600;margin-top:1px}' +
  '.note-row-txt{display:flex;flex-direction:column;min-width:0;gap:1px}' +
  '.note-row-t{font-weight:600;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
  '.note-row-m{display:flex;gap:6px;align-items:center;font-size:10px;flex-wrap:wrap}' +
  '.note-row-k{font-weight:600;letter-spacing:.5px;text-transform:uppercase}' +
  '.note-row-b{border-radius:8px;padding:0 6px;background:rgba(127,127,127,.18);font-weight:600}' +
  '.note-row-a{opacity:.75;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
  '.note-row-d{font-size:11px;opacity:.8;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
  '.note-edit{padding:6px 0 2px;display:flex;flex-direction:column;gap:4px}';
