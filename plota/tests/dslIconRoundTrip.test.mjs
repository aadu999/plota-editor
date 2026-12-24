/**
 * "When trying to edit badges using the Code option, all the cloud icons go
 * empty and never come back."
 *
 * Root cause: `src/ai/ops.ts`'s `applyPlanTo` (the in-app Copilot/AI builder,
 * and the WebMCP bridge) attached a node's picture (`DNode.image`) without
 * recording `DNode.meta.iconWord`. `src/dsl/generate.ts` can only print
 * `[icon: …]` from `meta.iconWord`, so the Code pane's canvas→code pass
 * printed nothing for that node's icon. The next `applyNow()` — editing a
 * badge, say — reparses the source and `dslStore.ts`'s `applyDoc` replaces
 * the whole node table with what the parser built, which has no `image` for
 * that node. Gone, and nothing left anywhere to reconstruct it from.
 *
 * Two independent fixes, both covered here:
 *  1. `applyPlanTo` now always sets `meta.iconWord` alongside `image`
 *     (the actual cause).
 *  2. `applyDoc` now carries a node's old picture forward when the freshly
 *     parsed source lost it but the node (by its stable DSL identifier) is
 *     still the same one — a safety net for every *other* way a node's
 *     picture could end up without a describable `iconWord` (a pasted image,
 *     an MCP-built `asset:` reference, or a path nobody has found yet).
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { useEditor, emptyDoc } from '../src/engine/store.ts';
import { useDsl } from '../src/dsl/dslStore.ts';
import { applyPlanTo } from '../src/ai/ops.ts';
import { carryForwardArtwork } from '../src/dsl/artworkMerge.ts';

const ed = () => useEditor.getState();
const dsl = () => useDsl.getState();

// ───────────────────────────────────────────── the actual cause

test('applyPlanTo add_node with an icon records meta.iconWord alongside the picture', () => {
  const doc = emptyDoc('ops');
  const res = applyPlanTo(doc, [
    { op: 'add_node', args: { kind: 'cloudTile', text: 'Lambda', icon: 'aws lambda', x: 100, y: 100 } },
  ]);
  const n = doc.nodes[res.addedNodes[0]];
  assert.ok(n.image, 'the picture was attached');
  assert.equal(typeof n.meta?.iconWord, 'string', 'iconWord must be recorded so the Code pane can describe it');
});

test('applyPlanTo update_node with an icon records meta.iconWord alongside the picture', () => {
  const doc = emptyDoc('ops');
  const add = applyPlanTo(doc, [{ op: 'add_node', args: { kind: 'process', text: 'Box', x: 0, y: 0 } }]);
  const id = add.addedNodes[0];
  applyPlanTo(doc, [{ op: 'update_node', args: { id, icon: 'dynamodb' } }]);
  const n = doc.nodes[id];
  assert.ok(n.image);
  assert.equal(typeof n.meta?.iconWord, 'string');
});

// ───────────────────────────────────────────── the end-to-end bug, via the real stores

/** Load a document straight into the canvas store, bypassing the DSL. */
function loadCanvasDoc(nodes) {
  const d = emptyDoc('icon-roundtrip');
  for (const n of nodes) { d.nodes[n.id] = n; d.order.push(n.id); }
  ed().loadDoc(d);
  dsl().setOpen(false);
  useDsl.setState({ code: '', diagnostics: [], stale: false, lastGood: '', origin: '' });
}

test('opening the Code pane and applying an unrelated edit does not blank an icon the printer could not describe', () => {
  // The exact pre-fix shape: a picture with no `meta.iconWord` at all — what
  // `applyPlanTo` used to produce, and what any other blind path still could.
  loadCanvasDoc([{
    id: 'n1', kind: 'cloudTile', x: 100, y: 100, w: 140, h: 110, text: 'Lambda',
    image: { src: 'data:image/svg+xml;charset=utf-8,<svg/>', fit: 'contain', alt: 'Lambda', naturalW: 24, naturalH: 24 },
    styleKey: 'cloudTile', layer: 'base',
  }]);

  dsl().setOpen(true);
  dsl().pullFromCanvas();
  const printed = dsl().code;
  assert.ok(!/icon:/.test(printed), 'sanity: the printer really cannot describe this node (no iconWord)');

  // edit something unrelated — a badge — the way the bug report did
  dsl().setCode(printed.replace('Lambda', 'Lambda') + '\n', 'you'); // no-op text change
  dsl().applyNow();

  const after = Object.values(ed().doc.nodes).find((n) => n.text === 'Lambda');
  assert.ok(after, 'the node must still exist');
  assert.ok(after.image, 'the icon must survive an apply the source could not describe');
  assert.equal(after.image.src, 'data:image/svg+xml;charset=utf-8,<svg/>');
});

test('an MCP-style asset: icon reference survives a code edit too', () => {
  const d = emptyDoc('asset-roundtrip');
  d.meta = { assets: { a1: { src: 'data:image/svg+xml;charset=utf-8,<svg/>', name: 'DynamoDB' } } };
  d.nodes.n1 = {
    id: 'n1', kind: 'cloudTile', x: 0, y: 0, w: 140, h: 110, text: 'DynamoDB',
    image: { src: 'asset:a1', assetId: 'a1', fit: 'contain', alt: 'DynamoDB', naturalW: 24, naturalH: 24 },
    styleKey: 'cloudTile', layer: 'base',
  };
  d.order.push('n1');
  ed().loadDoc(d);
  useDsl.setState({ code: '', diagnostics: [], stale: false, lastGood: '', origin: '' });

  dsl().setOpen(true);
  dsl().pullFromCanvas();
  dsl().setCode(dsl().code + '\n', 'you');
  dsl().applyNow();

  const after = Object.values(ed().doc.nodes).find((n) => n.text === 'DynamoDB');
  assert.ok(after.image, 'the asset-backed icon must survive');
  assert.equal(after.image.src, 'asset:a1');
  assert.ok(ed().doc.meta?.assets?.a1, 'the asset table entry is kept too');
});

test('a node whose code DOES describe an icon is rebuilt from the source, not from the old picture', () => {
  loadCanvasDoc([{
    id: 'n1', kind: 'cloudTile', x: 0, y: 0, w: 140, h: 110, text: 'Lambda',
    meta: { iconWord: 'aws lambda' },
    image: { src: 'data:image/svg+xml;charset=utf-8,<old/>', fit: 'contain', alt: 'old', naturalW: 24, naturalH: 24 },
    styleKey: 'cloudTile', layer: 'base',
  }]);
  dsl().setOpen(true);
  dsl().pullFromCanvas();
  assert.ok(/icon:/.test(dsl().code), 'the printer can describe this one');
  dsl().setCode(dsl().code, 'you');
  dsl().applyNow();
  const after = Object.values(ed().doc.nodes).find((n) => n.text === 'Lambda');
  assert.ok(after.image, 'still has a picture');
  assert.notEqual(after.image.src, 'data:image/svg+xml;charset=utf-8,<old/>', 'rebuilt fresh from the resolved icon word, not the stale src carried over');
});

test('a wholesale load (template/prompt/import) never carries artwork across from the previous diagram', () => {
  loadCanvasDoc([{
    id: 'n1', kind: 'cloudTile', x: 0, y: 0, w: 140, h: 110, text: 'Lambda',
    image: { src: 'data:image/svg+xml;charset=utf-8,<svg/>', fit: 'contain', alt: 'Lambda', naturalW: 24, naturalH: 24 },
    styleKey: 'cloudTile', layer: 'base',
  }]);
  dsl().load('a_totally_different_node "Nothing to do with it"\n', 'you');
  const nodes = Object.values(ed().doc.nodes);
  assert.equal(nodes.length, 1);
  assert.equal(nodes[0].image, undefined, 'a wholesale load is a different diagram, not a merge');
});

// ───────────────────────────────────────────── the pure merge function itself

test('carryForwardArtwork only touches a node that lost its picture and is still the same DSL identity', () => {
  const oldDoc = emptyDoc('m');
  oldDoc.nodes.a = { id: 'a', kind: 'cloudTile', x: 0, y: 0, w: 10, h: 10, text: 'Keep', image: { src: 'keep.svg' }, meta: { dsl: 'keep', iconWord: 'w1' } };
  oldDoc.nodes.b = { id: 'b', kind: 'cloudTile', x: 0, y: 0, w: 10, h: 10, text: 'Changed', image: { src: 'changed-old.svg' }, meta: { dsl: 'changed', iconWord: 'w2' } };
  oldDoc.order = ['a', 'b'];

  const next = {
    keep: { id: 'keep', kind: 'cloudTile', x: 0, y: 0, w: 10, h: 10, text: 'Keep' }, // no image: printer was blind
    changed: { id: 'changed', kind: 'cloudTile', x: 0, y: 0, w: 10, h: 10, text: 'Changed', image: { src: 'changed-new.svg' } }, // has its own fresh image
  };

  const out = carryForwardArtwork(oldDoc, next);
  assert.equal(out.keep.image.src, 'keep.svg', 'carried forward: the rebuild had nothing');
  assert.equal(out.changed.image.src, 'changed-new.svg', 'left alone: the rebuild already has a picture');
});
