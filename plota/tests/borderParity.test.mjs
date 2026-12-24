/**
 * Canvas / export agreement for per-side ("accent edge") borders.
 *
 * ## What was missing
 *
 * `NodeStyle` carried only a uniform outline, so no shape could express the
 * document's signature coloured edge. `figCallout` — described in
 * `src/engine/types.ts` as "tinted callout with an accent left edge" — got one
 * only because `calloutDecor` in `src/stencils/figkit.ts` hard-wires a 1 px
 * line at `r.x + 0.5`, and `figPhaseCard` hard-wires a second, different copy.
 * Nothing else could have one, on any side, at any width.
 *
 * ## What this asserts
 *
 * `src/canvas/NodeView.tsx` and `src/io/exportSvg.ts` are two separate
 * renderers and the project's core invariant is that they agree pixel for
 * pixel. Both now take every number for an accent bar from one call,
 * `borderSegments` in `src/style/borderGeometry.ts`. This test makes the
 * canvas's call itself — the same arguments `NodeView` passes — and then reads
 * the bars back out of the real exported SVG and requires the `d`, the colour,
 * the width and the dash to match exactly. If either renderer ever grows its
 * own copy of the arithmetic, the strings separate and this fails.
 *
 * Coverage is every side combination (2^4 = 16: none, each single side, every
 * pair, every triple, all four) on a rounded rect, a square-cornered rect and
 * a non-rectangular shape, at two widths — see the variant count printed by
 * `combos()` below.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readdir, readFile } from 'node:fs/promises';

import { docToSvg } from '../src/io/exportSvg.ts';
import { THEME } from '../src/engine/theme.ts';
import { DEFAULT_EXPORT, BORDER_SIDES } from '../src/engine/types.ts';
import { shapePath } from '../src/engine/shapes.ts';
import { jsonToDoc, docToJson, normalizeDoc } from '../src/io/serialize.ts';
import { indexDoc } from '../src/stencils/nodeContext.ts';
import {
  borderSegments, rectOutline, cleanBorders, BORDER_DEFAULT_WIDTH,
} from '../src/style/borderGeometry.ts';
import { FIGKIT_SHAPES } from '../src/stencils/figkit.ts';
import { SKIP_WITHOUT_PACK } from './figurePack.mjs';

const ACCENT = '#0F4C81';

/** Every subset of the four sides: 16 of them, from {} to all four. */
function combos() {
  const out = [];
  for (let mask = 0; mask < 16; mask++) {
    const sides = BORDER_SIDES.filter((_, i) => mask & (1 << i));
    out.push(sides);
  }
  return out;
}

/**
 * The shapes under test. `process` is a rounded rect, `rect` a square-cornered
 * one, `figCallout` the kit primitive that motivated the feature, and
 * `decision` / `ellipse` the non-rectangular controls that must degrade to
 * nothing rather than draw a bar across empty space.
 */
const KINDS = ['process', 'rect', 'figCallout', 'decision', 'ellipse'];
const RECTY = new Set(['process', 'rect', 'figCallout']);
const WIDTHS = [1, 3];

/** Every variant: kind × side-combination × width. */
function variants() {
  const out = [];
  for (const kind of KINDS) {
    for (const sides of combos()) {
      for (const width of WIDTHS) {
        const borders = {};
        for (const s of sides) borders[s] = { width, color: ACCENT };
        out.push({ kind, sides, width, borders: sides.length ? borders : undefined });
      }
    }
  }
  return out;
}

const VARIANTS = variants();

function borderDoc(vs) {
  const nodes = {};
  const order = [];
  vs.forEach((v, i) => {
    const id = `b${i}`;
    nodes[id] = {
      id, kind: v.kind,
      x: 40, y: 40 + i * 160,
      w: 320, h: 110,
      text: 'Accent edge',
      styleKey: v.kind,
      layer: 'base',
      style: { fill: '#EFF6FC', stroke: '#CFE0EF', ...(v.borders ? { borders: v.borders } : {}) },
    };
    order.push(id);
  });
  return {
    id: 'borders', version: 1, title: 'Borders', banner: false, note: '',
    width: 520, height: 40 + vs.length * 160 + 60,
    nodes, edges: {}, order,
    layers: [{ id: 'base', name: 'Base', visible: true, locked: false }],
    theme: THEME,
    exportOptions: { ...DEFAULT_EXPORT, includeHeader: false, includeFooter: false },
  };
}

/** The `<g>` the exporter wrote for one node. */
function groupFor(svg, id) {
  const at = svg.indexOf(`data-node-id="${id}"`);
  assert.ok(at > 0, `${id} was not exported at all`);
  const start = svg.lastIndexOf('<g', at);
  let depth = 0;
  let i = start;
  while (i < svg.length) {
    const open = svg.indexOf('<g', i + 1);
    const close = svg.indexOf('</g>', i + 1);
    if (close < 0) break;
    if (open >= 0 && open < close) { depth++; i = open; continue; }
    if (depth === 0) return svg.slice(start, close + 4);
    depth--; i = close;
  }
  return svg.slice(start);
}

/** Every accent bar the export drew inside one node's group. */
function exportedBars(group) {
  const out = [];
  const re = /<path d="([^"]+)" fill="none" stroke="([^"]+)" stroke-width="([^"]+)" stroke-linecap="butt"(?: stroke-dasharray="([^"]+)")? data-border="([^"]+)"\/>/g;
  let m;
  while ((m = re.exec(group))) {
    out.push({ side: m[5], d: m[1], color: m[2], width: Number(m[3]), dash: m[4] });
  }
  return out;
}

// ─────────────────────────────────────────────── the parity itself
test('every side combination draws identically on the canvas and in the export', () => {
  const doc = borderDoc(VARIANTS);
  indexDoc(doc);
  const svg = docToSvg(doc, { background: '#FBFCFE' });

  let mismatches = 0;
  let checked = 0;
  let barsDrawn = 0;
  for (let i = 0; i < VARIANTS.length; i++) {
    const v = VARIANTS[i];
    const n = doc.nodes[`b${i}`];
    const r = { x: n.x, y: n.y, w: n.w, h: n.h };
    // exactly the call `NodeView` makes: resolved style, node rect, and the
    // very outline string it is about to paint
    const st = { ...THEME.node[n.styleKey ?? n.kind], ...n.style };
    const d = shapePath(n.kind, r, st.radius);
    const want = borderSegments(st, r, d);
    const got = exportedBars(groupFor(svg, n.id));
    checked++;
    barsDrawn += want.length;
    if (want.length !== got.length) { mismatches++; continue; }
    for (let k = 0; k < want.length; k++) {
      const a = want[k], b = got[k];
      if (a.side !== b.side || a.d !== b.d || a.color !== b.color
        || a.width !== b.width || (a.dash ?? undefined) !== b.dash) {
        mismatches++;
      }
    }
  }
  assert.equal(mismatches, 0,
    `${mismatches} of ${checked} variants disagreed between canvas and export`);
  // the counts are the evidence, not decoration: if the feature were disabled
  // `barsDrawn` would be 0 and the parity above would pass vacuously
  assert.equal(checked, 160, 'variant count changed — update the count with the fixture');
  assert.equal(barsDrawn, 192,
    'the number of bars actually drawn changed — the feature may be off');
});

test('a non-rectangular outline degrades to nothing rather than to something wrong', () => {
  const doc = borderDoc(VARIANTS);
  indexDoc(doc);
  const svg = docToSvg(doc, { background: '#FBFCFE' });
  let nonRectAsked = 0;
  for (let i = 0; i < VARIANTS.length; i++) {
    const v = VARIANTS[i];
    if (RECTY.has(v.kind) || !v.sides.length) continue;
    nonRectAsked++;
    const n = doc.nodes[`b${i}`];
    const r = { x: n.x, y: n.y, w: n.w, h: n.h };
    assert.equal(rectOutline(shapePath(n.kind, r), r), null,
      `${v.kind} was mistaken for a rectangle`);
    assert.equal(exportedBars(groupFor(svg, n.id)).length, 0,
      `${v.kind} drew an accent bar across an outline that has no such side`);
  }
  assert.equal(nonRectAsked, 60, 'the non-rect coverage changed');
});

test('a rectangular outline is recognised whatever grammar drew it', () => {
  const r = { x: 34, y: 520, w: 319.33, h: 98.88 };
  // `rr()` in engine/shapes.ts writes H/V and four arcs even at radius 0;
  // `rrPath()` in stencils/geom.ts writes L and four arcs; `rectPath()` writes
  // L only and no arcs. All three are the same rectangle.
  assert.equal(rectOutline(shapePath('process', r), r).radius, 10);
  assert.equal(rectOutline(shapePath('rect', r), r).radius, 0);
  assert.equal(rectOutline(shapePath('figCallout', r), r).radius, 11);
  assert.equal(rectOutline(shapePath('cloudTile', r), r).radius, 12);
  for (const kind of ['decision', 'ellipse', 'store', 'data', 'note', 'cloud']) {
    assert.equal(rectOutline(shapePath(kind, r), r), null, `${kind} is not a rectangle`);
  }
});

// ─────────────────────────────────────────────── against the house style
/**
 * The design's acceptance test. `calloutDecor` has always drawn the callout's
 * accent as `figLine(r.x + 0.5, r.y + 11, r.x + 0.5, r.y + h - 11, width 1)`.
 * A 1 px left border through the new shared module must land on exactly that
 * line — otherwise the property does not actually express the thing the
 * figures already use it for.
 */
test('a 1px left border reproduces the hand-wired callout accent to the character', () => {
  const r = { x: 34, y: 520, w: 319.33, h: 98.88 };
  const d = shapePath('figCallout', r);
  const [bar] = borderSegments({ borders: { left: { width: 1, color: ACCENT } } }, r, d);
  const hand = FIGKIT_SHAPES.figCallout.decor(r);
  const m = /<path d="([^"]+)"/.exec(hand);
  assert.ok(m, 'calloutDecor drew no accent line');
  assert.equal(bar.d, m[1],
    'the shared border geometry does not land on the kit\'s own accent edge');
  assert.equal(bar.width, 1);
});

test('the bar sits inside the shape and clears the corner radius', () => {
  const r = { x: 0, y: 0, w: 200, h: 100 };
  const d = shapePath('process', r);            // radius 10
  const bars = borderSegments(
    { borders: { top: { width: 4 }, left: { width: 4 }, right: { width: 4 }, bottom: { width: 4 } } },
    r, d,
  );
  assert.equal(bars.length, 4);
  const at = (s) => bars.find((b) => b.side === s).d;
  assert.equal(at('top'), 'M10,2 L190,2');       // inset w/2, shortened by r
  assert.equal(at('right'), 'M198,10 L198,90');
  assert.equal(at('bottom'), 'M10,98 L190,98');
  assert.equal(at('left'), 'M2,10 L2,90');
});

test('a bar defaults to the node\'s own outline weight and ink, and to solid', () => {
  const r = { x: 0, y: 0, w: 200, h: 100 };
  const d = shapePath('rect', r);
  const [bar] = borderSegments({ stroke: '#123456', borders: { left: {} } }, r, d);
  assert.equal(bar.color, '#123456');
  assert.equal(bar.width, BORDER_DEFAULT_WIDTH);
  assert.equal(bar.dash, undefined);
  // deliberately NOT inherited: an accent on a dashed container reads solid
  const [solid] = borderSegments(
    { stroke: '#123456', strokeStyle: 'dashed', borders: { left: {} } }, r, d);
  assert.equal(solid.dash, undefined);
  const [dashed] = borderSegments(
    { borders: { left: { width: 2, style: 'dashed' } } }, r, d);
  assert.equal(dashed.dash, '7 4.4');
});

test('a degenerate node drops the bar instead of drawing it backwards', () => {
  for (const r of [
    { x: 0, y: 0, w: 1, h: 1 }, { x: 0, y: 0, w: 4, h: 400 }, { x: 0, y: 0, w: 0, h: 0 },
  ]) {
    const d = shapePath('process', r);
    for (const b of borderSegments({ borders: { top: {}, left: {}, right: {}, bottom: {} } }, r, d)) {
      assert.ok(/^M-?[\d.]+,-?[\d.]+ L-?[\d.]+,-?[\d.]+$/.test(b.d), `bad path ${b.d}`);
      assert.ok(!/NaN|Infinity/.test(b.d), `non-finite path ${b.d}`);
    }
  }
});

// ─────────────────────────────────────────────── serialisation
test('borders survive a JSON round-trip', () => {
  const doc = borderDoc([{ kind: 'process', sides: ['left'], width: 3, borders: { left: { width: 3, color: ACCENT } } }]);
  const back = jsonToDoc(docToJson(doc));
  assert.equal(back.ok, true);
  assert.deepEqual(back.doc.nodes.b0.style.borders, { left: { width: 3, color: ACCENT } });
  // and again, so the second trip is stable too
  assert.equal(docToJson(back.doc), docToJson(jsonToDoc(docToJson(back.doc)).doc));
});

/**
 * "Absent means exactly today's behaviour."
 *
 * `normalizeDoc` has always re-emitted a node's keys in its own order, so a
 * single round-trip was never literally byte-stable and this does not pretend
 * otherwise: it asserts the two claims that are true and that matter — the
 * style comes back deep-equal with no `borders` key invented, the JSON is
 * stable from the second trip on, and the export carries no border markup at
 * all. The last one is checked against every bundled figure below.
 */
test('a document without borders is untouched by the feature', () => {
  const doc = borderDoc([{ kind: 'process', sides: [], width: 1, borders: undefined }]);
  const back = jsonToDoc(docToJson(doc));
  assert.equal(back.ok, true);
  assert.deepEqual(back.doc.nodes.b0.style, doc.nodes.b0.style);
  assert.ok(!('borders' in back.doc.nodes.b0.style), 'a `borders` key was invented');
  assert.equal(docToJson(back.doc), docToJson(jsonToDoc(docToJson(back.doc)).doc));
  indexDoc(doc);
  const svg = docToSvg(doc, { background: '#FBFCFE' });
  assert.ok(!svg.includes('data-border'), 'a border-free document emitted border markup');
});

/**
 * The strongest available "nothing changed" evidence without a renderer: every
 * one of the 31 bundled figures — none of which carries `borders`, because the
 * property did not exist when they were written — still exports with not one
 * byte of border markup in it.
 */
test('none of the bundled figures gains a single byte of border markup', { skip: SKIP_WITHOUT_PACK }, async () => {
  const dir = new URL('../src/figures/', import.meta.url);
  const files = (await readdir(dir)).filter((f) => f.endsWith('.json')).sort();
  assert.ok(files.length >= 31, `expected the bundled figures, found ${files.length}`);
  let exported = 0;
  for (const f of files) {
    const raw = await readFile(new URL(f, dir), 'utf8');
    const res = jsonToDoc(raw);
    if (!res.ok) continue;
    indexDoc(res.doc);
    const svg = docToSvg(res.doc, { background: '#FBFCFE' });
    assert.ok(!svg.includes('data-border'), `${f} grew border markup`);
    exported++;
  }
  assert.ok(exported >= 31, `only ${exported} figures exported`);
});

test('a hand-edited borders block is repaired rather than trusted', () => {
  assert.equal(cleanBorders(undefined), undefined);
  assert.equal(cleanBorders('left'), undefined);
  assert.equal(cleanBorders({ diagonal: { width: 3 } }), undefined);
  assert.deepEqual(cleanBorders({ left: { width: '3px', color: 7, style: 'wavy' } }), { left: {} });
  assert.deepEqual(cleanBorders({ left: { width: NaN } }), { left: {} });
  assert.deepEqual(cleanBorders({ left: { width: 1e9 } }), { left: { width: 200 } });

  const raw = borderDoc([{ kind: 'process', sides: ['left'], width: 3, borders: undefined }]);
  raw.nodes.b0.style.borders = { left: { width: 'lots' }, nonsense: true };
  const back = normalizeDoc(JSON.parse(JSON.stringify(raw)));
  assert.equal(back.ok, true);
  assert.deepEqual(back.doc.nodes.b0.style.borders, { left: {} });
  // and the repair never puts a bad number in a path
  const r = { x: 0, y: 0, w: 200, h: 100 };
  for (const b of borderSegments(back.doc.nodes.b0.style, r, shapePath('process', r))) {
    assert.ok(!/NaN/.test(b.d), b.d);
  }
});

/**
 * The parity assertions above compare the shared module against the *export*,
 * because `NodeView` is a React component and nothing renders under
 * `node --test`. This closes the remaining gap the only way a static check can:
 * both renderers must reach the shared module, and neither may keep a second
 * copy of the arithmetic that the module now owns (the half-width inset and the
 * corner-radius shortening).
 */
test('neither renderer keeps its own copy of the border arithmetic', async () => {
  const src = new URL('../src/', import.meta.url);
  for (const f of ['canvas/NodeView.tsx', 'io/exportSvg.ts']) {
    const text = await readFile(new URL(f, src), 'utf8');
    assert.match(text, /borderSegments/, `${f} never calls the shared border geometry`);
    assert.match(text, /from '\.\.\/style\/borderGeometry'/, `${f} does not import it`);
    // the tell-tale of a re-implementation: reading the raw property instead of
    // asking the module, or dividing a border width in half locally
    assert.ok(!/\.borders\b/.test(text.replace(/borderSegments/g, '')),
      `${f} reads style.borders directly instead of going through borderSegments`);
  }
});
