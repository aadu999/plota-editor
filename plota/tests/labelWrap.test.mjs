/**
 * Connector labels wrap as a reader expects (LABEL-WRAP-1).
 *
 * QUALITY-OPEN-2 found C4's "Visits · HTTPS" drawn on three lines, one word
 * each, the `·` alone in the middle, on a short connector; the same planner
 * left "Reads from and writes to ·" dangling over "JDBC". The rule
 * (`style/edgeLabelGeometry.ts`): a short label is one line unless every
 * one-line spot at its line is blocked; a wrap is two balanced lines broken
 * between words; a separator never stands alone and never ends a line.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { clearLabelPlan, labelSpotFor } from '../src/routing/labels.ts';
import {
  edgeLabelChip, edgeLabelWeight, labelOffsets, wrapEdgeLabel, isShortLabel,
} from '../src/style/edgeLabelGeometry.ts';
import docToSvg, { edgeGeometry } from '../src/io/exportSvg.ts';
import { TEMPLATES } from '../src/dsl/templates.ts';
import { codeToDoc } from '../src/dsl/index.ts';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { FIXTURES } from './corpus/fixtures.mjs';
import { FIXTURES as CONFORMANCE } from './conformanceFixtures.mjs';

const importMermaid = (src) => { const r = mermaidToDoc(src); return r.ok ? r.doc : null; };
const SEP = /^[·•∙|/\\\-–—:→←↔⇒+&]$/;

/** Every exported connector label's drawn lines, as the file has them. */
function exportedLabels(doc) {
  clearLabelPlan();
  const svg = docToSvg(doc);
  const out = new Map();
  for (const m of svg.matchAll(/data-edge-label="([^"]+)">(.*?)<\/g>/g)) {
    out.set(m[1], [...m[2].matchAll(/<tspan[^>]*>(.*?)<\/tspan>/g)].map((x) => x[1].replace(/&amp;/g, '&')));
  }
  return out;
}

/** The planned chip for every labelled edge — what the canvas draws. */
function plannedChips(doc) {
  clearLabelPlan();
  const edges = Object.values(doc.edges).filter((e) => !e.hidden);
  const fontOf = (e) => {
    const st = { ...(doc.theme.edge.default ?? {}), ...(doc.theme.edge[e.styleKey ?? 'default'] ?? {}), ...(e.style ?? {}) };
    return { fs: st.fontSize ?? 11.5, weight: edgeLabelWeight(st) };
  };
  const out = [];
  for (const e of edges) {
    if (!e.label) continue;
    const pts = edgeGeometry(e, doc.nodes, edges).points;
    if (pts.length < 2) continue;
    const spot = labelSpotFor(e, { edges, nodes: doc.nodes, points: (x) => edgeGeometry(x, doc.nodes, edges).points, metrics: fontOf });
    const { fs, weight } = fontOf(e);
    out.push({ e, spot, lines: edgeLabelChip(pts, spot.t, e.label, fs, weight, spot).lines });
  }
  return out;
}

// ───────────────────────────────────────────── the reported case
test('C4: "Visits · HTTPS" on its short connector is two lines, the separator kept with a word', () => {
  const doc = importMermaid(CONFORMANCE.c4Boundary.src);
  const labels = exportedLabels(doc);
  const visits = [...labels.values()].find((ls) => ls.join(' ').includes('Visits'));
  assert.ok(visits, 'the Visits label is drawn');
  assert.ok(visits.length <= 2, `"Visits · HTTPS" drawn on ${visits.length} lines: ${JSON.stringify(visits)}`);
  for (const l of visits) assert.ok(!SEP.test(l.trim()), `a line holds only a separator: ${JSON.stringify(visits)}`);
  const jdbc = [...labels.values()].find((ls) => ls.join(' ').includes('JDBC'));
  for (const l of jdbc) assert.ok(!SEP.test(l.trim().split(/\s+/).pop()), `a line ends with its separator: ${JSON.stringify(jdbc)}`);
});

// ───────────────────────────────────────────── the rule, unit by unit
test('a short label is one line on a short run unless the planner asks for the narrower wrap', () => {
  const pts = [{ x: 0, y: 0 }, { x: 100, y: 0 }];
  for (const text of ['Validates credentials', 'Visits · HTTPS', 'Reads and writes (SQL)']) {
    assert.ok(isShortLabel(text), text);
    assert.equal(edgeLabelChip(pts, 0.5, text, 11.5, 600).lines.length, 1, `${text} wrapped by its run's length`);
  }
});

test('the narrower wrap is exactly two lines and never a column of words', () => {
  const pts = [{ x: 0, y: 0 }, { x: 80, y: 0 }];
  for (const text of ['Visits · HTTPS', 'Sends e-mail using', 'Reads from and writes to · JDBC', 'max retries', 'a / b / c']) {
    const tier = labelOffsets(pts, text, 11.5, 600).find((t) => !t.lifted && t.offsets(0.5)[0].wrap);
    if (!tier) continue;
    const { lines } = edgeLabelChip(pts, 0.5, text, 11.5, 600, tier.offsets(0.5)[0]);
    assert.equal(lines.length, 2, `${text}: ${JSON.stringify(lines)}`);
    for (const l of lines) {
      const w = l.trim().split(/\s+/);
      assert.ok(!SEP.test(w[w.length - 1]) && !(w.length === 1 && SEP.test(w[0])), `${text}: ${JSON.stringify(lines)}`);
    }
  }
  const tier = labelOffsets(pts, 'Visits · HTTPS', 11.5, 600).find((t) => !t.lifted && t.offsets(0.5)[0].wrap);
  assert.deepEqual(edgeLabelChip(pts, 0.5, 'Visits · HTTPS', 11.5, 600, tier.offsets(0.5)[0]).lines, ['Visits', '· HTTPS']);
});

test('a wrap is balanced, between words, the separator starting the next line', () => {
  assert.deepEqual(wrapEdgeLabel('Reads from and writes to · JDBC', 130, 11.5, 600), ['Reads from and', 'writes to · JDBC']);
  for (const [text, w] of [['one two three four five six seven eight nine ten', 150], ['customer places order via web · HTTPS / JSON', 140]]) {
    const lines = wrapEdgeLabel(text, w, 11.5, 600);
    const lens = lines.map((l) => l.length);
    assert.ok(Math.max(...lens) - Math.min(...lens) <= 10, `${text}: ${JSON.stringify(lines)}`);
    assert.equal(lines.join(' '), text.split(/\s+/).join(' '));
  }
});

// ───────────────────────────────────────────── the measured class
test('no connector label in the review set wraps into a column, dangles a separator, or wraps short for its run', () => {
  const docs = [
    ...TEMPLATES.map((t) => [t.id, codeToDoc(t.code).doc]),
    ...FIXTURES.map((f) => [f.id, importMermaid(f.src)]),
    ...Object.entries(CONFORMANCE).filter(([, v]) => v.src).map(([k, v]) => ['cf:' + k, importMermaid(v.src)]),
  ].filter(([, d]) => d);
  const bad = [];
  let labels = 0;
  for (const [id, doc] of docs) {
    for (const { e, spot, lines } of plannedChips(doc)) {
      labels++;
      const text = e.label.trim();
      if (lines.length > 2 && text.length <= 48) bad.push(`${id} ${e.id}: ${lines.length} lines ${JSON.stringify(lines)}`);
      if (lines.some((l) => { const w = l.trim().split(/\s+/); return SEP.test(w[w.length - 1]); })) bad.push(`${id} ${e.id}: separator ends a line ${JSON.stringify(lines)}`);
      if (lines.length > 1 && isShortLabel(text) && !spot.wrap) bad.push(`${id} ${e.id}: short label wrapped by its run ${JSON.stringify(lines)}`);
      if (lines.length > 2 && lines.every((l) => l.trim().split(/\s+/).length === 1)) bad.push(`${id} ${e.id}: one word per line ${JSON.stringify(lines)}`);
    }
  }
  assert.ok(labels >= 200, `only ${labels} labels measured`);
  assert.deepEqual(bad, []);
});

// ───────────────────────────────────────────── room for the label (OPTIMIZER-PORTFOLIO-1)
test('a short label between facing shapes stays on one line: the layout leaves it the room', () => {
  const docs = [
    ...TEMPLATES.map((t) => [t.id, codeToDoc(t.code).doc]),
    ...FIXTURES.map((f) => [f.id, importMermaid(f.src)]),
    ...Object.entries(CONFORMANCE).filter(([, v]) => v.src).map(([k, v]) => ['cf:' + k, importMermaid(v.src)]),
  ].filter(([, d]) => d);
  const wrapped = [];
  for (const [id, doc] of docs) {
    for (const { e, lines } of plannedChips(doc)) {
      if (lines.length > 1 && isShortLabel(e.label.trim())) wrapped.push(`${id} ${e.id} ${JSON.stringify(lines)}`);
    }
  }
  // was 6 of 200 (QUALITY-6): DNS lookup, payment captured, proof of delivery, Visits · HTTPS,
  // Sends e-mail using — all between shapes a rank gap apart. The one left, ERD "paid by",
  // runs down between two other connectors 57 px either side: port spacing, not a gap.
  for (const known of ['Visits', 'Sends e-mail', 'DNS', 'payment', 'proof of']) {
    assert.ok(!wrapped.some((w) => w.includes(JSON.stringify(known).slice(1, -1))), `${known} wraps: ${wrapped.join('; ')}`);
  }
  assert.ok(wrapped.length <= 1, wrapped.join('\n'));
});

test('label room: a monotone shift opens the gap and keeps every shape in its frame and apart', async () => {
  const { withLabelRoom } = await import('../src/layout/labelRoom.ts');
  const boxes = new Map([
    ['F', { x: 0, y: 0, w: 500, h: 200 }],
    ['a', { x: 20, y: 40, w: 150, h: 60 }],
    ['b', { x: 250, y: 40, w: 150, h: 60 }],
    ['c', { x: 200, y: 130, w: 150, h: 50 }],
  ]);
  const out = withLabelRoom(boxes, [{ from: 'a', to: 'b', label: 'payment captured' }], (id) => id === 'F', { fontSize: 11, fontWeight: 500 });
  const a = out.get('a'), b = out.get('b'), F = out.get('F'), c = out.get('c');
  assert.ok(b.x - (a.x + a.w) > 80, 'the gap opened');
  for (const s of [a, b, c]) assert.ok(s.x >= F.x && s.x + s.w <= F.x + F.w, 'inside its frame');
  assert.equal(c.x, 200, 'a shape across the line stays');
  assert.equal(withLabelRoom(out, [{ from: 'a', to: 'b', label: 'payment captured' }], (id) => id === 'F', { fontSize: 11, fontWeight: 500 }), out, 'idempotent');
});
