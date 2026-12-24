/**
 * The Anthropic transport against a fake api.anthropic.com.
 *
 * NO LIVE CALL IS MADE. The fake server records the request the transport
 * actually built; every assertion below is either "this is the request the
 * documented API expects" or "this is what the documented response parses to".
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { startFakeAnthropic, deadOrigin } from './fakeCloud.mjs';

const { anthropicChat, probeAnthropic, anthropicBase } = await import('../src/ai/anthropic.ts');

test('the base URL tolerates a bare host, a trailing slash and a stray /v1', () => {
  assert.equal(anthropicBase(''), 'https://api.anthropic.com');
  assert.equal(anthropicBase('https://api.anthropic.com/'), 'https://api.anthropic.com');
  assert.equal(anthropicBase('https://api.anthropic.com/v1'), 'https://api.anthropic.com');
  assert.equal(anthropicBase('gw.example.com'), 'https://gw.example.com', 'https, not http, is assumed for a hosted API');
});

test('a Claude request is POST /v1/messages with x-api-key and the browser opt-in', async () => {
  const srv = await startFakeAnthropic({ reply: 'ready' });
  try {
    const r = await anthropicChat(srv.origin, 'sk-ant-test-123', 'claude-sonnet-4-5', 'SYS', 'USER', { maxTokens: 512, temperature: 0 });
    assert.equal(r.ok, true);
    assert.equal(r.text, 'ready');
    assert.equal(r.model, 'claude-sonnet-4-5');

    const req = srv.requests.find((q) => q.path === '/v1/messages');
    assert.equal(req.method, 'POST');
    assert.equal(req.headers['x-api-key'], 'sk-ant-test-123');
    assert.equal(req.headers['anthropic-version'], '2023-06-01');
    assert.equal(req.headers['anthropic-dangerous-direct-browser-access'], 'true',
      'without this header a browser gets no CORS response at all');
    assert.equal(req.headers.authorization, undefined, 'the key must not also leak into a Bearer header');
    assert.equal(req.headers['content-type'], 'application/json');

    assert.equal(req.body.model, 'claude-sonnet-4-5');
    assert.equal(req.body.max_tokens, 512, 'the reply budget maps onto Anthropic\'s max_tokens');
    assert.equal(req.body.temperature, 0);
    assert.equal(req.body.stream, true);
    assert.equal(req.body.system, 'SYS');
    assert.deepEqual(req.body.messages, [{ role: 'user', content: 'USER' }]);
  } finally {
    await srv.close();
  }
});

test('JSON mode sends no prefill and the transport strips a fence off the reply', async () => {
  const srv = await startFakeAnthropic({ reply: '```json\n{"ops":[],"note":"none"}\n```' });
  try {
    const r = await anthropicChat(srv.origin, 'k', 'claude-sonnet-4-5', 'You edit diagrams.', 'tidy this', { json: true });
    assert.equal(r.ok, true);
    assert.deepEqual(JSON.parse(r.text), { ops: [], note: 'none' }, 'the pipeline gets parseable JSON');

    const req = srv.last();
    assert.deepEqual(req.body.messages, [{ role: 'user', content: 'tidy this' }],
      'ends on a user turn — current models reject an assistant prefill');
    assert.match(req.body.system, /single JSON object/i);
    assert.equal(req.body.response_format, undefined, 'Anthropic has no response_format — sending one would 400');
  } finally {
    await srv.close();
  }
});

test('a bare JSON reply passes through untouched', async () => {
  const srv = await startFakeAnthropic({ reply: '{"ops":[]}' });
  try {
    const r = await anthropicChat(srv.origin, 'k', 'claude-sonnet-4-5', 'SYS', 'USER', { json: true });
    assert.equal(r.text, '{"ops":[]}');
    assert.deepEqual(JSON.parse(r.text), { ops: [] });
  } finally {
    await srv.close();
  }
});

test('tokens stream as they arrive, and thinking never enters the answer', async () => {
  const srv = await startFakeAnthropic({ reply: 'hello world', thinking: 'weighing it up' });
  try {
    const seen = [];
    const thoughts = [];
    const r = await anthropicChat(srv.origin, 'k', 'claude-sonnet-4-5', 'SYS', 'USER', {
      onToken: (d) => seen.push(d),
      onThinking: (d) => thoughts.push(d),
    });
    assert.equal(r.ok, true);
    assert.equal(r.text, 'hello world');
    assert.equal(r.thinking, 'weighing it up');
    assert.ok(seen.length > 1, 'the answer arrived in more than one delta');
    assert.equal(seen.join(''), 'hello world');
    assert.equal(thoughts.join(''), 'weighing it up');
    assert.ok(!r.text.includes('weighing'), 'the chain of thought is not concatenated into the answer');
  } finally {
    await srv.close();
  }
});

test('a reply that is only thinking blocks is named, not reported as garbage', async () => {
  const srv = await startFakeAnthropic({ reply: '', thinking: 'thought about it and stopped' });
  try {
    const r = await anthropicChat(srv.origin, 'k', 'claude-sonnet-4-5', 'SYS', 'USER', {});
    assert.equal(r.ok, false);
    assert.equal(r.code, 'reasoning-only');
    assert.equal(r.thinking, 'thought about it and stopped', 'the reasoning is handed back so a plan inside it can be salvaged');
  } finally {
    await srv.close();
  }
});

test('an error frame after a 200 is surfaced as a server error', async () => {
  const srv = await startFakeAnthropic({ reply: '', midStreamError: 'Overloaded' });
  try {
    const r = await anthropicChat(srv.origin, 'k', 'claude-sonnet-4-5', 'SYS', 'USER', {});
    assert.equal(r.ok, false);
    assert.equal(r.code, 'server-error');
    assert.equal(r.message, 'Overloaded');
  } finally {
    await srv.close();
  }
});

test('401 blames the key; 429 explicitly does not', async () => {
  const unauth = await startFakeAnthropic({
    status: 401,
    errorBody: JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }),
  });
  try {
    const r = await anthropicChat(unauth.origin, 'sk-ant-wrong', 'claude-sonnet-4-5', 'S', 'U', {});
    assert.equal(r.ok, false);
    assert.equal(r.code, 'unauthorized');
    assert.match(r.problem.help, /sk-ant-/);
    assert.match(r.problem.help, /invalid x-api-key/);
  } finally {
    await unauth.close();
  }

  const limited = await startFakeAnthropic({
    status: 429,
    errorBody: JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'rate limited' } }),
  });
  try {
    const r = await anthropicChat(limited.origin, 'sk-ant-ok', 'claude-sonnet-4-5', 'S', 'U', {});
    assert.equal(r.code, 'rate-limit');
    assert.match(r.problem.help, /The key works/);
  } finally {
    await limited.close();
  }
});

test('an unreachable host is the CORS/offline diagnosis, with Anthropic-specific advice', async () => {
  const gone = await deadOrigin();
  const r = await anthropicChat(gone, 'k', 'claude-sonnet-4-5', 'S', 'U', {});
  assert.equal(r.ok, false);
  assert.equal(r.code, 'cors');
  assert.match(r.problem.help, /anthropic-dangerous-direct-browser-access/);
});

test('a missing key and a missing model fail before any request is sent', async () => {
  const srv = await startFakeAnthropic({});
  try {
    const noKey = await anthropicChat(srv.origin, '   ', 'claude-sonnet-4-5', 'S', 'U', {});
    assert.equal(noKey.ok, false);
    assert.equal(noKey.code, 'unauthorized');
    const noModel = await anthropicChat(srv.origin, 'k', '', 'S', 'U', {});
    assert.equal(noModel.code, 'no-model');
    assert.equal(srv.requests.length, 0, 'nothing was put on the wire');
  } finally {
    await srv.close();
  }
});

test('the probe lists the models the key can see', async () => {
  const srv = await startFakeAnthropic({});
  try {
    const p = await probeAnthropic(srv.origin, 'sk-ant-test');
    assert.equal(p.ok, true);
    assert.deepEqual(p.models, ['claude-sonnet-4-5', 'claude-haiku-4-5']);
    const req = srv.last();
    assert.equal(req.method, 'GET');
    assert.equal(req.path, '/v1/models');
    assert.equal(req.headers['x-api-key'], 'sk-ant-test');
    assert.equal(req.headers['anthropic-dangerous-direct-browser-access'], 'true');
  } finally {
    await srv.close();
  }

  const empty = await probeAnthropic('https://api.anthropic.com', '');
  assert.equal(empty.ok, false);
  assert.equal(empty.problem.code, 'unauthorized');
  assert.match(empty.problem.help, /ANTHROPIC_API_KEY/);
});

test('a 401 from the probe is a key diagnosis, not a model list', async () => {
  const srv = await startFakeAnthropic({ status: 401, errorBody: '{"error":{"message":"invalid x-api-key"}}' });
  try {
    const p = await probeAnthropic(srv.origin, 'sk-ant-bad');
    assert.equal(p.ok, false);
    assert.deepEqual(p.models, []);
    assert.equal(p.problem.code, 'unauthorized');
  } finally {
    await srv.close();
  }
});

// ── anthropic-workspace-id ────────────────────────────────────
test('a workspace id, when set, rides on both the probe and the messages call', async () => {
  const srv = await startFakeAnthropic({ reply: 'ready' });
  try {
    await anthropicChat(srv.origin, 'sk-ant-test', 'claude-sonnet-4-5', 'S', 'U', {}, 'wrkspc-abc123');
    const msgReq = srv.requests.find((q) => q.path === '/v1/messages');
    assert.equal(msgReq.headers['anthropic-workspace-id'], 'wrkspc-abc123');

    await probeAnthropic(srv.origin, 'sk-ant-test', 8000, 'wrkspc-abc123');
    const modelsReq = srv.requests.find((q) => q.path === '/v1/models');
    assert.equal(modelsReq.headers['anthropic-workspace-id'], 'wrkspc-abc123');
  } finally {
    await srv.close();
  }
});

test('no workspace id means the header is omitted entirely, not sent empty', async () => {
  const srv = await startFakeAnthropic({ reply: 'ready' });
  try {
    await anthropicChat(srv.origin, 'sk-ant-test', 'claude-sonnet-4-5', 'S', 'U', {});
    const req = srv.last();
    assert.equal('anthropic-workspace-id' in req.headers, false);

    await anthropicChat(srv.origin, 'sk-ant-test', 'claude-sonnet-4-5', 'S', 'U', {}, '   ');
    assert.equal('anthropic-workspace-id' in srv.last().headers, false, 'a blank/whitespace id is also omitted');
  } finally {
    await srv.close();
  }
});

test('a key that is not scoped to a workspace gets an actionable, named error', async () => {
  const srv = await startFakeAnthropic({
    status: 400,
    errorBody: JSON.stringify({
      type: 'error',
      error: {
        type: 'invalid_request_error',
        message: 'This API key is not scoped to a workspace, so this request must include the anthropic-workspace-id header',
      },
    }),
  });
  try {
    const r = await anthropicChat(srv.origin, 'sk-ant-admin', 'claude-sonnet-4-5', 'S', 'U', {});
    assert.equal(r.ok, false);
    assert.equal(r.code, 'workspace-required');
    assert.match(r.problem.help, /Workspace ID in Model settings/);
    assert.match(r.problem.help, /workspace-scoped key/);
  } finally {
    await srv.close();
  }
});
