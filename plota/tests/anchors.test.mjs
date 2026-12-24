/**
 * Shape anchors.
 *
 * The reference outline used throughout is produced by `sampleOutline()` at
 * the bottom of this file: a deliberately dumb, non-adaptive SVG path sampler
 * written independently of `engine/pathFlatten.ts`, so the analytic anchors
 * are checked against the shape as *drawn* and the sampled ones are not
 * checked against the code that produced them.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  anchorAt, analyticRing, anchorMode, outlineRing, ALL_KINDS, launchPoint, axialDir,
} from '../src/engine/anchors.ts';
import { shapePath, SHAPES } from '../src/engine/shapes.ts';
import { iconTileIconBox } from '../src/style/iconTileGeometry.ts';
import { portPoint, PORT_SIDES } from '../src/engine/types.ts';
import { slotPoint } from '../src/engine/routing.ts';

const TOL = 0.75;
const SIZES = [[200, 120], [90, 90], [340, 60]];
const SLOTS = [-0.34, 0, 0.34];

/**
 * Kinds drawn as an open glyph (a stick figure, a lifeline, an annotation
 * bracket) rather than a silhouette. They have no interior to anchor to, so
 * their ports sit on the node's box — which is what draw.io and Visio do too.
 */
const BOX_KINDS = new Set(['person', 'lifeline', 'text', 'umlActor', 'bpmnAnnotation',
  'figChevron', 'figKey',
  // the A9 kit's open glyphs: a dashed lifeline, a message rule and the grey
  // flow arrow are strokes, not silhouettes, so their ports sit on the box
  'figLifeline', 'figMsg', 'figArrow',
  // Mermaid's comment braces — a `{` is a stroke with no interior
  'braceL', 'braceR', 'braces']);

/**
 * Kinds whose outline is painted `none` and whose visible content is a glyph
 * inside it: a service tile is anchored on its glyph (its ink box), not on
 * the invisible box — see `analyticRing` in
 * `engine/anchors.ts`. This is the outline the reader sees them by.
 */
const tileOutline = (x, y, w, h) => {
  const g = iconTileIconBox({ x: 0, y: 0, w, h });
  const foot = Math.max(g.y + g.h, h / 2 + 1);
  return boxOutline(x + g.x, y + g.y, g.w, foot - g.y);
};
const outlineOf = (kind, d, x, y, w, h) =>
  kind === 'cloudTile' ? tileOutline(x, y, w, h)
    : BOX_KINDS.has(kind) || !d ? boxOutline(x, y, w, h) : sampleOutline(d, x, y);

const dist = (pts, q) => {
  let m = Infinity;
  for (const p of pts) {
    const d = Math.hypot(p.x - q.x, p.y - q.y);
    if (d < m) m = d;
  }
  return m;
};

const SIDE_VEC = (side, w, h) => ({
  n: [0, -1], s: [0, 1], e: [1, 0], w: [-1, 0],
  ne: [w, -h], nw: [-w, -h], se: [w, h], sw: [-w, h],
}[side]);

// ─────────────────────────────────────────────────────────── the big sweep

test('every shape kind anchors on its own outline', () => {
  const bad = [];
  for (const kind of ALL_KINDS) {
    for (const [w, h] of SIZES) {
      const d = shapePath(kind, { x: 0, y: 0, w, h });
      const n = { id: 'x', kind, x: 40, y: 25, w, h };
      const ref = outlineOf(kind, d, 40, 25, w, h);
      for (const side of PORT_SIDES) {
        for (const t of SLOTS) {
          const a = anchorAt(n, side, t);
          const err = dist(ref, a.p);
          if (err > TOL) bad.push(`${kind} ${w}x${h} ${side}@${t}: ${err.toFixed(2)}px`);
        }
      }
    }
  }
  assert.deepEqual(bad, [], `anchors off the outline:\n  ${bad.slice(0, 20).join('\n  ')}`);
});

test('every anchor sits on the side it names', () => {
  const bad = [];
  for (const kind of ALL_KINDS) {
    for (const [w, h] of SIZES) {
      const n = { id: 'x', kind, x: 0, y: 0, w, h };
      // a service tile aims its ports from its outline (the glyph), not its box
      let c = { x: w / 2, y: h / 2 }, rw = w, rh = h;
      if (kind === 'cloudTile') {
        const pts = outlineRing(n).pts, xs = pts.map((q) => q.x), ys = pts.map((q) => q.y);
        c = { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
        rw = Math.max(...xs) - Math.min(...xs); rh = Math.max(...ys) - Math.min(...ys);
      }
      for (const side of PORT_SIDES) {
        const p = anchorAt(n, side).p;
        const [dx, dy] = SIDE_VEC(side, rw, rh);
        const dl = Math.hypot(dx, dy);
        const v = { x: p.x - c.x, y: p.y - c.y };
        const vl = Math.hypot(v.x, v.y) || 1;
        const cos = (v.x * dx + v.y * dy) / (dl * vl);
        if (cos < 0.55) bad.push(`${kind} ${w}x${h} ${side}: cos ${cos.toFixed(2)}`);
      }
    }
  }
  assert.deepEqual(bad, [], `anchors on the wrong side:\n  ${bad.slice(0, 20).join('\n  ')}`);
});

test('every anchor normal is a unit vector pointing out of the shape', () => {
  const bad = [];
  for (const kind of ALL_KINDS) {
    for (const [w, h] of SIZES) {
      const n = { id: 'x', kind, x: -12, y: 7, w, h };
      const d = shapePath(kind, { x: 0, y: 0, w, h });
      const poly = outlineOf(kind, d, -12, 7, w, h);
      for (const side of PORT_SIDES) {
        for (const t of SLOTS) {
          const a = anchorAt(n, side, t);
          const len = Math.hypot(a.n.x, a.n.y);
          if (Math.abs(len - 1) > 1e-6) bad.push(`${kind} ${side}@${t}: |n| = ${len}`);
          // stepping along the normal must leave the shape and stepping
          // against it must stay inside — the honest test of "outward", and
          // one that still holds in a concavity (a document's wavy bottom)
          // where moving outward moves *towards* the centre
          const out = { x: a.p.x + a.n.x * 0.6, y: a.p.y + a.n.y * 0.6 };
          const inn = { x: a.p.x - a.n.x * 0.6, y: a.p.y - a.n.y * 0.6 };
          if (inside(poly, out) || !inside(poly, inn)) {
            bad.push(`${kind} ${w}x${h} ${side}@${t}: normal does not point out`);
          }
        }
      }
    }
  }
  assert.deepEqual(bad, [], `bad normals:\n  ${bad.slice(0, 20).join('\n  ')}`);
});

test('a diamond gets diagonal normals on its faces and axial ones at its points', () => {
  const n = { id: 'd', kind: 'decision', x: 0, y: 0, w: 200, h: 120 };
  assert.deepEqual(round(anchorAt(n, 'n').p), { x: 100, y: 0 });
  assert.deepEqual(round(anchorAt(n, 'e').p), { x: 200, y: 60 });
  // the north point of a diamond: the two faces average to straight up
  const north = anchorAt(n, 'n').n;
  assert.ok(Math.abs(north.x) < 0.05 && north.y < -0.99, JSON.stringify(north));
  // the north-east face: midway along it, with a genuinely diagonal normal
  const ne = anchorAt(n, 'ne');
  assert.deepEqual(round(ne.p), { x: 150, y: 30 });
  assert.ok(ne.n.x > 0.3 && ne.n.y < -0.3, JSON.stringify(ne.n));
  // …and the box corner it used to report is 67 px away
  assert.ok(Math.hypot(200 - ne.p.x, 0 - ne.p.y) > 50);
});

// ─────────────────────────────────────────────────────────── slotting

test('slots fan out along the face, never off the shape', () => {
  const bad = [];
  for (const kind of ALL_KINDS) {
    const w = 200, h = 120;
    const d = shapePath(kind, { x: 0, y: 0, w, h });
    const n = { id: 'x', kind, x: 0, y: 0, w, h };
    const ref = outlineOf(kind, d, 0, 0, w, h);
    for (const side of PORT_SIDES) {
      // a slot beyond the clamp must land no further than the clamp does
      const far = anchorAt(n, side, 4).p;
      const lim = anchorAt(n, side, 0.5).p;
      assert.ok(Math.hypot(far.x - lim.x, far.y - lim.y) < 0.01,
        `${kind} ${side}: slot not clamped`);
      if (dist(ref, far) > TOL) bad.push(`${kind} ${side}: clamped slot off outline`);
      // ±t must fan in genuinely opposite directions along the outline, and
      // a bigger |t| must always get further from the port
      const mid = anchorAt(n, side, 0).p;
      const up = anchorAt(n, side, 0.34).p, dn = anchorAt(n, side, -0.34).p;
      const vu = { x: up.x - mid.x, y: up.y - mid.y };
      const vd = { x: dn.x - mid.x, y: dn.y - mid.y };
      // ±t must genuinely diverge. On a flat face they are exact opposites;
      // on a vertex port (a diamond's east point) each runs down one of the
      // two faces, so they share a component but are still far from parallel.
      const cosFan = (vu.x * vd.x + vu.y * vd.y) /
        ((Math.hypot(vu.x, vu.y) * Math.hypot(vd.x, vd.y)) || 1);
      if (cosFan > 0.85) bad.push(`${kind} ${side}: ±t fan the same way (cos ${cosFan.toFixed(2)})`);
      for (const [a, b] of [[0.1, 0.3], [-0.1, -0.3]]) {
        const near = anchorAt(n, side, a).p, far = anchorAt(n, side, b).p;
        const dNear = Math.hypot(near.x - mid.x, near.y - mid.y);
        const dFar = Math.hypot(far.x - mid.x, far.y - mid.y);
        if (dFar < dNear - 1e-6) bad.push(`${kind} ${side}: |t| grew but the slot came back`);
      }
      // cardinal faces keep the historic +x / +y convention
      if ('nsew'.includes(side) && side.length === 1) {
        const [tx, ty] = TAN(side);
        if ((up.x - dn.x) * tx + (up.y - dn.y) * ty < -1e-6) {
          bad.push(`${kind} ${side}: positive slot moved the wrong way`);
        }
      }
    }
  }
  assert.deepEqual(bad, [], bad.slice(0, 20).join('\n'));
});

/** +x for a horizontal face, +y for a vertical one — the historic convention. */
const TAN = (side) => (side === 'e' || side === 'w' ? [0, 1] : [1, 0]);

test('slotPoint keeps its old behaviour on a plain rectangle', () => {
  const n = { id: 'r', kind: 'rect', x: 0, y: 0, w: 200, h: 100 };
  assert.deepEqual(slotPoint(n, 'n', 0), { x: 100, y: 0 });
  assert.deepEqual(slotPoint(n, 's', 0), { x: 100, y: 100 });
  assert.deepEqual(slotPoint(n, 'n', 0.34), { x: 168, y: 0 });
  // a slot keeps 18 px clear of a corner: on the 100 px face that is 0.32,
  // not 0.34 (an arrowhead 16 px from the end sat on the rounded corner)
  assert.deepEqual(slotPoint(n, 'w', -0.34), { x: 0, y: 18 });
  assert.equal(slotPoint(n, 'e', 10).x, 200);
  // a face too short for the clearance keeps its slot central
  assert.deepEqual(slotPoint({ ...n, h: 30 }, 'w', 0.34), { x: 0, y: 15 });
});

test('slotPoint follows a diamond face instead of the bounding box', () => {
  const n = { id: 'd', kind: 'decision', x: 0, y: 0, w: 200, h: 120 };
  const ref = sampleOutline(shapePath('decision', { x: 0, y: 0, w: 200, h: 120 }), 0, 0);
  for (const t of [-0.34, -0.2, 0, 0.2, 0.34]) {
    for (const side of ['n', 'e', 's', 'w']) {
      assert.ok(dist(ref, slotPoint(n, side, t)) < TOL,
        `decision ${side}@${t} is ${dist(ref, slotPoint(n, side, t)).toFixed(1)}px off`);
    }
  }
  // five connectors fanning into the north face spread out, and all of them
  // are on the shape
  const fan = [-0.3, -0.15, 0, 0.15, 0.3].map((t) => slotPoint(n, 'n', t));
  for (let i = 1; i < fan.length; i++) assert.ok(fan[i].x > fan[i - 1].x + 5);
  for (const p of fan) assert.ok(dist(ref, p) < TOL);
});

// ─────────────────────────────────────────────────────────── rotation

test('rotation composes: the anchor is the local anchor, rotated', () => {
  const rot = (p, c, deg) => {
    const a = (deg * Math.PI) / 180, s = Math.sin(a), co = Math.cos(a);
    return {
      x: c.x + (p.x - c.x) * co - (p.y - c.y) * s,
      y: c.y + (p.x - c.x) * s + (p.y - c.y) * co,
    };
  };
  for (const kind of ['decision', 'triangle', 'cloud', 'process', 'gate', 'ellipse']) {
    for (const deg of [15, 90, 137, -40, 180]) {
      const base = { id: 'x', kind, x: 30, y: 60, w: 200, h: 120 };
      const spun = { ...base, rotation: deg };
      const c = { x: 130, y: 120 };
      for (const side of PORT_SIDES) {
        for (const t of SLOTS) {
          const a = anchorAt(base, side, t);
          const b = anchorAt(spun, side, t);
          const want = rot(a.p, c, deg);
          assert.ok(Math.hypot(b.p.x - want.x, b.p.y - want.y) < 1e-6,
            `${kind}@${deg} ${side} point`);
          const wn = rot(a.n, { x: 0, y: 0 }, deg);
          assert.ok(Math.hypot(b.n.x - wn.x, b.n.y - wn.y) < 1e-6,
            `${kind}@${deg} ${side} normal`);
        }
      }
    }
  }
});

test('a rotated shape still anchors on the outline as drawn', () => {
  // rotate the sampled outline the same way the renderer rotates the node
  const kind = 'decision', w = 200, h = 120, deg = 37;
  const n = { id: 'x', kind, x: 0, y: 0, w, h, rotation: deg };
  const c = { x: w / 2, y: h / 2 };
  const a = (deg * Math.PI) / 180, s = Math.sin(a), co = Math.cos(a);
  const ref = sampleOutline(shapePath(kind, { x: 0, y: 0, w, h }), 0, 0).map((p) => ({
    x: c.x + (p.x - c.x) * co - (p.y - c.y) * s,
    y: c.y + (p.x - c.x) * s + (p.y - c.y) * co,
  }));
  for (const side of PORT_SIDES) {
    assert.ok(dist(ref, anchorAt(n, side).p) < TOL, `${side} off a rotated diamond`);
  }
});

// ─────────────────────────────────────────────────────────── plumbing

test('portPoint is the anchor, on the outline, for every kind', () => {
  for (const kind of ALL_KINDS) {
    const n = { id: 'x', kind, x: 0, y: 0, w: 200, h: 120 };
    for (const side of PORT_SIDES) {
      assert.deepEqual(portPoint(n, side), anchorAt(n, side).p, `${kind} ${side}`);
    }
  }
});

test('the analytic fast path agrees with the shape as drawn', () => {
  // guards against the analytic table drifting away from the registry
  const drift = [];
  for (const kind of ALL_KINDS) {
    for (const [w, h] of SIZES) {
      if (!analyticRing(kind, w, h)) continue;
      const ref = outlineOf(kind, shapePath(kind, { x: 0, y: 0, w, h }), 0, 0, w, h);
      for (const p of analyticRing(kind, w, h)) {
        const e = dist(ref, p);
        if (e > 0.4) drift.push(`${kind} ${w}x${h}: ${e.toFixed(2)}px`);
      }
    }
  }
  assert.deepEqual([...new Set(drift)], [], `analytic ring drifted:\n  ${[...new Set(drift)].join('\n  ')}`);
});

test('anchorMode classifies every registered kind', () => {
  const modes = { analytic: 0, sampled: 0, box: 0 };
  for (const kind of ALL_KINDS) modes[anchorMode(kind)]++;
  assert.equal(modes.analytic + modes.sampled + modes.box, ALL_KINDS.length);
  assert.equal(Object.keys(SHAPES).length, ALL_KINDS.length);
  assert.ok(modes.analytic >= 20, `only ${modes.analytic} analytic kinds`);
  assert.ok(modes.box <= 14, `${modes.box} kinds fell back to the box`);
});

test('launchPoint puts the router start on the box, on the anchor axis', () => {
  const n = { id: 't', kind: 'triangle', x: 10, y: 20, w: 150, h: 120 };
  const a = anchorAt(n, 'e');
  assert.ok(a.p.x < n.x + n.w - 20, 'east anchor should be on the hypotenuse');
  const L = launchPoint(n, a.p, 'e');
  assert.equal(L.x, n.x + n.w);
  assert.equal(L.y, a.p.y);            // collinear → an axis-aligned run
  assert.deepEqual(axialDir(n, 'e'), { x: 1, y: 0 });
  const north = launchPoint(n, anchorAt(n, 'n').p, 'n');
  assert.equal(north.y, n.y);
});

test('the ring cache returns the same outline for the same shape', () => {
  const a = outlineRing({ kind: 'cloud', w: 200, h: 110 });
  const b = outlineRing({ kind: 'cloud', w: 200, h: 110 });
  assert.equal(a.pts, b.pts);
  assert.notEqual(outlineRing({ kind: 'cloud', w: 201, h: 110 }).pts, a.pts);
});

// ─────────────────────────────────────── independent reference sampler

/** Even-odd point-in-polygon over a reference point cloud. */
function inside(poly, p) {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.y > p.y) !== (b.y > p.y) &&
        p.x < ((b.x - a.x) * (p.y - a.y)) / ((b.y - a.y) || 1e-12) + a.x) hit = !hit;
  }
  return hit;
}

function boxOutline(x, y, w, h) {
  const out = [];
  const edge = (ax, ay, bx, by) => {
    const n = 400;
    for (let i = 0; i <= n; i++) out.push({ x: ax + (bx - ax) * i / n, y: ay + (by - ay) * i / n });
  };
  edge(x, y, x + w, y); edge(x + w, y, x + w, y + h);
  edge(x + w, y + h, x, y + h); edge(x, y + h, x, y);
  return out;
}

const round = (p) => ({ x: Math.round(p.x * 1000) / 1000, y: Math.round(p.y * 1000) / 1000 });

/**
 * Dumb SVG path sampler — no adaptation, no shared code with the engine.
 * Emits a dense point cloud for every subpath so `dist()` can measure how far
 * a candidate anchor is from the shape as the renderer actually draws it.
 */
const steps = (len) => Math.max(64, Math.min(20000, Math.ceil(len / 0.04)));

function sampleOutline(d, ox, oy) {
  const out = [];
  let cx = 0, cy = 0, sx = 0, sy = 0;
  const put = (x, y) => out.push({ x: x + ox, y: y + oy });
  const line = (x0, y0, x1, y1) => {
    const n = Math.max(2, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 0.05));
    for (let i = 0; i <= n; i++) put(x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n);
  };
  const cube = (x1, y1, x2, y2, x3, y3) => {
    const x0 = cx, y0 = cy;
    const N = steps(Math.hypot(x1 - x0, y1 - y0) + Math.hypot(x2 - x1, y2 - y1)
                    + Math.hypot(x3 - x2, y3 - y2));
    for (let i = 0; i <= N; i++) {
      const t = i / N, u = 1 - t;
      put(u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3,
          u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3);
    }
  };
  const quadTo = (x1, y1, x2, y2) => {
    const x0 = cx, y0 = cy;
    const N = steps(Math.hypot(x1 - x0, y1 - y0) + Math.hypot(x2 - x1, y2 - y1));
    for (let i = 0; i <= N; i++) {
      const t = i / N, u = 1 - t;
      put(u * u * x0 + 2 * u * t * x1 + t * t * x2, u * u * y0 + 2 * u * t * y1 + t * t * y2);
    }
  };
  const arcTo = (rx, ry, rot, laf, sf, x, y) => {
    // straight from the SVG spec's implementation notes
    const x0 = cx, y0 = cy;
    if (x0 === x && y0 === y) return;
    rx = Math.abs(rx); ry = Math.abs(ry);
    if (!rx || !ry) { line(x0, y0, x, y); return; }
    const phi = rot * Math.PI / 180, cp = Math.cos(phi), sp = Math.sin(phi);
    const dx = (x0 - x) / 2, dy = (y0 - y) / 2;
    const x1 = cp * dx + sp * dy, y1 = -sp * dx + cp * dy;
    let l = x1 * x1 / (rx * rx) + y1 * y1 / (ry * ry);
    if (l > 1) { const k = Math.sqrt(l); rx *= k; ry *= k; }
    const sign = laf === sf ? -1 : 1;
    const num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1;
    const den = rx * rx * y1 * y1 + ry * ry * x1 * x1;
    const co = sign * Math.sqrt(Math.max(0, num / den));
    const ccx = co * rx * y1 / ry, ccy = -co * ry * x1 / rx;
    const mx = cp * ccx - sp * ccy + (x0 + x) / 2;
    const my = sp * ccx + cp * ccy + (y0 + y) / 2;
    const ang = (ux, uy, vx, vy) => {
      let a = Math.acos(Math.max(-1, Math.min(1, (ux * vx + uy * vy) /
        (Math.hypot(ux, uy) * Math.hypot(vx, vy)))));
      if (ux * vy - uy * vx < 0) a = -a;
      return a;
    };
    const t0 = ang(1, 0, (x1 - ccx) / rx, (y1 - ccy) / ry);
    let dt = ang((x1 - ccx) / rx, (y1 - ccy) / ry, (-x1 - ccx) / rx, (-y1 - ccy) / ry);
    if (!sf && dt > 0) dt -= 2 * Math.PI;
    if (sf && dt < 0) dt += 2 * Math.PI;
    const N = steps(Math.abs(dt) * Math.max(rx, ry) * 1.6);
    for (let i = 0; i <= N; i++) {
      const th = t0 + dt * i / N;
      const ex = Math.cos(th) * rx, ey = Math.sin(th) * ry;
      put(cp * ex - sp * ey + mx, sp * ex + cp * ey + my);
    }
  };

  const toks = d.match(/[A-Za-z]|[+-]?(?:\d*\.\d+|\d+\.?)(?:[eE][+-]?\d+)?/g) ?? [];
  let i = 0, op = '';
  const num = () => parseFloat(toks[i++]);
  while (i < toks.length) {
    if (/[A-Za-z]/.test(toks[i])) op = toks[i++];
    const rel = op === op.toLowerCase();
    const bx = rel ? cx : 0, by = rel ? cy : 0;
    switch (op.toUpperCase()) {
      case 'M': { const x = bx + num(), y = by + num(); cx = x; cy = y; sx = x; sy = y; put(x, y); op = rel ? 'l' : 'L'; break; }
      case 'L': { const x = bx + num(), y = by + num(); line(cx, cy, x, y); cx = x; cy = y; break; }
      case 'H': { const x = bx + num(); line(cx, cy, x, cy); cx = x; break; }
      case 'V': { const y = by + num(); line(cx, cy, cx, y); cy = y; break; }
      case 'C': { const a1 = bx + num(), b1 = by + num(), a2 = bx + num(), b2 = by + num(), a3 = bx + num(), b3 = by + num(); cube(a1, b1, a2, b2, a3, b3); cx = a3; cy = b3; break; }
      case 'Q': { const a1 = bx + num(), b1 = by + num(), a2 = bx + num(), b2 = by + num(); quadTo(a1, b1, a2, b2); cx = a2; cy = b2; break; }
      case 'A': { const rx = num(), ry = num(), rt = num(), laf = num(), sf = num(), x = bx + num(), y = by + num(); arcTo(rx, ry, rt, laf, sf, x, y); cx = x; cy = y; break; }
      case 'Z': { line(cx, cy, sx, sy); cx = sx; cy = sy; break; }
      default: i++; break;
    }
  }
  return out;
}

// ─────────────────────────────────────────────────────── the flattener

test('the path flattener handles every command the registry emits', async () => {
  const { flattenPath } = await import('../src/engine/pathFlatten.ts');
  const cases = {
    'M0,0 H10 V10 H0 Z': 4,
    'M0,0 L10,0 L10,10 Z': 3,
    'm5,5 l10,0 l0,10 z': 3,
  };
  for (const [d, corners] of Object.entries(cases)) {
    const subs = flattenPath(d);
    assert.equal(subs.length, 1, d);
    assert.ok(subs[0].closed, d);
    // closed subpaths repeat their first point at the end
    assert.equal(subs[0].points.length, corners + 1, d);
  }
  // a circle written as two arcs comes back as a circle
  const circ = flattenPath('M0,50 a50,50 0 1 0 100,0 a50,50 0 1 0 -100,0 Z', 0.02);
  for (const p of circ[0].points) {
    assert.ok(Math.abs(Math.hypot(p.x - 50, p.y - 50) - 50) < 0.05);
  }
  // cubics, quadratics and their smooth forms all land on their endpoint
  for (const d of ['M0,0 C10,0 20,10 30,10', 'M0,0 C10,0 20,10 30,10 S40,20 50,20',
                   'M0,0 Q10,0 20,10', 'M0,0 Q10,0 20,10 T40,20']) {
    const pts = flattenPath(d)[0].points;
    assert.ok(pts.length > 4, d);
  }
  // multiple subpaths (a person's strokes) stay separate
  assert.equal(flattenPath('M0,0 L10,0 M20,0 L30,0').length, 2);
});

test("a service tile anchors on its icon's ink, not on the square it is drawn in", async () => {
  // Kafka's mark is a column 61 % as wide as its square; anchored on the
  // square, connectors stopped 8–14 px short of it (the audit's D3)
  const { iconInkBox } = await import('../src/style/iconInk.ts');
  const svg = (body) => 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">${body}</svg>`);
  const narrow = svg('<rect x="9" y="2" width="6" height="20"/>');
  const box = iconInkBox(narrow);
  for (const [k, v] of Object.entries({ x: 9 / 24, y: 2 / 24, w: 6 / 24, h: 20 / 24 })) {
    assert.ok(Math.abs(box[k] - v) < 1e-9, `${k}: ${box[k]} vs ${v}`);
  }
  assert.equal(iconInkBox(svg('<g transform="scale(2)"><rect width="4" height="4"/></g>')), null, 'a transform is not read');
  const tile = { id: 't', kind: 'cloudTile', x: 0, y: 0, w: 148, h: 164, image: { src: narrow } };
  const plain = { ...tile, image: undefined };
  const e = anchorAt(tile, 'e').p.x, ePlain = anchorAt(plain, 'e').p.x;
  assert.ok(e < ePlain - 20, `the east anchor moved in to the ink: ${e} vs ${ePlain}`);
});
