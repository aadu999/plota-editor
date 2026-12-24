/**
 * Reasoning models, end to end.
 *
 * The fixtures are the shapes a real daemon puts on the wire, starting with the
 * one out of the bug report: `gemma4-q6:latest` streaming NDJSON where every
 * frame carries `message.thinking` and `message.content` stays `""`.
 *
 *   thinking-only            → the reported failure; must now be handled
 *   thinking then content    → the normal reasoning-model case
 *   content only             → an instruct model, unchanged
 *   JSON drafted in thinking → salvaged, but only if it validates
 *   truncated reply          → reported honestly, never silently wrong
 *   unknown "think" field    → an old daemon; degraded, not fatal
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { startFakeOllama } from './fakeOllama.mjs';
import {
  DEFAULT_NUM_PREDICT,
  coerceSettings,
  ollamaChatBody,
  ollamaEvent,
  ollamaReply,
  openAiEvent,
  openAiReply,
  parseNdjson,
  reasoningProblem,
} from '../src/ai/providers.ts';
import {
  budgetFor,
  isUnknownParamError,
  jsonObjectsIn,
  looksLikeReasoningModel,
  reasonedButSilent,
  resolveThink,
  retryBudget,
  salvageCandidates,
  supportsThinkLevels,
  supportsThinkParam,
} from '../src/ai/reasoning.ts';
import { ollamaChat } from '../src/ai/ollama.ts';
import { extractJson, planEdit } from '../src/ai/copilot.ts';
import { validatePlan } from '../src/ai/ops.ts';
import { messyDoc } from '../src/ai/fixtures.ts';

// ───────────────────────────────────────────── the user's actual chunks
/** Copied verbatim from the reported trace, one line per streamed frame. */
const GEMMA_THINKING_CHUNKS = [
  '{"model":"gemma4-q6:latest","created_at":"2026-08-27T09:14:02.113Z","message":{"role":"assistant","content":"","thinking":"The"},"done":false}',
  '{"model":"gemma4-q6:latest","created_at":"2026-08-27T09:14:02.190Z","message":{"role":"assistant","content":"","thinking":" user"},"done":false}',
  '{"model":"gemma4-q6:latest","created_at":"2026-08-27T09:14:02.271Z","message":{"role":"assistant","content":"","thinking":" wants"},"done":false}',
  '{"model":"gemma4-q6:latest","created_at":"2026-08-27T09:14:02.352Z","message":{"role":"assistant","content":"","thinking":" an AWS"},"done":false}',
  '{"model":"gemma4-q6:latest","created_at":"2026-08-27T09:14:02.433Z","message":{"role":"assistant","content":"","thinking":" serverless"},"done":false}',
  '{"model":"gemma4-q6:latest","created_at":"2026-08-27T09:14:02.515Z","message":{"role":"assistant","content":"","thinking":" site."},"done":false}',
  '{"model":"gemma4-q6:latest","message":{"role":"assistant","content":""},"done":true,"done_reason":"length","total_duration":18452113000,"eval_count":1500}',
];

const gemmaStream = GEMMA_THINKING_CHUNKS.join('\n') + '\n';

test('one thinking-only frame parses into thinking, not text', () => {
  const ev = ollamaEvent(GEMMA_THINKING_CHUNKS[0]);
  assert.equal(ev.text, '', 'content must not be invented');
  assert.equal(ev.thinking, 'The');
  assert.equal(ev.done, false);
  assert.equal(ev.model, 'gemma4-q6:latest');
});

test('the whole gemma4-q6 stream yields reasoning and an empty answer', () => {
  const { events, rest } = parseNdjson(gemmaStream);
  assert.equal(rest, '');
  const text = events.map((e) => e.text).join('');
  const thinking = events.map((e) => e.thinking ?? '').join('');
  assert.equal(text, '', 'this is exactly the bug: the answer channel is empty');
  assert.equal(thinking, 'The user wants an AWS serverless site.');
  assert.equal(reasonedButSilent(text, thinking), true);
  assert.equal(events[events.length - 1].done, true);
});

test('thinking is never merged into text when both are present', () => {
  const ev = ollamaEvent('{"message":{"role":"assistant","content":"{\\"ops\\":","thinking":"hmm"},"done":false}');
  assert.equal(ev.text, '{"ops":');
  assert.equal(ev.thinking, 'hmm');
});

test('a content-only frame carries no thinking field at all', () => {
  const ev = ollamaEvent('{"message":{"role":"assistant","content":"hello"},"done":false}');
  assert.equal(ev.text, 'hello');
  assert.equal(ev.thinking, undefined);
});

test('the non-streaming /api/chat shape reads both channels', () => {
  const r = ollamaReply({ message: { role: 'assistant', content: '', thinking: 'thought it through' } });
  assert.equal(r.text, '');
  assert.equal(r.thinking, 'thought it through');
  const plain = ollamaReply({ message: { role: 'assistant', content: 'done' } });
  assert.deepEqual(plain, { text: 'done', thinking: '' });
});

// ───────────────────────────────────────────── OpenAI-compatible shapes
test('reasoning_content and reasoning are both read from an SSE delta', () => {
  const a = openAiEvent('data: {"choices":[{"delta":{"content":"","reasoning_content":"step 1"}}]}');
  assert.equal(a.text, '');
  assert.equal(a.thinking, 'step 1');
  const b = openAiEvent('data: {"choices":[{"delta":{"reasoning":"step 2"}}]}');
  assert.equal(b.thinking, 'step 2');
  const c = openAiEvent('data: {"choices":[{"delta":{"content":"answer"}}]}');
  assert.equal(c.text, 'answer');
  assert.equal(c.thinking, undefined);
});

test('the non-streaming OpenAI shape reads reasoning too', () => {
  const r = openAiReply({ choices: [{ message: { content: '', reasoning_content: 'because' } }] });
  assert.deepEqual(r, { text: '', thinking: 'because' });
});

// ───────────────────────────────────────────── the think parameter
test('think is omitted on daemons that predate it and sent on ones that do not', () => {
  assert.equal(supportsThinkParam('0.5.7'), false);
  assert.equal(supportsThinkParam('0.9.0'), true);
  assert.equal(supportsThinkParam(''), false, 'unknown version must degrade to omitting it');
  assert.equal(supportsThinkLevels('0.9.0'), false);
  assert.equal(supportsThinkLevels('0.12.3'), true);

  assert.equal(resolveThink({ setting: 'auto', wantJson: true, version: '0.9.1' }), false,
    'a structured op-plan never needs a chain of thought');
  assert.equal(resolveThink({ setting: 'auto', wantJson: false, version: '0.9.1' }), undefined);
  assert.equal(resolveThink({ setting: 'auto', wantJson: false, version: '0.9.1', knownReasoning: true }), true);
  assert.equal(resolveThink({ setting: 'high', wantJson: true, version: '0.12.0' }), 'high');
  assert.equal(resolveThink({ setting: 'high', wantJson: true, version: '0.9.1' }), true,
    'the graded form degrades to the boolean on an older build');
  assert.equal(resolveThink({ setting: 'on', wantJson: true, version: '0.5.7' }), undefined,
    'never send the field to a daemon that rejects unknown fields');
});

test('the chat body only carries think when one was resolved', () => {
  const without = ollamaChatBody('m', 's', 'u', {});
  assert.equal('think' in without, false);
  const with_ = ollamaChatBody('m', 's', 'u', { think: false });
  assert.equal(with_.think, false);
  assert.equal(ollamaChatBody('m', 's', 'u', {}).options.num_predict, DEFAULT_NUM_PREDICT);
  assert.notEqual(ollamaChatBody('m', 's', 'u', {}).options.num_predict, 1500,
    'the old fixed 1500 was half the reported bug');
});

// ───────────────────────────────────────────── budget
test('the reply budget scales with the request and the model', () => {
  const small = budgetFor({ instruction: 'tidy it' });
  const big = budgetFor({ instruction: 'x '.repeat(300), context: 'n\n'.repeat(200) });
  assert.ok(big > small, `${big} should exceed ${small}`);
  assert.ok(small >= 1024, 'never smaller than a plan needs');
  const reasoning = budgetFor({ instruction: 'tidy it', model: 'deepseek-r1:8b' });
  assert.ok(reasoning > small * 2, 'a chain of thought is spent from the same budget');
  assert.equal(budgetFor({ override: 2222 }), 2222, 'an explicit setting always wins');
  assert.ok(retryBudget(1500) >= 2048);
  assert.ok(retryBudget(4096) > 4096);
});

test('known reasoning families are recognised by name, and gemma4-q6 is not', () => {
  assert.equal(looksLikeReasoningModel('deepseek-r1:8b'), true);
  assert.equal(looksLikeReasoningModel('qwq:32b'), true);
  assert.equal(looksLikeReasoningModel('llama3.2:3b'), false);
  // The user's own model matches nothing — which is why detection is
  // behavioural rather than name-based.
  assert.equal(looksLikeReasoningModel('gemma4-q6:latest'), false);
});

// ───────────────────────────────────────────── old-build errors
test('an unknown-parameter error from an old daemon is recognised', () => {
  assert.equal(isUnknownParamError('json: unknown field "think"'), true);
  assert.equal(isUnknownParamError('registry.ollama.ai/library/x does not support thinking'), true);
  assert.equal(isUnknownParamError('unsupported parameter: think'), true);
  assert.equal(isUnknownParamError('model not found, try pulling it first'), false);
  assert.equal(isUnknownParamError('json: unknown field "format"'), false, 'only about the field we asked about');
});

// ───────────────────────────────────────────── salvage
const DRAFTED = `Let me work out the shape of this.
First I will consider a draft: {"ops":[{"op":"bogus","args":{}}]}
No, that op does not exist. The correct plan is
{"note":"tidy","ops":[{"op":"auto_layout","args":{}}]}
and I will answer with that.`;

test('balanced JSON objects are found inside prose, plan-shaped ones first', () => {
  const found = jsonObjectsIn(DRAFTED);
  assert.ok(found.length >= 2);
  assert.ok(found.every((f) => /"ops"/.test(f)));
});

test('a plan drafted inside the reasoning is salvaged only when it validates', () => {
  const doc = messyDoc();
  const candidates = salvageCandidates(DRAFTED, extractJson);
  const valid = candidates.map((c) => validatePlan(doc, c)).filter((v) => v.ok);
  assert.ok(valid.length >= 1, 'the good draft is recovered');
  assert.equal(valid[0].ops[0].op, 'auto_layout');

  const junk = salvageCandidates('I thought about {"ops":[{"op":"nope","args":{}}]} and gave up.', extractJson);
  assert.ok(junk.length >= 1, 'the candidate is found');
  assert.equal(junk.map((c) => validatePlan(doc, c)).some((v) => v.ok), false,
    'but it must never be accepted, because it is not a valid plan');
});

// ───────────────────────────────────────────── transport, against the fake daemon
const withServer = async (opts, fn) => {
  const srv = await startFakeOllama(opts);
  try {
    return await fn(srv);
  } finally {
    await srv.close();
  }
};

const PLAN = JSON.stringify({ note: 'tidied', ops: [{ op: 'auto_layout', args: {} }] });

test('a thinking-only reply is retried with think:false and then succeeds', async () => {
  // Exactly the gemma4-q6 behaviour: reasoning while thinking is allowed,
  // a real answer once it is switched off.
  await withServer({
    version: '0.9.3',
    thinking: (body) => (body.think === false ? '' : 'The user wants an AWS serverless site. Let me enumerate…'),
    reply: (body) => (body.think === false ? PLAN : ''),
  }, async (srv) => {
    const seenThinking = [];
    const r = await ollamaChat(srv.url, 'gemma4-q6:latest', 'sys', 'usr', {
      think: true,
      tokenDelayMs: 0,
      onThinking: (_d, whole) => seenThinking.push(whole),
    });
    assert.equal(r.ok, true, r.ok ? '' : r.message);
    assert.equal(r.text, PLAN);
    assert.ok(seenThinking.length, 'the reasoning was streamed to the caller as it arrived');
    assert.ok(r.notes.some((n) => /think:false/.test(n)), `notes should say what happened: ${JSON.stringify(r.notes)}`);
    const bodies = srv.requests.filter((x) => x.path === '/api/chat').map((x) => x.body);
    assert.equal(bodies.length, 2, 'one attempt, then one retry');
    assert.equal(bodies[1].think, false);
    assert.ok(bodies[1].options.num_predict > bodies[0].options.num_predict, 'and a bigger budget');
  });
});

test('a model that only ever reasons is reported as reasoning-only, with its thinking', async () => {
  await withServer({
    version: '0.9.3',
    thinking: 'I will think about this forever and never answer.',
    reply: '',
  }, async (srv) => {
    const r = await ollamaChat(srv.url, 'gemma4-q6:latest', 'sys', 'usr', { think: true, tokenDelayMs: 0 });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'reasoning-only');
    assert.match(r.message, /reasoning but no answer/);
    assert.ok(r.thinking.includes('never answer'), 'the reasoning comes back so it can still be salvaged');
    assert.equal(r.problem.code, 'reasoning-only');
    assert.match(r.problem.help, /think:false|Thinking/);
    assert.match(r.problem.help, /num_predict/);
  });
});

test('thinking followed by real content just works, and keeps them apart', async () => {
  await withServer({ version: '0.9.3', thinking: 'Considering the layout…', reply: PLAN }, async (srv) => {
    const r = await ollamaChat(srv.url, 'gemma4-q6:latest', 'sys', 'usr', { tokenDelayMs: 0 });
    assert.equal(r.ok, true);
    assert.equal(r.text, PLAN, 'no reasoning leaked into the answer');
    assert.equal(r.thinking, 'Considering the layout…');
  });
});

test('a daemon with no "think" parameter is retried on budget alone', async () => {
  // The user's own situation: their build never saw a think field, so the only
  // lever left is a bigger budget — and the note has to say exactly that.
  // The model only gets far enough to answer once the budget is raised.
  const roomy = (b) => (b.options?.num_predict ?? 0) > 1500;
  await withServer({
    version: '0.5.7',
    rejectThink: true,
    thinking: (b) => (roomy(b) ? '' : 'Still enumerating components…'),
    reply: (b) => (roomy(b) ? PLAN : ''),
  }, async (srv) => {
    const r = await ollamaChat(srv.url, 'gemma4-q6:latest', 'sys', 'usr', {
      thinkSupported: false, tokenDelayMs: 0,
    });
    assert.equal(r.ok, true, r.ok ? '' : r.message);
    assert.equal(r.text, PLAN);
    assert.ok(r.notes.some((n) => /no "think" parameter/.test(n)), JSON.stringify(r.notes));
    const bodies = srv.requests.filter((x) => x.path === '/api/chat').map((x) => x.body);
    assert.equal(bodies.length, 2);
    assert.equal('think' in bodies[1], false, 'and the field is still never sent');
    assert.ok(bodies[1].options.num_predict > bodies[0].options.num_predict);
  });
});

test('an old daemon that rejects "think" gets the request again without it', async () => {
  await withServer({ version: '0.5.7', rejectThink: true, reply: PLAN }, async (srv) => {
    const r = await ollamaChat(srv.url, 'llama3.2:3b', 'sys', 'usr', { think: false, tokenDelayMs: 0 });
    assert.equal(r.ok, true, r.ok ? '' : r.message);
    assert.equal(r.text, PLAN);
    assert.ok(r.notes.some((n) => /does not accept the "think" parameter/.test(n)));
    const bodies = srv.requests.filter((x) => x.path === '/api/chat').map((x) => x.body);
    assert.equal(bodies.length, 2);
    assert.equal('think' in bodies[1], false, 'the second attempt omits the field entirely');
  });
});

test('a reply truncated by the token budget is reported, never guessed at', async () => {
  // What the user actually got: the model ran out of num_predict while still
  // enumerating components, so the answer stops mid-sentence with no ops in it.
  const cut = '{"note":"I will add the following components: API Gateway, Lambda, Dynam';
  await withServer({ version: '0.9.3', reply: cut }, async (srv) => {
    const chat = async (system, user) => {
      const r = await ollamaChat(srv.url, 'gemma4-q6:latest', system, user, { tokenDelayMs: 0 });
      return r.ok ? { ok: true, text: r.text } : { ok: false, code: r.code, message: r.message };
    };
    const out = await planEdit({ doc: messyDoc(), instruction: 'summon a unicorn', chat, retries: 0 });
    assert.equal(out.source, 'none');
    assert.deepEqual(out.ops, []);
    assert.ok(out.attempts.length, 'the raw reply is kept so the failure is inspectable');
    assert.match(out.error, /does not match a built-in rule/);
    assert.match(out.error, /describe a diagram/, 'and it says what would work instead');
  });
});

// ───────────────────────────────────────────── the whole pipeline
test('the reported failure now produces a valid plan end to end', async () => {
  await withServer({
    version: '0.9.3',
    thinking: (body) => (body.think === false ? '' : 'The user wants an AWS serverless site with login. Components: CloudFront, S3'),
    reply: (body) => (body.think === false ? PLAN : ''),
  }, async (srv) => {
    const chat = async (system, user) => {
      const r = await ollamaChat(srv.url, 'gemma4-q6:latest', system, user, { think: true, tokenDelayMs: 0 });
      return r.ok
        ? { ok: true, text: r.text, thinking: r.thinking }
        : { ok: false, code: r.code, message: r.message, thinking: r.thinking };
    };
    const out = await planEdit({ doc: messyDoc(), instruction: 'tidy the layout', chat });
    assert.equal(out.source, 'model', out.error ?? out.notes.join(' | '));
    assert.equal(out.ops.length, 1);
    assert.equal(out.ops[0].op, 'auto_layout');
  });
});

test('a plan hiding in the reasoning is used when the answer never comes', async () => {
  await withServer({
    version: '0.9.3',
    thinking: `I should reply with ${PLAN} — that is the right plan.`,
    reply: '',
  }, async (srv) => {
    const chat = async (system, user) => {
      const r = await ollamaChat(srv.url, 'gemma4-q6:latest', system, user, { think: true, tokenDelayMs: 0 });
      return r.ok
        ? { ok: true, text: r.text, thinking: r.thinking }
        : { ok: false, code: r.code, message: r.message, thinking: r.thinking };
    };
    const out = await planEdit({ doc: messyDoc(), instruction: 'do something clever', chat });
    assert.equal(out.source, 'model', out.error ?? out.notes.join(' | '));
    assert.equal(out.ops[0].op, 'auto_layout');
    assert.ok(out.notes.some((n) => /recovered from the model's reasoning/.test(n)), out.notes.join(' | '));
  });
});

// ───────────────────────────────────────────── settings & copy
test('the think and budget settings round-trip through coerceSettings', () => {
  const s = coerceSettings({ think: 'high', maxTokens: 8000 });
  assert.equal(s.think, 'high');
  assert.equal(s.maxTokens, 8000);
  assert.equal(coerceSettings({ think: 'nonsense' }).think, 'auto');
  assert.equal(coerceSettings({ maxTokens: -5 }).maxTokens, 0);
  assert.equal(coerceSettings({}).think, 'auto', 'auto is the default and means "off for op-plans"');
});

test('the reasoning-only card names the mechanism and the fix, like the CORS card', () => {
  const p = reasoningProblem('gemma4-q6:latest', { retried: true, budget: 8192 });
  assert.equal(p.code, 'reasoning-only');
  assert.match(p.help, /message\.thinking/);
  assert.match(p.help, /message\.content/);
  assert.match(p.help, /looked frozen/);
  assert.match(p.help, /think:false/);
  assert.match(p.help, /8192/);
  assert.match(p.help, /ollama pull/);
});
