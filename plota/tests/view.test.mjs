import assert from 'node:assert/strict';
import test from 'node:test';
import {
  contentBounds, nodesBounds, fitToPanel, worldToMini, miniToWorld, boxToMini,
  viewportBox, centreView, screenToDoc, docToScreen, unionBox, padBox,
} from '../src/view/geometry.ts';
import { resolveGuideSnap, guideAt, GUIDE_TOL } from '../src/view/guides.ts';
import {
  ZOOM_PRESETS, clampZoom, matchPreset, stepPreset, fitZoom, fitView, zoomAbout, lerpView, initialView,
} from '../src/view/zoom.ts';
import { findMatches, scoreMatch, stepHit, matchLabel } from '../src/view/find.ts';
import { tickStep, ticksFor } from '../src/view/rulerTicks.ts';

const near = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} !≈ ${b}`);

const node = (id, x, y, w = 100, h = 60, extra = {}) => ({ id, kind: 'process', x, y, w, h, ...extra });

const doc = {
  width: 1000, height: 600,
  nodes: {
    a: node('a', 100, 100, 200, 80, { text: 'First-time activation', body: 'Device boots' }),
    b: node('b', 500, 300, 160, 60, { text: 'Activation retry' }),
    c: node('c', 800, 700, 120, 50, { text: 'Decommission', hidden: false }),
    d: node('d', 0, 0, 40, 40, { text: 'hidden one', hidden: true }),
  },
  edges: {
    e1: { id: 'e1', from: { node: 'a' }, to: { node: 'b' }, routing: 'orthogonal', label: 'activation token' },
    e2: { id: 'e2', from: { node: 'b' }, to: { node: 'c' }, routing: 'orthogonal', label: 'retry' },
    e3: { id: 'e3', from: { node: 'a' }, to: { node: 'c' }, routing: 'straight', hidden: true, label: 'activation' },
  },
  order: ['a', 'b', 'c'],
};

// ───────────────────────────────────────────── minimap mapping
test('contentBounds unions the page with nodes spilling outside it', () => {
  const b = contentBounds(doc);
  assert.deepEqual(b, { x: 0, y: 0, w: 1000, h: 750 });
});

test('contentBounds ignores hidden nodes but always covers the page', () => {
  const b = contentBounds({ width: 400, height: 300, nodes: { d: doc.nodes.d } });
  assert.deepEqual(b, { x: 0, y: 0, w: 400, h: 300 });
});

test('fitToPanel scales uniformly and centres the content', () => {
  const content = { x: 0, y: 0, w: 1000, h: 500 };
  const fit = fitToPanel(content, 208, 138, 7);
  // width is the binding dimension: (208 - 14) / 1000
  near(fit.scale, 194 / 1000);
  const tl = worldToMini({ x: 0, y: 0 }, fit);
  const br = worldToMini({ x: 1000, y: 500 }, fit);
  near(tl.x, 7);
  near(br.x, 201);
  // vertically centred inside the 124px inner box
  near(tl.y + (br.y - tl.y) / 2, 7 + 124 / 2);
});

test('worldToMini and miniToWorld round-trip', () => {
  const fit = fitToPanel(contentBounds(doc), 208, 138, 7);
  for (const p of [{ x: 0, y: 0 }, { x: 250, y: 130 }, { x: 999, y: 749 }]) {
    const back = miniToWorld(worldToMini(p, fit), fit);
    near(back.x, p.x, 1e-9);
    near(back.y, p.y, 1e-9);
  }
});

test('boxToMini keeps the aspect ratio of a document box', () => {
  const fit = fitToPanel({ x: 0, y: 0, w: 1000, h: 1000 }, 100, 100, 0);
  const r = boxToMini({ x: 100, y: 200, w: 300, h: 400 }, fit);
  assert.deepEqual(r, { x: 10, y: 20, w: 30, h: 40 });
});

test('viewportBox describes what the canvas shows, and centreView re-centres it', () => {
  const view = { x: -100, y: -50, zoom: 2 };
  const vp = viewportBox(view, 800, 400);
  assert.deepEqual(vp, { x: 50, y: 25, w: 400, h: 200 });
  // centring on the box centre must leave the viewport unchanged
  const c = centreView({ x: 250, y: 125 }, view, 800, 400);
  near(c.x, -100);
  near(c.y, -50);
});

test('screenToDoc and docToScreen are inverses', () => {
  const view = { x: 37, y: -12, zoom: 1.35 };
  const p = { x: 421, y: 96 };
  const back = docToScreen(screenToDoc(p, view), view);
  near(back.x, p.x, 1e-9);
  near(back.y, p.y, 1e-9);
});

test('unionBox and padBox behave', () => {
  assert.deepEqual(unionBox({ x: 0, y: 0, w: 0, h: 0 }, { x: 5, y: 5, w: 10, h: 10 }), { x: 5, y: 5, w: 10, h: 10 });
  assert.deepEqual(unionBox({ x: 0, y: 0, w: 10, h: 10 }, { x: 20, y: -5, w: 5, h: 5 }), { x: 0, y: -5, w: 25, h: 15 });
  assert.deepEqual(padBox({ x: 10, y: 10, w: 10, h: 10 }, 5), { x: 5, y: 5, w: 20, h: 20 });
  assert.deepEqual(nodesBounds([]), { x: 0, y: 0, w: 0, h: 0 });
  assert.deepEqual(nodesBounds([{ x: 10, y: 10, w: 10, h: 10 }, { x: 40, y: 0, w: 10, h: 10 }]),
    { x: 10, y: 0, w: 40, h: 20 });
});

// ───────────────────────────────────────────── guide snapping
const G = [{ id: 'g1', axis: 'x', at: 200 }, { id: 'g2', axis: 'y', at: 400 }];

test('resolveGuideSnap pulls the nearest box edge onto a guide', () => {
  const s = resolveGuideSnap({ x: 196, y: 10, w: 100, h: 40 }, G);
  assert.equal(s.dx, 4);
  assert.equal(s.hitX, 200);
  assert.equal(s.dy, 0);
  assert.equal(s.hitY, null);
});

test('resolveGuideSnap snaps centres and trailing edges too', () => {
  // centre at 198 → +2 to reach the guide at 200
  const centre = resolveGuideSnap({ x: 148, y: 0, w: 100, h: 10 }, G);
  assert.equal(centre.dx, 2);
  // right edge at 203 → -3
  const right = resolveGuideSnap({ x: 103, y: 0, w: 100, h: 10 }, G);
  assert.equal(right.dx, -3);
});

test('resolveGuideSnap ignores guides beyond the tolerance', () => {
  const s = resolveGuideSnap({ x: 200 + GUIDE_TOL + 1, y: 0, w: 10, h: 10 }, G);
  assert.deepEqual(s, { dx: 0, dy: 0, hitX: null, hitY: null });
});

test('resolveGuideSnap resolves both axes independently and picks the closest guide', () => {
  const many = [...G, { id: 'g3', axis: 'x', at: 203 }];
  const s = resolveGuideSnap({ x: 202, y: 398, w: 50, h: 20 }, many);
  assert.equal(s.hitX, 203);   // 203 is 1 away, 200 is 2 away
  assert.equal(s.dx, 1);
  assert.equal(s.dy, 2);
  assert.equal(s.hitY, 400);
});

test('resolveGuideSnap with no guides is a no-op', () => {
  assert.deepEqual(resolveGuideSnap({ x: 0, y: 0, w: 1, h: 1 }, []), { dx: 0, dy: 0, hitX: null, hitY: null });
});

test('guideAt finds the guide under the pointer on one axis only', () => {
  assert.equal(guideAt(G, 'x', 203)?.id, 'g1');
  assert.equal(guideAt(G, 'y', 203), null);
  assert.equal(guideAt(G, 'x', 240), null);
});

// ───────────────────────────────────────────── zoom presets
test('zoom presets are the documented ladder and clamp to range', () => {
  assert.deepEqual(ZOOM_PRESETS, [0.25, 0.5, 0.75, 1, 1.5, 2, 4]);
  assert.equal(clampZoom(100), 6);
  assert.equal(clampZoom(0.0001), 0.1);
  assert.equal(matchPreset(1.0001), 1);
  assert.equal(matchPreset(1.2), null);
});

test('stepPreset walks the ladder and stops at the ends', () => {
  assert.equal(stepPreset(1, 1), 1.5);
  assert.equal(stepPreset(1, -1), 0.75);
  assert.equal(stepPreset(0.9, 1), 1);
  assert.equal(stepPreset(0.9, -1), 0.75);
  assert.equal(stepPreset(4, 1), 6);
  assert.equal(stepPreset(0.25, -1), 0.1);
});

test('fitZoom fits both axes with padding and never magnifies past max', () => {
  // 1000+80 wide into 540 → 0.5; 500+80 tall into 580 → 1.0 ⇒ 0.5 wins
  near(fitZoom({ x: 0, y: 0, w: 1000, h: 500 }, 540, 580), 0.5);
  // tiny content would want 20× but max defaults to 2
  assert.equal(fitZoom({ x: 0, y: 0, w: 10, h: 10 }, 800, 800), 2);
  assert.equal(fitZoom({ x: 0, y: 0, w: 10, h: 10 }, 800, 800, { max: 4 }), 4);
});

test('fitZoom widthOnly ignores the vertical overflow', () => {
  near(fitZoom({ x: 0, y: 0, w: 1000, h: 5000 }, 540, 200, { max: 4, widthOnly: true }), 0.5);
  // without widthOnly the tall content dominates and hits the lower clamp
  near(fitZoom({ x: 0, y: 0, w: 1000, h: 5000 }, 540, 200, { max: 4 }), 0.1);
});

test('fitView centres the content in the viewport', () => {
  const v = fitView({ x: 0, y: 0, w: 1000, h: 500 }, 540, 580);
  near(v.zoom, 0.5);
  near(v.x, 540 / 2 - 500 * 0.5);
  near(v.y, 580 / 2 - 250 * 0.5);
});

test('fitView on a selection box far from the origin still centres it', () => {
  const v = fitView({ x: 2000, y: 1000, w: 200, h: 100 }, 800, 600, { pad: 50, max: 3 });
  const cx = (2000 + 100) * v.zoom + v.x;
  const cy = (1000 + 50) * v.zoom + v.y;
  near(cx, 400);
  near(cy, 300);
});

test('initialView centres an empty page instead of pinning it to a corner', () => {
  const { w, h } = { w: 1200, h: 800 }; // canvasBox()'s no-DOM fallback
  const v = initialView({ width: 1400, height: 900, nodes: {} });
  // the page's own centre should land on the viewport's centre
  const cx = (0 + 1400 / 2) * v.zoom + v.x;
  const cy = (0 + 900 / 2) * v.zoom + v.y;
  near(cx, w / 2);
  near(cy, h / 2);
  // not the old top-left-corner placement
  assert.notEqual(v.x, 40);
});

test('initialView leaves a document that already has shapes at the usual top-left start', () => {
  const v = initialView({ width: 1400, height: 900, nodes: { a: node('a', 10, 10) } });
  assert.deepEqual(v, { x: 40, y: 40, zoom: 1 });
});

test('initialView treats an all-hidden document as empty', () => {
  const v = initialView({ width: 1400, height: 900, nodes: { a: node('a', 10, 10, 100, 60, { hidden: true }) } });
  assert.notEqual(v.x, 40);
});

test('zoomAbout keeps the anchor point stationary on screen', () => {
  const view = { x: 40, y: 40, zoom: 1 };
  const anchor = { x: 300, y: 200 };
  const docPoint = screenToDoc(anchor, view);
  const next = zoomAbout(view, 2.5, anchor);
  const after = docToScreen(docPoint, next);
  near(after.x, anchor.x, 1e-9);
  near(after.y, anchor.y, 1e-9);
  assert.equal(next.zoom, 2.5);
});

test('lerpView eases from a to b and lands exactly', () => {
  const a = { x: 0, y: 0, zoom: 1 };
  const b = { x: 100, y: 50, zoom: 2 };
  assert.deepEqual(lerpView(a, b, 0), a);
  assert.deepEqual(lerpView(a, b, 1), b);
  const mid = lerpView(a, b, 0.5);
  near(mid.x, 50);
  near(mid.zoom, 1.5);
});

// ───────────────────────────────────────────── find in diagram
test('findMatches is case-insensitive and covers node text, body and edge labels', () => {
  const hits = findMatches(doc, 'activation');
  const ids = hits.map((h) => h.id);
  assert.deepEqual(ids.sort(), ['a', 'b', 'e1']);
  assert.equal(hits.find((h) => h.id === 'a').field, 'text');
  assert.equal(hits.find((h) => h.id === 'e1').kind, 'edge');
});

test('findMatches ranks the tightest match first', () => {
  const hits = findMatches(doc, 'activation');
  // "Activation retry" starts with the query; the others have it mid-string
  assert.equal(hits[0].id, 'b');
});

test('findMatches skips hidden nodes and hidden edges', () => {
  assert.equal(findMatches(doc, 'hidden one').length, 0);
  assert.ok(!findMatches(doc, 'activation').some((h) => h.id === 'e3'));
});

test('findMatches matches the body field when the title does not', () => {
  const hits = findMatches(doc, 'boots');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].field, 'body');
  assert.equal(hits[0].id, 'a');
});

test('findMatches returns one hit per object, keeping the strongest field', () => {
  const d2 = { ...doc, nodes: { ...doc.nodes, a: { ...doc.nodes.a, body: 'activation notes' } } };
  const hits = findMatches(d2, 'activation').filter((h) => h.id === 'a');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].field, 'text');
});

test('findMatches on an empty or blank query returns nothing', () => {
  assert.deepEqual(findMatches(doc, ''), []);
  assert.deepEqual(findMatches(doc, '   '), []);
});

test('scoreMatch rewards field starts, word boundaries and exact fields', () => {
  const start = scoreMatch('Activation retry', 0, 10, 'text');
  const mid = scoreMatch('First-time activation', 11, 10, 'text');
  assert.ok(start > mid, `${start} should beat ${mid}`);
  const exact = scoreMatch('activation', 0, 10, 'text');
  assert.ok(exact > start);
  const midWord = scoreMatch('reactivation', 2, 10, 'text');
  assert.ok(start > midWord);
  assert.ok(scoreMatch('activation', 0, 10, 'text') > scoreMatch('activation', 0, 10, 'body'));
});

test('stepHit wraps in both directions', () => {
  assert.equal(stepHit(3, -1, 1), 0);
  assert.equal(stepHit(3, -1, -1), 2);
  assert.equal(stepHit(3, 2, 1), 0);
  assert.equal(stepHit(3, 0, -1), 2);
  assert.equal(stepHit(0, 0, 1), -1);
});

test('matchLabel reads like a search bar', () => {
  assert.equal(matchLabel(0, -1), 'No results');
  assert.equal(matchLabel(12, 2), '3 of 12');
});

// ───────────────────────────────────────────── ruler ticks
test('tickStep grows as the zoom shrinks', () => {
  assert.ok(tickStep(2) < tickStep(1));
  assert.ok(tickStep(1) < tickStep(0.2));
  assert.equal(tickStep(1, 72), 100);
});

test('ticksFor covers the visible span and starts at a round multiple', () => {
  const view = { x: 0, y: 0, zoom: 1 };
  const t = ticksFor(view, 500, 'x');
  assert.equal(t[0], 0);
  assert.equal(t[1] - t[0], tickStep(1));
  assert.ok(t[t.length - 1] <= 500);
  // scrolled right: the first tick is negative-side aligned to the step
  const t2 = ticksFor({ x: -350, y: 0, zoom: 1 }, 500, 'x');
  assert.equal(t2[0] % tickStep(1), 0);
  assert.ok(t2[0] >= 300 && t2[0] <= 400);
});
