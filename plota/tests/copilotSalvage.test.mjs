/**
 * "The copilot is breaking in between."
 *
 * The trace behind that report: a local Ollama `deepseek-r1:8b` streamed its
 * whole reply into `message.thinking` and left `message.content` empty. The
 * pipeline saw no answer, found no plan, quietly used the deterministic
 * builder, and the user got four generic tiers with no explanation.
 *
 * Three separate failures were stacked in that one sentence, and this file
 * pins each of them:
 *
 *   1. the plan is *there*, inside the reasoning — it has to be recovered;
 *   2. the reasoning does not always arrive in `thinking`. Run the same GGUF
 *      through llama.cpp or LM Studio and it comes back as `<think>…</think>`
 *      inside `content`, where the old code read the *first* `{` it found —
 *      a discarded draft from the middle of the thought;
 *   3. when salvage genuinely fails and the rule builder answers instead, the
 *      panel has to SAY SO rather than presenting a different diagram as if
 *      it were the model's.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { planEdit, extractJson } from '../src/ai/copilot.ts';
import { jsonObjectsIn, salvageCandidates, reasonedButSilent } from '../src/ai/reasoning.ts';
import { splitThinking, ollamaReply, openAiReply, ollamaEvent } from '../src/ai/providers.ts';
import { validatePlan } from '../src/ai/ops.ts';
import { messyDoc } from '../src/ai/fixtures.ts';
import { codeToDoc } from '../src/dsl/index.ts';
import { ollamaChat } from '../src/ai/ollama.ts';
import { startFakeOllama } from './fakeOllama.mjs';

const blank = () => codeToDoc('title: Blank\nmode: flowchart\n').doc;

/** A chat function that behaves exactly like one transport outcome. */
const chatting = (result) => async () => result;

// ───────────────────────────────────────────── 1. <think> inside the answer
test('a <think> block in the answer channel is moved to the reasoning channel', () => {
  const draft = '{"ops":[{"op":"bogus","args":{}}]}';
  const final = '{"note":"tidy","ops":[{"op":"auto_layout","args":{}}]}';
  const content = `<think>First idea: ${draft}. No — the right plan is ${final}.</think>\n${final}`;

  const r = splitThinking(content);
  assert.equal(r.text, final, 'the answer is what is left after the tags come out');
  assert.ok(r.thinking.includes(draft), 'and the discarded draft went to the reasoning');
  assert.ok(!r.text.includes('<think>'), 'no tag survives into the answer');

  // the failure this prevents: reading the FIRST brace of the raw content.
  // The first brace really does open the discarded draft…
  const firstBrace = content.indexOf('{');
  assert.ok(firstBrace < content.indexOf('</think>') && content.startsWith(draft, firstBrace),
    'unsplit, a first-brace reader lands on the discarded draft');
  assert.equal(extractJson(r.text).ops[0].op, 'auto_layout', 'split, it reads the real answer');
  // …and since a37a0c0 extractJson drops <think> blocks itself as a second
  // line of defence, so even an unsplit reply can no longer leak the draft.
  assert.equal(extractJson(content).ops[0].op, 'auto_layout',
    'unsplit, extractJson still reads the real answer, not the draft');
});

test('an unterminated <think> is all reasoning — which is what truncation looks like', () => {
  const r = splitThinking('<think>I will lay it out. {"ops":[{"op":"auto_layout","args":{}}]');
  assert.equal(r.text, '', 'nothing was ever answered');
  assert.ok(reasonedButSilent(r.text, r.thinking), 'so it is diagnosed as reasoning-only');
  const [best] = salvageCandidates(r.thinking, extractJson);
  assert.equal(validatePlan(messyDoc(), best).ok, true, 'and the truncated plan still validates');
});

test('the tag split runs on both wire formats and leaves ordinary replies alone', () => {
  const tagged = '<thinking>weighing it up</thinking>{"ops":[]}';
  assert.equal(ollamaReply({ message: { content: tagged } }).text, '{"ops":[]}');
  assert.equal(ollamaReply({ message: { content: tagged } }).thinking, 'weighing it up');
  assert.equal(openAiReply({ choices: [{ message: { content: tagged } }] }).text, '{"ops":[]}');
  // an existing reasoning field is kept and the tag contents are appended
  const both = openAiReply({
    choices: [{ message: { content: '<think>b</think>x', reasoning_content: 'a' } }],
  });
  assert.equal(both.text, 'x');
  assert.deepEqual(both.thinking.split('\n'), ['a', 'b']);
  // untagged text is returned byte for byte
  assert.deepEqual(splitThinking('{"ops":[]}', ''), { text: '{"ops":[]}', thinking: '' });
  assert.equal(ollamaEvent('{"message":{"content":"plain"}}').text, 'plain');
});

// ───────────────────────────────────────────── 2. what can be recovered
test('a plan drafted in the reasoning is recovered as an object, an array or a truncated tail', () => {
  const doc = messyDoc();
  const cases = [
    ['an object', 'so the plan is {"note":"n","ops":[{"op":"auto_layout","args":{}}]} — done.'],
    ['a bare array', 'I will answer with [{"op":"auto_layout","args":{}}] and stop.'],
    ['a fenced block', 'Final:\n```json\n{"ops":[{"op":"auto_layout","args":{}}]}\n```'],
    ['a truncated tail', 'Right, the plan:\n{"ops":[{"op":"auto_layout","args":{}},{"op":"add_node","args":{"kind":"process","text":"x"'],
  ];
  for (const [what, thinking] of cases) {
    const candidates = salvageCandidates(thinking, extractJson);
    const valid = candidates.map((c) => validatePlan(doc, c)).filter((v) => v.ok);
    assert.ok(valid.length >= 1, `${what}: nothing recovered from ${thinking.slice(0, 40)}…`);
    assert.equal(valid[0].ops[0].op, 'auto_layout', what);
  }
});

test('the last draft wins, because an earlier one is the version the model rejected', () => {
  const thinking =
    'Try {"ops":[{"op":"auto_layout","args":{}}]}. ' +
    'Actually no, better: {"ops":[{"op":"tidy_spacing","args":{}}]}';
  const [best] = jsonObjectsIn(thinking);
  assert.match(best, /tidy_spacing/, `plan-shaped, latest first — got ${best}`);
  assert.equal(jsonObjectsIn(thinking).length, 2, 'and the earlier one is still offered');
});

test('a salvage that is not a valid plan is discarded, never shown', () => {
  const doc = messyDoc();
  const junk = salvageCandidates('I considered {"ops":[{"op":"nope","args":{}}]} and gave up.', extractJson);
  assert.ok(junk.length >= 1, 'the candidate is found');
  assert.equal(junk.some((c) => validatePlan(doc, c).ok), false, 'but never accepted');
});

// ───────────────────────────────────────────── 3. end to end through planEdit
test('a reasoning-only reply whose thought contains the plan still produces that plan', async () => {
  const out = await planEdit({
    doc: messyDoc(),
    instruction: 'tidy the layout',
    chat: chatting({
      ok: false,
      code: 'reasoning-only',
      message: 'deepseek-r1:8b returned reasoning but no answer.',
      thinking: 'The user wants a tidy. That is one op:\n{"ops":[{"op":"auto_layout","args":{}}]}',
    }),
  });
  assert.equal(out.source, 'model', out.notes.join(' | '));
  assert.equal(out.ops.length, 1);
  assert.equal(out.ops[0].op, 'auto_layout');
  assert.ok(out.notes.some((n) => /recovered from the model's reasoning/.test(n)),
    `the recovery must be stated: ${out.notes.join(' | ')}`);
});

test('a plan written inside <think> in the answer channel is salvaged the same way', async () => {
  // the llama.cpp / LM Studio shape: transport reports ok, content is tags only
  const raw = '<think>I will just lay it out: {"ops":[{"op":"auto_layout","args":{}}]}</think>';
  const { text, thinking } = splitThinking(raw);
  assert.equal(text, '', 'the answer channel is empty once the tags come out');
  const out = await planEdit({
    doc: messyDoc(),
    instruction: 'tidy the layout',
    chat: chatting({ ok: true, text, thinking }),
    retries: 0,
  });
  assert.equal(out.source, 'model', out.notes.join(' | '));
  assert.equal(out.ops[0].op, 'auto_layout');
});

test('when salvage genuinely fails the panel says the diagram came from the rules', async () => {
  const out = await planEdit({
    doc: blank(),
    instruction: 'AWS architecture for a web app with data base and notification services also it must show api gateway and others too',
    chat: chatting({
      ok: false,
      code: 'reasoning-only',
      message: 'deepseek-r1:8b returned reasoning but no answer (message.content was empty).',
      thinking: 'The user wants AWS. I should think about the tiers first. Clients, edge, services, data…',
    }),
  });
  assert.equal(out.source, 'deterministic');
  const notes = out.notes.join('\n');
  // it must name the failure…
  assert.match(notes, /reasoning but no answer/);
  assert.match(notes, /Looking for a plan inside the reasoning instead/);
  // …and say plainly that what was drawn is not the model's work
  assert.match(notes, /Fell back to the rule-based builder/);
  assert.match(notes, /drawn from the words in your prompt, not by the model/);
  // …and account for what it read out of the prompt
  assert.match(notes, /Named in the prompt and drawn:/);
  assert.ok(out.ops.length >= 10, `and still produce a real diagram: ${out.ops.length} ops`);
});

test('with no model at all the fallback notice is not shown — there was nothing to fall back from', async () => {
  const out = await planEdit({ doc: blank(), instruction: 'AWS serverless site with a database' });
  assert.equal(out.source, 'deterministic');
  const notes = out.notes.join('\n');
  assert.match(notes, /No local model is loaded/);
  assert.doesNotMatch(notes, /Fell back to the rule-based builder/);
});

// ───────────────────────────────────────────── through the real transport
test('the Ollama transport splits <think> off the streamed answer, not the caller', async () => {
  // The daemon streams `message.content` a few characters at a time, so the
  // opening tag straddles frames — which is exactly why the split has to happen
  // on the accumulated buffer inside the transport and cannot be done per delta.
  const plan = '{"note":"ok","ops":[{"op":"auto_layout","args":{}}]}';
  const srv = await startFakeOllama({
    reply: `<think>Let me consider the layout. A draft: {"ops":[]}</think>${plan}`,
    tokenDelayMs: 0,
  });
  try {
    const r = await ollamaChat(srv.url, 'deepseek-r1:8b', 'sys', 'tidy it');
    assert.equal(r.ok, true, r.ok ? '' : r.message);
    assert.equal(r.text, plan, 'the answer channel holds only the answer');
    assert.match(r.thinking ?? '', /Let me consider the layout/);
    assert.equal(validatePlan(messyDoc(), extractJson(r.text)).ok, true);
  } finally {
    await srv.close();
  }
});

test('a daemon that answers only in <think> is diagnosed as reasoning-only and still salvaged', async () => {
  const srv = await startFakeOllama({
    reply: '<think>The plan is {"ops":[{"op":"auto_layout","args":{}}]}</think>',
    tokenDelayMs: 0,
  });
  try {
    const r = await ollamaChat(srv.url, 'deepseek-r1:8b', 'sys', 'tidy it');
    assert.equal(r.ok, false, 'an empty answer channel is not a success');
    assert.equal(r.code, 'reasoning-only');
    const out = await planEdit({
      doc: messyDoc(),
      instruction: 'tidy the layout',
      chat: async () => ({ ok: false, code: r.code, message: r.message, thinking: r.thinking }),
    });
    assert.equal(out.source, 'model', out.notes.join(' | '));
    assert.equal(out.ops[0].op, 'auto_layout');
  } finally {
    await srv.close();
  }
});
