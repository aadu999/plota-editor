// COMPOSITE-STATE: a composite state named in a transition after its block
// (`Active --> Archived` after `state Active { … }`) was drawn as a plain
// state box laid over its own children — review 73.8 (3 connectors through
// a shape, 2 labels on a shape, an overlap). It is a frame, as when every
// mention comes before the block.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FIXTURES, checkDoc } from './conformanceFixtures.mjs';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { reviewSummary } from '../src/layout/reviewSummary.ts';

const read = (src) => {
  const r = mermaidToDoc(src);
  assert.ok(r.ok, r.error);
  return r;
};

test('a composite state mentioned after its block is a frame holding its states', () => {
  const { doc } = read(FIXTURES.stateComposite.src);
  const active = Object.values(doc.nodes).filter((n) => n.text === 'Active');
  assert.deepEqual(active.map((n) => n.kind), ['group'], 'one Active, a frame');
  const kids = Object.values(doc.nodes).filter((n) => n.parent === active[0].id).map((n) => n.text || n.kind).sort();
  assert.deepEqual(kids, ['Editing', 'Saving', 'start']);
  assert.ok(Object.values(doc.edges).some((e) => e.from.node === active[0].id && doc.nodes[e.to.node]?.text === 'Archived'), 'the frame leads to Archived');
});

test('the composite state reviews clean of through-shape, label-on-shape and overlap defects', () => {
  const s = reviewSummary(read(FIXTURES.stateComposite.src).doc);
  const keys = s.top.map((t) => t.key);
  for (const k of ['D9_through_shape', 'label_on_shape', 'overlap']) assert.ok(!keys.includes(k), `${k} in ${keys}`);
  assert.ok(s.score < 10, `score ${s.score}`);
});

test('the conformance check names a shape inside a shape that is not a frame', () => {
  const { doc } = read(FIXTURES.stateComposite.src);
  const fx = { ...FIXTURES.stateComposite, nodes: Object.keys(doc.nodes).length };
  const box = Object.values(doc.nodes).find((n) => n.text === 'Editing');
  const kid = Object.values(doc.nodes).find((n) => n.text === 'Saving');
  kid.parent = box.id;
  assert.ok(checkDoc(doc, fx).some((f) => /inside .*Editing.* not a frame/.test(f)), checkDoc(doc, fx).join('; '));
});

test('state notes are drawn beside their state, not skipped', () => {
  const { doc, warnings } = read(`stateDiagram-v2
  [*] --> Idle
  Idle --> Busy : job
  note right of Idle : waits for work
  note left of Busy
    runs one job
    at a time
  end note
  Busy --> [*]`);
  assert.deepEqual(warnings, []);
  const notes = Object.values(doc.nodes).filter((n) => n.kind === 'note');
  assert.deepEqual(notes.map((n) => n.text).sort(), ['runs one job\nat a time', 'waits for work']);
  const idle = Object.values(doc.nodes).find((n) => n.text === 'Idle');
  const n1 = notes.find((n) => n.text === 'waits for work');
  assert.ok(Object.values(doc.edges).some((e) => (e.from.node === n1.id && e.to.node === idle.id) || (e.to.node === n1.id && e.from.node === idle.id)), 'tied to its state');
});
