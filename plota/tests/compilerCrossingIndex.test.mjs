/**
 * The incremental crossing index (A0, PR 3) equals a from-scratch count.
 *
 * Over every corpus fixture and code template and one seed of each archetype: the routes the
 * canvas draws are inserted, and the index must report exactly what
 * `geometryOfRoutes` (crossings, ends shared excluded) and
 * `adjacentCrossings` (ends shared) count, plus the total of proper segment
 * crossings. Then a deterministic random sequence of edits — remove a
 * connector, put one back, shift a run sideways, re-route a connector as an
 * arbitrary orthogonal path, give one connector another's route — and after
 * every edit the index must equal a recount of the routes as they now stand.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { CrossingIndex } from '../src/layout/compiler/routing/crossingIndex.ts';
import { adjacentCrossings, geometryOfRoutes } from '../src/layout/routedMetrics.ts';
import { routedPolylines } from '../src/routing/render.ts';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { codeToDoc } from '../src/dsl/index.ts';
import { TEMPLATES } from '../src/dsl/templates.ts';
import { FIXTURES } from './corpus/fixtures.mjs';
import { ARCHETYPES } from './corpus/archetypes.mjs';

function lcg(seed) {
  let s = seed >>> 0;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
}

// the from-scratch count, with the predicate geometryOfRoutes uses
const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
const properly = (p, q, r, s) => {
  const d1 = cross(r, s, p), d2 = cross(r, s, q), d3 = cross(p, q, r), d4 = cross(p, q, s);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
};
function recount(edges, routes) {
  let apart = 0, adjacent = 0, points = 0;
  for (let i = 0; i < edges.length; i++) for (let j = i + 1; j < edges.length; j++) {
    const a = edges[i], b = edges[j];
    const pa = routes[a.id] ?? [], pb = routes[b.id] ?? [];
    let n = 0;
    for (let x = 0; x + 1 < pa.length; x++) for (let y = 0; y + 1 < pb.length; y++) if (properly(pa[x], pa[x + 1], pb[y], pb[y + 1])) n++;
    if (!n) continue;
    points += n;
    const ends = new Set([a.from.node, a.to.node]);
    if (ends.has(b.from.node) || ends.has(b.to.node)) adjacent++; else apart++;
  }
  return { apart, adjacent, points };
}

function diagrams() {
  const out = [];
  for (const f of FIXTURES) out.push({ id: f.id, doc: mermaidToDoc(f.src).doc });
  for (const t of TEMPLATES) out.push({ id: t.id, doc: codeToDoc(t.code).doc });
  // one seed per archetype class and direction: the suite runs in parallel with the
  // wall-clock budget tests (compactSections, layoutBudget), so this one stays light
  for (const a of ARCHETYPES.filter((x) => /-1$/.test(x.id))) out.push({ id: a.id, doc: mermaidToDoc(a.src).doc });
  return out.filter((d) => d.doc);
}

const routesOf = (doc) => routedPolylines(Object.values(doc.edges), doc.nodes, Object.values(doc.nodes).filter((n) => !n.hidden), true);

// an orthogonal path with `bends` corners between two random points of the drawing's box
function randomPath(r, box, bends) {
  const pt = () => ({ x: Math.round(box.x + r() * box.w), y: Math.round(box.y + r() * box.h) });
  const pts = [pt()];
  for (let i = 0; i <= bends; i++) {
    const last = pts[pts.length - 1], q = pt();
    pts.push(i % 2 === 0 ? { x: q.x, y: last.y } : { x: last.x, y: q.y });
  }
  return pts;
}

test('the index equals geometryOfRoutes and adjacentCrossings on every diagram, before and after random edits', () => {
  let diagramsSeen = 0, edits = 0, crossingsSeen = 0;
  for (const { id, doc } of diagrams()) {
    const edges = Object.values(doc.edges).filter((e) => !e.hidden);
    const routes = { ...routesOf(doc) };
    const idx = new CrossingIndex();
    for (const e of edges) idx.insert(e.id, routes[e.id] ?? [], { from: e.from.node, to: e.to.node });
    const g = geometryOfRoutes(edges, doc.nodes, routes);
    assert.equal(idx.crossings(), g.crossings, `${id}: crossings`);
    assert.equal(idx.adjacentCrossings(), adjacentCrossings(edges, routes), `${id}: adjacent`);
    assert.equal(idx.crossPoints(), recount(edges, routes).points, `${id}: points`);
    crossingsSeen += g.crossings;

    // the drawing's box, for random paths
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const pts of Object.values(routes)) for (const p of pts) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
    const box = { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };

    const r = lcg(diagramsSeen + 11);
    const present = new Set(edges.map((e) => e.id));
    const removed = [];
    const steps = Math.min(30, 4 + edges.length);
    for (let s = 0; s < steps && edges.length; s++) {
      const e = edges[Math.floor(r() * edges.length)];
      const op = r();
      if (op < 0.2 && present.has(e.id)) {
        idx.remove(e.id); present.delete(e.id); removed.push(e);
      } else if (op < 0.35 && removed.length) {
        const back = removed.shift();
        idx.insert(back.id, routes[back.id] ?? [], { from: back.from.node, to: back.to.node }); present.add(back.id);
      } else if (present.has(e.id)) {
        const pts = routes[e.id] ?? [];
        let next;
        if (op < 0.6 && pts.length >= 4) {
          // shift one interior run sideways, as a nudge would
          const i = 1 + Math.floor(r() * (pts.length - 3));
          const d = Math.round((r() - 0.5) * 120);
          const horizontal = pts[i].y === pts[i + 1].y;
          next = pts.map((p, k) => (k === i || k === i + 1 ? (horizontal ? { x: p.x, y: p.y + d } : { x: p.x + d, y: p.y }) : p));
        } else if (op < 0.8) {
          next = randomPath(r, box, 1 + Math.floor(r() * 4));
        } else {
          const other = edges[Math.floor(r() * edges.length)];
          next = (routes[other.id] ?? []).map((p) => ({ x: p.x + 0.5, y: p.y }));
        }
        routes[e.id] = next;
        idx.update(e.id, next);
      }
      edits++;
      const live = edges.filter((x) => present.has(x.id));
      const want = recount(live, routes);
      assert.equal(idx.crossings(), want.apart, `${id} step ${s}: crossings`);
      assert.equal(idx.adjacentCrossings(), want.adjacent, `${id} step ${s}: adjacent`);
      assert.equal(idx.crossPoints(), want.points, `${id} step ${s}: points`);
    }
    // and at the end, against the engine's own measures
    const live = edges.filter((x) => present.has(x.id));
    assert.equal(idx.crossings(), geometryOfRoutes(live, doc.nodes, routes).crossings, `${id}: crossings after edits`);
    assert.equal(idx.adjacentCrossings(), adjacentCrossings(live, routes), `${id}: adjacent after edits`);
    // removing everything empties the index
    for (const x of live) idx.remove(x.id);
    assert.equal(idx.crossings() + idx.adjacentCrossings() + idx.crossPoints() + idx.size, 0, `${id}: empty`);
    diagramsSeen++;
  }
  assert.ok(diagramsSeen >= 45, `${diagramsSeen} diagrams`);
  console.log(`# crossing index: ${diagramsSeen} diagrams, ${edits} edits, ${crossingsSeen} crossings`);
  assert.ok(edits > 800, `${edits} edits`);
  assert.ok(crossingsSeen > 30, `${crossingsSeen} crossings in the drawings`);
});

test('conventions: proper crossings only; shared ends counted apart; a pair counted once', () => {
  const idx = new CrossingIndex({ cell: 10 });
  // a plus: one crossing, across many cells
  idx.insert('h', [{ x: 0, y: 50 }, { x: 100, y: 50 }], { from: 'a', to: 'b' });
  idx.insert('v', [{ x: 50, y: 0 }, { x: 50, y: 100 }], { from: 'c', to: 'd' });
  assert.equal(idx.crossings(), 1);
  assert.equal(idx.crossPoints(), 1);
  // a T-junction and a touch are not crossings
  idx.insert('t', [{ x: 20, y: 0 }, { x: 20, y: 50 }], { from: 'e', to: 'f' });
  idx.insert('c', [{ x: 0, y: 50 }, { x: 0, y: 90 }], { from: 'g', to: 'h' });
  assert.equal(idx.crossings(), 1);
  // collinear overlap is not a crossing
  idx.insert('o', [{ x: 10, y: 50 }, { x: 90, y: 50 }], { from: 'i', to: 'j' });
  assert.equal(idx.crossings(), 2); // o crosses v, not h
  // a connector sharing a shape with h that crosses it is adjacent, not apart
  idx.insert('s', [{ x: 70, y: 0 }, { x: 70, y: 100 }], { from: 'a', to: 'z' });
  assert.equal(idx.adjacentCrossings(), 1);
  assert.equal(idx.crossings(), 3); // s crosses o
  // a zig-zag crossing h twice: one pair, two points
  idx.insert('z', [{ x: 30, y: 0 }, { x: 30, y: 100 }, { x: 40, y: 100 }, { x: 40, y: 0 }], { from: 'k', to: 'l' });
  assert.equal(idx.crossingsOf('z'), 2); // h and o, twice each
  assert.equal(idx.pairs().find((p) => p.a === 'h' && p.b === 'z').points, 2);
  // update moves it clear
  idx.update('z', [{ x: 30, y: 0 }, { x: 40, y: 0 }]);
  assert.equal(idx.crossingsOf('z'), 0);
  idx.remove('h');
  assert.equal(idx.adjacentCrossings(), 0);
  assert.throws(() => idx.insert('v', []));
  assert.throws(() => idx.update('nope', []));
});
