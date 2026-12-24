// QUALITY-6: weights, cloud text room, attribute-less ERD entities, vibrant
// palette contrast.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { VIBRANT_THEMES, contrastRatio, hexToRgb, withPreset } from '../src/style/themes.ts';
import { THEME } from '../src/engine/theme.ts';
import { TECHNICAL_THEME, STENCIL_TITLE_KINDS } from '../src/engine/themeTechnical.ts';
import { SHAPES } from '../src/engine/shapes.ts';
import { ERD_SHAPES, erdEntitySize } from '../src/stencils/erd.ts';
import { indexDoc } from '../src/stencils/nodeContext.ts';
import { fitLabel } from '../src/stencils/geom.ts';
import { textWidth } from '../src/style/interMetrics.ts';
import { docToSvg } from '../src/io/exportSvg.ts';
import { mermaidToDoc } from '../src/io/mermaid.ts';

const hex = (c) => !!(c && hexToRgb(c));

test('vibrant palettes: words read at AA on their ground, faint connectors at 3:1', () => {
  for (const t of VIBRANT_THEMES) {
    for (const [k, s] of Object.entries(t.node)) {
      if (k.startsWith('fig') || (s.color && s.color === s.fill)) continue;
      const ground = hex(s.fill) ? s.fill : t.canvasBg;
      for (const ink of [s.color, s.bodyColor]) {
        if (!hex(ink)) continue;
        assert.ok(contrastRatio(ink, ground) >= 4.5, `${t.id} ${k}: ${ink} on ${ground} ${contrastRatio(ink, ground).toFixed(2)}`);
      }
    }
    for (const [k, s] of Object.entries(t.edge)) {
      if (hex(s.color)) assert.ok(contrastRatio(s.color, t.canvasBg) >= 4.5, `${t.id} edge ${k} caption`);
      if (hex(s.stroke)) assert.ok(contrastRatio(s.stroke, t.canvasBg) >= 3, `${t.id} edge ${k} line ${contrastRatio(s.stroke, t.canvasBg).toFixed(2)}`);
    }
  }
});

test('Technical: shape labels, icon captions and connector captions 500; stencil titles 600', () => {
  for (const k of ['process', 'database', 'icon', 'image', 'cloudTile']) assert.equal(TECHNICAL_THEME.node[k].fontWeight, 500, k);
  for (const [k, s] of Object.entries(TECHNICAL_THEME.edge)) assert.equal(s.fontWeight, 500, `edge ${k}`);
  for (const k of STENCIL_TITLE_KINDS) assert.equal(TECHNICAL_THEME.node[k].fontWeight, 600, k);
  // Classic is untouched, and a round trip gives the reference theme back
  for (const k of STENCIL_TITLE_KINDS) assert.equal(THEME.node[k], undefined);
  assert.deepEqual(withPreset(TECHNICAL_THEME, 'classic').node, THEME.node);
  const back = withPreset(THEME, 'technical');
  for (const k of STENCIL_TITLE_KINDS) assert.equal(back.node[k].fontWeight, 600, `swap ${k}`);
  // the exported entity name is drawn at 600
  const { doc } = mermaidToDoc('erDiagram\n  CUSTOMER ||--o{ ORDER : places\n  CUSTOMER {\n    string name\n  }');
  assert.match(docToSvg(doc), /\.t-erdEntity\s*\{ font:600 /);
});

test('cloud: the text box sits inside the outline, other shapes unchanged', () => {
  const r = { x: 0, y: 0, w: 200, h: 110 };
  const box = SHAPES.cloud.inset(r);
  // the outline's interior, sampled: x 0.247 w at y 0.30 h is the tightest corner
  assert.ok(box.x >= r.w * 0.26 && box.y >= r.h * 0.29, 'clear of the upper-left lobe');
  assert.ok(box.x + box.w <= r.w * 0.92 && box.y + box.h <= r.h * 0.75, 'inside the right and bottom');
  assert.deepEqual(SHAPES.process.inset(r), { x: 14, y: 10, w: 172, h: 90 });
});

test('an ERD entity with no attributes is a box for its name, not empty rows', () => {
  assert.deepEqual(erdEntitySize({ text: 'AUDIT_LOG', body: '' }).slice(1), [52]);
  assert.ok(erdEntitySize({ text: 'AUDIT_LOG', body: 'id' })[1] >= 90);
  const { doc } = mermaidToDoc('erDiagram\n  CUSTOMER ||--o{ ORDER : places\n  CUSTOMER {\n    string name\n  }');
  indexDoc(doc);
  const order = Object.values(doc.nodes).find((n) => n.text === 'ORDER');
  assert.ok(order && order.h <= 60, `ORDER is ${order?.h} tall`);
  const r = { x: order.x, y: order.y, w: order.w, h: order.h };
  assert.equal(ERD_SHAPES.erdEntity.decor(r), '', 'no dividers, no rows');
  const ins = ERD_SHAPES.erdEntity.inset(r);
  assert.ok(Math.abs(ins.y + 13 * 0.64 - (r.y + r.h / 2)) < 1.5, 'the name centred in the box');
  // an unresolved rect (a palette thumbnail) still shows the generic rows
  assert.notEqual(ERD_SHAPES.erdEntity.decor({ x: -999, y: -999, w: 220, h: 140 }), '');
});

test('stencil cell text is cut by its drawn width', () => {
  const s = 'VARCHAR(255) NOT NULL';
  const cut = fitLabel(s, 80, 11.5);
  assert.ok(textWidth(cut, 11.5, 400) <= 80, cut);
  assert.ok(cut.endsWith('…'));
  assert.equal(fitLabel('id', 80, 11.5), 'id');
});
