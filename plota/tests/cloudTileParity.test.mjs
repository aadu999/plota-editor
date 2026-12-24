/**
 * Canvas / export agreement for the `cloudTile` kind.
 *
 * The project's core invariant: `src/canvas/NodeView.tsx` (what you see) and
 * `src/io/exportSvg.ts` (what you get) must draw the same pixels. They manage
 * it by sharing pure geometry, never by duplicating arithmetic. The tile needs
 * two numbers no existing shared module provided — the glyph square and the
 * caption band — and both now come from `src/style/iconTileGeometry.ts`.
 *
 * This test asserts the link rather than assuming it. For every tile variant
 * it computes, exactly as `NodeView` does:
 *
 *   iconTileIconBox(rect)                → where the <image> goes
 *   labelGeometry(node, style, …)        → where the caption goes
 *
 * …then reads those numbers back out of the real exported SVG and requires
 * them to match. If either renderer ever grows its own copy of the tile
 * arithmetic, the numbers separate and this fails.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { docToSvg } from '../src/io/exportSvg.ts';
import { THEME } from '../src/engine/theme.ts';
import { DEFAULT_EXPORT } from '../src/engine/types.ts';
import { labelGeometry } from '../src/style/labelGeometry.ts';
import { shapePath, shapeInset, defaultSize } from '../src/engine/shapes.ts';
import {
  iconTileIconBox, iconTileLabelBox, iconTileLabelHeight,
  TILE_SIZE, TILE_ICON_MIN, TILE_LABEL_MIN, TILE_LABEL_MAX,
} from '../src/style/iconTileGeometry.ts';
import { cloudSketch } from '../src/ai/builders.ts';
import { codeToDoc } from '../src/dsl/index.ts';

/** What `renderNode` writes for a number: 1 dp, trailing zeros gone. */
const num1 = (v) => {
  const s = v.toFixed(1);
  return s.replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1');
};
/** What the rich label path writes: 2 dp, trailing zeros gone. */
const num2 = (v) => {
  const s = v.toFixed(2);
  return s.replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1');
};

const GLYPH =
  'data:image/svg+xml;charset=utf-8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22' +
  '%20viewBox%3D%220%200%2024%2024%22%3E%3Crect%20width%3D%2224%22%20height%3D%2224%22%2F%3E%3C%2Fsvg%3E';

/**
 * Every shape a tile is asked to take: the natural one, a squashed one, a very
 * wide one, one whose caption cannot fit and must be auto-fitted down, one with
 * no picture at all, and one carrying body copy.
 */
const VARIANTS = [
  { id: 'natural', w: TILE_SIZE[0], h: TILE_SIZE[1], text: 'API Gateway', image: true },
  { id: 'tiny', w: 80, h: 48, text: 'S3', image: true },
  { id: 'wide', w: 320, h: 150, text: 'Amazon CloudFront distribution', image: true },
  { id: 'tall', w: 120, h: 300, text: 'DynamoDB', image: true },
  { id: 'longLabel', w: 148, h: 164, text: 'Application Load Balancer', image: true },
  { id: 'noPicture', w: 148, h: 164, text: 'Service', image: false },
  { id: 'withBody', w: 180, h: 200, text: 'RDS (PostgreSQL)', body: 'Multi-AZ, encrypted', image: true },
];

function tileDoc() {
  const nodes = {};
  const order = [];
  VARIANTS.forEach((v, i) => {
    const id = `t_${v.id}`;
    nodes[id] = {
      id,
      kind: 'cloudTile',
      x: 40,
      y: 40 + i * 360,
      w: v.w,
      h: v.h,
      text: v.text,
      ...(v.body ? { body: v.body } : {}),
      styleKey: 'cloudTile',
      layer: 'base',
      ...(v.image
        ? { image: { src: GLYPH, fit: 'contain', alt: v.text, naturalW: 24, naturalH: 24 } }
        : {}),
    };
    order.push(id);
  });
  return {
    id: 'tiles', version: 1, title: 'Tiles', banner: false, note: '',
    width: 700, height: 40 + VARIANTS.length * 360 + 60,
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

// ───────────────────────────────────────────── the geometry itself
test('the tile hands the glyph the majority of the node, and the caption a band under it', () => {
  const r = { x: 0, y: 0, w: TILE_SIZE[0], h: TILE_SIZE[1] };
  const icon = iconTileIconBox(r);
  const label = iconTileLabelBox(r);
  assert.equal(icon.w, icon.h, 'the glyph box is square');
  // the whole point of the kind: 94.8² of 148×164 is 37.5 % of the node, where
  // the `card` it replaced gave a 20 px badge 2.5 % of a 200×80 box
  const share = (icon.w * icon.h) / (r.w * r.h);
  assert.ok(share > 0.35, `the glyph should own most of the tile, got ${(share * 100).toFixed(1)}%`);
  assert.ok(icon.y + icon.h <= label.y, 'the caption sits below the glyph, never over it');
  assert.ok(label.y + label.h <= r.y + r.h + 0.01, 'and inside the node, so layout can space it');
  assert.equal(Math.round(icon.x + icon.w / 2), Math.round(r.x + r.w / 2), 'glyph centred');
});

test('the tile geometry survives any size a drag can produce', () => {
  for (const r of [
    { x: 0, y: 0, w: 1, h: 1 }, { x: -50, y: 12, w: 80, h: 48 },
    { x: 0, y: 0, w: 600, h: 400 }, { x: 3, y: 3, w: 40, h: 900 },
  ]) {
    const icon = iconTileIconBox(r);
    const label = iconTileLabelBox(r);
    for (const [name, box] of [['icon', icon], ['label', label]]) {
      for (const k of ['x', 'y', 'w', 'h']) {
        assert.ok(Number.isFinite(box[k]), `${name}.${k} is not finite at ${r.w}×${r.h}`);
      }
      assert.ok(box.w > 0 && box.h > 0, `${name} is empty at ${r.w}×${r.h}`);
    }
    assert.ok(icon.w >= TILE_ICON_MIN, 'the glyph never collapses to nothing');
    const lh = iconTileLabelHeight(r);
    assert.ok(lh >= TILE_LABEL_MIN && lh <= TILE_LABEL_MAX, `caption band ${lh} out of bounds`);
  }
});

test('the shape registry routes the caption through the shared band', () => {
  const r = { x: 17, y: 29, w: 148, h: 164 };
  // `shapeInset` is what `labelGeometry` lays the caption out in, so this is
  // the hook that makes both renderers place the caption from one call
  assert.deepEqual(shapeInset('cloudTile', r), iconTileLabelBox(r));
  assert.deepEqual(defaultSize('cloudTile'), TILE_SIZE);
});

// ───────────────────────────────────────────── canvas ↔ export parity
test('every tile variant exports on exactly the pixels the canvas draws', () => {
  const doc = tileDoc();
  const svg = docToSvg(doc, { background: '#FBFCFE' });
  let checked = 0;
  const mismatches = [];

  for (const id of doc.order) {
    const n = doc.nodes[id];
    const g = groupFor(svg, id);
    const r = { x: n.x, y: n.y, w: n.w, h: n.h };
    const st = { ...THEME.node.cloudTile };

    // 1. the outline — the hover ring, selection ring and ports hang off it
    const d = shapePath('cloudTile', r, st.radius);
    if (!g.includes(`d="${d}"`)) mismatches.push(`${id}: outline`);
    checked++;

    // 2. the glyph square — this is the call NodeView makes
    if (n.image) {
      const box = iconTileIconBox(r);
      const want =
        `<image href="${n.image.src}" x="${num1(box.x)}" y="${num1(box.y)}" ` +
        `width="${num1(box.w)}" height="${num1(box.h)}" preserveAspectRatio="xMidYMid meet"/>`;
      if (!g.includes(want)) {
        mismatches.push(`${id}: glyph box\n  want ${want}\n  got  ${/<image[^>]*>/.exec(g)?.[0]}`);
      }
      checked++;
    }

    // 3. the caption — identical labelGeometry call to NodeView's
    const G = labelGeometry(n, st, {
      gutter: 0, canvasBg: THEME.canvasBg, explicitColour: false,
    });
    assert.ok(G.titleLines.length, `${id}: the tile laid out no caption at all`);
    const first = /<tspan x="(-?[\d.]+)" y="(-?[\d.]+)"/.exec(g);
    if (!first) mismatches.push(`${id}: no positioned caption tspan in the export`);
    else {
      if (first[1] !== num2(G.tx)) mismatches.push(`${id}: caption x ${first[1]} vs ${num2(G.tx)}`);
      if (first[2] !== num2(G.titleY)) {
        mismatches.push(`${id}: caption baseline ${first[2]} vs ${num2(G.titleY)}`);
      }
    }
    checked += 2;

    // 4. the solved caption size — auto-fit runs inside labelGeometry, so a
    //    renderer with its own shrink loop would disagree here first
    const size = /font-size:([\d.]+)px/.exec(g);
    if (!size) mismatches.push(`${id}: no font-size on the exported caption`);
    else if (Number(size[1]) !== Number(num2(G.titleSize))) {
      mismatches.push(`${id}: caption size ${size[1]} vs ${num2(G.titleSize)}`);
    }
    if (!g.includes(`text-anchor="${G.anchor}"`)) mismatches.push(`${id}: caption anchor`);
    checked += 2;

    if (G.bodyLines.length) {
      const ys = [...g.matchAll(/<tspan x="(-?[\d.]+)" y="(-?[\d.]+)"/g)].map((m) => m[2]);
      if (!ys.includes(num2(G.bodyY))) mismatches.push(`${id}: body baseline ${num2(G.bodyY)}`);
      checked++;
    }
  }

  assert.equal(mismatches.length, 0,
    `${mismatches.length} of ${checked} checks disagree:\n${mismatches.join('\n')}`);
  assert.ok(checked >= 40, `expected a real sweep, only made ${checked} checks`);
});

test('a tile exports under its own theme class, never the process fallback', () => {
  const doc = tileDoc();
  const svg = docToSvg(doc, { background: '#FBFCFE' });
  for (const id of doc.order) {
    assert.ok(groupFor(svg, id).includes('class="n n-cloudTile"'),
      `${id}: exported as something else — a plate would appear behind the glyph`);
  }
  assert.ok(svg.includes('.n-cloudTile'), 'no CSS class in the style block');
});

// ───────────────────────────────────────────── what the builder emits
test('the cloud builder now draws tiles, not captioned cards', () => {
  const sketch = cloudSketch('AWS serverless web site with user login and a database');
  const built = codeToDoc(sketch.dsl, { icons: true }).doc;
  const shapes = Object.values(built.nodes).filter((n) => n.kind !== 'group');
  assert.ok(shapes.length >= 6, `expected a real diagram, got ${shapes.length}`);
  const tiles = shapes.filter((n) => n.kind === 'cloudTile');
  assert.equal(shapes.filter((n) => n.kind === 'card').length, 0,
    'the small-badge card is what the user complained about; it must be gone');
  assert.ok(tiles.length >= shapes.length - 1,
    `${tiles.length} of ${shapes.length} components are tiles`);
  for (const t of tiles) {
    assert.ok(t.image?.src, `${t.text} has no glyph to be big`);
    const icon = iconTileIconBox({ x: t.x, y: t.y, w: t.w, h: t.h });
    assert.ok(icon.w >= 90, `${t.text}: glyph is only ${icon.w.toFixed(1)}px`);
  }
});

test('the whole generated diagram round-trips through the exporter with tiles intact', () => {
  const sketch = cloudSketch('Azure microservices with AKS, cosmos db, event hub and monitoring');
  const built = codeToDoc(sketch.dsl, { icons: true }).doc;
  built.exportOptions = { ...DEFAULT_EXPORT, includeHeader: false, includeFooter: false };
  const svg = docToSvg(built, { background: '#FBFCFE' });
  const tiles = Object.values(built.nodes).filter((n) => n.kind === 'cloudTile');
  assert.ok(tiles.length >= 5);
  for (const t of tiles) {
    const g = groupFor(svg, t.id);
    const box = iconTileIconBox({ x: t.x, y: t.y, w: t.w, h: t.h });
    assert.ok(g.includes(`width="${num1(box.w)}" height="${num1(box.h)}"`),
      `${t.text}: the exported glyph is not the size the canvas draws`);
  }
});
