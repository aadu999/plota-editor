/**
 * Incremental label metrics (A0, PR 3.4) equal `measureRouted`.
 *
 * Over every corpus fixture and code template and one seed of each archetype:
 * every label chip the canvas plans, every shape a chip may land on and every
 * routed connector go into a `LabelIndex`, and its four counts must equal
 * `measureRouted` on the document. Then a deterministic random sequence of
 * edits — a chip slid or lifted, a chip removed and put back, a connector
 * re-routed (an arbitrary orthogonal path, or laid through another's chip), a
 * shape moved onto chips or away — and after every edit the index must equal
 * a recount with `measureRouted`'s own definitions over the drawing as it now
 * stands.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { LabelIndex } from '../src/layout/compiler/labels/labelIndex.ts';
import { DEFAULT_METRICS, hit, measureRouted, segThroughRect } from '../src/layout/routedMetrics.ts';
import { routedPolylines } from '../src/routing/render.ts';
import { planLabels } from '../src/routing/labels.ts';
import { edgeLabelChipRect } from '../src/style/edgeLabelGeometry.ts';
import { compilerDiagrams, lcg } from './compilerDiagrams.mjs';

const solid = (n) => !n.hidden && n.kind !== 'group' && n.kind !== 'lane' && n.kind !== 'plane';

/** `measureRouted`'s counting, over chips, shapes and routes as they now stand. */
function recount(chips, nodes, routes) {
  let labelNodeHits = 0, labelEdgeHits = 0, labelLabelHits = 0, lifted = 0;
  for (const c of chips.values()) {
    if (c.lifted) lifted++;
    if ([...nodes.values()].some((n) => n.id !== c.from && n.id !== c.to && hit(c.rect, n.rect))) labelNodeHits++;
    const shrunk = { x: c.rect.x + 1, y: c.rect.y + 1, w: c.rect.w - 2, h: c.rect.h - 2 };
    if ([...routes].some(([id, pts]) => id !== c.id && pts.some((p, i) => i > 0 && segThroughRect([pts[i - 1], p], shrunk, 0)))) labelEdgeHits++;
  }
  const list = [...chips.values()];
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) if (hit(list[i].rect, list[j].rect)) labelLabelHits++;
  return { labelNodeHits, labelEdgeHits, labelLabelHits, lifted };
}
const read = (idx) => ({ labelNodeHits: idx.labelNodeHits(), labelEdgeHits: idx.labelEdgeHits(), labelLabelHits: idx.labelLabelHits(), lifted: idx.lifted() });

test('the label index equals measureRouted on every diagram, before and after random edits', () => {
  let seen = 0, edits = 0;
  const totals = { labelNodeHits: 0, labelEdgeHits: 0, labelLabelHits: 0, lifted: 0, chips: 0 };
  // summed over every step: the edits, not the clean drawings, are what exercise the counts
  const exercised = { labelNodeHits: 0, labelEdgeHits: 0, labelLabelHits: 0, lifted: 0 };
  for (const { id, doc } of compilerDiagrams()) {
    const edges = Object.values(doc.edges);
    const routed = routedPolylines(edges, doc.nodes, Object.values(doc.nodes).filter((n) => !n.hidden), true);
    const spots = planLabels({ edges, nodes: doc.nodes, points: (e) => routed[e.id] ?? [], metrics: () => DEFAULT_METRICS });
    const idx = new LabelIndex();
    const nodes = new Map(), routes = new Map(), chips = new Map();
    for (const n of Object.values(doc.nodes)) if (solid(n)) { nodes.set(n.id, { id: n.id, rect: { x: n.x, y: n.y, w: n.w, h: n.h } }); idx.setNode(n.id, nodes.get(n.id).rect); }
    for (const [eid, pts] of Object.entries(routed)) { routes.set(eid, pts); idx.setRoute(eid, pts); }
    for (const e of edges) {
      const spot = spots[e.id], pts = routed[e.id] ?? [];
      if (e.hidden || !e.label || !spot || pts.length < 2) continue;
      const rect = edgeLabelChipRect(pts, spot.t, e.label, DEFAULT_METRICS.fs, DEFAULT_METRICS.weight, spot);
      const c = { id: e.id, rect, from: e.from.node, to: e.to.node, lifted: Math.abs(spot.dx) > 0.5 || Math.abs(spot.dy) > 0.5 };
      chips.set(e.id, c);
      idx.setChip(e.id, rect, c);
    }
    const m = measureRouted(doc);
    assert.deepStrictEqual(read(idx), { labelNodeHits: m.labelNodeHits, labelEdgeHits: m.labelEdgeHits, labelLabelHits: m.labelLabelHits, lifted: m.lifted }, `${id}: measureRouted`);
    for (const k of Object.keys(read(idx))) totals[k] += read(idx)[k];
    totals.chips += chips.size;

    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const n of nodes.values()) { x0 = Math.min(x0, n.rect.x); y0 = Math.min(y0, n.rect.y); x1 = Math.max(x1, n.rect.x + n.rect.w); y1 = Math.max(y1, n.rect.y + n.rect.h); }
    const box = { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };
    const r = lcg(seen + 41);
    const chipIds = [...chips.keys()], nodeIds = [...nodes.keys()], edgeIds = [...routes.keys()];
    const removed = [];
    const steps = Math.min(30, 4 + chipIds.length + nodeIds.length);
    for (let s = 0; s < steps; s++) {
      const op = r();
      if (op < 0.3 && chips.size) {
        // a chip slides along, or is lifted off its line
        const c = chips.get(chipIds.filter((k) => chips.has(k))[Math.floor(r() * chips.size)]);
        // ... or onto another chip, a few px off it
        const onto = chips.size > 1 && r() < 0.4 ? [...chips.values()].find((o) => o.id !== c.id) : null;
        const at = onto ? { x: onto.rect.x + Math.round((r() - 0.5) * 20), y: onto.rect.y + Math.round((r() - 0.5) * 10) }
          : { x: c.rect.x + Math.round((r() - 0.5) * 80), y: c.rect.y + Math.round((r() - 0.5) * 40) };
        const next = { ...c, rect: { ...c.rect, ...at }, lifted: r() < 0.3 ? !c.lifted : c.lifted };
        chips.set(c.id, next);
        idx.setChip(c.id, next.rect, { lifted: next.lifted });
      } else if (op < 0.4 && chips.size) {
        const k = chipIds.filter((x) => chips.has(x))[Math.floor(r() * chips.size)];
        removed.push(chips.get(k)); chips.delete(k); idx.setChip(k, null);
      } else if (op < 0.5 && removed.length) {
        const c = removed.shift(); chips.set(c.id, c); idx.setChip(c.id, c.rect, c);
      } else if (op < 0.75 && edgeIds.length) {
        const eid = edgeIds[Math.floor(r() * edgeIds.length)];
        let pts;
        const target = chips.size && r() < 0.5 ? [...chips.values()][Math.floor(r() * chips.size)] : null;
        if (target) {
          // straight through another connector's chip
          const cy = target.rect.y + target.rect.h / 2;
          pts = [{ x: target.rect.x - 30, y: cy }, { x: target.rect.x + target.rect.w + 30, y: cy }, { x: target.rect.x + target.rect.w + 30, y: cy + 60 }];
        } else {
          const pt = () => ({ x: Math.round(box.x + r() * box.w), y: Math.round(box.y + r() * box.h) });
          const a = pt(), b = pt();
          pts = [a, { x: b.x, y: a.y }, b];
        }
        routes.set(eid, pts); idx.setRoute(eid, pts);
      } else if (nodeIds.length) {
        // a shape moves — onto a chip, or anywhere
        const nid = nodeIds[Math.floor(r() * nodeIds.length)];
        const n = nodes.get(nid);
        const target = chips.size && r() < 0.5 ? [...chips.values()][Math.floor(r() * chips.size)] : null;
        const rect = target ? { ...n.rect, x: target.rect.x - 5, y: target.rect.y - 5 } : { ...n.rect, x: n.rect.x + Math.round((r() - 0.5) * 200), y: n.rect.y + Math.round((r() - 0.5) * 200) };
        nodes.set(nid, { id: nid, rect }); idx.setNode(nid, rect);
      }
      edits++;
      const want = recount(chips, nodes, routes);
      assert.deepStrictEqual(read(idx), want, `${id} step ${s}`);
      assert.deepStrictEqual(idx.recount(), want, `${id} step ${s}: the index's own recount`);
      for (const k of Object.keys(exercised)) exercised[k] += want[k];
    }
    seen++;
  }
  assert.ok(seen >= 45 && edits > 800, `${seen} diagrams, ${edits} edits`);
  console.log(`# label index: ${seen} diagrams, ${edits} edits; in the drawings ${JSON.stringify(totals)}; summed over the edit steps ${JSON.stringify(exercised)}`);
  for (const k of Object.keys(exercised)) assert.ok(exercised[k] > 50, `${k} exercised`);
});
