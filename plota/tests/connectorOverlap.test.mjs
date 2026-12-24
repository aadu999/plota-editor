/**
 * No two connectors drawn on one track.
 *
 * Reported on the incident-response runbook: "the connectors are cluttered and
 * overlapping — the goal is to minimise overlapping, if possible zero".
 * Measured, every overlap on it and on four other fixtures sat on a port stub,
 * which lane separation never moved; and the Mermaid importer pinned every
 * port hard, so nothing downstream could move it either. `separateStubs`
 * (engine/routing.ts) and soft importer ports (`EdgeEnd.soft`) are the fix.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { routeGraph } from '../src/engine/routing.ts';
import { geometryOfRoutes, measureRoutedGeometry } from '../src/layout/routedMetrics.ts';
import { isBus, runsOf, sharedLength } from '../src/routing/overlap.ts';
import { FIXTURES } from './corpus/fixtures.mjs';

const docOf = (id) => mermaidToDoc(FIXTURES.find((f) => f.id === id).src).doc;
const pointsOf = (r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v.points]));

test('no corpus fixture draws two connectors on one track', () => {
  for (const fx of FIXTURES) {
    const g = measureRoutedGeometry(mermaidToDoc(fx.src).doc);
    assert.equal(g.overlaps, 0, `${fx.id}: ${g.overlaps} overlapping pairs, ${g.overlapLength} px`);
  }
});

test('the stub pass is what removes the overlaps, and pays for them in no more crossings', () => {
  // measured when written: 11 overlapping pairs across the corpus with the
  // pass off (aircraft 5, auth 2, delivery 2, dense 1, incident 1), none with
  // it on, and not one crossing revealed
  let offTotal = 0;
  for (const fx of FIXTURES) {
    const doc = docOf(fx.id);
    const edges = Object.values(doc.edges);
    const obstacles = Object.values(doc.nodes);
    const off = geometryOfRoutes(edges, doc.nodes, pointsOf(routeGraph(edges, doc.nodes, obstacles, { stubs: false })));
    const on = geometryOfRoutes(edges, doc.nodes, pointsOf(routeGraph(edges, doc.nodes, obstacles, {})));
    offTotal += off.overlaps;
    assert.equal(on.overlaps, 0, fx.id);
    // an overlap hides the crossing of two lines that part on opposite sides;
    // separating them may show it, but never more crossings than overlaps gone
    assert.ok(on.crossings - off.crossings <= off.overlaps,
      `${fx.id}: revealed ${on.crossings - off.crossings} crossings for ${off.overlaps} overlaps`);
  }
  // re-measured: 5 at the previous commit (dense, aircraft, ecommerce,
  // gen-arch-b, gen-arch-td-a); the layout improvements since leave
  // gen-arch-td-a clean even without the pass, so 4 remain for it to remove.
  // The floor exists to prove the corpus still exercises the pass at all.
  assert.ok(offTotal >= 4, `the case this exists for: ${offTotal} overlaps without the pass`);
});

test('a decision diamond gives each connector its own vertex', () => {
  // "why every connector needs to be connected in the same side — the ack in
  // 5? green can be connected on the right, red on the left" — both of its
  // targets sit below it, so every end used to take the bottom vertex
  const doc = docOf('incident');
  for (const id of ['ack', 'sev', 'watch', 'stable', 'cause']) {
    const sides = [];
    for (const e of Object.values(doc.edges)) {
      if (e.from.node === id) sides.push(e.from.port);
      if (e.to.node === id) sides.push(e.to.port);
    }
    if (sides.length > 4) continue;
    assert.equal(new Set(sides).size, sides.length, `${id} shares a vertex: ${sides.join(', ')}`);
  }
});

test('a port the user pinned is never moved to separate a stub', () => {
  const doc = docOf('incident');
  const edges = Object.values(doc.edges).map((e) => ({
    ...e, from: { ...e.from, soft: undefined }, to: { ...e.to, soft: undefined },
  }));
  const hard = pointsOf(routeGraph(edges, doc.nodes, Object.values(doc.nodes), {}));
  const off = pointsOf(routeGraph(edges, doc.nodes, Object.values(doc.nodes), { stubs: false }));
  for (const e of edges) {
    const a = hard[e.id], b = off[e.id];
    assert.deepEqual([a[0], a[a.length - 1]], [b[0], b[b.length - 1]], `${e.id} moved a pinned end`);
  }
});

test('a fan-out sharing a trunk is a bus, not an overlap; a loop is not a bus', () => {
  const E = (from, to) => ({ from: { node: from }, to: { node: to } });
  assert.equal(isBus(E('a', 'b'), E('a', 'c')), true, 'fan-out');
  assert.equal(isBus(E('b', 'a'), E('c', 'a')), true, 'fan-in');
  assert.equal(isBus(E('a', 'b'), E('b', 'a')), false, "a loop's two halves");
  assert.equal(isBus(E('a', 'b'), E('b', 'c')), false, 'in and out on one line');
  const line = [{ x: 0, y: 0 }, { x: 100, y: 0 }];
  const beside = [{ x: 0, y: 2 }, { x: 100, y: 2 }];
  const apart = [{ x: 0, y: 9 }, { x: 100, y: 9 }];
  assert.ok(sharedLength(runsOf(line), runsOf(beside)) > 0, '2 px apart reads as one line');
  assert.equal(sharedLength(runsOf(line), runsOf(apart)), 0, 'a lane pitch apart does not');
});

test('no label has another connector running through it (P11)', async () => {
  const { measureRouted } = await import('../src/layout/routedMetrics.ts');
  for (const fx of FIXTURES) {
    const m = measureRouted(mermaidToDoc(fx.src).doc);
    assert.equal(m.labelEdgeHits, 0, `${fx.id}: ${m.labelEdgeHits} labels crossed by a connector`);
  }
});

test('returns go up the side only where that crosses less, and the page holds them (M10)', async () => {
  const { routedExtent } = await import('../src/layout/routedMetrics.ts');
  let gained = 0;
  for (const fx of FIXTURES) {
    const doc = docOf(fx.id);
    const edges = Object.values(doc.edges);
    const obstacles = Object.values(doc.nodes);
    const off = geometryOfRoutes(edges, doc.nodes, pointsOf(routeGraph(edges, doc.nodes, obstacles, { perimeter: false })));
    const on = geometryOfRoutes(edges, doc.nodes, pointsOf(routeGraph(edges, doc.nodes, obstacles, {})));
    assert.ok(on.crossings <= off.crossings, `${fx.id}: ${off.crossings} -> ${on.crossings}`);
    assert.equal(on.overlaps, 0, fx.id);
    gained += off.crossings - on.crossings;
    const far = routedExtent(doc);
    assert.ok(far.x <= doc.width && far.y <= doc.height, `${fx.id}: drawing ends at ${Math.round(far.x)}×${Math.round(far.y)}, page ${doc.width}×${doc.height}`);
  }
  // measured when written: ecommerce 8, gen-flow-td 1
  // the long way round now has to pay for itself (per crossing saved, at most
  // the larger of 600 px or 30 % of the direct route): aircraft's one-crossing
  // detour of +1421 px is refused, so 4, not 5
  assert.ok(gained >= 4, `the case this exists for: ${gained} crossings removed`);
});

test('an orthogonal connector has no diagonal piece, on any fixture or template', async () => {
  // lane moves used to leave the end piece at an angle (k8s-cluster: two
  // connectors converging on one glyph point, read as a doubled line)
  const { TEMPLATES } = await import('../src/dsl/templates.ts');
  const { codeToDoc } = await import('../src/dsl/index.ts');
  const { routedPolylines } = await import('../src/routing/render.ts');
  const docs = [...FIXTURES.map((f) => [f.id, mermaidToDoc(f.src).doc]), ...TEMPLATES.map((t) => [t.id, codeToDoc(t.code).doc])];
  for (const [id, doc] of docs) {
    const routes = routedPolylines(Object.values(doc.edges), doc.nodes, Object.values(doc.nodes).filter((n) => !n.hidden), true);
    for (const [eid, p] of Object.entries(routes)) {
      const e = doc.edges[eid];
      if (e.routing && e.routing !== 'orthogonal') continue;
      for (let i = 1; i < p.length; i++) {
        const diag = Math.abs(p[i].x - p[i - 1].x) >= 0.5 && Math.abs(p[i].y - p[i - 1].y) >= 0.5;
        assert.ok(!diag, `${id}: ${eid} has a diagonal piece ${JSON.stringify([p[i - 1], p[i]])}`);
      }
    }
  }
});

test('connectors keep off frame titles (15 strikes over the corpus before)', async () => {
  const { routedPolylines } = await import('../src/routing/render.ts');
  const { inkBand } = await import('../src/style/labelGeometry.ts');
  const { THEME } = await import('../src/engine/theme.ts');
  const hit = (a, b, r) => Math.max(a.x, b.x) >= r.x && Math.min(a.x, b.x) <= r.x + r.w
    && Math.max(a.y, b.y) >= r.y && Math.min(a.y, b.y) <= r.y + r.h;
  let strikes = 0;
  for (const fx of FIXTURES) {
    const doc = mermaidToDoc(fx.src).doc;
    const routes = routedPolylines(Object.values(doc.edges), doc.nodes, Object.values(doc.nodes).filter((n) => !n.hidden), true);
    const bands = Object.values(doc.nodes).filter((n) => n.kind === 'group' || n.kind === 'plane')
      .map((n) => ({ id: n.id, r: inkBand(n, { ...(THEME.node[n.styleKey ?? n.kind] ?? {}), ...(n.style ?? {}) }, 0) }))
      .filter((b) => b.r);
    for (const e of Object.values(doc.edges)) {
      const p = routes[e.id] ?? [];
      for (const b of bands) {
        if (b.id === e.from.node || b.id === e.to.node) continue;
        if (p.some((q, i) => i > 0 && hit(p[i - 1], q, b.r))) strikes++;
      }
    }
  }
  // measured when written: 3 left (aircraft 2, ecommerce 1), where no route
  // round the title was clear of everything else
  assert.ok(strikes <= 3, `${strikes} connectors run through a frame title`);
});

test('a decision sends the forward branch straight when a straight line is free', () => {
  // gen-flow-td `Check 2?`: "Yes" to the shape level on its left used to
  // leave by the south vertex and loop back up, because the "No" (a return,
  // up and to the left) had taken the west one on direction alone
  const fx = FIXTURES.find((f) => f.id === 'gen-flow-td');
  const doc = mermaidToDoc(fx.src).doc;
  const yes = Object.values(doc.edges).find((e) => doc.nodes[e.from.node]?.text?.startsWith('Check 2') && /yes/i.test(e.label ?? ''));
  assert.ok(yes, 'the Yes branch of Check 2?');
  const pts = routeGraph(Object.values(doc.edges), doc.nodes, Object.values(doc.nodes), {})[yes.id].points;
  assert.equal(pts.length, 2, `Yes is one straight run: ${JSON.stringify(pts)}`);
});

test('connector ends keep clear of box corners, and lone decision ends sit on a vertex', () => {
  // 97 arrowheads sat 9.6 px from a rounded corner (the 0.34 slot clamp), and
  // 59 decision ends slid down a slanted face — the audit's D8a and D11
  let corner = 0, onCorner = 0, offVertex = 0;
  for (const fx of FIXTURES) {
    const doc = mermaidToDoc(fx.src).doc;
    const routes = routeGraph(Object.values(doc.edges), doc.nodes, Object.values(doc.nodes), {});
    const perVertex = new Map();
    for (const e of Object.values(doc.edges)) {
      const pts = routes[e.id]?.points;
      if (!pts) continue;
      for (const [id, p] of [[e.from.node, pts[0]], [e.to.node, pts[pts.length - 1]]]) {
        const n = doc.nodes[id];
        if (!n || n.kind === 'group') continue;
        if (n.kind === 'decision') {
          const vs = [[n.x + n.w / 2, n.y], [n.x + n.w, n.y + n.h / 2], [n.x + n.w / 2, n.y + n.h], [n.x, n.y + n.h / 2]];
          const k = vs.findIndex(([x, y]) => Math.hypot(p.x - x, p.y - y) < 2);
          const key = `${id}|${k}`;
          perVertex.set(key, (perVertex.get(key) ?? 0) + 1);
          if (k < 0) offVertex++;
          continue;
        }
        const onH = Math.abs(p.y - n.y) < 1 || Math.abs(p.y - n.y - n.h) < 1;
        const onV = Math.abs(p.x - n.x) < 1 || Math.abs(p.x - n.x - n.w) < 1;
        const face = onH ? n.w : onV ? n.h : 0;
        if (face < 2 * 18) continue;
        const along = onH ? Math.min(p.x - n.x, n.x + n.w - p.x) : Math.min(p.y - n.y, n.y + n.h - p.y);
        if (along < 17.5) corner++;
        if (along < 9.5) onCorner++;
      }
    }
  }
  // measured when written, over the corpus: 5 ends within 10 px of a corner
  // and 41 within 18, against 97 heads on a corner at the old 0.34 clamp. The
  // rest are stub moves on short faces; holding those to 18 px cost 60 bends.
  assert.ok(onCorner <= 5, `${onCorner} connector ends on a box's rounded corner`);
  // M16 (seating, alignment): 41 → 44 — ecommerce +2, gen-arch-c +1, stub
  // moves on the faces the re-seated shapes now share; routed crossings 55 → 46
  // no shared tracks (fans and inferred buses keep lanes of their own): 44 →
  // 48, fan members spread along their face; review 5.75 → 5.03
  assert.ok(corner <= 48, `${corner} connector ends within 18 px of a box corner`);
  // ends that share a vertex with another are spread on purpose; measured
  // when written: 14 left across corpus and templates, all of them shared
  assert.ok(offVertex <= 16, `${offVertex} decision ends off their vertex`);
});
