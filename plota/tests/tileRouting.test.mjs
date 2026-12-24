/**
 * Connectors between captioned service tiles meet the glyph, square to it.
 *
 * Reported on an MCP-built AWS chart, "2 Validate + Decode": twelve
 * `cloudTile`s (large mark, caption and sub-caption beneath) on three rows.
 * Step Functions → Fargate ran straight down Fargate's right edge and on into
 * Kinesis, on top of Fargate → Kinesis, so an arrow seemed to land on Kinesis;
 * Macie → Quarantine and EKS → DBC Registry ran down their tiles' borders,
 * through the captions; "status" stepped across just before Ingestion Ledger.
 * A captioned tile has no south port, so a connector to the tile beneath must
 * leave by a side and go round — and the stub pass cut that detour short,
 * leaving the end lying along its own face (`leavesFace`, `hugsOwnShapes` in
 * engine/routing.ts).
 *
 * Ids decide the routing order, and an MCP build mints fresh ones each time,
 * so the same chart is routed under several id orders.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { routeGraph } from '../src/engine/routing.ts';
import { outlineRing } from '../src/engine/anchors.ts';
import { runsOf, runOverlap } from '../src/routing/overlap.ts';

const TILES = [
  ['s3', 'S3 Landing', 0, 0], ['eb', 'EventBridge', 1, 0], ['q', 'Queues + DLQ', 2, 0],
  ['sf', 'Step Functions', 3, 0], ['led', 'Ingestion Ledger', 4, 0],
  ['mac', 'Macie / Scan', 1, 1], ['lam', 'Lambda (Small)', 2, 1], ['far', 'Fargate (Medium)', 3, 1],
  ['eks', 'EKS Decode (Bulk)', 4, 1],
  ['qb', 'Quarantine Bucket', 1, 2], ['kin', 'Kinesis Streams', 3, 2], ['dbc', 'DBC Registry', 4, 2],
];
const EDGES = [
  ['s3', 'eb', 'object event', 'async'], ['eb', 'q', 'async queue', 'async'], ['q', 'sf', 'consume'],
  ['sf', 'led', 'status'], ['sf', 'mac', 'inspect'], ['sf', 'lam', 'small'], ['sf', 'far', 'medium'],
  ['sf', 'eks', 'bulk'], ['mac', 'qb', 'failed', 'fail'], ['lam', 'kin', 'signals'],
  ['far', 'kin', 'signals'], ['eks', 'kin', 'signals'], ['eks', 'dbc', 'DBC lookup'],
];

/** The chart as create_from_spec lays it out, under ids salted by `seed`. */
function chart(seed) {
  let s = seed * 7919 + 17;
  const salt = () => (s = (s * 16807) % 2147483647).toString(36);
  const id = {};
  const nodes = {};
  for (const [k, text, col, row] of TILES) {
    id[k] = `n_${salt()}`;
    nodes[id[k]] = { id: id[k], kind: 'cloudTile', styleKey: 'cloudTile', text, body: 'detail', x: 40 + col * 218, y: 132 + row * 254, w: 148, h: 164 };
  }
  const edges = EDGES.map(([a, b, label, styleKey]) => ({
    id: `e_${salt()}`, from: { node: id[a] }, to: { node: id[b] }, routing: 'orthogonal', label, ...(styleKey ? { styleKey } : {}),
  }));
  return { nodes, edges, id };
}

const route = ({ nodes, edges }) => {
  const r = routeGraph(edges, nodes, Object.values(nodes), {});
  return Object.fromEntries(edges.map((e) => [e.id, r[e.id].points]));
};
const name = (c, e) => `${c.nodes[e.from.node].text} → ${c.nodes[e.to.node].text} "${e.label}"`;
/** the glyph's box, page coordinates */
const glyph = (n) => {
  const r = outlineRing(n).pts;
  const xs = r.map((p) => p.x + n.x), ys = r.map((p) => p.y + n.y);
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
};
const strictlyHits = (a, b, r) => Math.max(a.x, b.x) > r.x && Math.min(a.x, b.x) < r.x + r.w
  && Math.max(a.y, b.y) > r.y && Math.min(a.y, b.y) < r.y + r.h;
const simplify = (pts) => pts.filter((p, i) => {
  if (i === 0 || i === pts.length - 1) return true;
  const a = pts[i - 1], c = pts[i + 1];
  return !((Math.abs(a.x - p.x) < 0.5 && Math.abs(p.x - c.x) < 0.5) || (Math.abs(a.y - p.y) < 0.5 && Math.abs(p.y - c.y) < 0.5));
});
const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8];

test('every end meets its glyph and leaves it square, never along its edge or from under the caption', () => {
  for (const seed of SEEDS) {
    const c = chart(seed), P = route(c);
    for (const e of c.edges) {
      const pts = simplify(P[e.id]);
      for (const [end, next, n] of [[pts[0], pts[1], c.nodes[e.from.node]], [pts.at(-1), pts.at(-2), c.nodes[e.to.node]]]) {
        const g = glyph(n);
        const onE = Math.abs(end.x - g.x1) < 1, onW = Math.abs(end.x - g.x0) < 1, onN = Math.abs(end.y - g.y0) < 1;
        assert.ok((onE || onW || onN) && end.y >= g.y0 - 1 && end.y <= g.y1 - 1 && end.x >= g.x0 - 1 && end.x <= g.x1 + 1,
          `seed ${seed}: ${name(c, e)} ends at ${end.x},${end.y}, not on ${n.text}'s glyph (bottom is the caption)`);
        const dx = next.x - end.x, dy = next.y - end.y;
        const square = (onE && dx > 0 && Math.abs(dy) < 0.5) || (onW && dx < 0 && Math.abs(dy) < 0.5) || (onN && dy < 0 && Math.abs(dx) < 0.5);
        assert.ok(square, `seed ${seed}: ${name(c, e)} runs along ${n.text}'s glyph edge from ${end.x},${end.y} to ${next.x},${next.y}`);
      }
    }
  }
});

test('no connector runs along its own tile or through any other', () => {
  for (const seed of SEEDS) {
    const c = chart(seed), P = route(c);
    for (const e of c.edges) {
      const pts = simplify(P[e.id]);
      for (const n of Object.values(c.nodes)) {
        const own = n.id === e.from.node || n.id === e.to.node;
        const r = own ? { x: n.x - 4, y: n.y - 4, w: n.w + 8, h: n.h + 8 } : n;
        for (let i = 0; i + 1 < pts.length; i++) {
          // only an end's own stub may be inside its tile's box
          if (own && ((i === 0 && n.id === e.from.node) || (i === pts.length - 2 && n.id === e.to.node))) continue;
          assert.ok(!strictlyHits(pts[i], pts[i + 1], r),
            `seed ${seed}: ${name(c, e)} ${own ? 'runs along' : 'passes through'} ${n.text} (${JSON.stringify(pts)})`);
        }
      }
    }
  }
});

test('no two connectors on one line, end to end or overlapping, and no unrelated two crossing', () => {
  const crosses = (a, b) => {
    for (let i = 0; i + 1 < a.length; i++) for (let j = 0; j + 1 < b.length; j++) {
      const [p, q, r, s] = [a[i], a[i + 1], b[j], b[j + 1]];
      const h1 = Math.abs(p.y - q.y) < 0.5, h2 = Math.abs(r.y - s.y) < 0.5;
      if (h1 === h2) continue;
      const [H0, H1, V0, V1] = h1 ? [p, q, r, s] : [r, s, p, q];
      if (V0.x > Math.min(H0.x, H1.x) + 0.5 && V0.x < Math.max(H0.x, H1.x) - 0.5
        && H0.y > Math.min(V0.y, V1.y) + 0.5 && H0.y < Math.max(V0.y, V1.y) - 0.5) return true;
    }
    return false;
  };
  for (const seed of SEEDS) {
    const c = chart(seed), P = route(c);
    for (let i = 0; i < c.edges.length; i++) {
      for (let j = i + 1; j < c.edges.length; j++) {
        const a = P[c.edges[i].id], b = P[c.edges[j].id];
        const ra = runsOf(a), rb = runsOf(b);
        const pair = `${name(c, c.edges[i])} and ${name(c, c.edges[j])}`;
        assert.ok(!ra.some((x) => rb.some((y) => runOverlap(x, y) > 0)), `seed ${seed}: ${pair} share a track`);
        // Fargate's stub east and EKS's stub west at one height read as a Fargate – EKS link
        const abut = ra.some((x) => rb.some((y) => {
          const gap = Math.max(x.lo, y.lo) - Math.min(x.hi, y.hi);
          return x.axis === y.axis && Math.abs(x.c - y.c) <= 3 && gap > -4 && gap < 24;
        }));
        assert.ok(!abut, `seed ${seed}: ${pair} continue one another's line`);
        // two leaving one face may still cross by their turns (slot order is
        // chosen against straight chords); any other pair may not
        const ei = c.edges[i], ej = c.edges[j];
        const siblings = [ei.from.node, ei.to.node].some((n) => n === ej.from.node || n === ej.to.node);
        if (!siblings) assert.ok(!crosses(a, b), `seed ${seed}: ${pair} cross`);
      }
    }
  }
});

test('a lone end slides onto the line instead of a step just before the tile ("status")', () => {
  for (const seed of SEEDS) {
    const c = chart(seed), P = route(c);
    for (const label of ['status', 'consume', 'object event', 'async queue']) {
      const e = c.edges.find((x) => x.label === label);
      assert.equal(simplify(P[e.id]).length, 2, `seed ${seed}: ${name(c, e)} bends: ${JSON.stringify(P[e.id])}`);
    }
  }
});
