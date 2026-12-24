/**
 * "even dispite seeing the copilot creating json but it never finishes"
 *
 * ## What was reproduced, and what was not
 *
 * **Reproduced, exactly.** `withTimeout` in `src/ai/ollama.ts` is an *idle*
 * timer — every streamed frame calls `bump()` and re-arms it. That is the
 * right behaviour for a model that is working, and it was a deliberate fix.
 * But on its own it is not a deadline at all: against a fake `/api/chat` that
 * emits one token every 40 ms and never sends `done`, a request made with
 * `timeoutMs: 300` was still running four seconds later, and would have run
 * for ever. A panel watching that request shows JSON arriving and never
 * finishing — the reported symptom, with no error, no timeout and no fallback.
 *
 * That is *not* the budget/truncation class fixed in
 * copilotBudgetTruncation.test.mjs. It is the same code path made reachable by
 * it: raising num_predict from 1500 to 8192 (16384 on the retry) multiplied
 * the wall-clock length of exactly the runs that have nothing to abort on.
 *
 * **Not reproduced.** Whether the user's own model was looping, was simply
 * slow, or was cut off by their own daemon cannot be established from here:
 * no model runs in this environment. What is asserted below is the mechanism,
 * not their session.
 *
 * ## The fix, measured below
 *
 *  1. a total deadline beside the idle one, so a request always ends;
 *  2. a deadline that fires on a stream which already produced text returns
 *     that text instead of discarding it, so a nine-tenths-finished plan
 *     becomes nine-tenths of a diagram rather than "the model could not
 *     answer".
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';

import { ollamaChat, totalDeadlineFor, TOKENS_PER_SEC_FLOOR } from '../src/ai/ollama.ts';
import { planEdit } from '../src/ai/copilot.ts';
import { REASONING_MIN_PREDICT, retryBudget } from '../src/ai/reasoning.ts';
import { blankDoc } from './planCorpus.mjs';

/**
 * A daemon that streams `chunks` one frame at a time and then does one of
 * three things: `after:'forever'` keeps emitting filler and never sends
 * `done`, `after:'silent'` stops emitting but holds the socket open (a wedged
 * daemon), `after:'close'` ends the body.
 */
async function endlessDaemon({ chunks = [], after = 'forever', everyMs = 10, channel = 'content' }) {
  let frames = 0;
  const srv = http.createServer((req, res) => {
    if (req.url === '/api/version') { res.setHeader('content-type', 'application/json'); res.end('{"version":"0.5.7"}'); return; }
    res.setHeader('content-type', 'application/x-ndjson');
    let i = 0;
    const timer = setInterval(() => {
      if (i >= chunks.length && after !== 'forever') {
        clearInterval(timer);
        if (after === 'close') res.end();
        return;
      }
      const tok = i < chunks.length ? chunks[i] : ' ';
      i += 1; frames += 1;
      const message = channel === 'thinking'
        ? { role: 'assistant', content: '', thinking: tok }
        : { role: 'assistant', content: tok };
      res.write(`${JSON.stringify({ model: 'test', message, done: false })}\n`);
    }, everyMs);
    req.on('close', () => clearInterval(timer));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${srv.address().port}`,
    get frames() { return frames; },
    close: () => new Promise((r) => srv.close(r)),
  };
}

const tokenise = (s, n = 8) => s.match(new RegExp(`[\\s\\S]{1,${n}}`, 'g')) ?? [];

/** Four complete ops and a fifth cut off mid-word — what a budget cut looks like. */
const PARTIAL_PLAN = '{"note":"ML pipeline","ops":['
  + '{"op":"add_node","args":{"id":"a","kind":"start","text":"Aircraft device"}},'
  + '{"op":"add_node","args":{"id":"b","kind":"process","text":"IoT Core"}},'
  + '{"op":"add_node","args":{"id":"c","kind":"store","text":"S3 landing zone"}},'
  + '{"op":"connect","args":{"from":"a","to":"b"}},'
  + '{"op":"add_node","args":{"id":"d","kind":"proces';

test('the idle timer alone bounds nothing: a stream that keeps arriving runs for ever', async () => {
  const d = await endlessDaemon({ everyMs: 20, channel: 'thinking' });
  try {
    const race = await Promise.race([
      ollamaChat(d.url, 'llama3.2:3b', 's', 'u', { timeoutMs: 200, autoRetry: false, hardTimeoutMs: 60_000 })
        .then(() => 'resolved'),
      new Promise((r) => setTimeout(() => r('still-running'), 1500)),
    ]);
    // 200 ms of *silence* would abort; 1500 ms of steady tokens does not.
    assert.equal(race, 'still-running');
    assert.ok(d.frames > 20, `the daemon really was streaming (${d.frames} frames)`);
  } finally { await d.close(); }
});

test('the total deadline ends it, and keeps what had already arrived', async () => {
  const d = await endlessDaemon({ chunks: tokenise(PARTIAL_PLAN), everyMs: 5 });
  try {
    const started = Date.now();
    const res = await ollamaChat(d.url, 'llama3.2:3b', 's', 'u', {
      timeoutMs: 30_000, hardTimeoutMs: 700, autoRetry: false,
    });
    const ms = Date.now() - started;
    assert.ok(ms < 5000, `finished in ${ms} ms rather than never`);
    assert.equal(res.ok, true);
    assert.ok(res.text.includes('IoT Core'), 'the streamed prefix survived the deadline');
    assert.match(res.notes.join('\n'), /still streaming after the .*ceiling/);
  } finally { await d.close(); }
});

test('a daemon that simply stops mid-reply keeps its prefix too, instead of failing', async () => {
  const d = await endlessDaemon({ chunks: tokenise(PARTIAL_PLAN), after: 'silent', everyMs: 2 });
  try {
    // The body never ends (the fake closes it, but a real stall does not); the
    // idle timer is what fires here.
    const res = await ollamaChat(d.url, 'llama3.2:3b', 's', 'u', { timeoutMs: 400, autoRetry: false });
    assert.equal(res.ok, true);
    assert.ok(res.text.includes('S3 landing zone'));
  } finally { await d.close(); }
});

test('end to end: a request that never finishes becomes a partial diagram, not a fallback', async () => {
  const d = await endlessDaemon({ chunks: tokenise(PARTIAL_PLAN), everyMs: 5 });
  try {
    const chat = async (system, user) => {
      const r = await ollamaChat(d.url, 'llama3.2:3b', system, user, {
        json: true, timeoutMs: 30_000, hardTimeoutMs: 700, autoRetry: false,
      });
      return r.ok ? { ok: true, text: r.text, notes: r.notes } : { ok: false, code: r.code, message: r.message, notes: r.notes };
    };
    const out = await planEdit({ doc: blankDoc(), instruction: 'a machine learning pipeline on aws', chat });
    assert.equal(out.source, 'model', 'not the rule-based planner');
    // three complete add_nodes and the complete connect; the half-written
    // fifth op is dropped rather than drawn as an empty box.
    assert.equal(out.ops.length, 4);
    assert.deepEqual(out.ops.filter((o) => o.op === 'add_node').map((o) => o.args.text),
      ['Aircraft device', 'IoT Core', 'S3 landing zone']);
    assert.match(out.notes.join('\n'), /still streaming after the .*ceiling/);
    assert.match(out.warnings.join('\n'), /looks cut off/);
  } finally { await d.close(); }
});

test('a deadline that fires on prose, not on a plan, is still reported as a failure', async () => {
  // Otherwise a dead daemon hides behind a parse error. Three characters of
  // "Sure" is not a truncated plan.
  const d = await endlessDaemon({ chunks: ['Sure, '], after: 'silent', everyMs: 2 });
  try {
    const res = await ollamaChat(d.url, 'llama3.2:3b', 's', 'u', { timeoutMs: 300, autoRetry: false });
    assert.equal(res.ok, false);
  } finally { await d.close(); }
});

test('the ceiling is generous enough that no healthy reasoning run can hit it', () => {
  const idle = 180_000;
  // the budget work in copilotBudgetTruncation.test.mjs raised a reasoning
  // reply to 8192 tokens, and its retry to 16384.
  const first = totalDeadlineFor(REASONING_MIN_PREDICT, idle);
  const retry = totalDeadlineFor(retryBudget(REASONING_MIN_PREDICT), idle);
  assert.ok(first >= REASONING_MIN_PREDICT / TOKENS_PER_SEC_FLOOR * 1000);
  // at the 20-30 tok/s this project measured for a local 8B, 8192 tokens is
  // 273-410 s; the ceiling is well past that, and past the retry's too.
  assert.ok(first > 410_000, `${first} ms leaves room for a slow 8B`);
  assert.ok(retry > first);
  // and it is still finite, which is the whole point
  assert.ok(retry <= 1_200_000);
  // it can never be shorter than the idle timeout it sits beside
  assert.ok(totalDeadlineFor(1, 600_000) >= 600_000);
});
