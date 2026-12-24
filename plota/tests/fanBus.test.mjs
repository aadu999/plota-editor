/**
 * Fans drawn as buses (FANOUT-ROUTING-1, `layout/fanBus.ts`): one shape feeding three or more
 * beyond one of its faces is drawn as one trunk out of that face, a bus across and a short drop
 * into each; the review does not count the shared trunk against it, and does count a zig-zag.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { codeToDoc } from '../src/dsl/index.ts';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { fanBuses } from '../src/layout/fanBus.ts';
import { planBuses } from '../src/routing/bus.ts';
import { routedPolylines } from '../src/routing/render.ts';
import { evaluateDoc, reviewDefects, reviewGeometry } from '../src/layout/compiler/objective/index.ts';
import { FIXTURES } from './corpus/fixtures.mjs';
import { ARCHETYPES } from './corpus/archetypes.mjs';

const FAN = `title: API fan-out
mode: cloud

api "API Gateway" [icon: aws-api-gateway]
auth "Auth" [icon: aws-lambda]
orders "Orders" [icon: aws-lambda]
users "Users" [icon: aws-dynamodb]
media "Media" [icon: aws-s3]
search "Search" [icon: aws-opensearch]
queue "Events" [icon: aws-sqs]
mail "Email" [icon: aws-ses]

api > auth
api > orders
api > users
api > media
api > search
api > queue
api > mail
`;
const routes = (doc) => routedPolylines(Object.values(doc.edges), doc.nodes, Object.values(doc.nodes).filter((n) => !n.hidden), true);

test('a hub over seven services: one trunk from under its name, a bus, a straight drop into each', () => {
  const doc = codeToDoc(FAN).doc;
  const hub = doc.nodes.api;
  const R = routes(doc);
  const starts = new Set();
  let trunkY = null;
  for (const e of Object.values(doc.edges)) {
    assert.equal(e.bus, 'fan-out:api', `${e.id} is on the bus`);
    const pts = R[e.id];
    starts.add(`${Math.round(pts[0].x)},${Math.round(pts[0].y)}`);
    assert.ok(Math.abs(pts[0].x - (hub.x + hub.w / 2)) < 1, `${e.id} leaves the middle of the hub`);
    assert.ok(pts[0].y >= hub.y + hub.h - 1, `${e.id} leaves the bottom, under the name`);
    const t = doc.nodes[e.to.node];
    const last = pts[pts.length - 1], prev = pts[pts.length - 2];
    assert.ok(Math.abs(last.x - (t.x + t.w / 2)) < 1 && Math.abs(prev.x - last.x) < 0.5, `${e.id} drops straight into the top of ${t.id}`);
    if (pts.length === 4) { trunkY ??= pts[1].y; assert.ok(Math.abs(pts[1].y - trunkY) < 0.5, 'one bus line'); }
  }
  assert.equal(starts.size, 1, 'one trunk');
  const ev = evaluateDoc(doc);
  assert.equal(ev.measures.crossings + ev.measures.hops, 0);
  assert.equal(ev.measures.review.design?.counts?.fanTight ?? 0, 0, 'the trunk is not a crowded fan');
  assert.equal((ev.measures.review.defects.D16b_backtrack ?? []).length, 0);
});

test('a fan qualifies on one side, one meaning, no hand-routing; Yes/No branches do not', () => {
  const fan = mermaidToDoc('flowchart TD\n  A --> B\n  A --> C\n  A --> D\n  A --> E').doc;
  assert.equal(new Set(fanBuses({ nodes: fan.nodes, edges: Object.fromEntries(Object.entries(fan.edges).map(([k, e]) => { const { bus, ...r } = e; return [k, r]; })) }).values()).size, 1);
  const decision = mermaidToDoc('flowchart TD\n  A{ok?} -->|Yes| B\n  A -->|No| C\n  A -->|Maybe| D').doc;
  assert.equal(fanBuses(decision).size, 0, 'three meanings are not one trunk');
  const two = mermaidToDoc('flowchart TD\n  A --> B\n  A --> C').doc;
  assert.equal(fanBuses(two).size, 0, 'two is not a fan');
});

test('the review counts a zig-zag: past both its ends and back (D16b)', () => {
  const doc = mermaidToDoc('flowchart LR\n  A --> B').doc;
  const e = Object.values(doc.edges)[0];
  const a = doc.nodes[e.from.node], b = doc.nodes[e.to.node];
  const y = a.y + a.h / 2;
  const zig = { [e.id]: [{ x: a.x + a.w, y }, { x: b.x + b.w + 80, y }, { x: b.x + b.w + 80, y: y - 60 }, { x: b.x + b.w / 2, y: y - 60 }, { x: b.x + b.w / 2, y: b.y }] };
  const straight = { [e.id]: [{ x: a.x + a.w, y }, { x: b.x, y }] };
  const count = (R) => (reviewDefects(reviewGeometry(doc, R), 'R').defects.D16b_backtrack ?? []).length;
  assert.equal(count(zig), 1);
  assert.equal(count(straight), 0);
});

test('a fan-out and a fan-in both drawn as buses: one trunk out of Intake, one into Ledger (LAYOUT-LOOPS-1)', () => {
  const src = FIXTURES.find((f) => f.id === 'fanout').src;
  const doc = mermaidToDoc(src).doc;
  const buses = new Set(Object.values(doc.edges).map((e) => e.bus).filter(Boolean));
  assert.ok([...buses].some((b) => b.startsWith('fan-out:')), `Intake's six on one trunk: ${[...buses]}`);
  // its six arrive as one: the review does not count a bus's arrowheads on one point (D8b)
  assert.ok([...buses].some((b) => b.startsWith('fan-in:')), `Ledger's six on one trunk: ${[...buses]}`);
  const ev = evaluateDoc(doc, { dir: 'D' });
  assert.equal((ev.measures.review.defects.D8b_heads_same_point ?? []).length, 0);
  const R = ev.routes;
  for (const e of Object.values(doc.edges).filter((x) => x.to.node === 'Ledger')) {
    const pts = R[e.id];
    assert.ok(pts.length <= 4 && pts[pts.length - 1].y <= doc.nodes.Ledger.y + 1, `${e.id} drops into Ledger's top: ${JSON.stringify(pts)}`);
  }
});

test('a fan-in spur blocked by a shape goes round it; the bus keeps its other members (LAYOUT-LOOPS-1)', () => {
  // A, B, C in a row; X under C, between it and the trunk; T below them all
  const box = (id, x, y) => ({ id, kind: 'process', x, y, w: 120, h: 60 });
  const nodes = { A: box('A', 0, 0), B: box('B', 200, 0), C: box('C', 400, 0), X: box('X', 400, 120), T: box('T', 200, 400) };
  const edges = ['A', 'B', 'C'].map((s) => ({ id: `${s}T`, from: { node: s, port: 's', soft: true }, to: { node: 'T', port: 'n', soft: true }, bus: 'fan-in:T' }));
  const plans = planBuses(edges, nodes, Object.values(nodes));
  assert.equal(plans.length, 1);
  assert.deepEqual([...plans[0].edgeIds].sort(), ['AT', 'BT', 'CT'], 'C stays on the bus');
  const c = plans[0].routes.CT;
  const X = nodes.X;
  for (let i = 1; i < c.length; i++) {
    const a = c[i - 1], b = c[i];
    const hit = Math.max(a.x, b.x) > X.x && Math.min(a.x, b.x) < X.x + X.w && Math.max(a.y, b.y) > X.y && Math.min(a.y, b.y) < X.y + X.h;
    assert.ok(!hit, `C's spur goes round X: ${JSON.stringify(c)}`);
  }
});

test('a corner of the content box left empty beside a hub is the outline, not a hole (D7d)', () => {
  // x-org-lr-1: the CEO halfway down its tree leaves the corner above it empty
  const src = ARCHETYPES.find((a) => a.id === 'x-org-lr-1').src;
  const doc = mermaidToDoc(src).doc;
  const holes = (evaluateDoc(doc, { dir: 'R' }).measures.review.defects.D7d_empty_hole ?? []).length;
  assert.equal(holes, 0);
});
