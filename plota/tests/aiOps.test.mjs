import assert from 'node:assert/strict';
import test from 'node:test';
import {
  validatePlan, applyPlan, applyPlanTo, planDiff, summarizePlan, freeSpot, issueLines, OP_NAMES,
} from '../src/ai/ops.ts';
import { messyDoc, tidyDoc } from '../src/ai/fixtures.ts';

/** deterministic ids so assertions can name them */
const ids = () => {
  let n = 0, e = 0;
  return (p) => (p === 'e' ? `E${++e}` : `N${++n}`);
};

test('the op vocabulary matches the MCP apply_batch names', () => {
  for (const name of ['add_node', 'update_node', 'delete_nodes', 'morph_node', 'connect',
    'update_edge', 'delete_edges', 'set_parent', 'group_nodes', 'align_nodes',
    'distribute_nodes', 'style_nodes', 'style_edges', 'auto_layout']) {
    assert.ok(OP_NAMES.includes(name), `${name} missing from OP_NAMES`);
  }
});

test('validatePlan accepts a well-formed plan and normalises it', () => {
  const doc = tidyDoc();
  const res = validatePlan(doc, {
    ops: [
      { op: 'add_node', args: { id: 'x1', kind: 'decision', text: 'Valid?' } },
      { op: 'connect', args: { from: 'b', to: 'x1', label: 'check' } },
      { op: 'update_node', args: { id: 'a', text: 'Begin' } },
    ],
  });
  assert.equal(res.ok, true);
  assert.equal(res.ops.length, 3);
  assert.equal(res.ops[0].args.kind, 'decision');
  assert.equal(res.ops[1].args.from, 'b');
});

test('validatePlan rejects unknown ops and unknown ids, with actionable messages', () => {
  const doc = tidyDoc();
  const res = validatePlan(doc, [
    { op: 'teleport_node', args: { id: 'a' } },
    { op: 'connect', args: { from: 'a', to: 'nope' } },
    { op: 'add_node', args: { kind: 'wormhole', text: 'x' } },
    { op: 'update_node', args: { id: 'a' } },
  ]);
  assert.equal(res.ok, false);
  const lines = issueLines(res.errors).join('\n');
  // Still errors: a name nothing maps to, and an id that exists nowhere.
  assert.match(lines, /unknown op "teleport_node"/);
  assert.match(lines, /unknown node id "nope"/);
  // No longer errors — measured against tests/planCorpus.mjs, an unmappable
  // shape word and an empty update were each killing whole valid plans. They
  // are warnings now, and the op survives (or is skipped) on its own.
  assert.doesNotMatch(lines, /wormhole/);
  assert.doesNotMatch(lines, /nothing to change/);
  const warn = issueLines(res.warnings).join('\n');
  assert.match(warn, /no shape called "wormhole"/);
  assert.match(warn, /nothing to change/);
});

test('validatePlan rejects a plan that is not an array and an empty plan', () => {
  const doc = tidyDoc();
  assert.equal(validatePlan(doc, { nodes: [] }).ok, false);
  assert.equal(validatePlan(doc, []).ok, false);
  assert.equal(validatePlan(doc, 'add a node').ok, false);
});

test('forward-declared ids resolve, and a redeclared existing id is an error', () => {
  const doc = tidyDoc();
  const good = validatePlan(doc, [
    { op: 'add_node', args: { id: 'fresh', kind: 'process', text: 'New' } },
    { op: 'connect', args: { from: 'c', to: 'fresh' } },
  ]);
  assert.equal(good.ok, true);

  const bad = validatePlan(doc, [{ op: 'add_node', args: { id: 'a', kind: 'process', text: 'Clash' } }]);
  assert.equal(bad.ok, false);
  assert.match(issueLines(bad.errors)[0], /already exists/);
});

test('unknown style keys are warnings, not errors, and are dropped', () => {
  const doc = tidyDoc();
  const res = validatePlan(doc, [{ op: 'style_nodes', args: { ids: ['a'], styleKey: 'neon' } }]);
  assert.equal(res.ok, false);            // nothing left to do once the key is dropped
  const withGood = validatePlan(doc, [{ op: 'style_nodes', args: { ids: ['a'], styleKey: 'process' } }]);
  assert.equal(withGood.ok, true);
});

test('applyPlan creates nodes and edges, mapping plan-local aliases to real ids', () => {
  const doc = tidyDoc();
  const plan = validatePlan(doc, [
    { op: 'add_node', args: { id: 'q', kind: 'decision', text: 'Valid?', x: 400, y: 220 } },
    { op: 'connect', args: { from: 'b', to: 'q', label: 'then' } },
  ]);
  assert.equal(plan.ok, true);
  const { doc: after, result } = applyPlan(doc, plan.ops, { newId: ids() });
  assert.deepEqual(result.addedNodes, ['N1']);
  assert.equal(result.idMap.q, 'N1');
  assert.equal(after.nodes.N1.text, 'Valid?');
  assert.equal(after.edges.E1.from.node, 'b');
  assert.equal(after.edges.E1.to.node, 'N1');
  assert.equal(after.edges.E1.label, 'then');
  // the source document is untouched
  assert.equal(Object.keys(doc.nodes).length, 3);
});

test('delete_nodes also removes the connectors that touched the node', () => {
  const doc = tidyDoc();
  const plan = validatePlan(doc, [{ op: 'delete_nodes', args: { ids: ['b'] } }]);
  const { doc: after, result } = applyPlan(doc, plan.ops);
  assert.equal(after.nodes.b, undefined);
  assert.deepEqual(Object.keys(after.edges), []);
  assert.deepEqual(result.removedEdges.sort(), ['e1', 'e2']);
  assert.ok(!after.order.includes('b'));
});

test('group_nodes wraps a bounding box and re-parents the children', () => {
  const doc = tidyDoc();
  const plan = validatePlan(doc, [{ op: 'group_nodes', args: { ids: ['a', 'b'], text: 'Intake', padding: 20 } }]);
  const { doc: after, result } = applyPlan(doc, plan.ops, { newId: ids() });
  const g = after.nodes.N1;
  assert.equal(g.kind, 'group');
  assert.equal(after.nodes.a.parent, 'N1');
  assert.equal(after.nodes.b.parent, 'N1');
  assert.ok(g.x <= 80 && g.y <= 80, 'group box wraps its children');
  assert.ok(g.w >= 220 && g.h >= 200);
  assert.ok(result.log.some((l) => /group 2 shape/.test(l)));
});

test('set_parent refuses to build a cycle', () => {
  const doc = tidyDoc();
  doc.nodes.b.parent = 'a';
  const plan = validatePlan(doc, [{ op: 'set_parent', args: { ids: ['a'], parent: 'b' } }]);
  const { doc: after } = applyPlan(doc, plan.ops);
  assert.equal(after.nodes.a.parent, undefined, 'a must not become a child of its own child');
});

test('align_nodes and distribute_nodes move only what they should', () => {
  const doc = tidyDoc();
  doc.nodes.b.x = 140;
  const aligned = applyPlan(doc, validatePlan(doc, [{ op: 'align_nodes', args: { ids: ['a', 'b', 'c'], mode: 'left' } }]).ops).doc;
  assert.equal(aligned.nodes.b.x, 100);

  doc.nodes.a.y = 0; doc.nodes.b.y = 30; doc.nodes.c.y = 300;
  const spread = applyPlan(doc, validatePlan(doc, [{ op: 'distribute_nodes', args: { ids: ['a', 'b', 'c'], axis: 'y' } }]).ops).doc;
  const centre = (n) => n.y + n.h / 2;
  const gap1 = centre(spread.nodes.b) - centre(spread.nodes.a);
  const gap2 = centre(spread.nodes.c) - centre(spread.nodes.b);
  assert.ok(Math.abs(gap1 - gap2) <= 1, `even centres, got ${gap1} vs ${gap2}`);
});

test('auto_layout uses the injected layout provider and skips locked nodes', () => {
  const doc = tidyDoc();
  doc.nodes.c.locked = true;
  const layout = () => new Map([['a', { x: 10, y: 10 }], ['c', { x: 999, y: 999 }]]);
  const { doc: after, result } = applyPlan(doc, [{ op: 'auto_layout', args: {} }], { layout });
  assert.deepEqual([after.nodes.a.x, after.nodes.a.y], [10, 10]);
  assert.equal(after.nodes.c.x, 100, 'a locked node never moves');
  assert.match(result.log[0], /1 shape\(s\) moved/);
});

test('auto_layout without a provider is a no-op that says so', () => {
  const doc = tidyDoc();
  const { result } = applyPlan(doc, [{ op: 'auto_layout', args: {} }]);
  assert.match(result.log[0], /skipped/);
});

test('planDiff reports additions, removals, moves and relabels', () => {
  const before = tidyDoc();
  const plan = validatePlan(before, [
    { op: 'add_node', args: { id: 'n', kind: 'process', text: 'Extra', x: 500, y: 500 } },
    { op: 'update_node', args: { id: 'a', text: 'Kick off' } },
    { op: 'update_node', args: { id: 'b', x: 300 } },
    { op: 'delete_nodes', args: { ids: ['c'] } },
  ]);
  const { doc: after } = applyPlan(before, plan.ops, { newId: ids() });
  const d = planDiff(before, after);
  assert.deepEqual(d.added.map((n) => n.id), ['N1']);
  assert.deepEqual(d.removed.map((n) => n.id), ['c']);
  assert.deepEqual(d.moved.map((m) => m.after.id), ['b']);
  assert.deepEqual(d.relabelled.map((m) => m.after.id), ['a']);
  assert.equal(d.removedEdges.length, 1);
});

test('summarizePlan renders one readable line per op', () => {
  const doc = tidyDoc();
  const lines = summarizePlan(doc, validatePlan(doc, [
    { op: 'add_node', args: { kind: 'decision', text: 'Valid?' } },
    { op: 'morph_node', args: { id: 'b', kind: 'gate' } },
    { op: 'auto_layout', args: {} },
  ]).ops);
  assert.equal(lines.length, 3);
  assert.match(lines[0], /Add decision “Valid\?”/);
  assert.match(lines[1], /“Do the thing”.*gate/);
  assert.match(lines[2], /Tidy/);
});

test('freeSpot never lands on an existing shape', () => {
  const doc = messyDoc();
  const spot = freeSpot(doc, 200, 64);
  for (const n of Object.values(doc.nodes)) {
    const hit = spot.x < n.x + n.w && spot.x + 200 > n.x && spot.y < n.y + n.h && spot.y + 64 > n.y;
    assert.ok(!hit, `overlaps ${n.id}`);
  }
});

test('applyPlanTo mutates in place, so it can run inside one immer draft', () => {
  const doc = tidyDoc();
  const res = applyPlanTo(doc, validatePlan(doc, [{ op: 'update_node', args: { id: 'a', text: 'Go' } }]).ops);
  assert.equal(doc.nodes.a.text, 'Go');
  assert.deepEqual(res.changedNodes, ['a']);
});

// ═══════════════════════════════════════ update_node can swap the picture
/**
 * The programmatic half of "there is no option to replace an icon".
 *
 * `add_node` has always taken an `icon` word; `update_node` silently dropped
 * it, so an agent asked to correct one icon had only delete-and-re-add — which
 * takes the node's connectors, position, size and group with it. Same defect
 * as the one reported in the UI, one layer down.
 */
const iconDoc = () => ({
  nodes: { n1: { id: 'n1', kind: 'process', x: 40, y: 50, w: 200, h: 90, text: 'Worker', parent: 'g1', styleKey: 'figProcess', layer: 'base' } },
  edges: { e1: { id: 'e1', from: { node: 'n1' }, to: { node: 'n1' } } },
  order: ['n1'],
  width: 1400, height: 900,
});

test('update_node accepts an icon word and turns it into the picture', () => {
  const doc = iconDoc();
  const res = validatePlan(doc, { ops: [{ op: 'update_node', args: { id: 'n1', icon: 'aws-lambda' } }] });
  assert.equal(res.ok, true, 'an icon alone is a real change, not an empty update');
  assert.equal(res.ops.length, 1);
  assert.equal(res.ops[0].args.icon, 'aws-lambda');
  assert.deepEqual(res.warnings.filter((w) => /no icon matches/.test(w.message)), []);

  applyPlanTo(doc, res.ops);
  assert.ok(doc.nodes.n1.image?.src, 'the node now carries a picture');
  assert.equal(doc.nodes.n1.icon, undefined, 'and not a stray `icon` field on the node');
});

test('a swap keeps everything else the node has', () => {
  const doc = iconDoc();
  const res = validatePlan(doc, { ops: [{ op: 'update_node', args: { id: 'n1', icon: 'aws-lambda' } }] });
  applyPlanTo(doc, res.ops);
  const n = doc.nodes.n1;
  assert.deepEqual(
    { x: n.x, y: n.y, w: n.w, h: n.h, text: n.text, parent: n.parent, styleKey: n.styleKey },
    { x: 40, y: 50, w: 200, h: 90, text: 'Worker', parent: 'g1', styleKey: 'figProcess' },
    'that is the whole point of a replace — delete-and-re-add loses every one of these',
  );
  assert.ok(doc.edges.e1, 'and the connector survives');
});

test('an icon word nothing matches warns and leaves the existing picture alone', () => {
  const doc = iconDoc();
  const had = { src: 'asset:old', fit: 'contain', alt: 'Amazon S3' };
  doc.nodes.n1.image = { ...had };
  const res = validatePlan(doc, {
    ops: [{ op: 'update_node', args: { id: 'n1', text: 'Worker', icon: 'not-a-real-service-mark' } }],
  });
  assert.ok(res.warnings.some((w) => /no icon matches/.test(w.message)), 'the caller is told');
  assert.equal(res.ops.length, 1, 'and the rest of the update still runs');
  assert.equal(res.ops[0].args.icon, undefined);

  applyPlanTo(doc, res.ops);
  assert.deepEqual(doc.nodes.n1.image, had, 'a word we could not resolve must not blank the picture');
});

test('update_node sets, styles, and clears badge and badgeStyle', () => {
  const doc = iconDoc();
  const setRes = validatePlan(doc, {
    ops: [{
      op: 'update_node',
      args: {
        id: 'n1',
        badge: 'NEW',
        badgeStyle: { color: '#ef4444', textColor: '#ffffff', position: 'top-right', shape: 'pill', scale: 2.5 },
      },
    }],
  });
  assert.equal(setRes.ok, true);
  assert.equal(setRes.ops[0].args.badge, 'NEW');
  assert.deepEqual(setRes.ops[0].args.badgeStyle, {
    color: '#ef4444', textColor: '#ffffff', position: 'top-right', shape: 'pill', scale: 1.6,
  });

  applyPlanTo(doc, setRes.ops);
  assert.equal(doc.nodes.n1.badge, 'NEW');
  assert.deepEqual(doc.nodes.n1.badgeStyle, {
    color: '#ef4444', textColor: '#ffffff', position: 'top-right', shape: 'pill', scale: 1.6,
  });

  const clearRes = validatePlan(doc, {
    ops: [{ op: 'update_node', args: { id: 'n1', badge: null } }],
  });
  assert.equal(clearRes.ok, true);
  assert.equal(clearRes.ops[0].args.badge, null);

  applyPlanTo(doc, clearRes.ops);
  assert.equal(doc.nodes.n1.badge, undefined);
  assert.equal(doc.nodes.n1.badgeStyle, undefined);
});
