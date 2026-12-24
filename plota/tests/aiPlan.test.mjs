/**
 * The copilot pipeline, exercised end to end against RECORDED model responses.
 * No model runs here (WebLLM needs WebGPU and a 1.5 GB download); the chat
 * boundary is injected, which is exactly how the app wires it too.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { planEdit, deterministicPlan, extractJson, docDigest, laneOps, modelCritique, fullCritique } from '../src/ai/copilot.ts';
import { applyPlan, validatePlan } from '../src/ai/ops.ts';
import { messyDoc, tidyDoc } from '../src/ai/fixtures.ts';

/** A chat function that replays recorded strings, one per call. */
const recorded = (...replies) => {
  const calls = [];
  const fn = async (system, user) => {
    calls.push({ system, user });
    const next = replies[Math.min(calls.length - 1, replies.length - 1)];
    return typeof next === 'string' ? { ok: true, text: next } : next;
  };
  fn.calls = calls;
  return fn;
};

// ── recordings ────────────────────────────────────────────────
const GOOD = `Sure! Here you go:
\`\`\`json
{"note":"Added a retry loop after the certificate check.",
 "ops":[
  {"op":"add_node","args":{"id":"retry","kind":"process","text":"Retry the check","x":700,"y":440}},
  {"op":"connect","args":{"from":"n_d","to":"retry","label":"No","styleKey":"fail"}},
  {"op":"connect","args":{"from":"retry","to":"n_validate","label":"Retry","styleKey":"retry"}}
 ]}
\`\`\``;

const BAD_THEN_GOOD_1 = '{"ops":[{"op":"add_edge","args":{"from":"n_start","to":"ghost_node"}}]}';
const BAD_THEN_GOOD_2 = '{"ops":[{"op":"connect","args":{"from":"n_start","to":"n_orphan","label":"Fallback"}}]}';

const TRUNCATED = '{"ops":[{"op":"add_node","args":{"id":"x","kind":"process","text":"Half a nod';

test('a clean model reply is parsed, validated and returned as ops', async () => {
  const doc = messyDoc();
  const chat = recorded(GOOD);
  const out = await planEdit({ doc, instruction: 'add a retry loop after the certificate check', chat });
  assert.equal(out.source, 'model');
  assert.equal(out.ops.length, 3);
  assert.equal(chat.calls.length, 1);
  assert.ok(out.notes.some((n) => /retry loop/i.test(n)));

  const { doc: after, result } = applyPlan(doc, out.ops);
  assert.equal(result.addedNodes.length, 1);
  const retry = after.nodes[result.addedNodes[0]];
  assert.equal(retry.text, 'Retry the check');
  const outs = Object.values(after.edges).filter((e) => e.from.node === 'n_d');
  assert.ok(outs.some((e) => e.label === 'No' && e.to.node === retry.id));
});

test('the prompt carries the document digest and the selection', async () => {
  const doc = messyDoc();
  const chat = recorded(GOOD);
  await planEdit({ doc, instruction: 'do something', selection: ['n_d'], chat });
  const { system, user } = chat.calls[0];
  assert.match(system, /Reply with ONLY a JSON object/);
  assert.match(system, /add_node|connect/);
  assert.match(user, /n_d \[decision\] Certificate valid\?/);
  assert.match(user, /<-- SELECTED/);
  assert.match(user, /Request: do something/);
});

test('a schema failure is fed back and the retry is accepted', async () => {
  const doc = messyDoc();
  const chat = recorded(BAD_THEN_GOOD_1, BAD_THEN_GOOD_2);
  const out = await planEdit({ doc, instruction: 'connect the leftovers', chat });
  assert.equal(out.source, 'model');
  assert.equal(chat.calls.length, 2, 'exactly one retry');
  assert.equal(out.attempts.length, 1);
  // "add_edge" is read as "connect" now; what still fails is the id it named,
  // which exists in neither the document nor the plan.
  assert.match(out.attempts[0].errors.join('\n'), /unknown node id "ghost_node"/);
  assert.match(chat.calls[1].user, /failed validation/);
  assert.match(chat.calls[1].user, /unknown node id "ghost_node"/);
  assert.equal(out.ops[0].op, 'connect');
});

test('a model that keeps failing falls back to the rule planner, and says so', async () => {
  const doc = messyDoc();
  const chat = recorded(BAD_THEN_GOOD_1);      // always the same bad reply
  const out = await planEdit({ doc, instruction: 'tidy the layout', chat, retries: 2 });
  assert.equal(chat.calls.length, 3);
  assert.equal(out.source, 'deterministic');
  assert.equal(out.ops[0].op, 'auto_layout');
  assert.ok(out.notes.some((n) => /failed validation/.test(n)));
});

test('a model error (not loaded / no WebGPU) degrades without a retry storm', async () => {
  const doc = messyDoc();
  const chat = recorded({ ok: false, code: 'not-loaded', message: 'The local model is not loaded.' });
  const out = await planEdit({ doc, instruction: 'make labels consistent', chat });
  assert.equal(chat.calls.length, 1);
  assert.equal(out.source, 'deterministic');
  assert.ok(out.notes.some((n) => /not-loaded/.test(n)));
  assert.ok(out.ops.length > 0);
});

test('with no chat function at all the planner is honest about it', async () => {
  const doc = messyDoc();
  const out = await planEdit({ doc, instruction: 'tidy the layout' });
  assert.equal(out.source, 'deterministic');
  assert.ok(out.notes[0].includes('No local model is loaded'));
});

test('an instruction nothing understands returns an honest, actionable error', async () => {
  const out = await planEdit({ doc: tidyDoc(), instruction: 'summon a unicorn' });
  assert.equal(out.source, 'none');
  assert.deepEqual(out.ops, []);
  // The message names the situation and then names things that will work —
  // both the deterministic builders and the edit verbs.
  assert.match(out.error, /No language model is connected/);
  assert.match(out.error, /describe a diagram/s);
  assert.match(out.error, /tidy the layout/s);
});

test('an empty instruction is refused', async () => {
  const out = await planEdit({ doc: tidyDoc(), instruction: '   ' });
  assert.equal(out.source, 'none');
  assert.match(out.error, /Describe the change/);
});

test('extractJson survives fences, prose, smart quotes and truncation', () => {
  assert.deepEqual(extractJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(extractJson('Here: {"a":[1,2,],}  trailing prose'), { a: [1, 2] });
  assert.deepEqual(extractJson('{“a”:1}'), { a: 1 });
  const t = extractJson(TRUNCATED);
  assert.ok(t && Array.isArray(t.ops), 'a truncated object is closed and parsed');
  assert.equal(extractJson('no json here'), undefined);
});

// ── the deterministic router ──────────────────────────────────
test('the rule planner covers the instructions the product promises', () => {
  const doc = messyDoc();
  const sel = ['n_validate', 'n_verify', 'n_check'];

  assert.equal(deterministicPlan(doc, 'tidy the layout').ops[0].op, 'auto_layout');
  assert.equal(deterministicPlan(doc, 'align these left', sel).ops[0].args.mode, 'left');
  assert.equal(deterministicPlan(doc, 'space them evenly', sel).ops[0].op, 'distribute_nodes');
  assert.ok(deterministicPlan(doc, 'make the labels consistent').ops.length > 1);
  assert.equal(deterministicPlan(doc, 'group these', sel).ops[0].op, 'group_nodes');
  assert.equal(deterministicPlan(doc, 'delete these', ['n_orphan']).ops[0].op, 'delete_nodes');
  assert.equal(deterministicPlan(doc, 'make this a decision', ['n_q']).ops[0].op, 'morph_node');

  const connect = deterministicPlan(doc, 'connect Legacy retry path to Released');
  assert.equal(connect.ops[0].op, 'connect');
  assert.equal(connect.ops[0].args.from, 'n_orphan');
  assert.equal(connect.ops[0].args.to, 'n_end');
});

test('“add a retry loop after X” builds the loop back to the previous step', () => {
  const doc = messyDoc();
  const plan = deterministicPlan(doc, 'add a retry loop after the certificate valid check');
  const ops = plan.ops.map((o) => o.op);
  assert.deepEqual(ops, ['add_node', 'connect', 'connect']);
  const check = validatePlan(doc, plan.ops);
  assert.equal(check.ok, true);
  const { doc: after, result } = applyPlan(doc, check.ops);
  const retry = after.nodes[result.addedNodes[0]];
  assert.equal(retry.text, 'Retry');
  assert.ok(Object.values(after.edges).some((e) => e.from.node === retry.id), 'the loop closes');
});

test('“split this into two swimlanes” produces two lane containers', () => {
  const doc = messyDoc();
  const plan = deterministicPlan(doc, 'split this into two swimlanes');
  assert.equal(plan.ops.length, 2);
  assert.ok(plan.ops.every((o) => o.op === 'group_nodes' && o.args.kind === 'lane'));
  const check = validatePlan(doc, plan.ops);
  assert.equal(check.ok, true);
  const { doc: after, result } = applyPlan(doc, check.ops);
  const lanes = result.addedNodes.map((id) => after.nodes[id]);
  assert.deepEqual(lanes.map((l) => l.kind), ['lane', 'lane']);
  const parented = Object.values(after.nodes).filter((n) => n.parent);
  assert.equal(parented.length, Object.keys(doc.nodes).length);
  // the split is by position: everything in lane 1 starts left of lane 2
  assert.ok(lanes[0].x < lanes[1].x);
});

test('laneOps refuses when there are fewer shapes than lanes', () => {
  assert.deepEqual(laneOps(tidyDoc(), ['a'], 2), []);
});

test('a pasted multi-line outline is routed to the outline parser', () => {
  const plan = deterministicPlan(tidyDoc(), '1. Take the order\n2. Is it in stock?\n   - Yes: Pack it\n   - No: Backorder');
  assert.equal(plan.intent, 'outline');
  assert.ok(plan.ops.filter((o) => o.op === 'add_node').length >= 5);
  assert.ok(plan.notes[0].includes('Built'));
});

test('“improve this diagram” collapses the rule-based fixes into one plan', () => {
  const doc = messyDoc();
  const plan = deterministicPlan(doc, 'improve this diagram');
  assert.ok(plan.ops.length >= 8, `expected a fat plan, got ${plan.ops.length}`);
  const check = validatePlan(doc, plan.ops);
  assert.equal(check.ok, true, JSON.stringify(check.errors ?? []));
  const { doc: after } = applyPlan(doc, check.ops);
  assert.equal(after.edges.e_dangle, undefined, 'the dangling connector went');
  assert.equal(after.nodes.n_q.kind, 'decision', 'the question became a decision');
});

test('docDigest is compact and mentions every node once', () => {
  const doc = messyDoc();
  const digest = docDigest(doc);
  for (const id of Object.keys(doc.nodes)) {
    assert.equal(digest.split(id).length - 1 >= 1, true, `${id} missing from the digest`);
  }
  assert.ok(digest.length < 4000);
});

// ── the model's half of the critique ──────────────────────────
test('model critique findings are validated before they become applicable', async () => {
  const doc = messyDoc();
  const chat = recorded(JSON.stringify({
    findings: [
      { node: 'n_validate', issue: 'vague', suggest: 'Validate device certificate' },
      { node: 'not_a_node', issue: 'should be dropped', suggest: 'nope' },
      { node: 'n_log', issue: 'fine as is' },
    ],
  }));
  const { findings } = await modelCritique(doc, chat);
  assert.equal(findings.length, 2, 'the unknown id is dropped');
  assert.equal(findings[0].ops[0].args.text, 'Validate device certificate');
  assert.equal(findings[0].fromModel, true);
  assert.deepEqual(findings[1].ops, [], 'a finding with no suggestion has no fix');
});

test('modelCritique reports a bad reply instead of throwing', async () => {
  const { findings, error } = await modelCritique(messyDoc(), recorded('I think the diagram is nice.'));
  assert.deepEqual(findings, []);
  assert.match(error, /did not return a JSON findings array/);
});

test('fullCritique without a model returns the rule findings and says why', async () => {
  const { findings, notes } = await fullCritique(messyDoc());
  assert.ok(findings.length > 5);
  assert.ok(findings.every((f) => !f.fromModel));
  assert.match(notes.join(' '), /Rule-based checks only/);
});

test('fullCritique with a model merges both halves', async () => {
  const chat = recorded(JSON.stringify({ findings: [{ node: 'n_log', issue: 'too terse', suggest: 'Write the audit log entry' }] }));
  const { findings } = await fullCritique(messyDoc(), { chat });
  assert.ok(findings.some((f) => f.fromModel));
  assert.ok(findings.some((f) => !f.fromModel));
});

test('deterministicPlan handles standalone badge and quick layout requests', () => {
  const doc = messyDoc();
  const addBadge = deterministicPlan(doc, 'add badge NEW to Validate');
  assert.equal(addBadge?.intent, 'badge-set');
  assert.deepEqual(addBadge?.ops, [{ op: 'update_node', args: { id: 'n_validate', badge: 'NEW' } }]);

  doc.nodes.n_validate.badge = 'NEW';
  doc.nodes.n_log.badge = 'P1';

  const removeBadge = deterministicPlan(doc, 'remove badge from Validate');
  assert.equal(removeBadge?.intent, 'badge-remove');
  assert.deepEqual(removeBadge?.ops, [{ op: 'update_node', args: { id: 'n_validate', badge: null } }]);

  const clearAll = deterministicPlan(doc, 'clear all badges');
  assert.equal(clearAll?.intent, 'badge-clear-all');
  assert.equal(clearAll?.ops.length, 2);
  assert.ok(clearAll?.ops.every((o) => o.op === 'update_node' && o.args.badge === null));

  const horiz = deterministicPlan(doc, 'layout horizontal');
  assert.equal(horiz?.intent, 'layout');
  assert.deepEqual(horiz?.ops, [{ op: 'auto_layout', args: { direction: 'right' } }]);

  const vert = deterministicPlan(doc, 'layout vertical');
  assert.equal(vert?.intent, 'layout');
  assert.deepEqual(vert?.ops, [{ op: 'auto_layout', args: { direction: 'down' } }]);

  const tidy = deterministicPlan(doc, 'tidy layout');
  assert.equal(tidy?.intent, 'layout');
  assert.deepEqual(tidy?.ops, [{ op: 'auto_layout', args: {} }]);
});
