/**
 * Regressions from a whole-app defect hunt.
 *
 * Each test below is one bug that a Playwright run of the real editor caught,
 * stated here as the smallest deterministic assertion of the same thing, so it
 * costs nothing to keep and cannot be fixed by accident again.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { useEditor, emptyDoc } from '../src/engine/store.ts';
import { useDsl } from '../src/dsl/dslStore.ts';
import { templateById } from '../src/dsl/templates.ts';
import { codeToDoc } from '../src/dsl/index.ts';
import { docToSvg } from '../src/io/exportSvg.ts';
import { THEME } from '../src/engine/theme.ts';
import { DEFAULT_EXPORT } from '../src/engine/types.ts';
import { routeEdge } from '../src/engine/routing.ts';
import { labelPosFor } from '../src/routing/labels.ts';
import {
  EDGE_LABEL_BASELINE, EDGE_LABEL_LH, edgeLabelChip,
} from '../src/style/edgeLabelGeometry.ts';

// ── the inline text editor's unmount flush must not crash on a gone node ────
/**
 * Repro in the app: double-click a shape, type, then do anything that removes
 * that node without moving focus first (a page switch, a wholesale template
 * load, a delete driven from another panel). `TextEditor` flushes its draft
 * from its unmount handler, `updateNode` did `Object.assign(undefined, patch)`,
 * and the TypeError escaped a React commit and unmounted the entire canvas —
 * `.dg-svg` was gone and the editor was dead until reload.
 */
test('updateNode on a node that has already gone is a no-op, not a throw', () => {
  const ed = useEditor.getState();
  ed.loadDoc(emptyDoc('flush'));
  const id = useEditor.getState().addNode('rect', { x: 200, y: 200 }, 'A');
  const before = useEditor.getState().past.length;

  useEditor.getState().mutate('Delete', (d) => {
    delete d.nodes[id];
    d.order = d.order.filter((i) => i !== id);
  });

  assert.doesNotThrow(() => useEditor.getState().updateNode(id, { text: 'XYZ' }, 'Edit text'));
  // and it leaves no phantom entry on the undo stack
  assert.equal(useEditor.getState().past.length, before + 1, 'only the Delete should be recorded');
  assert.equal(useEditor.getState().doc.nodes[id], undefined);
});

// ── a replaced source gets its own page, an edited one only grows ───────────
/**
 * Repro in the app: Ctrl+K → "Incident response" (page 1050×2048, right for a
 * diagram 1968 tall), then Ctrl+K → "E-commerce data model". That diagram ends
 * at y=476 but stayed on the 2048-high sheet, so 62% of the exported SVG was
 * blank paper. `applyDoc` only ever grew the page.
 */
const pageAfter = (ids) => {
  useEditor.getState().loadDoc(emptyDoc('pages'));
  for (const id of ids) useDsl.getState().loadTemplate(id);
  const d = useEditor.getState().doc;
  return { w: d.width, h: d.height };
};

test('loading a template pages the document to that template, whatever came before', () => {
  const alone = pageAfter(['ecommerce-erd']);
  const after = pageAfter(['incident-response', 'ecommerce-erd']);
  assert.deepEqual(after, alone,
    `page after a tall template first was ${after.w}x${after.h}, alone it is ${alone.w}x${alone.h}`);

  // the template's own compiled page is the one that wins — taller only by
  // what moving its top row out from under the page's banner took
  const own = codeToDoc(templateById('ecommerce-erd').code).doc;
  assert.equal(alone.w, own.width);
  assert.ok(alone.h >= own.height && alone.h <= own.height + 60, `${alone.h} against ${own.height}`);
});

test('typing in the code pane still only ever grows the page', () => {
  useEditor.getState().loadDoc(emptyDoc('typing'));
  useDsl.getState().loadTemplate('incident-response');
  const tall = useEditor.getState().doc.height;
  // an edit to the source, not a replacement: the sheet must not shrink under
  // the caret while a shape is being renamed
  useDsl.getState().setCode(templateById('ecommerce-erd').code, 'you');
  useDsl.getState().applyNow();
  assert.equal(useEditor.getState().doc.height, tall);
});

// ── canvas and exporter draw the same connector-label chip ──────────────────
/**
 * Repro in the app: load the OAuth template and compare the live `<svg>` with
 * `docToSvg`. Every label chip sat 10px lower on screen than in the file, and
 * "POST /token (code + secret)" was 182.1 units wide on canvas against 161.6
 * in the export — the canvas sized its chip from `label.length * 6.3` and
 * centred it on the routed point instead of hanging it above the line.
 */
const chipDoc = () => {
  const d = emptyDoc('chips');
  d.autoPage = undefined;
  d.width = 1200; d.height = 600; d.banner = false;
  d.theme = THEME; d.exportOptions = { ...DEFAULT_EXPORT };
  const mk = (id, x, y) => ({
    id, kind: 'rect', x, y, w: 160, h: 60, text: id, styleKey: 'rect', layer: 'base',
  });
  d.nodes = { a: mk('a', 80, 120), b: mk('b', 760, 120), c: mk('c', 80, 400) };
  d.edges = {
    e1: { id: 'e1', from: { node: 'a' }, to: { node: 'b' }, routing: 'straight',
          label: 'POST /token (code + secret)', styleKey: 'default', layer: 'base' },
    e2: { id: 'e2', from: { node: 'a' }, to: { node: 'c' }, routing: 'straight',
          label: 'retry', styleKey: 'default', layer: 'base' },
  };
  d.order = ['a', 'b', 'c'];
  return d;
};

test('the exported connector-label chip is the shared chip, tspan for tspan', () => {
  const doc = chipDoc();
  const svg = docToSvg(doc);
  const edges = Object.values(doc.edges);

  for (const e of edges) {
    const pts = routeEdge(e, doc.nodes, { edges }).points;
    const t = labelPosFor(e, {
      edges, nodes: doc.nodes,
      points: (x) => routeEdge(x, doc.nodes, { edges }).points,
      metrics: () => ({ fs: 11.5, weight: 600 }),
    });
    const { rect, lines } = edgeLabelChip(pts, t, e.label, 11.5, 600);

    // the chip's own background rectangle, as the file writes it
    const bg = new RegExp(
      `<rect x="${rect.x.toFixed(1).replace(/\\.0$/, '')}`.replace(/([.*+?^${}()|[\]\\])/g, '\\$1'));
    assert.ok(svg.includes(`width="${round1(rect.w)}" height="${round1(rect.h)}" rx="3" class="e-lbl-bg"`),
      `no chip of ${rect.w}x${rect.h} in the export for "${e.label}"`);
    void bg;

    lines.forEach((l, i) => {
      const y = round1(rect.y + EDGE_LABEL_BASELINE + i * EDGE_LABEL_LH);
      const x = round1(rect.x + rect.w / 2);
      assert.ok(svg.includes(`<tspan x="${x}" y="${y}">${l}</tspan>`),
        `line "${l}" of "${e.label}" is not at ${x},${y} in the export`);
    });
  }
});

/** `num()` in the exporter: at most one decimal, no trailing ".0". */
function round1(v) {
  return String(Math.round(v * 10) / 10);
}

/**
 * The canvas half of the same defect. `EdgeView` is JSX, so rather than mount
 * React this asserts the link the fix rests on: both renderers take the chip
 * from `edgeLabelGeometry`, and neither keeps a private estimate of it. The
 * `* 6.3` below is the char-count width the canvas used to size its own chip
 * with; if it comes back, so does the 10px offset between screen and file.
 */
test('the canvas sizes its connector-label chip from the shared module', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const src = readFileSync(path.join(root, 'src/canvas/EdgeView.tsx'), 'utf8');
  assert.match(src, /edgeLabelChip\(/, 'EdgeView must take its chip from edgeLabelGeometry');
  assert.doesNotMatch(src, /\*\s*6\.3/, 'EdgeView must not estimate label width from a char count');
  const exp = readFileSync(path.join(root, 'src/io/exportSvg.ts'), 'utf8');
  assert.match(exp, /edgeLabelChip\(/, 'the exporter must take its chip from edgeLabelGeometry too');
});

test('the chip hangs above a horizontal run rather than straddling it', () => {
  const pts = [{ x: 0, y: 100 }, { x: 400, y: 100 }];
  const { rect } = edgeLabelChip(pts, 0.5, 'hello', 11.5, 600);
  assert.ok(rect.y + rect.h <= 100, `chip bottom ${rect.y + rect.h} should clear the line at y=100`);
});
