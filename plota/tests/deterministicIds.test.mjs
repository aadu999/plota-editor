/**
 * Element ids are minted against the document (`src/engine/ids.ts`).
 *
 * Layout and routing break ties by id, so a random id made the same edits lay
 * out differently run to run. Ids are now `${prefix}_${k}`, one past the
 * largest already used, unique in the document. These tests hold both halves:
 * the same edits give the same ids (and so the same layout), and nothing that
 * brings elements in — add, duplicate, paste, merge, import, a generated
 * fragment, undo/redo, a loaded file — ever collides with what is there.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { idMinter, mintId, takenIds, adoptElements } from '../src/engine/ids.ts';
import { uid } from '../src/engine/types.ts';
import { useEditor, emptyDoc } from '../src/engine/store.ts';
import { applyPlanTo } from '../src/ai/ops.ts';
import { layoutFor } from '../src/layout/tidyWhole.ts';
import { mergeDiagramContent } from '../src/io/mergeDiagramContent.ts';
import { buildImport, defaultSpec, adoptImport } from '../src/data/importModel.ts';
import { fragmentFromCompact } from '../src/ai/llm.ts';
import { newNoteId } from '../src/notes/model.ts';
import { nextRuleId, readRules } from '../src/data/rules.ts';

/** A document that already holds n_1..n_5 and e_1..e_4, as a saved file would. */
function seeded() {
  const d = emptyDoc('seeded');
  for (let i = 1; i <= 5; i++) {
    d.nodes[`n_${i}`] = { id: `n_${i}`, kind: 'process', x: i * 160, y: 100, w: 120, h: 60, text: `S${i}`, styleKey: 'process', layer: 'base' };
    d.order.push(`n_${i}`);
  }
  for (let i = 1; i <= 4; i++) {
    d.edges[`e_${i}`] = { id: `e_${i}`, from: { node: `n_${i}` }, to: { node: `n_${i + 1}` }, routing: 'orthogonal', styleKey: 'default', layer: 'base' };
  }
  return d;
}

const allIds = (d) => [...Object.keys(d.nodes), ...Object.keys(d.edges), ...d.layers.map((l) => l.id), ...(d.notes ?? []).map((x) => x.id)];
const assertUnique = (d) => {
  const ids = allIds(d);
  assert.equal(new Set(ids).size, ids.length, `duplicate ids: ${ids.join(',')}`);
};

test('ids are one past the largest in use, skip anything taken, and never repeat', () => {
  const d = seeded();
  assert.equal(mintId(d), 'n_6');
  assert.equal(mintId(d, 'e'), 'e_5');
  assert.equal(uid('n', d), 'n_6', 'uid with a scope is the deterministic minter');
  assert.match(uid('doc'), /^doc_[a-z0-9]+$/, 'without a scope (document ids) it stays random');
  const mint = idMinter(d);
  assert.deepEqual([mint(), mint(), mint('e'), mint('g')], ['n_6', 'n_7', 'e_5', 'g_1']);
  // random-looking ids from older files are simply taken, not counted
  d.nodes.n_k3j2l1x = { ...d.nodes.n_1, id: 'n_k3j2l1x' };
  d.nodes.n_9 = { ...d.nodes.n_1, id: 'n_9' };
  assert.equal(mintId(d), 'n_10');
  // an id taken in another collection (a layer, a note) is still taken
  d.layers.push({ id: 'L_1', name: 'x', visible: true, locked: false });
  d.notes = [{ id: 'note_1', anchor: { type: 'page' }, body: '' }];
  assert.equal(mintId(d, 'L'), 'L_2');
  assert.ok(takenIds(d).has('note_1'));
  assert.equal(newNoteId(d), 'note_2');
  // a minter also sees ids inserted after it was made
  const late = idMinter(d);
  d.edges.e_5 = { ...d.edges.e_1, id: 'e_5' };
  assert.equal(late('e'), 'e_6');
  // reserved ids (a plan's aliases) are never handed out
  assert.equal(idMinter(seeded(), ['n_6'])(), 'n_7');
});

test('the same plan on the same document mints the same ids and lays out identically', () => {
  const run = () => {
    const d = seeded();
    const r = applyPlanTo(d, [
      { op: 'add_node', args: { id: 'cache', kind: 'process', text: 'Cache' } },
      { op: 'connect', args: { from: 'n_3', to: 'cache', label: 'cache' } },
      { op: 'connect', args: { from: 'cache', to: 'n_5' } },
      { op: 'auto_layout', args: {} },
    ], { layout: layoutFor });
    assertUnique(d);
    const geo = Object.keys(d.nodes).sort().map((id) => [id, d.nodes[id].x, d.nodes[id].y, d.nodes[id].w, d.nodes[id].h]);
    const edges = Object.keys(d.edges).sort().map((id) => [id, d.edges[id].from.node, d.edges[id].to.node, d.edges[id].waypoints ?? null]);
    return { r, json: JSON.stringify({ geo, edges }) };
  };
  const a = run();
  const b = run();
  assert.deepEqual(a.r.addedNodes, ['n_6']);
  assert.deepEqual(a.r.addedEdges, ['e_5', 'e_6']);
  assert.equal(a.json, b.json);
});

test('store: add, duplicate, group, layer, undo/redo never collide', () => {
  const st = () => useEditor.getState();
  st().loadDoc(seeded());
  const a = st().addNode('process', { x: 900, y: 300 }, 'new');
  assert.equal(a, 'n_6');
  const e = st().addEdge({ node: 'n_5' }, { node: a });
  assert.equal(e, 'e_5');
  st().select({ nodes: ['n_1', 'n_2'], edges: [] });
  st().duplicateSelection();
  assert.deepEqual(st().sel.nodes, ['n_7', 'n_8']);
  assert.ok(Object.values(st().doc.edges).some((x) => x.from.node === 'n_7' && x.to.node === 'n_8'), 'the copied connector follows the copies');
  assertUnique(st().doc);
  // duplicate twice more (the canvas paste mints through the same minter)
  st().select({ nodes: ['n_1', 'n_2'], edges: [] });
  st().duplicateSelection();
  st().duplicateSelection();
  assertUnique(st().doc);
  assert.equal(Object.keys(st().doc.nodes).length, 12);
  st().select({ nodes: ['n_3', 'n_4'], edges: [] });
  const g = st().groupSelection();
  assert.ok(g);
  const layer = st().addLayer('Second');
  assert.equal(layer, 'L_1');
  assertUnique(st().doc);
  // undo the layer and the group, then add: a fresh id, and redo is cleared
  st().undo(); st().undo();
  const after = st().addNode('process', { x: 100, y: 600 }, 'after undo');
  assert.ok(!(after in seeded().nodes));
  assertUnique(st().doc);
  st().undo(); st().redo();
  assertUnique(st().doc);
});

test('a loaded document keeps its ids and new ones continue after them', () => {
  const d = seeded();
  const saved = JSON.parse(JSON.stringify(d));
  useEditor.getState().loadDoc(saved);
  assert.deepEqual(Object.keys(useEditor.getState().doc.nodes).sort(), Object.keys(d.nodes).sort());
  assert.equal(useEditor.getState().addNode('process', { x: 0, y: 0 }), 'n_6');
});

test('merge into a document that already has n_1..n_5 never collides', () => {
  const target = seeded();
  const source = seeded();
  const added = mergeDiagramContent(target, source, { x: 400, y: 600 });
  assert.equal(added.nodes.length, 5);
  assert.equal(added.edges.length, 4);
  assertUnique(target);
  // and again: the second paste does not reuse the first one's ids
  mergeDiagramContent(target, source, { x: 400, y: 900 });
  assertUnique(target);
  assert.equal(Object.keys(target.nodes).length, 15);
});

test('an import numbers its own shapes, then is renamed into the document', () => {
  const rows = [{ name: 'A' }, { name: 'B' }, { name: 'C' }];
  const built = buildImport(rows, { ...defaultSpec(), mapping: { text: 'name' } });
  assert.deepEqual(built.nodes.map((n) => n.id), ['n_1', 'n_2', 'n_3'], 'deterministic in isolation');
  const d = seeded();
  const adopted = adoptImport(d, built);
  assert.deepEqual(adopted.nodes.map((n) => n.id), ['n_6', 'n_7', 'n_8']);
  for (const n of adopted.nodes) { d.nodes[n.id] = n; d.order.push(n.id); }
  for (const e of adopted.edges) d.edges[e.id] = e;
  assertUnique(d);
  // an edge list keeps its endpoints through the rename
  const list = buildImport([{ a: 'X', b: 'Y' }, { a: 'Y', b: 'Z' }], { ...defaultSpec(), mode: 'edges', edge: { from: 'a', to: 'b' }, mapping: {} });
  const moved = adoptImport(d, list);
  const ids = new Set(moved.nodes.map((n) => n.id));
  for (const e of moved.edges) { assert.ok(ids.has(e.from.node)); assert.ok(ids.has(e.to.node)); assert.ok(!(e.id in d.edges)); }
});

test('a generated fragment is minted in its document, or adopted into it', () => {
  const compact = { nodes: [{ id: 'a', text: 'Start' }, { id: 'b', text: 'End' }], edges: [{ from: 'a', to: 'b' }] };
  const d = seeded();
  const frag = fragmentFromCompact(compact, { scope: d });
  assert.deepEqual(frag.nodes.map((n) => n.id), ['n_6', 'n_7']);
  assert.deepEqual(frag.edges.map((e) => e.id), ['e_5']);
  const loose = fragmentFromCompact(compact);
  assert.deepEqual(loose.nodes.map((n) => n.id), ['n_1', 'n_2']);
  const block = adoptElements(d, loose.nodes, loose.edges);
  assert.deepEqual(block.nodes.map((n) => n.id), ['n_6', 'n_7']);
  assert.equal(block.edges[0].from.node, 'n_6');
  assert.equal(block.edges[0].to.node, 'n_7');
});

test('format rule ids are deterministic and unique in the rule list', () => {
  assert.equal(nextRuleId([]), 'r_1');
  assert.equal(nextRuleId([{ id: 'r_1' }, { id: 'r_x9' }]), 'r_2');
  const rules = readRules({ meta: { formatRules: [{ prop: 'a', style: {} }, { id: 'r_1', prop: 'b', style: {} }] } });
  assert.deepEqual(rules.map((r) => r.id), ['r_2', 'r_1']);
});
