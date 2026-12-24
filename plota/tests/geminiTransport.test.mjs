/**
 * The Gemini transport against a fake generativelanguage.googleapis.com.
 *
 * NO LIVE CALL IS MADE — the host is never contacted; a loopback server records
 * the request and answers with the documented response shape.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { startFakeGemini, deadOrigin } from './fakeCloud.mjs';

const { geminiChat, probeGemini, geminiBase } = await import('../src/ai/gemini.ts');

test('the base URL defaults to /v1beta and keeps an explicit version', () => {
  assert.equal(geminiBase(''), 'https://generativelanguage.googleapis.com/v1beta');
  assert.equal(geminiBase('https://generativelanguage.googleapis.com'), 'https://generativelanguage.googleapis.com/v1beta');
  assert.equal(geminiBase('https://generativelanguage.googleapis.com/v1beta/'), 'https://generativelanguage.googleapis.com/v1beta');
  assert.equal(geminiBase('https://proxy.test/v1'), 'https://proxy.test/v1', 'an explicit version is left alone');
});

test('a Gemini request is :streamGenerateContent?alt=sse with the key in a header', async () => {
  const srv = await startFakeGemini({ reply: 'ready' });
  try {
    const r = await geminiChat(`${srv.origin}/v1beta`, 'AIza-test-123', 'gemini-2.5-flash', 'SYS', 'USER', { maxTokens: 2048, temperature: 0 });
    assert.equal(r.ok, true);
    assert.equal(r.text, 'ready');
    assert.equal(r.model, 'gemini-2.5-flash');

    const req = srv.last();
    assert.equal(req.method, 'POST');
    assert.equal(req.path, '/v1beta/models/gemini-2.5-flash:streamGenerateContent');
    assert.equal(req.query.alt, 'sse', 'without alt=sse Google answers with a JSON array, not an event stream');
    assert.equal(req.headers['x-goog-api-key'], 'AIza-test-123');
    // A key in the query string ends up in history, referrers and access logs.
    assert.equal(req.query.key, undefined);

    assert.deepEqual(req.body.contents, [{ role: 'user', parts: [{ text: 'USER' }] }]);
    assert.deepEqual(req.body.systemInstruction, { parts: [{ text: 'SYS' }] });
    assert.equal(req.body.generationConfig.maxOutputTokens, 2048, 'the budget maps onto maxOutputTokens');
    assert.equal(req.body.generationConfig.max_tokens, undefined);
    assert.equal(req.body.generationConfig.temperature, 0);
    assert.equal(req.body.generationConfig.responseMimeType, undefined);
  } finally {
    await srv.close();
  }
});

test('JSON mode is responseMimeType, and a "models/" prefix is accepted', async () => {
  const srv = await startFakeGemini({ reply: '{"ops":[]}' });
  try {
    const r = await geminiChat(`${srv.origin}/v1beta`, 'k', 'models/gemini-2.5-pro', 'SYS', 'USER', { json: true });
    assert.equal(r.ok, true);
    assert.deepEqual(JSON.parse(r.text), { ops: [] });
    assert.equal(r.model, 'gemini-2.5-pro', 'the prefix is normalised away');
    const req = srv.last();
    assert.equal(req.path, '/v1beta/models/gemini-2.5-pro:streamGenerateContent');
    assert.equal(req.body.generationConfig.responseMimeType, 'application/json');
    assert.equal(req.body.response_format, undefined, 'that is the OpenAI switch and Gemini would ignore it');
  } finally {
    await srv.close();
  }
});

test('tokens stream, and parts marked thought:true stay out of the answer', async () => {
  const srv = await startFakeGemini({ reply: 'hello world', thinking: 'planning' });
  try {
    const seen = [];
    const thoughts = [];
    const r = await geminiChat(`${srv.origin}/v1beta`, 'k', 'gemini-2.5-flash', 'SYS', 'USER', {
      onToken: (d) => seen.push(d),
      onThinking: (d) => thoughts.push(d),
    });
    assert.equal(r.ok, true);
    assert.equal(r.text, 'hello world');
    assert.equal(r.thinking, 'planning');
    assert.ok(seen.length > 1);
    assert.equal(seen.join(''), 'hello world');
    assert.equal(thoughts.join(''), 'planning');
  } finally {
    await srv.close();
  }
});

test('MAX_TOKENS is reported as a note when there is still text, and as an error when there is not', async () => {
  const partial = await startFakeGemini({ reply: '{"ops":[', finishReason: 'MAX_TOKENS' });
  try {
    const r = await geminiChat(`${partial.origin}/v1beta`, 'k', 'gemini-2.5-flash', 'S', 'U', {});
    assert.equal(r.ok, true, 'a truncated but present reply is still worth salvaging downstream');
    assert.match(r.notes.join(' '), /maxOutputTokens/);
  } finally {
    await partial.close();
  }

  const nothing = await startFakeGemini({ reply: '', finishReason: 'SAFETY' });
  try {
    const r = await geminiChat(`${nothing.origin}/v1beta`, 'k', 'gemini-2.5-flash', 'S', 'U', {});
    assert.equal(r.ok, false);
    assert.equal(r.code, 'server-error');
    assert.match(r.message, /SAFETY/);
  } finally {
    await nothing.close();
  }
});

test('a bad key is reported with Google\'s own words, whichever status it uses', async () => {
  // Gemini answers an invalid key with 400 INVALID_ARGUMENT at least as often
  // as with 401, so the raw detail is what identifies it.
  const bad = await startFakeGemini({
    status: 400,
    errorBody: JSON.stringify({ error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT' } }),
  });
  try {
    const r = await geminiChat(`${bad.origin}/v1beta`, 'AIza-wrong', 'gemini-2.5-flash', 'S', 'U', {});
    assert.equal(r.ok, false);
    assert.equal(r.code, 'http');
    assert.match(r.problem.help, /API key not valid/);
  } finally {
    await bad.close();
  }

  const forbidden = await startFakeGemini({ status: 403, errorBody: '{"error":{"message":"PERMISSION_DENIED"}}' });
  try {
    const r = await geminiChat(`${forbidden.origin}/v1beta`, 'AIza-wrong', 'gemini-2.5-flash', 'S', 'U', {});
    assert.equal(r.code, 'unauthorized');
    assert.match(r.problem.help, /AIza/, 'names the key prefix Google uses');
  } finally {
    await forbidden.close();
  }
});

test('429 is a quota diagnosis, not a key diagnosis', async () => {
  const srv = await startFakeGemini({ status: 429, errorBody: '{"error":{"message":"Quota exceeded"}}' });
  try {
    const r = await geminiChat(`${srv.origin}/v1beta`, 'k', 'gemini-2.5-flash', 'S', 'U', {});
    assert.equal(r.code, 'rate-limit');
    assert.match(r.problem.help, /The key works/);
    assert.match(r.problem.help, /Quota exceeded/);
  } finally {
    await srv.close();
  }
});

test('an unreachable host is the CORS/offline diagnosis', async () => {
  const gone = await deadOrigin();
  const r = await geminiChat(`${gone}/v1beta`, 'k', 'gemini-2.5-flash', 'S', 'U', {});
  assert.equal(r.ok, false);
  assert.equal(r.code, 'cors');
  assert.match(r.problem.help, /aistudio\.google\.com/, 'points at a page that proves whether the host is blocked');
});

test('a missing key and a missing model fail before any request is sent', async () => {
  const srv = await startFakeGemini({});
  try {
    const noKey = await geminiChat(`${srv.origin}/v1beta`, '', 'gemini-2.5-flash', 'S', 'U', {});
    assert.equal(noKey.code, 'unauthorized');
    const noModel = await geminiChat(`${srv.origin}/v1beta`, 'k', '  ', 'S', 'U', {});
    assert.equal(noModel.code, 'no-model');
    assert.equal(srv.requests.length, 0);
  } finally {
    await srv.close();
  }
});

test('the probe lists only the models that can generate content', async () => {
  const srv = await startFakeGemini({});
  try {
    const p = await probeGemini(`${srv.origin}/v1beta`, 'AIza-test');
    assert.equal(p.ok, true);
    assert.deepEqual(p.models, ['gemini-2.5-flash', 'gemini-2.5-pro'], 'the embedder is dropped — picking it would 400');
    const req = srv.last();
    assert.equal(req.method, 'GET');
    assert.equal(req.path, '/v1beta/models');
    assert.equal(req.headers['x-goog-api-key'], 'AIza-test');
    assert.equal(req.query.key, undefined);
  } finally {
    await srv.close();
  }

  const empty = await probeGemini('https://generativelanguage.googleapis.com/v1beta', '');
  assert.equal(empty.ok, false);
  assert.match(empty.problem.help, /GEMINI_API_KEY/);
});
