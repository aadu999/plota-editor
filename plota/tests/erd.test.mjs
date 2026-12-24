/**
 * ERD stencils: attribute parsing, row geometry, auto-sizing, the drawing the
 * canvas and the exporter share, and the crow's-foot markers.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ERD_SHAPES, attributeRows, entityDecor, erdBodyHidden, erdEntitySize, erdEntityStyle,
  formatAttribute, headerHeight, isErdEntityKind, parseAttribute, parseAttributes,
  toggleMarker, withAttribute,
} from '../src/stencils/erd.ts';
import { CARDINALITIES, cardinalityById, cardinalityOf, cardinalityPatch } from '../src/stencils/erdRelations.ts';
import { stencilDefaultStyle, stencilDropPatch } from '../src/stencils/catalog.ts';
import { indexDoc, clearNodeIndex } from '../src/stencils/nodeContext.ts';
import { stencilMarkerDef, stencilMarkersFor, isStencilHead } from '../src/stencils/arrowheads.ts';

const BODY = 'PK id: uuid\nemail: text\nname: text\nFK org_id: uuid\ncreated_at: timestamptz';

const docWith = (n) => ({ nodes: { [n.id]: n }, edges: {}, order: [n.id] });
const entity = (over = {}) => ({
  id: 'n1', kind: 'erdEntity', x: 100, y: 80, w: 240, h: 160,
  text: 'Customer', body: BODY, style: stencilDefaultStyle('erdEntity'), ...over,
});

// ───────────────────────────────────────────── parser

test('ERD attribute parser reads key markers, names and types', () => {
  assert.deepEqual(parseAttribute('PK id: uuid'), { marker: 'PK', name: 'id', type: 'uuid', raw: 'PK id: uuid' });
  assert.deepEqual(parseAttribute('  fk order_id : uuid '),
    { marker: 'FK', name: 'order_id', type: 'uuid', raw: '  fk order_id : uuid ' });
  assert.deepEqual(parseAttribute('email: text'),
    { marker: null, name: 'email', type: 'text', raw: 'email: text' });
  // a bare name, and a name that merely starts with the letters of a marker
  assert.equal(parseAttribute('total').type, null);
  assert.equal(parseAttribute('PKG_name: text').marker, null, 'PKG is not a PK marker');
  assert.equal(parseAttribute('PK: uuid').marker, 'PK');

  const list = parseAttributes(BODY);
  assert.equal(list.length, 5, 'blank lines aside, one attribute per body line');
  assert.deepEqual(list.map((a) => a.marker), ['PK', null, null, 'FK', null]);
  assert.equal(parseAttributes('a\n\n  \nb').length, 2, 'blank lines are dropped');
  assert.deepEqual(parseAttributes(undefined), []);
});

test('ERD attribute lines round-trip as plain text', () => {
  for (const line of BODY.split('\n')) {
    assert.equal(formatAttribute(parseAttribute(line)), line.trim());
  }
  assert.equal(toggleMarker(BODY, 1, 'PK').split('\n')[1], 'PK email: text');
  assert.equal(toggleMarker(toggleMarker(BODY, 1, 'PK'), 1, 'PK').split('\n')[1], 'email: text',
    'toggling the same marker twice clears it');
  assert.equal(withAttribute(BODY, 0, { type: 'bigint' }).split('\n')[0], 'PK id: bigint');
  assert.equal(withAttribute(BODY, 9, { type: 'x' }), BODY, 'an out-of-range index is a no-op');
});

// ───────────────────────────────────────────── row geometry

test('ERD rows: one band per attribute, text inside its own band', () => {
  const r = { x: 0, y: 0, w: 240, h: 160 };
  const g = attributeRows(r, BODY);
  assert.equal(g.rows.length, 5);
  assert.equal(g.ys.length, 4, 'interior dividers only — the header divider is separate');
  assert.ok(g.headH > 0 && g.headH < r.h);
  assert.equal(g.headH, headerHeight(r));

  // bands tile the space under the header exactly, in order
  const edges = [r.y + g.headH, ...g.ys, r.y + r.h];
  g.rows.forEach((row, i) => {
    assert.ok(Math.abs(row.y - edges[i]) < 1e-9, `row ${i} starts at its divider`);
    assert.ok(Math.abs(row.y + row.h - edges[i + 1]) < 1e-9, `row ${i} ends at the next divider`);
    assert.ok(row.baseline > row.y && row.baseline < row.y + row.h,
      `row ${i} baseline ${row.baseline} inside [${row.y}, ${row.y + row.h}]`);
  });

  // historical behaviour the older test relies on
  assert.equal(attributeRows(r, 'id\nname\nemail').ys.length, 2);
  assert.equal(attributeRows(r, undefined).ys.length, 2, 'no body falls back to three rows');

  // a squeezed node keeps every baseline inside its band
  const tiny = attributeRows({ x: 0, y: 0, w: 90, h: 60 }, BODY);
  tiny.rows.forEach((row) => {
    assert.ok(row.baseline > row.y && row.baseline < row.y + row.h);
  });
});

// ───────────────────────────────────────────── drawing

test('ERD entity decor draws one left-aligned text row per attribute', () => {
  const n = entity();
  indexDoc(docWith(n));
  try {
    const r = { x: n.x, y: n.y, w: n.w, h: n.h };
    const svg = entityDecor(r);
    const names = [...svg.matchAll(/<text x="([\d.]+)" y="([\d.]+)"[^>]*data-erd-row="(\d)" data-erd-part="name">([^<]*)</g)];
    assert.equal(names.length, 5);
    assert.deepEqual(names.map((m) => m[4]), ['id', 'email', 'name', 'org_id', 'created_at']);
    assert.equal(new Set(names.map((m) => m[1])).size, 1, 'every name hangs off one left edge');
    assert.ok(Number(names[0][1]) > r.x && Number(names[0][1]) < r.x + r.w * 0.25);
    assert.ok(/text-anchor="start"[^>]*data-erd-part="name"/.test(svg), 'names are left anchored');

    const g = attributeRows(r, n.body, n.style);
    names.forEach((m, i) => {
      assert.ok(Math.abs(Number(m[2]) - g.rows[i].baseline) < 0.01, 'text sits on the row baseline');
    });

    // markers become chips, types are right anchored and muted
    assert.equal([...svg.matchAll(/data-erd-part="marker">([^<]*)</g)].map((m) => m[1]).join(','), 'PK,FK');
    const types = [...svg.matchAll(/<text x="([\d.]+)"[^>]*text-anchor="end"[^>]*data-erd-part="type">([^<]*)</g)];
    assert.equal(types.length, 5);
    types.forEach((m) => assert.ok(Number(m[1]) > r.x + r.w * 0.6 && Number(m[1]) < r.x + r.w));

    // and the dividers still match the row count: header + 4 interior
    const grid = /<path d="(M[^"]+)"/.exec(svg)[1];
    assert.equal([...grid.matchAll(/M[\d.]+,[\d.]+ L/g)].length, 5);
  } finally { clearNodeIndex(); }
});

test('a weak entity resolves its own node and draws its own rows', () => {
  const n = entity({ kind: 'erdWeakEntity', body: 'PK line_no: int\nFK order_id: uuid' });
  indexDoc(docWith(n));
  try {
    const svg = ERD_SHAPES.erdWeakEntity.decor({ x: n.x, y: n.y, w: n.w, h: n.h });
    const names = [...svg.matchAll(/data-erd-part="name">([^<]*)</g)].map((m) => m[1]);
    assert.deepEqual(names, ['line_no', 'order_id'], 'the inner frame is indexed by the outer rect');
  } finally { clearNodeIndex(); }
});

test('an unresolved rect still draws a plausible entity', () => {
  clearNodeIndex();
  const svg = ERD_SHAPES.erdEntity.decor({ x: 0, y: 0, w: 200, h: 120 });
  assert.ok(svg.includes('<path'), 'dividers are still drawn');
  assert.ok(!svg.includes('data-erd-part="name"'), 'but no invented attribute text');
});

// ───────────────────────────────────────────── sizing

test('an ERD entity sizes to its attribute count and widest attribute', () => {
  const small = erdEntitySize({ text: 'Tag', body: 'id: int' });
  const three = erdEntitySize({ text: 'Tag', body: 'id: int\nname: text\nqty: int' });
  const large = erdEntitySize({ text: 'Customer', body: BODY });
  assert.ok(large[1] > three[1] && three[1] >= small[1], 'more attributes → taller');
  assert.equal(large[1] - three[1], 2 * 22, 'exactly one row of height per extra attribute');
  assert.equal(small[1], 90, 'a one-attribute entity still gets a usable minimum height');

  const wide = erdEntitySize({ text: 'Customer', body: 'PK a_very_long_column_name_here: character varying(255)' });
  assert.ok(wide[0] > small[0], 'a wider attribute → wider entity');
  assert.ok(wide[0] <= 460 && small[0] >= 170, 'width stays inside its bounds');

  // the height it picks leaves each row at least a readable band
  const [w, h] = large;
  const g = attributeRows({ x: 0, y: 0, w, h }, BODY);
  assert.ok(g.rowH >= 18, `row height ${g.rowH}`);
  assert.ok(g.size >= 9, `font size ${g.size}`);

  // a long title widens the entity too
  assert.ok(erdEntitySize({ text: 'Customer subscription payment method', body: 'id: int' })[0] > small[0]);
});

test('a dropped ERD entity arrives with attributes, and a fitting size', () => {
  const patch = stencilDropPatch('erdEntity');
  assert.ok(patch.body && patch.body.includes('PK '), 'a starter attribute list');
  const g = attributeRows({ x: 0, y: 0, w: patch.w, h: patch.h }, patch.body);
  assert.equal(g.rows.length, parseAttributes(patch.body).length);
  assert.deepEqual(stencilDropPatch('bpmnTask'), {}, 'other stencils are unaffected');
});

test('ERD entities hand their body to the stencil, not to the label renderer', () => {
  assert.equal(stencilDefaultStyle('erdEntity').bodyColor, 'none');
  assert.equal(stencilDefaultStyle('erdWeakEntity').bodyColor, 'none');
  assert.equal(stencilDefaultStyle('bpmnTask').bodyColor, '#4B5C6E', 'only the ERD entities');
  assert.ok(erdBodyHidden({ style: { bodyColor: 'none' } }));
  assert.ok(!erdBodyHidden({ style: {} }));
  assert.equal(erdEntityStyle({ fill: '#fff' }).bodyColor, 'none');
  assert.equal(erdEntityStyle(undefined).align, 'left');
  assert.ok(isErdEntityKind('erdEntity') && isErdEntityKind('erdWeakEntity') && !isErdEntityKind('erdRelationship'));
});

test('the entity label box is the header band', () => {
  const r = { x: 0, y: 0, w: 240, h: 160 };
  const box = ERD_SHAPES.erdEntity.inset(r);
  const head = headerHeight(r);
  assert.ok(box.y >= r.y && box.y + box.h <= r.y + head + 0.001,
    `label box ${JSON.stringify(box)} inside header ${head}`);
  assert.ok(box.x > r.x && box.w < r.w, 'with a horizontal padding');
});

// ───────────────────────────────────────────── crow's foot

test("crow's-foot cardinality presets set both ends", () => {
  assert.deepEqual(CARDINALITIES.map((c) => c.label), ['1:1', '1:N', 'N:M', '0..1', '0..N', '1:1..N']);
  for (const c of CARDINALITIES) {
    assert.ok(isStencilHead(c.start) && isStencilHead(c.end), `${c.label} uses real arrow heads`);
    const patch = cardinalityPatch({ stroke: '#123456' }, c);
    assert.equal(patch.stroke, '#123456', 'the rest of the edge style survives');
    assert.equal(patch.start, c.start);
    assert.equal(patch.end, c.end);
    assert.equal(cardinalityOf({ style: patch })?.id, c.id, 'the preset is recognised again');
  }
  const swapped = cardinalityPatch({}, cardinalityById('1-n'), true);
  assert.deepEqual([swapped.start, swapped.end], ['crowMany', 'crowOne']);
  assert.equal(cardinalityOf({ style: { start: 'triangle', end: 'open' } }), undefined);
  assert.equal(cardinalityOf(undefined), undefined);
});

test("crow's-foot markers are emitted for canvas and export", () => {
  for (const c of CARDINALITIES) {
    for (const head of [c.start, c.end]) {
      const def = stencilMarkerDef(head, '#456079');
      assert.match(def, /^<marker id="mk-crow[A-Za-z]+-456079"/);
      assert.match(def, /<\/marker>$/);
      assert.ok(def.includes('<path') || def.includes('<circle'), `${head} draws something`);
    }
  }
  const doc = {
    nodes: {}, edges: {
      e1: { id: 'e1', from: { node: 'a' }, to: { node: 'b' }, style: { start: 'crowOne', end: 'crowMany' } },
    },
  };
  const defs = stencilMarkersFor(doc);
  assert.ok(defs.includes('mk-crowOne-') && defs.includes('mk-crowMany-'));
  assert.equal(stencilMarkersFor({ nodes: {}, edges: {} }), '', 'nothing to inject for a plain document');
});
