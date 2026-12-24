/**
 * "The copilot is breaking, i think it is timing out or something ? becuase my
 * ollama model runs properly."
 *
 * ## What actually happened (reproduced below, not inferred)
 *
 * `deepseek-r1:8b`, prompt "a machine learning pipeline on aws which ingest
 * data from aircraft devices and then creates prediction of models and
 * displays the dashboard", empty document. Replaying that request against a
 * fake daemon that emits the user's own 2353-word chain of thought and an
 * empty `message.content` reproduced the panel output word for word:
 *
 *     ONE /api/chat request, num_predict 3246
 *     "deepseek-r1:8b returned reasoning but no answer (message.content stayed empty)."
 *     "The model produced reasoning but no usable plan, and nothing valid could be recovered from it."
 *     "Fell back to the rule-based builder … Built 3 shapes from the sentence."
 *     ops: Start → [the whole 130-character prompt in one box] → Stop
 *
 * Three separate defects, each measured here before and after:
 *
 *  1. **Budget.** 3246 tokens for a model whose thinking alone measured ~3240.
 *     The reply was cut off mid-word ("Labels are 2"), before any JSON.
 *  2. **The retry never fired.** The transport has a reasoning-only retry, but
 *     its guard was `thinkSupported !== false && think !== false`, and json
 *     mode resolves "auto" to `think:false` — so the retry was unreachable in
 *     exactly the configuration that needed it. Measured: 1 request, not 2.
 *  3. **The salvage and the fallback both gave up.** The reasoning contained a
 *     complete six-node pipeline described in prose, and the rule fallback
 *     answered with the prompt in a single box.
 *
 * The user's timeout theory is also checked, at the bottom: there was no
 * timeout in their trace, but the timer really was a *total* deadline rather
 * than an idle one, which the bigger budget would have started tripping.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';

import {
  budgetFor, retryBudget, prosePlan, proseGraphIn, REASONING_MIN_PREDICT,
} from '../src/ai/reasoning.ts';
import { planEdit, docDigest, deterministicPlan, SYSTEM_PLAN } from '../src/ai/copilot.ts';
import { validatePlan } from '../src/ai/ops.ts';
import { ollamaChat } from '../src/ai/ollama.ts';
import { codeToDoc } from '../src/dsl/index.ts';
import { startFakeOllama } from './fakeOllama.mjs';
import { TRUNCATED_REASONING, USER_PROMPT, wordCount } from './reasoningTrace.mjs';

const blank = () => codeToDoc('title: Blank\nmode: flowchart\n').doc;

/** The exact string `providerChat` builds for this prompt on an empty canvas. */
const userTurn = (doc) =>
  `${docDigest(doc, [])}\n\nSelected: (nothing)\n\nRequest: ${USER_PROMPT}`;

/**
 * What the transport was sent before the fix, recorded by running the old
 * `budgetFor` over the reported request. Kept as data so the before-number
 * stays a measurement.
 */
const LEGACY_BUDGET = 3246;
const LEGACY_RETRY_BUDGET = 6492;

// ───────────────────────────────────────────── 1. the budget
test('the reported budget was smaller than the chain of thought it had to hold', () => {
  // ~4 characters per token is the usual rule of thumb for English; the trace
  // is 2353 words / 12945 characters, so ~3240 tokens.
  const thoughtTokens = Math.round(TRUNCATED_REASONING.length / 4);
  assert.ok(wordCount(TRUNCATED_REASONING) > 2300, 'the fixture is the reported length');
  assert.ok(thoughtTokens >= LEGACY_BUDGET - 100,
    `the thinking (${thoughtTokens} tokens) filled the whole ${LEGACY_BUDGET}-token budget`);
  // and it is unfinished: the daemon stopped mid-sentence, not on a stop token
  assert.match(TRUNCATED_REASONING, /Labels are 2$/);
  assert.ok(!/[{}]/.test(TRUNCATED_REASONING), 'no JSON was ever emitted, so JSON salvage cannot help');
});

test('a reasoning model now gets a budget that fits thinking and an answer', () => {
  const budget = budgetFor({ instruction: userTurn(blank()), model: 'deepseek-r1:8b', override: 0 });
  assert.equal(budget, REASONING_MIN_PREDICT, `reported request now sizes to ${budget}`);
  assert.ok(budget > LEGACY_BUDGET * 2, `${LEGACY_BUDGET} → ${budget}`);
  assert.equal(retryBudget(budget), 16384, 'and the retry doubles it again');
  assert.ok(retryBudget(LEGACY_BUDGET) > LEGACY_RETRY_BUDGET,
    'the old retry budget (6492) was smaller than the thinking that had already overrun');
  // an instruct model is not made expensive by this
  const instruct = budgetFor({ instruction: userTurn(blank()), model: 'llama3.2:3b', override: 0 });
  assert.ok(instruct < 2000, `an instruct model still asks for ${instruct}`);
  assert.equal(budgetFor({ override: 2222 }), 2222, 'an explicit setting still wins');
});

// ───────────────────────────────────────────── 2. the retry
test('the reasoning-only retry fires even when think:false was already sent', async () => {
  const doc = blank();
  const user = userTurn(doc);
  const srv = await startFakeOllama({ version: '0.9.1', thinking: TRUNCATED_REASONING, reply: '', tokenDelayMs: 0 });
  try {
    const r = await ollamaChat(srv.url, 'deepseek-r1:8b', SYSTEM_PLAN, user, {
      json: true,
      maxTokens: budgetFor({ instruction: user, model: 'deepseek-r1:8b' }),
      // exactly what providerChat sends in json mode: "auto" → think:false
      think: false,
      thinkSupported: true,
    });
    const chats = srv.requests.filter((q) => q.path === '/api/chat');
    assert.equal(chats.length, 2, 'before the fix this was 1 — the guard excluded think:false');
    assert.deepEqual(chats.map((q) => q.body.options.num_predict), [8192, 16384]);
    assert.equal(r.ok, false);
    assert.equal(r.code, 'reasoning-only');
    // and the user is told it was retried, in the message the panel quotes
    assert.match(r.message, /asked again with num_predict 16384 instead of 8192/);
    assert.match(r.message, /cut off by the budget, not by the model finishing/);
    assert.equal(r.notes.length, 1, 'the note is also carried structurally');
  } finally {
    await srv.close();
  }
});

test('a known reasoning model is asked not to think before it spends the budget', async () => {
  const srv = await startFakeOllama({ version: '0.9.1', reply: '{"ops":[]}', tokenDelayMs: 0 });
  try {
    await ollamaChat(srv.url, 'deepseek-r1:8b', 's', 'u', { thinkSupported: true });
    await ollamaChat(srv.url, 'llama3.2:3b', 's', 'u', { thinkSupported: true });
    await ollamaChat(srv.url, 'deepseek-r1:8b', 's', 'u', { think: true, thinkSupported: true });
    const chats = srv.requests.filter((q) => q.path === '/api/chat');
    assert.equal(chats[0].body.think, false, 'deepseek-r1 is asked to answer directly');
    assert.equal(chats[1].body.think, undefined, 'an instruct model is left alone');
    assert.equal(chats[2].body.think, true, 'an explicit choice by the user is never overridden');
  } finally {
    await srv.close();
  }
});

test('an old daemon that rejects "think" still gets an answer', async () => {
  const srv = await startFakeOllama({ version: '0.5.7', rejectThink: true, reply: '{"ops":[]}', tokenDelayMs: 0 });
  try {
    // thinkSupported:false is what providerChat sends for a pre-0.9 daemon
    const off = await ollamaChat(srv.url, 'deepseek-r1:8b', 's', 'u', { thinkSupported: false });
    assert.equal(off.ok, true, off.ok ? '' : off.message);
    const guessed = srv.requests.filter((q) => q.path === '/api/chat');
    assert.equal(guessed[0].body.think, undefined, 'the field is never sent to a daemon that cannot take it');
    // and if the version was unknown so we did send it, the reject is absorbed
    const blind = await ollamaChat(srv.url, 'deepseek-r1:8b', 's', 'u', {});
    assert.equal(blind.ok, true, blind.ok ? '' : blind.message);
    assert.ok(blind.notes.some((n) => /does not accept the "think" parameter/.test(n)));
  } finally {
    await srv.close();
  }
});

// ───────────────────────────────────────────── 3. salvage from prose
test('the six-node pipeline the model described in words is recovered', () => {
  const g = proseGraphIn(TRUNCATED_REASONING);
  assert.deepEqual(g.nodes.map((n) => n.label), [
    'Aircraft Data Source', 'Data Quality Check', 'Train ML Model',
    'Reprocess Data', 'ML Prediction', 'Dashboard Display',
  ]);
  // the model's own coordinates, not ours
  assert.deepEqual(g.nodes.map((n) => [n.x, n.y]),
    [[100, 100], [100, 260], [100, 420], [360, 260], [100, 580], [100, 740]]);
  assert.equal(g.edges.length, 6);
  assert.deepEqual(g.edges.filter((e) => e.label).map((e) => `${e.from}-${e.label}->${e.to}`),
    ['id2-Valid->id3', 'id2-Invalid->id4']);

  const plan = prosePlan(TRUNCATED_REASONING);
  const check = validatePlan(blank(), plan);
  assert.equal(check.ok, true, JSON.stringify(check.errors ?? []).slice(0, 300));
  assert.equal(check.ops.length, 12, '6 shapes + 6 connectors');
  assert.equal(check.ops.find((o) => o.args.text === 'Data Quality Check').args.kind, 'decision',
    'a two-branch check is a decision, as the schema asks');
});

test('prose salvage refuses anything it cannot be sure of', () => {
  const cases = [
    ['ordinary reasoning with no ids', 'The user wants a pipeline. I will ingest the data, then train a model, then show a dashboard.'],
    ['ids but no connections', 'id1: Load data\nid2: Train model\nid3: Show dashboard'],
    ['one connection only', 'id1: Load data\nid2: Train model\nFrom id1 to id2.'],
    ['connections to undeclared ids', 'id1: Load data\nFrom id1 to id7. From id7 to id9. From id9 to id1.'],
    ['labels that are whole sentences', 'id1: this is a very long sentence that could not possibly be a label for a shape\nid2: another one entirely\nid3: and a third\nFrom id1 to id2. From id2 to id3.'],
    ['duplicate labels', 'id1: Train model\nid2: Train model\nid3: Train model\nFrom id1 to id2. From id2 to id3.'],
  ];
  for (const [what, text] of cases) {
    assert.equal(prosePlan(text), undefined, `${what}: should have been refused`);
  }
});

test('end to end: the reported request now produces the model\'s own diagram', async () => {
  const doc = blank();
  const user = userTurn(doc);
  const srv = await startFakeOllama({ version: '0.9.1', thinking: TRUNCATED_REASONING, reply: '', tokenDelayMs: 0 });
  let transport;
  try {
    transport = await ollamaChat(srv.url, 'deepseek-r1:8b', SYSTEM_PLAN, user, {
      json: true, think: false, thinkSupported: true,
      maxTokens: budgetFor({ instruction: user, model: 'deepseek-r1:8b' }),
    });
  } finally {
    await srv.close();
  }

  const out = await planEdit({
    doc,
    instruction: USER_PROMPT,
    chat: async () => ({ ok: false, code: transport.code, message: transport.message, thinking: transport.thinking }),
  });

  assert.equal(out.source, 'model', out.notes.join(' | '));
  assert.deepEqual(out.ops.filter((o) => o.op === 'add_node').map((o) => o.args.text), [
    'Aircraft Data Source', 'Data Quality Check', 'Train ML Model',
    'Reprocess Data', 'ML Prediction', 'Dashboard Display',
  ]);
  assert.equal(out.ops.filter((o) => o.op === 'connect').length, 6);
  const notes = out.notes.join('\n');
  assert.match(notes, /asked again with num_predict 16384/, 'the retry is visible in the panel');
  assert.match(notes, /described the diagram in words/, 'and so is where the plan came from');
});

// ───────────────────────────────────────────── 4. the fallback's worst case
test('when the model gives nothing, the prompt no longer becomes one giant box', () => {
  const doc = blank();
  const det = deterministicPlan(doc, USER_PROMPT, []);
  assert.equal(det.intent, 'build:cloud', 'before: "outline" — 3 shapes from the "then" in the sentence');
  const labels = det.ops.filter((o) => o.op === 'add_node').map((o) => o.args.text);
  // before: ['Start', '<the entire 130-character prompt>', 'Stop']
  assert.equal(labels.some((l) => l.length > 60), false, `a whole-prompt box came back: ${labels.join(' | ')}`);
  for (const want of ['SageMaker', 'IoT Core (devices)', 'Kinesis Data Streams', 'S3 bucket', 'CloudWatch']) {
    assert.ok(labels.includes(want), `${want} missing from ${labels.join(', ')}`);
  }
  assert.ok(det.ops.length >= 15, `${det.ops.length} ops (before: 5)`);
});

test('a sentence that really is a flow is still read as one', () => {
  const doc = blank();
  for (const [text, intent] of [
    ['scan the badge then unlock the door then log the entry', 'outline'],
    ['receive order then check stock, if in stock ship it', 'outline'],
    // (unchanged, and unchanged before this fix: `\b->\b` cannot match, so an
    // arrow sentence has always gone to the flowchart builder instead)
    ['A -> B -> C', 'build:flowchart'],
  ]) {
    assert.equal(deterministicPlan(doc, text, [])?.intent, intent, text);
  }
});

// ───────────────────────────────────────────── 5. the timeout theory
/**
 * The user guessed a timeout. Their trace was not one — the reply was cut off
 * by `num_predict`, and an abort produces a different code entirely. But the
 * deadline WAS a total one rather than an idle one, and at 20-30 tokens/s a
 * local 8B needs 270-410 s to stream the 8192 tokens this file now asks for.
 * So the theory was wrong about the trace and right about the code.
 */
test('a slow model that is still streaming is not aborted', async () => {
  // 12 frames, 40 ms apart = ~480 ms of streaming under a 200 ms deadline.
  // A total deadline kills this; an idle deadline does not.
  const srv = await startFakeOllama({
    version: '0.9.1',
    reply: '{"note":"ok","ops":[{"op":"auto_layout","args":{}}]}',
    tokenDelayMs: 40,
  });
  try {
    const started = Date.now();
    const r = await ollamaChat(srv.url, 'llama3.2:3b', 's', 'u', { timeoutMs: 200 });
    assert.equal(r.ok, true, r.ok ? '' : `aborted after ${Date.now() - started} ms: ${r.message}`);
    assert.ok(Date.now() - started > 200, 'and it really did run past the old deadline');
  } finally {
    await srv.close();
  }
});

test('a daemon that goes silent mid-stream is still aborted', async () => {
  // headers and one frame, then nothing at all — the case a deadline is for
  const srv = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/x-ndjson' });
    res.write(JSON.stringify({ message: { role: 'assistant', content: 'par' }, done: false }) + '\n');
    // and then hang forever
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${srv.address().port}`;
  try {
    const started = Date.now();
    const r = await ollamaChat(url, 'llama3.2:3b', 's', 'u', { timeoutMs: 250 });
    assert.equal(r.ok, false, 'silence must not hang the panel');
    assert.ok(Date.now() - started < 3000, `gave up after ${Date.now() - started} ms`);
  } finally {
    srv.closeAllConnections?.();
    await new Promise((r) => srv.close(r));
  }
});
