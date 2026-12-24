/**
 * Export options must actually change the output.
 *
 * Every case here exports twice with one option flipped and asserts the two
 * results differ in the way that option promises. `smartRoute` was silently
 * dropped by `cleanExportOptions`, and the draw.io writer ignored the option
 * block entirely — both are regressions worth a test each.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { cleanExportOptions } from '../src/io/serialize.ts';
import { docToDrawio } from '../src/io/exportDrawio.ts';
import { THEME } from '../src/engine/theme.ts';
import { DEFAULT_EXPORT } from '../src/engine/types.ts';
import { emptyDoc } from '../src/engine/store.ts';

const doc = (exportOptions = {}) => ({
  id: 'd1', version: 1, title: 'Audit Doc', kicker: 'KICK', badge: 'C2 — CONFIDENTIAL',
  note: 'A footnote here', banner: true, width: 900, height: 600,
  nodes: {
    a: { id: 'a', kind: 'process', x: 100, y: 200, w: 160, h: 70, text: 'Alpha', layer: 'base' },
    b: { id: 'b', kind: 'process', x: 520, y: 330, w: 160, h: 70, text: 'Beta', layer: 'base' },
  },
  edges: { e1: { id: 'e1', from: { node: 'a' }, to: { node: 'b' }, routing: 'orthogonal', label: 'go' } },
  order: ['a', 'b'],
  layers: [{ id: 'base', name: 'Base', visible: true, locked: false }],
  theme: THEME,
  exportOptions: { ...DEFAULT_EXPORT, ...exportOptions },
});

test('cleanExportOptions keeps smartRoute instead of dropping it', () => {
  assert.equal(cleanExportOptions({}).smartRoute, true);
  assert.equal(cleanExportOptions({ smartRoute: false }).smartRoute, false);
  assert.equal(cleanExportOptions({ smartRoute: true }).smartRoute, true);
  // round-trip through the serializer must survive
  assert.equal(cleanExportOptions(cleanExportOptions({ smartRoute: false })).smartRoute, false);
});

test('a brand-new document leaves smartRoute unset, so export can mirror the live Smart Route toggle', () => {
  // `cleanExportOptions`/`resolveExportOptions` still default an absent
  // `smartRoute` to true (a headless caller with no canvas has to get
  // something sensible) — but `emptyDoc()` must not bake that default in as
  // an explicit choice, or `ui/exporters.ts effectiveSmartRoute` can never
  // tell "the user chose smart routing" from "nobody has touched this yet",
  // and a document edited with Smart Route off on screen exports re-routed
  // around shapes the canvas never showed it passing through.
  const d = emptyDoc('fresh');
  assert.equal(d.exportOptions.smartRoute, undefined);
  // every other DEFAULT_EXPORT field is still copied in as normal
  assert.equal(d.exportOptions.includeHeader, DEFAULT_EXPORT.includeHeader);
  assert.equal(d.exportOptions.scale, DEFAULT_EXPORT.scale);
  // and resolving it still lands on a sane default for a caller with no
  // canvas to mirror (the MCP/headless export path)
  assert.equal(cleanExportOptions(d.exportOptions).smartRoute, true);
});

test('cleanExportOptions still clamps and defaults everything else', () => {
  const o = cleanExportOptions({ scale: 99, referenceOpacity: 4, padding: -5 });
  assert.equal(o.scale, 16);
  assert.equal(o.referenceOpacity, 1);
  assert.equal(o.padding, 0);
  assert.equal(cleanExportOptions({}).padding, undefined);
});

test('draw.io export honours includeHeader', () => {
  const on = docToDrawio(doc({ includeHeader: true }));
  const off = docToDrawio(doc({ includeHeader: false }));
  assert.ok(on.includes('id="__banner"'));
  assert.ok(!off.includes('id="__banner"'));
  assert.notEqual(on, off);
});

test('draw.io export honours includeFooter', () => {
  const on = docToDrawio(doc({ includeFooter: true }));
  const off = docToDrawio(doc({ includeFooter: false }));
  assert.ok(on.includes('id="__note"'));
  assert.ok(!off.includes('id="__note"'));
});

test('draw.io export honours includeReference, its text and its opacity', () => {
  const off = docToDrawio(doc({ includeReference: false }));
  assert.ok(!off.includes('id="__reference"'));
  const on = docToDrawio(doc({ includeReference: true, referenceText: 'WATERMARK', referenceOpacity: 0.3 }));
  assert.ok(on.includes('id="__reference"'));
  assert.ok(on.includes('WATERMARK'));
  assert.ok(on.includes('opacity=30'));
  const fainter = docToDrawio(doc({ includeReference: true, referenceText: 'WATERMARK', referenceOpacity: 0.1 }));
  assert.ok(fainter.includes('opacity=10'));
  assert.notEqual(on, fainter);
});

test('draw.io export honours transparent', () => {
  assert.match(docToDrawio(doc({ transparent: true })), /background="none"/);
  assert.doesNotMatch(docToDrawio(doc({ transparent: false })), /background="none"/);
});

test('draw.io export honours padding by cropping and translating', () => {
  const full = docToDrawio(doc({ includeHeader: false, includeFooter: false }));
  assert.match(full, /pageWidth="900"/);
  const cropped = docToDrawio(doc({ includeHeader: false, includeFooter: false, padding: 20 }));
  // content box is 100,200 → 680,400; +20 padding = 620×240 at origin 80,180
  assert.match(cropped, /pageWidth="620"/);
  assert.match(cropped, /pageHeight="240"/);
  assert.match(cropped, /x="20" y="20"/);   // node A moved to the padding corner
  assert.notEqual(full, cropped);
});

test('draw.io export carries the badge, which used to be dropped', () => {
  assert.ok(docToDrawio(doc()).includes('C2 — CONFIDENTIAL'));
});

test('explicit options beat the document, for draw.io as for SVG', () => {
  const d = doc({ includeHeader: true });
  assert.ok(!docToDrawio(d, { includeHeader: false }).includes('id="__banner"'));
  assert.ok(docToDrawio(d, {}).includes('id="__banner"'));
});
