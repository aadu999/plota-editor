import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeDiagramContent } from '../src/io/mergeDiagramContent.ts';

test('merges imported nodes and edges without replacing current content', () => {
  const target = {
    title: 'Existing diagram', nodes: { A: { id: 'A', x: 0, y: 0, w: 40, h: 20 } },
    edges: {}, order: ['A'], layers: [{ id: 'base' }], meta: {},
  };
  const source = {
    nodes: {
      A: { id: 'A', x: 10, y: 10, w: 40, h: 20 },
      B: { id: 'B', x: 100, y: 10, w: 40, h: 20 },
    },
    edges: { e1: { id: 'e1', from: { node: 'A' }, to: { node: 'B' }, routing: 'straight' } },
    order: ['A', 'B'], meta: {},
  };

  const added = mergeDiagramContent(target, source, { x: 300, y: 200 });

  assert.equal(target.title, 'Existing diagram');
  assert.equal(Object.keys(target.nodes).length, 3);
  assert.equal(Object.keys(target.edges).length, 1);
  assert.equal(added.nodes.length, 2);
  assert.notEqual(added.nodes[0], 'A');
  const edge = target.edges[added.edges[0]];
  assert.equal(edge.from.node, added.nodes[0]);
  assert.equal(edge.to.node, added.nodes[1]);
});

test('stages repeated pastes so imported nodes do not stack exactly', () => {
  const target = { title: 'Current', nodes: {}, edges: {}, order: [], layers: [{ id: 'base' }], meta: {} };
  const source = {
    nodes: { A: { id: 'A', x: 0, y: 0, w: 80, h: 40 } },
    edges: {}, order: ['A'], meta: {},
  };
  const first = mergeDiagramContent(target, source, { x: 200, y: 200 });
  const second = mergeDiagramContent(target, source, { x: 200, y: 200 });

  assert.notDeepEqual(
    { x: target.nodes[first.nodes[0]].x, y: target.nodes[first.nodes[0]].y },
    { x: target.nodes[second.nodes[0]].x, y: target.nodes[second.nodes[0]].y },
  );
});