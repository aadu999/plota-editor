// Connectors on slides: none through a box, a label or a zone title (lint.ts LINKBOX, LINKTEXT),
// and outline lines that start with a number.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDeck } from '../src/present/index.ts';
import { outlineToSpec } from '../src/present/outline.ts';
import { choosePath, crosses, seatedRoute } from '../src/present/links.ts';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { evaluateDoc } from '../src/layout/compiler/objective/index.ts';
import { routedPolylines } from '../src/routing/render.ts';

const THEMES = ['aero', 'studio', 'midnight', 'paper', 'ember', 'ocean', 'mono'];
const n = (id, at, title) => ({ id, at, title });
const l = (from, to, label) => ({ from, to, ...(label ? { label } : {}) });
const links = (r) => r.issues.filter((i) => i.code === 'LINKBOX' || i.code === 'LINKTEXT');

const SLIDES = [
  { layout: 'architecture', title: 'Rows and columns',
    nodes: [n('a', [0, 0, 3, 2], 'Web'), n('b', [4, 0, 3, 2], 'API'), n('c', [8, 0, 3, 2], 'Queue'), n('d', [4, 2, 3, 2], 'Cache'), n('e', [4, 4, 3, 2], 'Database'), n('f', [8, 4, 3, 2], 'Worker')],
    links: [l('a', 'b'), l('b', 'c'), l('b', 'd'), l('b', 'e'), l('c', 'f'), l('f', 'e'), l('a', 'c'), l('e', 'a')] },
  { layout: 'architecture', title: 'Zones',
    zones: [{ at: [0, 0, 4, 6], label: 'Edge' }, { at: [4, 0, 4, 6], label: 'Services' }, { at: [8, 0, 4, 6], label: 'Data' }],
    nodes: [n('cdn', [0, 0, 4, 2], 'CDN'), n('gw', [0, 2, 4, 2], 'Gateway'), n('waf', [0, 4, 4, 2], 'WAF'), n('auth', [4, 0, 4, 2], 'Auth'), n('ord', [4, 2, 4, 2], 'Orders'), n('pay', [4, 4, 4, 2], 'Payments'), n('pg', [8, 0, 4, 2], 'Postgres'), n('rd', [8, 2, 4, 2], 'Redis'), n('kf', [8, 4, 4, 2], 'Kafka')],
    links: [l('cdn', 'gw'), l('waf', 'gw'), l('gw', 'auth'), l('gw', 'ord'), l('gw', 'pay'), l('gw', 'rd', 'session'), l('auth', 'pg'), l('ord', 'pg'), l('ord', 'kf', 'events'), l('pay', 'pg')] },
  { layout: 'architecture', title: 'With notes', notes: [{ title: 'One', body: 'note' }],
    nodes: [n('u', [0, 0, 3, 2], 'Users'), n('lb', [4, 0, 4, 2], 'Load balancer'), n('s1', [0, 2, 4, 2], 'Service one'), n('s2', [4, 2, 4, 2], 'Service two'), n('s3', [8, 2, 4, 2], 'Service three'), n('db', [4, 4, 4, 2], 'Database')],
    links: [l('u', 'lb'), l('lb', 's1'), l('lb', 's2'), l('lb', 's3'), l('s1', 'db'), l('s2', 'db'), l('s3', 'db'), l('lb', 'db', 'health')] },
];

test('architecture links without sides clear every box and label, in all themes', () => {
  for (const theme of THEMES) assert.deepEqual(links(buildDeck({ slides: SLIDES }, { theme })), [], theme);
});

test('a connector drawn through a box is reported, with the slide and the box', () => {
  // the box on the only way: nothing is free on a full row
  const r = buildDeck([{ layout: 'diagram', title: 'Pinned', diagram: {
    nodes: Object.fromEntries([['a', 0], ['b', 200], ['c', 400]].map(([id, x]) => [id, { id, kind: 'process', x, y: 0, w: 120, h: 60, text: id.toUpperCase(), layer: 'base' }])),
    edges: { e: { id: 'e', from: { node: 'a', port: 'e' }, to: { node: 'c', port: 'w' }, routing: 'straight', styleKey: 'default', layer: 'base' } }, order: ['a', 'b', 'c'] } }]);
  const hit = links(r);
  assert.equal(hit.length, 1);
  assert.deepEqual([hit[0].code, hit[0].page, hit[0].severity], ['LINKBOX', 1, 'warning']);
  assert.match(hit[0].message, /A → C runs through "B"/);
  assert.ok(hit[0].fix);
});

test('stated sides stand while their path is clear', () => {
  const a = { x: 0, y: 0, w: 100, h: 50 }, b = { x: 300, y: 200, w: 100, h: 50 };
  const asked = [[50, 50], [50, 225], [300, 225]];
  const scene = { boxes: [a, b], labels: [], drawn: [], area: { x: -50, y: -50, w: 600, h: 400 } };
  assert.equal(choosePath(a, b, asked, 'sw', scene), asked);
  const wall = { x: 20, y: 100, w: 60, h: 60 };
  const round = choosePath(a, b, asked, 'sw', { ...scene, boxes: [a, b, wall] });
  assert.ok(!crosses(round, wall));
});

test('a diagram shrunk onto a slide keeps the routes it has at its own size', () => {
  const fan = `flowchart LR\n${Array.from({ length: 16 }, (_, i) => ` bus[Event bus] --> c${i}[Consumer service ${i + 1}]`).join('\n')}`;
  assert.deepEqual(links(buildDeck([{ layout: 'diagram', title: 'Fan', mermaid: fan }])), []);
  // both ends on the middle of their sides
  const a = { x: 0, y: 0, w: 40, h: 20 }, b = { x: 100, y: 60, w: 40, h: 20 };
  assert.deepEqual(seatedRoute([[40, 6], [70, 6], [70, 74], [100, 74]], a, b), { sides: ['e', 'w'], pts: [[40, 10], [70, 10], [70, 70], [100, 70]] });
  assert.equal(seatedRoute([[20, 10], [100, 70]], a, b), null, 'a diagonal is not carried over');
});

test('a return into a decision is not drawn across the decision', () => {
  const { doc } = mermaidToDoc(`flowchart LR
 A[Order received] --> B{In stock?}
 B -->|yes| C[Reserve items] --> D{Payment ok?}
 B -->|no| E[Backorder] --> F[Notify customer]
 D -->|yes| G[Pick and pack] --> H[Ship] --> I([Delivered])
 D -->|no| J[Retry payment] --> D
 J -->|3 failures| K[Cancel order] --> F
 E -->|restocked| C`);
  const edges = Object.values(doc.edges);
  const routes = routedPolylines(edges, doc.nodes, Object.values(doc.nodes), true);
  for (const e of edges) for (const id of [e.from.node, e.to.node]) {
    const q = doc.nodes[id];
    assert.ok(!crosses(routes[e.id].map((p) => [p.x, p.y]), { x: q.x + q.w * 0.3, y: q.y + q.h * 0.3, w: q.w * 0.4, h: q.h * 0.4 }), `${e.id} through ${q.text}`);
  }
});

test('an outline line starting with a number: a measured figure is a titled metric, a count or a year a sentence', () => {
  const layouts = (points) => outlineToSpec({ title: 'T', points }).slides.slice(1, 1 + points.length);
  for (const s of layouts(['42% faster builds', '$3.2M saved in cloud spend', '3x faster than last year', '1,200 customers onboarded', '10 million users'])) {
    assert.equal(s.layout, 'metric');
    assert.ok(s.title, JSON.stringify(s));
  }
  assert.equal(layouts(['10 million users'])[0].value, '10 million');
  for (const line of ['3 teams own the platform', '2024 was a rebuilding year', '12 services moved to the new cluster', '2024 results: revenue grew in every region']) {
    assert.deepEqual([layouts([line])[0].layout, layouts([line])[0].statement], ['statement', line]);
  }
  assert.equal(layouts(['1. Introduction to the platform'])[0].statement, 'Introduction to the platform');
  assert.equal(layouts(['2) Cost: storage; compute'])[0].title, 'Cost');
});

test('a BPMN lane holds its shapes as a plain frame does: connectors run inside it, and it is measured so', () => {
  const { doc } = mermaidToDoc('flowchart LR\n subgraph A[Sales]\n  a[Ask] --> b[Quote]\n end\n subgraph B[Legal]\n  c[Check] --> d[Sign]\n end\n b --> c\n d --> a');
  const lanes = structuredClone(doc);
  for (const n of Object.values(lanes.nodes)) if (n.kind === 'group') n.kind = 'bpmnLane';
  assert.equal(evaluateDoc(doc).penalty.feasibility.throughShapes, 0);
  assert.equal(evaluateDoc(lanes).penalty.feasibility.throughShapes, 0);
});
