import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { specToImportedDiagram } from '../src/io/importVision.ts';
import { routeEdge } from '../src/engine/routing.ts';
import { buildContextMenu, walkEntries } from '../src/ui/menuModel.ts';
import { THEME } from '../src/engine/theme.ts';

test('specToImportedDiagram uses floating ports (and soft: true for buses) and orders outer containers first', () => {
  const diagram = specToImportedDiagram({
    title: 'AWS Test',
    width: 1600,
    height: 1000,
    containers: [
      { id: 'vpc', text: 'VPC', parent: 'aws', box: [100, 100, 700, 600] },
      { id: 'aws', text: 'AWS Cloud', box: [40, 40, 900, 700] },
    ],
    nodes: [
      { id: 'n1', text: 'API Gateway', parent: 'vpc', box: [160, 200, 80, 80] },
      { id: 'n2', text: 'Lambda', parent: 'vpc', box: [420, 200, 80, 80] },
    ],
    edges: [
      { from: 'n1', to: 'n2' },
    ],
  });

  // Outer container precedes inner subgroup, which precedes leaf nodes
  assert.ok(diagram.order.indexOf('aws') < diagram.order.indexOf('vpc'));
  assert.ok(diagram.order.indexOf('vpc') < diagram.order.indexOf('n1'));
  assert.ok(diagram.order.indexOf('vpc') < diagram.order.indexOf('n2'));

  // Non-bus edge uses floating ports with no pinned port or invalid softPort
  const e = diagram.edges.edge_v_1;
  assert.equal(e.from.port, undefined);
  assert.equal(e.to.port, undefined);
  assert.equal('softPort' in e.from, false);
  assert.equal('softPort' in e.to, false);
});

test('routeEdge with soft ports takes straight shortest path when target moves to opposite side', () => {
  const nodes = {
    a: { id: 'a', kind: 'cloudTile', x: 400, y: 200, w: 148, h: 164, text: 'A', layer: 'base' },
    b: { id: 'b', kind: 'cloudTile', x: 100, y: 200, w: 148, h: 164, text: 'B', layer: 'base' },
  };
  // Even if an importer previously set soft east/west ports (for when b was east of a),
  // moving b to the west must flip to a straight 2-point horizontal line without a U-turn loop.
  const edge = {
    id: 'e1',
    from: { node: 'a', port: 'e', soft: true },
    to: { node: 'b', port: 'w', soft: true },
    routing: 'orthogonal',
    layer: 'base',
  };
  const { points } = routeEdge(edge, nodes, {
    obstacles: Object.values(nodes),
    avoid: true,
    edges: [edge],
  });
  assert.equal(points.length, 2, `expected straight 2-point line, got ${JSON.stringify(points)}`);
  assert.equal(points[0].y, points[1].y, 'should be horizontal');
  assert.ok(points[0].x > points[1].x, 'should go straight left from west face of a to east face of b');
});

test('container context menu offers releasing contents without deleting the container', () => {
  const doc = {
    nodes: {
      g1: { id: 'g1', kind: 'group', x: 0, y: 0, w: 300, h: 200, text: 'AWS Cloud', layer: 'base' },
    },
    edges: {},
    order: ['g1'],
    layers: { base: { id: 'base', name: 'Base', visible: true, locked: false } },
    theme: THEME,
  };
  const m = buildContextMenu({
    source: 'node',
    focusId: 'g1',
    sel: { nodes: ['g1'], edges: [] },
    doc,
    clipboard: false,
    styleClip: false,
    commands: [],
  });
  const ids = [];
  walkEntries(m.sections, (e) => ids.push(e.id));
  assert.ok(ids.includes('release-children'));
});

test('NodeView keeps container interior pointer-transparent and Canvas marquee encloses containers', () => {
  const nodeView = fs.readFileSync('src/canvas/NodeView.tsx', 'utf8');
  assert.match(nodeView, /isContainerKind\(n\.kind\)/);
  assert.match(nodeView, /isContainer \? \{ pointerEvents: 'none' \} : undefined/);

  const canvas = fs.readFileSync('src/canvas/Canvas.tsx', 'utf8');
  assert.match(canvas, /TF\.isContainer\(n\) \? encloses\(box\) : inR\(box\)/);
});
