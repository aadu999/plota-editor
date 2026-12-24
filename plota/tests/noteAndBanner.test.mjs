/**
 * The page's note sits below the drawing, never over it, and a drawing that
 * arrives under the banner (a template built without one, a first paste) is
 * moved below it. Reported: "imported, pasted or code diagrams go beyond the
 * kicker; added notes overlap the diagram".
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { clearOfBanner, ensureNoteRoom, noteRoom } from '../src/io/pageFit.ts';

const box = (id, x, y) => ({ id, kind: 'process', x, y, w: 120, h: 60, text: id });
const page = (nodes, extra = {}) => ({ id: 'p', title: 't', width: 800, height: 400, banner: true, nodes: Object.fromEntries(nodes.map((n) => [n.id, n])), edges: {}, order: nodes.map((n) => n.id), ...extra });

test('a note grows the page so it sits below the drawing', () => {
  const d = page([box('a', 40, 140), box('b', 40, 300)], { note: 'Source: field data, 2026' });
  assert.ok(ensureNoteRoom(d));
  assert.ok(d.height >= 360 + 40 + noteRoom(d), `${d.height}`);
  assert.equal(ensureNoteRoom(d), false, 'a second call changes nothing');
});

test('a longer note takes more room', () => {
  assert.ok(noteRoom({ note: 'x'.repeat(400), width: 800 }) > noteRoom({ note: 'short', width: 800 }));
  assert.equal(noteRoom({ width: 800 }), 0);
});

test('a drawing under the banner is moved below it; one already clear stays', () => {
  const d = page([box('a', 40, 90)]);
  clearOfBanner(d, 92);
  assert.ok(d.nodes.a.y >= 92 + 16, `${d.nodes.a.y}`);
  const e = page([box('a', 40, 140)]);
  clearOfBanner(e, 92);
  assert.equal(e.nodes.a.y, 140);
  const f = page([box('a', 40, 20)], { banner: false });
  clearOfBanner(f, 92);
  assert.equal(f.nodes.a.y, 20);
});

test('branding that turns the banner on moves a drawing out from under it', async () => {
  const { produce } = await import('immer');
  const { applyBrandingDraft } = await import('../src/branding/apply.ts');
  const { DEFAULT_BRANDING, normalizeProfile } = await import('../src/branding/model.ts');
  const d = page([box('a', 40, 48), box('b', 240, 48)], { banner: undefined });
  const out = produce(d, (x) => { applyBrandingDraft(x, normalizeProfile({ ...DEFAULT_BRANDING, enabled: true, showBanner: true })); });
  assert.equal(out.banner, true, 'branding did not turn the banner on');
  assert.ok(out.nodes.a.y >= 92 + 16, `${out.nodes.a.y}`);
});
