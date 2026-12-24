/**
 * Reaching a local Ollama from the hosted editor.
 *
 * Reported from https://editor.plota.live as a red card reading "Blocked: an
 * HTTPS page cannot call a plain-HTTP local server", telling the reader to
 * reopen the editor on http://localhost:5199 or put a TLS proxy in front of
 * Ollama.
 *
 * That diagnosis was wrong, and the report that corrected it was right: **a
 * user can allow editor.plota.live in OLLAMA_ORIGINS and it works.** Loopback
 * is a potentially trustworthy origin — MDN, "Mixed content": *local resources
 * are considered to be from secure origins, just like HTTPS origins … including
 * loopback addresses such as http://127.0.0.1/ or http://localhost/* — so an
 * https page fetching http://localhost:11434 is not mixed content and is not
 * blocked. The request goes out; what stops it is CORS, because Ollama only
 * answers origins named in OLLAMA_ORIGINS.
 *
 * `corsHelp` had the right instructions all along, with the exact command per
 * platform. The mixed-content short-circuit in `ollama.ts` meant it never ran.
 *
 * So what is pinned here: loopback is probed rather than written off; a daemon
 * that is up but refusing gets the OLLAMA_ORIGINS fix; mixed content is
 * reserved for the case that really is blocked (a plain-http address on another
 * host); and nothing nags a hosted visitor who has no daemon at all.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};

/** The hosted deployment, as the modules see it. */
globalThis.location = { origin: 'https://editor.plota.live', protocol: 'https:' };

const { useProviders } = await import('../src/ai/providerStore.ts');
const { localProbeBlocked } = await import('../src/ai/ollama.ts');
const { classifyConnection, corsHelp, isLocalOrigin } = await import('../src/ai/providers.ts');

const reset = () => {
  store.clear();
  useProviders.getState().reset();
  useProviders.setState({ probed: false, state: 'unknown', problem: null, ollamaModels: [], openaiModels: [] });
};

const HOSTED = 'https://editor.plota.live';

// ───────────────────────────────────────────── loopback is not mixed content
test('a loopback daemon is reachable from an https page, so it is still probed', () => {
  assert.equal(localProbeBlocked(['http://localhost:11434', 'http://127.0.0.1:11434']), false,
    'writing these off is what hid the CORS fix');
  assert.equal(localProbeBlocked(['http://[::1]:11434']), false);
  assert.equal(localProbeBlocked(['https://ollama.example.com']), false);
});

test('a plain-http address on another host really is blocked', () => {
  assert.equal(localProbeBlocked(['http://192.168.1.5:11434']), true, 'a LAN address is not loopback');
  assert.equal(localProbeBlocked(['http://ollama.lan:11434']), true);
  assert.equal(localProbeBlocked(['http://192.168.1.5:11434', 'http://localhost:11434']), false,
    'one reachable candidate is reason enough to probe');
  assert.equal(localProbeBlocked([]), false);
});

// ───────────────────────────────────────────── the diagnosis that was missing
test('a daemon that is up but refusing gets the OLLAMA_ORIGINS fix, naming this origin', () => {
  const p = classifyConnection({
    reachable: true,                       // the no-cors probe proved it is listening
    baseUrl: 'http://localhost:11434',
    origin: HOSTED,
    platform: 'linux',
    error: new TypeError('Failed to fetch'),
  });
  assert.equal(p.code, 'cors');
  assert.match(p.help, /OLLAMA_ORIGINS/);
  assert.ok(p.help.includes(HOSTED), 'the exact origin to allow, ready to paste');
  assert.match(p.help, /ollama serve/);
});

test('a hosted page is also told about the browser permission prompt', () => {
  // Chrome 142 (October 2025) gates a public site reaching a loopback or
  // private address behind Local Network Access; a dismissed prompt fails
  // silently and looks exactly like a CORS refusal.
  assert.match(corsHelp(HOSTED, 'linux'), /local network/i);
  assert.doesNotMatch(corsHelp('http://localhost:5173', 'linux'), /local network/i,
    'a local page never crosses that boundary, so the line would be noise');
});

// ───────────────────────────────────────────── mixed content, properly scoped
test('mixed content is reserved for the address that really cannot be reached', () => {
  const p = classifyConnection({
    mixedContent: true,
    baseUrl: 'http://192.168.1.5:11434',
    origin: HOSTED,
  });
  assert.equal(p.code, 'mixed-content');
  assert.match(p.help, /OLLAMA_ORIGINS cannot help/, 'and says why, so it is not confused with the CORS case');
  assert.match(p.help, /http:\/\/localhost:11434/, 'points at the address that would work');
  assert.match(p.help, /TLS-terminating proxy/);
  assert.match(p.help, /Anthropic, OpenAI, Groq or Gemini/, 'the hosted reader gets the hosted option');
});

test('isLocalOrigin tells a machine-local page from a hosted one', () => {
  for (const o of ['http://localhost:5173', 'https://localhost:5199', 'http://127.0.0.1:11434', 'http://[::1]:8080']) {
    assert.equal(isLocalOrigin(o), true, o);
  }
  for (const o of [HOSTED, 'https://plota.live', 'https://localhost.example.com', '']) {
    assert.equal(isLocalOrigin(o), false, o);
  }
});

// ───────────────────────────────────────────── and still no nagging
test('a hosted visitor with no daemon at all is told once, quietly', async () => {
  reset();
  const real = globalThis.fetch;
  globalThis.fetch = () => Promise.reject(new TypeError('Failed to fetch'));
  try {
    await useProviders.getState().autoDetect();
  } finally {
    globalThis.fetch = real;
  }
  const s = useProviders.getState();
  assert.equal(s.problem, null, 'no red card for someone who never asked for Ollama');
  assert.equal(s.state, 'off');
  assert.equal(s.settings.provider, 'none');
  assert.match(s.message, /running on rules/i);
});
