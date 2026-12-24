/**
 * The Ollama transport, driven against a fake daemon (tests/fakeOllama.mjs)
 * that speaks the real wire format: /api/version, /api/tags and a streaming
 * NDJSON /api/chat.
 *
 * This also runs the full copilot pipeline — plan → validate → retry with the
 * validation errors → rule-based fallback — with Ollama as the chat function,
 * which is exactly how the app wires it.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { startFakeOllama } from './fakeOllama.mjs';
import { detectOllama, ollamaChat, probeOllamaAt } from '../src/ai/ollama.ts';
import { planEdit } from '../src/ai/copilot.ts';
import { applyPlan } from '../src/ai/ops.ts';
import { messyDoc } from '../src/ai/fixtures.ts';

const withServer = async (opts, fn) => {
  const srv = await startFakeOllama(opts);
  try {
    return await fn(srv);
  } finally {
    await srv.close();
  }
};

test('probing a running daemon returns its version and model list', async () => {
  await withServer({}, async (srv) => {
    const probe = await probeOllamaAt(srv.url);
    assert.equal(probe.ok, true);
    assert.equal(probe.version, '0.5.7');
    assert.equal(probe.structured, true, '0.5.7 supports server-side JSON schemas');
    assert.deepEqual(probe.models.map((m) => m.name), [
      'llama3.2:3b',
      'nomic-embed-text:latest',
      'qwen2.5:7b-instruct',
    ]);
    assert.equal(probe.models[0].parameterSize, '3.2B');
  });
});

test('an old daemon with no /api/version degrades to plain json mode', async () => {
  await withServer({ version: '' }, async (srv) => {
    const probe = await probeOllamaAt(srv.url);
    assert.equal(probe.ok, true);
    assert.equal(probe.version, '');
    assert.equal(probe.structured, false);
    assert.ok(probe.models.length);
  });
});

test('detection walks the candidate urls and reports the one that answered', async () => {
  await withServer({}, async (srv) => {
    const probe = await detectOllama(['http://127.0.0.1:1', srv.url]);
    assert.equal(probe.ok, true);
    assert.equal(probe.baseUrl, srv.url);
  });
});

test('nothing listening anywhere is reported as offline, not as a crash', async () => {
  const probe = await detectOllama(['http://127.0.0.1:1', 'http://127.0.0.1:2'], 1200);
  assert.equal(probe.ok, false);
  assert.equal(probe.problem.code, 'offline');
  assert.match(probe.problem.help, /ollama serve/);
});

test('a generation streams token by token and the deltas rebuild the reply', async () => {
  const reply = '{"note":"Adds a retry loop.","ops":[{"op":"tidy","args":{}}]}';
  await withServer({ reply, tokenDelayMs: 1 }, async (srv) => {
    const seen = [];
    const res = await ollamaChat(srv.url, 'llama3.2:3b', 'SYS', 'USER', {
      json: true,
      onToken: (delta, whole) => seen.push([delta, whole.length]),
    });
    assert.equal(res.ok, true);
    assert.equal(res.text, reply);
    assert.ok(seen.length > 3, `expected several deltas, got ${seen.length}`);
    assert.equal(seen[seen.length - 1][1], reply.length, 'the accumulator ends at the full reply');
    assert.ok(seen.every(([d]) => d.length > 0));

    const sent = srv.requests.find((r) => r.path === '/api/chat');
    assert.equal(sent.body.stream, true);
    assert.equal(sent.body.model, 'llama3.2:3b');
    assert.equal(sent.body.format, 'json');
    assert.equal(sent.body.messages[0].role, 'system');
    assert.equal(sent.body.messages[1].content, 'USER');
  });
});

test('a JSON schema is sent when the caller supplies one', async () => {
  await withServer({}, async (srv) => {
    await ollamaChat(srv.url, 'llama3.2:3b', 's', 'u', {
      json: true,
      schema: { type: 'object', properties: { ops: { type: 'array' } } },
    });
    const sent = srv.requests.find((r) => r.path === '/api/chat');
    assert.equal(sent.body.format.type, 'object');
  });
});

test('calling with no model chosen is a clear message, not a request', async () => {
  await withServer({}, async (srv) => {
    const res = await ollamaChat(srv.url, '', 's', 'u');
    assert.equal(res.ok, false);
    assert.equal(res.code, 'no-model');
    assert.equal(srv.requests.some((r) => r.path === '/api/chat'), false);
  });
});

test('a daemon error (model not pulled) comes back with the daemon\'s own words', async () => {
  await withServer({ failChat: true }, async (srv) => {
    const res = await ollamaChat(srv.url, 'mistral-large:latest', 's', 'u');
    assert.equal(res.ok, false);
    assert.match(res.message, /try pulling it first/);
  });
});

test('an empty stream is reported rather than silently returning nothing', async () => {
  await withServer({ reply: '' }, async (srv) => {
    const res = await ollamaChat(srv.url, 'llama3.2:3b', 's', 'u');
    assert.equal(res.ok, false);
    assert.equal(res.code, 'empty');
    assert.match(res.message, /returned no text/);
  });
});

// ── the whole pipeline, over the wire ─────────────────────────
const asChat = (url, model) => async (system, user) => {
  const r = await ollamaChat(url, model, system, user, { json: true });
  return r.ok ? { ok: true, text: r.text } : { ok: false, code: r.code, message: r.message };
};

test('an op plan from Ollama is validated and applies cleanly', async () => {
  const reply = JSON.stringify({
    note: 'Adds a retry loop after the certificate check.',
    ops: [
      { op: 'add_node', args: { id: 'retry', kind: 'process', text: 'Retry The Check', x: 700, y: 440 } },
      { op: 'connect', args: { from: 'n_d', to: 'retry', label: 'No', styleKey: 'fail' } },
      { op: 'connect', args: { from: 'retry', to: 'n_validate', label: 'Retry', styleKey: 'retry' } },
    ],
  });
  await withServer({ reply, tokenDelayMs: 0 }, async (srv) => {
    const doc = messyDoc();
    const out = await planEdit({
      doc,
      instruction: 'add a retry loop after the certificate check',
      chat: asChat(srv.url, 'llama3.2:3b'),
    });
    assert.equal(out.source, 'model');
    assert.equal(out.ops.length, 3);
    const { doc: after, result } = applyPlan(doc, out.ops);
    assert.equal(result.addedNodes.length, 1);
    assert.equal(after.nodes[result.addedNodes[0]].text, 'Retry The Check');
  });
});

test('a chatty, invalid first answer is retried with the validation errors', async () => {
  let call = 0;
  const reply = () => {
    call += 1;
    return call === 1
      ? 'Certainly! ```json\n{"ops":[{"op":"add_edge","args":{"from":"n_start","to":"ghost"}}]}\n```'
      : '{"ops":[{"op":"connect","args":{"from":"n_start","to":"n_orphan","label":"Fallback"}}]}';
  };
  await withServer({ reply, tokenDelayMs: 0 }, async (srv) => {
    const out = await planEdit({
      doc: messyDoc(),
      instruction: 'connect the leftovers',
      chat: asChat(srv.url, 'llama3.2:3b'),
    });
    assert.equal(out.source, 'model');
    assert.equal(call, 2, 'exactly one retry');
    assert.equal(out.attempts.length, 1);
    // "add_edge" resolves to "connect"; the reply still fails on "ghost".
    assert.match(out.attempts[0].errors.join('\n'), /unknown node id "ghost"/);
    const chats = srv.requests.filter((r) => r.path === '/api/chat');
    assert.match(chats[1].body.messages[1].content, /failed validation/);
    assert.match(chats[1].body.messages[1].content, /unknown node id "ghost"/);
    assert.equal(out.ops[0].op, 'connect');
  });
});

test('a model that never returns valid ops falls back to the rule planner', async () => {
  await withServer({ reply: 'I am a chatbot and I refuse to emit JSON.', tokenDelayMs: 0 }, async (srv) => {
    const out = await planEdit({
      doc: messyDoc(),
      instruction: 'tidy the layout',
      chat: asChat(srv.url, 'llama3.2:3b'),
    });
    assert.equal(out.source, 'deterministic');
    assert.ok(out.ops.length, 'the rules still produced a plan');
    assert.match(out.notes.join(' '), /failed validation/);
  });
});

test('an unreachable daemon mid-conversation falls back instead of throwing', async () => {
  const srv = await startFakeOllama({});
  const chat = asChat(srv.url, 'llama3.2:3b');
  await srv.close();
  const out = await planEdit({ doc: messyDoc(), instruction: 'tidy the layout', chat });
  assert.equal(out.source, 'deterministic');
  assert.match(out.notes.join(' '), /could not answer/i);
});
