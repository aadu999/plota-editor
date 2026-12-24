/**
 * ROUTER-RIDE-1: the router never draws a connector along its own end shape's outline. Squeezed
 * between a frame's title and a row of shapes, the lattice search could take off a few pixels from
 * a face and run along it (x-etl-td-2's Support tickets 4 px over its own top and CRM export's), and
 * the later passes could leave a take-off of 6 px with its run beside the shape's face. The line then
 * reads as the box's edge. Asserted on every corpus fixture, code template and review archetype:
 * no route runs along its own end shape's outline, on it or within `RIDE_BAND`, for more than
 * `RIDE_OWN` pixels.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { mermaidToDoc } from '../../src/io/mermaid.ts';
import { codeToDoc } from '../../src/dsl/index.ts';
import { TEMPLATES } from '../../src/dsl/templates.ts';
import { routedPolylines } from '../../src/routing/render.ts';
import { ridesOutline, RIDE_BAND, RIDE_OWN } from '../../src/engine/routing.ts';
import { FIXTURES } from '../corpus/fixtures.mjs';
import { ARCHETYPES } from '../corpus/archetypes.mjs';

test(`no route runs along its own end shape's outline (within ${RIDE_BAND} px, past ${RIDE_OWN} px), across the corpus`, () => {
  const docs = [
    ...FIXTURES.map((f) => ({ id: f.id, doc: () => mermaidToDoc(f.src).doc })),
    ...TEMPLATES.map((t) => ({ id: t.id, doc: () => codeToDoc(t.code).doc })),
    ...ARCHETYPES.map((a) => ({ id: a.id, doc: () => mermaidToDoc(a.src).doc })),
  ];
  const rides = [];
  for (const d of docs) {
    const doc = d.doc();
    const shown = Object.values(doc.nodes).filter((n) => !n.hidden);
    const routes = routedPolylines(Object.values(doc.edges), doc.nodes, shown, true);
    for (const e of Object.values(doc.edges)) {
      const pts = routes[e.id];
      if (!pts || e.hidden || !e.from.node || !e.to.node || e.routing === 'straight' || e.routing === 'curved') continue;
      if (ridesOutline(pts, [doc.nodes[e.from.node], doc.nodes[e.to.node]])) rides.push(`${d.id}: ${e.id}`);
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
