/**
 * SEQ-QUALITY-2: `diagram_from_text` reads sequence prose.
 *
 * Reported 2026-10-22: "the user logs in to the API, the API queries the DB,
 * the DB returns the row, the API returns a token" classified as nothing (the
 * MCP drew a four-box flowchart) though every clause says who talks to whom.
 * It now classifies as a sequence and builds one: participants in
 * first-mention order, one message per clause, replies dashed and sent back to
 * the caller, each message on its own row, rows increasing. Architecture, flow
 * and data-model prose keep their readings.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { applyPlanTo, validatePlan } from '../src/ai/ops.ts';
import { builderPlan, classifyInstruction } from '../src/ai/builders.ts';
import { readSequenceProse } from '../src/ai/seqProse.ts';
import { emptyDoc } from '../src/engine/store.ts';

const PROSE = 'the user logs in to the API, the API queries the DB, the DB returns the row, the API returns a token';

/** The built drawing read back: actors left to right, messages top to bottom. */
function drawn(doc) {
  const nodes = Object.values(doc.nodes);
  const lifelines = nodes.filter((n) => n.kind === 'lifeline');
  const heads = nodes.filter((n) => n.kind !== 'lifeline' && lifelines.some((l) => Math.abs(l.x + l.w / 2 - (n.x + n.w / 2)) < 3 && l.y >= n.y));
  const nameAt = (x) => {
    const h = heads.find((n) => Math.abs(n.x + n.w / 2 - x) < 6);
    return h?.text;
  };
  const xOf = (e, end) => {
    const p = e.waypoints?.length ? (end === 'from' ? e.waypoints[0] : e.waypoints.at(-1)) : e[end].point;
    if (p) return p.x;
    const l = doc.nodes[e[end].node];
    return l.x + l.w / 2;
  };
  const msgs = Object.values(doc.edges).map((e) => ({
    from: nameAt(xOf(e, 'from')), to: nameAt(xOf(e, 'to')), y: e.waypoints?.[0]?.y ?? e.from.point?.y,
    label: e.label, dashed: e.styleKey === 'return' || e.style?.strokeStyle === 'dashed',
  })).sort((a, b) => a.y - b.y);
  return { actors: heads.sort((a, b) => a.x - b.x).map((n) => n.text), msgs };
}

test('sequence prose classifies as a sequence', () => {
  const c = classifyInstruction(PROSE);
  assert.ok(c, 'classified');
  assert.equal(c.mode, 'sequence');
});

test('the reader: participants in first-mention order, one message per clause, replies back to the caller', () => {
  const r = readSequenceProse(PROSE);
  assert.deepEqual(r.participants, ['User', 'API', 'DB']);
  assert.deepEqual(r.messages.map((m) => [m.from, m.to, m.reply]), [
    ['User', 'API', false], ['API', 'DB', false], ['DB', 'API', true], ['API', 'User', true],
  ]);
});

test('the built sequence diagram: actors in order, a row per message, replies dashed', () => {
  const plan = builderPlan(emptyDoc(), PROSE);
  assert.ok(plan);
  assert.equal(plan.mode, 'sequence');
  const doc = emptyDoc();
  const v = validatePlan(doc, plan.ops);
  assert.ok(v.ok);
  applyPlanTo(doc, v.ops);
  const d = drawn(doc);
  assert.deepEqual(d.actors, ['User', 'API', 'DB']);
  assert.deepEqual(d.msgs.map((m) => [m.from, m.to, m.dashed]), [
    ['User', 'API', false], ['API', 'DB', false], ['DB', 'API', true], ['API', 'User', true],
  ]);
  const ys = d.msgs.map((m) => m.y);
  assert.equal(new Set(ys).size, 4, 'every message on its own row');
});

test('architecture, flow and data-model prose keep their readings', () => {
  assert.equal(classifyInstruction('Users call API Gateway, which invokes Lambda, which reads DynamoDB and writes files to S3').mode, 'cloud');
  assert.equal(classifyInstruction('AWS Serverless web site with user login').mode, 'cloud');
  assert.equal(classifyInstruction('Users call API Gateway, which invokes Lambda, which reads DynamoDB and writes files to S3. Cognito authenticates users.').mode, 'cloud');
  assert.equal(classifyInstruction('Receive the order. If payment fails, notify the customer. Otherwise ship the order.').mode, 'flowchart');
  assert.equal(classifyInstruction('the onboarding process step by step with an approval decision').mode, 'flowchart');
  assert.equal(classifyInstruction('users have many orders and orders belong to a customer').mode, 'erd');
  assert.equal(readSequenceProse('Receive the order. Validate the payment. Ship it.'), null);
  assert.equal(readSequenceProse('users have many orders and orders belong to a customer'), null);
  assert.equal(readSequenceProse('A -> B -> C'), null);
});
