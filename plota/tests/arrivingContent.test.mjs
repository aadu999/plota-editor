/**
 * "Auto resize is still not happening for copilot generated or pasted content."
 *
 * The previous round added `growPageForNodes` and wired it into the two paste
 * paths I happened to be looking at. There are seven doors through which bulk
 * content arrives in this app, and five of them were missed — including BOTH
 * copilot apply paths, which is exactly what was reported. Patching the doors
 * one at a time is what produced that; this file is the structural fix.
 *
 * Every `mutate` that applies an op plan or merges a foreign document has to
 * grow the page for what it added. That is checked here against the source, so
 * door number eight cannot be added without it.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { growPageForApply, growPageForNodes, pageGrowthFor } from '../src/io/pageFit.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

/**
 * The doors, named. Each entry is a file, the call that brings content in, and
 * the growth call that must appear in the same `mutate`.
 */
const DOORS = [
  { file: 'src/ui/Shell.tsx', brings: 'mergeDiagramContent', what: 'paste of a foreign diagram (draw.io, Lucid, SVG, JSON)' },
  { file: 'src/ui/menuActions.ts', brings: 'cb.nodes', what: 'in-app copy/paste' },
  { file: 'src/ui/exporters.ts', brings: 'mergeDiagramContent', what: 'Mermaid paste and diagram import' },
  { file: 'src/ai/copilotStore.ts', brings: 'applyPlanTo', what: 'copilot apply, critique fix, and canvas quick actions' },
];

test('every door that brings content in also grows the page', () => {
  for (const door of DOORS) {
    const text = src(door.file);
    assert.ok(
      /growPageFor(Nodes|Apply)\(/.test(text),
      `${door.file} (${door.what}) brings content in and never grows the page — `
      + 'that is the reported bug, once per door',
    );
  }
});

test('no door applies a plan or merges a document without growing', () => {
  // the check that actually catches a NEW door: every call site of the two
  // content-bringing functions has a growth call within the same mutate block
  for (const file of ['src/ui/Shell.tsx', 'src/ui/exporters.ts', 'src/ai/copilotStore.ts']) {
    const text = src(file);
    const brings = [...text.matchAll(/\b(applyPlanTo|mergeDiagramContent)\(/g)];
    for (const m of brings) {
      // look behind as well as ahead: `growPageForApply(d, applyPlanTo(…))`
      // is one statement with the growth written first
      const window = text.slice(Math.max(0, m.index - 220), m.index + 400);
      assert.match(
        window, /growPageFor(Nodes|Apply)\(/,
        `${file}: a ${m[1]} call at offset ${m.index} has no growth beside it. `
        + 'Content arriving through it lands off the page and is clipped from every export.',
      );
    }
  }
});

test('the copilot path grows from what the plan actually added', () => {
  const text = src('src/ai/copilotStore.ts');
  assert.match(text, /growPageForApply\(d, res\)/,
    'the main apply uses the ApplyResult it already has');
  assert.equal(
    (text.match(/growPageForApply\(/g) ?? []).length, 3,
    'all three copilot doors — propose/apply, critique fix, and applyOpsNow — not just the loud one',
  );
});

// ───────────────────────────────────────────── the helper itself
test('growPageForApply is growPageForNodes over an ApplyResult', () => {
  const doc = {
    width: 1400, height: 900,
    nodes: { a: { id: 'a', x: 2400, y: 1200, w: 160, h: 70 } },
  };
  const grew = growPageForApply(doc, { addedNodes: ['a'] });
  assert.ok(grew, 'a node the plan added past the edge grows the sheet');
  assert.ok(doc.width >= 2560, 'and the document is updated in place');
});

test('a plan that added nothing does not touch the page', () => {
  const doc = { width: 1400, height: 900, nodes: {} };
  assert.equal(growPageForApply(doc, { addedNodes: [] }), null);
  assert.equal(growPageForApply(doc, undefined), null, 'a door with no result must not crash');
  assert.equal(growPageForApply(doc, null), null);
  assert.equal(doc.width, 1400);
});

test('a plan that only moved things is not growth', () => {
  // update_node moving a shape off the page is drift, and THE RULE in
  // pageFit.ts governs that deliberately — only arriving content skips it
  const doc = { width: 1400, height: 900, nodes: { a: { id: 'a', x: 3000, y: 20, w: 100, h: 50 } } };
  assert.equal(growPageForApply(doc, { addedNodes: [] }), null);
  assert.equal(doc.width, 1400);
});

test('growth measures the whole arriving block, not its first node', () => {
  const doc = {
    width: 1400, height: 900,
    nodes: {
      a: { id: 'a', x: 100, y: 100, w: 160, h: 70 },
      b: { id: 'b', x: 2600, y: 1400, w: 160, h: 70 },
    },
  };
  growPageForNodes(doc, ['a', 'b']);
  assert.ok(doc.width >= 2760 && doc.height >= 1470,
    'a copilot plan of twenty shapes must fit all twenty, not shape one');
});

test('the growth is idempotent, so repeated applies do not walk the page out', () => {
  const rect = { x: 2400, y: 1200, w: 160, h: 70 };
  const once = pageGrowthFor({ w: 1400, h: 900 }, rect);
  assert.equal(pageGrowthFor(once, rect), null);
});
