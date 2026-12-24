/**
 * A saved diagram routes as it did before it was saved (found by OPTIMIZER-PORTFOLIO-1):
 * the loader dropped `soft` from every connector end, so an imported chart re-opened,
 * rendered by the CLI from its JSON or loaded by the MCP had hard ports — on
 * x-swimlane-td-1 a red and a brown connector on one track into "Backorder items"
 * that the app never drew.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { mermaidToDoc } from '../src/io/mermaid.ts';
import { docToJson, jsonToDoc } from '../src/io/serialize.ts';
import { routedPolylines } from '../src/routing/render.ts';
import { ARCHETYPES } from './corpus/archetypes.mjs';
import { FIXTURES } from './corpus/fixtures.mjs';

const routes = (doc) => routedPolylines(Object.values(doc.edges), doc.nodes, Object.values(doc.nodes).filter((n) => !n.hidden), true);

test('soft ports survive save and load, and the routes with them', () => {
  const charts = [
    ['x-swimlane-td-1', ARCHETYPES.find((a) => a.id === 'x-swimlane-td-1').src],
    ['ecommerce', FIXTURES.find((f) => f.id === 'ecommerce').src],
  ];
  for (const [id, src] of charts) {
    const doc = mermaidToDoc(src).doc;
    const back = jsonToDoc(docToJson(doc)).doc;
    for (const e of Object.values(doc.edges)) {
      for (const w of ['from', 'to']) assert.equal(back.edges[e.id][w].soft, e[w].soft, `${id} ${e.id}.${w}.soft`);
    }
    assert.deepEqual(routes(back), routes(doc), `${id}: routes changed across save and load`);
  }
});

test('a hand-placed port stays hard', () => {
  const raw = JSON.stringify({ version: 1, nodes: { a: { id: 'a', kind: 'process', x: 0, y: 0, w: 100, h: 50 }, b: { id: 'b', kind: 'process', x: 300, y: 0, w: 100, h: 50 } },
    edges: { e: { id: 'e', from: { node: 'a', port: 'e' }, to: { node: 'b', port: 'w', soft: true } } }, order: ['a', 'b'] });
  const d = jsonToDoc(raw).doc;
  assert.equal(d.edges.e.from.soft, undefined);
  assert.equal(d.edges.e.to.soft, true);
});
