/**
 * Provider selection at runtime: the store picks a transport, remembers it,
 * and hands the copilot a `ChatFn` — or hands it nothing, which is the
 * supported "rules only" mode rather than a failure.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import { startFakeOllama } from './fakeOllama.mjs';

// a localStorage stub, installed before the store module is imported
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};

const { useProviders, providerChat, providerReady, providerSummary } = await import('../src/ai/providerStore.ts');

const reset = () => {
  store.clear();
  useProviders.getState().reset();
  useProviders.setState({ probed: false, state: 'unknown', problem: null, ollamaModels: [], openaiModels: [] });
};

test('with no provider selected the copilot gets no chat function at all', () => {
  reset();
  assert.equal(providerChat(), undefined);
  assert.equal(providerReady(), false);
  assert.equal(providerSummary(), 'Rule-based only');
});

test('choosing Ollama detects the daemon, lists models and remembers the choice', async () => {
  reset();
  const srv = await startFakeOllama({});
  try {
    const st = useProviders.getState();
    st.set('ollamaBaseUrl', srv.url);
    st.setProvider('ollama');
    await useProviders.getState().detect();

    const after = useProviders.getState();
    assert.equal(after.state, 'ready');
    assert.equal(after.ollamaModels.length, 3);
    assert.equal(after.settings.ollamaModel, 'llama3.2:3b', 'the first model is picked for you');
    assert.equal(after.structured, true);
    assert.match(after.message, /3 models/);
    assert.equal(providerReady(), true);
    assert.match(providerSummary(), /Ollama · llama3\.2:3b/);

    // persisted
    const saved = JSON.parse(store.get('plota.ai.provider'));
    assert.equal(saved.provider, 'ollama');
    assert.equal(saved.ollamaModel, 'llama3.2:3b');
  } finally {
    await srv.close();
  }
});

test('the chat function streams into the store and returns the whole reply', async () => {
  reset();
  const srv = await startFakeOllama({ reply: '{"ops":[],"note":"nothing to do"}', tokenDelayMs: 1 });
  try {
    const st = useProviders.getState();
    st.set('ollamaBaseUrl', srv.url);
    st.set('ollamaModel', 'qwen2.5:7b-instruct');
    st.setProvider('ollama');
    await useProviders.getState().detect();

    const chat = providerChat();
    assert.ok(chat, 'a chat function is available');
    const res = await chat('SYS', 'USER');
    assert.equal(res.ok, true);
    assert.equal(res.text, '{"ops":[],"note":"nothing to do"}');
    assert.equal(useProviders.getState().streaming, false, 'the streaming flag is cleared');
    assert.equal(useProviders.getState().streamText, '{"ops":[],"note":"nothing to do"}');
    const sent = srv.requests.filter((r) => r.path === '/api/chat').pop();
    assert.equal(sent.body.model, 'qwen2.5:7b-instruct');
    assert.equal(sent.body.format?.type ?? sent.body.format, 'object', 'the op schema is enforced on 0.5.7');
  } finally {
    await srv.close();
  }
});

/**
 * "Nothing is listening" has to be simulated rather than assumed.
 *
 * Setting the configured URL to a dead port is not enough: detection falls back
 * to `OLLAMA_CANDIDATE_URLS`, so on a developer's own machine — where Ollama is
 * very likely running on 11434 — the probe found a real daemon and the test
 * failed for a reason that says nothing about the code. Refusing every fetch is
 * exactly the condition under test, on any machine.
 */
async function withNothingListening(fn) {
  const real = globalThis.fetch;
  globalThis.fetch = () => Promise.reject(new TypeError('Failed to fetch'));
  try {
    return await fn();
  } finally {
    globalThis.fetch = real;
  }
}

test('auto-detect adopts a found daemon but stays quiet when there is none', async () => {
  reset();
  useProviders.getState().set('ollamaBaseUrl', 'http://127.0.0.1:1');
  await withNothingListening(() => useProviders.getState().autoDetect());
  const quiet = useProviders.getState();
  assert.equal(quiet.settings.provider, 'none');
  assert.equal(quiet.state, 'off');
  assert.equal(quiet.problem, null, 'no scary install dump for someone who never asked for Ollama');
  assert.match(quiet.message, /running on rules/);

  reset();
  const srv = await startFakeOllama({});
  try {
    useProviders.getState().set('ollamaBaseUrl', srv.url);
    await useProviders.getState().autoDetect();
    const found = useProviders.getState();
    assert.equal(found.settings.provider, 'ollama');
    assert.equal(found.settings.ollamaModel, 'llama3.2:3b');
    assert.match(found.message, /Found Ollama/);
  } finally {
    await srv.close();
  }
});

test('test connection reports latency and the model\'s own words', async () => {
  reset();
  const srv = await startFakeOllama({ reply: 'ready', tokenDelayMs: 0 });
  try {
    const st = useProviders.getState();
    st.set('ollamaBaseUrl', srv.url);
    st.set('ollamaModel', 'llama3.2:3b');
    st.setProvider('ollama');
    const res = await useProviders.getState().testConnection();
    assert.equal(res.ok, true);
    assert.equal(res.reply, 'ready');
    assert.equal(res.model, 'llama3.2:3b');
    assert.ok(res.ms >= 0 && res.ms < 30_000);
    assert.match(useProviders.getState().message, /answered “ready” in \d+ ms/);
  } finally {
    await srv.close();
  }
});

test('a failed test leaves an actionable problem, and the panel usable', async () => {
  reset();
  const st = useProviders.getState();
  st.set('ollamaBaseUrl', 'http://127.0.0.1:1');
  st.set('ollamaModel', 'llama3.2:3b');
  st.setProvider('ollama');
  const res = await useProviders.getState().testConnection();
  assert.equal(res.ok, false);
  const after = useProviders.getState();
  assert.equal(after.state, 'error');
  assert.equal(after.streaming, false);
  assert.ok(after.problem);
  assert.match(after.problem.help, /OLLAMA_ORIGINS/);
});

// ── OpenAI-compatible ─────────────────────────────────────────
async function startFakeOpenAi(text = 'Hello there') {
  const requests = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      requests.push({ path: url.pathname, auth: req.headers.authorization, body: raw ? JSON.parse(raw) : undefined });
      if (url.pathname.endsWith('/models')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'qwen2.5-7b-instruct' }, { id: 'phi-4' }] }));
        return;
      }
      if (url.pathname.endsWith('/chat/completions')) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        for (const piece of text.match(/.{1,4}/g) ?? []) {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`);
        }
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      res.writeHead(404); res.end('{}');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${server.address().port}/v1`,
    requests,
    close: () => new Promise((r) => server.close(() => r())),
  };
}

test('an OpenAI-compatible server is listed, keyed and streamed', async () => {
  reset();
  const srv = await startFakeOpenAi('ready');
  try {
    const st = useProviders.getState();
    st.set('openaiBaseUrl', srv.url);
    st.set('openaiKey', 'sk-test-123');
    st.setProvider('openai-compatible');
    await useProviders.getState().refreshModels();

    const after = useProviders.getState();
    assert.deepEqual(after.openaiModels, ['phi-4', 'qwen2.5-7b-instruct']);
    assert.equal(after.settings.openaiModel, 'phi-4', 'the first model is filled in');
    assert.equal(srv.requests[0].auth, 'Bearer sk-test-123');

    const chat = providerChat();
    const res = await chat('SYS', 'USER');
    assert.equal(res.ok, true);
    assert.equal(res.text, 'ready');
    const sent = srv.requests.find((r) => r.path.endsWith('/chat/completions'));
    assert.equal(sent.body.stream, true);
    assert.deepEqual(sent.body.response_format, { type: 'json_object' });
    assert.match(providerSummary(), /OpenAI-compatible · phi-4/);
  } finally {
    await srv.close();
  }
});

test('switching providers takes effect immediately, with no reload', async () => {
  reset();
  const oll = await startFakeOllama({ reply: 'from-ollama', tokenDelayMs: 0 });
  const oai = await startFakeOpenAi('from-openai');
  try {
    const st = useProviders.getState();
    st.set('ollamaBaseUrl', oll.url);
    st.set('ollamaModel', 'llama3.2:3b');
    st.set('openaiBaseUrl', oai.url);
    st.set('openaiModel', 'phi-4');

    useProviders.getState().setProvider('ollama');
    assert.equal((await providerChat()('s', 'u')).text, 'from-ollama');

    useProviders.getState().setProvider('openai-compatible');
    assert.equal((await providerChat()('s', 'u')).text, 'from-openai');

    useProviders.getState().setProvider('none');
    assert.equal(providerChat(), undefined);
  } finally {
    await oll.close();
    await oai.close();
  }
});
