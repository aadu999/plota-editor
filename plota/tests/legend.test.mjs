/**
 * The live legend: derivation, user overrides, layout, and the canvas/export
 * agreement that makes it a real part of the document.
 *
 * The legend is not drawn by a second renderer — it is a container node plus
 * one `figKey` node per entry. So "canvas and export agree" is asserted the
 * way `figkitParity` asserts it: recompute what `NodeView` would draw from the
 * shared modules, then read the numbers back out of the real exported SVG.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { produce } from 'immer';

import {
  LEGEND_BOX_ID, LEGEND_ROLE, deriveLegendEntries, isGenerated, legendConfig, visibleEntries,
} from '../src/legend/derive.ts';
import { LEGEND, entryNodeId, legendLayout } from '../src/legend/layout.ts';
import { clearLegendDraft, syncLegendDraft } from '../src/legend/sync.ts';
import { applyBrandingDraft } from '../src/branding/apply.ts';
import { normalizeProfile } from '../src/branding/model.ts';
import { THEME } from '../src/engine/theme.ts';
import { DEFAULT_EXPORT } from '../src/engine/types.ts';
import { shapePath } from '../src/engine/shapes.ts';
import { labelGeometry } from '../src/style/labelGeometry.ts';
import { indexDoc } from '../src/stencils/nodeContext.ts';
import { docToSvg } from '../src/io/exportSvg.ts';

/** What `renderNode` writes for a number: at most 2 dp, trailing zeros gone. */
const num2 = (v) => v.toFixed(2).replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1');

const node = (id, over = {}) => ({
  id, kind: 'process', x: 40, y: 40, w: 180, h: 80, text: id, layer: 'base', ...over,
});

function docWith(nodes = [], edges = [], meta = undefined) {
  const d = {
    id: 'd', version: 1, title: 'Test', banner: false, width: 1400, height: 900,
    nodes: {}, edges: {}, order: [],
    layers: [{ id: 'base', name: 'Base', visible: true, locked: false }],
    theme: THEME, exportOptions: { ...DEFAULT_EXPORT },
  };
  for (const n of nodes) { d.nodes[n.id] = n; d.order.push(n.id); }
  for (const e of edges) d.edges[e.id] = e;
  if (meta) d.meta = meta;
  return d;
}

const on = (cfg = {}) => ({ legendPanel: { enabled: true, ...cfg } });
const sync = (d) => produce(d, (draft) => { syncLegendDraft(draft); });

// ───────────────────────────────────────────── derivation
test('one entry per distinct shape style, counted', () => {
  const d = docWith([
    node('a'), node('b'), node('c', { kind: 'decision', y: 200 }),
  ]);
  const e = deriveLegendEntries(d);
  assert.equal(e.length, 2);
  assert.equal(e[0].kind, 'node');
  assert.equal(e[0].styleKey, 'process');
  assert.equal(e[0].count, 2, 'two identical boxes are one entry');
  assert.equal(e[0].label, 'Process');
  assert.equal(e[1].styleKey, 'decision');
  assert.equal(e[1].fill, THEME.node.decision.fill);
});

test('the same style key recoloured by hand is a second entry', () => {
  const d = docWith([node('a'), node('b', { style: { fill: '#FF0000' } })]);
  const e = deriveLegendEntries(d);
  assert.equal(e.length, 2, 'a legend is about colours, not class names');
  assert.equal(e[1].fill, '#FF0000');
  assert.notEqual(e[0].key, e[1].key);
});

test('connector styles become entries, with their dash pattern', () => {
  const d = docWith([node('a'), node('b', { x: 500 })], [
    { id: 'e1', from: { node: 'a' }, to: { node: 'b' }, routing: 'orthogonal' },
    { id: 'e2', from: { node: 'a' }, to: { node: 'b' }, routing: 'orthogonal', styleKey: 'retry' },
    { id: 'e3', from: { node: 'a' }, to: { node: 'b' }, routing: 'orthogonal', styleKey: 'retry' },
  ]);
  const e = deriveLegendEntries(d);
  const edges = e.filter((x) => x.kind === 'edge');
  assert.equal(edges.length, 2);
  assert.equal(edges[0].styleKey, 'default');
  assert.equal(edges[0].dash, 'solid');
  assert.equal(edges[1].styleKey, 'retry');
  assert.equal(edges[1].dash, 'dashed', 'the retry style is dashed and the legend says so');
  assert.equal(edges[1].stroke, THEME.edge.retry.stroke);
  assert.equal(edges[1].count, 2);
});

test('order is first appearance: nodes in paint order, then connectors', () => {
  const d = docWith([node('z', { kind: 'gate' }), node('a')], [
    { id: 'e1', from: { node: 'z' }, to: { node: 'a' }, routing: 'straight' },
  ]);
  assert.deepEqual(deriveLegendEntries(d).map((e) => e.styleKey), ['gate', 'process', 'default']);
});

test('nodes with no style meaning, and generated nodes, are skipped', () => {
  const d = docWith([
    node('t', { kind: 'text' }),
    node('i', { kind: 'image', image: { src: 'data:,x' } }),
    node('ic', { kind: 'icon' }),
    node('bn', { kind: 'figBanner' }),
    node('lg', { meta: { brandingRole: 'logo' } }),
    node('lr', { meta: { [LEGEND_ROLE]: 'entry' } }),
  ]);
  assert.deepEqual(deriveLegendEntries(d), [], 'nothing here is style-coded');
  assert.equal(isGenerated(d.nodes.lg), true);
  assert.equal(isGenerated(d.nodes.t), false);
});

test('hidden nodes and hidden layers do not appear', () => {
  const d = docWith([node('a'), node('b', { kind: 'gate', hidden: true }), node('c', { kind: 'end', layer: 'off' })]);
  d.layers.push({ id: 'off', name: 'Off', visible: false, locked: false });
  assert.deepEqual(deriveLegendEntries(d).map((e) => e.styleKey), ['process']);
});

test('a named style supplies the caption', () => {
  const d = docWith([node('a', { styleKey: 'acme.warn' })], [], {
    namedStyles: [{ key: 'acme.warn', name: 'Needs review', target: 'node' }],
  });
  assert.equal(deriveLegendEntries(d)[0].label, 'Needs review');
});

// ───────────────────────────────────────────── user overrides
test('rename, hide and reorder are applied on top of the derivation', () => {
  const base = docWith([node('a'), node('b', { kind: 'gate' }), node('c', { kind: 'end' })]);
  const keys = deriveLegendEntries(base).map((e) => e.key);
  const d = { ...base, meta: on({ labels: { [keys[0]]: 'Happy path' }, hidden: { [keys[1]]: true }, order: [keys[2], keys[0]] }) };
  const v = visibleEntries(d);
  assert.deepEqual(v.map((e) => e.label), ['End', 'Happy path']);
  assert.equal(v.length, 2, 'the hidden one is gone');
  // renaming changes only the caption, never the drawing
  assert.deepEqual(Object.keys(d.nodes).sort(), ['a', 'b', 'c']);
});

test('a config out of a corrupt blob still parses', () => {
  const c = legendConfig({ meta: { legendPanel: { enabled: 'yes', labels: { a: 5 }, hidden: { b: 'x' }, order: [1, 'k'] } } });
  assert.equal(c.enabled, false);
  assert.deepEqual(c.labels, {});
  assert.deepEqual(c.hidden, {});
  assert.deepEqual(c.order, ['k']);
});

// ───────────────────────────────────────────── layout
test('the panel is as wide as its widest caption and as tall as its rows', () => {
  const entries = deriveLegendEntries(docWith([node('a'), node('b', { kind: 'gate' })]));
  const { box, rows } = legendLayout(entries, { x: 100, y: 200 });
  assert.equal(box.x, 100);
  assert.equal(box.y, 200);
  assert.equal(box.h, LEGEND.HEAD + 2 * LEGEND.ROW_H + LEGEND.PAD);
  assert.ok(box.w >= LEGEND.MIN_W && box.w <= LEGEND.MAX_W);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].rect.y, 200 + LEGEND.HEAD);
  assert.equal(rows[1].rect.y, rows[0].rect.y + LEGEND.ROW_H);
  assert.equal(rows[0].rect.x, 100 + LEGEND.PAD);
});

test('entry node ids are stable and unique per key', () => {
  assert.equal(entryNodeId('n:process|#fff|#000|solid'), entryNodeId('n:process|#fff|#000|solid'));
  assert.notEqual(entryNodeId('a'), entryNodeId('b'));
});

// ───────────────────────────────────────────── sync
test('switched off, the legend has no nodes at all', () => {
  const d = sync(docWith([node('a')]));
  assert.deepEqual(Object.keys(d.nodes), ['a']);
});

test('switched on, it builds a panel plus one row per entry', () => {
  const d = sync({ ...docWith([node('a'), node('b', { kind: 'gate' })]), meta: on() });
  const box = d.nodes[LEGEND_BOX_ID];
  assert.ok(box, 'the panel exists');
  assert.equal(box.text, 'Legend');
  const rows = Object.values(d.nodes).filter((n) => n.meta?.[LEGEND_ROLE] === 'entry');
  assert.equal(rows.length, 2);
  assert.equal(rows[0].kind, 'figKey');
  assert.equal(rows[0].parent, LEGEND_BOX_ID, 'rows are children, so dragging the panel moves them');
  assert.deepEqual(d.order.slice(-3), [LEGEND_BOX_ID, ...rows.map((r) => r.id)]);
});

test('syncing is idempotent', () => {
  const once = sync({ ...docWith([node('a'), node('b', { kind: 'gate' })]), meta: on() });
  const twice = sync(once);
  assert.equal(twice, once, 'the second pass produces no immer patch');
});

test('the legend follows the drawing live', () => {
  let d = sync({ ...docWith([node('a')]), meta: on() });
  assert.equal(Object.values(d.nodes).filter((n) => n.meta?.[LEGEND_ROLE] === 'entry').length, 1);

  // draw a second, differently styled shape
  d = produce(d, (draft) => { draft.nodes.b = node('b', { kind: 'gate', y: 300 }); draft.order.push('b'); });
  d = sync(d);
  assert.equal(Object.values(d.nodes).filter((n) => n.meta?.[LEGEND_ROLE] === 'entry').length, 2);

  // and a connector
  d = produce(d, (draft) => {
    draft.edges.e1 = { id: 'e1', from: { node: 'a' }, to: { node: 'b' }, routing: 'orthogonal', styleKey: 'fail' };
  });
  d = sync(d);
  const rows = Object.values(d.nodes).filter((n) => n.meta?.[LEGEND_ROLE] === 'entry');
  assert.equal(rows.length, 3);
  assert.ok(rows.some((r) => r.style.stroke === THEME.edge.fail.stroke));

  // delete the gate again and the row goes with it
  d = produce(d, (draft) => { delete draft.nodes.b; draft.order = draft.order.filter((i) => i !== 'b'); delete draft.edges.e1; });
  d = sync(d);
  assert.equal(Object.values(d.nodes).filter((n) => n.meta?.[LEGEND_ROLE] === 'entry').length, 1);
});

test('the panel stays where the user dragged it', () => {
  let d = sync({ ...docWith([node('a')]), meta: on({ x: 34, y: 640 }) });
  assert.equal(d.nodes[LEGEND_BOX_ID].x, 34);
  d = produce(d, (draft) => { draft.nodes[LEGEND_BOX_ID].x = 900; draft.nodes[LEGEND_BOX_ID].y = 100; });
  d = sync(d);
  assert.equal(d.nodes[LEGEND_BOX_ID].x, 900);
  const row = Object.values(d.nodes).find((n) => n.meta?.[LEGEND_ROLE] === 'entry');
  assert.equal(row.x, 900 + LEGEND.PAD, 'the rows follow it');
  assert.equal(row.y, 100 + LEGEND.HEAD);
});

test('a renamed entry keeps its caption as the drawing grows', () => {
  const base = { ...docWith([node('a')]), meta: on() };
  const key = deriveLegendEntries(base)[0].key;
  let d = sync({ ...base, meta: on({ labels: { [key]: 'Manual step' } }) });
  const id = entryNodeId(key);
  assert.equal(d.nodes[id].text, 'Manual step');
  d = produce(d, (draft) => { draft.nodes.b = node('b', { kind: 'end', y: 400 }); draft.order.push('b'); });
  d = sync(d);
  assert.equal(d.nodes[id].text, 'Manual step', 'and the rename survives');
});

test('clearing removes every generated node', () => {
  const d = sync({ ...docWith([node('a')]), meta: on() });
  const cleared = produce(d, (draft) => { clearLegendDraft(draft); });
  assert.deepEqual(Object.keys(cleared.nodes), ['a']);
  assert.deepEqual(cleared.order, ['a']);
});

test('the legend does not describe itself, nor the branding logo', () => {
  let d = produce({ ...docWith([node('a')]), meta: on() }, (draft) => {
    applyBrandingDraft(draft, normalizeProfile({
      enabled: true, kicker: 'K', badge: 'B',
      logo: { src: 'data:image/svg+xml,%3Csvg/%3E', w: 100, h: 50 },
    }));
  });
  d = sync(d);
  d = sync(d);
  const rows = Object.values(d.nodes).filter((n) => n.meta?.[LEGEND_ROLE] === 'entry');
  assert.equal(rows.length, 1, 'still just the one real shape');
});

// ───────────────────────────────────────────── canvas / export agreement
test('every legend node renders identically through docToSvg', () => {
  const d = sync({ ...docWith([node('a'), node('b', { kind: 'gate', y: 300 })]), meta: on({ labels: {} }) });
  indexDoc(d);
  const svg = docToSvg(d);

  const generated = Object.values(d.nodes).filter((n) => n.meta?.[LEGEND_ROLE]);
  assert.equal(generated.length, 3);

  for (const n of generated) {
    assert.ok(svg.includes(`data-node-id="${n.id}"`), `${n.id} is in the export`);

    // the outline the canvas draws, byte for byte
    const style = { ...d.theme.node[n.styleKey ?? n.kind], ...(n.style ?? {}) };
    const path = shapePath(n.kind, { x: n.x, y: n.y, w: n.w, h: n.h }, style.radius);
    assert.ok(svg.includes(`d="${path}"`), `${n.id} outline matches the canvas`);

    // the label baseline the canvas would use
    const g = labelGeometry(n, style);
    assert.ok(svg.includes(`y="${num2(g.titleY)}"`), `${n.id} caption baseline matches`);
    if (n.text) assert.ok(svg.includes(n.text), `${n.id} caption text is in the export`);
  }

  assert.match(svg, /LEGEND|Legend/);
});

test('a renamed entry comes out renamed in the SVG', () => {
  const base = { ...docWith([node('a')]), meta: on() };
  const key = deriveLegendEntries(base)[0].key;
  const d = sync({ ...base, meta: on({ labels: { [key]: 'Approved route' } }) });
  const svg = docToSvg(d);
  assert.match(svg, /Approved route/);
  assert.ok(!/>Process</.test(svg), 'and the derived caption is gone');
});
