/**
 * Picking a hosted provider at runtime: the store routes to the right
 * transport, keeps each vendor's key separately, and hands the copilot the
 * same one-argument `ChatFn` it already uses.
 *
 * NO LIVE CALL IS MADE — every provider here points at a loopback fake.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { startFakeAnthropic, startFakeGemini, startFakeOpenAiCloud } from './fakeCloud.mjs';

// a localStorage stub, installed before the store module is imported
const disk = new Map();
globalThis.localStorage = {
  getItem: (k) => (disk.has(k) ? disk.get(k) : null),
  setItem: (k, v) => disk.set(k, String(v)),
  removeItem: (k) => disk.delete(k),
};
// and sessionStorage: where keys live unless "Remember API keys" is on
const tab = new Map();
globalThis.sessionStorage = {
  getItem: (k) => (tab.has(k) ? tab.get(k) : null),
  setItem: (k, v) => tab.set(k, String(v)),
  removeItem: (k) => tab.delete(k),
};

const { useProviders, providerChat, providerReady, providerSummary } = await import('../src/ai/providerStore.ts');
const { CLOUD_PRESETS } = await import('../src/ai/providers.ts');

const reset = () => {
  disk.clear();
  tab.clear();
  useProviders.getState().reset();
  useProviders.setState({ probed: false, state: 'unknown', problem: null, sawThinking: false });
};

const saved = () => JSON.parse(disk.get('plota.ai.provider'));
const tabKeys = () => JSON.parse(tab.get('plota.ai.provider:keys'));

test('a hosted provider with no key hands the copilot nothing — rules still work', () => {
  reset();
  for (const id of ['anthropic', 'openai', 'groq', 'gemini']) {
    useProviders.getState().setProvider(id);
    assert.equal(providerChat(), undefined, `${id} with no key`);
    assert.equal(providerReady(), false);
    assert.match(providerSummary(), /no API key/);
  }
});

test('Claude: the key is stored locally, the chat function routes to /v1/messages', async () => {
  reset();
  const srv = await startFakeAnthropic({ reply: 'Sure:\n{"ops":[],"note":"ok"}' });
  try {
    const st = useProviders.getState();
    st.setCloud('anthropic', 'baseUrl', srv.origin);
    st.setCloud('anthropic', 'key', 'sk-ant-secret-1');
    st.setCloud('anthropic', 'model', 'claude-sonnet-4-5');
    st.setProvider('anthropic');

    assert.equal(providerReady(), true);
    assert.equal(providerSummary(), 'Anthropic (Claude) · claude-sonnet-4-5');

    const chat = providerChat();
    assert.ok(chat, 'the copilot gets a chat function');
    const res = await chat('SYS', 'USER');
    assert.equal(res.ok, true);
    assert.deepEqual(JSON.parse(res.text), { ops: [], note: 'ok' });
    assert.equal(useProviders.getState().streaming, false);
    assert.equal(useProviders.getState().streamText, 'Sure:\n{"ops":[],"note":"ok"}',
      'the panel streamed the raw reply; the object is lifted out in the returned text');

    const req = srv.requests.find((q) => q.path === '/v1/messages');
    assert.equal(req.headers['x-api-key'], 'sk-ant-secret-1');
    assert.equal(req.headers['anthropic-dangerous-direct-browser-access'], 'true');
    assert.equal(req.body.messages.at(-1).role, 'user', 'no assistant prefill — current models reject one');

    // the other settings persist; the key stays in this tab unless the user asks to remember it
    assert.equal(saved().provider, 'anthropic');
    assert.equal(saved().cloud.anthropic.key, '', 'not in localStorage by default');
    assert.equal(tabKeys().cloud.anthropic, 'sk-ant-secret-1');
    st.set('rememberKeys', true);
    assert.equal(saved().cloud.anthropic.key, 'sk-ant-secret-1', 'remembered when asked');
  } finally {
    await srv.close();
  }
});

test('Groq and OpenAI share the OpenAI transport and keep separate keys', async () => {
  reset();
  const groq = await startFakeOpenAiCloud({ reply: 'from-groq', models: ['llama-3.3-70b-versatile'] });
  const oai = await startFakeOpenAiCloud({ reply: 'from-openai', models: ['gpt-4o'] });
  try {
    const st = useProviders.getState();
    st.setCloud('groq', 'baseUrl', `${groq.origin}/v1`);
    st.setCloud('groq', 'key', 'gsk_groqkey');
    st.setCloud('groq', 'model', 'llama-3.3-70b-versatile');
    st.setCloud('openai', 'baseUrl', `${oai.origin}/v1`);
    st.setCloud('openai', 'key', 'sk-openaikey');
    st.setCloud('openai', 'model', 'gpt-4o');

    useProviders.getState().setProvider('groq');
    assert.equal((await providerChat()('s', 'u')).text, 'from-groq');
    useProviders.getState().setProvider('openai');
    assert.equal((await providerChat()('s', 'u')).text, 'from-openai');
    // and back, with no reload
    useProviders.getState().setProvider('groq');
    assert.equal((await providerChat()('s', 'u')).text, 'from-groq');

    const g = groq.requests.find((q) => q.path.endsWith('/chat/completions'));
    assert.equal(g.headers.authorization, 'Bearer gsk_groqkey');
    assert.equal(g.body.model, 'llama-3.3-70b-versatile');
    assert.equal(g.body.max_tokens > 0, true);
    assert.deepEqual(g.body.response_format, { type: 'json_object' });

    const o = oai.requests.find((q) => q.path.endsWith('/chat/completions'));
    assert.equal(o.headers.authorization, 'Bearer sk-openaikey');
    assert.equal(o.body.model, 'gpt-4o');

    // Neither key reached the other vendor.
    assert.ok(!JSON.stringify(oai.requests).includes('gsk_groqkey'));
    assert.ok(!JSON.stringify(groq.requests).includes('sk-openaikey'));
    // Both survive in storage at once — a single shared key field could not do this.
    assert.equal(tabKeys().cloud.groq, 'gsk_groqkey');
    assert.equal(tabKeys().cloud.openai, 'sk-openaikey');
  } finally {
    await groq.close();
    await oai.close();
  }
});

test('an OpenAI reasoning model gets max_completion_tokens and no temperature', async () => {
  reset();
  const srv = await startFakeOpenAiCloud({ reply: 'ok', models: ['gpt-5.1'] });
  try {
    const st = useProviders.getState();
    st.setCloud('openai', 'baseUrl', `${srv.origin}/v1`);
    st.setCloud('openai', 'key', 'sk-x');
    st.setCloud('openai', 'model', 'gpt-5.1');
    st.setProvider('openai');
    await providerChat()('s', 'u');
    const req = srv.requests.find((q) => q.path.endsWith('/chat/completions'));
    assert.ok(req.body.max_completion_tokens > 0);
    assert.equal(req.body.max_tokens, undefined);
    assert.equal('temperature' in req.body, false);
  } finally {
    await srv.close();
  }
});

test('Gemini routes to its own transport with maxOutputTokens and responseMimeType', async () => {
  reset();
  const srv = await startFakeGemini({ reply: '{"ops":[]}' });
  try {
    const st = useProviders.getState();
    st.setCloud('gemini', 'baseUrl', `${srv.origin}/v1beta`);
    st.setCloud('gemini', 'key', 'AIza-secret');
    st.setProvider('gemini');
    assert.equal(providerSummary(), 'Google Gemini · gemini-2.5-flash', 'the preset default model is used until one is chosen');

    const res = await providerChat()('SYS', 'USER');
    assert.equal(res.ok, true);
    const req = srv.last();
    assert.equal(req.path, '/v1beta/models/gemini-2.5-flash:streamGenerateContent');
    assert.equal(req.headers['x-goog-api-key'], 'AIza-secret');
    assert.ok(req.body.generationConfig.maxOutputTokens > 0);
    assert.equal(req.body.generationConfig.responseMimeType, 'application/json');
  } finally {
    await srv.close();
  }
});

test('the reply budget override reaches every provider under its own parameter name', async () => {
  reset();
  const a = await startFakeAnthropic({ reply: 'x' });
  const g = await startFakeGemini({ reply: 'x' });
  const o = await startFakeOpenAiCloud({ reply: 'x' });
  try {
    const st = useProviders.getState();
    st.set('maxTokens', 9000);
    st.setCloud('anthropic', 'baseUrl', a.origin);
    st.setCloud('anthropic', 'key', 'k');
    st.setCloud('gemini', 'baseUrl', `${g.origin}/v1beta`);
    st.setCloud('gemini', 'key', 'k');
    st.setCloud('groq', 'baseUrl', `${o.origin}/v1`);
    st.setCloud('groq', 'key', 'k');

    useProviders.getState().setProvider('anthropic');
    await providerChat()('s', 'u');
    assert.equal(a.last().body.max_tokens, 9000);

    useProviders.getState().setProvider('gemini');
    await providerChat()('s', 'u');
    assert.equal(g.last().body.generationConfig.maxOutputTokens, 9000);

    useProviders.getState().setProvider('groq');
    await providerChat()('s', 'u');
    assert.equal(o.last().body.max_tokens, 9000);
  } finally {
    await a.close(); await g.close(); await o.close();
  }
});

test('turning JSON mode off removes each provider\'s JSON switch', async () => {
  reset();
  const a = await startFakeAnthropic({ reply: 'plain prose' });
  const g = await startFakeGemini({ reply: 'plain prose' });
  try {
    const st = useProviders.getState();
    st.set('jsonMode', false);
    st.setCloud('anthropic', 'baseUrl', a.origin);
    st.setCloud('anthropic', 'key', 'k');
    st.setCloud('gemini', 'baseUrl', `${g.origin}/v1beta`);
    st.setCloud('gemini', 'key', 'k');

    useProviders.getState().setProvider('anthropic');
    await providerChat()('s', 'u');
    assert.equal(a.last().body.messages.length, 1, 'no prefill turn');
    assert.equal(a.last().body.system, 's', 'no JSON rule appended');

    useProviders.getState().setProvider('gemini');
    await providerChat()('s', 'u');
    assert.equal(g.last().body.generationConfig.responseMimeType, undefined);
  } finally {
    await a.close(); await g.close();
  }
});

test('"Test connection" round-trips one prompt and reports the model and latency', async () => {
  reset();
  const srv = await startFakeAnthropic({ reply: 'ready' });
  try {
    const st = useProviders.getState();
    st.setCloud('anthropic', 'baseUrl', srv.origin);
    st.setCloud('anthropic', 'key', 'k');
    st.setCloud('anthropic', 'model', 'claude-haiku-4-5');
    st.setProvider('anthropic');
    const res = await useProviders.getState().testConnection();
    assert.equal(res.ok, true);
    assert.equal(res.reply, 'ready');
    assert.equal(res.model, 'claude-haiku-4-5');
    assert.equal(useProviders.getState().state, 'ready');
    assert.match(useProviders.getState().message, /answered/);
    // the test prompt is deliberately not asked for as JSON
    assert.equal(srv.last().body.messages.length, 1);
  } finally {
    await srv.close();
  }
});

test('"Test connection" on a bad key ends in an actionable problem, not a stack trace', async () => {
  reset();
  const srv = await startFakeAnthropic({ status: 401, errorBody: '{"error":{"message":"invalid x-api-key"}}' });
  try {
    const st = useProviders.getState();
    st.setCloud('anthropic', 'baseUrl', srv.origin);
    st.setCloud('anthropic', 'key', 'sk-ant-wrong');
    st.setProvider('anthropic');
    const res = await useProviders.getState().testConnection();
    assert.equal(res.ok, false);
    assert.equal(useProviders.getState().state, 'error');
    assert.equal(useProviders.getState().problem.code, 'unauthorized');
    assert.match(useProviders.getState().problem.help, /console\.anthropic\.com/);
  } finally {
    await srv.close();
  }
});

test('"List models" replaces the suggested list with what the key can see', async () => {
  reset();
  const srv = await startFakeAnthropic({});
  try {
    const st = useProviders.getState();
    st.setCloud('anthropic', 'baseUrl', srv.origin);
    st.setCloud('anthropic', 'key', 'k');
    st.setProvider('anthropic');
    await useProviders.getState().refreshModels();
    const after = useProviders.getState();
    assert.deepEqual(after.cloudModels.anthropic, ['claude-sonnet-4-5', 'claude-haiku-4-5']);
    assert.equal(after.state, 'ready');
    assert.equal(after.settings.cloud.anthropic.model, 'claude-sonnet-4-5',
      'the preset default is adopted because the account can actually see it');
    // the other three lists are untouched
    assert.deepEqual(after.cloudModels.groq, []);
  } finally {
    await srv.close();
  }
});

test('a model the account cannot see is not silently kept', async () => {
  reset();
  const srv = await startFakeOpenAiCloud({ models: ['gpt-4o-mini'] });
  try {
    const st = useProviders.getState();
    st.setCloud('openai', 'baseUrl', `${srv.origin}/v1`);
    st.setCloud('openai', 'key', 'sk-x');
    st.setProvider('openai');
    await useProviders.getState().refreshModels();
    const after = useProviders.getState();
    assert.deepEqual(after.cloudModels.openai, ['gpt-4o-mini']);
    assert.equal(after.settings.cloud.openai.model, 'gpt-4o-mini',
      `the preset default (${CLOUD_PRESETS.openai.defaultModel}) is not on this account, so the first visible model is chosen`);
  } finally {
    await srv.close();
  }
});

test('switching to a hosted provider does not fire a keyless request', async () => {
  reset();
  const srv = await startFakeAnthropic({});
  try {
    useProviders.getState().setCloud('anthropic', 'baseUrl', srv.origin);
    useProviders.getState().setProvider('anthropic');
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(srv.requests.length, 0, 'a 401 the user has had no chance to avoid is not shown');
  } finally {
    await srv.close();
  }
});

test('a hosted provider is never auto-detected — it is always an explicit choice', async () => {
  reset();
  useProviders.getState().setProvider('gemini');
  await useProviders.getState().autoDetect();
  assert.equal(useProviders.getState().probed, true);
  assert.equal(useProviders.getState().settings.provider, 'gemini', 'autoDetect did not switch it to Ollama');
});
