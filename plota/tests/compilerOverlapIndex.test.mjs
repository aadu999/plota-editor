/**
 * The incremental overlap index (A0, PR 3.2) equals a from-scratch count.
 *
 * Over every corpus fixture and code template and one seed of each archetype:
 * the routes the canvas draws are inserted, and the index must report what
 * `geometryOfRoutes` counts (overlaps, their length, shared tracks) and what
 * the objective counts (`evaluateDoc`: doubled lines, border rides, two
 * meanings on one trunk). Then a deterministic random sequence of edits —
 * remove a connector, put one back, shift a run sideways by a few pixels (into
 * and out of the overlap and doubled-line bands), re-route a connector as an
 * arbitrary orthogonal path, lay one connector on another's track, move a
 * frame — and after every edit the index must equal a recount.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { OverlapIndex } from '../src/layout/compiler/routing/overlapIndex.ts';
import { doubledRuns, evaluateDoc, ridesOf } from '../src/layout/compiler/objective/index.ts';
import { geometryOfRoutes, meaningsShared as meaningsSharedOf } from '../src/layout/routedMetrics.ts';
import { runsOf } from '../src/routing/overlap.ts';
import { compilerDiagrams, lcg } from './compilerDiagrams.mjs';

/** The from-scratch count of everything the index keeps, over `edges` as they now stand. */
function recount(edges, nodes, routes, frames) {
  const g = geometryOfRoutes(edges, nodes, routes);
  const runs = edges.map((e) => runsOf(routes[e.id] ?? []));
  let doubled = 0, rides = 0;
  const meaningsShared = meaningsSharedOf(edges, routes);
  for (let i = 0; i < edges.length; i++) {
    rides += ridesOf(runs[i], frames);
    for (let k = i + 1; k < edges.length; k++) {
      if (runs[i].some((r) => runs[k].some((t) => doubledRuns(r, t)))) doubled++;
    }
  }
  return { overlaps: g.overlaps, overlapLength: g.overlapLength, sharedTrack: g.sharedTrack, doubled, meaningsShared, rides };
}
const read = (idx) => ({
  overlaps: idx.overlaps(), overlapLength: idx.overlapLength(), sharedTrack: idx.sharedTrack(),
  doubled: idx.doubled(), meaningsShared: idx.meaningsShared(), rides: idx.rides(),
});
const metaOf = (e) => ({ from: e.from.node, to: e.to.node, label: e.label, styleKey: e.styleKey, strokeStyle: e.style?.strokeStyle });

function randomPath(r, box, bends) {
  const pt = () => ({ x: Math.round(box.x + r() * box.w), y: Math.round(box.y + r() * box.h) });
  const pts = [pt()];
  for (let i = 0; i <= bends; i++) {
    const last = pts[pts.length - 1], q = pt();
    pts.push(i % 2 === 0 ? { x: q.x, y: last.y } : { x: last.x, y: q.y });
  }
  return pts;
}

test('the overlap index equals geometryOfRoutes and the objective on every diagram, before and after random edits', () => {
  let seen = 0, edits = 0;
  const totals = { overlaps: 0, sharedTrack: 0, doubled: 0, meaningsShared: 0, rides: 0 };
  for (const { id, doc } of compilerDiagrams()) {
    const ev = evaluateDoc(doc);
    const routes = { ...ev.routes };
    const edges = Object.values(doc.edges).filter((e) => !e.hidden);
    let frames = Object.values(doc.nodes).filter((n) => n.kind === 'group').map((n) => ({ x: n.x, y: n.y, w: n.w, h: n.h }));
    const idx = new OverlapIndex({ frames });
    for (const e of edges) idx.insert(e.id, routes[e.id] ?? [], metaOf(e));
    // against the engine's own measures, as the objective reads them
    const g = geometryOfRoutes(edges, doc.nodes, routes);
    assert.equal(idx.overlaps(), g.overlaps, `${id}: overlaps`);
    assert.equal(idx.overlapLength(), g.overlapLength, `${id}: overlap length`);
    assert.equal(idx.sharedTrack(), g.sharedTrack, `${id}: shared track`);
    assert.equal(idx.doubled(), ev.measures.doubled, `${id}: doubled`);
    assert.equal(idx.rides(), ev.measures.rides, `${id}: rides`);
    assert.equal(idx.meaningsShared(), ev.measures.meaningsShared, `${id}: meanings shared`);
    for (const k of Object.keys(totals)) totals[k] += read(idx)[k];

    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const pts of Object.values(routes)) for (const p of pts) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
    const box = { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };
    const r = lcg(seen + 23);
    const present = new Set(edges.map((e) => e.id));
    const removed = [];
    const steps = Math.min(30, 4 + edges.length);
    for (let s = 0; s < steps && edges.length; s++) {
      const e = edges[Math.floor(r() * edges.length)];
      const op = r();
      if (op < 0.15 && present.has(e.id)) {
        idx.remove(e.id); present.delete(e.id); removed.push(e);
      } else if (op < 0.27 && removed.length) {
        const back = removed.shift();
        idx.insert(back.id, routes[back.id] ?? [], metaOf(back)); present.add(back.id);
      } else if (op < 0.33 && frames.length) {
        // a frame moves: rides are recounted against the new frames
        const f = Math.floor(r() * frames.length);
        frames = frames.map((b, i) => (i === f ? { ...b, x: b.x + Math.round((r() - 0.5) * 40), y: b.y + Math.round((r() - 0.5) * 40) } : b));
        idx.setFrames(frames);
      } else if (present.has(e.id)) {
        const pts = routes[e.id] ?? [];
        let next;
        if (op < 0.6 && pts.length >= 4) {
          // shift one interior run sideways by a few px: into and out of the overlap (≤ 3) and doubled (3–9) bands
          const i = 1 + Math.floor(r() * (pts.length - 3));
          const d = [-12, -9, -6, -3, -2, 2, 3, 6, 9, 12, 40][Math.floor(r() * 11)];
          const horizontal = pts[i].y === pts[i + 1].y;
          next = pts.map((p, k) => (k === i || k === i + 1 ? (horizontal ? { x: p.x, y: p.y + d } : { x: p.x + d, y: p.y }) : p));
        } else if (op < 0.75) {
          next = randomPath(r, box, 1 + Math.floor(r() * 4));
        } else {
          // on another connector's track, a little off it
          const other = edges[Math.floor(r() * edges.length)];
          const dx = [0, 1, 4, 7][Math.floor(r() * 4)];
          next = (routes[other.id] ?? []).map((p) => ({ x: p.x + dx, y: p.y + dx }));
        }
        routes[e.id] = next;
        idx.update(e.id, next);
      }
      edits++;
      const live = edges.filter((x) => present.has(x.id));
      assert.deepStrictEqual(read(idx), recount(live, doc.nodes, routes, frames), `${id} step ${s}`);
    }
    for (const x of edges.filter((y) => present.has(y.id))) idx.remove(x.id);
    assert.deepStrictEqual(read(idx), { overlaps: 0, overlapLength: 0, sharedTrack: 0, doubled: 0, meaningsShared: 0, rides: 0 }, `${id}: empty`);
    assert.equal(idx.size, 0);
    seen++;
  }
  assert.ok(seen >= 45 && edits > 800, `${seen} diagrams, ${edits} edits`);
  console.log(`# overlap index: ${seen} diagrams, ${edits} edits; in the drawings ${JSON.stringify(totals)}`);
});

test('overlap conventions: one track, a bus, a doubled line, a ride, a pair seen once', () => {
  const idx = new OverlapIndex({ cell: 10, frames: [{ x: 0, y: 100, w: 300, h: 100 }] });
  idx.insert('a', [{ x: 0, y: 50 }, { x: 200, y: 50 }], { from: 'p', to: 'q' });
  idx.insert('b', [{ x: 20, y: 52 }, { x: 180, y: 52 }], { from: 'r', to: 's' });
  assert.equal(idx.overlaps(), 1);          // 2 px apart: one track, different ends
  assert.equal(idx.overlapLength(), 160);
  idx.insert('c', [{ x: 0, y: 50 }, { x: 100, y: 50 }], { from: 'p', to: 't', label: 'Yes' });
  assert.equal(idx.sharedTrack(), 1);       // a fan out of p: a bus
  assert.equal(idx.meaningsShared(), 3);    // a–b and b–c (no fan), a–c (branches mean different things: '' vs Yes)
  assert.equal(idx.overlaps(), 2);          // c and b
  idx.insert('d', [{ x: 0, y: 58 }, { x: 200, y: 58 }], { from: 'u', to: 'v' });
  assert.ok(idx.doubled() >= 2);            // 8 px from a, 6 from b
  idx.insert('e', [{ x: 10, y: 105 }, { x: 290, y: 105 }], { from: 'w', to: 'z' });
  assert.equal(idx.rides(), 1);             // along the frame's top side
  idx.setFrames([]);
  assert.equal(idx.rides(), 0);
  idx.update('b', [{ x: 20, y: 90 }, { x: 180, y: 90 }]);
  assert.equal(idx.overlaps(), 0);          // b moved off the track it shared with a and c
  assert.deepStrictEqual(idx.sharedWith('a'), ['c']);
  assert.throws(() => idx.insert('a', []));
  assert.throws(() => idx.update('nope', []));
});
