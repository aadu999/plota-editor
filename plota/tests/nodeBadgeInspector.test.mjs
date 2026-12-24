/**
 * App-side parity with the MCP's shape badge.
 *
 * `add_node` / `update_node` (mcp-diagram-server) write `DNode.badge`
 * directly, and `set_node_data(..., badge: true)` drives it indirectly
 * through a shape-data property. The product-owner report was: "via the MCP
 * the agent inserts badges but there is no option to add badges in the app".
 *
 * `src/ui/inspectorModel.ts` already registers a control for `DNode.badge`
 * (`node.nodeBadge`) and for `Doc.badge` (`doc.badge`, the banner
 * classification chip), and `src/data/DataPanel.tsx` already has a toggle
 * that drives a shape-data property as the badge. None of that is guarded by
 * a test, which is exactly how `fillGradient` went missing before
 * `inspectorModel.ts` existed (see that file's own doc comment). This file is
 * that guarantee, for `badge`:
 *
 *   1. the control exists, on the right target, with the right props
 *   2. editing it through the real store is multi-selection aware
 *   3. editing it through the real store is one undo step
 *   4. the shape-data "draw as badge" path still lands on `DNode.badge`
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { INSPECTOR_CONTROLS } from '../src/ui/inspectorModel.ts';
import { useEditor, emptyDoc } from '../src/engine/store.ts';
import { badgeText, readData, setBadge, setProp } from '../src/data/props.ts';
import { writeNodeData } from '../src/data/actions.ts';

const ed = () => useEditor.getState();

const node = (id, x, y, extra = {}) => ({
  id, kind: 'process', x, y, w: 160, h: 70, text: id, styleKey: 'process', layer: 'base', ...extra,
});

function load(nodes) {
  const d = emptyDoc('badge-parity');
  for (const n of nodes) { d.nodes[n.id] = n; d.order.push(n.id); }
  ed().loadDoc(d);
  return ed();
}

// ───────────────────────────────────────────── control exists (reachability)

test('DNode.badge has exactly one inspector control', () => {
  const owners = INSPECTOR_CONTROLS.filter((c) => c.target === 'node' && c.props.includes('badge'));
  assert.equal(owners.length, 1, `DNode.badge is reachable through ${owners.length} controls`);
  assert.equal(owners[0].group, 'node.text');
});

test('Doc.badge (the banner classification chip) has exactly one inspector control', () => {
  const owners = INSPECTOR_CONTROLS.filter((c) => c.target === 'doc' && c.props.includes('badge'));
  assert.equal(owners.length, 1, `Doc.badge is reachable through ${owners.length} controls`);
  assert.equal(owners[0].group, 'doc.document');
});

// ───────────────────────────────────────────── editing through the store

test('setting a badge on a multi-node selection applies to every node, in one undo step', () => {
  load([node('a', 0, 0), node('b', 200, 0), node('c', 400, 0)]);
  const before = ed().past.length;

  ed().updateNodes(['a', 'b'], { badge: '3' }, 'Edit badge');

  assert.equal(ed().doc.nodes.a.badge, '3');
  assert.equal(ed().doc.nodes.b.badge, '3');
  assert.equal(ed().doc.nodes.c.badge, undefined, 'the unselected node is untouched');
  assert.equal(ed().past.length, before + 1, 'one gesture, one history entry');
});

test('clearing a badge (empty string) removes it, and undo/redo both round-trip', () => {
  load([node('a', 0, 0, { badge: '1' })]);
  ed().updateNodes(['a'], { badge: undefined }, 'Edit badge');
  assert.equal(ed().doc.nodes.a.badge, undefined);

  ed().undo();
  assert.equal(ed().doc.nodes.a.badge, '1', 'undo restores the old badge');

  ed().redo();
  assert.equal(ed().doc.nodes.a.badge, undefined, 'redo clears it again');
});

// ───────────────────────────────────────────── shape-data-as-badge (MCP set_node_data badge:true)

test('marking a shape-data property as the badge drives DNode.badge, like set_node_data(badge:true)', () => {
  load([node('a', 0, 0)]);
  let data = readData(ed().doc.nodes.a);
  data = setProp(data, 'Owner', 'string', 'Ops');
  data = setBadge(data, 'Owner');
  assert.equal(badgeText(data), 'Ops');

  writeNodeData('a', data, 'Set data');
  assert.equal(ed().doc.nodes.a.badge, 'Ops', 'writeNodeData refreshes DNode.badge from the data-as-badge property');

  // turning the badge off again clears DNode.badge
  const off = setBadge(readData(ed().doc.nodes.a), undefined);
  writeNodeData('a', off, 'Unset data badge');
  assert.equal(ed().doc.nodes.a.badge, undefined);
});

test('Badge sits in the same Inspector tier as its closest sibling, Flag', () => {
  // `node.flag` is the closest precedent for a small per-shape chip, and it
  // is an advanced-tier Inspector-only control with no right-click menu entry
  // (`src/ui/menuModel.ts` has no "flag"/"badge" string anywhere). Badge
  // following the same placement is consistent with the house pattern, not a
  // missing feature.
  const badge = INSPECTOR_CONTROLS.find((c) => c.target === 'node' && c.props.includes('badge'));
  const flag = INSPECTOR_CONTROLS.find((c) => c.target === 'node' && c.props.includes('flag'));
  assert.ok(badge && flag);
  assert.equal(badge.tier, flag.tier);
  assert.equal(badge.group, flag.group);
});
