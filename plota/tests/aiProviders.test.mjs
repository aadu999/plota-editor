/**
 * The pure half of the provider layer: settings, wire parsing, streaming
 * chunk assembly, and the connection-failure classifier whose CORS message is
 * the thing users actually need when "the AI is not working".
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CAPABILITIES,
  DEFAULT_SETTINGS,
  PROVIDERS,
  classifyConnection,
  coerceSettings,
  compareVersions,
  corsHelp,
  detectPlatform,
  formatBytes,
  loadSettings,
  modelLabel,
  normaliseBaseUrl,
  ollamaChatBody,
  ollamaEvent,
  ollamaReplyText,
  openAiChatBody,
  openAiEvent,
  openAiReplyText,
  parseNdjson,
  parseSse,
  parseTags,
  parseVersion,
  saveSettings,
  supportsStructuredOutput,
  anthropicHeaders,
  cloudAccount,
  cloudProblem,
} from '../src/ai/providers.ts';
import { extractJson } from '../src/ai/copilot.ts';

// ── settings ──────────────────────────────────────────────────
test('provider ids are unique and "none" leads the list', () => {
  const ids = PROVIDERS.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(ids[0], 'none');
  // grew when the four hosted providers became first-class choices rather than
  // a base URL hand-typed into "openai-compatible"
  assert.deepEqual(ids.slice(1).sort(), [
    'anthropic', 'gemini', 'groq', 'ollama', 'openai', 'openai-compatible', 'webllm',
  ]);
});

test('settings coercion survives junk, clamps temperature and normalises urls', () => {
  assert.deepEqual(coerceSettings(null), DEFAULT_SETTINGS);
  assert.deepEqual(coerceSettings('nope'), DEFAULT_SETTINGS);
  const s = coerceSettings({
    provider: 'ollama',
    ollamaBaseUrl: 'localhost:11434/',
    ollamaModel: 'llama3.2:3b',
    temperature: 9,
    jsonMode: false,
    openaiBaseUrl: 'http://box:1234/v1//',
  });
  assert.equal(s.provider, 'ollama');
  assert.equal(s.ollamaBaseUrl, 'http://localhost:11434');
  assert.equal(s.openaiBaseUrl, 'http://box:1234/v1');
  assert.equal(s.temperature, 2);
  assert.equal(s.jsonMode, false);
  assert.equal(coerceSettings({ provider: 'gpt5-please' }).provider, 'none');
});

test('settings round-trip through localStorage and survive a hostile store', () => {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
  };
  saveSettings({ ...DEFAULT_SETTINGS, provider: 'ollama', ollamaModel: 'qwen2.5:7b' });
  const back = loadSettings();
  assert.equal(back.provider, 'ollama');
  assert.equal(back.ollamaModel, 'qwen2.5:7b');

  store.set('plota.ai.provider', '{ this is not json');
  assert.deepEqual(loadSettings(), DEFAULT_SETTINGS);

  globalThis.localStorage = {
    getItem() { throw new Error('denied'); },
    setItem() { throw new Error('denied'); },
  };
  assert.deepEqual(loadSettings(), DEFAULT_SETTINGS);
  assert.doesNotThrow(() => saveSettings(DEFAULT_SETTINGS));
  delete globalThis.localStorage;
});

test('base urls tolerate a missing scheme and trailing slashes', () => {
  assert.equal(normaliseBaseUrl(''), 'http://localhost:11434');
  assert.equal(normaliseBaseUrl('  127.0.0.1:11434//  '), 'http://127.0.0.1:11434');
  assert.equal(normaliseBaseUrl('https://gpu.lan:11434/'), 'https://gpu.lan:11434');
});

// ── /api/tags and /api/version ────────────────────────────────
const TAGS = {
  models: [
    { name: 'qwen2.5:7b-instruct', size: 4683087519, details: { family: 'qwen2', parameter_size: '7.6B', quantization_level: 'Q4_K_M' } },
    { name: 'llama3.2:3b', size: 2019393189, details: { parameter_size: '3.2B' } },
    { name: 'llama3.2:3b', size: 2019393189 },
    { nonsense: true },
    'garbage',
  ],
};

test('the model list is parsed, de-duplicated and sorted', () => {
  const models = parseTags(TAGS);
  assert.deepEqual(models.map((m) => m.name), ['llama3.2:3b', 'qwen2.5:7b-instruct']);
  assert.equal(models[1].parameterSize, '7.6B');
  assert.equal(models[1].quantization, 'Q4_K_M');
  assert.equal(formatBytes(models[1].sizeBytes), '4.7 GB');
  assert.match(modelLabel(models[1]), /qwen2\.5:7b-instruct — 7\.6B, Q4_K_M, 4\.7 GB/);
  assert.deepEqual(parseTags({}), []);
  assert.deepEqual(parseTags(undefined), []);
});

test('version gating decides between a JSON schema and plain json mode', () => {
  assert.equal(parseVersion({ version: ' 0.5.7 ' }), '0.5.7');
  assert.equal(parseVersion({}), '');
  assert.equal(compareVersions('0.5.7', '0.5.0') > 0, true);
  assert.equal(compareVersions('0.4.9', '0.5.0') < 0, true);
  assert.equal(compareVersions('0.12.0', '0.9.9') > 0, true);
  assert.equal(compareVersions('1.0.0-rc1', '1.0.0'), 0);
  assert.equal(supportsStructuredOutput('0.5.0'), true);
  assert.equal(supportsStructuredOutput('0.3.14'), false);
  assert.equal(supportsStructuredOutput(''), false, 'unknown version degrades to json mode');
});

// ── payloads ──────────────────────────────────────────────────
test('the /api/chat body streams, carries both messages and honours json mode', () => {
  const plain = ollamaChatBody('llama3.2:3b', 'SYS', 'USER', { temperature: 0.4, maxTokens: 200 });
  assert.equal(plain.model, 'llama3.2:3b');
  assert.equal(plain.stream, true);
  assert.deepEqual(plain.messages, [
    { role: 'system', content: 'SYS' },
    { role: 'user', content: 'USER' },
  ]);
  assert.equal(plain.options.temperature, 0.4);
  assert.equal(plain.options.num_predict, 200);
  assert.equal(plain.format, undefined);

  assert.equal(ollamaChatBody('m', 's', 'u', { json: true }).format, 'json');
  const schema = { type: 'object' };
  assert.deepEqual(ollamaChatBody('m', 's', 'u', { json: true, schema }).format, schema);

  const oa = openAiChatBody('local-model', 'SYS', 'USER', { json: true });
  assert.equal(oa.stream, true);
  assert.deepEqual(oa.response_format, { type: 'json_object' });
});

// ── streaming ─────────────────────────────────────────────────
const ndjson = (...objs) => objs.map((o) => JSON.stringify(o)).join('\n') + '\n';

test('NDJSON chunks are assembled across arbitrary buffer splits', () => {
  const wire = ndjson(
    { model: 'llama3.2:3b', message: { role: 'assistant', content: '{"ops":' }, done: false },
    { model: 'llama3.2:3b', message: { role: 'assistant', content: '[]}' }, done: false },
    { model: 'llama3.2:3b', message: { role: 'assistant', content: '' }, done: true, total_duration: 2500000000 },
  );
  // feed it one byte at a time, exactly like a slow socket
  let buf = '';
  let text = '';
  let done = false;
  let ms = 0;
  for (const ch of wire) {
    buf += ch;
    const { events, rest } = parseNdjson(buf);
    buf = rest;
    for (const ev of events) {
      text += ev.text;
      if (ev.done) { done = true; ms = ev.totalDurationMs; }
    }
  }
  assert.equal(text, '{"ops":[]}');
  assert.equal(done, true);
  assert.equal(ms, 2500);
  assert.equal(buf, '');
});

test('a half-line stays in the remainder until it is terminated', () => {
  const first = parseNdjson('{"message":{"content":"he');
  assert.equal(first.events.length, 0);
  const second = parseNdjson(first.rest + 'llo"},"done":false}\n');
  assert.equal(second.events[0].text, 'hello');
  assert.equal(second.rest, '');
});

test('junk lines are skipped and an in-stream error is surfaced', () => {
  const { events } = parseNdjson('not json at all\n\n{"error":"model requires more system memory"}\n');
  assert.equal(events.length, 1);
  assert.equal(events[0].error, 'model requires more system memory');
  assert.equal(events[0].done, true);
  assert.equal(ollamaEvent('{'), undefined);
  assert.equal(ollamaEvent('{"response":"generate-shape"}').text, 'generate-shape');
  assert.equal(ollamaReplyText({ message: { content: 'hi' } }), 'hi');
  assert.equal(ollamaReplyText(null), '');
});

test('OpenAI-compatible SSE deltas are assembled and [DONE] terminates', () => {
  const wire =
    'data: {"choices":[{"delta":{"content":"He"}}]}\n\n'
    + 'data: {"choices":[{"delta":{"content":"llo"},"finish_reason":null}]}\n\n'
    + 'data: [DONE]\n\n';
  const { events } = parseSse(wire);
  const text = events.map((e) => e.text).join('');
  assert.equal(text, 'Hello');
  assert.equal(events[events.length - 1].done, true);
  assert.equal(openAiEvent(': keep-alive comment'), undefined);
  assert.equal(openAiEvent('data: {"error":{"message":"no such model"}}').error, 'no such model');
  assert.equal(openAiReplyText({ choices: [{ message: { content: 'x' } }] }), 'x');
});

// ── chatty replies ────────────────────────────────────────────
test('JSON is recovered from a chatty local model reply', () => {
  const chatty = `Sure — here is the plan you asked for!

\`\`\`json
{"note":"Adds a retry branch.","ops":[{"op":"connect","args":{"from":"a","to":"b","label":"No"}}]}
\`\`\`

Let me know if you'd like it laid out differently.`;
  const parsed = extractJson(chatty);
  assert.equal(parsed.ops.length, 1);
  assert.equal(parsed.ops[0].args.label, 'No');

  // no fences, prose on both sides, smart quotes and a trailing comma
  const messy = 'Okay! {"ops":[{"op":"tidy","args":{},}],"note":“done”} — hope that helps.';
  const parsed2 = extractJson(messy);
  assert.equal(parsed2.ops[0].op, 'tidy');

  // truncated mid-string (num_predict ran out) still yields a usable object
  const cut = '{"ops":[{"op":"add_node","args":{"id":"x","text":"Half a nod';
  assert.equal(typeof extractJson(cut), 'object');
});

// ── the classifier ────────────────────────────────────────────
test('a reachable server that blocks the browser is diagnosed as CORS, with the exact fix', () => {
  const p = classifyConnection({
    error: new TypeError('Failed to fetch'),
    reachable: true,
    baseUrl: 'http://localhost:11434',
    origin: 'http://localhost:5173',
    platform: 'linux',
  });
  assert.equal(p.code, 'cors');
  assert.match(p.message, /Ollama is running/);
  assert.match(p.help, /OLLAMA_ORIGINS/);
  assert.match(p.help, /curl http:\/\/localhost:11434\/api\/tags/);
  assert.match(p.help, /systemctl edit ollama\.service/);
  assert.match(p.help, /Environment="OLLAMA_ORIGINS=http:\/\/localhost:5173"/);
  assert.match(p.help, /OLLAMA_ORIGINS="http:\/\/localhost:5173" ollama serve/);
});

test('the CORS help is platform specific and always names the page origin', () => {
  const mac = corsHelp('http://localhost:5199', 'mac');
  assert.match(mac, /launchctl setenv OLLAMA_ORIGINS "http:\/\/localhost:5199"/);
  assert.ok(!/systemctl/.test(mac), 'no systemd noise on macOS');

  const win = corsHelp('http://localhost:5199', 'windows');
  assert.match(win, /setx OLLAMA_ORIGINS "http:\/\/localhost:5199"/);

  const unknown = corsHelp('http://localhost:5199', 'unknown');
  assert.match(unknown, /launchctl/);
  assert.match(unknown, /systemctl/);
  assert.match(unknown, /setx/);

  for (const p of ['mac', 'windows', 'linux', 'unknown']) {
    assert.match(corsHelp('http://x', p), /OLLAMA_ORIGINS="\*" allows every origin/);
  }
  assert.equal(detectPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'), 'mac');
  assert.equal(detectPlatform('Mozilla/5.0 (Windows NT 10.0; Win64; x64)'), 'windows');
  assert.equal(detectPlatform('Mozilla/5.0 (X11; Linux x86_64)'), 'linux');
  assert.equal(detectPlatform('curl/8'), 'unknown');
});

test('an unreachable daemon gets install steps AND the CORS caveat', () => {
  const p = classifyConnection({
    error: new TypeError('Failed to fetch'),
    reachable: false,
    baseUrl: 'http://localhost:11434',
    origin: 'http://localhost:5173',
    platform: 'mac',
  });
  assert.equal(p.code, 'offline');
  assert.match(p.help, /ollama serve/);
  assert.match(p.help, /ollama pull llama3\.2/);
  assert.match(p.help, /If the daemon IS running and you can curl it/);
  assert.match(p.help, /launchctl setenv OLLAMA_ORIGINS/);
});

test('http status codes, timeouts and mixed content each get their own diagnosis', () => {
  const base = { baseUrl: 'http://localhost:11434', origin: 'http://localhost:5173' };
  assert.equal(classifyConnection({ ...base, status: 200 }).code, 'ok');
  assert.equal(classifyConnection({ ...base, status: 404 }).code, 'not-found');
  assert.match(classifyConnection({ ...base, status: 404 }).help, /no \/api and no \/v1/);
  assert.equal(classifyConnection({ ...base, status: 401 }).code, 'unauthorized');
  assert.equal(classifyConnection({ ...base, status: 500 }).code, 'http');
  assert.equal(classifyConnection({ ...base, error: new Error('The operation was aborted') }).code, 'timeout');
  const mixed = classifyConnection({ ...base, origin: 'https://app.example.com', mixedContent: true });
  assert.equal(mixed.code, 'mixed-content');
  assert.match(mixed.help, /HTTPS/);
});

// ── anthropic workspace scoping ──────────────────────────────────
test('anthropicHeaders only adds anthropic-workspace-id when one is given', () => {
  const bare = anthropicHeaders('sk-ant-x');
  assert.equal(bare['anthropic-workspace-id'], undefined);
  assert.equal(bare['x-api-key'], 'sk-ant-x');
  assert.equal(bare['anthropic-dangerous-direct-browser-access'], 'true');

  assert.equal(anthropicHeaders('sk-ant-x', '').hasOwnProperty('anthropic-workspace-id'), false);
  assert.equal(anthropicHeaders('sk-ant-x', '   ').hasOwnProperty('anthropic-workspace-id'), false);
  assert.equal(anthropicHeaders('sk-ant-x', ' wrkspc-1 ')['anthropic-workspace-id'], 'wrkspc-1', 'trimmed');
});

test('coerceSettings round-trips a stored anthropic workspace id, and cloudAccount exposes it', () => {
  const s = coerceSettings({ cloud: { anthropic: { key: 'k', workspaceId: ' wrkspc-9 ' } } });
  assert.equal(s.cloud.anthropic.workspaceId, 'wrkspc-9', 'trimmed on load');
  assert.equal(cloudAccount(s, 'anthropic').workspaceId, 'wrkspc-9');
  assert.equal(cloudAccount(coerceSettings({}), 'anthropic').workspaceId, '', 'blank by default');
});

test('cloudProblem names an unscoped Anthropic key and points at Workspace ID, regardless of status', () => {
  const detail = 'This API key is not scoped to a workspace, so this request must include the anthropic-workspace-id header';
  const p = cloudProblem('anthropic', { status: 400, detail });
  assert.equal(p.code, 'workspace-required');
  assert.match(p.help, /Workspace ID in Model settings/);
  assert.match(p.help, /workspace-scoped key/);
  // same text under a different status still gets the specific diagnosis, not
  // the generic "rejected the request" 400 message.
  const p2 = cloudProblem('anthropic', { status: 403, detail });
  assert.equal(p2.code, 'workspace-required');
  // a normal 400 with unrelated detail is unaffected
  const ordinary400 = cloudProblem('anthropic', { status: 400, detail: 'model not found' });
  assert.equal(ordinary400.code, 'http');
});

// ── capability honesty ────────────────────────────────────────
test('most advertised capabilities need no model at all', () => {
  const free = CAPABILITIES.filter((c) => !c.needsModel);
  assert.ok(free.length >= 6, 'the no-model story leads');
  assert.ok(CAPABILITIES.some((c) => c.needsModel), 'and we are honest about the rest');
  assert.ok(free.some((c) => /outline/i.test(c.title)));
  assert.ok(free.some((c) => /check this diagram/i.test(c.title)));
});
