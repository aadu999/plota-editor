/**
 * Labels at their line (M18, L4 in docs/internal/architecture/90-quality-roadmap.md).
 *
 * A label lifted off a crowded line, or one with another connector nearer
 * than its own, reads as the other line's: on the review sheet 21 labels
 * were nearer another connector and 6 floated 42 px off theirs (ecommerce
 * `cleared`, x-state-lr-2 `max retries`, x-state-td-1 `edit`/`submit`). The
 * planner now tries, before any lift: the other side of the same run, then a
 * narrower wrap; and it rejects any spot another line is not clearly further
 * from than its own (`labelAmbiguity`). The router's label-room step opens
 * room for crowded ends on the same terms, so the room it makes is room the
 * planner takes.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { planLabels, clearLabelPlan, labelSpotFor } from '../src/routing/labels.ts';
import {
  edgeLabelChip, edgeLabelChipRect, labelOffsets, labelAmbiguity, offTrack, lineRectDist,
  edgeLabelWeight,
} from '../src/style/edgeLabelGeometry.ts';
import docToSvg, { edgeGeometry } from '../src/io/exportSvg.ts';
import { TEMPLATES } from '../src/dsl/templates.ts';
import { codeToDoc } from '../src/dsl/index.ts';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { FIXTURES } from './corpus/fixtures.mjs';

const importMermaid = (src) => { const r = mermaidToDoc(src); return r.ok ? r.doc : null; };

const M = () => ({ fs: 11.5, weight: 600 });
const hit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

// ───────────────────────────────────────────── the chip geometry
test('side -1 puts the chip below a horizontal run at the same gap', () => {
  const pts = [{ x: 0, y: 100 }, { x: 200, y: 100 }];
  const up = edgeLabelChipRect(pts, 0.5, 'calls', 11.5, 600);
  const down = edgeLabelChipRect(pts, 0.5, 'calls', 11.5, 600, { dx: 0, dy: 0, side: -1 });
  assert.equal(up.y + up.h, 93, 'the usual side: 7 px above (decision 1, 6–10 px)');
  assert.equal(down.y, 107, 'the far side: 7 px below, not a lift');
  assert.equal(down.x, up.x);
  // the legacy gap, kept per label where the new one collides
  const old = edgeLabelChipRect(pts, 0.5, 'calls', 11.5, 600, { dx: 0, dy: 0, gap: 4 });
  assert.equal(old.y + old.h, 96);
});

test('side -1 puts the chip left of a vertical run at the same gap', () => {
  const pts = [{ x: 100, y: 0 }, { x: 100, y: 200 }];
  const right = edgeLabelChipRect(pts, 0.5, 'calls', 11.5, 600);
  const left = edgeLabelChipRect(pts, 0.5, 'calls', 11.5, 600, { dx: 0, dy: 0, side: -1 });
  assert.equal(right.x, 107);
  assert.equal(left.x + left.w, 93);
});

test('a narrower wrap breaks only between words', () => {
  const pts = [{ x: 0, y: 0 }, { x: 0, y: 100 }];
  const wrapTier = labelOffsets(pts, 'max retries', 11.5, 600).find((t) => !t.lifted && t.offsets(0.5)[0].wrap);
  assert.ok(wrapTier, 'a two-word label has a wrapped tier');
  const { lines } = edgeLabelChip(pts, 0.5, 'max retries', 11.5, 600, wrapTier.offsets(0.5)[0]);
  assert.deepEqual(lines.map((l) => l.trim()), ['max', 'retries']);
  assert.equal(labelOffsets(pts, 'retries', 11.5, 600).filter((t) => !t.lifted).length, 2,
    'one word: no wrapped tier');
});

test('the tiers are at-the-line first and the far lift last', () => {
  const tiers = labelOffsets([{ x: 0, y: 0 }, { x: 200, y: 0 }], 'payment captured', 11.5, 600);
  const firstLift = tiers.findIndex((t) => t.lifted);
  assert.ok(firstLift >= 2, 'both sides at the line come before any lift');
  assert.ok(tiers.slice(firstLift).every((t) => t.lifted));
  assert.ok(tiers[tiers.length - 1].fallback, 'two chip heights off is a last resort');
});

// ───────────────────────────────────────────── ambiguity
test('a chip with another line as near as its own is ambiguous', () => {
  const own = [{ x: 0, y: 100 }, { x: 200, y: 100 }];
  const rect = edgeLabelChipRect(own, 0.5, 'calls', 11.5, 600);
  const close = [[{ x: 0, y: rect.y - 2 }, { x: 200, y: rect.y - 2 }]];
  const far = [[{ x: 0, y: rect.y - 40 }, { x: 200, y: rect.y - 40 }]];
  assert.equal(labelAmbiguity(own, close, rect).amb, true);
  assert.equal(labelAmbiguity(own, far, rect).amb, false);
});

test('a shared track is not another line', () => {
  // two connectors on one trunk: the shared run is both lines at once
  const own = [{ x: 0, y: 100 }, { x: 300, y: 100 }];
  const other = [{ x: 0, y: 100 }, { x: 150, y: 100 }, { x: 150, y: 300 }];
  const parts = offTrack(other, own);
  assert.ok(parts.every((p) => !(p[0].y === 100 && p[1].y === 100)), 'the trunk part is dropped');
  assert.ok(parts.some((p) => p[0].x === 150 && p[1].x === 150), 'the branch that leaves stays');
});

// ───────────────────────────────────────────── the planner
const twoParallel = (gap) => {
  const nodes = {
    a: { id: 'a', kind: 'process', x: 0, y: 0, w: 100, h: 200 },
    b: { id: 'b', kind: 'process', x: 300, y: 0, w: 100, h: 200 },
  };
  const P = {
    up: [{ x: 300, y: 100 }, { x: 100, y: 100 }],
    down: [{ x: 100, y: 100 + gap }, { x: 300, y: 100 + gap }],
  };
  const edges = [
    { id: 'down', label: 'submit', from: { node: 'a' }, to: { node: 'b' } },
    { id: 'up', label: 'edit', from: { node: 'b' }, to: { node: 'a' } },
  ];
  return { nodes, edges, points: (e) => P[e.id], metrics: M, P };
};

test('two close parallel lines: each label at its own line, on its outer side', () => {
  clearLabelPlan();
  const args = twoParallel(16);
  const plan = planLabels(args);
  for (const e of args.edges) {
    const s = plan[e.id];
    assert.equal(s.dx, 0); assert.equal(s.dy, 0, `${e.label} is not lifted`);
    const r = edgeLabelChipRect(args.P[e.id], s.t, e.label, 11.5, 600, s);
    const other = args.edges.find((o) => o !== e);
    assert.ok(lineRectDist(args.P[e.id], r) + 3 <= lineRectDist(args.P[other.id], r),
      `${e.label} is nearer its own line than the other`);
  }
  assert.equal(plan.down.side, -1, 'the lower line labels below itself');
  assert.ok(plan.up.side !== -1, 'the upper line labels above itself');
});

test('a diagram with room is placed exactly as before', () => {
  clearLabelPlan();
  const nodes = {
    a: { id: 'a', kind: 'process', x: 0, y: 0, w: 100, h: 60 },
    b: { id: 'b', kind: 'process', x: 400, y: 0, w: 100, h: 60 },
  };
  const plan = planLabels({
    edges: [{ id: 'e', label: 'calls', from: { node: 'a' }, to: { node: 'b' } }],
    nodes, points: () => [{ x: 100, y: 30 }, { x: 400, y: 30 }], metrics: M,
  });
  assert.deepEqual(plan.e, { t: 0.5, dx: 0, dy: 0 });
});

// ───────────────────────────────────────────── the 6–10 px gap (decision 1, 2026-10-08)
test('a chip at its line keeps a 6–10 px gap from it', () => {
  clearLabelPlan();
  const nodes = {
    a: { id: 'a', kind: 'process', x: 0, y: 0, w: 100, h: 60 },
    b: { id: 'b', kind: 'process', x: 400, y: 0, w: 100, h: 60 },
  };
  const pts = [{ x: 100, y: 30 }, { x: 400, y: 30 }];
  const plan = planLabels({ edges: [{ id: 'e', label: 'calls', from: { node: 'a' }, to: { node: 'b' } }], nodes, points: () => pts, metrics: M });
  assert.equal(plan.e.gap, undefined, 'the current gap, not the legacy one');
  const gap = lineRectDist(pts, edgeLabelChipRect(pts, plan.e.t, 'calls', 11.5, 600, plan.e));
  assert.ok(gap >= 6 && gap <= 10, `gap ${gap}`);
});

test('a label with no room at the new gap keeps today\'s 4 px placement', () => {
  clearLabelPlan();
  // shapes 19 px above and 19 px below the line: a 15 px chip fits at 4 px, not at 7
  const nodes = {
    a: { id: 'a', kind: 'process', x: 0, y: 70, w: 60, h: 60 },
    b: { id: 'b', kind: 'process', x: 340, y: 70, w: 60, h: 60 },
    top: { id: 'top', kind: 'process', x: 40, y: 0, w: 320, h: 79 },
    bot: { id: 'bot', kind: 'process', x: 40, y: 121, w: 320, h: 60 },
  };
  const pts = [{ x: 60, y: 100 }, { x: 340, y: 100 }];
  const plan = planLabels({ edges: [{ id: 'e', label: 'calls', from: { node: 'a' }, to: { node: 'b' } }], nodes, points: () => pts, metrics: M });
  assert.equal(plan.e.gap, 4);
  assert.equal(plan.e.dx, 0); assert.equal(plan.e.dy, 0, 'at its line, not lifted');
  const r = edgeLabelChipRect(pts, plan.e.t, 'calls', 11.5, 600, plan.e);
  for (const n of [nodes.top, nodes.bot]) assert.ok(!hit(r, { x: n.x - 1.9, y: n.y - 1.9, w: n.w + 3.8, h: n.h + 3.8 }), `clear of ${n.id}`);
});

test('a chip by a bend is not hung over the next run of its own line', () => {
  clearLabelPlan();
  const nodes = {
    a: { id: 'a', kind: 'process', x: 0, y: 0, w: 60, h: 40 },
    b: { id: 'b', kind: 'process', x: 140, y: 200, w: 60, h: 40 },
  };
  // a short first run, then down: the usual spot above the run's middle is fine,
  // but every chip must stay ≥ 6 px from the whole polyline
  const pts = [{ x: 60, y: 20 }, { x: 170, y: 20 }, { x: 170, y: 200 }];
  const plan = planLabels({ edges: [{ id: 'e', label: 'checks out', from: { node: 'a' }, to: { node: 'b' } }], nodes, points: () => pts, metrics: M });
  const r = edgeLabelChipRect(pts, plan.e.t, 'checks out', 11.5, 600, plan.e);
  assert.ok(lineRectDist(pts, r) >= 6 - 0.25, `gap ${lineRectDist(pts, r)}`);
});

// ───────────────────────────────────────────── canvas / export parity
/**
 * Every exported chip, against the chip the shared planner states. The canvas
 * draws `edgeLabelChip(points, spot.t, …, spot)` from the same `labelSpotFor`
 * (EdgeView), so the file agreeing with the plan is the screen agreeing with
 * the file — for the far side and the narrower wrap as much as for the lift.
 */
test('the exported chip is the planned chip, far side and wrap included', () => {
  let compared = 0, flipped = 0, wrapped = 0;
  const docs = [
    ...TEMPLATES.map((t) => codeToDoc(t.code).doc),
    ...FIXTURES.map((f) => importMermaid(f.src)),
  ].filter(Boolean);
  for (const doc of docs) {
    clearLabelPlan();
    const svg = docToSvg(doc);
    const edges = Object.values(doc.edges).filter((e) => !e.hidden);
    const fontOf = (e) => {
      const st = { ...(doc.theme.edge.default ?? {}), ...(doc.theme.edge[e.styleKey ?? 'default'] ?? {}), ...(e.style ?? {}) };
      return { fs: st.fontSize ?? 11.5, weight: edgeLabelWeight(st) };
    };
    for (const e of edges) {
      if (!e.label) continue;
      const points = edgeGeometry(e, doc.nodes, edges).points;
      const spot = labelSpotFor(e, { edges, nodes: doc.nodes, points: (x) => edgeGeometry(x, doc.nodes, edges).points, metrics: fontOf });
      const { fs, weight } = fontOf(e);
      const r = edgeLabelChipRect(points, spot.t, e.label, fs, weight, spot);
      const id = e.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const m = svg.match(new RegExp(`data-edge-label="${id}"><rect x="([\\d.-]+)" y="([\\d.-]+)"`));
      if (!m) continue;
      assert.ok(Math.abs(+m[1] - r.x) < 0.11 && Math.abs(+m[2] - r.y) < 0.11,
        `${e.id}: the file has the chip at (${m[1]}, ${m[2]}), the plan at (${r.x}, ${r.y})`);
      compared++;
      if (spot.side === -1) flipped++;
      if (spot.wrap) wrapped++;
    }
  }
  assert.ok(compared >= 50, `only ${compared} chips compared`);
  assert.ok(flipped >= 1, 'no far-side chip in the set: the new field is untested');
});

test('no planned chip overlaps another or a shape', () => {
  clearLabelPlan();
  const args = twoParallel(16);
  const plan = planLabels(args);
  const rs = args.edges.map((e) => edgeLabelChipRect(args.P[e.id], plan[e.id].t, e.label, 11.5, 600, plan[e.id]));
  assert.ok(!hit(rs[0], rs[1]));
  for (const r of rs) for (const n of Object.values(args.nodes)) assert.ok(!hit(r, { x: n.x - 2, y: n.y - 2, w: n.w + 4, h: n.h + 4 }));
});
