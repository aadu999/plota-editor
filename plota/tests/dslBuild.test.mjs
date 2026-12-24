import assert from 'node:assert/strict';
import test from 'node:test';
import { codeToDoc } from '../src/dsl/index.ts';
import { buildDoc, humanise, parseAt } from '../src/dsl/build.ts';
import { parse } from '../src/dsl/parse.ts';
import {
  layerLayout, layoutCloud, layoutErd, layoutSequence, gridPack, connectivityOrder,
} from '../src/dsl/layout.ts';
import { resolveIcon, resolveIconId } from '../src/dsl/icons.ts';

const build = (src) => codeToDoc(src).doc;
const overlap = (a, b) =>
  a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

// ───────────────────────────────────────────── shapes
test('a shape gets a sensible default kind for its mode', () => {
  assert.equal(build('mode: flowchart\na\n').nodes.a.kind, 'process');
  assert.equal(build('mode: flowchart\na "Is it ready?"\n').nodes.a.kind, 'decision');
  assert.equal(build('mode: sequence\na\n').nodes.a.kind, 'actor');
  assert.equal(build('mode: erd\na\n').nodes.a.kind, 'erdEntity');
  assert.equal(build('mode: cloud\na\n').nodes.a.kind, 'component');
  // an icon in a cloud document is a service mark: the tile gives it 37 % of
  // the node, the card it replaced gave it 2.4 %
  assert.equal(build('mode: cloud\na [icon: docker]\n').nodes.a.kind, 'cloudTile');
  assert.equal(build('mode: flowchart\na [icon: docker]\n').nodes.a.kind, 'card');
});

test('an explicit shape wins, aliases included', () => {
  assert.equal(build('a [shape: database]\n').nodes.a.kind, 'database');
  assert.equal(build('a [shape: db]\n').nodes.a.kind, 'database');
  assert.equal(build('a [shape: lb]\n').nodes.a.kind, 'netLoadBalancer');
  assert.equal(build('a [shape: bpmnGatewayExclusive]\n').nodes.a.kind, 'bpmnGatewayExclusive');
});

test('an id becomes a readable label when none is given', () => {
  assert.equal(humanise('order_intake'), 'Order intake');
  assert.equal(humanise('paymentGateway'), 'Payment gateway');
  assert.equal(build('order_intake\n').nodes.order_intake.text, 'Order intake');
});

test('a shape only mentioned by a connector is created anyway', () => {
  const doc = build('a\na > implied\n');
  assert.ok(doc.nodes.implied);
  assert.equal(doc.nodes.implied.text, 'Implied');
});

test('attributes reach the node', () => {
  const doc = build('a "X" [badge: 3, color: green, background: white, body: "extra line"]\n');
  const n = doc.nodes.a;
  assert.equal(n.badge, '3');
  assert.equal(n.style.stroke, '#1E8E5A');
  assert.equal(n.style.fill, '#FFFFFF');
  assert.equal(n.body, 'extra line');
});

test('`at:` pins a position and marks the node as pinned', () => {
  assert.deepEqual(parseAt('320 180'), { x: 320, y: 180 });
  assert.deepEqual(parseAt('320,180'), { x: 320, y: 180 });
  assert.equal(parseAt('nonsense'), undefined);
  const n = build('a [at: 640 220]\nb\na > b\n').nodes.a;
  assert.equal(n.x, 640);
  assert.equal(n.y, 220);
  assert.equal(n.meta.dslPinned, true);
});

// ───────────────────────────────────────────── connectors
test('the operators produce the arrowheads they promise', () => {
  const doc = build('mode: flowchart\na\nb\na > b\na < b\na <> b\na - b\na -- b\n');
  const e = Object.values(doc.edges);
  assert.deepEqual([e[0].from.node, e[0].to.node], ['a', 'b']);
  assert.deepEqual([e[1].from.node, e[1].to.node], ['b', 'a'], '`<` reverses the connector');
  assert.deepEqual([e[2].style.start, e[2].style.end], ['arrow', 'arrow']);
  assert.deepEqual([e[3].style.start, e[3].style.end], ['none', 'none']);
  assert.equal(e[4].style.strokeStyle, 'dashed');
});

test('a chain becomes one connector per hop', () => {
  const doc = build('a > b > c\n');
  assert.equal(Object.keys(doc.edges).length, 2);
});

test('connector attributes reach the edge', () => {
  const doc = build('a\nb\na > b: go [style: fail, dashed, color: violet]\n');
  const e = Object.values(doc.edges)[0];
  assert.equal(e.label, 'go');
  assert.equal(e.styleKey, 'fail');
  assert.equal(e.style.strokeStyle, 'dashed');
  assert.equal(e.style.stroke, '#6D4FC2');
});

// ───────────────────────────────────────────── ERD
test('ERD records become entities whose body is the attribute list', () => {
  const doc = build('mode: erd\nusers {\n  pk id: uuid\n  email: text\n}\n');
  const n = doc.nodes.users;
  assert.equal(n.kind, 'erdEntity');
  assert.equal(n.body, 'PK id: uuid\nemail: text');
  assert.equal(n.style.bodyColor, 'none', 'the stencil draws the attribute list itself');
  assert.ok(n.h >= 90, 'the entity is tall enough for its rows');
});

test("ERD operators carry the right crow's-foot cardinality", () => {
  const doc = build(`mode: erd
a {
  pk id: uuid
}
b {
  pk id: uuid
  fk a_id: uuid
}
c {
  pk id: uuid
}
d {
  pk id: uuid
}
b.a_id > a.id
a.id < b.a_id
c - d
c <> d
`);
  const e = Object.values(doc.edges);
  assert.deepEqual([e[0].style.start, e[0].style.end], ['crowMany', 'crowOne'], 'many-to-one');
  assert.deepEqual([e[1].style.start, e[1].style.end], ['crowOne', 'crowMany'], 'one-to-many');
  assert.deepEqual([e[2].style.start, e[2].style.end], ['crowOne', 'crowOne'], 'one-to-one');
  assert.deepEqual([e[3].style.start, e[3].style.end], ['crowMany', 'crowMany'], 'many-to-many');
});

test('an ERD connector keeps the column names it was written with', () => {
  const e = Object.values(build('mode: erd\norders.user_id > users.id\n').edges)[0];
  assert.equal(e.meta.fromField, 'user_id');
  assert.equal(e.meta.toField, 'id');
  assert.equal(e.from.node, 'orders');
  assert.equal(e.to.node, 'users');
});

test('ERD entities do not overlap each other', () => {
  const doc = build(`mode: erd
a {
  pk id: uuid
  x: text
}
b {
  pk id: uuid
  fk a_id: uuid
}
c {
  pk id: uuid
  fk a_id: uuid
  fk b_id: uuid
}
d {
  pk id: uuid
}
e {
  pk id: uuid
}
b.a_id > a.id
c.a_id > a.id
c.b_id > b.id
`);
  const ns = Object.values(doc.nodes);
  for (let i = 0; i < ns.length; i++) {
    for (let j = i + 1; j < ns.length; j++) {
      assert.ok(!overlap(ns[i], ns[j]), `${ns[i].id} overlaps ${ns[j].id}`);
    }
  }
});

// ───────────────────────────────────────────── containers
test('a group becomes a container that wraps its members', () => {
  const doc = build('mode: cloud\ngroup vpc "VPC" {\n  a [icon: docker]\n  b [icon: postgres]\n}\n');
  const g = doc.nodes.vpc;
  assert.equal(g.kind, 'group');
  assert.equal(g.text, 'VPC');
  assert.equal(doc.nodes.a.parent, 'vpc');
  for (const id of ['a', 'b']) {
    const n = doc.nodes[id];
    assert.ok(n.x >= g.x && n.x + n.w <= g.x + g.w, `${id} is inside horizontally`);
    assert.ok(n.y >= g.y && n.y + n.h <= g.y + g.h, `${id} is inside vertically`);
  }
  assert.ok(doc.order.indexOf('vpc') < doc.order.indexOf('a'), 'the container paints behind its children');
});

test('containers do not overlap one another', () => {
  const doc = build(`mode: cloud
group one "One" {
  a
  b
}
group two "Two" {
  c
  d
}
group three "Three" {
  e
}
`);
  const gs = ['one', 'two', 'three'].map((id) => doc.nodes[id]);
  for (let i = 0; i < gs.length; i++) {
    for (let j = i + 1; j < gs.length; j++) assert.ok(!overlap(gs[i], gs[j]), `${gs[i].id} overlaps ${gs[j].id}`);
  }
});

// ───────────────────────────────────────────── sequence
test('a sequence diagram gets actors along the top and a lifeline under each', () => {
  const doc = build('mode: sequence\na\nb\nc\na > b: one\nb > c: two\nc > a: three\n');
  const actors = ['a', 'b', 'c'].map((id) => doc.nodes[id]);
  assert.ok(actors.every((n) => n.kind === 'actor'));
  assert.ok(actors[0].y === actors[1].y && actors[1].y === actors[2].y, 'the actors share a row');
  assert.ok(actors[0].x < actors[1].x && actors[1].x < actors[2].x, 'in declaration order');
  for (const id of ['a', 'b', 'c']) {
    const life = doc.nodes[`${id}__life`];
    assert.ok(life, `${id} has a lifeline`);
    assert.equal(life.kind, 'lifeline');
    assert.ok(life.y > doc.nodes[id].y, 'the lifeline hangs below the actor');
    assert.ok(life.h > 60);
  }
});

test('sequence messages descend the page in declaration order', () => {
  const doc = build('mode: sequence\na\nb\na > b: one\nb > a: two\na > b: three\n');
  const ys = Object.values(doc.edges).map((e) => e.from.point.y);
  assert.equal(ys.length, 3);
  assert.ok(ys[0] < ys[1] && ys[1] < ys[2], `messages are not ordered: ${ys}`);
  assert.equal(Object.values(doc.edges)[0].routing, 'straight');
});

test('a self-message loops back onto its own lifeline', () => {
  const doc = build('mode: sequence\na\nb\na > a: think\na > b: ask\n');
  const self = Object.values(doc.edges)[0];
  assert.ok(self.waypoints?.length, 'the self message has waypoints');
  assert.ok(self.to.point.y > self.from.point.y);
});

test('a group in sequence mode becomes a fragment spanning its messages', () => {
  const doc = build('mode: sequence\na\nb\na > b: first\ngroup alt "retry" {\n  b > a: fail\n  a > b: retry\n}\nb > a: done\n');
  const f = doc.nodes.alt;
  assert.equal(f.kind, 'fragment');
  const ys = Object.values(doc.edges).map((e) => e.from.point.y);
  assert.ok(f.y < ys[1] && f.y + f.h > ys[2], 'the fragment covers the messages inside it');
});

// ───────────────────────────────────────────── icons
test('cloud icon aliases resolve to bundled glyphs', () => {
  for (const word of ['aws-lambda', 'aws-s3', 'aws-rds', 'gcp-run', 'azure-functions', 'kubernetes', 'postgres', 'kafka']) {
    const hit = resolveIcon(word);
    assert.ok(hit, `${word} did not resolve`);
    assert.ok(hit.src.startsWith('data:image/svg+xml'), `${word} produced no data URL`);
    assert.equal(resolveIconId(word).exact, true, `${word} should be an exact alias`);
  }
});

test('an unknown icon word falls back to a catalogue search, then to nothing', () => {
  assert.ok(resolveIcon('aws-thermometer'), 'a searchable word still finds a glyph');
  assert.equal(resolveIcon('zzqqxx-not-a-thing'), undefined);
  assert.equal(resolveIcon(''), undefined);
});

test('an icon becomes a badge on the node and remembers the word it came from', () => {
  const n = build('mode: cloud\napi [icon: aws-lambda]\n').nodes.api;
  assert.ok(n.image?.src.startsWith('data:image/svg+xml'));
  assert.equal(n.meta.iconWord, 'aws-lambda');
});

test('icons can be switched off, and the layout is identical either way', () => {
  const src = 'mode: cloud\ngroup g {\n  a [icon: aws-lambda]\n  b [icon: postgres]\n}\nc [icon: users]\na > c\n';
  const withIcons = buildDoc(parse(src)).doc;
  const without = buildDoc(parse(src), { icons: false }).doc;
  for (const id of Object.keys(withIcons.nodes)) {
    assert.deepEqual(
      [without.nodes[id].x, without.nodes[id].y, without.nodes[id].w, without.nodes[id].h],
      [withIcons.nodes[id].x, withIcons.nodes[id].y, withIcons.nodes[id].w, withIcons.nodes[id].h],
      `${id} moved when icons were disabled`);
  }
  assert.equal(without.nodes.a.image, undefined);
});

// ───────────────────────────────────────────── layout primitives
test('the layered layout ranks by longest path and never overlaps within a rank', () => {
  const boxes = 'abcdef'.split('').map((id) => ({ id, w: 120, h: 60 }));
  const links = [
    { from: 'a', to: 'b' }, { from: 'a', to: 'c' },
    { from: 'b', to: 'd' }, { from: 'c', to: 'd' },
    { from: 'd', to: 'e' }, { from: 'e', to: 'f' },
  ];
  const placed = layerLayout(boxes, links);
  const rank = Object.fromEntries(placed.map((p) => [p.id, p.rank]));
  assert.equal(rank.a, 0);
  assert.equal(rank.b, 1);
  assert.equal(rank.c, 1);
  assert.equal(rank.d, 2);
  assert.equal(rank.f, 4);
  const row = placed.filter((p) => p.rank === 1).sort((x, y) => x.x - y.x);
  assert.ok(row[1].x >= row[0].x + row[0].w, 'row members do not overlap');
  assert.ok(placed.find((p) => p.id === 'f').y > placed.find((p) => p.id === 'a').y, 'the flow reads downward');
});

test('the layered layout survives a cycle', () => {
  const boxes = 'abc'.split('').map((id) => ({ id, w: 100, h: 50 }));
  const placed = layerLayout(boxes, [
    { from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'c', to: 'a' },
  ]);
  assert.equal(placed.length, 3);
  assert.ok(placed.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)));
});

test('direction: right lays the ranks out left to right', () => {
  const boxes = 'abc'.split('').map((id) => ({ id, w: 100, h: 50 }));
  const links = [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }];
  const down = layerLayout(boxes, links);
  const right = layerLayout(boxes, links, { direction: 'right' });
  assert.ok(down[2].y > down[0].y && down[2].x === down[0].x);
  assert.ok(right[2].x > right[0].x && right[2].y === right[0].y);
});

test('the grid packer wraps into near-square rows without overlapping', () => {
  const boxes = Array.from({ length: 7 }, (_, i) => ({ id: `n${i}`, w: 100 + i * 10, h: 60 }));
  const placed = gridPack(boxes);
  assert.equal(new Set(placed.map((p) => p.rank)).size, 3);
  for (let i = 0; i < placed.length; i++) {
    for (let j = i + 1; j < placed.length; j++) assert.ok(!overlap(placed[i], placed[j]));
  }
});

test('the ERD grid puts related tables next to each other', () => {
  const boxes = ['hub', 'a', 'b', 'lonely'].map((id) => ({ id, w: 200, h: 140 }));
  const links = [{ from: 'a', to: 'hub' }, { from: 'b', to: 'hub' }];
  const placed = layoutErd(boxes, links);
  const at = Object.fromEntries(placed.map((p) => [p.id, p]));
  assert.ok(at.hub.rank <= at.lonely.rank, 'the most connected table is placed first');
  const order = connectivityOrder(boxes, links).map((b) => b.id);
  assert.equal(order[0], 'hub');
  assert.equal(order[order.length - 1], 'lonely');
});

test('the sequence layout spaces lifelines evenly and rows regularly', () => {
  const actors = ['a', 'b', 'c'].map((id) => ({ id, w: 150, h: 60 }));
  const L = layoutSequence(actors, [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'c', to: 'a' }]);
  const gaps = [L.actors[1].cx - L.actors[0].cx, L.actors[2].cx - L.actors[1].cx];
  assert.equal(gaps[0], gaps[1]);
  assert.equal(L.messageY.length, 3);
  assert.equal(L.messageY[1] - L.messageY[0], L.messageY[2] - L.messageY[1]);
  assert.ok(L.lifelines.every((l) => l.y + l.h > L.messageY[2]), 'every lifeline reaches past the last message');
});

test('the cloud layout sizes each container around its own grid', () => {
  const out = layoutCloud([
    { id: 'g1', label: 'One', children: [{ id: 'a', w: 160, h: 76 }, { id: 'b', w: 160, h: 76 }] },
    { id: 'loose', w: 160, h: 76 },
    { id: 'g2', label: 'Two', children: [{ id: 'c', w: 160, h: 76 }] },
  ]);
  assert.equal(out.groups.length, 2);
  const g1 = out.groups[0];
  for (const id of ['a', 'b']) {
    const n = out.nodes.find((p) => p.id === id);
    assert.ok(n.x >= g1.x && n.x + n.w <= g1.x + g1.w);
    assert.ok(n.y >= g1.y && n.y + n.h <= g1.y + g1.h);
    assert.ok(n.y > g1.y + 20, 'children clear the title band');
  }
  assert.ok(out.groups[1].x > g1.x, 'containers flow left to right in declaration order');
  assert.ok(out.width > 0 && out.height > 0);
});

test('the cloud layout wraps into bands when it runs out of width', () => {
  const items = Array.from({ length: 8 }, (_, i) => ({ id: `n${i}`, w: 300, h: 100 }));
  const out = layoutCloud(items, { maxWidth: 800 });
  const rows = new Set(out.nodes.map((p) => p.rank));
  assert.ok(rows.size >= 3, `expected several bands, got ${rows.size}`);
  for (let i = 0; i < out.nodes.length; i++) {
    for (let j = i + 1; j < out.nodes.length; j++) assert.ok(!overlap(out.nodes[i], out.nodes[j]));
  }
});

// ───────────────────────────────────────────── document
test('the document is sized to its content and records the mode', () => {
  const doc = build('title: Sized\nmode: cloud\ndirection: right\na\nb\na > b\n');
  assert.equal(doc.title, 'Sized');
  assert.equal(doc.meta.dslMode, 'cloud');
  assert.equal(doc.meta.dslDirection, 'right');
  const far = Math.max(...Object.values(doc.nodes).map((n) => n.x + n.w));
  assert.ok(doc.width >= far);
});

test('building never throws, even on nonsense', () => {
  for (const src of ['', '}}}', 'a > > b', 'group {', 'mode: erd\n{\n}', 'a'.repeat(3000)]) {
    assert.doesNotThrow(() => codeToDoc(src));
  }
});
