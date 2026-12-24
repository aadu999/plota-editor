/**
 * Runtime state for the model providers: which one is selected, what it can
 * see, and the single `ChatFn` the whole copilot pipeline runs through.
 *
 * Swapping providers takes effect on the next call — no reload, nothing cached
 * beyond the settings in localStorage.
 */
import { create } from 'zustand';
import type { ChatFn, ChatResult } from './copilot.ts';
import type {
  CloudAccount, CloudProviderId, ConnectionProblem, OllamaModel, ProviderId, ProviderSettings,
} from './providers.ts';
import {
  CLOUD_PRESETS,
  DEFAULT_SETTINGS,
  OLLAMA_CANDIDATE_URLS,
  OPS_JSON_SCHEMA,
  cloudAccount,
  emptyCloudAccounts,
  isCloudProvider,
  loadSettings,
  saveSettings,
} from './providers.ts';
import type { ChatStreamOpts, TransportResult } from './ollama.ts';
import { detectOllama, localProbeBlocked, ollamaChat, probeOllamaAt } from './ollama.ts';
import { openAiChat, probeOpenAi } from './openaiCompat.ts';
import { anthropicChat, probeAnthropic } from './anthropic.ts';
import type { CloudProbe } from './anthropic.ts';
import { geminiChat, probeGemini } from './gemini.ts';
import { budgetFor, looksLikeReasoningModel, resolveThink, supportsThinkParam } from './reasoning.ts';

/**
 * The in-browser WebLLM engine is reached through a registered bridge rather
 * than a direct import: that keeps this store free of the WebGPU/model code
 * path entirely (it is registered by `copilotStore.ts`, which the app always
 * loads), so provider selection stays testable in plain node.
 */
export interface WebllmBridge {
  isReady(): boolean;
  chat(system: string, user: string, opts: { temperature?: number; maxTokens?: number }):
    Promise<{ ok: true; value: string } | { ok: false; error: { code: string; message: string } }>;
}

let bridge: WebllmBridge | null = null;
export const setWebllmBridge = (b: WebllmBridge | null): void => { bridge = b; };
const isLLMReady = (): boolean => !!bridge?.isReady();
const rawChat: WebllmBridge['chat'] = (system, user, opts) =>
  bridge
    ? bridge.chat(system, user, opts)
    : Promise.resolve({ ok: false as const, error: { code: 'not-loaded', message: 'No in-browser model is loaded.' } });


/**
 * One place that knows which transport a hosted provider uses.
 *
 * OpenAI and Groq are the *same* wire format as a local LM Studio, so they go
 * through `openaiCompat.ts` with nothing but a different base URL, key and
 * `cloud` tag (which only steers the error messages). Anthropic and Gemini get
 * their own modules because their request bodies, auth headers, JSON switch and
 * streaming envelopes all differ.
 */
export function cloudProbe(id: CloudProviderId, acc: CloudAccount): Promise<CloudProbe> {
  const base = acc.baseUrl || CLOUD_PRESETS[id].baseUrl;
  switch (CLOUD_PRESETS[id].wire) {
    case 'anthropic': return probeAnthropic(base, acc.key, 8000, acc.workspaceId);
    case 'gemini': return probeGemini(base, acc.key);
    default: return probeOpenAi(base, acc.key, 8000, id);
  }
}

export function cloudChat(
  id: CloudProviderId,
  s: ProviderSettings,
  system: string,
  user: string,
  opts: ChatStreamOpts,
): Promise<TransportResult> {
  const acc = cloudAccount(s, id);
  switch (CLOUD_PRESETS[id].wire) {
    case 'anthropic': return anthropicChat(acc.baseUrl, acc.key, acc.model, system, user, opts, acc.workspaceId);
    case 'gemini': return geminiChat(acc.baseUrl, acc.key, acc.model, system, user, opts);
    default: return openAiChat(acc.baseUrl, acc.key, acc.model, system, user, { ...opts, cloud: id });
  }
}

/**
 * The URLs a detection pass tries, in order: whatever is configured first, then
 * the usual local addresses. Shared so the "can any of these work from here?"
 * pre-check in `autoDetect` asks about exactly the list `detect` would probe.
 */
export const ollamaCandidates = (s: ProviderSettings): string[] =>
  [s.ollamaBaseUrl, ...OLLAMA_CANDIDATE_URLS].filter((v, i, a) => !!v && a.indexOf(v) === i);

export type ConnState = 'unknown' | 'checking' | 'ready' | 'error' | 'off';

export interface TestResult {
  ok: boolean;
  ms: number;
  reply: string;
  model: string;
  error?: string;
  /** the chain of thought, when the model produced one */
  thinking?: string;
  /** true when the model reasoned and never answered — a named, fixable problem */
  reasoningOnly?: boolean;
}

export interface ProviderStoreState {
  settings: ProviderSettings;
  state: ConnState;
  /** short status line for the banner */
  message: string;
  problem: ConnectionProblem | null;
  ollamaModels: OllamaModel[];
  ollamaVersion: string;
  structured: boolean;
  openaiModels: string[];
  /** model ids each hosted provider's key can actually see, filled by its probe */
  cloudModels: Record<CloudProviderId, string[]>;
  /** live token stream from the current generation */
  streaming: boolean;
  streamText: string;
  /**
   * Live chain-of-thought from the current generation, kept apart from
   * `streamText`. Without this a reasoning model shows nothing at all while it
   * works, which is indistinguishable from a hung request.
   */
  thinkText: string;
  /** true once this session has seen the selected model emit a thinking channel */
  sawThinking: boolean;
  lastTest: TestResult | null;
  /** true once a detect has been attempted in this session */
  probed: boolean;

  set<K extends keyof ProviderSettings>(key: K, value: ProviderSettings[K]): void;
  /** update one field of one hosted provider's account (key / model / baseUrl) */
  setCloud<K extends keyof CloudAccount>(id: CloudProviderId, field: K, value: CloudAccount[K]): void;
  setProvider(id: ProviderId): void;
  detect(): Promise<void>;
  /** run once when the panel opens: find Ollama and adopt it if nothing is set */
  autoDetect(): Promise<void>;
  refreshModels(): Promise<void>;
  testConnection(): Promise<TestResult>;
  reset(): void;
}

const trim = (t: string, n = 400): string => (t.length > n ? t.slice(0, n) + '…' : t);

export const useProviders = create<ProviderStoreState>((set, get) => ({
  settings: loadSettings(),
  state: 'unknown',
  message: '',
  problem: null,
  ollamaModels: [],
  ollamaVersion: '',
  structured: false,
  openaiModels: [],
  cloudModels: { anthropic: [], openai: [], groq: [], gemini: [] },
  streaming: false,
  streamText: '',
  thinkText: '',
  sawThinking: false,
  lastTest: null,
  probed: false,

  set(key, value) {
    const next = { ...get().settings, [key]: value };
    saveSettings(next);
    set({ settings: next });
  },

  setCloud(id, field, value) {
    const cur = get().settings;
    const next: ProviderSettings = {
      ...cur,
      cloud: { ...cur.cloud, [id]: { ...cur.cloud[id], [field]: value } },
    };
    saveSettings(next);
    set({ settings: next });
  },

  setProvider(id) {
    const next = { ...get().settings, provider: id };
    saveSettings(next);
    set({ settings: next, lastTest: null, problem: null, message: '', state: id === 'none' ? 'off' : 'unknown' });
    if (id === 'ollama') void get().detect();
    if (id === 'openai-compatible') void get().refreshModels();
    // A hosted provider is only probed once a key exists: firing a keyless
    // request the moment the picker changes would show a 401 the user has had
    // no chance to avoid.
    if (isCloudProvider(id) && next.cloud[id].key.trim()) void get().refreshModels();
  },

  /**
   * Auto-detect on panel open: probe the configured URL, then localhost and
   * 127.0.0.1. If a daemon answers we list its models and remember the URL.
   */
  async detect() {
    const st = get();
    set({ state: 'checking', message: 'Looking for a local Ollama daemon…', problem: null });
    const probe = await detectOllama(ollamaCandidates(st.settings));
    if (!probe.ok) {
      set({
        state: 'error',
        probed: true,
        problem: probe.problem ?? null,
        message: probe.problem?.message ?? 'No Ollama daemon answered.',
        ollamaModels: [],
      });
      return;
    }
    const settings = { ...get().settings, ollamaBaseUrl: probe.baseUrl };
    if (!settings.ollamaModel || !probe.models.some((m) => m.name === settings.ollamaModel)) {
      settings.ollamaModel = probe.models[0]?.name ?? '';
    }
    saveSettings(settings);
    set({
      settings,
      probed: true,
      state: probe.models.length ? 'ready' : 'error',
      problem: null,
      ollamaModels: probe.models,
      ollamaVersion: probe.version,
      structured: probe.structured,
      message: probe.models.length
        ? `Ollama ${probe.version || ''} at ${probe.baseUrl} — ${probe.models.length} model${probe.models.length === 1 ? '' : 's'}.`.replace('  ', ' ')
        : `Ollama is running at ${probe.baseUrl} but has no models. Pull one, e.g. "ollama pull llama3.2".`,
    });
  },

  /**
   * Panel-open detection. Silent when there is nothing to find: a machine with
   * no Ollama should not be nagged, it should just use the rule-based planner.
   */
  async autoDetect() {
    const st = get();
    if (st.probed || st.state === 'checking') return;
    if (st.settings.provider !== 'none' && st.settings.provider !== 'ollama') {
      // openai-compatible, webllm and every hosted provider are explicit
      // choices — there is nothing on this machine to go looking for.
      set({ probed: true });
      return;
    }
    // Every candidate blocked outright — an https page pointed at a plain-http
    // address on some *other* host, which the browser refuses before sending.
    // Not the localhost case: loopback is exempt, so the hosted editor probes
    // it like anywhere else and, when Ollama is up but has not been told to
    // allow this origin, gets the CORS diagnosis that says how to fix it.
    if (st.settings.provider === 'none' && localProbeBlocked(ollamaCandidates(st.settings))) {
      set({
        probed: true, state: 'off', problem: null,
        message: 'Running on rules — the configured model server is a plain-http address this page cannot reach. '
          + 'Set a reachable one, or a hosted model key, under Model settings.',
      });
      return;
    }
    await st.detect();
    const after = get();
    if (after.state === 'error' && after.settings.provider === 'none' && after.problem?.code === 'offline') {
      // Nothing is listening and the user never asked for Ollama — say so in one
      // quiet line instead of dumping install instructions on someone who is
      // perfectly happy with the rule-based planner.
      set({ state: 'off', problem: null, message: 'No local model server found — running on rules. Set one up under Model settings.' });
      return;
    }
    if (after.state === 'ready' && after.ollamaModels.length && after.settings.provider === 'none') {
      const settings = { ...after.settings, provider: 'ollama' as ProviderId };
      saveSettings(settings);
      set({
        settings,
        message: `Found Ollama at ${settings.ollamaBaseUrl} — using ${settings.ollamaModel}.`,
      });
    }
  },

  async refreshModels() {
    const { settings } = get();
    if (isCloudProvider(settings.provider)) {
      const id = settings.provider;
      set({ state: 'checking', message: `Listing ${CLOUD_PRESETS[id].label} models…`, problem: null });
      const probe = await cloudProbe(id, settings.cloud[id]);
      if (!probe.ok) {
        set({ state: 'error', problem: probe.problem ?? null, message: probe.problem?.message ?? 'Could not list models.' });
        return;
      }
      const next = { ...get().settings };
      // Only adopt a model the key can actually see; the preset default is a
      // suggestion, and an account without access to it would 404 on first use.
      if (!next.cloud[id].model && probe.models.length) {
        const preferred = probe.models.includes(CLOUD_PRESETS[id].defaultModel)
          ? CLOUD_PRESETS[id].defaultModel
          : probe.models[0];
        next.cloud = { ...next.cloud, [id]: { ...next.cloud[id], model: preferred } };
        saveSettings(next);
      }
      set({
        settings: next,
        cloudModels: { ...get().cloudModels, [id]: probe.models },
        state: 'ready',
        problem: null,
        message: `${probe.models.length} model(s) available to this ${CLOUD_PRESETS[id].label} key.`,
      });
      return;
    }
    if (settings.provider === 'ollama' || !settings.provider) {
      const probe = await probeOllamaAt(settings.ollamaBaseUrl);
      set(
        probe.ok
          ? { ollamaModels: probe.models, ollamaVersion: probe.version, structured: probe.structured, state: 'ready', problem: null, message: `${probe.models.length} model(s) at ${probe.baseUrl}.` }
          : { state: 'error', problem: probe.problem ?? null, message: probe.problem?.message ?? 'Could not list models.' },
      );
      return;
    }
    set({ state: 'checking', message: 'Listing models…' });
    const probe = await probeOpenAi(settings.openaiBaseUrl, settings.openaiKey);
    if (!probe.ok) {
      set({ state: 'error', problem: probe.problem ?? null, message: probe.problem?.message ?? 'Could not list models.' });
      return;
    }
    const next = { ...get().settings };
    if (!next.openaiModel && probe.models[0]) {
      next.openaiModel = probe.models[0];
      saveSettings(next);
    }
    set({
      settings: next,
      openaiModels: probe.models,
      state: 'ready',
      problem: null,
      message: `${probe.models.length} model(s) at ${probe.baseUrl}.`,
    });
  },

  /** Round-trip a trivial prompt and report latency plus the actual reply. */
  async testConnection() {
    const { settings } = get();
    set({ state: 'checking', message: 'Testing…', lastTest: null, problem: null, streamText: '', thinkText: '', streaming: true });
    const started = Date.now();
    const sys = 'You are a terse assistant. Answer with a single word.';
    const usr = 'Reply with the single word: ready';
    let res: TestResult;
    const onThinking = (_d: string, whole: string): void => set({ thinkText: whole, sawThinking: true });

    if (isCloudProvider(settings.provider)) {
      const id = settings.provider;
      const acc = cloudAccount(settings, id);
      const r = await cloudChat(id, settings, sys, usr, {
        temperature: 0,
        // Same reason as the other transports: a reasoning model needs room to
        // think before it can say one word, and 24 tokens would manufacture the
        // very "reasoned but silent" failure this test exists to diagnose.
        maxTokens: 512,
        timeoutMs: 60_000,
        onToken: (_d, whole) => set({ streamText: whole }),
        onThinking,
      });
      res = r.ok
        ? { ok: true, ms: r.ms, reply: trim(r.text, 120), model: r.model ?? acc.model, ...(r.thinking ? { thinking: trim(r.thinking, 600) } : {}) }
        : {
            ok: false, ms: Date.now() - started, reply: '', model: acc.model, error: r.message,
            ...(r.thinking ? { thinking: trim(r.thinking, 600) } : {}),
            ...(r.code === 'reasoning-only' ? { reasoningOnly: true } : {}),
          };
      if (!r.ok && r.problem) set({ problem: r.problem });
    } else if (settings.provider === 'webllm') {
      const r = await rawChat(sys, usr, { temperature: 0 });
      res = r.ok
        ? { ok: true, ms: Date.now() - started, reply: trim(r.value, 120), model: 'webllm' }
        : { ok: false, ms: Date.now() - started, reply: '', model: 'webllm', error: `${r.error.code}: ${r.error.message}` };
    } else if (settings.provider === 'openai-compatible') {
      const r = await openAiChat(settings.openaiBaseUrl, settings.openaiKey, settings.openaiModel, sys, usr, {
        temperature: 0,
        // A reasoning model needs room to think before it can say one word;
        // 24 tokens guarantees the very failure we are trying to diagnose.
        maxTokens: 512,
        timeoutMs: 60_000,
        onToken: (_d, whole) => set({ streamText: whole }),
        onThinking,
      });
      res = r.ok
        ? { ok: true, ms: r.ms, reply: trim(r.text, 120), model: r.model ?? settings.openaiModel, ...(r.thinking ? { thinking: trim(r.thinking, 600) } : {}) }
        : {
            ok: false, ms: Date.now() - started, reply: '', model: settings.openaiModel, error: r.message,
            ...(r.thinking ? { thinking: trim(r.thinking, 600) } : {}),
            ...(r.code === 'reasoning-only' ? { reasoningOnly: true } : {}),
          };
      if (!r.ok && r.problem) set({ problem: r.problem });
    } else if (settings.provider === 'ollama') {
      const r = await ollamaChat(settings.ollamaBaseUrl, settings.ollamaModel, sys, usr, {
        temperature: 0,
        maxTokens: 512,
        timeoutMs: 60_000,
        onToken: (_d, whole) => set({ streamText: whole }),
        onThinking,
        think: resolveThink({
          setting: get().settings.think,
          wantJson: false,
          version: get().ollamaVersion,
          knownReasoning: get().sawThinking,
        }),
        // The point of the test is a diagnosis, so it must not silently paper
        // over a reasoning-only reply the way a real request does.
        autoRetry: false,
      });
      res = r.ok
        ? { ok: true, ms: r.ms, reply: trim(r.text, 120), model: r.model ?? settings.ollamaModel, ...(r.thinking ? { thinking: trim(r.thinking, 600) } : {}) }
        : {
            ok: false, ms: Date.now() - started, reply: '', model: settings.ollamaModel, error: r.message,
            ...(r.thinking ? { thinking: trim(r.thinking, 600) } : {}),
            ...(r.code === 'reasoning-only' ? { reasoningOnly: true } : {}),
          };
      if (!r.ok && r.problem) set({ problem: r.problem });
    } else {
      res = {
        ok: false,
        ms: 0,
        reply: '',
        model: 'none',
        error: 'No provider is selected — the copilot is running on rules alone (which is a valid choice).',
      };
    }

    set({
      lastTest: res,
      streaming: false,
      ...(res.thinking ? { sawThinking: true } : {}),
      state: res.ok ? 'ready' : 'error',
      message: res.ok
        ? `${res.model} answered “${res.reply}” in ${res.ms} ms.${res.thinking ? ' It is a reasoning model — it thought first, and the thinking is shown separately.' : ''}`
        : (res.error ?? 'Test failed.'),
    });
    return res;
  },

  reset() {
    saveSettings({ ...DEFAULT_SETTINGS, cloud: emptyCloudAccounts() });
    set({
      settings: { ...DEFAULT_SETTINGS, cloud: emptyCloudAccounts() },
      state: 'unknown', message: '', problem: null, lastTest: null,
      ollamaModels: [], openaiModels: [],
      cloudModels: { anthropic: [], openai: [], groq: [], gemini: [] },
    });
  },
}));

/** True when the selected provider looks usable right now. */
export function providerReady(): boolean {
  const { settings, state } = useProviders.getState();
  switch (settings.provider) {
    case 'ollama':
      return state === 'ready' && !!settings.ollamaModel;
    case 'openai-compatible':
      return !!settings.openaiModel;
    case 'anthropic': case 'openai': case 'groq': case 'gemini': {
      const acc = cloudAccount(settings, settings.provider);
      // A hosted provider is ready when it has a key and a model. `state` is
      // not required: the probe costs a round trip and is not worth forcing on
      // someone who pasted a key they know is good.
      return !!acc.key.trim() && !!acc.model;
    }
    case 'webllm':
      return isLLMReady();
    default:
      return false;
  }
}

/** A one-line description of what the copilot will use for the next request. */
export function providerSummary(): string {
  const { settings, state } = useProviders.getState();
  switch (settings.provider) {
    case 'ollama':
      return settings.ollamaModel
        ? `Ollama · ${settings.ollamaModel}${state === 'ready' ? '' : ' (not verified)'}`
        : 'Ollama · no model chosen';
    case 'openai-compatible':
      return settings.openaiModel ? `OpenAI-compatible · ${settings.openaiModel}` : 'OpenAI-compatible · no model id';
    case 'anthropic': case 'openai': case 'groq': case 'gemini': {
      const acc = cloudAccount(settings, settings.provider);
      const label = CLOUD_PRESETS[settings.provider].label;
      return acc.key.trim() ? `${label} · ${acc.model}` : `${label} · no API key`;
    }
    case 'webllm':
      return isLLMReady() ? 'WebLLM (in-browser)' : 'WebLLM · not loaded';
    default:
      return 'Rule-based only';
  }
}

/**
 * The seam. Returns the chat function for the selected provider, or undefined
 * when there is no model — in which case `planEdit` uses the deterministic
 * router alone, which is a supported mode, not a failure.
 */
export function providerChat(opts: { json?: boolean } = {}): ChatFn | undefined {
  const st = useProviders.getState();
  const { settings } = st;
  const wantJson = settings.jsonMode && opts.json !== false;

  const onToken = (_d: string, whole: string): void => {
    useProviders.setState({ streamText: whole, streaming: true });
  };
  const onThinking = (_d: string, whole: string): void => {
    useProviders.setState({ thinkText: whole, streaming: true, sawThinking: true });
  };
  const finish = (): void => {
    useProviders.setState({ streaming: false });
  };
  /** Notes the transport wants the user to see (a retry, a degraded parameter). */
  const report = (notes?: string[]): void => {
    if (notes?.length) useProviders.setState({ message: notes[notes.length - 1] });
  };

  if (settings.provider === 'ollama') {
    if (!settings.ollamaModel) return undefined;
    return async (system, user): Promise<ChatResult> => {
      useProviders.setState({ streamText: '', thinkText: '', streaming: true });
      const now = useProviders.getState();
      const think = resolveThink({
        setting: settings.think,
        // A structured op-plan needs no chain of thought, and on a reasoning
        // model the thinking eats the same num_predict budget as the answer.
        wantJson,
        version: now.ollamaVersion,
        knownReasoning: now.sawThinking,
      });
      const r = await ollamaChat(settings.ollamaBaseUrl, settings.ollamaModel, system, user, {
        temperature: settings.temperature,
        json: wantJson,
        schema: wantJson && st.structured ? OPS_JSON_SCHEMA : undefined,
        maxTokens: budgetFor({
          instruction: user,
          model: settings.ollamaModel,
          thinking: think !== false,
          override: settings.maxTokens,
        }),
        think,
        thinkSupported: !now.ollamaVersion || supportsThinkParam(now.ollamaVersion),
        onToken,
        onThinking,
      });
      finish();
      report(r.notes);
      if (r.ok) return { ok: true, text: r.text, ...(r.thinking ? { thinking: r.thinking } : {}) };
      if (r.problem) useProviders.setState({ problem: r.problem, state: 'error', message: r.message });
      return { ok: false, code: r.code, message: r.message, ...(r.thinking ? { thinking: r.thinking } : {}) };
    };
  }

  if (settings.provider === 'openai-compatible') {
    if (!settings.openaiModel) return undefined;
    return async (system, user): Promise<ChatResult> => {
      useProviders.setState({ streamText: '', thinkText: '', streaming: true });
      const r = await openAiChat(settings.openaiBaseUrl, settings.openaiKey, settings.openaiModel, system, user, {
        temperature: settings.temperature,
        json: wantJson,
        maxTokens: budgetFor({
          instruction: user,
          model: settings.openaiModel,
          thinking: looksLikeReasoningModel(settings.openaiModel) || useProviders.getState().sawThinking,
          override: settings.maxTokens,
        }),
        onToken,
        onThinking,
      });
      finish();
      if (r.ok) return { ok: true, text: r.text, ...(r.thinking ? { thinking: r.thinking } : {}) };
      if (r.problem) useProviders.setState({ problem: r.problem, state: 'error', message: r.message });
      return { ok: false, code: r.code, message: r.message, ...(r.thinking ? { thinking: r.thinking } : {}) };
    };
  }

  if (isCloudProvider(settings.provider)) {
    const id = settings.provider;
    const acc = cloudAccount(settings, id);
    if (!acc.key.trim() || !acc.model) return undefined;
    return async (system, user): Promise<ChatResult> => {
      useProviders.setState({ streamText: '', thinkText: '', streaming: true });
      const r = await cloudChat(id, settings, system, user, {
        temperature: settings.temperature,
        // Each transport maps this onto its own parameter name: max_tokens for
        // OpenAI/Groq (max_completion_tokens on the GPT-5 and o-series models),
        // max_tokens for Anthropic, maxOutputTokens for Gemini.
        json: wantJson,
        maxTokens: budgetFor({
          instruction: user,
          model: acc.model,
          thinking: looksLikeReasoningModel(acc.model) || useProviders.getState().sawThinking,
          override: settings.maxTokens,
        }),
        onToken,
        onThinking,
      });
      finish();
      report(r.notes);
      if (r.ok) return { ok: true, text: r.text, ...(r.thinking ? { thinking: r.thinking } : {}) };
      if (r.problem) useProviders.setState({ problem: r.problem, state: 'error', message: r.message });
      return { ok: false, code: r.code, message: r.message, ...(r.thinking ? { thinking: r.thinking } : {}) };
    };
  }

  // 'webllm', and 'none' when a WebLLM model happens to be resident already —
  // a loaded model is never ignored just because the picker says "no model".
  if (isLLMReady()) {
    return async (system, user): Promise<ChatResult> => {
      const r = await rawChat(system, user, {
        temperature: settings.temperature,
        maxTokens: budgetFor({ instruction: user, override: settings.maxTokens }),
      });
      return r.ok ? { ok: true, text: r.value } : { ok: false, code: r.error.code, message: r.error.message };
    };
  }

  return undefined;
}
