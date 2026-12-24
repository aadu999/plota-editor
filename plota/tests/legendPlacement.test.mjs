/**
 * Legend placement: the panel must never be drawn on the diagram.
 *
 * The defect these lock down is concrete: with the panel pinned at a fixed
 * (34, 640), four of the nine bundled templates drew it on top of their own
 * shapes — on the Kubernetes one it covered the Vault card — and two more hung
 * it off the bottom of the page. Placement is now a pure function of content
 * bounds, page, legend size and obstacles, so all of that is assertable here
 * with no canvas in sight, and the last test walks the whole gallery.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { produce } from 'immer';
import { placeLegend, boundsOf, LEGEND_MARGIN, LEGEND_GAP } from '../src/legend/place.ts';
import { syncLegendDraft, chromeBands } from '../src/legend/sync.ts';
import { LEGEND_BOX_ID, LEGEND_ROLE } from '../src/legend/derive.ts';
import { docToSvg } from '../src/io/exportSvg.ts';
import { TEMPLATES } from '../src/dsl/templates.ts';
import { codeToDoc } from '../src/dsl/index.ts';
import { THEME } from '../src/engine/theme.ts';
import { DEFAULT_EXPORT } from '../src/engine/types.ts';

const R = (x, y, w, h) => ({ x, y, w, h });
const size = { w: 150, h: 120 };
const page = { w: 1000, h: 800 };
const hits = (a, b) =>
  a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
const boxOf = (p) => ({ x: p.x, y: p.y, w: size.w, h: size.h });

test('with room underneath, the legend goes under the content on its left edge', () => {
  const content = R(100, 80, 600, 300);
  const p = placeLegend({ content, page, size, obstacles: [content] });
  assert.equal(p.spot, 'below');
  assert.equal(p.x, content.x);
  assert.ok(p.y >= content.y + content.h + LEGEND_GAP, 'it is below the content, with a gap');
  assert.equal(p.overflow, false);
});

test('a full-height diagram pushes the legend beside it, not on top of it', () => {
  const content = R(60, 40, 500, 740);
  const p = placeLegend({ content, page, size, obstacles: [content] });
  assert.equal(p.spot, 'right');
  assert.ok(!hits(boxOf(p), content), 'the panel covers the diagram');
  assert.ok(p.x + size.w <= page.w - LEGEND_MARGIN, 'it hangs off the right edge');
});

test('it never covers a shape, whichever way the content is shaped', () => {
  for (const content of [R(40, 40, 900, 700), R(400, 300, 200, 200), R(24, 24, 952, 300)]) {
    const p = placeLegend({ content, page, size, obstacles: [content] });
    assert.ok(!hits(boxOf(p), content), `covered the content at ${JSON.stringify(p)}`);
  }
});

test('it dodges individual shapes, not just the bounding box', () => {
  // a ring of shapes with a hole in the middle: the only clear slot is the hole
  const shapes = [R(24, 24, 952, 300), R(24, 500, 952, 276), R(24, 324, 300, 176), R(700, 324, 276, 176)];
  const p = placeLegend({ content: boundsOf(shapes), page, size, obstacles: shapes });
  for (const s of shapes) assert.ok(!hits(boxOf(p), s), `sat on ${JSON.stringify(s)}`);
  assert.ok(p.x >= LEGEND_MARGIN && p.x + size.w <= page.w - LEGEND_MARGIN, 'left the page');
  assert.equal(p.overflow, false);
});

test('the title banner and the footer note are obstacles like any other', () => {
  const banner = R(0, 0, page.w, 92);
  const footer = R(0, page.h - 56, page.w, 56);
  const content = R(40, 120, 300, 200);
  const p = placeLegend({ content, page, size, obstacles: [content, banner, footer] });
  assert.ok(!hits(boxOf(p), banner), 'the legend is over the banner');
  assert.ok(!hits(boxOf(p), footer), 'the legend is over the footnote');
});

test('a page with no clear space says so instead of pretending', () => {
  const content = R(24, 24, 952, 752);
  const p = placeLegend({ content, page, size, obstacles: [content] });
  assert.equal(p.overflow, true);
  assert.equal(p.spot, 'overflow');
  assert.ok(p.y >= content.y + content.h, 'the overflow spot is below everything, not on it');
});

test('a spot the user chose is kept while it stays legal, and dropped when it stops being', () => {
  const content = R(400, 400, 300, 200);
  const kept = placeLegend({ content, page, size, obstacles: [content], current: { x: 60, y: 60 } });
  assert.deepEqual([kept.x, kept.y, kept.spot], [60, 60, 'kept']);

  // the diagram grows under the panel: it has to move out of the way
  const grown = R(40, 40, 700, 500);
  const moved = placeLegend({ content: grown, page, size, obstacles: [grown], current: { x: 60, y: 60 } });
  assert.notEqual(moved.spot, 'kept');
  assert.ok(!hits(boxOf(moved), grown), 'the panel stayed under the enlarged diagram');
});

test('placement is pure: the same input gives the same answer', () => {
  const args = { content: R(100, 100, 400, 300), page, size, obstacles: [R(100, 100, 400, 300)] };
  assert.deepEqual(placeLegend(args), placeLegend(args));
});

test('an empty page puts the legend in a corner, inside the margins', () => {
  const p = placeLegend({ content: null, page, size });
  assert.equal(p.spot, 'corner');
  assert.ok(p.x >= LEGEND_MARGIN && p.y >= LEGEND_MARGIN);
  assert.ok(p.x + size.w <= page.w - LEGEND_MARGIN && p.y + size.h <= page.h - LEGEND_MARGIN);
});

test('chromeBands reserves the banner and the footnote only when they are drawn', () => {
  const base = { width: 1000, height: 800, nodes: {}, edges: {}, order: [] };
  assert.deepEqual(chromeBands(base), []);
  assert.equal(chromeBands({ ...base, banner: true }).length, 1);
  const withNote = chromeBands({ ...base, note: 'Source: the runbook.' });
  assert.equal(withNote.length, 1);
  assert.ok(withNote[0].y + withNote[0].h === 800, 'the footnote band ends at the page edge');
});

// ─────────────────────────────────────────── the whole gallery, end to end

const enable = (doc) => produce(doc, (d) => {
  d.meta = { ...(d.meta ?? {}), legendPanel: { enabled: true } };
  syncLegendDraft(d);
});

test('no bundled template draws its legend on a shape or off the page', () => {
  for (const t of TEMPLATES) {
    const doc = enable(codeToDoc(t.code).doc);
    const box = doc.nodes[LEGEND_BOX_ID];
    assert.ok(box, `${t.id}: no legend`);
    for (const n of Object.values(doc.nodes)) {
      if (n.meta?.[LEGEND_ROLE] !== undefined || n.hidden) continue;
      assert.ok(!hits(box, n), `${t.id}: the legend covers ${n.text ?? n.id}`);
    }
    assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.w <= doc.width && box.y + box.h <= doc.height,
      `${t.id}: the legend is off the page at ${box.x},${box.y}`);
  }
});

test('the legend settles: syncing twice does not move it again', () => {
  const doc = enable(codeToDoc(TEMPLATES.find((t) => t.id === 'k8s-cluster').code).doc);
  const first = { ...doc.nodes[LEGEND_BOX_ID] };
  const again = produce(doc, (d) => { syncLegendDraft(d); });
  assert.deepEqual({ ...again.nodes[LEGEND_BOX_ID] }, first);
});

test('a shape drawn under the live legend moves the legend, not the shape', () => {
  const doc = enable(codeToDoc(TEMPLATES.find((t) => t.id === 'ecommerce-erd').code).doc);
  const before = doc.nodes[LEGEND_BOX_ID];
  const intruder = {
    id: 'late', kind: 'process', layer: 'base', text: 'Late arrival',
    x: before.x, y: before.y, w: 200, h: 90,
  };
  const after = produce(doc, (d) => {
    d.nodes.late = intruder;
    d.order.push('late');
    syncLegendDraft(d);
  });
  assert.deepEqual({ x: after.nodes.late.x, y: after.nodes.late.y }, { x: intruder.x, y: intruder.y },
    'the drawing was moved to suit the legend');
  assert.ok(!hits(after.nodes[LEGEND_BOX_ID], after.nodes.late), 'the legend stayed on the new shape');
});

test('the rows follow the panel wherever it lands', () => {
  const doc = enable({
    id: 'd', version: 1, title: 'T', banner: false, width: 900, height: 700,
    nodes: { a: { id: 'a', kind: 'process', x: 40, y: 40, w: 180, h: 80, text: 'a', layer: 'base' } },
    edges: {}, order: ['a'],
    layers: [{ id: 'base', name: 'Base', visible: true, locked: false }],
    theme: THEME, exportOptions: { ...DEFAULT_EXPORT },
  });
  const box = doc.nodes[LEGEND_BOX_ID];
  const rows = Object.values(doc.nodes).filter((n) => n.meta?.[LEGEND_ROLE] === 'entry');
  assert.ok(rows.length > 0);
  for (const r of rows) {
    assert.ok(r.x >= box.x && r.x + r.w <= box.x + box.w, 'a row escaped the panel');
    assert.ok(r.y >= box.y && r.y + r.h <= box.y + box.h, 'a row escaped the panel');
  }
});

test('the placed panel exports where the canvas draws it: one geometry, two renderers', () => {
  const doc = enable(codeToDoc(TEMPLATES.find((t) => t.id === 'k8s-cluster').code).doc);
  const box = doc.nodes[LEGEND_BOX_ID];
  const svg = docToSvg(doc);
  const g = svg.slice(svg.indexOf(`data-node-id="${LEGEND_BOX_ID}"`));
  const path = /d="M([\d.-]+),([\d.-]+)/.exec(g);
  assert.ok(path, 'the legend panel was not exported');
  // the rounded rect starts on the top edge, one corner radius in from the left
  assert.equal(Math.round(Number(path[2])), box.y);
  assert.ok(Number(path[1]) >= box.x && Number(path[1]) <= box.x + box.w,
    `exported at x ${path[1]}, canvas has ${box.x}..${box.x + box.w}`);
});
