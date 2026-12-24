/**
 * The ops that make a Copilot plan presentation-ready: notes and badges, the
 * flow order the animated walkthrough follows, and the page header. These are
 * the same ops the MCP server's apply_op_plan runs.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { validatePlan, applyPlanTo, OP_NAMES } from '../src/ai/ops.ts';
import { mermaidToDoc } from '../src/io/mermaid.ts';

const base = () => mermaidToDoc('flowchart LR\n  U[User] --> API[API Gateway]\n  API --> FN[Orders Lambda]\n  FN --> DB[(DynamoDB)]\n  API --> AUTH[Cognito]').doc;
const run = (doc, ops) => {
  const v = validatePlan(doc, { ops });
  assert.ok(v.ok, JSON.stringify(v.errors));
  return { v, r: applyPlanTo(doc, v.ops) };
};

test('the new ops are part of the shared vocabulary', () => {
  for (const op of ['add_notes', 'set_flow', 'set_document_info']) assert.ok(OP_NAMES.includes(op), op);
});

test('add_notes anchors notes and badges to shapes and connectors, and drops unknown anchors', () => {
  const doc = base();
  const edge = Object.values(doc.edges).find((e) => e.from.node === 'FN').id;
  const { v } = run(doc, [{ op: 'add_notes', args: { notes: [
    { id: 'DB', kind: 'cost', title: 'On-demand capacity', badge: '$40/mo' },
    { id: edge, title: 'Writes are idempotent' },
    { title: 'Region', body: 'eu-west-1, two AZs' },
    { id: 'NOPE', title: 'lost' },
  ] } }]);
  assert.equal(doc.notes.length, 3);
  assert.deepEqual(doc.notes.map((n) => n.anchor.type), ['node', 'edge', 'page']);
  assert.equal(doc.notes[0].badge, '$40/mo');
  assert.ok(v.warnings.some((w) => /NOPE/.test(w.message)), 'the unknown anchor is reported, not silently lost');
});

test('set_flow orders the walkthrough: A->B pairs, node chains, and parallel steps', () => {
  const doc = base();
  run(doc, [{ op: 'set_flow', args: { steps: ['U->API', 'API->FN|API->AUTH', 'DB'] } }]);
  const stageOf = (a, b) => Object.values(doc.edges).find((e) => e.from.node === a && e.to.node === b).style?.flowStage;
  assert.equal(stageOf('U', 'API'), 0);
  assert.equal(stageOf('API', 'FN'), 1);
  assert.equal(stageOf('API', 'AUTH'), 1, 'a "|" step is one stage');
  assert.equal(stageOf('FN', 'DB'), 2, 'a bare node continues from the previous step');
  assert.equal(doc.flow, 'comet');
  assert.equal(doc.flowMode, 'sequential');
});

test('set_document_info sets the header and turns the banner on for a title', () => {
  const doc = base();
  run(doc, [{ op: 'set_document_info', args: { title: 'Checkout', kicker: 'Orders platform', badge: 'Internal' } }]);
  assert.equal(doc.title, 'Checkout');
  assert.equal(doc.kicker, 'Orders platform');
  assert.equal(doc.badge, 'Internal');
  assert.equal(doc.banner, true);
});

test('models spell them their own way', () => {
  const v = validatePlan(base(), { ops: [{ op: "addNote", args: { title: "x" } }, { op: "setTitle", args: { title: "T" } }] });
  assert.ok(v.ok);
  assert.deepEqual(v.ops.map((o) => o.op), ['add_notes', 'set_document_info']);
});
