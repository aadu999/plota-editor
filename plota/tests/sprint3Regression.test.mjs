import test from 'node:test';
import assert from 'node:assert/strict';
import { decidePipelineTidy } from '../src/layout/tidyPipeline.ts';
import { layoutFor, reflowForCanvas, tidyWholeDoc } from '../src/layout/tidyWhole.ts';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { applyPlan } from '../src/ai/ops.ts';
import { docToSvg } from '../src/io/exportSvg.ts';
import { DEFAULT_THEME } from '../src/engine/themeTechnical.ts';
import { improve } from '../src/layout/compiler/moves/search.ts';
import { semanticGraphOfDoc } from '../src/layout/compiler/ir/adapters.ts';
import { buildSolveState } from '../src/layout/compiler/state/build.ts';
import { searchObjective } from '../src/layout/compiler/moves/objective.ts';

function makeBaseDoc(nodes, edges, extra = {}) {
  return {
    id: 'doc_test',
    version: 1,
    title: 'Test',
    width: 1400,
    height: 900,
    nodes,
    edges,
    order: Object.keys(nodes),
    layers: [{ id: 'base', name: 'Base', visible: true, locked: false }],
    theme: DEFAULT_THEME,
    ...extra,
  };
}

test('decidePipelineTidy tidies a 0-crossing crooked flowchart instead of falsely returning Already tidy', () => {
  const nodes = {
    a: { id: 'a', kind: 'start', x: 50, y: 120, w: 120, h: 60, text: 'Start' },
    b: { id: 'b', kind: 'process', x: 400, y: 310, w: 140, h: 60, text: 'Validate' },
    c: { id: 'c', kind: 'end', x: 220, y: 500, w: 120, h: 60, text: 'Done' },
  };
  const edges = {
    e1: { id: 'e1', from: { node: 'a' }, to: { node: 'b' }, routing: 'orthogonal', styleKey: 'default', style: { end: 'arrow' } },
    e2: { id: 'e2', from: { node: 'b' }, to: { node: 'c' }, routing: 'orthogonal', styleKey: 'default', style: { end: 'arrow' } },
  };
  const doc = makeBaseDoc(nodes, edges);
  const res = tidyWholeDoc(doc);
  assert.notEqual(res.how, 'unchanged');
  assert.ok(res.changed.length > 0);
});

test('layoutFor propagates refusal on structured sequence diagrams and applyPlan logs refused', () => {
  const r = mermaidToDoc('sequenceDiagram\n  Alice->>Bob: hi\n  Bob-->>Alice: hello\n');
  assert.ok(r.ok);
  const pos = layoutFor(r.doc, { algorithm: 'layered' });
  assert.ok(pos && pos.refusal);
  const applied = applyPlan(r.doc, [{ op: 'auto_layout', args: { algorithm: 'layered' } }], { layout: layoutFor });
  assert.ok(applied.result.log.some((l) => l.includes('refused')));
});

test('improve terminates in 0 steps for 0, negative, and NaN budgets', () => {
  const nodes = {
    a: { id: 'a', kind: 'process', x: 50, y: 50, w: 120, h: 60, text: 'A' },
    b: { id: 'b', kind: 'process', x: 260, y: 50, w: 120, h: 60, text: 'B' },
  };
  const edges = {
    e1: { id: 'e1', from: { node: 'a' }, to: { node: 'b' }, routing: 'orthogonal', styleKey: 'default', style: { end: 'arrow' } },
  };
  const doc = makeBaseDoc(nodes, edges);
  const g = semanticGraphOfDoc(doc);
  const s = buildSolveState(g, doc, { measure: 'routes' });
  const obj = searchObjective(doc, s);
  for (const bad of [0, -5, Number.NaN, { steps: Number.NaN, routed: 10 }]) {
    const out = improve(s, obj, [], bad);
    assert.equal(out.steps, 0);
  }
});

test('docToSvg emits pure-CSS :has() cross-highlighting only when a legend is present', () => {
  const nodes = {
    a: { id: 'a', kind: 'process', x: 80, y: 80, w: 120, h: 60, text: 'Step' },
  };
  const noLegendSvg = docToSvg(makeBaseDoc(nodes, {}));
  assert.equal(noLegendSvg.includes('svg:has([data-legend-'), false);

  const withLegendSvg = docToSvg(makeBaseDoc(nodes, {}, { meta: { legend: [['process', 'Process step']] } }));
  assert.equal(withLegendSvg.includes('svg:has([data-legend-kind="process"]:hover)'), true);
  assert.equal(withLegendSvg.includes('data-legend-kind="process"'), true);
});

test('reflowForCanvas adapts LR diagram to TD when canvas is resized to portrait', () => {
  const nodes = {
    a: { id: 'a', kind: 'start', x: 60, y: 180, w: 120, h: 60, text: 'Start' },
    b: { id: 'b', kind: 'process', x: 320, y: 180, w: 140, h: 60, text: 'Middle' },
    c: { id: 'c', kind: 'end', x: 620, y: 180, w: 120, h: 60, text: 'End' },
  };
  const edges = {
    e1: { id: 'e1', from: { node: 'a' }, to: { node: 'b' }, routing: 'orthogonal', styleKey: 'default', style: { end: 'arrow' } },
    e2: { id: 'e2', from: { node: 'b' }, to: { node: 'c' }, routing: 'orthogonal', styleKey: 'default', style: { end: 'arrow' } },
  };
  const doc = makeBaseDoc(nodes, edges, { width: 520, height: 860, meta: { direction: 'LR' } });
  const changed = reflowForCanvas(doc);
  assert.equal(changed, true);
  assert.equal(doc.meta.direction, 'TD');
  assert.ok(Object.values(doc.nodes).every((n) => n.x + n.w <= doc.width - 16));
});
