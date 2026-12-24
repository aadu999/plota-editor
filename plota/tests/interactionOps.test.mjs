/**
 * Document surgery for the interaction features.
 *
 * Splitting a connector, inserting a shape between two others and swapping a
 * shape's kind all rewrite the document; the point of these tests is that they
 * rewrite *only* what they claim to — connectors keep their ends, labels and
 * styles survive, and the geometry the two renderers draw stays identical,
 * which is asserted against the real SVG exporter at the bottom.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  addNode, connectedIds, edgeBetween, insertBetween, makeRoom, similarIds,
  splitEdgeWith, styleSignature, swapKind, INSERT_GAP,
} from '../src/interact/ops.ts';
import { edgeAtPoint, EDGE_DROP_TOL } from '../src/interact/edgeDrop.ts';
import { routeEdge, pointAt } from '../src/engine/routing.ts';
import { defaultSize, shapePath } from '../src/engine/shapes.ts';
import { docToSvg } from '../src/io/exportSvg.ts';
import { THEME } from '../src/engine/theme.ts';

const node = (id, x, y, extra = {}) => ({
  id, kind: 'process', x, y, w: 160, h: 70, text: id, styleKey: 'process', layer: 'base', ...extra,
});

const edge = (id, from, to, extra = {}) => ({
  id, from: { node: from }, to: { node: to }, routing: 'orthogonal',
  styleKey: 'default', layer: 'base', ...extra,
});

function doc(nodes, edges) {
  return {
    id: 'd', version: 1, title: 'interaction', width: 1400, height: 900,
    nodes: Object.fromEntries(nodes.map((n) => [n.id, n])),
    edges: Object.fromEntries(edges.map((e) => [e.id, e])),
    order: nodes.map((n) => n.id),
    layers: [{ id: 'base', name: 'Base', visible: true, locked: false }],
    theme: THEME,
  };
}

/** a → b, 400px apart on the x axis */
const pair = () => doc([node('a', 100, 300), node('b', 600, 300)], [edge('e1', 'a', 'b')]);

// ───────────────────────────────────────────── split a connector

test('splitting a connector rewires it through the new shape', () => {
  const d = pair();
  const mid = addNode(d, { kind: 'decision', x: 350, y: 300 });
  const second = splitEdgeWith(d, 'e1', mid);

  assert.ok(second);
  assert.equal(Object.keys(d.edges).length, 2);
  assert.deepEqual(d.edges.e1.from, { node: 'a' });
  assert.deepEqual(d.edges.e1.to, { node: mid });
  assert.deepEqual(d.edges[second].from, { node: mid });
  assert.deepEqual(d.edges[second].to, { node: 'b' });
  assert.equal(d.edges.e1.id, 'e1', 'the first half keeps the original id');
});

test('a split keeps routing, style key, layer and z on both halves', () => {
  const d = pair();
  d.edges.e1.routing = 'curved';
  d.edges.e1.styleKey = 'pass';
  d.edges.e1.z = 1;
  const mid = addNode(d, { kind: 'process', x: 350, y: 300 });
  const second = splitEdgeWith(d, 'e1', mid);
  for (const e of [d.edges.e1, d.edges[second]]) {
    assert.equal(e.routing, 'curved');
    assert.equal(e.styleKey, 'pass');
    assert.equal(e.layer, 'base');
    assert.equal(e.z, 1);
  }
});

test('a split moves each arrowhead to the end it belonged to', () => {
  const d = pair();
  d.edges.e1.style = { start: 'diamond', end: 'arrow', stroke: '#FF0000' };
  const mid = addNode(d, { kind: 'process', x: 350, y: 300 });
  const second = splitEdgeWith(d, 'e1', mid);

  assert.equal(d.edges.e1.style.start, 'diamond');
  assert.equal(d.edges.e1.style.end, undefined, 'no second diamond in the middle');
  assert.equal(d.edges[second].style.start, undefined);
  assert.equal(d.edges[second].style.end, 'arrow');
  // everything that is not an arrowhead is carried on both halves
  assert.equal(d.edges.e1.style.stroke, '#FF0000');
  assert.equal(d.edges[second].style.stroke, '#FF0000');
  assert.notEqual(d.edges.e1.style, d.edges[second].style, 'the halves must not share one style object');
});

test('a split keeps the label on the first half and drops stale waypoints', () => {
  const d = pair();
  d.edges.e1.label = 'approved';
  d.edges.e1.labelPos = 0.3;
  d.edges.e1.waypoints = [{ x: 350, y: 120 }];
  const mid = addNode(d, { kind: 'process', x: 350, y: 300 });
  const second = splitEdgeWith(d, 'e1', mid);

  assert.equal(d.edges.e1.label, 'approved');
  assert.equal(d.edges.e1.labelPos, 0.3);
  assert.equal(d.edges[second].label, undefined);
  assert.deepEqual(d.edges.e1.waypoints, undefined);
  assert.deepEqual(d.edges[second].waypoints, undefined);
});

test('a connector is never split through one of its own ends', () => {
  const d = pair();
  assert.equal(splitEdgeWith(d, 'e1', 'a'), null);
  assert.equal(splitEdgeWith(d, 'e1', 'b'), null);
  assert.equal(splitEdgeWith(d, 'nope', 'a'), null);
  assert.equal(Object.keys(d.edges).length, 1);
});

// ───────────────────────────────────────────── insert between

test('inserting between two roomy shapes moves nothing and rewires the connector', () => {
  const d = pair();
  const before = { a: { ...d.nodes.a }, b: { ...d.nodes.b } };
  const r = insertBetween(d, 'a', 'b', 'decision');

  assert.ok(r);
  assert.equal(r.moved.length, 0, 'there was already room');
  assert.deepEqual({ x: d.nodes.a.x, y: d.nodes.a.y }, { x: before.a.x, y: before.a.y });
  assert.deepEqual({ x: d.nodes.b.x, y: d.nodes.b.y }, { x: before.b.x, y: before.b.y });
  assert.equal(d.nodes[r.node].kind, 'decision');
  assert.ok(edgeBetween(d, 'a', r.node), 'a → new');
  assert.ok(edgeBetween(d, r.node, 'b'), 'new → b');
  assert.equal(edgeBetween(d, 'a', 'b'), null, 'the direct connector is gone');
  // and it landed inside the gap
  assert.ok(d.nodes[r.node].x > d.nodes.a.x + d.nodes.a.w);
  assert.ok(d.nodes[r.node].x + d.nodes[r.node].w < d.nodes.b.x);
});

test('inserting between two shapes that are touching pushes the far half aside', () => {
  const d = doc(
    [node('a', 100, 300), node('b', 280, 300), node('c', 500, 300)],
    [edge('e1', 'a', 'b'), edge('e2', 'b', 'c')],
  );
  const gapBefore = d.nodes.b.x - (d.nodes.a.x + d.nodes.a.w);
  const [w] = defaultSize('process');
  const r = insertBetween(d, 'a', 'b', 'process');

  assert.ok(r);
  assert.equal(d.nodes.a.x, 100, 'the near shape is the anchor and does not move');
  const gapAfter = d.nodes.b.x - (d.nodes.a.x + d.nodes.a.w);
  assert.ok(gapAfter >= w + INSERT_GAP * 2, `gap ${gapAfter} must hold a ${w}px shape plus clearance`);
  assert.ok(gapAfter > gapBefore);
  assert.ok(r.moved.includes('b') && r.moved.includes('c'),
            'everything downstream slides together, keeping its own spacing');
  assert.equal(d.nodes.c.x - d.nodes.b.x, 500 - 280, 'relative spacing beyond the insert is preserved');
});

test('insert-between works on a vertical pair and on a reversed connector', () => {
  const d = doc([node('a', 100, 100), node('b', 100, 600)], [edge('e1', 'b', 'a')]);
  const r = insertBetween(d, 'a', 'b', 'process');
  assert.ok(r);
  const mid = d.nodes[r.node];
  assert.ok(mid.y > d.nodes.a.y + d.nodes.a.h && mid.y + mid.h < d.nodes.b.y,
            'placed in the vertical gap');
  // the original direction is preserved: b → mid → a
  assert.equal(d.edges.e1.from.node, 'b');
  assert.equal(d.edges.e1.to.node, r.node);
  assert.equal(d.edges[r.edge].to.node, 'a');
});

test('insert-between refuses two shapes that are not connected', () => {
  const d = doc([node('a', 100, 300), node('b', 600, 300)], []);
  assert.equal(insertBetween(d, 'a', 'b', 'process'), null);
  assert.equal(Object.keys(d.nodes).length, 2, 'and leaves no orphan behind');
});

test('makeRoom never moves a locked shape', () => {
  const d = doc([node('a', 0, 0), node('b', 500, 0, { locked: true })], []);
  const moved = makeRoom(d, 'h', 400, 120, new Set());
  assert.deepEqual(moved, []);
  assert.equal(d.nodes.b.x, 500);
});

// ───────────────────────────────────────────── shape swap

test('swapping a kind keeps connectors, label, body and style overrides', () => {
  const d = pair();
  d.nodes.a.text = 'Check';
  d.nodes.a.body = 'the paperwork';
  d.nodes.a.badge = '3';
  d.nodes.a.style = { fill: '#FF0000', fontSize: 17 };
  assert.equal(swapKind(d, 'a', 'decision'), true);

  assert.equal(d.nodes.a.kind, 'decision');
  assert.equal(d.nodes.a.text, 'Check');
  assert.equal(d.nodes.a.body, 'the paperwork');
  assert.equal(d.nodes.a.badge, '3');
  assert.deepEqual(d.nodes.a.style, { fill: '#FF0000', fontSize: 17 });
  assert.deepEqual(d.edges.e1.from, { node: 'a' }, 'connectors address the node by id and survive');
});

test('a swap keeps the shape where it was — same centre, either way', () => {
  const d = pair();
  const cx = d.nodes.a.x + d.nodes.a.w / 2;
  const cy = d.nodes.a.y + d.nodes.a.h / 2;
  swapKind(d, 'a', 'decision');
  assert.equal(d.nodes.a.x + d.nodes.a.w / 2, cx);
  assert.equal(d.nodes.a.y + d.nodes.a.h / 2, cy);
});

test('a hand-sized shape keeps its exact box; a default-sized one adopts the new default', () => {
  const [pw, ph] = defaultSize('process');
  const [dw, dh] = defaultSize('decision');

  const sized = doc([node('a', 100, 100, { w: 240, h: 90 })], []);
  swapKind(sized, 'a', 'decision');
  assert.equal(sized.nodes.a.w, 240, 'a size the user chose is a decision, not an accident');
  assert.equal(sized.nodes.a.h, 90);

  const plain = doc([node('a', 100, 100, { w: pw, h: ph })], []);
  swapKind(plain, 'a', 'decision');
  assert.equal(plain.nodes.a.w, dw);
  assert.equal(plain.nodes.a.h, dh);
});

test('an explicit theme style key survives a swap; an implicit one follows the kind', () => {
  const implicit = doc([node('a', 0, 0, { styleKey: 'process' })], []);
  swapKind(implicit, 'a', 'decision');
  assert.equal(implicit.nodes.a.styleKey, 'decision');

  const chosen = doc([node('a', 0, 0, { styleKey: 'accent.blue' })], []);
  swapKind(chosen, 'a', 'decision');
  assert.equal(chosen.nodes.a.styleKey, 'accent.blue', 'a named style is a style choice, not a kind');
});

test('swapping to the kind a shape already is does nothing', () => {
  const d = pair();
  assert.equal(swapKind(d, 'a', 'process'), false);
  assert.equal(swapKind(d, 'ghost', 'process'), false);
});

// ───────────────────────────────────────────── selection helpers

const web = () => doc(
  [node('a', 0, 0), node('b', 200, 0), node('c', 400, 0), node('x', 0, 400), node('y', 200, 400)],
  [edge('e1', 'a', 'b'), edge('e2', 'b', 'c'), edge('e3', 'x', 'y')],
);

test('select connected walks the whole component, connectors included, ignoring direction', () => {
  const d = web();
  const got = connectedIds(d, ['c']);
  assert.deepEqual(got.nodes.sort(), ['a', 'b', 'c']);
  assert.deepEqual(got.edges.sort(), ['e1', 'e2']);
});

test('select connected on an isolated shape returns just that shape', () => {
  const d = web();
  d.nodes.lonely = node('lonely', 900, 900);
  d.order.push('lonely');
  assert.deepEqual(connectedIds(d, ['lonely']), { nodes: ['lonely'], edges: [] });
});

test('select similar matches by kind, by style, or by both', () => {
  const d = doc([
    node('a', 0, 0, { style: { fill: '#FF0000' } }),
    node('b', 200, 0, { style: { fill: '#FF0000' } }),
    node('c', 400, 0),                                  // same kind, different style
    node('k', 600, 0, { kind: 'decision', style: { fill: '#FF0000' } }),
  ], []);

  assert.deepEqual(similarIds(d, ['a'], 'kind').sort(), ['a', 'b', 'c']);
  assert.deepEqual(similarIds(d, ['a'], 'style').sort(), ['a', 'b', 'k']);
  assert.deepEqual(similarIds(d, ['a'], 'both').sort(), ['a', 'b']);
});

test('select similar ignores hidden shapes and reads the traits that matter', () => {
  const d = doc([
    node('a', 0, 0, { style: { fill: '#FF0000' } }),
    node('b', 200, 0, { style: { fill: '#FF0000' }, hidden: true }),
    // a trait nobody would call "looks the same" must not split the family
    node('c', 400, 0, { style: { fill: '#FF0000', opacity: 0.9 } }),
  ], []);
  assert.deepEqual(similarIds(d, ['a'], 'both'), ['a', 'c']);
  assert.equal(styleSignature(d.nodes.a), styleSignature(d.nodes.c));
});

// ───────────────────────────────────────────── drop on a connector

test('a point on a connector finds it; a point off it does not', () => {
  const d = pair();
  const { points } = routeEdge(d.edges.e1, d.nodes, { obstacles: Object.values(d.nodes), avoid: true, edges: [d.edges.e1] });
  const mid = pointAt(points, 0.5);

  const hit = edgeAtPoint(d, mid, EDGE_DROP_TOL, true);
  assert.equal(hit.edge, 'e1');
  assert.ok(hit.dist <= 0.001, `probe should land on the route, was ${hit.dist}`);

  assert.equal(edgeAtPoint(d, { x: mid.x, y: mid.y - 200 }, EDGE_DROP_TOL, true), null);
});

test('the nearest connector wins when two run close together', () => {
  const d = doc(
    [node('a', 0, 0), node('b', 600, 0), node('c', 0, 120), node('e', 600, 120)],
    [edge('top', 'a', 'b'), edge('low', 'c', 'e')],
  );
  const lowRoute = routeEdge(d.edges.low, d.nodes, { obstacles: Object.values(d.nodes), avoid: true, edges: Object.values(d.edges) });
  const p = pointAt(lowRoute.points, 0.5);
  assert.equal(edgeAtPoint(d, p, 60, true).edge, 'low');
});

test('the route cache follows the document: a moved shape probes at its new place', () => {
  const d = pair();
  const probe = { x: d.nodes.a.x + d.nodes.a.w + 40, y: d.nodes.a.y + d.nodes.a.h / 2 };
  assert.equal(edgeAtPoint(d, probe, EDGE_DROP_TOL, true).edge, 'e1');

  // immer hands out a NEW document on every edit, which is the cache key
  const moved = { ...d, nodes: { ...d.nodes, a: { ...d.nodes.a, y: 20 }, b: { ...d.nodes.b, y: 20 } } };
  assert.equal(edgeAtPoint(moved, probe, EDGE_DROP_TOL, true), null,
               'the connector moved with its shapes; the old point is empty canvas');
  assert.equal(edgeAtPoint(moved, { x: probe.x, y: 20 + 35 }, EDGE_DROP_TOL, true).edge, 'e1');
});

// ───────────────────────────────────────────── canvas / export parity

/** every `<g data-edge-id="…">` path `d` in the exported SVG */
function exportedEdgePaths(svg) {
  const out = {};
  const re = /<g data-edge-id="([^"]+)">.*?<path d="([^"]+)"/g;
  let m;
  while ((m = re.exec(svg))) out[m[1]] = m[2];
  return out;
}

test('a split connector exports exactly the geometry the canvas routes', () => {
  const d = pair();
  const mid = addNode(d, { kind: 'decision', x: 320, y: 290 });
  const second = splitEdgeWith(d, 'e1', mid);
  d.exportOptions = { includeHeader: false, includeFooter: false, includeReference: false, smartRoute: true };

  const svg = docToSvg(d);
  const drawn = exportedEdgePaths(svg);
  const all = Object.values(d.edges);
  for (const id of ['e1', second]) {
    // this is the canvas call, verbatim: EdgeView routes with the visible
    // shapes as obstacles and the whole edge set for the graph pass
    const canvas = routeEdge(d.edges[id], d.nodes, {
      obstacles: Object.values(d.nodes), avoid: true, edges: all,
    });
    assert.equal(drawn[id], canvas.d, `export and canvas disagree on ${id}`);
  }
});

test('an inserted shape exports at the position the document says it has', () => {
  const d = pair();
  const r = insertBetween(d, 'a', 'b', 'decision');
  d.exportOptions = { includeHeader: false, includeFooter: false, includeReference: false, smartRoute: true };
  const svg = docToSvg(d);
  const n = d.nodes[r.node];
  // the diamond's own path, straight from the shape table the canvas uses
  assert.ok(svg.includes(shapePath('decision', { x: n.x, y: n.y, w: n.w, h: n.h })),
            'the exported outline is not the one the document describes');
});
