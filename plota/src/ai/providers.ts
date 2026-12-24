/**
 * Provider registry for the copilot's model boundary — PURE module.
 *
 * The whole AI pipeline already talks to exactly one injected `ChatFn`
 * (`copilot.ts`). This file describes *where* that chat function comes from:
 *
 *   ollama            — a local Ollama daemon over HTTP (streaming NDJSON)
 *   openai-compatible — any /v1/chat/completions server (LM Studio,
 *                       llama.cpp --server, vLLM, LiteLLM, Ollama's own /v1)
 *   webllm            — the in-browser WebGPU model (1.5 GB download)
 *   none              — no model at all; the deterministic planner does the work
 *
 * Nothing here performs I/O or imports a model library, so it is safe to pull
 * into the main bundle and cheap to unit-test. The network halves live in
 * `ollama.ts` / `openaiCompat.ts`, which are imported lazily.
 */

import type { ThinkSetting, ThinkValue } from "./reasoning.ts"
import { isThinkSetting, reasoningOnlyHelp } from "./reasoning.ts"

// ───────────────────────────────────────────────── ids & settings
/**
 * The four hosted providers the user can pick by name. They are a subset of
 * `ProviderId` and every one of them is BYO-key: nothing is proxied through us,
 * each request goes straight from the browser to that vendor's own host.
 */
export type CloudProviderId = "anthropic" | "openai" | "groq" | "gemini"

export type ProviderId =
  | "none"
  | "ollama"
  | "openai-compatible"
  | CloudProviderId
  | "webllm"

export const CLOUD_PROVIDER_IDS: CloudProviderId[] = [
  "anthropic",
  "openai",
  "groq",
  "gemini",
]

export const PROVIDER_IDS: ProviderId[] = [
  "none",
  "ollama",
  "openai-compatible",
  "anthropic",
  "openai",
  "groq",
  "gemini",
  "webllm",
]

export const isCloudProvider = (id: ProviderId): id is CloudProviderId =>
  (CLOUD_PROVIDER_IDS as string[]).includes(id)

/**
 * Which HTTP dialect a provider speaks. Only three exist among the four:
 * OpenAI and Groq are byte-for-byte the same `/chat/completions` shape (so they
 * share `openaiCompat.ts` and differ only by base URL and key), Anthropic and
 * Gemini each need their own transport because request body, auth header,
 * streaming envelope and JSON-mode switch are all different.
 */
export type WireFormat = "openai" | "anthropic" | "gemini"

export interface ProviderDef {
  id: ProviderId
  label: string
  /** one line, shown under the picker */
  blurb: string
  /** true when the provider can stream tokens */
  streams: boolean
  /** true when the provider needs something downloaded/installed by the user */
  local: boolean
}

export const PROVIDERS: ProviderDef[] = [
  {
    id: "none",
    label: "No model (rule-based)",
    blurb:
      "Everything deterministic still works: outlines, critique, tidy, labels, search.",
    streams: false,
    local: false,
  },
  {
    id: "ollama",
    label: "Ollama (local)",
    blurb:
      "Talks to the Ollama daemon on this machine. Nothing leaves the device.",
    streams: true,
    local: true,
  },
  {
    id: "openai-compatible",
    label: "OpenAI-compatible server",
    blurb:
      "LM Studio, llama.cpp server, vLLM, LiteLLM, or any /v1/chat/completions endpoint.",
    streams: true,
    local: false,
  },
  {
    id: "anthropic",
    label: "Anthropic (Claude)",
    blurb:
      "Your own Anthropic API key, called straight from this page. Needs the direct-browser-access header.",
    streams: true,
    local: false,
  },
  {
    id: "openai",
    label: "OpenAI",
    blurb:
      "Your own OpenAI API key, called straight from this page at api.openai.com.",
    streams: true,
    local: false,
  },
  {
    id: "groq",
    label: "Groq",
    blurb:
      "Your own Groq key. OpenAI-shaped API, open-weight models, very fast.",
    streams: true,
    local: false,
  },
  {
    id: "gemini",
    label: "Google Gemini",
    blurb:
      "Your own Google AI Studio key, called at generativelanguage.googleapis.com.",
    streams: true,
    local: false,
  },
  {
    id: "webllm",
    label: "In-browser WebLLM (WebGPU)",
    blurb:
      "Runs entirely in this tab. Needs WebGPU and a one-off ~1.5 GB download.",
    streams: false,
    local: true,
  },
]

export const providerDef = (id: ProviderId): ProviderDef =>
  PROVIDERS.find((p) => p.id === id) ?? PROVIDERS[0]

// ───────────────────────────────────────────────── hosted-provider presets
export interface CloudPreset {
  id: CloudProviderId
  label: string
  wire: WireFormat
  /** default API root, no trailing slash */
  baseUrl: string
  /** what gets used when the user has not chosen one */
  defaultModel: string
  /**
   * A short starting list, NOT an authority. "Test connection" replaces it with
   * whatever the account can actually see — every one of these four providers
   * exposes a model-list endpoint, so a stale entry here is a one-click fix
   * rather than a dead end.
   */
  models: string[]
  /** what the key is called on the vendor's own dashboard */
  keyName: string
  /** where to get one */
  keyUrl: string
  /** the prefix a pasted key normally starts with; '' when the vendor has none */
  keyPrefix: string
  /** one line under the key field */
  note: string
}

export const CLOUD_PRESETS: Record<CloudProviderId, CloudPreset> = {
  anthropic: {
    id: "anthropic",
    label: "Anthropic (Claude)",
    wire: "anthropic",
    baseUrl: "https://api.anthropic.com",
    defaultModel: "claude-sonnet-4-5",
    models: [
      "claude-sonnet-4-5",
      "claude-opus-4-5",
      "claude-haiku-4-5",
      "claude-3-5-haiku-latest",
    ],
    keyName: "ANTHROPIC_API_KEY",
    keyUrl: "https://console.anthropic.com/settings/keys",
    keyPrefix: "sk-ant-",
    note:
      "Calls from a web page need the anthropic-dangerous-direct-browser-access header, which this editor sends. " +
      "That is Anthropic opting the browser in; it does not make the key any less secret.",
  },
  openai: {
    id: "openai",
    label: "OpenAI",
    wire: "openai",
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-5.1",
    models: [
      "gpt-5.1",
      "gpt-5",
      "gpt-5-mini",
      "gpt-4.1",
      "gpt-4.1-mini",
      "gpt-4o",
      "o4-mini",
    ],
    keyName: "OPENAI_API_KEY",
    keyUrl: "https://platform.openai.com/api-keys",
    keyPrefix: "sk-",
    note: "api.openai.com sends CORS headers, so a browser call works without a proxy.",
  },
  groq: {
    id: "groq",
    label: "Groq",
    wire: "openai",
    baseUrl: "https://api.groq.com/openai/v1",
    defaultModel: "llama-3.3-70b-versatile",
    models: [
      "llama-3.3-70b-versatile",
      "openai/gpt-oss-120b",
      "openai/gpt-oss-20b",
      "qwen/qwen3-32b",
      "moonshotai/kimi-k2-instruct",
      "llama-3.1-8b-instant",
    ],
    keyName: "GROQ_API_KEY",
    keyUrl: "https://console.groq.com/keys",
    keyPrefix: "gsk_",
    note: "Groq speaks the OpenAI chat-completions API, so it uses the same transport as OpenAI with a different host.",
  },
  gemini: {
    id: "gemini",
    label: "Google Gemini",
    wire: "gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    defaultModel: "gemini-2.5-flash",
    models: [
      "gemini-2.5-flash",
      "gemini-2.5-pro",
      "gemini-2.5-flash-lite",
      "gemini-3-pro-preview",
    ],
    keyName: "GEMINI_API_KEY",
    keyUrl: "https://aistudio.google.com/apikey",
    keyPrefix: "AIza",
    note:
      "The native generateContent API is used (not the OpenAI-compatibility shim), because JSON mode there is " +
      "responseMimeType: application/json, which is the documented, non-beta switch.",
  },
}

export const cloudPreset = (id: CloudProviderId): CloudPreset =>
  CLOUD_PRESETS[id]

/**
 * A key is a secret the user pasted. It is echoed back to them masked so they
 * can tell *which* key is stored without the whole thing being shoulder-
 * readable, and so a screenshot of this panel does not leak it.
 */
export function maskKey(key: string): string {
  const k = (key ?? "").trim()
  if (!k) return "not set"
  if (k.length <= 12) return "•".repeat(k.length)
  return `${k.slice(0, 6)}…${k.slice(-4)} (${k.length} chars)`
}

export interface ProviderSettings {
  provider: ProviderId
  /** Ollama daemon base URL, no trailing slash */
  ollamaBaseUrl: string
  ollamaModel: string
  /** OpenAI-compatible base URL — with or without the trailing /v1 */
  openaiBaseUrl: string
  openaiKey: string
  openaiModel: string
  /**
   * Per-hosted-provider account: the pasted key, the chosen model and an
   * overridable base URL (for a gateway or a regional endpoint). Kept keyed by
   * provider so switching from Claude to Groq and back does not lose either
   * key — the single `openaiKey` field could only ever hold one.
   */
  cloud: Record<CloudProviderId, CloudAccount>
  temperature: number
  /** ask the server for JSON-shaped output when the pipeline wants JSON */
  jsonMode: boolean
  /**
   * Chain-of-thought policy for reasoning models. "auto" sends think:false for
   * structured op-plans (where thinking is spent budget with no upside) and
   * leaves prose requests alone. See `reasoning.ts`.
   */
  think: ThinkSetting
  /**
   * num_predict / max_tokens. 0 = size it from the request and the model —
   * the old hard-coded 1500 was too small for a plan of any size, and far too
   * small once a chain of thought is spending the same budget.
   */
  maxTokens: number
  /**
   * Keep API keys in localStorage across browser restarts. Off by default:
   * keys then live in sessionStorage only (gone when the tab closes), so a
   * key is not left on a shared machine and is not there for anything that
   * reads this origin's storage later.
   */
  rememberKeys: boolean
}

export interface CloudAccount {
  /** BYO API key. Stored in this browser's localStorage and sent to nothing but this provider's own host. */
  key: string
  model: string
  /** '' ⇒ use the preset's base URL */
  baseUrl: string
  /**
   * Anthropic-only. A key minted outside any workspace (e.g. some
   * organization-admin keys) is rejected by the API with "This API key is not
   * scoped to a workspace" unless every request also carries the
   * `anthropic-workspace-id` header. '' ⇒ omit the header, which is correct
   * for the common case of a workspace-scoped key. Ignored by every other
   * provider.
   */
  workspaceId: string
}

export const emptyCloudAccounts = (): Record<
  CloudProviderId,
  CloudAccount
> => ({
  anthropic: { key: "", model: "", baseUrl: "", workspaceId: "" },
  openai: { key: "", model: "", baseUrl: "", workspaceId: "" },
  groq: { key: "", model: "", baseUrl: "", workspaceId: "" },
  gemini: { key: "", model: "", baseUrl: "", workspaceId: "" },
})

/** The account for a provider, with the preset filled in where the user left blanks. */
export function cloudAccount(
  s: ProviderSettings,
  id: CloudProviderId,
): Required<CloudAccount> {
  const preset = CLOUD_PRESETS[id]
  const acc = s.cloud?.[id] ?? { key: "", model: "", baseUrl: "", workspaceId: "" }
  return {
    key: acc.key ?? "",
    model: acc.model || preset.defaultModel,
    baseUrl: (acc.baseUrl || preset.baseUrl).replace(/\/+$/, ""),
    workspaceId: (acc.workspaceId ?? "").trim(),
  }
}

export const OLLAMA_DEFAULT_URL = "http://localhost:11434"
/** tried in order when auto-detecting */
export const OLLAMA_CANDIDATE_URLS = [
  "http://localhost:11434",
  "http://127.0.0.1:11434",
]

export const DEFAULT_SETTINGS: ProviderSettings = {
  provider: "none",
  ollamaBaseUrl: OLLAMA_DEFAULT_URL,
  ollamaModel: "",
  openaiBaseUrl: "http://localhost:1234/v1",
  openaiKey: "",
  openaiModel: "",
  rememberKeys: false,
  cloud: emptyCloudAccounts(),
  temperature: 0.2,
  jsonMode: true,
  think: "auto",
  maxTokens: 0,
}

export const LS_PROVIDER_KEY = "plota.ai.provider"

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null
const s = (v: unknown, fb: string): string => (typeof v === "string" ? v : fb)
const n = (v: unknown, fb: number): number =>
  typeof v === "number" && Number.isFinite(v) ? v : fb
const b = (v: unknown, fb: boolean): boolean =>
  typeof v === "boolean" ? v : fb

/** Strip trailing slashes; tolerate a bare host:port or a missing scheme. */
export function normaliseBaseUrl(
  raw: string,
  fallback = OLLAMA_DEFAULT_URL,
): string {
  let t = (raw ?? "").trim()
  if (!t) return fallback
  if (!/^https?:\/\//i.test(t)) t = "http://" + t
  return t.replace(/\/+$/, "")
}

/**
 * Settings saved before the hosted providers existed have no `cloud` key at
 * all, so this must produce a complete record from `undefined` — the store
 * reads `settings.cloud[id]` unconditionally.
 */
export function coerceCloud(
  raw: unknown,
): Record<CloudProviderId, CloudAccount> {
  const out = emptyCloudAccounts()
  if (!isRec(raw)) return out
  for (const id of CLOUD_PROVIDER_IDS) {
    const v = raw[id]
    if (!isRec(v)) continue
    out[id] = {
      key: s(v.key, "").trim(),
      model: s(v.model, "").trim(),
      baseUrl: s(v.baseUrl, "").trim().replace(/\/+$/, ""),
      workspaceId: s(v.workspaceId, "").trim(),
    }
  }
  return out
}

/** Coerce arbitrary parsed JSON into settings. Never throws. */
export function coerceSettings(raw: unknown): ProviderSettings {
  if (!isRec(raw)) return { ...DEFAULT_SETTINGS }
  const provider = PROVIDER_IDS.includes(raw.provider as ProviderId)
    ? (raw.provider as ProviderId)
    : DEFAULT_SETTINGS.provider
  const temp = n(raw.temperature, DEFAULT_SETTINGS.temperature)
  return {
    provider,
    ollamaBaseUrl: normaliseBaseUrl(
      s(raw.ollamaBaseUrl, DEFAULT_SETTINGS.ollamaBaseUrl),
      OLLAMA_DEFAULT_URL,
    ),
    ollamaModel: s(raw.ollamaModel, ""),
    openaiBaseUrl: normaliseBaseUrl(
      s(raw.openaiBaseUrl, DEFAULT_SETTINGS.openaiBaseUrl),
      DEFAULT_SETTINGS.openaiBaseUrl,
    ),
    openaiKey: s(raw.openaiKey, ""),
    openaiModel: s(raw.openaiModel, ""),
    cloud: coerceCloud(raw.cloud),
    temperature: Math.max(0, Math.min(2, temp)),
    jsonMode: b(raw.jsonMode, DEFAULT_SETTINGS.jsonMode),
    think: isThinkSetting(raw.think) ? raw.think : DEFAULT_SETTINGS.think,
    maxTokens: Math.max(
      0,
      Math.min(65536, Math.round(n(raw.maxTokens, DEFAULT_SETTINGS.maxTokens))),
    ),
    // settings saved before this choice existed kept their keys: still remembered
    rememberKeys: typeof raw.rememberKeys === "boolean" ? raw.rememberKeys : hasKeys(raw),
  }
}

const SS_KEYS = `${LS_PROVIDER_KEY}:keys`

function hasKeys(raw: Record<string, unknown>): boolean {
  if (typeof raw.openaiKey === "string" && raw.openaiKey) return true
  return isRec(raw.cloud) && Object.values(raw.cloud).some((v) => isRec(v) && typeof v.key === "string" && v.key !== "")
}

/** The keys of `v` alone (for sessionStorage). */
function keysOf(v: ProviderSettings): { openaiKey: string; cloud: Record<string, string> } {
  const cloud: Record<string, string> = {}
  for (const id of CLOUD_PROVIDER_IDS) if (v.cloud[id]?.key) cloud[id] = v.cloud[id].key
  return { openaiKey: v.openaiKey, cloud }
}

/** `v` without any key (what localStorage holds unless keys are remembered). */
function withoutKeys(v: ProviderSettings): ProviderSettings {
  const cloud = { ...v.cloud }
  for (const id of CLOUD_PROVIDER_IDS) cloud[id] = { ...cloud[id], key: "" }
  return { ...v, openaiKey: "", cloud }
}

export function loadSettings(): ProviderSettings {
  try {
    const raw = globalThis.localStorage?.getItem(LS_PROVIDER_KEY)
    const out = raw ? coerceSettings(JSON.parse(raw)) : { ...DEFAULT_SETTINGS, cloud: emptyCloudAccounts() }
    // this tab's keys (kept for the session only) fill in what localStorage does not hold
    const sess = globalThis.sessionStorage?.getItem(SS_KEYS)
    if (sess) {
      const k = JSON.parse(sess) as { openaiKey?: unknown; cloud?: Record<string, unknown> }
      if (!out.openaiKey && typeof k.openaiKey === "string") out.openaiKey = k.openaiKey
      for (const id of CLOUD_PROVIDER_IDS) {
        const key = k.cloud?.[id]
        if (!out.cloud[id].key && typeof key === "string") out.cloud[id] = { ...out.cloud[id], key }
      }
    }
    return out
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

export function saveSettings(v: ProviderSettings): void {
  try {
    globalThis.localStorage?.setItem(LS_PROVIDER_KEY, JSON.stringify(v.rememberKeys ? v : withoutKeys(v)))
    globalThis.sessionStorage?.setItem(SS_KEYS, JSON.stringify(keysOf(v)))
  } catch {
    /* private mode — the session still works, it just will not be remembered */
  }
}

// ───────────────────────────────────────────────── Ollama wire types
export interface OllamaModel {
  name: string
  sizeBytes: number
  /** e.g. "7B" */
  parameterSize?: string
  quantization?: string
  family?: string
}

/** `GET /api/tags` → a sorted, de-duplicated model list. Never throws. */
export function parseTags(raw: unknown): OllamaModel[] {
  const list =
    isRec(raw) && Array.isArray(raw.models)
      ? raw.models
      : Array.isArray(raw)
        ? raw
        : []
  const out: OllamaModel[] = []
  const seen = new Set<string>()
  for (const m of list) {
    if (!isRec(m)) continue
    const name = s(m.name, "") || s(m.model, "")
    if (!name || seen.has(name)) continue
    seen.add(name)
    const det = isRec(m.details) ? m.details : {}
    out.push({
      name,
      sizeBytes: n(m.size, 0),
      parameterSize:
        typeof det.parameter_size === "string" ? det.parameter_size : undefined,
      quantization:
        typeof det.quantization_level === "string"
          ? det.quantization_level
          : undefined,
      family: typeof det.family === "string" ? det.family : undefined,
    })
  }
  return out.sort((a, z) => a.name.localeCompare(z.name))
}

export function formatBytes(bytes: number): string {
  if (!bytes) return ""
  const gb = bytes / 1e9
  if (gb >= 1) return `${gb.toFixed(1)} GB`
  return `${Math.round(bytes / 1e6)} MB`
}

export function modelLabel(m: OllamaModel): string {
  const bits = [
    m.parameterSize,
    m.quantization,
    formatBytes(m.sizeBytes),
  ].filter(Boolean)
  return bits.length ? `${m.name} — ${bits.join(", ")}` : m.name
}

/** `GET /api/version` → "0.5.7", or '' when the shape is unexpected. */
export function parseVersion(raw: unknown): string {
  if (isRec(raw) && typeof raw.version === "string") return raw.version.trim()
  return ""
}

/** Numeric semver compare that tolerates junk and pre-release suffixes. */
export function compareVersions(a: string, z: string): number {
  const parts = (v: string): number[] =>
    v
      .split(/[.+-]/)
      .slice(0, 3)
      .map((p) => {
        const num = parseInt(p, 10)
        return Number.isFinite(num) ? num : 0
      })
  const pa = parts(a)
  const pz = parts(z)
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pz[i] ?? 0)
    if (d) return d < 0 ? -1 : 1
  }
  return 0
}

/**
 * `format: <json-schema>` on /api/chat landed in Ollama 0.5.0. Older daemons
 * only understand the string `"json"`; unknown/blank versions degrade to that,
 * which every version back to 0.1 accepts.
 */
export function supportsStructuredOutput(version: string): boolean {
  if (!version) return false
  return compareVersions(version, "0.5.0") >= 0
}

// ───────────────────────────────────────────────── request payloads
export interface ChatPayloadOpts {
  temperature?: number
  /** ask for JSON output */
  json?: boolean
  /** a JSON schema to enforce (only used when the daemon is new enough) */
  schema?: Record<string, unknown>
  stream?: boolean
  maxTokens?: number
  /**
   * Ollama's `think` parameter. `undefined` omits the field entirely, which is
   * mandatory on daemons older than 0.9 — they reject unknown fields outright.
   */
  think?: ThinkValue
}

/**
 * The old default. Kept as a named constant so the one place that still uses a
 * fixed number is obvious, and so tests can assert we no longer send it.
 */
export const LEGACY_NUM_PREDICT = 1500
/** Used when no caller-supplied budget is available. See `budgetFor`. */
export const DEFAULT_NUM_PREDICT = 4096

/** Body for `POST /api/chat`. */
export function ollamaChatBody(
  model: string,
  system: string,
  user: string,
  opts: ChatPayloadOpts = {},
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model,
    stream: opts.stream !== false,
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    options: {
      temperature: opts.temperature ?? 0.2,
      num_predict: opts.maxTokens ?? DEFAULT_NUM_PREDICT,
    },
  }
  if (opts.json) body.format = opts.schema ?? "json"
  // Only ever present when the caller resolved it — an old daemon rejects the
  // whole request on an unknown field, so "omitted" has to stay possible.
  if (opts.think !== undefined) body.think = opts.think
  return body
}

/**
 * Which field carries the reply budget on an OpenAI-shaped endpoint.
 *
 * OpenAI's reasoning models (the o-series and the GPT-5 family) reject
 * `max_tokens` outright — "Unsupported parameter: 'max_tokens' is not
 * supported with this model. Use 'max_completion_tokens' instead." — and the
 * whole request 400s. Groq, LM Studio, llama.cpp and vLLM all still take
 * `max_tokens`, so the swap is keyed on the model name rather than applied
 * everywhere: getting it wrong in the other direction is just as fatal.
 */
export function openAiTokenParam(
  model: string,
): "max_tokens" | "max_completion_tokens" {
  return /^(o[134](-|$)|gpt-5)/i.test(model.trim())
    ? "max_completion_tokens"
    : "max_tokens"
}

/**
 * The same models accept only the default temperature (1); sending 0.2 is
 * another 400. So the field is omitted for them rather than clamped, because
 * "we did not ask" is the only value they allow.
 */
export const openAiSupportsTemperature = (model: string): boolean =>
  openAiTokenParam(model) === "max_tokens"

/**
 * `response_format: {type:'json_object'}` is refused by OpenAI unless the word
 * "json" appears somewhere in the messages ("'messages' must contain the word
 * 'json' in some form"). Local servers do not care, so the nudge is only added
 * when the prompt does not already say it.
 */
const MENTIONS_JSON = /json/i

/** Body for `POST {base}/chat/completions`. Shared by openai-compatible, OpenAI and Groq. */
export function openAiChatBody(
  model: string,
  system: string,
  user: string,
  opts: ChatPayloadOpts = {},
): Record<string, unknown> {
  const sys =
    opts.json && !MENTIONS_JSON.test(system) && !MENTIONS_JSON.test(user)
      ? `${system}\n\nReply with a single JSON object and nothing else.`
      : system
  const body: Record<string, unknown> = {
    model,
    stream: opts.stream !== false,
    messages: [
      { role: "system", content: sys },
      { role: "user", content: user },
    ],
  }
  if (openAiSupportsTemperature(model))
    body.temperature = opts.temperature ?? 0.2
  body[openAiTokenParam(model)] = opts.maxTokens ?? DEFAULT_NUM_PREDICT
  if (opts.json) body.response_format = { type: "json_object" }
  return body
}

// ───────────────────────────────────────────────── Anthropic wire
export const ANTHROPIC_VERSION = "2023-06-01"

/**
 * Anthropic has no `response_format`. JSON mode used to *prefill* the assistant
 * turn with "{", but current Claude models reject any conversation that ends
 * on an assistant turn ("This model does not support assistant message
 * prefill"), so JSON mode is now the system rule alone and the transport
 * recovers the object from whatever framing the reply comes back in (see
 * `extractJsonObject`).
 */
export const ANTHROPIC_JSON_PREFILL = "{"
export const ANTHROPIC_JSON_RULE =
  "Reply with a single JSON object and nothing else: no prose, no explanation, no markdown fences. Start your reply with { and end it with }."

/**
 * The outermost JSON object in a model reply: drops a ```json fence or a line
 * of preamble/postscript around it. Text with no object is returned as-is so
 * the caller's own parse error still says what came back.
 */
export function extractJsonObject(text: string): string {
  const t = text.trim()
  if (t.startsWith("{") && t.endsWith("}")) return t
  const first = t.indexOf("{")
  const last = t.lastIndexOf("}")
  return first >= 0 && last > first ? t.slice(first, last + 1) : t
}

export function anthropicHeaders(
  key: string,
  workspaceId?: string,
): Record<string, string> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-api-key": key.trim(),
    "anthropic-version": ANTHROPIC_VERSION,
    // Without this header the API answers the browser's preflight with no
    // Access-Control-Allow-Origin and every call fails as an opaque
    // "TypeError: Failed to fetch". It is Anthropic's explicit opt-in for
    // calling the API from a page; the key is still a secret in that page.
    "anthropic-dangerous-direct-browser-access": "true",
  }
  // Some keys (notably org-admin keys minted outside any workspace) are
  // rejected unless the request names the workspace explicitly. Omitted
  // entirely when blank — sending an empty header is not the same as not
  // sending it, and most keys are already workspace-scoped and need nothing.
  const ws = (workspaceId ?? "").trim()
  if (ws) headers["anthropic-workspace-id"] = ws
  return headers
}

/** Body for `POST {base}/v1/messages`. */
export function anthropicChatBody(
  model: string,
  system: string,
  user: string,
  opts: ChatPayloadOpts = {},
): Record<string, unknown> {
  // No assistant prefill: current models 400 on a conversation that ends on
  // an assistant turn. JSON mode is the system rule (see ANTHROPIC_JSON_RULE).
  const messages: Record<string, unknown>[] = [{ role: "user", content: user }]
  return {
    model,
    // Required by the API — unlike OpenAI's, this field has no default and the
    // request 400s without it.
    max_tokens: opts.maxTokens ?? DEFAULT_NUM_PREDICT,
    temperature: opts.temperature ?? 0.2,
    stream: opts.stream !== false,
    system: opts.json ? `${system}\n\n${ANTHROPIC_JSON_RULE}` : system,
    messages,
  }
}

/** Non-streaming `POST /v1/messages` response → answer and reasoning. */
export function anthropicReply(raw: unknown): Reply {
  if (!isRec(raw)) return { text: "", thinking: "" }
  const blocks = Array.isArray(raw.content) ? raw.content : []
  let text = ""
  let thinking = ""
  for (const bl of blocks) {
    if (!isRec(bl)) continue
    if (bl.type === "text" && typeof bl.text === "string") text += bl.text
    else if (bl.type === "thinking" && typeof bl.thinking === "string")
      thinking += bl.thinking
  }
  return splitThinking(text, thinking)
}

/**
 * One `data:` line of an Anthropic SSE stream.
 *
 * The envelope is a typed event per line, not a chunk of a completion:
 *   message_start / content_block_start / content_block_delta ×N /
 *   content_block_stop / message_delta / message_stop
 * Text arrives as `delta.type === 'text_delta'`, extended thinking as
 * `thinking_delta`, and errors as a top-level `{type:'error'}` frame that can
 * appear *mid-stream* after a 200 (overloaded_error is the common one).
 */
export function anthropicEvent(line: string): StreamEvent | undefined {
  const t = line.trim()
  if (!t.startsWith("data:")) return undefined
  const payload = t.slice(5).trim()
  if (!payload || payload === "[DONE]")
    return payload ? { text: "", done: true } : undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(payload)
  } catch {
    return undefined
  }
  if (!isRec(parsed)) return undefined
  const type = typeof parsed.type === "string" ? parsed.type : ""
  if (type === "error") {
    const e = isRec(parsed.error) ? parsed.error : {}
    return {
      text: "",
      done: true,
      error: s(e.message, "The API reported an error."),
    }
  }
  if (type === "message_stop") return { text: "", done: true }
  if (type === "content_block_delta") {
    const d = isRec(parsed.delta) ? parsed.delta : {}
    if (typeof d.text === "string") return { text: d.text, done: false }
    if (typeof d.thinking === "string")
      return { text: "", thinking: d.thinking, done: false }
    return undefined
  }
  if (type === "content_block_start") {
    const bl = isRec(parsed.content_block) ? parsed.content_block : {}
    // A prefilled assistant turn is echoed back in this frame on some builds;
    // the text is real output and must not be dropped.
    if (typeof bl.text === "string" && bl.text)
      return { text: bl.text, done: false }
    return undefined
  }
  return undefined
}

export function parseAnthropicSse(buffer: string): {
  events: StreamEvent[]
  rest: string
} {
  const events: StreamEvent[] = []
  let rest = buffer
  let idx = rest.indexOf("\n")
  while (idx !== -1) {
    const line = rest.slice(0, idx)
    rest = rest.slice(idx + 1)
    idx = rest.indexOf("\n")
    const ev = anthropicEvent(line)
    if (ev) events.push(ev)
  }
  return { events, rest }
}

/** `GET /v1/models` → ids, newest first as the API returns them. */
export function parseAnthropicModels(raw: unknown): string[] {
  const list = isRec(raw) && Array.isArray(raw.data) ? raw.data : []
  const out: string[] = []
  for (const m of list) {
    if (isRec(m) && typeof m.id === "string" && m.id) out.push(m.id)
  }
  return out
}

// ───────────────────────────────────────────────── Gemini wire
/** `models/gemini-2.5-flash` and `gemini-2.5-flash` both mean the same model. */
export const geminiModelId = (model: string): string =>
  model.trim().replace(/^models\//, "")

export function geminiHeaders(key: string): Record<string, string> {
  // The key goes in a header, never in the query string: a URL ends up in
  // history, in referrers and in server logs, and this one is a secret.
  return { "content-type": "application/json", "x-goog-api-key": key.trim() }
}

/** Body for `POST /v1beta/models/{model}:streamGenerateContent?alt=sse`. */
export function geminiChatBody(
  system: string,
  user: string,
  opts: ChatPayloadOpts = {},
): Record<string, unknown> {
  const generationConfig: Record<string, unknown> = {
    temperature: opts.temperature ?? 0.2,
    // Gemini's name for the reply budget. Same number, different key.
    maxOutputTokens: opts.maxTokens ?? DEFAULT_NUM_PREDICT,
  }
  // Gemini's JSON mode is a MIME type, not a response_format object, and it is
  // enforced by the decoder rather than by prompting.
  if (opts.json) generationConfig.responseMimeType = "application/json"
  const body: Record<string, unknown> = {
    contents: [{ role: "user", parts: [{ text: user }] }],
    generationConfig,
  }
  if (system.trim()) body.systemInstruction = { parts: [{ text: system }] }
  return body
}

/** One `generateContent` payload (whole response or one SSE frame) → Reply. */
export function geminiReply(raw: unknown): Reply {
  if (!isRec(raw)) return { text: "", thinking: "" }
  const cands = Array.isArray(raw.candidates) ? raw.candidates : []
  let text = ""
  let thinking = ""
  for (const c of cands) {
    if (!isRec(c)) continue
    const content = isRec(c.content) ? c.content : undefined
    const parts = content && Array.isArray(content.parts) ? content.parts : []
    for (const part of parts) {
      if (!isRec(part) || typeof part.text !== "string") continue
      // Gemini 2.5 marks a thought summary with `thought: true` on the part
      // itself — same channel, different flag, so it is split out here the way
      // Ollama's `message.thinking` is.
      if (part.thought === true) thinking += part.text
      else text += part.text
    }
    break // only candidate 0 is ever asked for
  }
  return splitThinking(text, thinking)
}

/** A blocked prompt or an exhausted budget, reported instead of text. */
export function geminiStopProblem(raw: unknown): string {
  if (!isRec(raw)) return ""
  const fb = isRec(raw.promptFeedback) ? raw.promptFeedback : undefined
  if (fb && typeof fb.blockReason === "string" && fb.blockReason) {
    return `The prompt was blocked by Gemini's safety filter (${fb.blockReason}).`
  }
  const cands = Array.isArray(raw.candidates) ? raw.candidates : []
  const c = isRec(cands[0]) ? cands[0] : undefined
  const reason = c && typeof c.finishReason === "string" ? c.finishReason : ""
  if (reason === "MAX_TOKENS")
    return "Gemini hit maxOutputTokens before finishing. Raise the reply budget."
  if (reason === "SAFETY" || reason === "PROHIBITED_CONTENT")
    return `Gemini stopped the reply (${reason}).`
  if (reason === "RECITATION") return "Gemini stopped the reply (RECITATION)."
  return ""
}

/** One SSE line from `:streamGenerateContent?alt=sse`. */
export function geminiEvent(line: string): StreamEvent | undefined {
  const t = line.trim()
  if (!t.startsWith("data:")) return undefined
  const payload = t.slice(5).trim()
  if (!payload) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(payload)
  } catch {
    return undefined
  }
  if (!isRec(parsed)) return undefined
  if (isRec(parsed.error)) {
    return {
      text: "",
      done: true,
      error: s(parsed.error.message, "The API reported an error."),
    }
  }
  const { text, thinking } = geminiReply(parsed)
  const cands = Array.isArray(parsed.candidates) ? parsed.candidates : []
  const c = isRec(cands[0]) ? cands[0] : undefined
  const finish = c && typeof c.finishReason === "string" ? c.finishReason : ""
  const stop = geminiStopProblem(parsed)
  return {
    text,
    ...(thinking ? { thinking } : {}),
    done: !!finish,
    ...(stop && finish !== "STOP" ? { error: stop } : {}),
  }
}

export function parseGeminiSse(buffer: string): {
  events: StreamEvent[]
  rest: string
} {
  const events: StreamEvent[] = []
  let rest = buffer
  let idx = rest.indexOf("\n")
  while (idx !== -1) {
    const line = rest.slice(0, idx)
    rest = rest.slice(idx + 1)
    idx = rest.indexOf("\n")
    const ev = geminiEvent(line)
    if (ev) events.push(ev)
  }
  return { events, rest }
}

/**
 * `GET /v1beta/models` → the ids that can actually be chatted with.
 *
 * The list includes embedders and `aqa`, which would 400 the moment they were
 * picked, so anything that does not advertise generateContent is dropped.
 */
export function parseGeminiModels(raw: unknown): string[] {
  const list = isRec(raw) && Array.isArray(raw.models) ? raw.models : []
  const out: string[] = []
  for (const m of list) {
    if (!isRec(m) || typeof m.name !== "string") continue
    const methods = Array.isArray(m.supportedGenerationMethods)
      ? m.supportedGenerationMethods
      : []
    if (methods.length && !methods.includes("generateContent")) continue
    const id = geminiModelId(m.name)
    if (id) out.push(id)
  }
  return out.sort()
}

/** The op-plan shape, as a JSON schema for structured output. */
export const OPS_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    note: { type: "string" },
    ops: {
      type: "array",
      items: {
        type: "object",
        properties: { op: { type: "string" }, args: { type: "object" } },
        required: ["op", "args"],
      },
    },
  },
  required: ["ops"],
}

// ───────────────────────────────────────────────── streaming parsers
export interface StreamEvent {
  /** text delta, possibly '' */
  text: string
  /**
   * Chain-of-thought delta, possibly ''. NEVER merged into `text`: a reasoning
   * model's thought process is not its answer, and mixing the two puts prose
   * in front of the JSON parser. Kept so the UI can show that the model is
   * alive, and so an empty answer can still be salvaged from it.
   */
  thinking?: string
  done: boolean
  /** an error the server reported inside the stream */
  error?: string
  /** ns spent, when the daemon reports it on the final frame */
  totalDurationMs?: number
  model?: string
}

/**
 * Split a buffer of NDJSON into whole lines. Returns the parsed events plus the
 * unterminated remainder, which the caller feeds back in with the next chunk.
 */
export function parseNdjson(buffer: string): {
  events: StreamEvent[]
  rest: string
} {
  const events: StreamEvent[] = []
  let rest = buffer
  let idx = rest.indexOf("\n")
  while (idx !== -1) {
    const line = rest.slice(0, idx).trim()
    rest = rest.slice(idx + 1)
    idx = rest.indexOf("\n")
    if (!line) continue
    const ev = ollamaEvent(line)
    if (ev) events.push(ev)
  }
  return { events, rest }
}

/** One NDJSON line from `/api/chat` → a `StreamEvent`, or undefined if junk. */
export function ollamaEvent(line: string): StreamEvent | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    return undefined
  }
  if (!isRec(parsed)) return undefined
  if (typeof parsed.error === "string") {
    return { text: "", done: true, error: parsed.error }
  }
  const msg = isRec(parsed.message) ? parsed.message : undefined
  const text =
    msg && typeof msg.content === "string"
      ? msg.content
      : typeof parsed.response === "string"
        ? parsed.response // /api/generate shape, tolerated
        : ""
  // A reasoning model sends `{"message":{"content":"","thinking":"The"}}` for
  // the whole visible stream. `thinking` is the real field name on /api/chat;
  // `reasoning` and a top-level `thinking` are seen on forks and proxies.
  const thinking =
    (msg && typeof msg.thinking === "string" ? msg.thinking : "") ||
    (msg && typeof msg.reasoning === "string" ? msg.reasoning : "") ||
    (typeof parsed.thinking === "string" ? parsed.thinking : "")
  const dur = n(parsed.total_duration, 0)
  return {
    text,
    ...(thinking ? { thinking } : {}),
    done: parsed.done === true,
    totalDurationMs: dur ? Math.round(dur / 1e6) : undefined,
    model: typeof parsed.model === "string" ? parsed.model : undefined,
  }
}

/** One SSE `data:` line from an OpenAI-compatible stream. */
export function openAiEvent(line: string): StreamEvent | undefined {
  const t = line.trim()
  if (!t.startsWith("data:")) return undefined
  const payload = t.slice(5).trim()
  if (!payload) return undefined
  if (payload === "[DONE]") return { text: "", done: true }
  let parsed: unknown
  try {
    parsed = JSON.parse(payload)
  } catch {
    return undefined
  }
  if (!isRec(parsed)) return undefined
  if (isRec(parsed.error)) {
    return {
      text: "",
      done: true,
      error: s(parsed.error.message, "The server reported an error."),
    }
  }
  const choices = Array.isArray(parsed.choices) ? parsed.choices : []
  const first = isRec(choices[0]) ? choices[0] : undefined
  const delta = first && isRec(first.delta) ? first.delta : undefined
  const message = first && isRec(first.message) ? first.message : undefined
  const text =
    delta && typeof delta.content === "string"
      ? delta.content
      : message && typeof message.content === "string"
        ? message.content
        : ""
  // Which field carries the chain of thought depends on the server, not on the
  // model: vLLM and DeepSeek's own API use `reasoning_content`, OpenRouter and
  // llama.cpp use `reasoning`. Read both, in that order.
  const src = delta ?? message
  const thinking = src
    ? typeof src.reasoning_content === "string"
      ? src.reasoning_content
      : typeof src.reasoning === "string"
        ? src.reasoning
        : ""
    : ""
  const done =
    !!first &&
    typeof first.finish_reason === "string" &&
    first.finish_reason !== ""
  return { text, ...(thinking ? { thinking } : {}), done }
}

export function parseSse(buffer: string): {
  events: StreamEvent[]
  rest: string
} {
  const events: StreamEvent[] = []
  let rest = buffer
  let idx = rest.indexOf("\n")
  while (idx !== -1) {
    const line = rest.slice(0, idx)
    rest = rest.slice(idx + 1)
    idx = rest.indexOf("\n")
    const ev = openAiEvent(line)
    if (ev) events.push(ev)
  }
  return { events, rest }
}

/** Answer plus chain of thought, from either transport. */
export interface Reply {
  text: string
  thinking: string
}

/**
 * The third place a chain of thought hides: inside `message.content` itself,
 * wrapped in `<think>…</think>`.
 *
 * Ollama only splits reasoning into `message.thinking` for models whose
 * template declares a thinking section. Run the same GGUF through llama.cpp's
 * server, LM Studio, or Ollama with a community Modelfile and the tags arrive
 * *in the answer channel* instead — measured on `deepseek-r1:8b` through
 * llama.cpp, `message.content` was `"<think>…2 900 characters…</think>"` and
 * `message.thinking` was absent entirely. Nothing downstream noticed, because
 * `content` was not empty: `extractJson` then read the first `{` it found,
 * which is a *discarded draft* from the middle of the reasoning, and the plan
 * failed validation.
 *
 * So the tags are peeled off here, at the boundary, and their contents are
 * moved to where reasoning belongs. `reasonedButSilent` and the salvage path
 * then behave for a tag-emitting model exactly as they do for Ollama's own
 * `thinking` field.
 *
 * An *unclosed* opening tag is treated as reasoning to the end of the buffer:
 * that is what a reply truncated by `num_predict` looks like, and it is the
 * case where salvage matters most.
 */
const THINK_OPEN = /<(think|thinking|reasoning|thought|reflection)\s*>/i

export function splitThinking(text: string, thinking = ""): Reply {
  if (!text || !THINK_OPEN.test(text)) return { text, thinking }
  const found: string[] = []
  let rest = ""
  let i = 0
  for (;;) {
    const tail = text.slice(i)
    const m = THINK_OPEN.exec(tail)
    if (!m) {
      rest += tail
      break
    }
    rest += tail.slice(0, m.index)
    const tag = m[1].toLowerCase()
    const afterOpen = i + m.index + m[0].length
    const close = new RegExp(`</${tag}\\s*>`, "i").exec(text.slice(afterOpen))
    if (!close) {
      found.push(text.slice(afterOpen))
      break
    }
    found.push(text.slice(afterOpen, afterOpen + close.index))
    i = afterOpen + close.index + close[0].length
  }
  const merged = [thinking, ...found].filter((t) => t.trim()).join("\n")
  return { text: rest.trim(), thinking: merged }
}

/**
 * Non-streaming `/api/chat` response → answer and reasoning.
 *
 * The non-streaming path has exactly the same blind spot as the streaming one:
 * a reasoning model puts the whole reply in `message.thinking` and leaves
 * `message.content` empty.
 */
export function ollamaReply(raw: unknown): Reply {
  if (!isRec(raw)) return { text: "", thinking: "" }
  const msg = isRec(raw.message) ? raw.message : undefined
  const text =
    msg && typeof msg.content === "string"
      ? msg.content
      : typeof raw.response === "string"
        ? raw.response
        : ""
  const thinking =
    (msg && typeof msg.thinking === "string" ? msg.thinking : "") ||
    (msg && typeof msg.reasoning === "string" ? msg.reasoning : "") ||
    (typeof raw.thinking === "string" ? raw.thinking : "")
  return splitThinking(text, thinking)
}

/** Non-streaming `/api/chat` response → text only (the answer channel). */
export const ollamaReplyText = (raw: unknown): string => ollamaReply(raw).text

/** Non-streaming OpenAI-compatible response → answer and reasoning. */
export function openAiReply(raw: unknown): Reply {
  if (!isRec(raw)) return { text: "", thinking: "" }
  const choices = Array.isArray(raw.choices) ? raw.choices : []
  const first = isRec(choices[0]) ? choices[0] : undefined
  const msg = first && isRec(first.message) ? first.message : undefined
  if (!msg) return { text: "", thinking: "" }
  const thinking =
    typeof msg.reasoning_content === "string"
      ? msg.reasoning_content
      : typeof msg.reasoning === "string"
        ? msg.reasoning
        : ""
  return splitThinking(
    typeof msg.content === "string" ? msg.content : "",
    thinking,
  )
}

/** Non-streaming OpenAI-compatible response → text only. */
export const openAiReplyText = (raw: unknown): string => openAiReply(raw).text

// ───────────────────────────────────────────────── failure classification
export type ConnectionCode =
  | "ok"
  | "cors"
  | "offline"
  | "mixed-content"
  | "timeout"
  | "not-found"
  | "unauthorized"
  | "rate-limit"
  | "http"
  | "reasoning-only"
  | "workspace-required"
  | "unknown"

export interface ConnectionProblem {
  code: ConnectionCode
  /** one-line summary */
  message: string
  /** multi-line, copy-pasteable remedy — always shown verbatim */
  help: string
}

/**
 * The connected model answered only in its reasoning channel. This is a
 * *model* problem, not a transport problem, so it never comes out of
 * `classifyConnection` — it is raised by the transport itself and by
 * `testConnection`, and rendered by the same ProblemCard as the CORS case.
 */
export function reasoningProblem(
  model: string,
  opts: { retried?: boolean; budget?: number } = {},
): ConnectionProblem {
  return {
    code: "reasoning-only",
    message: `${model || "The model"} returned reasoning but no answer (message.content was empty).`,
    help: reasoningOnlyHelp(model, opts),
  }
}

export type Platform = "mac" | "windows" | "linux" | "unknown"

export function detectPlatform(ua?: string): Platform {
  const s0 = (
    ua ??
    (typeof navigator !== "undefined" ? navigator.userAgent : "") ??
    ""
  ).toLowerCase()
  if (/mac os x|macintosh|iphone|ipad/.test(s0)) return "mac"
  if (/windows|win32|win64/.test(s0)) return "windows"
  if (/linux|x11|android|cros/.test(s0)) return "linux"
  return "unknown"
}

/**
 * THE message. Ollama only sends `Access-Control-Allow-Origin` for origins in
 * `OLLAMA_ORIGINS`, so a page served from the hosted editor or local dev server
 * gets a CORS failure unless its origin is allowed. Say exactly that, and give
 * the command for the platform the user is actually on.
 */
export function corsHelp(
  origin: string,
  platform: Platform = detectPlatform(),
): string {
  const o = origin || "this page"
  const head =
    `Ollama is running and reachable, but it refused the request from ${o} because that origin is not in OLLAMA_ORIGINS.\n` +
    `This is a browser-only restriction — "curl http://localhost:11434/api/tags" still works, which is why it looks like the daemon is fine.\n` +
    `Restart Ollama with this origin allowed, then press Retry:`
  // A hosted page reaching a daemon on the user's own machine clears one more
  // gate than a local page does: since Chrome 142 (October 2025), a public site
  // touching a loopback or private address triggers the Local Network Access
  // permission prompt, and a dismissed prompt fails the request silently — which
  // looks exactly like a CORS refusal. Worth one line, only where it applies.
  const lna = isLocalOrigin(o)
    ? ""
    : `\n\nIf it still fails after that, check the browser: Chrome asks permission before a public site may reach ` +
      `your local network, and a dismissed prompt fails silently. Look for the local-network prompt, or allow it ` +
      `for this site under the padlock → Site settings.`
  const mac =
    `macOS (the menu-bar app):\n` +
    `  launchctl setenv OLLAMA_ORIGINS "${o}"\n` +
    `  # then quit Ollama from the menu bar and start it again\n` +
    `Or, if you run it in a terminal:\n` +
    `  OLLAMA_ORIGINS="${o}" ollama serve`
  const linux =
    `Linux (systemd service):\n` +
    `  sudo systemctl edit ollama.service\n` +
    `  # add these three lines, save, then:\n` +
    `  [Service]\n` +
    `  Environment="OLLAMA_ORIGINS=${o}"\n` +
    `  sudo systemctl daemon-reload && sudo systemctl restart ollama\n` +
    `Or, running it yourself in a terminal:\n` +
    `  OLLAMA_ORIGINS="${o}" ollama serve`
  const win =
    `Windows (PowerShell):\n` +
    `  setx OLLAMA_ORIGINS "${o}"\n` +
    `  # then quit Ollama from the system tray and start it again\n` +
    `Or, for one session:\n` +
    `  $env:OLLAMA_ORIGINS="${o}"; ollama serve`
  const tail = `OLLAMA_ORIGINS="*" allows every origin — convenient while you try this out, but it lets any page you visit talk to your models, so prefer the exact origin above.`
  const body =
    platform === "mac"
      ? mac
      : platform === "windows"
        ? win
        : platform === "linux"
          ? linux
          : `${mac}\n\n${linux}\n\n${win}`
  return `${head}\n\n${body}\n\n${tail}${lna}`
}

export function offlineHelp(
  baseUrl: string,
  platform: Platform = detectPlatform(),
): string {
  return (
    `Nothing answered at ${baseUrl}, so the Ollama daemon does not look like it is running there.\n\n` +
    `  1. Start it:      ollama serve\n` +
    `  2. Check a model: ollama list      (pull one with e.g. "ollama pull llama3.2")\n` +
    `  3. Confirm it is up: curl ${baseUrl}/api/tags\n\n` +
    (platform === "mac"
      ? "On macOS the menu-bar app starts the daemon for you — look for the llama icon.\n\n"
      : "") +
    `If it is running on another machine or port, put that address in the Ollama URL field above ` +
    `(and start that daemon with OLLAMA_ORIGINS set so the browser is allowed to reach it).`
  )
}

/** A page the user is running themselves, as opposed to a hosted deployment. */
export const isLocalOrigin = (origin: string): boolean =>
  /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:\d+)?\/?$/i.test(origin.trim())

/**
 * Why a plain-http daemon on a **non-loopback** host is unreachable from an
 * https page.
 *
 * Scope matters here, and getting it wrong is what produced a wrong answer
 * once already. This is not the localhost case: `http://localhost:11434` from
 * `https://editor.plota.live` is allowed, because loopback is a potentially
 * trustworthy origin, and when it fails it fails on CORS — see `corsHelp`,
 * which tells the user to put the page's origin in `OLLAMA_ORIGINS`.
 *
 * What lands here is a real block: an https page pointed at something like
 * `http://192.168.1.5:11434`, where the browser refuses before sending and no
 * amount of daemon configuration changes that.
 */
export function mixedContentHelp(baseUrl: string, pageOrigin: string): string {
  const head =
    `This page is served over HTTPS (${pageOrigin}) but ${baseUrl} is a plain-HTTP address on another host, so the ` +
    `browser blocks the request before it is ever sent — Ollama never sees it, and OLLAMA_ORIGINS cannot help ` +
    `because the request never reaches the daemon.`
  const shared =
    `  • Put a TLS-terminating proxy in front of Ollama and enter its https:// URL above, or\n` +
    `  • run Ollama on this machine and point at http://localhost:11434 — a loopback address is exempt from this ` +
    `rule, and only needs its origin added to OLLAMA_ORIGINS.`
  if (isLocalOrigin(pageOrigin)) {
    return `${head}\n\n${shared}\n  • Or open the editor over http:// instead (e.g. http://localhost:5199).`
  }
  return (
    `${head}\n\n${shared}\n` +
    `  • Or connect a hosted model under Model settings — Anthropic, OpenAI, Groq or Gemini. The key stays in this ` +
    `browser and requests go straight to that vendor.`
  )
}

export interface ClassifyInput {
  /** the error fetch threw, if it threw */
  error?: unknown
  /** the HTTP status, when a response did come back */
  status?: number
  /** true when a no-cors probe reached the server (⇒ it is up, CORS blocked us) */
  reachable?: boolean
  baseUrl: string
  origin: string
  platform?: Platform
  /** true when the page is https and the target is http */
  mixedContent?: boolean
}

/**
 * Turn a fetch failure into an honest, actionable diagnosis.
 *
 * A browser gives the same opaque `TypeError: Failed to fetch` for "the server
 * refused the connection" and "the server answered but CORS blocked me", so the
 * caller first re-probes with `mode: 'no-cors'`: an opaque response proves the
 * daemon is up and the real problem is OLLAMA_ORIGINS.
 */
export function classifyConnection(input: ClassifyInput): ConnectionProblem {
  const platform = input.platform ?? detectPlatform()
  const { baseUrl, origin } = input

  if (input.mixedContent) {
    return {
      code: "mixed-content",
      message: "Blocked: an HTTPS page cannot call a plain-HTTP address on another host.",
      help: mixedContentHelp(baseUrl, origin),
    }
  }

  const status = input.status ?? 0
  if (status >= 200 && status < 300)
    return { code: "ok", message: "Connected.", help: "" }
  if (status === 401 || status === 403) {
    return {
      code: "unauthorized",
      message: `The server rejected the credentials (HTTP ${status}).`,
      help: "Check the API key field. LM Studio and llama.cpp usually need no key; vLLM and LiteLLM often do.",
    }
  }
  if (status === 404) {
    return {
      code: "not-found",
      message: `HTTP 404 from ${baseUrl}.`,
      help:
        `That URL answered, but not with the endpoint we asked for.\n` +
        `For Ollama the base URL should be just the host and port (e.g. http://localhost:11434) — no /api and no /v1.\n` +
        `For an OpenAI-compatible server it usually ends in /v1 (e.g. http://localhost:1234/v1).`,
    }
  }
  if (status >= 400) {
    return {
      code: "http",
      message: `The server answered HTTP ${status}.`,
      help: `${baseUrl} is reachable but returned HTTP ${status}. Check the model name and the server's own log.`,
    }
  }

  const err = input.error
  const raw =
    err instanceof Error ? `${err.name}: ${err.message}` : String(err ?? "")
  // transports abort with `new Error("timeout")`, which never says "abort"
  if (/abort|timeout|timed out/i.test(raw)) {
    return {
      code: "timeout",
      message: "The request timed out.",
      help:
        `${baseUrl} did not answer in time. A large model can take a while to load into memory on the first ` +
        `request — try again, or run "ollama run <model>" once in a terminal to warm it up.`,
    }
  }

  if (input.reachable) {
    return {
      code: "cors",
      message:
        "Ollama is running, but the browser blocked the call (CORS / OLLAMA_ORIGINS).",
      help: corsHelp(origin, platform),
    }
  }

  // A TypeError with no successful no-cors probe: nothing is listening. Still
  // mention CORS, because a browser cannot always tell the two apart.
  return {
    code: "offline",
    message: `Could not reach ${baseUrl}.`,
    help:
      `${offlineHelp(baseUrl, platform)}\n\n` +
      `If the daemon IS running and you can curl it, then this is the CORS case instead — ` +
      `the browser hides the difference. Start Ollama with OLLAMA_ORIGINS set:\n\n${corsHelp(origin, platform)}`,
  }
}

/**
 * Diagnose a hosted-provider failure.
 *
 * The three cases that actually happen, and why they need separate messages:
 *
 *   401/403  the key is wrong, revoked, or from the wrong vendor. Each vendor
 *            has a distinct key prefix, so a paste into the wrong field is a
 *            named, checkable mistake rather than "auth failed".
 *   429      out of quota or over the rate limit — the key is FINE, and telling
 *            someone to check their key here wastes their time.
 *   CORS     the browser never delivered the request. For Anthropic that
 *            specifically means the direct-browser-access header was missing;
 *            for the others it means the host is blocked (extension, corporate
 *            proxy, offline).
 */
export function cloudProblem(
  id: CloudProviderId,
  input: {
    status?: number
    error?: unknown
    baseUrl?: string
    detail?: string
  },
): ConnectionProblem {
  const preset = CLOUD_PRESETS[id]
  const baseUrl = input.baseUrl || preset.baseUrl
  const status = input.status ?? 0
  const detail = (input.detail ?? "").trim().slice(0, 300)
  const tail = detail ? `\n\nThe API said:\n${detail}` : ""

  if (status >= 200 && status < 300)
    return { code: "ok", message: "Connected.", help: "" }

  // A key minted outside any workspace (some organization-admin keys) is
  // refused with this exact sentence regardless of HTTP status — Anthropic
  // has sent it as a 400 in practice, but the text is the only stable signal,
  // so it is matched before the generic status-code branches below.
  if (id === "anthropic" && /not scoped to a workspace/i.test(detail)) {
    return {
      code: "workspace-required",
      message: "This Anthropic key is not scoped to a workspace.",
      help:
        `This key isn't tied to a workspace — enter its Workspace ID in Model settings, or use a workspace-scoped key.\n\n` +
        `  • The workspace id looks like "wrkspc-…" and is on the key's page at ${preset.keyUrl}.\n` +
        `  • Paste it into "Workspace ID" under Anthropic settings here; every request will then carry ` +
        `the anthropic-workspace-id header the API asked for.` +
        tail,
    }
  }

  if (status === 401 || status === 403) {
    return {
      code: "unauthorized",
      message: `${preset.label} rejected the API key (HTTP ${status}).`,
      help:
        `The key in this panel is not accepted by ${baseUrl}.\n\n` +
        `  • A ${preset.label} key normally starts with "${preset.keyPrefix}" — check you did not paste a key for a different vendor.\n` +
        `  • Create or re-copy one at ${preset.keyUrl}\n` +
        `  • A revoked or expired key gives exactly this error, as does a key from a different organisation/project.` +
        tail,
    }
  }

  if (status === 429) {
    return {
      code: "rate-limit",
      message: `${preset.label} rate-limited or out of quota (HTTP 429).`,
      help:
        `The key works — ${preset.label} is refusing this request for volume or billing reasons.\n\n` +
        `  • Wait and retry; the copilot sends one request per instruction.\n` +
        `  • Check the plan/credit balance on the ${preset.label} dashboard.\n` +
        `  • A brand-new key on a free tier hits this quickly.` +
        tail,
    }
  }

  if (status === 404) {
    return {
      code: "not-found",
      message: `HTTP 404 from ${baseUrl}.`,
      help:
        `That host answered but not with the endpoint asked for. Two causes:\n\n` +
        `  • The model id does not exist for this account — press "List models" and pick one from the list.\n` +
        `  • The base URL is wrong. The default for ${preset.label} is ${preset.baseUrl}.` +
        tail,
    }
  }

  if (status === 400 || status === 422) {
    return {
      code: "http",
      message: `${preset.label} rejected the request (HTTP ${status}).`,
      help:
        `The call reached ${baseUrl} and was refused as malformed. Usually the model id, ` +
        `or a reply budget larger than the model allows (lower it under "Reply budget").` +
        tail,
    }
  }

  if (status >= 500) {
    return {
      code: "http",
      message: `${preset.label} returned HTTP ${status}.`,
      help: `This is the provider's own error, not a configuration problem here. Retry in a moment.${tail}`,
    }
  }

  const raw =
    input.error instanceof Error
      ? `${input.error.name}: ${input.error.message}`
      : String(input.error ?? "")
  // transports abort with `new Error("timeout")`, which never says "abort"
  if (/abort|timeout|timed out/i.test(raw)) {
    return {
      code: "timeout",
      message: `${preset.label} did not answer in time.`,
      help: `${baseUrl} went quiet mid-request. Retry, or lower the reply budget so the model finishes sooner.`,
    }
  }

  // A bare TypeError from fetch: the browser refused or the network is down.
  // There is no way to tell those apart from script, so both are named.
  const corsExtra =
    id === "anthropic"
      ? `This editor already sends anthropic-dangerous-direct-browser-access: true, which is what makes ` +
        `api.anthropic.com answer a browser at all. If it is still blocked, something between this page and ` +
        `Anthropic is stripping headers — a corporate proxy, an ad blocker, or a strict Content-Security-Policy.\n`
      : `${baseUrl} normally allows browser calls. If it is blocked, something between this page and the ` +
        `provider is intercepting it — an extension, a corporate proxy, or no network at all.\n`
  return {
    code: "cors",
    message: `The browser could not reach ${baseUrl}.`,
    help:
      `The request never completed, so there is no HTTP status to report — that is what a CORS block, ` +
      `a blocked host and an offline machine all look like from inside a page.\n\n` +
      corsExtra +
      `\nThings to check, in order:\n` +
      `  1. Is this machine online?\n` +
      `  2. Open ${preset.keyUrl} in a tab — if that fails too, the whole host is blocked.\n` +
      `  3. Disable extensions for this page and retry.\n` +
      `  4. If you must go through a gateway, put its URL in the Base URL field above.`,
  }
}

// ───────────────────────────────────────────────── capabilities
export interface Capability {
  title: string
  detail: string
  /** false ⇒ works with no model at all */
  needsModel: boolean
}

/** What the copilot can do, split honestly by what a model is needed for. */
export const CAPABILITIES: Capability[] = [
  {
    title: "Outline or notes → diagram",
    detail: 'Numbered lists, "A -> B" arrows, indented notes, pasted code.',
    needsModel: false,
  },
  {
    title: "Check this diagram",
    detail:
      "14 structural, labelling and layout rules, most with a one-click fix.",
    needsModel: false,
  },
  {
    title: "Tidy the layout",
    detail: "Layered auto-layout, alignment and spacing.",
    needsModel: false,
  },
  {
    title: "Label clean-up",
    detail: "Title case, sentence case, shorten, consistent terminology.",
    needsModel: false,
  },
  {
    title: "Find by meaning",
    detail: "Lexical out of the box; sharper with the 23 MB embedder.",
    needsModel: false,
  },
  {
    title: "Smart connect, group, merge duplicates",
    detail: "Ranked by graph position and text similarity.",
    needsModel: false,
  },
  {
    title: "Free-form instructions",
    detail:
      '"add a retry loop after the ACK check" — falls back to the rule planner when no model is set up.',
    needsModel: true,
  },
  {
    title: "Model critique",
    detail: "Prose findings on top of the rule-based ones.",
    needsModel: true,
  },
  {
    title: "Prompt → cloud / ER / sequence diagram",
    detail:
      "Classified from the wording and built by rule; a model only sharpens it.",
    needsModel: false,
  },
  {
    title: "Reasoning models handled",
    detail:
      "Thinking is shown separately, think:false is retried automatically, and a plan drafted inside the reasoning is salvaged.",
    needsModel: true,
  },
  {
    title: "Rewrite labels from a brief",
    detail: 'e.g. "make these read like audit steps".',
    needsModel: true,
  },
]
