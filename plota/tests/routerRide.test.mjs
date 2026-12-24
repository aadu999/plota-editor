/**
 * ROUTER-RIDE-1, sampled: the router never draws a connector along its own end shape's outline, on
 * three of the four drawings that did (x-etl-td-2, x-swimlane-td-2, x-swimlane-td-3),
 * a few other archetypes and two corpus fixtures, and the x-etl-td-2 squeeze routed top to top.
 * The whole corpus, templates and archetypes are swept by `npm run test:slow`
 * (`tests/slow/routerRide.slow.mjs`), which the gate runs.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { mermaidToDoc } from '../src/io/mermaid.ts';
import { routedPolylines } from '../src/routing/render.ts';
import { ridesOutline, RIDE_BAND, RIDE_OWN } from '../src/engine/routing.ts';
import { FIXTURES } from './corpus/fixtures.mjs';
import { ARCHETYPES } from './corpus/archetypes.mjs';

// x-microservices-td-3, the fourth known case, builds in ~10 s: it is in the slow sweep only
const SAMPLE = ['x-etl-td-2', 'x-swimlane-td-2', 'x-swimlane-td-3', 'x-cicd-lr-2', 'x-state-td-2'];
const FIXTURE_SAMPLE = ['ecommerce', 'incident'];

test(`no route runs along its own end shape's outline (within ${RIDE_BAND} px, past ${RIDE_OWN} px): the known cases and a sample`, () => {
  const srcs = [
    ...SAMPLE.map((id) => ({ id, src: ARCHETYPES.find((a) => a.id === id).src })),
    ...FIXTURE_SAMPLE.map((id) => ({ id, src: FIXTURES.find((f) => f.id === id).src })),
  ];
  const rides = [];
  for (const { id, src } of srcs) {
    const doc = mermaidToDoc(src).doc;
    const shown = Object.values(doc.nodes).filter((n) => !n.hidden);
    const routes = routedPolylines(Object.values(doc.edges), doc.nodes, shown, true);
    for (const e of Object.values(doc.edges)) {
      const pts = routes[e.id];
      if (!pts || e.hidden || !e.from.node || !e.to.node) continue;
      if (ridesOutline(pts, [doc.nodes[e.from.node], doc.nodes[e.to.node]])) rides.push(`${id}: ${e.id}`);
    }
  }
  assert.deepEqual(rides, []);
});

test('the router steps a connector out of the squeeze rather than along the faces (x-etl-td-2, n to n)', () => {
  const doc = mermaidToDoc(ARCHETYPES.find((a) => a.id === 'x-etl-td-2').src).doc;
  const id = 'e_Supporttickets_Ingestscheduler_0';
  const e = doc.edges[id];
  doc.edges[id] = { ...e, from: { ...e.from, port: 'n', soft: true }, to: { ...e.to, port: 'n', soft: true } };
  const shown = Object.values(doc.nodes).filter((n) => !n.hidden);
  const pts = routedPolylines(Object.values(doc.edges), doc.nodes, shown, true)[id];
  const others = shown.filter((n) => n.kind !== 'group' && n.id !== e.from.node && n.id !== e.to.node);
  assert.ok(!ridesOutline(pts, [doc.nodes[e.from.node], doc.nodes[e.to.node], ...others]), JSON.stringify(pts));
});
