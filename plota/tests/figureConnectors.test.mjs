/**
 * The A9 figures' arrows are **real connectors**.
 *
 * Every arrow the document draws — `→` / `↔` between two state pills, the `▼`
 * between two stacked blocks, and every numbered sequence message — used to be
 * emitted as a positioned *shape*. A shape paints, but it cannot be re-routed,
 * it does not follow the boxes it joins and it never reaches the connector
 * tooling. These tests pin the conversion: a `connector` slot in the source
 * becomes a `DEdge` bound at both ends, the placeholder shape is gone, and the
 * bundled figures carry nothing but node-bound edges.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { codeToDoc, docToCode } from '../src/dsl/index.ts';
import { routeEdge } from '../src/engine/routing.ts';
import { SKIP_WITHOUT_PACK } from './figurePack.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** the seven figures the document draws an arrow in */
// minimums, not exact counts: figures keep gaining labelled semantic
// connectors, and every one of them must still be a real node-bound edge
const CONVERTED = [
  ['fig01-architecture-context', 3],
  ['fig03-lifecycle-state-machine', 14],
  ['fig17-certificate-rotation', 9],
  ['fig19-pssra-psecac', 3],
  ['fig21-provisioning-sequence', 9],
  ['fig22-dtm-architecture', 2],
  ['fig24-twin-lifecycle', 4],
  ['fig04-development-release', 2],
  ['fig05-phase2-manufacturing', 2],
  ['fig06-phase3-bootstrap', 2],
  ['fig07-phase4-atp', 2],
  ['fig08-phase5-inventory', 2],
  ['fig09-phase6-installation', 2],
  ['fig10-phase7-provisioning-flow', 2],
  ['fig11-first-time-activation', 2],
  ['fig12-phase9-operation', 2],
  ['fig13-linefit-retrofit', 2],
  ['fig14-signing-release', 2],
  ['fig15-secure-boot-chain', 2],
  ['fig16-certificate-workflow', 2],
  ['fig20-manufacturing-gates', 2],
];

const ROW = `mode: figure
title: T

panel p {
  state a "A" [body: "one"]
  connector k1 [dir: right]
  state b "B" [body: "two"]
}
`;

// ───────────────────────────────────────────── the slot
test('a connector slot becomes an edge bound to the shapes on both sides', () => {
  const { doc, diagnostics } = codeToDoc(ROW);
  assert.deepEqual(diagnostics.filter((d) => d.severity === 'error'), []);
  assert.equal(doc.nodes.k1, undefined, 'the slot placeholder is still a shape');
  const edges = Object.values(doc.edges);
  assert.equal(edges.length, 1);
  const [e] = edges;
  assert.deepEqual(e.from, { node: 'a', port: 'e' });
  assert.deepEqual(e.to, { node: 'b', port: 'w' });
  assert.equal(e.style.end, 'arrow');
  assert.equal(e.style.start, 'none');
  // the document's arrows cross a white panel, so they paint over it
  assert.ok(e.z > 0, 'a figure connector must sit above the panel it crosses');
});

test('the slot reserves exactly the space the glyph shape used to take', () => {
  const withLink = codeToDoc(ROW).doc;
  const withGlyph = codeToDoc(ROW.replace('connector k1 [dir: right]', 'arrow k1 [dir: right]')).doc;
  for (const id of ['a', 'b']) {
    for (const k of ['x', 'y', 'w', 'h']) {
      assert.ok(Math.abs(withLink.nodes[id][k] - withGlyph.nodes[id][k]) < 0.001,
        `${id}.${k} moved when the glyph became a connector`);
    }
  }
  assert.equal(withLink.height, withGlyph.height);
});

test('`dir` picks the faces and the arrowheads', () => {
  const both = Object.values(codeToDoc(ROW.replace('dir: right', 'dir: both')).doc.edges)[0];
  assert.equal(both.style.start, 'arrow');
  assert.equal(both.style.end, 'arrow');

  const left = Object.values(codeToDoc(ROW.replace('dir: right', 'dir: left')).doc.edges)[0];
  assert.deepEqual(left.from, { node: 'b', port: 'w' });
  assert.deepEqual(left.to, { node: 'a', port: 'e' });

  const down = codeToDoc(`mode: figure
title: T

plane one "ONE" {
  card c1 "C1"
}
connector k1 [dir: down]
plane two "TWO" {
  card c2 "C2"
}
`);
  const e = Object.values(down.doc.edges)[0];
  assert.deepEqual(e.from, { node: 'one', port: 's' });
  assert.deepEqual(e.to, { node: 'two', port: 'n' });
  assert.equal(e.style.end, 'triangle', 'the ▼ is a solid triangle');
});

test('a connector with nothing to join stays a shape rather than vanishing', () => {
  const { doc } = codeToDoc('mode: figure\nconnector lonely\n');
  assert.ok(doc.nodes.lonely, 'a slot with no neighbours must not silently disappear');
  assert.equal(Object.keys(doc.edges).length, 0);
});

test('a connector survives the round trip', () => {
  const { doc } = codeToDoc(ROW);
  const back = docToCode(doc);
  assert.match(back, /^ {2}connector k1 \[dir: right\]$/m);
  const again = codeToDoc(back).doc;
  assert.equal(Object.keys(again.edges).length, 1);
  assert.deepEqual(Object.values(again.edges)[0].from, { node: 'a', port: 'e' });
  assert.equal(again.height, doc.height);
});

// ───────────────────────────────────────────── explicit connectors
test('an explicit connector statement can state its faces, route and waypoints', () => {
  const { doc, diagnostics } = codeToDoc(`mode: figure
title: T

panel p {
  state a "A"
  state b "B"
}
a > b [ports: s n, routing: elbow, waypoints: "100,200 400,200", head: triangle, z: 2]
`);
  assert.deepEqual(diagnostics.filter((d) => d.severity === 'error'), []);
  const e = Object.values(doc.edges)[0];
  assert.deepEqual(e.from, { node: 'a', port: 's' });
  assert.deepEqual(e.to, { node: 'b', port: 'n' });
  assert.equal(e.routing, 'elbow');
  assert.deepEqual(e.waypoints, [{ x: 100, y: 200 }, { x: 400, y: 200 }]);
  assert.equal(e.style.end, 'triangle');
  assert.equal(e.z, 2);
  // …and says all of it again on the way out
  const back = docToCode(doc);
  assert.match(back, /ports: s n/);
  assert.match(back, /routing: elbow/);
  assert.match(back, /waypoints: "100,200 400,200"/);
});

// ───────────────────────────────────────────── sequence messages
test('sequence messages are connectors between the lifelines', () => {
  const { doc } = codeToDoc(`mode: figure
title: T

sequence s {
  actor a1 "One"
  actor a2 "Two"
  msg m1 "hello" [from: 0, to: 1]
  msg m2 "self" [from: 0, to: 0]
}
`);
  const e1 = doc.edges.e_m1;
  assert.ok(e1, 'message 1 produced no connector');
  assert.equal(e1.from.node, 's__ll0');
  assert.equal(e1.to.node, 's__ll1');
  assert.equal(doc.nodes[e1.from.node].kind, 'figLifeline');
  assert.equal(e1.routing, 'straight');
  assert.equal(e1.waypoints.length, 2);
  // the caption node gives the rule and the arrowhead up to the connector
  assert.equal(doc.nodes.m1.meta.figLine, 'edge');
  assert.equal(doc.nodes.m1.text, 'hello');
  // a self-message is a loop, still bound to one lifeline at both ends
  const e2 = doc.edges.e_m2;
  assert.equal(e2.from.node, 's__ll0');
  assert.equal(e2.to.node, 's__ll0');
  assert.equal(e2.waypoints.length, 4);

  // drag the lifeline: the connector's endpoint follows it
  const before = routeEdge(e1, doc.nodes).points;
  const moved = { ...doc.nodes, s__ll1: { ...doc.nodes.s__ll1, x: doc.nodes.s__ll1.x + 120 } };
  const after = routeEdge(e1, moved).points;
  assert.equal(after[0].x, before[0].x, 'the unmoved end drifted');
  assert.equal(after[after.length - 1].x, before[before.length - 1].x + 120,
    'the message did not follow the lifeline');
  assert.equal(after[0].y, before[0].y, 'the message row moved off its baseline');
});

// ───────────────────────────────────────────── the bundled figures
test('every rebuilt figure with an arrow ships real, node-bound connectors', { skip: SKIP_WITHOUT_PACK }, () => {
  for (const [slug, count] of CONVERTED) {
    const doc = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/figures', `${slug}.json`), 'utf8'));
    const edges = Object.values(doc.edges ?? {});
    assert.ok(edges.length >= count,
      `${slug} has ${edges.length} connectors, expected at least ${count}`);
    for (const e of edges) {
      assert.ok(e.from.node && doc.nodes[e.from.node], `${slug}/${e.id}: tail is a free point`);
      assert.ok(e.to.node && doc.nodes[e.to.node], `${slug}/${e.id}: head is a free point`);
      assert.ok(e.style?.end !== 'none' || e.style?.start !== 'none',
        `${slug}/${e.id}: an arrow with no arrowhead`);
    }
    // no arrow is left painted as a shape
    for (const n of Object.values(doc.nodes)) {
      assert.notEqual(n.kind, 'figArrow', `${slug}: ${n.id} is still a glyph arrow`);
      assert.notEqual(n.kind, 'figChevron', `${slug}: ${n.id} is still a glyph chevron`);
      if (n.kind === 'figMsg') {
        assert.equal(n.meta?.figLine, 'edge',
          `${slug}: ${n.id} still draws its own rule instead of a connector`);
        assert.ok(doc.edges[`e_${n.id}`], `${slug}: ${n.id} has no connector`);
      }
    }
  }
});

test('the whole bundled figure set has no free-point connectors left', { skip: SKIP_WITHOUT_PACK }, () => {
  const dir = path.join(ROOT, 'src/figures');
  let total = 0;
  for (const f of fs.readdirSync(dir).filter((n) => /^fig\d+.*\.json$/.test(n))) {
    const doc = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    for (const e of Object.values(doc.edges ?? {})) {
      total++;
      assert.ok(e.from.node && e.to.node, `${f}/${e.id} is not bound to shapes`);
    }
  }
  assert.ok(total >= 40, `expected at least 40 connectors across the set, found ${total}`);
});
