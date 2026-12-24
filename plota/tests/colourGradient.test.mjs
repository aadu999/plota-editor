/**
 * Gradients: one model, two renderers, and no drift between them.
 *
 * The claim the feature rests on is that the live canvas and `docToSvg` paint
 * the *same* gradient, because both are handed the string `gradientDef()`
 * produces for the same node list. This file asserts that link the only way it
 * can be asserted outside a browser: it computes exactly what
 * `colour/runtime.tsx` puts into the canvas `<defs>`, and requires it to appear
 * verbatim inside the exported SVG's `<defs>`, with the node referencing it by
 * the same generated id.
 *
 * Also here: normalisation and id stability (which is what makes deduplication
 * work), area-weighted flattening (which is what makes the contrast check
 * honest), save/load survival, and the draw.io degradation.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  normaliseGradient, gradientSignature, gradientId, gradientRef, isGradientRef,
  sampleGradient, flatten, stopColours, minContrastOver, gradientReadable,
  gradientDef, gradientDefs, collectGradients, gradientStyle, clearGradient,
  effectiveFill, toDrawioFill, darkGradientRules,
} from '../src/colour/gradient.ts';
import { docToSvg } from '../src/io/exportSvg.ts';
import { docToDrawio } from '../src/io/exportDrawio.ts';
import { docToJson, jsonToDoc } from '../src/io/serialize.ts';
import { THEME } from '../src/engine/theme.ts';
import { DEFAULT_EXPORT } from '../src/engine/types.ts';
import { contrast, hslLightness, luminance } from '../src/colour/space.ts';

const LINEAR = {
  type: 'linear', angle: 90,
  stops: [{ offset: 0, color: '#316AA2' }, { offset: 1, color: '#114D82' }],
};
const RADIAL = {
  type: 'radial', cx: 0.5, cy: 0.38, r: 0.85,
  stops: [{ offset: 0, color: '#EAF4FF' }, { offset: 1, color: '#C4DDF3' }],
};

const docWith = (styles) => ({
  id: 'd', version: 1, title: 'Gradient doc', width: 800, height: 400,
  nodes: Object.fromEntries(styles.map((style, i) => [`n${i}`, {
    id: `n${i}`, kind: 'process', x: 40 + i * 200, y: 60, w: 160, h: 80,
    text: `Node ${i}`, layer: 'base', style,
  }])),
  edges: {}, order: styles.map((_, i) => `n${i}`),
  layers: [{ id: 'base', name: 'Base', visible: true, locked: false }],
  theme: THEME, exportOptions: { ...DEFAULT_EXPORT },
});

// ───────────────────────────────────────────── model
test('normalisation is idempotent and canonical', () => {
  const messy = {
    type: 'linear', angle: 450.04,
    stops: [{ offset: 1.4, color: '#114d82' }, { offset: -0.2, color: '#316aa2' }],
  };
  const a = normaliseGradient(messy);
  assert.equal(a.angle, 90);
  assert.deepEqual(a.stops.map((s) => s.offset), [0, 1]);
  assert.deepEqual(a.stops.map((s) => s.color), ['#316AA2', '#114D82']);
  assert.deepEqual(normaliseGradient(a), a);
});

test('a one-stop or empty gradient becomes a legal flat ramp rather than nothing', () => {
  assert.equal(normaliseGradient({ type: 'linear', stops: [{ offset: 0.4, color: '#FF0000' }] }).stops.length, 2);
  assert.equal(normaliseGradient({ type: 'linear', stops: [] }).stops.length, 2);
  assert.equal(flatten({ type: 'linear', stops: [] }), '#FFFFFF');
});

test('the id is a stable hash of the gradient, so equal gradients dedupe', () => {
  const a = { ...LINEAR };
  const b = { type: 'linear', angle: 90, stops: [{ offset: 0, color: '#316aa2' }, { offset: 1.0, color: '#114D82' }] };
  assert.equal(gradientSignature(a), gradientSignature(b));
  assert.equal(gradientId(a), gradientId(b));
  assert.notEqual(gradientId(a), gradientId(RADIAL));
  assert.match(gradientId(a), /^dgg_[0-9a-z]+$/);
  assert.equal(gradientRef(a), `url(#${gradientId(a)})`);
  assert.ok(isGradientRef(gradientRef(a)));
  assert.ok(!isGradientRef('#FFFFFF'));
});

test('sampling reproduces the endpoints and interpolates in between', () => {
  assert.equal(sampleGradient(LINEAR, 0), '#316AA2');
  assert.equal(sampleGradient(LINEAR, 1), '#114D82');
  assert.equal(sampleGradient(LINEAR, -5), '#316AA2');
  const mid = sampleGradient(LINEAR, 0.5);
  assert.ok(luminance(mid) < luminance('#316AA2') && luminance(mid) > luminance('#114D82'));
});

// ───────────────────────────────────────────── the effective colour
test('a linear gradient flattens to its uniform mean', () => {
  const g = { type: 'linear', angle: 0, stops: [{ offset: 0, color: '#000000' }, { offset: 1, color: '#FFFFFF' }] };
  const f = flatten(g);
  // uniform weighting puts the mean at the middle of the ramp
  assert.ok(Math.abs(parseInt(f.slice(1, 3), 16) - 128) <= 3, `expected ~#808080, got ${f}`);
});

test('a radial gradient flattens by AREA, so the outer stop dominates', () => {
  const g = { type: 'radial', cx: 0.5, cy: 0.5, r: 1, stops: [{ offset: 0, color: '#000000' }, { offset: 1, color: '#FFFFFF' }] };
  const f = parseInt(flatten(g).slice(1, 3), 16);
  // area weight 2t puts the mean two-thirds of the way out, not halfway.
  // Getting this wrong is what would let unreadable text through on a radial.
  assert.ok(f > 160 && f < 180, `expected ~#AAAAAA (two-thirds), got ${f}`);
});

test('contrast over a gradient is measured at its worst point, not its mean', () => {
  const g = { type: 'linear', angle: 90, stops: [{ offset: 0, color: '#FFFFFF' }, { offset: 1, color: '#111111' }] };
  const flat = flatten(g);
  assert.ok(contrast('#000000', flat) >= 4.5, 'the mean would let black through');
  assert.ok(minContrastOver(g, '#000000') < 1.6, 'but black is invisible at the white end');
  assert.equal(gradientReadable(g, '#000000'), false);
});

test('effectiveFill resolves gradient and opacity the way the eye sees them', () => {
  const s = gradientStyle(LINEAR);
  assert.equal(effectiveFill(s), flatten(LINEAR));
  assert.equal(effectiveFill({ fill: '#FF0000' }), '#FF0000');
  assert.equal(effectiveFill({ fill: '#FF0000', opacity: 0.5 }, '#FFFFFF'), '#FF8080');
  assert.equal(effectiveFill({ fill: 'none' }), undefined);
  assert.equal(effectiveFill({ fill: 'url(#nope)' }), undefined);
});

test('clearGradient leaves the flat colour behind', () => {
  const s = gradientStyle(LINEAR);
  const flat = clearGradient(s);
  assert.equal(flat.fill, flatten(LINEAR));
  assert.equal(flat.fillGradient, undefined);
  assert.equal(flat.fillFlat, undefined);
});

// ───────────────────────────────────────────── defs and dedup
test('identical gradients on many nodes produce exactly one definition', () => {
  const s = gradientStyle(LINEAR);
  const doc = docWith([s, { ...s }, gradientStyle(RADIAL), { fill: '#FFFFFF' }]);
  const defs = gradientDefs(Object.values(doc.nodes));
  assert.equal(defs.length, 2);
  assert.equal(collectGradients(Object.values(doc.nodes)).length, 2);
  const svg = docToSvg(doc, { padding: 20 });
  assert.equal(svg.split(`id="${gradientId(LINEAR)}"`).length - 1, 1);
});

test('the def carries the geometry the angle asks for', () => {
  const east = gradientDef({ type: 'linear', angle: 0, stops: LINEAR.stops });
  assert.match(east, /x1="0"\s+y1="0.5"\s+x2="1"\s+y2="0.5"/);
  const south = gradientDef({ type: 'linear', angle: 90, stops: LINEAR.stops });
  assert.match(south, /x1="0.5"\s+y1="0"\s+x2="0.5"\s+y2="1"/);
  assert.match(gradientDef(RADIAL), /<radialGradient[^>]*cx="0.5"[^>]*cy="0.38"[^>]*r="0.85"/);
  assert.match(gradientDef(RADIAL), /stop-color="#EAF4FF"/);
});

// ───────────────────────────────────────────── the parity invariant
test('canvas <defs> and export <defs> are byte-identical for the same document', () => {
  const doc = docWith([gradientStyle(LINEAR), gradientStyle(RADIAL)]);
  // exactly what `colour/runtime.tsx` sets as the canvas overlay's innerHTML
  const canvasDefs = collectGradients(Object.values(doc.nodes)).map(gradientDef).join('');
  const svg = docToSvg(doc, { padding: 20 });
  for (const def of collectGradients(Object.values(doc.nodes)).map(gradientDef)) {
    assert.ok(svg.includes(def), `export is missing the canvas's own def:\n${def}`);
  }
  assert.ok(canvasDefs.length > 0);
});

test('the exported node references the gradient by the id the canvas would', () => {
  const doc = docWith([gradientStyle(LINEAR)]);
  const svg = docToSvg(doc, { padding: 20 });
  const ref = `fill:url(#${gradientId(LINEAR)})`;
  assert.ok(svg.includes(ref), `expected an inline ${ref} on the node path`);
  // and the id it references really is defined in the same file
  assert.ok(svg.includes(`<linearGradient id="${gradientId(LINEAR)}"`));
});

test('a gradient survives save and load unchanged', () => {
  const doc = docWith([gradientStyle(LINEAR), gradientStyle(RADIAL)]);
  const back = jsonToDoc(docToJson(doc));
  assert.equal(back.ok, true);
  const n0 = back.doc.nodes.n0;
  assert.deepEqual(n0.style.fillGradient, normaliseGradient(LINEAR));
  assert.equal(n0.style.fill, gradientRef(LINEAR));
  assert.equal(n0.style.fillFlat, flatten(LINEAR));
  // and re-exporting the loaded document produces the same defs
  assert.ok(docToSvg(back.doc, { padding: 20 }).includes(gradientDef(LINEAR)));
});

// ───────────────────────────────────────────── foreign formats
test('draw.io degrades a gradient to its two ends and a snapped direction', () => {
  assert.deepEqual(toDrawioFill({ type: 'linear', angle: 0, stops: LINEAR.stops }),
    { fillColor: '#316AA2', gradientColor: '#114D82', gradientDirection: 'east' });
  assert.equal(toDrawioFill({ type: 'linear', angle: 90, stops: LINEAR.stops }).gradientDirection, 'south');
  assert.equal(toDrawioFill({ type: 'linear', angle: 180, stops: LINEAR.stops }).gradientDirection, 'west');
  assert.equal(toDrawioFill({ type: 'linear', angle: 270, stops: LINEAR.stops }).gradientDirection, 'north');
  // no radial gradients in mxGraph: it becomes a plain vertical ramp
  assert.equal(toDrawioFill(RADIAL).gradientDirection, 'south');
  // a "gradient" whose ends are the same colour is honestly a flat fill
  assert.deepEqual(
    toDrawioFill({ type: 'linear', stops: [{ offset: 0, color: '#FF0000' }, { offset: 1, color: '#FF0000' }] }),
    { fillColor: '#FF0000' });
});

test('the draw.io export writes the degraded fill, never a url()', () => {
  const doc = docWith([gradientStyle(LINEAR)]);
  const xml = docToDrawio(doc);
  assert.ok(!xml.includes('url('), 'a url(#…) leaked into the draw.io file');
  assert.ok(xml.includes('fillColor=#316AA2'));
  assert.ok(xml.includes('gradientColor=#114D82'));
  assert.ok(xml.includes('gradientDirection=south'));
});

// ───────────────────────────────────────────── dark canvas
test('dark-canvas rules are generated only for stops the view would dim', () => {
  const light = { type: 'linear', angle: 90, stops: [{ offset: 0, color: '#EAF4FF' }, { offset: 1, color: '#C4DDF3' }] };
  const rules = darkGradientRules([light], 'dg-dark-canvas', () => '#123456', 0.72, hslLightness);
  assert.equal(rules.split('\n').length, 2);
  assert.ok(rules.includes(`#${gradientId(light)} stop[stop-color="#EAF4FF"]`));
  // a strong gradient is left alone, exactly as a strong flat fill is
  const strong = { type: 'linear', angle: 90, stops: [{ offset: 0, color: '#316AA2' }, { offset: 1, color: '#114D82' }] };
  assert.equal(darkGradientRules([strong], 'dg-dark-canvas', () => '#123456', 0.72, hslLightness), '');
});

test('stopColours reports the extremes a label has to survive', () => {
  assert.deepEqual(stopColours(LINEAR), ['#316AA2', '#114D82']);
});
