/**
 * VISUAL-1 (PROGRESS.md): the recurring look defects found by rendering the
 * review set to PNG and reading the pictures, each pinned at its source.
 *
 *  1. stencil kinds with no theme entry (UML class, ERD entity) exported in the
 *     reference theme's Classic type and shadows while the canvas drew the
 *     document's own style — canvas ↔ export parity;
 *  2. Mermaid class members were never drawn (body handed to a stencil that
 *     drew only dividers), and the name band struck through the name;
 *  3. connector-label chips inside a tinted frame were page-coloured patches;
 *  4. the watermark's words ran back into its mark on every export;
 *  5. a sequence fragment's operator tab was a 160 px solid bar, its type size
 *     followed the frame height, and on a light tab (Midnight) the white word
 *     vanished;
 *  6. component stubs were solid grey blocks;
 *  7. the ERD key chip touched the attribute name, and the muted type ink was
 *     4.4:1 on white;
 *  8. Technical's `thin` connector was 1.75:1 on the canvas.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import docToSvg from '../src/io/exportSvg.ts';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { FIXTURES } from './conformanceFixtures.mjs';
import { BUILT_IN_THEMES, withPreset, restyleDoc } from '../src/style/themes.ts';
import { contrast, technicalise } from '../src/engine/themeTechnical.ts';
import { groundUnder } from '../src/colour/transparency.ts';
import { memberRows, MEMBER_HEAD } from '../src/stencils/uml.ts';
import { fragmentTag } from '../src/engine/shapes.ts';
import { textWidth } from '../src/style/interMetrics.ts';
import { WATERMARK_GAP, WATERMARK_MARK_SIZE } from '../src/branding/watermark.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(path.join(here, '..', p), 'utf8');

const docOf = (key) => {
  const r = mermaidToDoc(FIXTURES[key].src);
  assert.ok(r.ok, r.error);
  return r.doc;
};
const nodeGroup = (svg, id) => svg.split(`<g data-node-id="${id}"`)[1].split('</g><g data-')[0];

test('a stencil kind with no theme entry exports in the document style, as the canvas draws it', () => {
  for (const key of ['class', 'erd']) {
    const doc = docOf(key);
    assert.equal(doc.theme.preset, 'technical');
    const svg = docToSvg(doc);
    for (const n of Object.values(doc.nodes)) {
      if (n.kind !== 'umlClass' && n.kind !== 'erdEntity') continue;
      // Technical's entry for these kinds is `process` with the title at 600
      // (QUALITY-6); everything else still comes from the document's process
      const p = doc.theme.node.process;
      assert.deepEqual(doc.theme.node[n.kind], { ...p, fontWeight: 600 }, `${n.kind}: process with a 600 title`);
      const g = nodeGroup(svg, n.id);
      assert.ok(!g.includes('filter="url(#shadow)"'), `${key}/${n.id}: Technical has no shadows`);
      assert.ok(g.includes(`font-size:${p.fontSize}px;font-weight:600`),
        `${key}/${n.id}: title not in the document's process type at 600 (${p.fontSize}px)`);
    }
  }
  // the canvas resolves the same way: key, kind, then the document's process
  assert.match(read('src/canvas/NodeView.tsx'), /theme\.node\[n\.styleKey \?\? n\.kind\] \?\? theme\.node\[n\.kind\] \?\? theme\.node\.process/);
});

test('an imported class shows every member, in its own row, under a name band that holds the name', () => {
  const doc = docOf('class');
  const svg = docToSvg(doc);
  for (const n of Object.values(doc.nodes)) {
    const members = (n.body ?? '').split('\n').filter((l) => l.trim() && !/^\s*--+\s*$/.test(l));
    const g = nodeGroup(svg, n.id);
    const rows = memberRows(n, n.body);
    assert.ok(rows.headH >= 13 * 1.6, `${n.id}: name band ${rows.headH} px is shorter than a 13 px name needs`);
    for (const m of members) {
      const esc = m.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
      const t = g.match(new RegExp(`<text x="[^"]+" y="([^"]+)"[^>]*fill="([^"]+)"[^>]*>${esc.replace(/[()*+?.[\]]/g, '\\$&')}</text>`));
      assert.ok(t, `${n.id}: member "${m}" is not drawn`);
      assert.notEqual(t[2], 'none');
      const y = Number(t[1]);
      assert.ok(y > n.y + rows.headH && y <= n.y + n.h - 2, `${n.id}: "${m}" at ${y} is outside its compartment`);
      assert.ok(contrast(t[2], '#FFFFFF') >= 4.5, `${n.id}: member ink ${t[2]} under AA on white`);
    }
  }
  assert.equal(MEMBER_HEAD, 28);
});

test('a connector label inside a tinted frame is chipped in the frame tint, on screen and in the file', () => {
  const doc = docOf('stateComposite');
  const svg = docToSvg(doc);
  const frame = Object.values(doc.nodes).find((n) => n.kind === 'group');
  const tint = doc.theme.node.group.fill;
  assert.notEqual(tint.toUpperCase(), doc.theme.canvasBg.toUpperCase());
  let inside = 0;
  for (const m of svg.matchAll(/<g data-edge-label="[^"]*"><rect x="([\d.-]+)" y="([\d.-]+)" width="([\d.]+)" height="([\d.]+)" rx="3" class="e-lbl-bg"( style="fill:([^";]+)")?/g)) {
    const r = { x: +m[1], y: +m[2], w: +m[3], h: +m[4] };
    const within = r.x >= frame.x && r.y >= frame.y && r.x + r.w <= frame.x + frame.w && r.y + r.h <= frame.y + frame.h;
    assert.equal(groundUnder(doc, r).toUpperCase(), (within ? tint : doc.theme.canvasBg).toUpperCase());
    if (within) { inside++; assert.equal(m[6]?.toUpperCase(), tint.toUpperCase(), 'the export chip is not the frame tint'); }
    else assert.equal(m[6], undefined);
  }
  assert.ok(inside >= 2, 'expected the composite state labels inside the frame');
  // the override is inline style: an attribute would lose to the class's CSS fill
  assert.ok(!/class="e-lbl-bg" fill=/.test(svg));
  // the canvas paints its chip from the same helper
  assert.match(read('src/canvas/EdgeView.tsx'), /edgeChipPaint\(s, chip && groundAt \? groundAt\(chip\.rect\) : theme\.canvasBg\)/);
  assert.match(read('src/canvas/Canvas.tsx'), /groundUnder\(doc, r\)/);
});

test('the watermark words are held to the room measured for them, clear of the mark', () => {
  const svg = docToSvg(docOf('flowchart'));
  const wm = svg.split('data-part="watermark"')[1];
  const mark = wm.match(/<svg x="([\d.]+)"/);
  const text = wm.match(/<text x="([\d.]+)" y="[\d.]+" textLength="([\d.]+)" lengthAdjust="spacingAndGlyphs"/);
  assert.ok(mark && text, 'watermark text is not pinned to its measured width');
  assert.ok(Math.abs(Number(text[1]) - (Number(mark[1]) + WATERMARK_MARK_SIZE + WATERMARK_GAP)) < 0.02);
  assert.ok(!/text-anchor="end"[^>]*>Made with Plota/.test(svg));
});

test('a fragment tab fits its operator word, in one type size, legible in every palette', () => {
  const doc = docOf('sequenceFull');
  const frags = Object.values(doc.nodes).filter((n) => n.kind === 'fragment' && n.styleKey !== 'operand');
  assert.ok(frags.length >= 2);
  const sizes = new Set();
  for (const n of frags) {
    const t = fragmentTag(n, n.text);
    sizes.add(t.fs);
    const ink = textWidth(t.tag, t.fs, true) + 0.8 * (t.tag.length - 1);
    assert.ok(t.textX - n.x + ink <= t.w - t.slope + 0.01, `${n.id}: "${t.tag}" spills out of its tab`);
    assert.ok(t.w <= ink + t.fs * 2 + t.slope, `${n.id}: tab ${t.w.toFixed(1)} px is far wider than "${t.tag}"`);
  }
  assert.equal(sizes.size, 1, 'operator words drawn at different sizes');
  for (const base of BUILT_IN_THEMES) {
    for (const theme of [base, withPreset(base, 'technical')]) {
      const d = { ...doc, theme };
      const svg = docToSvg(d);
      const tab = svg.match(/\.frag-tab\s*\{ fill:([^;]+);/)[1];
      const txt = svg.match(/\.frag-txt\s*\{[^}]*fill:([^;]+);/)[1];
      assert.ok(contrast(tab, txt) >= 4.5, `${theme.id}: tab word ${txt} on ${tab} is ${contrast(tab, txt).toFixed(2)}:1`);
    }
  }
});

test('component stubs are outlined, not solid blocks', () => {
  const svg = docToSvg(docOf('c4'));
  assert.ok(!/fill="currentColor" opacity="\.85"/.test(svg));
  assert.match(svg, /rx="1\.5" fill="#[0-9A-Fa-f]{6}" stroke="currentColor" stroke-width="1"\/>/);
});

test('ERD rows: the key chip clears the name, and every row reads at AA in every palette', () => {
  const doc = docOf('erd');
  for (const base of BUILT_IN_THEMES) {
    for (const theme of [base, withPreset(base, 'technical')]) {
      const svg = docToSvg({ ...doc, theme });
      for (const g of svg.split('data-kind="erdEntity"').slice(1)) {
        const body = g.split('</g><g data-')[0];
        const fill = (theme.node.erdEntity ?? theme.node.process).fill;
        for (const m of body.matchAll(/<text [^>]*fill="(#[0-9A-Fa-f]{6})"[^>]*data-erd-part="(name|type|marker)"/g)) {
          assert.ok(contrast(m[1], fill) >= 4.5, `${theme.id}: ERD ${m[2]} ${m[1]} on ${fill} is ${contrast(m[1], fill).toFixed(2)}:1`);
        }
        const chip = body.match(/<rect x="([\d.]+)" y="[\d.]+" width="([\d.]+)"[^>]*data-erd-part="chip"/);
        const name = body.match(/<text x="([\d.]+)"[^>]*data-erd-row="0" data-erd-part="name"/);
        if (chip && name) assert.ok(Number(name[1]) - (Number(chip[1]) + Number(chip[2])) >= 4, 'the key chip touches the name');
      }
    }
  }
});

test('Technical connectors, `thin` included, read at 3:1 or better on the canvas in every palette', () => {
  for (const base of BUILT_IN_THEMES) {
    const t = technicalise(base);
    for (const [k, s] of Object.entries(t.edge)) {
      if (!s.stroke || !/^#[0-9a-f]{6}$/i.test(s.stroke)) continue;
      assert.ok(contrast(s.stroke, t.canvasBg) >= 3, `${base.id}/${k}: ${s.stroke} on ${t.canvasBg} is ${contrast(s.stroke, t.canvasBg).toFixed(2)}:1`);
    }
  }
});

test('no label ink leaves its shape, over the conformance set, the templates and the corpus', async () => {
  const { inkBand } = await import('../src/style/labelGeometry.ts');
  const { resolveNodeStyle } = await import('../src/engine/autosize.ts');
  const { indexDoc } = await import('../src/stencils/nodeContext.ts');
  const { FIXTURES: CORPUS } = await import('./corpus/fixtures.mjs');
  const { TEMPLATES } = await import('../src/dsl/templates.ts');
  const { codeToDoc } = await import('../src/dsl/index.ts');
  const SKIP = new Set(['group', 'plane', 'lane', 'fragment', 'lifeline', 'activation', 'icon', 'cloudTile', 'text', 'image', 'person', 'actor']);
  const docs = [
    ...Object.entries(FIXTURES).map(([k, f]) => [k, () => docOf(k)]),
    ...CORPUS.map((f) => [f.id, () => mermaidToDoc(f.src).doc]),
    ...TEMPLATES.map((t) => [t.id, () => codeToDoc(t.code).doc]),
  ];
  let seen = 0;
  for (const [id, mk] of docs) {
    const d = mk();
    indexDoc(d);
    for (const n of Object.values(d.nodes)) {
      if (SKIP.has(n.kind) || n.hidden) continue;
      const s = resolveNodeStyle(d.theme, n);
      if ((s.labelPlacement ?? 'inside') !== 'inside') continue;
      const b = inkBand(n, s, 0);
      if (!b) continue;
      seen++;
      const out = Math.max(n.x - b.x, b.x + b.w - (n.x + n.w), n.y - b.y, b.y + b.h - (n.y + n.h));
      assert.ok(out <= 1, `${id}/${n.id} (${n.kind}): "${n.text}" runs ${out.toFixed(1)} px out of its shape`);
    }
  }
  assert.ok(seen > 500, `only ${seen} labels measured`);
});

test('Classic keeps its look for everything VISUAL-1 did not find broken in it', () => {
  // a Classic document still resolves an unknown kind to its own process style,
  // which on the reference palette is the reference process style
  const doc = docOf('flowchart');
  restyleDoc(doc, 'classic');
  const svg = docToSvg(doc);
  assert.match(svg, /\.t-process\s*\{ font:700 15\.5px/);
});
