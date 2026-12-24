/**
 * The bundled cloud templates draw big icons.
 *
 * Reported three times, verbatim the third: "Also the template still has not
 * used bigger icons as i showed earlier" — and earlier, "it must appear with
 * big icons and the lable of the icon at the bottom right. the grouping and
 * group names and connectors are okay".
 *
 * `cloudTile` had been built and wired into the AI builder, which writes
 * `[shape: cloudTile]` into the DSL it emits. The gallery in
 * `src/dsl/templates.ts` writes only `[icon: aws-ec2]`, so every one of its
 * components kept coming out as the `card` the complaint was about: measured
 * on the three cloud templates, a 20×20 glyph in a ~200×80 box — 2.4 % of the
 * node. The default in `baseKind` is what actually decides that, so it is what
 * changed, and this file measures the outcome on the shipped templates rather
 * than on a synthetic node.
 *
 * The other half of the complaint — "the grouping and group names and
 * connectors are okay" — is a constraint, not an improvement: the counts and
 * the containment are asserted unchanged alongside the glyph size.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { TEMPLATES } from '../src/dsl/templates.ts';
import { codeToDoc } from '../src/dsl/index.ts';
import { docToCode } from '../src/dsl/generate.ts';
import { resolveIcon } from '../src/dsl/icons.ts';
import { docToSvg } from '../src/io/exportSvg.ts';
import { DEFAULT_EXPORT } from '../src/engine/types.ts';
import { iconTileIconBox, TILE_SIZE } from '../src/style/iconTileGeometry.ts';

const CLOUD = TEMPLATES.filter((t) => t.mode === 'cloud');
const build = (t) => codeToDoc(t.code, { icons: true }).doc;
const shapesOf = (doc) => Object.values(doc.nodes).filter((n) => !n.meta?.dslGroup);
const groupsOf = (doc) => Object.values(doc.nodes).filter((n) => n.meta?.dslGroup);
/** What `renderNode` writes for a number: 1 dp, trailing zeros gone. */
const num1 = (v) => v.toFixed(1).replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1');

test('the gallery still ships the three cloud templates this is about', () => {
  assert.deepEqual(CLOUD.map((t) => t.id).sort(),
    ['aws-three-tier', 'k8s-cluster', 'microservices-queue']);
});

test('every icon-bearing component of every cloud template is a tile, not a card', () => {
  for (const t of CLOUD) {
    const doc = build(t);
    const shapes = shapesOf(doc);
    assert.ok(shapes.length >= 10, `${t.id}: only ${shapes.length} components`);
    assert.equal(shapes.filter((n) => n.kind === 'card').length, 0,
      `${t.id}: the small-badge card is exactly what the user complained about`);
    for (const n of shapes) {
      if (!n.meta?.iconWord) continue;
      assert.equal(n.kind, 'cloudTile', `${t.id}/${n.id} is a ${n.kind}`);
      assert.deepEqual([n.w, n.h], TILE_SIZE,
        `${t.id}/${n.id} is ${n.w}×${n.h}, not the tile's natural size`);
    }
  }
});

test('the glyph gets 37 % of the tile, where the card gave it 2.4 %', () => {
  // The card measured on these very templates: a 20×20 badge in the 200×80
  // default box = 400 / 16 000 px² = 2.5 %; averaged over the 39 components of
  // the three templates it was 2.4 %.
  const CARD_FRACTION = 0.025;
  for (const t of CLOUD) {
    for (const n of shapesOf(build(t))) {
      if (n.kind !== 'cloudTile') continue;
      const g = iconTileIconBox(n);
      assert.ok(g.w >= 90, `${t.id}/${n.id}: glyph is only ${g.w.toFixed(1)} px across`);
      const fraction = (g.w * g.h) / (n.w * n.h);
      assert.ok(fraction > 0.36 && fraction < 0.38,
        `${t.id}/${n.id}: glyph is ${(fraction * 100).toFixed(1)} % of the node`);
      assert.ok(fraction > CARD_FRACTION * 10, 'the tile must be an order of magnitude better');
    }
  }
});

test('every glyph a cloud template asks for resolves to real artwork', () => {
  // `aws-alb` and `firewall` were the two suspected of falling back. They do
  // not: `aws-alb` is the baked Elastic Load Balancing mark and `firewall` is
  // a bundled Lucide shield, neither of them the generic vendor plate.
  const missing = [];
  for (const t of CLOUD) {
    for (const n of shapesOf(build(t))) {
      const word = n.meta?.iconWord;
      if (!word) continue;
      const icon = resolveIcon(word);
      if (!icon || icon.fallback) { missing.push(`${t.id}/${word}`); continue; }
      assert.ok(n.image?.src?.startsWith('data:image/svg+xml'),
        `${t.id}/${word}: no glyph on the node`);
    }
  }
  assert.deepEqual(missing, [], 'these icon words came back as stand-ins');
});

test('a tile keeps its caption inside its own box, so a frame can size around it', () => {
  for (const t of CLOUD) {
    const doc = build(t);
    for (const n of shapesOf(doc)) {
      if (n.kind !== 'cloudTile') continue;
      const g = iconTileIconBox(n);
      // glyph above, caption band below, both within the node rect: this is
      // what lets the grouping the user said was fine stay fine
      assert.ok(g.y >= n.y && g.y + g.h <= n.y + n.h, `${t.id}/${n.id}: glyph escapes the tile`);
      assert.ok(g.x >= n.x && g.x + g.w <= n.x + n.w, `${t.id}/${n.id}: glyph escapes the tile`);
      assert.ok(g.y + g.h < n.y + n.h - 20, `${t.id}/${n.id}: no room left for the caption`);
    }
  }
});

test('bigger tiles do not overlap, escape their group, or fall off the page', () => {
  for (const t of CLOUD) {
    const doc = build(t);
    const shapes = shapesOf(doc);
    for (let i = 0; i < shapes.length; i++) {
      for (let j = i + 1; j < shapes.length; j++) {
        const a = shapes[i];
        const b = shapes[j];
        const hit = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
        assert.ok(!hit, `${t.id}: ${a.id} overlaps ${b.id}`);
      }
    }
    for (const n of shapes) {
      const g = n.parent ? doc.nodes[n.parent] : undefined;
      if (!g) continue;
      assert.ok(n.x >= g.x && n.y >= g.y && n.x + n.w <= g.x + g.w && n.y + n.h <= g.y + g.h,
        `${t.id}: ${n.id} is outside ${g.id}`);
    }
    for (const n of Object.values(doc.nodes)) {
      assert.ok(n.x >= 0 && n.y >= 0 && n.x + n.w <= doc.width && n.y + n.h <= doc.height,
        `${t.id}: ${n.id} falls off the ${doc.width}×${doc.height} page`);
    }
  }
});

test('the grouping, the group names and the connectors are left exactly as they were', () => {
  // counted off the source text, which is what the user is looking at
  const expected = {
    'aws-three-tier': { groups: ['Edge', 'Application tier', 'Data tier', 'Operations'], edges: 13 },
    'microservices-queue': { groups: ['Request path', 'Event consumers', 'State'], edges: 12 },
    'k8s-cluster': { groups: ['Cluster', 'Platform services', 'Persistent state'], edges: 11 },
  };
  for (const t of CLOUD) {
    const doc = build(t);
    const want = expected[t.id];
    assert.deepEqual(groupsOf(doc).map((g) => g.text), want.groups, `${t.id}: group names`);
    assert.equal(Object.keys(doc.edges).length, want.edges, `${t.id}: connector count`);
    for (const g of groupsOf(doc)) {
      assert.equal(g.kind, 'group', `${t.id}: ${g.id} stopped being a container`);
    }
    for (const e of Object.values(doc.edges)) {
      assert.ok(doc.nodes[e.from.node] && doc.nodes[e.to.node],
        `${t.id}: connector ${e.id} lost an end`);
    }
  }
});

test('a tile is the default, so the round trip never has to write [shape: cloudTile]', () => {
  for (const t of CLOUD) {
    const doc = build(t);
    const code = docToCode(doc);
    assert.ok(!code.includes('shape: cloudTile'),
      `${t.id}: the generator spelled out a shape that is already the default`);
    const again = codeToDoc(code, { icons: true }).doc;
    const kinds = (d) => Object.values(d.nodes).map((n) => `${n.id}:${n.kind}`).sort();
    assert.deepEqual(kinds(again), kinds(doc), `${t.id}: kinds changed on the round trip`);
  }
});

test('the exporter draws the same big glyph the canvas does, on every template', () => {
  for (const t of CLOUD) {
    const doc = build(t);
    doc.exportOptions = { ...DEFAULT_EXPORT, includeHeader: false, includeFooter: false };
    const svg = docToSvg(doc, { background: '#FBFCFE' });
    for (const n of shapesOf(doc)) {
      if (n.kind !== 'cloudTile') continue;
      const box = iconTileIconBox(n);
      const at = svg.indexOf(`data-node-id="${n.id}"`);
      assert.ok(at > 0, `${t.id}: ${n.id} is missing from the export`);
      const g = svg.slice(at, svg.indexOf('</g>', at));
      assert.ok(g.includes(`width="${num1(box.w)}" height="${num1(box.h)}"`),
        `${t.id}/${n.id}: the exported glyph is not the size the canvas draws`);
    }
  }
});
