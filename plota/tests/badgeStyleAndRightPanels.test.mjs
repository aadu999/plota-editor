import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveBadgeLayout } from '../src/engine/badge.ts';
import { docToSvg } from '../src/io/exportSvg.ts';
import { normalizeDoc } from '../src/io/serialize.ts';
import { panelEntries } from '../src/ui/universalSearch.ts';
import { registerPanel } from '../src/ui/commandRegistry.ts';

test('resolveBadgeLayout supports position, shape, color, textColor, and scale', () => {
  const node = {
    id: 'n1',
    kind: 'box',
    x: 100,
    y: 200,
    w: 140,
    h: 80,
    badge: 'API',
    badgeStyle: {
      color: '#16A34A',
      textColor: '#0F172A',
      position: 'bottom-right',
      shape: 'pill',
      scale: 1.2,
    },
  };
  const b = resolveBadgeLayout(node);
  assert.ok(b);
  assert.equal(b.kind, 'pill');
  assert.equal(b.fill, '#16A34A');
  assert.equal(b.textColor, '#0F172A');
  assert.ok(b.x > node.x + node.w / 2, 'bottom-right badge sits on right half');
  assert.ok(b.y > node.y + node.h / 2, 'bottom-right badge sits on bottom half');
});

test('docToSvg and cleanDoc preserve custom badgeStyle parameters', () => {
  const doc = {
    id: 'd1',
    title: 'Badge test',
    width: 400,
    height: 300,
    nodes: {
      n1: {
        id: 'n1',
        kind: 'box',
        x: 50,
        y: 50,
        w: 120,
        h: 70,
        text: 'Service',
        badge: '7',
        badgeStyle: {
          color: '#DC2626',
          textColor: '#ffffff',
          position: 'top-right',
          shape: 'circle',
        },
      },
    },
    edges: {},
    order: ['n1'],
    theme: 'default',
  };
  const cleaned = normalizeDoc(doc).doc;
  assert.deepEqual(cleaned.nodes.n1.badgeStyle, doc.nodes.n1.badgeStyle);

  const svg = docToSvg(cleaned);
  assert.ok(svg.includes('fill:#DC2626'), 'SVG includes custom badge fill');
  assert.ok(svg.includes('>7</text>'), 'SVG renders badge text');
});

test('panelEntries indexes both left-rail and right-rail panels for Ctrl+K tool search', () => {
  registerPanel({ id: 'code', title: 'Code', side: 'right', order: 50, render: () => null });
  registerPanel({ id: 'notes', title: 'Notes', side: 'right', order: 30, render: () => null });
  const entries = panelEntries();
  const titles = entries.map((e) => e.title);
  assert.ok(titles.includes('Open Shapes panel'));
  assert.ok(titles.includes('Open Inspector tab'));
  assert.ok(titles.includes('Open Notes tab'));
  assert.ok(titles.includes('Open Code tab'));
});
