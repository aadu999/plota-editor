/**
 * Is the router actually finding the shortest path?
 *
 * Everything here is checked against a reference that shares no code with the
 * router: a plain Dijkstra over a uniform 2 px grid, written in this file. All
 * fixture coordinates, clearances and stubs are even, so every coordinate that
 * can appear on an optimal rectilinear path lies on that grid and the
 * reference is *exact*, not an approximation.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { routeOrthogonal, pathIsClear, clearRouterCache, inflateRect } from '../src/engine/router.ts';

const CLEAR = 16;
const LAMBDA = 30;
const STEP = 2;
const EPS = 0.01;

const enters = (ax, ay, bx, by, r) => {
  const x0 = r.x + EPS, x1 = r.x + r.w - EPS, y0 = r.y + EPS, y1 = r.y + r.h - EPS;
  if (x1 <= x0 || y1 <= y0) return false;
  return Math.max(ax, bx) > x0 && Math.min(ax, bx) < x1 &&
         Math.max(ay, by) > y0 && Math.min(ay, by) < y1;
};

/** length + λ·bends of a finished polyline */
function cost(pts, lambda = LAMBDA) {
  let len = 0, bends = 0;
  for (let i = 1; i < pts.length; i++) {
    len += Math.abs(pts[i].x - pts[i - 1].x) + Math.abs(pts[i].y - pts[i - 1].y);
    if (i > 1) {
      const h1 = Math.abs(pts[i - 2].y - pts[i - 1].y) < 0.5;
      const h2 = Math.abs(pts[i - 1].y - pts[i].y) < 0.5;
      if (h1 !== h2) bends++;
    }
  }
  return { len, bends, cost: len + bends * lambda };
}

/**
 * Independent optimum: uniform-grid Dijkstra over states (x, y, axis).
 * The path leaves `from` along fromDir and arrives at `to` along −toDir; those
 * two rays may pass out through the shape their own port sits on and nothing
 * else, which is exactly the router's contract.
 */
function reference(req, lambda = LAMBDA, clearance = CLEAR) {
  const obs = req.obstacles.map((o) => inflateRect(o, clearance));
  const xs = [req.from.x, req.to.x, ...req.obstacles.flatMap((o) => [o.x, o.x + o.w])];
  const ys = [req.from.y, req.to.y, ...req.obstacles.flatMap((o) => [o.y, o.y + o.h])];
  const pad = 160;
  const ev = (v) => Math.round(v / 2) * 2;
  const x0 = ev(Math.min(...xs) - pad), y0 = ev(Math.min(...ys) - pad);
  const x1 = ev(Math.max(...xs) + pad), y1 = ev(Math.max(...ys) + pad);
  const nx = (x1 - x0) / STEP + 1, ny = (y1 - y0) / STEP + 1;
  const ix = (v) => Math.round((v - x0) / STEP), iy = (v) => Math.round((v - y0) / STEP);

  const N = nx * ny;
  const hOK = new Uint8Array(N), vOK = new Uint8Array(N);
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
    const ax = x0 + i * STEP, ay = y0 + j * STEP;
    let h = i + 1 < nx, v = j + 1 < ny;
    for (const r of obs) {
      if (h && enters(ax, ay, ax + STEP, ay, r)) h = false;
      if (v && enters(ax, ay, ax, ay + STEP, r)) v = false;
    }
    hOK[i * ny + j] = h ? 1 : 0; vOK[i * ny + j] = v ? 1 : 0;
  }
  const free = (px, py) => !obs.some((r) => px > r.x + EPS && px < r.x + r.w - EPS &&
                                            py > r.y + EPS && py < r.y + r.h - EPS);
  // only the shape a port physically sits on is transparent to its own ray
  const own = (p) => obs.filter((r) =>
    !(p.x > r.x + clearance - 1 && p.x < r.x + r.w - clearance + 1 &&
      p.y > r.y + clearance - 1 && p.y < r.y + r.h - clearance + 1));

  const rayPoints = (p, d) => {
    const skip = own(p);
    const out = [];
    for (let k = 1; k < 500; k++) {
      const px = p.x + d.x * k * STEP, py = p.y + d.y * k * STEP;
      if (px < x0 || py < y0 || px > x1 || py > y1) break;
      const qx = px - d.x * STEP, qy = py - d.y * STEP;
      if (k > 1 && skip.some((r) => enters(qx, qy, px, py, r))) break;
      if (!free(px, py)) continue;
      out.push({ i: ix(px), j: iy(py), run: k * STEP });
    }
    return out;
  };

  const axisOf = (d) => (Math.abs(d.x) > Math.abs(d.y) ? 0 : 1);
  const sa = axisOf(req.fromDir), ea = axisOf(req.toDir);
  const seeds = rayPoints(req.from, req.fromDir);
  const lands = new Map();
  for (const l of rayPoints(req.to, req.toDir)) {
    const c = l.i * ny + l.j;
    if (!lands.has(c) || l.run < lands.get(c)) lands.set(c, l.run);
  }
  if (!seeds.length || !lands.size) return null;

  const dist = new Float64Array(N * 2).fill(Infinity);
  const heap = [];
  const push = (k, g) => {
    heap.push([k, g]);
    let c = heap.length - 1;
    while (c > 0) { const p = (c - 1) >> 1; if (heap[p][1] <= heap[c][1]) break;
      [heap[p], heap[c]] = [heap[c], heap[p]]; c = p; }
  };
  const pop = () => {
    const top = heap[0], last = heap.pop();
    if (heap.length) { heap[0] = last; let p = 0;
      for (;;) { const l = p * 2 + 1, r = l + 1; let m = p;
        if (l < heap.length && heap[l][1] < heap[m][1]) m = l;
        if (r < heap.length && heap[r][1] < heap[m][1]) m = r;
        if (m === p) break; [heap[m], heap[p]] = [heap[p], heap[m]]; p = m; } }
    return top;
  };
  for (const s of seeds) {
    const k = (s.i * ny + s.j) * 2 + sa;
    if (s.run < dist[k]) { dist[k] = s.run; push(k, s.run); }
  }
  let best = Infinity;
  const seen = new Uint8Array(N * 2);
  while (heap.length) {
    const [k, g] = pop();
    if (seen[k]) continue; seen[k] = 1;
    if (g >= best) break;
    const a = k & 1, cij = k >> 1, ci = (cij / ny) | 0, cj = cij % ny;
    const close = lands.get(cij);
    if (close !== undefined) best = Math.min(best, g + close + (a === ea ? 0 : lambda));
    const mv = [
      [ci + 1, cj, 0, hOK[cij]], [ci - 1, cj, 0, ci > 0 ? hOK[(ci - 1) * ny + cj] : 0],
      [ci, cj + 1, 1, vOK[cij]], [ci, cj - 1, 1, cj > 0 ? vOK[ci * ny + cj - 1] : 0],
    ];
    for (const [i, j, d, ok] of mv) {
      if (!ok || i < 0 || j < 0 || i >= nx || j >= ny) continue;
      const ng = g + STEP + (a === d ? 0 : lambda);
      const nk = (i * ny + j) * 2 + d;
      if (ng < dist[nk]) { dist[nk] = ng; push(nk, ng); }
    }
  }
  return Number.isFinite(best) ? best : null;
}

// ── fixtures ──────────────────────────────────────────────────────
const box = (id, x, y, w, h) => ({ id, x, y, w, h });
const NORM = { e: { x: 1, y: 0 }, w: { x: -1, y: 0 }, n: { x: 0, y: -1 }, s: { x: 0, y: 1 } };
const port = (r, f) =>
  f === 'e' ? { x: r.x + r.w, y: r.y + r.h / 2 } :
  f === 'w' ? { x: r.x, y: r.y + r.h / 2 } :
  f === 'n' ? { x: r.x + r.w / 2, y: r.y } : { x: r.x + r.w / 2, y: r.y + r.h };

const req = (A, fa, B, ta, extra = []) => ({
  from: port(A, fa), fromDir: NORM[fa],
  to: port(B, ta), toDir: NORM[ta],
  obstacles: [A, B, ...extra], clearance: CLEAR, bendCost: LAMBDA,
});

const mk = (s) => () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const ev = (v) => Math.round(v / 2) * 2;
/** widths and heights are multiples of four so face midpoints stay even, and
 *  every coordinate an optimal path can use is therefore on the 2 px reference
 *  grid — otherwise the reference is off by up to one pixel per endpoint. */
const ev4 = (v) => Math.round(v / 4) * 4;

/** deterministic scenes with two shapes, their ports, and 1–5 walls between */
function randomScenes(count, seed) {
  const rnd = mk(seed);
  const faces = ['e', 'w', 'n', 's'];
  const ovl = (a, b, g) => a.x - g < b.x + b.w && a.x + a.w + g > b.x &&
                           a.y - g < b.y + b.h && a.y + a.h + g > b.y;
  const out = [];
  let guard = 0;
  while (out.length < count && guard++ < count * 60) {
    const A = box('A', ev(30 + rnd() * 60), ev(60 + rnd() * 300), ev4(90 + rnd() * 40), ev4(50 + rnd() * 30));
    const B = box('B', ev(620 + rnd() * 60), ev(60 + rnd() * 300), ev4(90 + rnd() * 40), ev4(50 + rnd() * 30));
    const walls = [];
    const n = 1 + Math.floor(rnd() * 5);
    for (let i = 0; i < n; i++) {
      const r = box('o' + i, ev(200 + rnd() * 360), ev(50 + rnd() * 320),
        ev4(60 + rnd() * 110), ev4(50 + rnd() * 100));
      if ([A, B, ...walls].some((o) => ovl(r, o, 40))) continue;
      walls.push(r);
    }
    if (!walls.length) continue;
    out.push(req(A, faces[Math.floor(rnd() * 4)], B, faces[Math.floor(rnd() * 4)], walls));
  }
  return out;
}

// ── optimality ────────────────────────────────────────────────────

test('an unobstructed straight shot is exactly straight', () => {
  const A = box('A', 100, 200, 120, 80);
  const B = box('B', 600, 200, 120, 80);
  const r = routeOrthogonal(req(A, 'e', B, 'w'));
  assert.deepEqual(r.points, [{ x: 220, y: 240 }, { x: 600, y: 240 }]);
  assert.equal(r.bends, 0);
  assert.equal(r.length, 380);
});

test('one wall in the way costs exactly the detour around its nearer side', () => {
  // Wall spans y 120..360, centred on the connector's y = 240. Its inflated
  // top is 104 and inflated bottom 376; the ports are at y = 240, so going
  // over costs 2×(240−104) = 272 extra and going under 2×(376−240) = 272 —
  // a genuine tie, and either answer is optimal. Shift the wall so the
  // shorter side is unambiguous.
  const A = box('A', 100, 200, 120, 80);
  const B = box('B', 600, 200, 120, 80);
  const wall = box('w', 350, 100, 100, 200);   // inflated: y 84..316
  const r = routeOrthogonal(req(A, 'e', B, 'w', [wall]));
  assert.equal(r.bends, 4);
  // down and back: 380 across + 2×(316−240) vertical
  assert.equal(r.length, 380 + 2 * (316 - 240));
  assert.ok(pathIsClear(r.points, [wall], 0), 'must not enter the wall');
});

test('a face pointing away turns as soon as it is clear of its own shape', () => {
  // The port is on A's west face but the target is due east: the optimal
  // answer steps one clearance clear and turns, not a fixed-length stub.
  const A = box('A', 300, 200, 120, 80);
  const B = box('B', 700, 200, 120, 80);
  const r = routeOrthogonal(req(A, 'w', B, 'w'));
  assert.equal(r.points[0].x, 300);
  assert.equal(r.points[1].x, 300 - CLEAR, 'turns at the clearance, not at a padded stub');
});

test('every hand-built case matches the independent grid reference exactly', () => {
  const A = box('A', 100, 200, 120, 80);
  const B = box('B', 640, 200, 120, 80);
  const cases = [
    req(A, 'e', B, 'w'),
    req(A, 'e', B, 'w', [box('w1', 350, 100, 100, 200)]),
    req(A, 'e', B, 'w', [box('w1', 340, 60, 80, 200), box('w2', 480, 260, 80, 200)]),
    req(A, 'n', B, 's', [box('w1', 340, 140, 120, 200)]),
    req(A, 's', B, 'n', [box('w1', 300, 300, 260, 60)]),
    req(A, 'w', B, 'e', [box('w1', 360, 160, 100, 160)]),
    // a pocket: three sides walled, one way out
    req(A, 'e', B, 'w', [box('p1', 260, 100, 60, 300), box('p2', 320, 100, 200, 60)]),
  ];
  for (const [i, c] of cases.entries()) {
    const got = cost(routeOrthogonal(c).points);
    const want = reference(c);
    assert.ok(want !== null, `case ${i}: reference found no path`);
    assert.ok(Math.abs(got.cost - want) < 0.51,
      `case ${i}: router ${got.cost} vs optimum ${want}`);
  }
});

test('the optimality gap over 60 random scenes is exactly zero', () => {
  let worst = 1, checked = 0;
  for (const c of randomScenes(60, 1234567)) {
    const want = reference(c);
    if (want === null) continue;
    checked++;
    const got = cost(routeOrthogonal(c).points).cost;
    worst = Math.max(worst, got / want);
  }
  assert.ok(checked >= 50, `only ${checked} scenes were solvable`);
  assert.ok(worst < 1.0001, `worst optimality ratio ${worst.toFixed(4)}`);
});

// ── completeness ──────────────────────────────────────────────────

test('a clean path is found whenever one exists', () => {
  let n = 0;
  for (const c of randomScenes(80, 424242)) {
    if (reference(c) === null) continue;
    n++;
    const r = routeOrthogonal(c);
    assert.ok(r.exact, 'search must not fall back when a path exists');
    const others = c.obstacles.filter((o) => o.id !== 'A' && o.id !== 'B');
    assert.ok(pathIsClear(r.points, others, 1),
      `route entered a shape: ${JSON.stringify(r.points)}`);
  }
  assert.ok(n >= 60, `only ${n} scenes exercised`);
});

test('a completely walled-in port still returns an orthogonal polyline', () => {
  const A = box('A', 300, 300, 100, 60);
  const B = box('B', 700, 300, 120, 80);
  const cage = [
    box('c1', 270, 240, 160, 20), box('c2', 270, 400, 160, 20),
    box('c3', 250, 240, 20, 180), box('c4', 430, 240, 20, 180),
  ];
  const r = routeOrthogonal(req(A, 'e', B, 'w', cage));
  assert.ok(r.points.length >= 2);
  for (let i = 1; i < r.points.length; i++) {
    const a = r.points[i - 1], b = r.points[i];
    assert.ok(Math.abs(a.x - b.x) < 0.51 || Math.abs(a.y - b.y) < 0.51,
      'every segment stays axis-aligned even when caged');
  }
  assert.equal(r.points[0].x, 400);
  assert.equal(r.points[r.points.length - 1].x, 700);
});

test('endpoints inside a container are routed, not abandoned', () => {
  const outer = box('outer', 200, 150, 600, 400);
  const A = box('A', 260, 220, 120, 80);
  const B = box('B', 620, 400, 120, 80);
  const r = routeOrthogonal(req(A, 'e', B, 'w', [outer]));
  assert.ok(r.points.length >= 2);
  assert.deepEqual(r.points[0], { x: 380, y: 260 });
  assert.deepEqual(r.points[r.points.length - 1], { x: 620, y: 440 });
});

test('two endpoint shapes that overlap still produce a path', () => {
  const A = box('A', 300, 300, 160, 90);
  const B = box('B', 380, 340, 160, 90);
  const r = routeOrthogonal(req(A, 'n', B, 's'));
  assert.ok(r.points.length >= 2);
  for (let i = 1; i < r.points.length; i++) {
    const a = r.points[i - 1], b = r.points[i];
    assert.ok(Math.abs(a.x - b.x) < 0.51 || Math.abs(a.y - b.y) < 0.51);
  }
});

// ── determinism ───────────────────────────────────────────────────

test('identical input gives byte-identical output, cache warm or cold', () => {
  for (const c of randomScenes(25, 99)) {
    clearRouterCache();
    const cold = JSON.stringify(routeOrthogonal(c).points);
    const warm = JSON.stringify(routeOrthogonal(c).points);
    const again = JSON.stringify(routeOrthogonal({ ...c, obstacles: [...c.obstacles] }).points);
    assert.equal(warm, cold, 'cached grid changed the answer');
    assert.equal(again, cold, 'a fresh obstacle array changed the answer');
  }
});

test('the order obstacles are listed in does not change the route', () => {
  for (const c of randomScenes(20, 31337)) {
    const a = JSON.stringify(routeOrthogonal(c).points);
    const shuffled = [...c.obstacles].reverse();
    const b = JSON.stringify(routeOrthogonal({ ...c, obstacles: shuffled }).points);
    assert.equal(b, a);
  }
});

// ── monotonicity ──────────────────────────────────────────────────

test('adding an obstacle never shortens the route', () => {
  const rnd = mk(20260824);
  let checked = 0;
  for (const c of randomScenes(40, 7654321)) {
    const before = routeOrthogonal(c);
    if (!before.exact) continue;
    const b0 = cost(before.points).cost;
    for (let k = 0; k < 2; k++) {
      const extra = box('x' + k, ev(180 + rnd() * 420), ev(40 + rnd() * 380),
        ev(50 + rnd() * 90), ev(50 + rnd() * 90));
      // an extra shape sitting on a port is a different problem, not a harder
      // version of this one — skip those
      const holds = (p) => p.x > extra.x - CLEAR && p.x < extra.x + extra.w + CLEAR &&
                           p.y > extra.y - CLEAR && p.y < extra.y + extra.h + CLEAR;
      if (holds(c.from) || holds(c.to)) continue;
      const after = routeOrthogonal({ ...c, obstacles: [...c.obstacles, extra] });
      if (!after.exact) continue;
      checked++;
      assert.ok(cost(after.points).cost >= b0 - 0.51,
        `adding a shape shortened the route: ${b0} -> ${cost(after.points).cost}`);
    }
  }
  assert.ok(checked >= 30, `only ${checked} comparisons made`);
});

test('removing the only wall gives back the straight shot', () => {
  const A = box('A', 100, 200, 120, 80);
  const B = box('B', 600, 200, 120, 80);
  const wall = box('w', 350, 100, 100, 200);
  const withWall = cost(routeOrthogonal(req(A, 'e', B, 'w', [wall])).points).cost;
  const without = cost(routeOrthogonal(req(A, 'e', B, 'w')).points).cost;
  assert.ok(withWall > without);
  assert.equal(without, 380);
});

// ── the objective ─────────────────────────────────────────────────

test('λ trades bends against length in the direction it claims to', () => {
  const A = box('A', 60, 300, 100, 60);
  const B = box('B', 800, 300, 100, 60);
  const walls = [];
  const rnd = mk(555);
  for (let i = 0; i < 14; i++) {
    walls.push(box('o' + i, ev(200 + rnd() * 520), ev(60 + rnd() * 400),
      ev(40 + rnd() * 60), ev(40 + rnd() * 60)));
  }
  const base = { ...req(A, 'e', B, 'w', walls) };
  const lo = cost(routeOrthogonal({ ...base, bendCost: 0 }).points, 0);
  const hi = cost(routeOrthogonal({ ...base, bendCost: 240 }).points, 0);
  assert.ok(hi.bends <= lo.bends, 'a large λ must not produce more bends');
  assert.ok(hi.len >= lo.len - 0.51, 'a large λ must not produce a shorter path');
});

test('ports closer than a clearance are joined directly, not lapped around', () => {
  // A start marker drawn on top of the state it starts: the marker's east
  // port is 12 px *left* of the state's west port, so honouring both normals
  // means a full lap of the state. That is the true optimum of the stated
  // problem and it looks absurd, so this window degrades deliberately.
  const state = box('state', 34, 132, 194, 106);
  const marker = box('marker', 30, 177, 16, 16);
  const r = routeOrthogonal({
    from: { x: 46, y: 185 }, fromDir: NORM.e,
    to: { x: 34, y: 185 }, toDir: NORM.w,
    obstacles: [marker, state], clearance: CLEAR, bendCost: LAMBDA,
  });
  assert.deepEqual(r.points, [{ x: 46, y: 185 }, { x: 34, y: 185 }]);
  assert.equal(r.exact, false, 'the degradation must be reported, not hidden');
});

test('a normal short edge is not caught by the degenerate-overlap rule', () => {
  const A = box('A', 100, 200, 120, 80);
  const B = box('B', 260, 200, 120, 80);
  const r = routeOrthogonal(req(A, 'e', B, 'w'));
  assert.equal(r.exact, true);
  assert.deepEqual(r.points, [{ x: 220, y: 240 }, { x: 260, y: 240 }]);
});

test('a diagonal port normal is accepted and projected onto its dominant axis', () => {
  const A = box('A', 100, 200, 120, 80);
  const B = box('B', 600, 200, 120, 80);
  const r = routeOrthogonal({
    from: { x: 220, y: 240 }, fromDir: { x: 0.92, y: -0.38 },   // a diamond's NE normal
    to: { x: 600, y: 240 }, toDir: { x: -0.71, y: 0.71 },
    obstacles: [A, B], clearance: CLEAR, bendCost: LAMBDA,
  });
  for (let i = 1; i < r.points.length; i++) {
    const a = r.points[i - 1], b = r.points[i];
    assert.ok(Math.abs(a.x - b.x) < 0.51 || Math.abs(a.y - b.y) < 0.51,
      'a diagonal normal must not produce a diagonal segment');
  }
  assert.deepEqual(r.points[0], { x: 220, y: 240 });
  assert.deepEqual(r.points[r.points.length - 1], { x: 600, y: 240 });
});

test('a zero port normal is resolved from the geometry', () => {
  const A = box('A', 100, 200, 120, 80);
  const B = box('B', 600, 200, 120, 80);
  const r = routeOrthogonal({
    from: { x: 220, y: 240 }, fromDir: { x: 0, y: 0 },
    to: { x: 600, y: 240 }, toDir: { x: 0, y: 0 },
    obstacles: [A, B], clearance: CLEAR, bendCost: LAMBDA,
  });
  assert.deepEqual(r.points, [{ x: 220, y: 240 }, { x: 600, y: 240 }]);
});
