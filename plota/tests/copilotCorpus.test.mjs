/**
 * "the copilot always fails — The model's JSON failed validation 2 time(s);
 * falling back to the rule-based planner." … "even dispite seeing the copilot
 * creating json but it never finishes"
 *
 * The model was emitting JSON. The validator was throwing it away, and the
 * panel said only how many times.
 *
 * ## The measurement
 *
 * `tests/planCorpus.mjs` holds twenty-three whole model turns — GPT, Claude,
 * Gemini, Llama, Mistral, Qwen, Mixtral, DeepSeek — as they arrive at
 * `extractJson`: fences, preamble, trailing commas, camelCase op names,
 * `arguments` instead of `args`, connects written before adds, ids with
 * spaces, numbers as strings, keys nobody has heard of, a reply cut off
 * mid-object. Twenty of them deserve to be accepted; three deserve to be
 * refused.
 *
 *     before   13 / 23 correct — 10 of the 20 good plans accepted (50%)
 *     after    23 / 23 correct — 20 of the 20 good plans accepted (100%)
 *
 * The ten that were lost, and the single rule that lost each one:
 *
 *   addNode / connectNodes            unknown op
 *   create_node / add_edge            unknown op
 *   delete_node / style_node          unknown op
 *   group                             unknown op
 *   link                              unknown op  (inside {"actions":[…]})
 *   connects before adds              unknown node id, on every connect
 *   kind:"oval"                       unknown shape kind
 *   {"plan":{"ops":[…]}}              expected an array of operations
 *   {"actions":[…]}                   expected an array of operations
 *   cut off mid-object                unknown shape kind "proces"
 *   one unusable style op in a good plan   pass styleKey and/or style
 *
 * Every one of those is a *spelling* failure. None of them is the model asking
 * for something wrong.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { CORPUS, measure, docFor, rate } from './planCorpus.mjs';
import { validatePlan, applyPlan, resolveOpName, resolveKind, planList } from '../src/ai/ops.ts';
import { extractJson } from '../src/ai/copilot.ts';

/** What the validator scored on this corpus before any of this work. */
const BEFORE = { correct: 13, accepted: 10, ofGood: 20 };

test('the corpus is the shape the measurement claims', () => {
  assert.equal(CORPUS.length, 23);
  assert.equal(CORPUS.filter((c) => c.expect === 'accept').length, BEFORE.ofGood);
  assert.equal(CORPUS.filter((c) => c.expect === 'reject').length, 3);
  // every entry is a whole model turn, not a pre-parsed object
  for (const c of CORPUS) {
    assert.equal(typeof c.raw, 'string', c.id);
    assert.ok(c.why.length > 20, `${c.id} must say why it is in the corpus`);
  }
  // and they are genuinely different models, not one dialect twenty times
  assert.ok(new Set(CORPUS.map((c) => c.model.split(/[-:.]/)[0])).size >= 7);
});

test('every reply the copilot should accept is accepted, and the three it should refuse are refused', () => {
  const rows = measure();
  const wrong = rows.filter((r) => !r.correct);
  assert.deepEqual(wrong.map((r) => `${r.id}: ${r.errors[0] ?? 'accepted but should not be'}`), []);
  assert.equal(rate(rows), 1);

  const good = rows.filter((r) => r.expect === 'accept');
  assert.equal(good.filter((r) => r.accepted).length, good.length);
  assert.ok(good.length > BEFORE.accepted, 'the after-number must beat the before-number');
});

test('an accepted plan is not merely accepted — it applies, and it says what it changed', () => {
  for (const row of measure().filter((r) => r.expect === 'accept')) {
    assert.ok(row.ops.length >= 1, `${row.id} produced no ops`);
    const { result } = applyPlan(docFor(row.doc), row.ops);
    assert.ok(result.log.length >= 1, `${row.id} applied to nothing`);
  }
});

test('a renamed op is never silent: the user is told which word was read as which operation', () => {
  const row = measure().find((r) => r.id === 'gemini-add-edge');
  assert.match(row.warnings.join('\n'), /read "create_node" as "add_node"/);
  assert.match(row.warnings.join('\n'), /read "add_edge" as "connect"/);
});

test('connects written before their add_nodes resolve — a plan is a batch, not a script', () => {
  const row = measure().find((r) => r.id === 'deepseek-connects-first');
  assert.equal(row.accepted, true);
  assert.equal(row.ops.filter((o) => o.op === 'connect').length, 3);
  const { doc, result } = applyPlan(docFor('blank'), row.ops);
  assert.equal(result.addedNodes.length, 4);
  // the edges land on real shapes, in the order the model meant
  const labels = Object.values(doc.edges)
    .map((e) => `${doc.nodes[e.from.node].text}->${doc.nodes[e.to.node].text}`).sort();
  assert.deepEqual(labels, ['Cart->Pick items', 'Pay->Ship', 'Pick items->Pay']);
});

test('a reply cut off mid-object keeps the ops before the cut and drops the half-written one', () => {
  const row = measure().find((r) => r.id === 'r1-truncated-midway');
  assert.equal(row.accepted, true);
  assert.equal(row.ops.length, 4, 'three add_nodes and one connect survive the truncation');
  assert.match(row.warnings.join('\n'), /looks cut off/);
  assert.ok(!row.ops.some((o) => o.op === 'add_node' && !o.args.text.trim()));
});

test('one unusable op does not take a good plan down with it', () => {
  const row = measure().find((r) => r.id === 'claude-unknown-stylekey');
  assert.equal(row.accepted, true);
  assert.deepEqual(row.ops.map((o) => o.op), ['update_node']);
  assert.match(row.warnings.join('\n'), /style_nodes with no style this editor knows/);
});

// ── what stayed strict ────────────────────────────────────────
test('an id in no document and no plan is still a hard error, however it is spelled', () => {
  const doc = docFor('tidy');
  for (const name of ['connect', 'add_edge', 'link', 'addConnector']) {
    const res = validatePlan(doc, [{ op: name, args: { from: 'a', to: 'n_invented' } }]);
    assert.equal(res.ok, false, name);
    assert.match(res.errors.map((e) => e.message).join(), /unknown node id "n_invented"/);
  }
});

test('no alias maps anything onto a delete, and a delete of an unnamed shape is refused', () => {
  const doc = docFor('tidy');
  // every alias that resolves to delete_nodes must have "delete" or "remove" in it
  for (const [word, op] of [['tidy', 'auto_layout'], ['arrange', 'auto_layout'], ['clear', undefined], ['reset', undefined], ['prune', undefined]]) {
    assert.equal(resolveOpName(word)?.name, op, word);
  }
  assert.equal(validatePlan(doc, [{ op: 'remove_nodes', args: { ids: ['nope'] } }]).ok, false);
  assert.equal(validatePlan(doc, [{ op: 'delete_node', args: { ids: ['a'] } }]).ok, true);
});

test('a word that names no operation is still refused rather than guessed at', () => {
  assert.equal(resolveOpName('teleport_node'), undefined);
  assert.equal(resolveOpName('make_it_pretty'), undefined);
  assert.equal(resolveOpName(''), undefined);
  assert.equal(validatePlan(docFor('tidy'), [{ op: 'summon', args: {} }]).ok, false);
});

test('a plan may not re-declare an id the document already holds', () => {
  const res = validatePlan(docFor('tidy'), [{ op: 'add_node', args: { id: 'a', kind: 'process', text: 'Clash' } }]);
  assert.equal(res.ok, false);
  assert.match(res.errors.map((e) => e.message).join(), /already exists/);
});

test('the same plan-local alias may not be declared twice', () => {
  const res = validatePlan(docFor('blank'), [
    { op: 'add_node', args: { id: 'x', kind: 'process', text: 'One' } },
    { op: 'add_node', args: { id: 'x', kind: 'process', text: 'Two' } },
  ]);
  assert.equal(res.ok, false);
  assert.match(res.errors.map((e) => e.message).join(), /declared twice/);
});

test('shape words map only where the mapping is unambiguous', () => {
  assert.equal(resolveKind('rectangle'), 'process');
  assert.equal(resolveKind('Diamond'), 'decision');
  assert.equal(resolveKind('cylinder'), 'database');
  assert.equal(resolveKind('decision'), 'decision');
  // "terminator" means start at the top of a chart and end at the bottom;
  // guessing draws the wrong shape, so it is deliberately not in the table.
  assert.equal(resolveKind('terminator'), undefined);
  assert.equal(resolveKind('wormhole'), undefined);
});

test('planList finds the ops without inventing them', () => {
  assert.equal(planList({ ops: [1] })[0], 1);
  assert.equal(planList({ plan: { operations: [2] } })[0], 2);
  assert.equal(planList({ actions: [3] })[0], 3);
  assert.equal(planList({ op: 'auto_layout' }).length, 1);
  assert.equal(planList({ nodes: [{ id: 'a' }] }), undefined);
  assert.equal(planList('add a node'), undefined);
  assert.equal(planList(undefined), undefined);
});

test('the corpus runs through the real extractJson, fences and all', () => {
  const fenced = CORPUS.find((c) => c.id === 'llama-fenced-trailing-comma');
  assert.match(fenced.raw, /```json/);
  assert.notEqual(extractJson(fenced.raw), undefined);
});
