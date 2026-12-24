// NOTES-BADGES-2 — the editor side of notes and badges: store actions, notes
// following their anchors through delete / undo, legacy notes migrated on
// load, the page growing to hold the notes panel, and the context menu and
// inspector reaching them.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { useEditor, emptyDoc } from '../src/engine/store.ts';
import { ensureNotesRoom, notesRoomTarget } from '../src/notes/room.ts';
import { anchorForSelection, addNoteAndEdit, useNotesUI } from '../src/notes/notesUi.ts';
import { noteNumbers } from '../src/notes/model.ts';
import { buildContextMenu, MENU_ACTION_IDS } from '../src/ui/menuModel.ts';
import { setProp, setBadge, readData } from '../src/data/props.ts';

const st = () => useEditor.getState();

function docWith() {
  const d = emptyDoc('Notes');
  d.autoPage = undefined;
  d.width = 900; d.height = 500;
  d.nodes = {
    a: { id: 'a', kind: 'process', x: 100, y: 120, w: 160, h: 70, text: 'Orders API' },
    b: { id: 'b', kind: 'process', x: 420, y: 120, w: 160, h: 70, text: 'Orders DB' },
  };
  d.edges = { e1: { id: 'e1', from: { node: 'a' }, to: { node: 'b' }, routing: 'orthogonal', label: 'writes' } };
  d.order = ['a', 'b'];
  return d;
}

function fresh() {
  st().loadDoc(docWith());
  useNotesUI.getState().setFocus(null);
}

test('addNote / updateNote / removeNote are undoable store edits', () => {
  fresh();
  const id = st().addNote({ anchor: { type: 'node', id: 'a' }, kind: 'cost', title: 'Aurora', badge: '$1.2k/mo', body: 'db.r6g.large × 2' });
  assert.ok(id);
  assert.equal(st().doc.notes.length, 1);
  assert.equal(st().past.at(-1).label, 'Add note');
  st().updateNote(id, { kind: 'sla', badge: '' });
  const n = st().doc.notes[0];
  assert.equal(n.kind, 'sla');
  assert.equal(n.badge, undefined, "'' removes a field");
  st().removeNote(id);
  assert.equal(st().doc.notes, undefined);
  st().undo();
  assert.equal(st().doc.notes.length, 1);
  st().undo();
  assert.equal(st().doc.notes[0].kind, 'cost');
});

test('deleting a shape takes its notes with it; one undo brings both back', () => {
  fresh();
  st().addNote({ anchor: { type: 'node', id: 'a' }, title: 'On a' });
  st().addNote({ anchor: { type: 'edge', id: 'e1' }, title: 'On the connector' });
  st().addNote({ anchor: { type: 'page' }, title: 'On the page' });
  st().select({ nodes: ['a'], edges: [] });
  st().deleteSelection();
  // the node and its connector are gone, and so are their notes; the page note stays
  assert.deepEqual(st().doc.notes.map((x) => x.title), ['On the page']);
  st().undo();
  assert.ok(st().doc.nodes.a);
  assert.deepEqual(st().doc.notes.map((x) => x.title), ['On a', 'On the connector', 'On the page']);
});

test('renumberNotes numbers markers in reading order', () => {
  fresh();
  st().addNote({ anchor: { type: 'node', id: 'b' }, title: 'right' });
  st().addNote({ anchor: { type: 'node', id: 'a' }, title: 'left' });
  st().renumberNotes();
  const byTitle = Object.fromEntries(st().doc.notes.map((x) => [x.title, x.number]));
  assert.deepEqual(byTitle, { left: 1, right: 2 });
  const nums = noteNumbers(st().doc);
  assert.equal(nums.get(st().doc.notes.find((x) => x.title === 'left').id), 1);
});

test('a shape-data note (the earlier model) becomes a note on load', () => {
  const d = docWith();
  let data = setProp(readData(d.nodes.a), 'Note', 'string', 'PCI scope: card data never stored');
  data = setBadge(setProp(data, 'Note #', 'string', '3'), 'Note #');
  d.nodes.a.meta = { data };
  d.nodes.a.badge = '3';
  st().loadDoc(d);
  const notes = st().doc.notes;
  assert.equal(notes.length, 1);
  assert.equal(notes[0].body, 'PCI scope: card data never stored');
  assert.equal(notes[0].number, 3);
  assert.deepEqual(notes[0].anchor, { type: 'node', id: 'a' });
  assert.equal(st().doc.nodes.a.badge, undefined, 'the chip the marker replaces is gone');
  assert.equal(st().doc.nodes.a.meta, undefined, 'no empty shape data left behind');
});

test('the page grows to hold the notes panel, and only grows', () => {
  const d = docWith();
  d.notes = [{ id: 'n1', anchor: { type: 'node', id: 'b' }, kind: 'info', title: 'Long note', body: 'x '.repeat(300) }];
  const t = notesRoomTarget(d);
  assert.ok(t, 'a 900 px page cannot hold the panel beside a 580 px drawing');
  assert.ok(ensureNotesRoom(d));
  assert.ok(d.width > 900 || d.height > 500);
  assert.equal(ensureNotesRoom(d), false, 'idempotent');
  // through the store: adding a note grows the page in the same undo entry
  fresh();
  const w0 = st().doc.width, h0 = st().doc.height;
  st().addNote({ anchor: { type: 'node', id: 'b' }, title: 'Long note', body: 'y '.repeat(300) });
  assert.ok(st().doc.width > w0 || st().doc.height > h0);
  st().undo();
  assert.equal(st().doc.width, w0);
  assert.equal(st().doc.height, h0);
});

test('a new note goes on the one selected shape or connector, else on the page', () => {
  fresh();
  assert.deepEqual(anchorForSelection({ nodes: ['a'], edges: [] }), { type: 'node', id: 'a' });
  assert.deepEqual(anchorForSelection({ nodes: [], edges: ['e1'] }), { type: 'edge', id: 'e1' });
  assert.deepEqual(anchorForSelection({ nodes: ['a', 'b'], edges: [] }), { type: 'page' });
  st().select({ nodes: ['a'], edges: [] });
  const id = addNoteAndEdit();
  assert.equal(st().doc.notes.find((x) => x.id === id).anchor.id, 'a');
  assert.equal(useNotesUI.getState().focusId, id, 'the new note is open for editing');
});

// ───────────────────────────────────────────── reachability
const ctxFor = (extra) => ({
  doc: st().doc, sel: { nodes: [], edges: [] }, source: 'canvas', at: { x: 10, y: 10 },
  mod: 'Ctrl', commands: [], hasClipboard: false, canUndo: false, canRedo: false,
  hasStyleClip: false, namedStyles: [], layers: st().doc.layers, pages: [], activePageId: 'p',
  snap: true, showGrid: true, darkCanvas: false, recentFills: [], recentStrokes: [],
  ...extra,
});
const flat = (entries) => entries.flatMap((e) => (e.kind === 'submenu' ? [e, ...flat(e.entries)] : [e]));
const items = (m) => flat(m.sections.flatMap((s) => s.entries));

test('the context menu offers "Add note…" and "Show notes" on a shape, a connector and the canvas', () => {
  fresh();
  assert.ok(MENU_ACTION_IDS.includes('addNote') && MENU_ACTION_IDS.includes('showNotes'));
  for (const extra of [
    { source: 'node', focusId: 'a', sel: { nodes: ['a'], edges: [] } },
    { source: 'edge', focusId: 'e1', sel: { nodes: [], edges: ['e1'] } },
    {},
  ]) {
    let m;
    try { m = buildContextMenu(ctxFor(extra)); } catch (err) { assert.fail(`menu ${extra.source ?? 'canvas'}: ${err.message}`); }
    const all = items(m);
    const add = all.find((e) => e.id === 'add-note');
    assert.ok(add, `${extra.source ?? 'canvas'}: Add note…`);
    assert.equal(add.disabled, false);
    assert.ok(all.some((e) => e.id === 'show-notes'), `${extra.source ?? 'canvas'}: Show notes`);
  }
});

test('the inspector has a Notes section and the canvas draws the notes layer', () => {
  const insp = readFileSync(new URL('../src/ui/Inspector.tsx', import.meta.url), 'utf8');
  assert.match(insp, /<SelectionNotes /);
  const canvas = readFileSync(new URL('../src/canvas/Canvas.tsx', import.meta.url), 'utf8');
  assert.match(canvas, /<NotesLayer doc=\{doc\} geometry=\{geometry\} \/>/);
  const feat = readFileSync(new URL('../src/data/features.ts', import.meta.url), 'utf8');
  assert.match(feat, /notes\/feature\.ts/);
});
