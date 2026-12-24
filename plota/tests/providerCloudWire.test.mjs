/**
 * The hosted providers, wire shape first.
 *
 * NO LIVE API CALL IS MADE ANYWHERE IN THIS FILE (or in any test in this repo):
 * this container has no keys and the egress proxy blocks those hosts. What is
 * proved here is the part that is provable offline and is also the part that
 * actually breaks — the exact JSON body, the exact headers and the exact
 * parsing of a recorded-shape response for each of the four APIs.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

const P = await import('../src/ai/providers.ts');

// ── registry ──────────────────────────────────────────────────
test('the four hosted providers are first-class ids, not a base-URL trick', () => {
  for (const id of ['anthropic', 'openai', 'groq', 'gemini']) {
    assert.ok(P.PROVIDER_IDS.includes(id), `${id} is a ProviderId`);
    assert.ok(P.isCloudProvider(id), `${id} is a cloud provider`);
    assert.ok(P.PROVIDERS.some((p) => p.id === id), `${id} has a picker entry`);
    assert.ok(P.providerDef(id).label.length > 2);
  }
  // the pre-existing ids are untouched
  for (const id of ['none', 'ollama', 'openai-compatible', 'webllm']) {
    assert.ok(P.PROVIDER_IDS.includes(id));
    assert.equal(P.isCloudProvider(id), false);
  }
});

test('each preset names its endpoint, its default model, a model list and its key', () => {
  const want = {
    anthropic: { base: 'https://api.anthropic.com', wire: 'anthropic', prefix: 'sk-ant-', key: 'ANTHROPIC_API_KEY' },
    openai: { base: 'https://api.openai.com/v1', wire: 'openai', prefix: 'sk-', key: 'OPENAI_API_KEY' },
    groq: { base: 'https://api.groq.com/openai/v1', wire: 'openai', prefix: 'gsk_', key: 'GROQ_API_KEY' },
    gemini: { base: 'https://generativelanguage.googleapis.com/v1beta', wire: 'gemini', prefix: 'AIza', key: 'GEMINI_API_KEY' },
  };
  for (const [id, w] of Object.entries(want)) {
    const preset = P.CLOUD_PRESETS[id];
    assert.equal(preset.baseUrl, w.base, `${id} base URL`);
    assert.equal(preset.wire, w.wire, `${id} wire format`);
    assert.equal(preset.keyPrefix, w.prefix);
    assert.equal(preset.keyName, w.key);
    assert.ok(preset.models.length >= 3, `${id} offers a short model list`);
    assert.ok(preset.models.includes(preset.defaultModel), `${id} default model is in its own list`);
    assert.match(preset.keyUrl, /^https:\/\//);
  }
  // OpenAI and Groq are the SAME dialect — that is why they share a transport.
  assert.equal(P.CLOUD_PRESETS.openai.wire, P.CLOUD_PRESETS.groq.wire);
});

// ── settings & keys ───────────────────────────────────────────
test('settings saved before the hosted providers existed still load', () => {
  const legacy = { provider: 'ollama', ollamaModel: 'llama3.2:3b' };
  const s = P.coerceSettings(legacy);
  assert.deepEqual(Object.keys(s.cloud).sort(), ['anthropic', 'gemini', 'groq', 'openai']);
  for (const id of P.CLOUD_PROVIDER_IDS) {
    assert.deepEqual(s.cloud[id], { key: '', model: '', baseUrl: '', workspaceId: '' });
  }
  assert.equal(s.provider, 'ollama', 'the old choice survives');
});

test('a stored cloud account round-trips, and junk in it cannot throw', () => {
  const raw = {
    provider: 'anthropic',
    cloud: {
      anthropic: { key: '  sk-ant-api03-abc  ', model: 'claude-haiku-4-5', baseUrl: 'https://gw.example.com/' },
      groq: 42,
      gemini: { key: null, model: ['nope'] },
      nonsense: { key: 'x' },
    },
  };
  const s = P.coerceSettings(raw);
  assert.equal(s.provider, 'anthropic');
  assert.equal(s.cloud.anthropic.key, 'sk-ant-api03-abc', 'trimmed');
  assert.equal(s.cloud.anthropic.baseUrl, 'https://gw.example.com', 'trailing slash removed');
  assert.deepEqual(s.cloud.groq, { key: '', model: '', baseUrl: '', workspaceId: '' });
  assert.deepEqual(s.cloud.gemini, { key: '', model: '', baseUrl: '', workspaceId: '' });
  assert.equal(s.cloud.nonsense, undefined);
});

test('cloudAccount fills the preset in where the user left blanks', () => {
  const s = P.coerceSettings({ cloud: { gemini: { key: 'AIza-x' } } });
  const acc = P.cloudAccount(s, 'gemini');
  assert.equal(acc.key, 'AIza-x');
  assert.equal(acc.model, 'gemini-2.5-flash');
  assert.equal(acc.baseUrl, 'https://generativelanguage.googleapis.com/v1beta');

  const over = P.coerceSettings({ cloud: { gemini: { key: 'k', model: 'gemini-2.5-pro', baseUrl: 'https://proxy.test/v1beta' } } });
  assert.equal(P.cloudAccount(over, 'gemini').model, 'gemini-2.5-pro');
  assert.equal(P.cloudAccount(over, 'gemini').baseUrl, 'https://proxy.test/v1beta');
});

test('a key is echoed back masked — never in full', () => {
  assert.equal(P.maskKey(''), 'not set');
  assert.equal(P.maskKey('   '), 'not set');
  assert.equal(P.maskKey('sk-short'), '••••••••');
  const full = 'sk-ant-api03-0123456789abcdefSECRETMIDDLE9876';
  const masked = P.maskKey(full);
  assert.ok(!masked.includes('SECRETMIDDLE'), 'the middle of the key never appears');
  assert.ok(!masked.includes(full));
  assert.ok(masked.startsWith('sk-ant'), 'enough prefix to tell which vendor it is for');
  assert.ok(masked.includes('9876'), 'enough suffix to tell two keys apart');
  assert.match(masked, /45 chars/);
});

// ── OpenAI / Groq body ────────────────────────────────────────
test('the reply budget lands on the parameter each OpenAI-family model accepts', () => {
  assert.equal(P.openAiTokenParam('gpt-4o'), 'max_tokens');
  assert.equal(P.openAiTokenParam('llama-3.3-70b-versatile'), 'max_tokens');
  assert.equal(P.openAiTokenParam('qwen2.5-7b-instruct'), 'max_tokens');
  // These 400 on max_tokens: "Use 'max_completion_tokens' instead."
  assert.equal(P.openAiTokenParam('gpt-5.1'), 'max_completion_tokens');
  assert.equal(P.openAiTokenParam('gpt-5-mini'), 'max_completion_tokens');
  assert.equal(P.openAiTokenParam('o4-mini'), 'max_completion_tokens');
  assert.equal(P.openAiTokenParam('o3'), 'max_completion_tokens');
  // and a Groq model that merely starts with "openai/" must not be caught
  assert.equal(P.openAiTokenParam('openai/gpt-oss-120b'), 'max_tokens');

  const modern = P.openAiChatBody('gpt-5.1', 'SYS', 'USER', { maxTokens: 3000, temperature: 0.2 });
  assert.equal(modern.max_completion_tokens, 3000);
  assert.equal(modern.max_tokens, undefined);
  assert.equal('temperature' in modern, false, 'these models only accept the default temperature');

  const classic = P.openAiChatBody('llama-3.3-70b-versatile', 'SYS', 'USER', { maxTokens: 3000, temperature: 0.2 });
  assert.equal(classic.max_tokens, 3000);
  assert.equal(classic.max_completion_tokens, undefined);
  assert.equal(classic.temperature, 0.2);
});

test('OpenAI json_object mode always has the word "json" in the messages', () => {
  const body = P.openAiChatBody('gpt-4o', 'You edit diagrams.', 'add a retry loop', { json: true });
  assert.deepEqual(body.response_format, { type: 'json_object' });
  // OpenAI 400s the request otherwise: "'messages' must contain the word 'json'".
  const joined = body.messages.map((m) => m.content).join(' ');
  assert.match(joined, /json/i);

  const already = P.openAiChatBody('gpt-4o', 'Reply as JSON only.', 'go', { json: true });
  assert.equal(already.messages[0].content, 'Reply as JSON only.', 'no nagging when the prompt already says it');

  const off = P.openAiChatBody('gpt-4o', 'You edit diagrams.', 'go');
  assert.equal(off.response_format, undefined);
  assert.equal(off.messages[0].content, 'You edit diagrams.');
});

// ── Anthropic ─────────────────────────────────────────────────
test('Anthropic headers are x-api-key + version + the browser opt-in', () => {
  const h = P.anthropicHeaders('  sk-ant-abc  ');
  assert.deepEqual(h, {
    'content-type': 'application/json',
    'x-api-key': 'sk-ant-abc',
    'anthropic-version': '2023-06-01',
    'anthropic-dangerous-direct-browser-access': 'true',
  });
  assert.equal(h.authorization, undefined, 'Anthropic does not use a Bearer token');
});

test('the Anthropic body puts system at the top level and max_tokens on the wire', () => {
  const b = P.anthropicChatBody('claude-sonnet-4-5', 'SYS', 'USER', { maxTokens: 4096, temperature: 0.3 });
  assert.equal(b.model, 'claude-sonnet-4-5');
  assert.equal(b.system, 'SYS');
  assert.equal(b.max_tokens, 4096);
  assert.equal(b.temperature, 0.3);
  assert.equal(b.stream, true);
  assert.deepEqual(b.messages, [{ role: 'user', content: 'USER' }]);
  // there is no response_format in this API at all
  assert.equal(b.response_format, undefined);
  assert.equal(P.anthropicChatBody('m', 's', 'u').max_tokens, P.DEFAULT_NUM_PREDICT);
});

test('Anthropic JSON mode is a system rule, never an assistant prefill (current models 400 on one)', () => {
  const b = P.anthropicChatBody('claude-sonnet-4-5', 'SYS', 'USER', { json: true });
  assert.deepEqual(b.messages, [{ role: 'user', content: 'USER' }]);
  assert.equal(b.messages.at(-1).role, 'user', 'the conversation ends on a user turn');
  assert.match(b.system, /^SYS/);
  assert.match(b.system, /single JSON object/i);
});

test('extractJsonObject lifts the object out of a fence or a line of preamble', () => {
  assert.equal(P.extractJsonObject('{"ops":[]}'), '{"ops":[]}');
  assert.equal(P.extractJsonObject('```json\n{"ops":[]}\n```'), '{"ops":[]}');
  assert.equal(P.extractJsonObject('Here is the plan:\n{"ops":[{"a":1}]}\nDone.'), '{"ops":[{"a":1}]}');
  assert.equal(P.extractJsonObject('no json here'), 'no json here');
});

test('an Anthropic SSE stream assembles across arbitrary buffer splits', () => {
  const frames = [
    { type: 'message_start', message: { id: 'msg_1', model: 'claude-sonnet-4-5' } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '"ops"' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: ':[]}' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
    { type: 'message_stop' },
  ];
  const wire = frames.map((f) => `event: ${f.type}\ndata: ${JSON.stringify(f)}\n\n`).join('');

  let buf = '';
  let text = '';
  let done = false;
  for (const ch of wire) {
    buf += ch;
    const { events, rest } = P.parseAnthropicSse(buf);
    buf = rest;
    for (const ev of events) { text += ev.text; if (ev.done) done = true; }
  }
  assert.equal(text, '"ops":[]}');
  assert.equal(done, true, 'message_stop ends the stream');
});

test('Anthropic thinking deltas stay out of the answer channel', () => {
  const line = (o) => `data: ${JSON.stringify(o)}`;
  const th = P.anthropicEvent(line({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'let me see' } }));
  assert.equal(th.text, '');
  assert.equal(th.thinking, 'let me see');
  const tx = P.anthropicEvent(line({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'hi' } }));
  assert.equal(tx.text, 'hi');
  assert.equal(tx.thinking, undefined);
});

test('an Anthropic error frame mid-stream is surfaced, and junk lines are ignored', () => {
  const err = P.anthropicEvent('data: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}');
  assert.equal(err.done, true);
  assert.equal(err.error, 'Overloaded');
  assert.equal(P.anthropicEvent('data: {not json'), undefined);
  assert.equal(P.anthropicEvent('event: ping'), undefined, 'event: lines carry no payload');
  assert.equal(P.anthropicEvent(''), undefined);
});

test('a non-streaming Anthropic Message parses into answer and thinking', () => {
  const raw = {
    id: 'msg_01',
    type: 'message',
    role: 'assistant',
    model: 'claude-sonnet-4-5',
    content: [
      { type: 'thinking', thinking: 'the node is unlabelled' },
      { type: 'text', text: '{"ops":[]}' },
    ],
    stop_reason: 'end_turn',
    usage: { input_tokens: 10, output_tokens: 5 },
  };
  const r = P.anthropicReply(raw);
  assert.equal(r.text, '{"ops":[]}');
  assert.equal(r.thinking, 'the node is unlabelled');
  assert.deepEqual(P.anthropicReply(null), { text: '', thinking: '' });
  assert.deepEqual(P.anthropicReply({ content: 'nope' }), { text: '', thinking: '' });
});

test('GET /v1/models is parsed into ids', () => {
  const raw = {
    data: [
      { type: 'model', id: 'claude-sonnet-4-5', display_name: 'Claude Sonnet 4.5' },
      { type: 'model', id: 'claude-haiku-4-5' },
      { nope: true },
    ],
    has_more: false,
  };
  assert.deepEqual(P.parseAnthropicModels(raw), ['claude-sonnet-4-5', 'claude-haiku-4-5']);
  assert.deepEqual(P.parseAnthropicModels({}), []);
  assert.deepEqual(P.parseAnthropicModels('x'), []);
});

// ── Gemini ────────────────────────────────────────────────────
test('the Gemini key travels in a header, not the URL', () => {
  assert.deepEqual(P.geminiHeaders(' AIza-secret '), {
    'content-type': 'application/json',
    'x-goog-api-key': 'AIza-secret',
  });
});

test('the Gemini body uses contents/systemInstruction and maxOutputTokens', () => {
  const b = P.geminiChatBody('SYS', 'USER', { maxTokens: 2048, temperature: 0.4 });
  assert.deepEqual(b.contents, [{ role: 'user', parts: [{ text: 'USER' }] }]);
  assert.deepEqual(b.systemInstruction, { parts: [{ text: 'SYS' }] });
  assert.equal(b.generationConfig.maxOutputTokens, 2048, 'Gemini spells the budget maxOutputTokens');
  assert.equal(b.generationConfig.max_tokens, undefined);
  assert.equal(b.generationConfig.temperature, 0.4);
  assert.equal(b.generationConfig.responseMimeType, undefined, 'not asked for by default');

  const j = P.geminiChatBody('SYS', 'USER', { json: true });
  assert.equal(j.generationConfig.responseMimeType, 'application/json');
  assert.equal(j.response_format, undefined, 'that is the OpenAI switch, not this one');

  const noSys = P.geminiChatBody('', 'USER', {});
  assert.equal(noSys.systemInstruction, undefined, 'an empty system instruction is omitted, not sent blank');
});

test('a "models/" prefix and a bare id mean the same Gemini model', () => {
  assert.equal(P.geminiModelId('models/gemini-2.5-flash'), 'gemini-2.5-flash');
  assert.equal(P.geminiModelId(' gemini-2.5-pro '), 'gemini-2.5-pro');
});

test('Gemini thought parts are split out of the answer', () => {
  const raw = {
    candidates: [{
      content: {
        role: 'model',
        parts: [
          { text: 'counting the nodes', thought: true },
          { text: '{"ops":' },
          { text: '[]}' },
        ],
      },
      finishReason: 'STOP',
    }],
  };
  const r = P.geminiReply(raw);
  assert.equal(r.text, '{"ops":[]}');
  assert.equal(r.thinking, 'counting the nodes');
  assert.deepEqual(P.geminiReply({}), { text: '', thinking: '' });
});

test('a Gemini SSE stream assembles across arbitrary buffer splits', () => {
  const chunks = [
    { candidates: [{ content: { role: 'model', parts: [{ text: '{"ops"' }] } }] },
    { candidates: [{ content: { role: 'model', parts: [{ text: ':[]}' }] } }] },
    { candidates: [{ content: { role: 'model', parts: [] }, finishReason: 'STOP' }], usageMetadata: { totalTokenCount: 20 } },
  ];
  const wire = chunks.map((c) => `data: ${JSON.stringify(c)}\r\n\r\n`).join('');
  let buf = '';
  let text = '';
  let done = false;
  for (const ch of wire) {
    buf += ch;
    const { events, rest } = P.parseGeminiSse(buf);
    buf = rest;
    for (const ev of events) { text += ev.text; if (ev.done) done = true; }
  }
  assert.equal(text, '{"ops":[]}');
  assert.equal(done, true);
});

test('Gemini reports a blocked prompt and a truncated reply as named problems', () => {
  assert.match(P.geminiStopProblem({ promptFeedback: { blockReason: 'SAFETY' } }), /safety filter \(SAFETY\)/);
  assert.match(P.geminiStopProblem({ candidates: [{ finishReason: 'MAX_TOKENS' }] }), /maxOutputTokens/);
  assert.equal(P.geminiStopProblem({ candidates: [{ finishReason: 'STOP' }] }), '');
  const ev = P.geminiEvent('data: {"error":{"code":400,"message":"API key not valid"}}');
  assert.equal(ev.error, 'API key not valid');
  assert.equal(ev.done, true);
  assert.equal(P.geminiEvent('data: {oops'), undefined);
});

test('the Gemini model list drops everything that cannot be chatted with', () => {
  const raw = {
    models: [
      { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent', 'streamGenerateContent'] },
      { name: 'models/gemini-2.5-pro', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
      { name: 'models/aqa', supportedGenerationMethods: ['generateAnswer'] },
      { nope: 1 },
    ],
  };
  assert.deepEqual(P.parseGeminiModels(raw), ['gemini-2.5-flash', 'gemini-2.5-pro']);
});

// ── failure classification ────────────────────────────────────
test('401, 429, 404 and a network failure are four different diagnoses', () => {
  const bad = P.cloudProblem('anthropic', { status: 401, detail: '{"error":{"message":"invalid x-api-key"}}' });
  assert.equal(bad.code, 'unauthorized');
  assert.match(bad.help, /sk-ant-/, 'names the prefix so a mis-pasted key is obvious');
  assert.match(bad.help, /invalid x-api-key/, 'the API\'s own words are shown');

  const quota = P.cloudProblem('groq', { status: 429 });
  assert.equal(quota.code, 'rate-limit');
  assert.match(quota.help, /The key works/, 'does not send the user off to check a key that is fine');

  const missing = P.cloudProblem('openai', { status: 404 });
  assert.equal(missing.code, 'not-found');
  assert.match(missing.help, /List models/);

  const bogus = P.cloudProblem('gemini', { status: 400, detail: 'API key not valid' });
  assert.equal(bogus.code, 'http');
  assert.match(bogus.help, /API key not valid/);

  const down = P.cloudProblem('openai', { status: 503 });
  assert.equal(down.code, 'http');
  assert.match(down.help, /provider's own error/);

  const cors = P.cloudProblem('anthropic', { error: new TypeError('Failed to fetch') });
  assert.equal(cors.code, 'cors');
  assert.match(cors.help, /anthropic-dangerous-direct-browser-access/);
  const cors2 = P.cloudProblem('groq', { error: new TypeError('Failed to fetch') });
  assert.equal(cors2.code, 'cors');
  assert.ok(!cors2.help.includes('anthropic-dangerous'), 'the Anthropic-only advice is not given to Groq');

  const slow = P.cloudProblem('gemini', { error: new Error('aborted: timeout') });
  assert.equal(slow.code, 'timeout');
});
