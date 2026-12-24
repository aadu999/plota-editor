// C4-PERSON: a C4 container diagram with a System_Boundary reviewed 10.4 —
// both of the Person's connectors ended 30+ px short of what is drawn (D3):
// a C4 Person is sized like a box (170 × 56) and the stick figure stretched
// into it (head 58 px across, wider than the box is tall, its limbs nowhere
// near the box's edges, where connectors attach). And the database's caption
// shrank to ~6 px inside a cylinder sized like a box.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FIXTURES } from './conformanceFixtures.mjs';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { reviewSummary } from '../src/layout/reviewSummary.ts';
import { labelGeometry } from '../src/style/labelGeometry.ts';
import { resolveNodeStyle } from '../src/engine/autosize.ts';
import { docToSvg } from '../src/io/exportSvg.ts';
import { THEME } from '../src/engine/theme.ts';
import { shapePath } from '../src/engine/shapes.ts';

const read = (src) => {
  const r = mermaidToDoc(src);
  assert.ok(r.ok, r.error);
  return r.doc;
};

test('the C4 boundary diagram: every connector reaches its shape', () => {
  const s = reviewSummary(read(FIXTURES.c4Boundary.src));
  assert.ok(!s.top.some((t) => t.key === 'D3_end_gap'), s.top.map((t) => `${t.key}:${t.count}`).join(', '));
  assert.ok(s.score < 3, `score ${s.score}`);
});

test('a C4 Person box is drawn as a card with a person mark, its words inside', () => {
  const doc = read(FIXTURES.c4Boundary.src);
  const p = Object.values(doc.nodes).find((n) => n.text === 'Customer');
  assert.equal(p.kind, 'person');
  // the outline is the box: it reaches the box's four edges
  const d = shapePath('person', { x: p.x, y: p.y, w: p.w, h: p.h });
  // absolute moves, lines and arc ends, and horizontal / vertical runs
  const pts = [...d.matchAll(/(?:[ML]|A[\d.]+,[\d.]+ [\d.]+ [01] [01])\s*(-?[\d.]+)[ ,](-?[\d.]+)/g)].map((m) => ({ x: +m[1], y: +m[2] }));
  const xs = [...pts.map((q) => q.x), ...[...d.matchAll(/H(-?[\d.]+)/g)].map((m) => +m[1])];
  const ys = [...pts.map((q) => q.y), ...[...d.matchAll(/V(-?[\d.]+)/g)].map((m) => +m[1])];
  assert.ok(Math.min(...xs) <= p.x + 12 && Math.max(...xs) >= p.x + p.w - 12, `outline spans the width: ${d.slice(0, 80)}`);
  assert.ok(Math.min(...ys) <= p.y + 1 && Math.max(...ys) >= p.y + p.h - 1, 'outline spans the height');
  assert.match(docToSvg(doc), /Customer/);
  const G = labelGeometry(p, resolveNodeStyle(THEME, p), {});
  assert.ok(G.titleY < p.y + p.h, 'the name is inside the box');
});

test('the C4 database caption keeps a readable size', () => {
  const doc = read(FIXTURES.c4Boundary.src);
  const db = Object.values(doc.nodes).find((n) => n.text === 'Database');
  const G = labelGeometry(db, resolveNodeStyle(THEME, db), {});
  assert.ok(G.titleSize >= 12, `title ${G.titleSize} px`);
});
