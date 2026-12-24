// NOTES-BADGES-2: notes and badges as first-class document parts — the model,
// migration of the earlier shape-data notes, placement (markers on anchors, the
// side-notes panel in reserved room, leaders clear of shapes), colours at AA on
// every built-in theme, the exported SVG, and the review's two terms.
import assert from 'node:assert/strict';
import test from 'node:test';
import { docToSvg } from '../src/io/exportSvg.ts';
import { jsonToDoc, docToJson } from '../src/io/serialize.ts';
import { tidyDoc } from '../src/ai/fixtures.ts';
import {
  NOTE_KINDS, cleanNotes, noteKindOf, numberNotes, migrateLegacyNotes, effectiveNotes, addNote, updateNote,
  removeNote, pruneOrphanNotes, renumberNotes, notePlainText,
} from '../src/notes/model.ts';
import { layoutNotes, noteBoxes } from '../src/notes/layout.ts';
import { noteInks, panelInks } from '../src/notes/style.ts';
import { noteDefects, noteBoxesFromSvg } from '../src/notes/defects.ts';
import { contrast } from '../src/colour/space.ts';
import { BUILT_IN_THEMES } from '../src/style/themes.ts';
import { TECHNICAL_THEME } from '../src/engine/themeTechnical.ts';
import { reviewGeometry, reviewDefects } from '../src/layout/compiler/objective/review.ts';
import { scoreDiagram } from '../tools/review/score.mjs';

const legacy = (doc, id, text, num = '1') => {
  doc.nodes[id].badge = num;
  doc.nodes[id].meta = { data: { props: { Note: { type: 'string', value: text }, 'Note #': { type: 'string', value: num }, Owner: { type: 'string', value: 'Ops' } }, badge: 'Note #' } };
};
const rectsHit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

test('kinds: every kind and the usual synonyms', () => {
  assert.equal(NOTE_KINDS.length, 10);
  for (const k of NOTE_KINDS) assert.equal(noteKindOf(k), k);
  assert.equal(noteKindOf('latency'), 'sla');
  assert.equal(noteKindOf('ADR'), 'decision');
  assert.equal(noteKindOf('pricing'), 'cost');
  assert.equal(noteKindOf('whatever'), 'info');
});

test('cleanNotes keeps usable notes, drops empty or anchorless ones, de-duplicates ids', () => {
  const out = cleanNotes([
    { id: 'a', anchor: { type: 'node', id: 'x' }, kind: 'risk', title: 'T', body: 'line 1\nline 2', badge: '  $5  ' },
    { id: 'a', anchor: { type: 'page' }, body: 'page note' },
    { anchor: { type: 'node' }, body: 'no id → dropped' },
    { anchor: { type: 'page' } },
    'junk',
  ]);
  assert.equal(out.length, 2);
  assert.deepEqual(out[0], { id: 'a', anchor: { type: 'node', id: 'x' }, kind: 'risk', title: 'T', body: 'line 1\nline 2', badge: '$5' });
  assert.equal(out[1].id, 'a_2');
  assert.equal(out[1].kind, 'info');
});

test('numbering: explicit numbers kept, the rest take the lowest free numbers in order', () => {
  const ns = [{ id: 'a', number: 2 }, { id: 'b' }, { id: 'c', number: 2 }, { id: 'd' }].map((x) => ({ anchor: { type: 'page' }, kind: 'info', body: 'x', ...x }));
  assert.deepEqual(numberNotes(ns).map((x) => [x.note.id, x.n]), [['b', 1], ['a', 2], ['c', 3], ['d', 4]]);
});

test('legacy shape-data notes migrate on load: note kept, data and number chip removed, own data kept; idempotent', () => {
  const doc = structuredClone(tidyDoc());
  legacy(doc, 'b', 'Retries 3 times', '4');
  const r = jsonToDoc(JSON.stringify(doc));
  assert.ok(r.ok);
  const d = r.doc;
  assert.equal(d.notes.length, 1);
  assert.deepEqual(d.notes[0], { id: 'note_b', anchor: { type: 'node', id: 'b' }, kind: 'info', body: 'Retries 3 times', number: 4 });
  assert.equal(d.nodes.b.badge, undefined);
  assert.deepEqual(Object.keys(d.nodes.b.meta.data.props), ['Owner']);
  assert.ok(r.warnings.some((w) => /shape-data note/.test(w)));
  assert.equal(migrateLegacyNotes(d), 0);
  // round trip is stable
  const again = jsonToDoc(docToJson(d));
  assert.deepEqual(again.doc.notes, d.notes);
});

test('an unmigrated document still renders its legacy note once (effectiveNotes reads, never writes)', () => {
  const doc = structuredClone(tidyDoc());
  legacy(doc, 'b', 'Hover me');
  assert.equal(effectiveNotes(doc).length, 1);
  assert.equal(doc.notes, undefined);
  const svg = docToSvg(doc);
  assert.equal((svg.match(/class="pn-mark"/g) ?? []).length, 1);
});

test('edits: add, update (\'\' clears a field), remove, prune orphans, renumber in reading order', () => {
  const doc = structuredClone(tidyDoc());
  const a = addNote(doc, { anchor: { type: 'node', id: 'c' }, kind: 'cost', title: 'Bottom', badge: '$1' });
  const b = addNote(doc, { anchor: { type: 'node', id: 'a' }, kind: 'owner', body: 'Top' });
  assert.ok(a && b && a.id !== b.id);
  assert.equal(addNote(doc, { anchor: { type: 'page' } }), null);
  updateNote(doc, a.id, { badge: '', body: 'now with a body' });
  assert.equal(doc.notes[0].badge, undefined);
  assert.equal(doc.notes[0].body, 'now with a body');
  renumberNotes(doc);
  assert.equal(doc.notes.find((x) => x.id === b.id).number, 1);
  assert.equal(doc.notes.find((x) => x.id === a.id).number, 2);
  delete doc.nodes.c;
  assert.equal(pruneOrphanNotes(doc), 1);
  assert.ok(removeNote(doc, b.id));
  assert.equal(doc.notes, undefined);
  assert.equal(notePlainText({ title: 'T', body: '**bold** and [link](http://x)' }), 'T — bold and link (http://x)');
});

function noted() {
  const doc = structuredClone(tidyDoc());
  doc.notes = [
    { id: 'n1', anchor: { type: 'node', id: 'b' }, kind: 'security', title: 'Encrypts at rest', body: 'KMS key per tenant.\n- rotated yearly\n- **audited**', badge: 'PCI' },
    { id: 'n2', anchor: { type: 'node', id: 'b' }, kind: 'sla', body: 'p99 under 300 ms' },
    { id: 'n3', anchor: { type: 'page' }, kind: 'decision', title: 'Why one service', body: 'Fewer moving parts.' },
  ];
  return doc;
}

test('layout: markers on their anchor, panel outside every shape, page grown to hold it', () => {
  const doc = noted();
  const L = layoutNotes(doc);
  assert.equal(L.markers.length, 2);
  assert.equal(L.entries.length, 3);
  const b = doc.nodes.b;
  assert.ok(Math.abs(L.markers[0].cx - (b.x + b.w - 4)) < 0.01 && Math.abs(L.markers[0].cy - (b.y + 4)) < 0.01);
  assert.ok(L.markers[1].cx < L.markers[0].cx, 'a second note on a shape steps left');
  assert.ok(L.panel);
  for (const n of Object.values(doc.nodes)) assert.ok(!rectsHit(L.panel, n), `panel clear of ${n.id}`);
  const svg = docToSvg(doc);
  const vb = svg.match(/viewBox="([^"]+)"/)[1].split(' ').map(Number);
  assert.ok(vb[0] + vb[2] >= L.panel.x + L.panel.w, 'page holds the panel');
  assert.ok(vb[1] + vb[3] >= L.panel.y + L.panel.h);
  assert.match(svg, /class="pn-panel"/);
  assert.match(svg, />PCI</);
  // rich body: bold run and list bullet drawn; weights 500/600 embedded in a file export
  assert.match(svg, /font-weight:700">audited/);
  assert.match(svg, />•</);
  const file = docToSvg(doc, { embedFonts: true });
  assert.match(file, /font-weight:600;font-display/);
});

test('a wide drawing puts the panel under it, a tall one beside it; side can be forced', () => {
  const wide = noted();
  Object.values(wide.nodes).forEach((n, i) => { n.x = 100 + i * 400; n.y = 100; });
  assert.equal(layoutNotes(wide).side, 'bottom');
  assert.equal(layoutNotes(noted()).side, 'right');
  wide.notesPanel = { side: 'right' };
  assert.equal(layoutNotes(wide).side, 'right');
});

test('leaders: drawn only clear of shapes and connectors, and never with leaders: none', () => {
  const doc = noted();
  const L = layoutNotes(doc);
  for (const l of L.leaders) {
    for (const n of Object.values(doc.nodes)) {
      if (n.id === 'b') continue;
      for (let i = 1; i < l.pts.length; i++) {
        const a = l.pts[i - 1], c = l.pts[i];
        const seg = { x: Math.min(a.x, c.x), y: Math.min(a.y, c.y), w: Math.abs(a.x - c.x) || 0.01, h: Math.abs(a.y - c.y) || 0.01 };
        assert.ok(!rectsHit(seg, n), `leader ${l.noteId} clear of ${n.id}`);
      }
    }
  }
  doc.notesPanel = { leaders: 'none' };
  assert.equal(layoutNotes(doc).leaders.length, 0);
});

test('hidden panel: markers only', () => {
  const doc = noted();
  doc.notesPanel = { hidden: true };
  const L = layoutNotes(doc);
  assert.equal(L.panel, null);
  assert.equal(L.markers.length, 2);
});

test('a document without notes draws exactly as before (no notes layer)', () => {
  const svg = docToSvg(structuredClone(tidyDoc()));
  assert.doesNotMatch(svg, /data-part="notes"|pn-/);
});

test('colours: every kind reads at AA on every built-in theme and on a dark page', () => {
  const pages = [...new Set([...BUILT_IN_THEMES, TECHNICAL_THEME].map((t) => t.canvasBg)), '#0D141F', '#000000', '#FFFFFF'];
  for (const page of pages) {
    const P = panelInks(page);
    for (const ink of [P.title, P.body, P.muted, P.link]) assert.ok(contrast(ink, P.bg) >= 4.5, `panel ink ${ink} on ${P.bg}`);
    for (const k of NOTE_KINDS) {
      const c = noteInks(k, page);
      assert.ok(contrast(c.onFill, c.fill) >= 4.5, `${k} number on its marker (${page})`);
      assert.ok(contrast(c.tag, P.bg) >= 4.5, `${k} tag on the panel (${page})`);
      assert.ok(contrast(c.fill, page) >= 3, `${k} marker against the page (${page})`);
      assert.ok(contrast(c.leader, page) >= 3, `${k} leader against the page (${page})`);
    }
  }
});

test('the boxes the exporter writes are the boxes the layout placed', () => {
  const doc = noted();
  const L = layoutNotes(doc, {});
  const fromSvg = noteBoxesFromSvg(docToSvg(doc));
  assert.equal(fromSvg.boxes.length, noteBoxes(L).length);
  assert.equal(fromSvg.leaders.length, L.leaders.length);
});

test('review: N1 counts a note on a shape or label, N2 a note with no anchor; both scored', () => {
  const R = noteDefects({
    boxes: [
      { part: 'marker', rect: { x: 0, y: 0, w: 18, h: 18 }, noteId: 'a', anchorId: 'own' },
      { part: 'marker', rect: { x: 100, y: 100, w: 18, h: 18 }, noteId: 'b', anchorId: 'own' },
      { part: 'panel', rect: { x: 500, y: 0, w: 300, h: 300 } },
    ],
    leaders: [{ noteId: 'b', anchorId: 'own', pts: [{ x: 120, y: 110 }, { x: 499, y: 110 }] }],
    nodes: [{ id: 'own', rect: { x: -40, y: 5, w: 50, h: 40 }, frame: false }, { id: 'other', rect: { x: 105, y: 105, w: 60, h: 40 }, frame: false }],
    chips: [], texts: [], orphans: ['z'],
  });
  // marker b on "other", leader b through "other"; own shape not an overlap
  assert.equal(R.N1_note_overlap.length, 2);
  assert.equal(R.N2_note_orphaned.length, 1);
  const d = { edges: 0, defects: R };
  const s = scoreDiagram(d);
  assert.equal(s.parts.find((p) => p.key === 'N1_note_overlap').pts, 3);
  assert.equal(s.parts.find((p) => p.key === 'N2_note_orphaned').pts, 1);
});

test('review of a noted drawing: nothing overlaps; an orphaned note is flagged', () => {
  const doc = noted();
  const routes = Object.fromEntries(Object.values(doc.edges).map((e) => [e.id, []]));
  let R = reviewDefects(reviewGeometry(doc, routes), null);
  assert.equal(R.defects.N1_note_overlap, undefined, JSON.stringify(R.defects.N1_note_overlap));
  assert.equal(R.defects.N2_note_orphaned, undefined);
  doc.notes.push({ id: 'gone', anchor: { type: 'node', id: 'nope' }, kind: 'todo', body: 'orphan' });
  R = reviewDefects(reviewGeometry(doc, routes), null);
  assert.equal(R.defects.N2_note_orphaned.length, 1);
});

test('notes panel supports left, top, custom (x, y), alignment, and markerCorner', () => {
  const doc = noted();
  doc.notesPanel = { side: 'left', align: 'center' };
  const L = layoutNotes(doc);
  assert.equal(L.side, 'left');
  assert.ok(L.panel.x + L.panel.w < L.content.x);

  doc.notesPanel = { side: 'top', align: 'end' };
  const T = layoutNotes(doc);
  assert.equal(T.side, 'top');
  assert.ok(T.panel.y + T.panel.h < T.content.y);

  doc.notesPanel = { side: 'custom', x: 920, y: 140 };
  const C = layoutNotes(doc);
  assert.equal(C.side, 'custom');
  assert.equal(C.panel.x, 920);
  assert.equal(C.panel.y, 140);

  doc.notes[0].markerCorner = 'bl';
  const M = layoutNotes(doc);
  const a = doc.nodes[doc.notes[0].anchor.id];
  const m0 = M.markers.find((m) => m.noteId === doc.notes[0].id);
  assert.ok(m0.cx < a.x + a.w / 2 && m0.cy > a.y + a.h / 2);
});
