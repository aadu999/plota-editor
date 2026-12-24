/**
 * The editorial design rules (`src/layout/designRules.ts`): the connector
 * rules, the focal rule and the complexity budget of the MIT `diagram-design`
 * skill, restated in Plota's measures. Pinned: each rule fires on a drawing
 * built to break it and stays quiet on one built to keep it; the corner and
 * hop readers agree with the router's own path builder; the review's score
 * does not read them (they are a report, not a gate term).
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  designRules, cornerRadiiOfPath, cornerRadiiOfPolyline, hopsOfPath, diagramTypeOf, svgIsAccessible,
  nodeEmphasis, BUDGETS, RULE_KEYS,
} from '../src/layout/designRules.ts';
import { measureRoutedDesign } from '../src/layout/routedMetrics.ts';
import { pathWithJumps } from '../src/engine/routing.ts';
import { TERMS, PAGE_TERMS, DESIGN_TERMS, DESIGN_PAGE_TERMS, scoreDiagram } from '../tools/review/score.mjs';
import { mermaidToDoc } from '../src/io/mermaid.ts';

const box = (id, x, y, w = 120, h = 56, kind = 'process', extra = {}) => ({ id, kind, x, y, w, h, text: id, ...extra });

test('design rules: a clean two-box drawing breaks nothing', () => {
  const r = designRules({
    nodes: [box('a', 0, 0), box('b', 300, 0)],
    edges: [{ id: 'e', from: 'a', to: 'b', label: 'Calls', pts: [{ x: 120, y: 28 }, { x: 300, y: 28 }], chip: { x: 190, y: 4, w: 40, h: 16 } }],
  });
  for (const k of RULE_KEYS) assert.equal(r.counts[k], 0, k);
  assert.deepEqual(r.labelGap, { onLine: 0, tight: 0, ok: 1, far: 0 });
  assert.deepEqual(r.advice, []);
});

test('design rules: labels — over 14 characters, on the line, too close', () => {
  const r = designRules({
    nodes: [box('a', 0, 0), box('b', 300, 0), box('c', 0, 200), box('d', 300, 200)],
    edges: [
      { id: 'e1', from: 'a', to: 'b', label: 'Validate payment token', pts: [{ x: 120, y: 28 }, { x: 300, y: 28 }], chip: { x: 180, y: 20, w: 60, h: 16 } },
      { id: 'e2', from: 'c', to: 'd', label: 'ok', pts: [{ x: 120, y: 228 }, { x: 300, y: 228 }], chip: { x: 200, y: 208, w: 20, h: 16 } },
    ],
  });
  assert.equal(r.counts.labelLong, 1);
  assert.equal(r.counts.labelOnLine, 1);
  assert.equal(r.counts.labelGapTight, 1);
  assert.match(r.advice.join(' '), /longer than 14 characters/);
});

test('design rules: parallel runs closer than 12 px, and a fan under 12 px on one face', () => {
  const r = designRules({
    nodes: [box('s', 0, 0, 120, 56), box('t1', 400, 0), box('t2', 400, 100)],
    edges: [
      { id: 'e1', from: 's', to: 't1', pts: [{ x: 120, y: 24 }, { x: 400, y: 24 }] },
      { id: 'e2', from: 's', to: 't2', pts: [{ x: 120, y: 32 }, { x: 300, y: 32 }, { x: 300, y: 128 }, { x: 400, y: 128 }] },
    ],
  });
  assert.equal(r.counts.parallelClose, 1);
  assert.equal(r.counts.fanTight, 1);
  // 14 px apart (the router's LANE_PITCH) keeps both rules
  const ok = designRules({
    nodes: [box('s', 0, 0, 120, 56), box('t1', 400, 0), box('t2', 400, 100)],
    edges: [
      { id: 'e1', from: 's', to: 't1', pts: [{ x: 120, y: 21 }, { x: 400, y: 21 }] },
      { id: 'e2', from: 's', to: 't2', pts: [{ x: 120, y: 35 }, { x: 300, y: 35 }, { x: 300, y: 128 }, { x: 400, y: 128 }] },
    ],
  });
  assert.equal(ok.counts.parallelClose, 0);
  assert.equal(ok.counts.fanTight, 0);
});

test('design rules: a crossing needs a hop; a diagonal and a port on a corner are flagged', () => {
  const nodes = [box('a', 0, 100, 60, 40), box('b', 400, 100, 60, 40), box('c', 200, 0, 60, 40), box('d', 200, 300, 60, 40)];
  const h = { id: 'h', from: 'a', to: 'b', pts: [{ x: 60, y: 120 }, { x: 400, y: 120 }] };
  const v = { id: 'v', from: 'c', to: 'd', pts: [{ x: 230, y: 40 }, { x: 230, y: 300 }] };
  assert.equal(designRules({ nodes, edges: [h, v] }).counts.crossingUnhopped, 1);
  assert.equal(designRules({ nodes, edges: [{ ...h, hops: [{ x: 230, y: 120 }] }, v] }).counts.crossingUnhopped, 0);
  const diag = designRules({ nodes, edges: [{ id: 'g', from: 'a', to: 'd', pts: [{ x: 60, y: 120 }, { x: 200, y: 320 }] }] });
  assert.equal(diag.counts.diagonal, 1);
  const straight = { id: 'g', from: 'a', to: 'd', pts: [{ x: 60, y: 120 }, { x: 200, y: 320 }], orthogonal: false };
  assert.equal(designRules({ nodes, edges: [straight] }).counts.diagonal, 0, 'a straight connector is meant to slant');
  const corner = designRules({ nodes, edges: [{ id: 'k', from: 'a', to: 'b', pts: [{ x: 60, y: 103 }, { x: 400, y: 103 }] }] });
  assert.equal(corner.counts.portNearCorner, 2);
});

test('design rules: elbow radii read from a path agree with the router\'s own corner rule', () => {
  const pts = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 10 }, { x: 200, y: 10 }, { x: 200, y: 200 }];
  const d = pathWithJumps(pts, []);
  assert.deepEqual(cornerRadiiOfPath(d), cornerRadiiOfPolyline(pts));
  assert.deepEqual(cornerRadiiOfPolyline(pts), [5, 5, 9]);
  const r = designRules({ nodes: [], edges: [{ id: 'e', pts }] });
  assert.equal(r.counts.tightElbow, 1, 'the 10 px jog is drawn with r = 5');
  assert.deepEqual(cornerRadiiOfPath('M0,0 L100,0 L100,100'), [0], 'a square corner');
});

test('design rules: hops are read where the router splices them', () => {
  const pts = [{ x: 0, y: 50 }, { x: 200, y: 50 }];
  const d = pathWithJumps(pts, [[{ x: 100, y: 0 }, { x: 100, y: 100 }]]);
  assert.deepEqual(hopsOfPath(d), [{ x: 100, y: 50 }]);
});

test('design rules: the focal rule, shadows, radius and the budget', () => {
  const many = Array.from({ length: 11 }, (_, i) => box(`n${i}`, i * 200, 0, 120, 56, 'process', { emphasis: i < 3, shadow: i === 0, radius: i === 1 ? 14 : 6 }));
  const r = designRules({ nodes: many, edges: [] });
  assert.equal(r.focal, 3);
  assert.equal(r.counts.focalOver, 1);
  assert.equal(r.counts.shadow, 1);
  assert.equal(r.counts.radius, 1);
  assert.equal(r.counts.overBudget, 1);
  assert.deepEqual([r.budget.nodes, r.budget.maxNodes], [11, BUDGETS.diagram.nodes]);
  assert.match(r.advice[0], /overview \+ detail/);
  assert.match(r.advice[0], /remove\/merge test/);
});

test('design rules: a headline path is one accented element however many connectors it has', () => {
  const nodes = [box('a', 0, 0), box('b', 200, 0), box('c', 400, 0, 120, 56, 'process', { emphasis: true })];
  const edges = [
    { id: 'e1', from: 'a', to: 'b', pts: [{ x: 120, y: 28 }, { x: 200, y: 28 }], emphasis: true },
    { id: 'e2', from: 'b', to: 'c', pts: [{ x: 320, y: 28 }, { x: 400, y: 28 }], emphasis: true },
  ];
  assert.equal(designRules({ nodes, edges }).focal, 2, 'one shape + one path');
  assert.equal(designRules({ nodes, edges }).counts.focalOver, 0);
});

test('design rules: the split advice names the sections when there are frames', () => {
  const nodes = [box('A', 0, 0, 600, 400, 'group'), box('B', 700, 0, 600, 400, 'group')];
  for (let i = 0; i < 6; i++) nodes.push(box(`a${i}`, 20, 40 + i * 60, 120, 40, 'process', { parent: 'A' }), box(`b${i}`, 720, 40 + i * 60, 120, 40, 'process', { parent: 'B' }));
  const r = designRules({ nodes, edges: [] });
  assert.match(r.advice[0], /one shape per section \(A, B\)/);
});

test('design rules: the visual type picks the budget row', () => {
  assert.equal(diagramTypeOf([{ kind: 'lifeline' }, { kind: 'actor' }]), 'sequence');
  assert.equal(diagramTypeOf([{ kind: 'erdEntity' }]), 'er');
  assert.equal(diagramTypeOf([{ kind: 'cloudTile' }, { kind: 'process' }]), 'architecture');
  assert.equal(diagramTypeOf([{ kind: 'decision' }, { kind: 'process' }]), 'flowchart');
  assert.equal(diagramTypeOf([{ kind: 'process' }]), 'diagram');
});

test('design rules: emphasis is an accent, not the notation\'s own colours', () => {
  assert.equal(nodeEmphasis({ id: 'a', kind: 'end' }), false, 'a theme-green end is notation');
  assert.equal(nodeEmphasis({ id: 'a', kind: 'process', styleKey: 'focal' }), true);
  assert.equal(nodeEmphasis({ id: 'a', kind: 'process', style: { fill: '#E8590C' } }), true);
  assert.equal(nodeEmphasis({ id: 'a', kind: 'process', style: { fill: '#F5F5F5' } }), false, 'a pale grey is not an accent');
});

test('design rules: the accessible-SVG contract', () => {
  const good = '<svg viewBox="0 0 1 1" role="img" aria-labelledby="x-title x-desc"><title id="x-title">X</title><desc id="x-desc">A thing.</desc></svg>';
  assert.equal(svgIsAccessible(good), true);
  assert.equal(svgIsAccessible(good.replace('<title id="x-title">X</title>', '')), false);
  assert.equal(svgIsAccessible('<svg role="img" aria-label="X"></svg>'), false);
});

test('design rules: measured on a routed document; scored only through the review\'s design terms', () => {
  const r = mermaidToDoc('flowchart TD\n  a[Start] --> b{Valid?}\n  b -->|Yes| c[Save]\n  b -->|No| d[Reject the incoming request]\n');
  assert.ok(r.ok);
  const rep = measureRoutedDesign(r.doc);
  assert.equal(rep.type, 'flowchart');
  assert.equal(rep.budget.nodes, 4);
  assert.equal(rep.counts.overBudget, 0);
  assert.equal(rep.labelGap.onLine + rep.labelGap.tight + rep.labelGap.ok + rep.labelGap.far, 2);
  // the compiler's mirrored table (TERMS / PAGE_TERMS) never reads them
  const scored = new Set([...TERMS, ...PAGE_TERMS].map((t) => t.key));
  for (const k of RULE_KEYS) assert.ok(!scored.has(k), `${k} must not be a mirrored score term`);
  // the approved weights (2026-10-08); over-budget, label gap, shadow, radius, a11y stay at 0
  assert.deepEqual(DESIGN_TERMS.map((t) => [t.key, t.w]), [['crossingUnhopped', 1], ['fanTight', 0.5], ['parallelBand', 0.5], ['portNearCorner', 0.5], ['tightElbow', 0.25]]);
  assert.deepEqual(DESIGN_PAGE_TERMS.map((t) => t.key), ['labelLong', 'focalOver']);
  for (const k of ['overBudget', 'labelOnLine', 'labelGapTight', 'shadow', 'radius', 'a11y', 'parallelClose']) {
    assert.ok(![...DESIGN_TERMS, ...DESIGN_PAGE_TERMS].some((t) => t.key === k), `${k} is advice, not scored`);
  }
});

test('design rules: the review charges the approved weights', () => {
  const counts = Object.fromEntries(RULE_KEYS.map((k) => [k, 0]));
  const base = { id: 'x', edges: 10, crossings: { pairs: 0 }, defects: {} };
  const s = (c, parallel = { doubled: 0, band: 0 }) => scoreDiagram({ ...base, design: { counts: { ...counts, ...c }, parallel, instances: {} } }, null);
  assert.equal(s({}).penalty, 0);
  assert.equal(s({ crossingUnhopped: 1 }).penalty, 1);
  assert.equal(s({ fanTight: 2 }).penalty, 1);
  assert.equal(s({ portNearCorner: 1, tightElbow: 2 }).penalty, 1);
  assert.equal(s({ parallelClose: 3 }, { doubled: 2, band: 1 }).penalty, 0.5, 'only the 9–12 px band; 3–9 px is D1');
  assert.equal(s({ labelLong: 4 }).penalty, 0.4);
  assert.equal(s({ labelLong: 40 }).penalty, 1, 'capped at 1');
  assert.equal(s({ focalOver: 1 }).penalty, 0.3);
  assert.equal(s({ overBudget: 1, labelOnLine: 5, labelGapTight: 9, shadow: 3, radius: 4, a11y: 1 }).penalty, 0);
});

test('design rules: parallel pairs split into doubled (3–9 px, D1) and the 9–12 px band', () => {
  const mk = (gap) => designRules({
    nodes: [box('s', 0, 0, 120, 200), box('t1', 400, 0), box('t2', 400, 300)],
    edges: [
      { id: 'e1', from: 's', to: 't1', pts: [{ x: 120, y: 30 }, { x: 400, y: 30 }] },
      { id: 'e2', from: 's', to: 't2', pts: [{ x: 120, y: 30 + gap + 60 }, { x: 200, y: 30 + gap + 60 }, { x: 200, y: 30 + gap }, { x: 380, y: 30 + gap }, { x: 380, y: 330 }, { x: 400, y: 330 }] },
    ],
  }).parallel;
  assert.deepEqual(mk(6), { doubled: 1, band: 0 });
  assert.deepEqual(mk(10), { doubled: 0, band: 1 });
  assert.deepEqual(mk(14), { doubled: 0, band: 0 });
});
