/**
 * Folding a framed chart into stage columns, and keeping a paste on the page.
 *
 * Reported against a competitor's render of the same 15-frame aircraft chart:
 * theirs reads as five stage columns left to right, ours came out as one
 * portrait stack of frames, 2935 × 3937 for a `flowchart LR`, with 49 of its
 * 90 shapes hanging off the page's top-left after a paste.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { keepArrivalsOnPage, growPageForNodes } from '../src/io/pageFit.ts';
import { measureRoutedGeometry } from '../src/layout/routedMetrics.ts';
import { FIXTURES } from './corpus/fixtures.mjs';

const aircraft = () => mermaidToDoc(FIXTURES.find((f) => f.id === 'aircraft').src).doc;

const bounds = (list) => {
  const x0 = Math.min(...list.map((n) => n.x)), y0 = Math.min(...list.map((n) => n.y));
  return { x: x0, y: y0, w: Math.max(...list.map((n) => n.x + n.w)) - x0, h: Math.max(...list.map((n) => n.y + n.h)) - y0 };
};

/** The frame at the top of `id`'s parent chain. */
const topFrame = (doc, id) => {
  let n = doc.nodes[id];
  while (n.parent && doc.nodes[n.parent]) n = doc.nodes[n.parent];
  return n;
};

test('aircraft: a framed LR chart comes out landscape, not turned', () => {
  const doc = aircraft();
  const b = bounds(Object.values(doc.nodes));
  const r = b.w / b.h;
  assert.ok(r >= 1, `a flowchart LR must not come out portrait (ratio ${r.toFixed(2)})`);
  assert.ok(r <= 6, `nor run off as a strip (ratio ${r.toFixed(2)})`);
});

test('aircraft: no connector between frames runs back to an earlier column', () => {
  // the column fold itself; compact sections (on by default since M13) wraps
  // the columns into lines, and a line's first section is fed from the end of
  // the line above — see compactSections.test.mjs for its reading-order rule
  const doc = mermaidToDoc(FIXTURES.find((f) => f.id === 'aircraft').src, { compactSections: false }).doc;
  const back = [];
  for (const e of Object.values(doc.edges)) {
    const a = topFrame(doc, e.from.node), b = topFrame(doc, e.to.node);
    if (a === b) continue;
    // a column fold only ever sends a connector down its column or into a
    // later one. Frames slide within their column to line up with what feeds
    // them, so "not in an earlier column" is: the target is never wholly to
    // the left of its source
    if (b.x + b.w <= a.x + 1) back.push(`${a.text} → ${b.text}`);
  }
  assert.deepEqual(back, []);
});

test('aircraft: every shape stays inside its frame, and no two frames overlap', () => {
  const doc = aircraft();
  const nodes = Object.values(doc.nodes);
  for (const n of nodes) {
    if (!n.parent) continue;
    const p = doc.nodes[n.parent];
    assert.ok(n.x >= p.x && n.y >= p.y && n.x + n.w <= p.x + p.w && n.y + n.h <= p.y + p.h,
      `${n.text} escapes ${p.text}`);
  }
  const frames = nodes.filter((n) => n.kind === 'group' && !n.parent);
  for (let i = 0; i < frames.length; i++) {
    for (let j = i + 1; j < frames.length; j++) {
      const a = frames[i], b = frames[j];
      const hit = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
      assert.ok(!hit, `${a.text} overlaps ${b.text}`);
    }
  }
});

test('aircraft: each section sits beside the one that feeds it, lined up on the connected shapes', () => {
  // "we read from left to right and the preceding sections must come one after
  // another towards the right by appropriately aligning the contents" — the
  // competitor's drawing, and `flowPack`
  const doc = aircraft();
  const byText = (t) => Object.values(doc.nodes).find((n) => n.text === t);
  const cx = (n) => n.x + n.w / 2;
  const storage = byText('Edge Storage<br/>Encrypted Buffer') ?? Object.values(doc.nodes).find((n) => /Edge Storage/.test(n.text ?? ''));
  const access = byText('Cabin Access Point');
  assert.ok(Math.abs(cx(storage) - cx(access)) <= 2, 'Cabin Access Point sits right under the Edge Storage that feeds it');
  assert.ok(access.y > storage.y);
  const g = measureRoutedGeometry(doc);
  assert.equal(g.overlaps, 0);
  assert.ok(g.crossings <= 20, `routed crossings ${g.crossings}`);
});

test('aircraft: the fold is deterministic', () => {
  const place = (d) => Object.values(d.nodes).map((n) => [n.id, n.x, n.y, n.w, n.h]);
  assert.deepEqual(place(aircraft()), place(aircraft()));
});

test('a framed TB chart that already reads the right way round stays portrait', () => {
  // `grouped` is a TB chart that comes out taller than wide: the fold must
  // leave it exactly as the search placed it
  const fx = FIXTURES.find((f) => f.id === 'grouped');
  const doc = mermaidToDoc(fx.src).doc;
  const b = bounds(Object.values(doc.nodes));
  assert.ok(b.h >= b.w, 'grouped is portrait, as its TB asks');
});

test('a paste that lands off the page top-left is moved onto it, and nothing else moves', () => {
  const doc = { width: 800, height: 600, banner: true, nodes: {
    old: { id: 'old', x: 500, y: 300, w: 100, h: 50 },
    a: { id: 'a', x: -300, y: -200, w: 100, h: 50 },
    b: { id: 'b', x: 200, y: 100, w: 100, h: 50 },
  }, edges: {
    e: { id: 'e', from: { node: 'a' }, to: { node: 'b' }, waypoints: [{ x: 0, y: 0 }] },
  } };
  const shift = keepArrivalsOnPage(doc, { nodes: ['a', 'b'], edges: ['e'] }, 92);
  assert.deepEqual(shift, { dx: 340, dy: 332 });
  assert.deepEqual([doc.nodes.a.x, doc.nodes.a.y], [40, 132], 'below the banner, off the left edge');
  assert.deepEqual([doc.nodes.b.x, doc.nodes.b.y], [540, 432], 'moved with its neighbour');
  assert.deepEqual([doc.nodes.old.x, doc.nodes.old.y], [500, 300], 'what was already there stays');
  assert.deepEqual(doc.edges.e.waypoints, [{ x: 340, y: 332 }]);
  growPageForNodes(doc, ['a', 'b']);
  assert.ok(doc.width >= 640 && doc.height >= 482, 'and the page then grows to hold it');
});

test('a paste already on the page is left where it landed', () => {
  const doc = { width: 800, height: 600, nodes: { a: { id: 'a', x: 100, y: 100, w: 50, h: 50 } }, edges: {} };
  assert.equal(keepArrivalsOnPage(doc, { nodes: ['a'], edges: [] }, 92), null);
  assert.deepEqual([doc.nodes.a.x, doc.nodes.a.y], [100, 100]);
});

test('routed geometry counts what the router draws', () => {
  // two connectors that must cross: a→d runs right along the top row, b→c
  // runs up the middle column
  const node = (id, x, y) => ({ id, kind: 'process', x, y, w: 60, h: 40 });
  const doc = {
    nodes: { a: node('a', 0, 100), d: node('d', 400, 100), b: node('b', 200, 300), c: node('c', 200, -100) },
    edges: {
      ad: { id: 'ad', from: { node: 'a' }, to: { node: 'd' }, routing: 'orthogonal' },
      bc: { id: 'bc', from: { node: 'b' }, to: { node: 'c' }, routing: 'orthogonal' },
    },
  };
  const g = measureRoutedGeometry(doc);
  assert.equal(g.routed, 2);
  assert.equal(g.crossings, 1);
  assert.equal(g.occlusions, 0);
  assert.ok(g.length > 0);
});
