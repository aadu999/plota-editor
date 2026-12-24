/**
 * The router's window memo (A0 PR 7.9): inside `withWindowMemo` a lattice
 * search is answered from an earlier one only when every number it reads is
 * the same, so routing with it equals routing without it — on a drawing, on
 * the same drawing again (every search a hit), and on the drawing with one
 * shape moved (hits where the move is outside a window, searches where not).
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { routeGraph } from '../src/engine/routing.ts';
import { withWindowMemo } from '../src/engine/router.ts';
import { FIXTURES } from './corpus/fixtures.mjs';

const routesOf = (doc) => routeGraph(Object.values(doc.edges), doc.nodes, Object.values(doc.nodes).filter((n) => !n.hidden));
const strip = (r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v.points]));

test('window memo: routing with it equals routing without it, before and after a shape moves', () => {
  for (const id of ['auth', 'delivery', 'grouped', 'gen-arch-td-b']) {
    const doc = mermaidToDoc(FIXTURES.find((f) => f.id === id).src).doc;
    const leaf = Object.values(doc.nodes).find((n) => !n.hidden && n.kind !== 'group');
    const moved = { ...doc, nodes: { ...doc.nodes, [leaf.id]: { ...leaf, x: leaf.x + 37, y: leaf.y + 11 } } };
    const plain = [strip(routesOf(doc)), strip(routesOf(moved))];
    const memo = withWindowMemo(() => [strip(routesOf(doc)), strip(routesOf(doc)), strip(routesOf(moved))]);
    assert.deepEqual(memo[0], plain[0], `${id}: first routing`);
    assert.deepEqual(memo[1], plain[0], `${id}: the same drawing again`);
    assert.deepEqual(memo[2], plain[1], `${id}: one shape moved`);
  }
});
