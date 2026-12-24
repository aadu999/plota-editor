/**
 * Style presets (M15, principle P13): Technical is the default for new work,
 * Classic is the look every saved document already has, and switching
 * between them is exact.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { THEME } from '../src/engine/theme.ts';
import {
  DEFAULT_THEME, STENCIL_TITLE_KINDS, TECHNICAL, TECHNICAL_ID, TECHNICAL_THEME, SECTION_HUES_CLASSIC, SECTION_HUES_TECHNICAL,
  contrast, frameCapsOf, presetOf, setFrameCaps, technicalise,
} from '../src/engine/themeTechnical.ts';
import { BUILT_IN_THEMES, TEXT_KINDS, hexToHsl, restyleDoc, withPreset } from '../src/style/themes.ts';
import { emptyDoc } from '../src/engine/store.ts';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { codeToDoc } from '../src/dsl/index.ts';
import { TEMPLATES } from '../src/dsl/templates.ts';
import { docToJson, jsonToDoc } from '../src/io/serialize.ts';
import { docToSvg } from '../src/io/exportSvg.ts';
import { labelGeometry } from '../src/style/labelGeometry.ts';
import { shapePath } from '../src/engine/shapes.ts';
import { edgeLabelWeight } from '../src/style/edgeLabelGeometry.ts';

const SECTIONS = `flowchart LR
  subgraph Shop[Shopper]
    W[Web storefront] --> M[Mobile app]
  end
  subgraph Edge[Edge]
    C[CDN] --> G[API gateway]
  end
  subgraph Svc[Services]
    A[Auth service] --> O[Orders service]
  end
  M --> C
  G --> A
  G -->|No| O
`;

const num2 = (v) => v.toFixed(2).replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1');

// ───────────────────────────────────────── the default

test('new documents, Mermaid imports and code templates start Technical', () => {
  assert.equal(DEFAULT_THEME, TECHNICAL_THEME);
  assert.equal(presetOf(emptyDoc().theme), 'technical');
  assert.equal(presetOf(mermaidToDoc(SECTIONS).doc.theme), 'technical');
  assert.equal(presetOf(mermaidToDoc('sequenceDiagram\n  A->>B: hi\n').doc.theme), 'technical');
  for (const t of TEMPLATES) {
    const { doc } = codeToDoc(t.code);
    const fig = doc.meta?.dslDialect === 'figure';
    assert.equal(presetOf(doc.theme), fig ? 'classic' : 'technical', `${t.id}`);
  }
});

test('Classic is the reference theme exactly, and carries no preset field', () => {
  assert.equal(presetOf(THEME), 'classic');
  assert.equal('preset' in THEME, false);
  assert.equal(TECHNICAL_THEME.preset, 'technical');
  assert.equal(TECHNICAL_THEME.id, TECHNICAL_ID);
  // structure is the reference theme's, key for key
  // plus the stencil name bands Technical titles at 600 (QUALITY-6)
  assert.deepEqual(Object.keys(TECHNICAL_THEME.node), [...Object.keys(THEME.node), ...STENCIL_TITLE_KINDS]);
  assert.deepEqual(Object.keys(TECHNICAL_THEME.edge), Object.keys(THEME.edge));
});

// ───────────────────────────────────────── the Technical numbers

test('Technical draws hairlines, small medium type, no shadows, small corners', () => {
  const t = TECHNICAL_THEME;
  for (const [k, s] of Object.entries(t.node)) {
    if (k.startsWith('fig')) { assert.deepEqual(s, THEME.node[k], `${k}: the figure kit must not move`); continue; }
    assert.equal(s.shadow, false, `${k} casts a shadow`);
    if (s.strokeWidth !== undefined && s.strokeWidth > 0) assert.ok(s.strokeWidth <= 1.25, `${k} stroke ${s.strokeWidth}`);
    if (s.radius) assert.ok(s.radius <= 6, `${k} radius ${s.radius}`);
  }
  assert.equal(t.node.process.fontSize, 13);
  assert.equal(t.node.process.fontWeight, 500);
  assert.equal(t.node.process.strokeWidth, 1);
  assert.equal(t.node.process.radius, 4);
  for (const [k, s] of Object.entries(t.edge)) {
    assert.ok(s.strokeWidth <= 1.25, `${k} connector ${s.strokeWidth}`);
    if (s.fontSize !== undefined) assert.equal(edgeLabelWeight(s), 500, `${k} label weight`);
  }
  assert.equal(t.edge.default.strokeWidth, 1.25);
  assert.equal(t.edge.default.fontSize, 11);
  // frame titles: small, semibold, as written by default
  assert.equal(t.node.group.fontSize, TECHNICAL.frame.fontSize);
  assert.equal(t.node.group.fontWeight, 600);
  assert.equal(frameCapsOf(t), false);
});

test('Classic keeps the historic connector-label weight rule', () => {
  assert.equal(edgeLabelWeight(THEME.edge.default), 600);
  assert.equal(edgeLabelWeight(THEME.edge.message), 500);
  for (const s of Object.values(THEME.edge)) assert.equal(s.fontWeight, undefined);
});

test('Technical keeps every label at WCAG AA on its own fill, in every palette', () => {
  for (const base of BUILT_IN_THEMES) {
    const t = technicalise(base);
    for (const k of TEXT_KINDS) {
      const s = t.node[k];
      if (!s?.fill || s.fill === 'none' || !/^#[0-9a-f]{6}$/i.test(s.fill)) continue;
      // a label that already failed in the palette is that palette's business
      const before = contrast(base.node[k].color, base.node[k].fill);
      if (before < 4.5) continue;
      assert.ok(contrast(s.color, s.fill) >= 4.5, `${base.id}/${k} ${s.color} on ${s.fill}`);
    }
    const e = t.edge.default;
    assert.ok(contrast(e.color, t.canvasBg) >= 4.5 || contrast(base.edge.default.color, base.canvasBg) < 4.5,
      `${base.id} connector label`);
    // outlines stay a visible boundary (WCAG 1.4.11)
    const p = t.node.process;
    if (contrast(base.node.process.stroke, base.node.process.fill) >= 3) {
      assert.ok(contrast(p.stroke, p.fill) >= 3, `${base.id} process outline`);
    }
  }
});

// ───────────────────────────────────────── switching

test('Technical → Classic gives back the reference theme byte for byte, and back again', () => {
  assert.deepEqual(withPreset(TECHNICAL_THEME, 'classic'), THEME);
  assert.deepEqual(withPreset(THEME, 'technical'), TECHNICAL_THEME);
  for (const base of BUILT_IN_THEMES) {
    const t = withPreset(base, 'technical');
    assert.equal(presetOf(t), 'technical');
    assert.deepEqual(withPreset(t, 'classic'), base, `${base.id} does not round-trip`);
  }
});

test('a key the user changed keeps its colours across a switch', () => {
  const t = structuredClone(TECHNICAL_THEME);
  t.node.process = { ...t.node.process, fill: '#FFEEDD', stroke: '#AA5500' };
  const c = withPreset(t, 'classic');
  assert.equal(c.node.process.fill, '#FFEEDD');
  assert.equal(c.node.process.stroke, '#AA5500');
  assert.equal(c.node.process.fontSize, THEME.node.process.fontSize);
  assert.equal(c.node.process.shadow, THEME.node.process.shadow);
  // untouched keys are exactly Classic
  assert.deepEqual(c.node.decision, THEME.node.decision);
});

test('the small-capitals frame-title option is its own choice and survives a switch', () => {
  const on = setFrameCaps(TECHNICAL_THEME, true);
  assert.equal(on.node.group.textCase, 'upper');
  assert.equal(on.node.group.fontSize, TECHNICAL.frameCaps.fontSize);
  assert.equal(on.node.group.letterSpacing, TECHNICAL.frameCaps.letterSpacing);
  assert.deepEqual(setFrameCaps(on, false), TECHNICAL_THEME);
  const classicOn = withPreset(on, 'classic');
  assert.equal(frameCapsOf(classicOn), true);
  assert.deepEqual(setFrameCaps(classicOn, false), THEME);
});

// ───────────────────────────────────────── section links

test('section links are tinted, not saturated, in Technical — and move with the preset', () => {
  for (const c of SECTION_HUES_TECHNICAL) {
    assert.ok(hexToHsl(c).s <= 0.35, `${c} is saturated`);
    assert.ok(contrast(c, TECHNICAL_THEME.canvasBg) >= 3, `${c} disappears on the canvas`);
  }
  const { doc } = mermaidToDoc(SECTIONS);
  // sectionHue is the section's index since 5b7e25d, so section 0 is a real
  // (falsy) value: test for presence, as remapSectionHues does
  const tinted = Object.values(doc.edges).filter((e) => e.meta?.sectionHue !== undefined);
  assert.ok(tinted.length >= 2, 'no connector between sections was tinted');
  for (const e of tinted) assert.ok(SECTION_HUES_TECHNICAL.includes(e.style.stroke), e.style.stroke);
  // a Yes/No connector keeps its meaning's colour
  const no = Object.values(doc.edges).find((e) => e.label === 'No');
  assert.equal(no.meta?.sectionHue, undefined);
  restyleDoc(doc, 'classic');
  for (const e of tinted) assert.ok(SECTION_HUES_CLASSIC.includes(doc.edges[e.id].style.stroke));
  assert.deepEqual(doc.theme, THEME);
});

// ───────────────────────────────────────── saved documents

test('a saved Classic document reloads Classic; a Technical one reloads Technical', () => {
  const classic = { ...emptyDoc(), theme: THEME };
  const back = jsonToDoc(docToJson(classic));
  assert.ok(back.ok);
  assert.deepEqual(back.doc.theme, THEME);
  assert.equal(presetOf(back.doc.theme), 'classic');
  const tech = jsonToDoc(docToJson(emptyDoc()));
  assert.ok(tech.ok);
  assert.equal(presetOf(tech.doc.theme), 'technical');
  assert.deepEqual(tech.doc.theme, TECHNICAL_THEME);
  // a file with no theme at all was drawn on the reference theme
  const raw = JSON.parse(docToJson(emptyDoc()));
  delete raw.theme;
  assert.deepEqual(jsonToDoc(JSON.stringify(raw)).doc.theme, THEME);
});

test('an imported chart switched to Classic exports exactly as a Classic import', () => {
  // the drawing does not depend on how the document got to Classic
  const a = mermaidToDoc(SECTIONS).doc;
  restyleDoc(a, 'classic');
  const b = structuredClone(a);
  b.theme = structuredClone(THEME);
  assert.equal(docToSvg(a), docToSvg(b));
});

// ───────────────────────────────────────── canvas / export parity

for (const caps of [false, true]) {
  test(`frame titles ${caps ? 'in small capitals' : 'as written'}: the export sets them where the canvas does`, () => {
    const doc = mermaidToDoc(SECTIONS).doc;
    if (caps) doc.theme = setFrameCaps(doc.theme, true);
    const svg = docToSvg(doc);
    for (const n of Object.values(doc.nodes).filter((x) => x.kind === 'group')) {
      const s = { ...doc.theme.node[n.styleKey ?? n.kind], ...(n.style ?? {}) };
      // exactly the call NodeView makes
      const G = labelGeometry(n, s, { gutter: 0, canvasBg: doc.theme.canvasBg, explicitColour: n.style?.color !== undefined });
      const text = G.titleLines[0].map((r) => r.text).join('');
      assert.equal(text, caps ? n.text.toUpperCase() : n.text);
      const span = `<tspan x="${num2(G.tx)}" y="${num2(G.titleY)}">${text}</tspan>`;
      assert.ok(svg.includes(span), `${n.id}: export does not set "${text}" at ${G.tx},${G.titleY}`);
      assert.ok(svg.includes(`font-size:${num2(G.titleSize)}px;font-weight:${s.fontWeight}`), `${n.id}: size/weight`);
      assert.ok(svg.includes(`letter-spacing:${num2(G.letterSpacing)}px`), `${n.id}: tracking`);
    }
  });
}

test('section frames take the theme\'s corner, on the canvas and in the export (decision 2)', () => {
  for (const [preset, want] of [['technical', 6], ['classic', 12]]) {
    const doc = mermaidToDoc(SECTIONS).doc;
    if (preset === 'classic') restyleDoc(doc, 'classic');
    const svg = docToSvg(doc);
    const frames = Object.values(doc.nodes).filter((x) => x.kind === 'group');
    assert.ok(frames.length >= 3);
    for (const n of frames) {
      const s = { ...doc.theme.node[n.styleKey ?? n.kind], ...(n.style ?? {}) };
      assert.equal(s.radius, want, `${preset} theme states the frame corner`);
      // exactly the call NodeView makes
      const d = shapePath(n.kind, { x: n.x, y: n.y, w: n.w, h: n.h }, s.radius);
      assert.match(d, new RegExp(`A${want},${want} `), `${preset}: ${n.id} drawn at r = ${want}`);
      const g = new RegExp(`data-node-id="${n.id}"[^>]*><path d="([^"]+)"`).exec(svg);
      assert.ok(g, `${n.id} exported`);
      assert.match(g[1], new RegExp(`A${want},${want} `), `${preset}: ${n.id} exported at r = ${want}`);
    }
  }
  assert.equal(TECHNICAL_THEME.node.plane.radius, 6);
  assert.match(shapePath('plane', { x: 0, y: 0, w: 200, h: 100 }, TECHNICAL_THEME.node.plane.radius), /A6,6 /);
  assert.match(shapePath('plane', { x: 0, y: 0, w: 200, h: 100 }, THEME.node.plane.radius), /A12,12 /);
});

// ───────────────────────────────────────── the picker's actions

test('switching style is one undoable step, and the palette picker keeps the style', async () => {
  const { useEditor } = await import('../src/engine/store.ts');
  const { applyStylePreset, applyTheme, applyFrameCaps } = await import('../src/style/themes.ts');
  useEditor.getState().loadDoc(mermaidToDoc(SECTIONS).doc);
  applyStylePreset('classic');
  assert.deepEqual(useEditor.getState().doc.theme, THEME);
  useEditor.getState().undo();
  assert.deepEqual(useEditor.getState().doc.theme, TECHNICAL_THEME);
  applyTheme('citrus-pop');
  assert.equal(presetOf(useEditor.getState().doc.theme), 'technical');
  assert.equal(useEditor.getState().doc.theme.id, 'citrus-pop');
  applyFrameCaps(true);
  assert.equal(frameCapsOf(useEditor.getState().doc.theme), true);
  useEditor.getState().undo();
  assert.equal(frameCapsOf(useEditor.getState().doc.theme), false);
});
