/**
 * Model settings: pick a provider, point it at a server, test it, and see
 * exactly what went wrong when it does not answer.
 *
 * Nothing in here downloads anything by itself. Ollama detection is a 3 s
 * probe of a loopback port; the WebLLM download only starts when the user
 * presses the button that names its size.
 */
import { useEffect, useState } from 'react';
import type { JSX } from 'react';
import { Button, Check, Field, Progress, Section, SelectInput } from '../ui/bits';
import { useAI } from './index';
import { useProviders } from './providerStore.ts';
import { CAPABILITIES, CLOUD_PRESETS, PROVIDERS, cloudAccount, formatBytes, isCloudProvider, maskKey, providerDef } from './providers.ts';
import type { CloudProviderId, ProviderId } from './providers.ts';
import { budgetFor, supportsThinkParam } from './reasoning.ts';
import type { ThinkSetting } from './reasoning.ts';
import { LLM_MODELS } from './llm';

function CopyBlock({ text }: { text: string }): JSX.Element {
  const [copied, setCopied] = useState(false);
  return (
    <div className="cp-help" data-testid="provider-help">
      <pre className="cp-help-pre">{text}</pre>
      <Button
        small
        onClick={() => {
          void navigator.clipboard?.writeText(text).then(
            () => { setCopied(true); setTimeout(() => setCopied(false), 1800); },
            () => setCopied(false),
          );
        }}
      >
        {copied ? 'Copied' : 'Copy these steps'}
      </Button>
    </div>
  );
}

/**
 * `codes` / `exclude` let the CORS case surface at the top of the panel — the
 * user must not have to go hunting inside a collapsed section for the one
 * message that explains why their running Ollama is invisible to the browser.
 */
export function ProblemCard({ codes, exclude }: { codes?: string[]; exclude?: string[] } = {}): JSX.Element | null {
  const problem = useProviders((s) => s.problem);
  const detect = useProviders((s) => s.detect);
  if (!problem || problem.code === 'ok') return null;
  if (codes && !codes.includes(problem.code)) return null;
  if (exclude && exclude.includes(problem.code)) return null;
  return (
    <div className={'cp-problem code-' + problem.code} data-testid="provider-problem" data-code={problem.code}>
      <p className="cp-problem-h">{problem.message}</p>
      <CopyBlock text={problem.help} />
      <Button small kind="primary" onClick={() => { void detect(); }}>
        Retry
      </Button>
    </div>
  );
}

function OllamaBlock(): JSX.Element {
  const st = useProviders();
  const s = st.settings;
  const [url, setUrl] = useState(s.ollamaBaseUrl);
  useEffect(() => setUrl(s.ollamaBaseUrl), [s.ollamaBaseUrl]);
  return (
    <>
      <Field label="Ollama URL" wide>
        <input
          className="inp"
          type="text"
          value={url}
          data-testid="ollama-url"
          placeholder="http://localhost:11434"
          onChange={(e) => setUrl(e.target.value)}
          onBlur={() => st.set('ollamaBaseUrl', url)}
          onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
        />
      </Field>
      <div className="sug-act">
        <Button small kind="primary" onClick={() => { void st.detect(); }} disabled={st.state === 'checking'}>
          {st.state === 'checking' ? 'Looking…' : 'Detect Ollama'}
        </Button>
        <Button small onClick={() => { void st.refreshModels(); }}>Refresh models</Button>
      </div>
      {st.ollamaModels.length ? (
        <Field label="Model" wide>
          <select
            className="inp sel"
            data-testid="ollama-model"
            value={s.ollamaModel}
            onChange={(e) => st.set('ollamaModel', e.target.value)}
            onKeyDown={(e) => e.stopPropagation()}
          >
            {st.ollamaModels.map((m) => (
              <option key={m.name} value={m.name}>
                {m.name}{m.parameterSize ? ` · ${m.parameterSize}` : ''}{m.sizeBytes ? ` · ${formatBytes(m.sizeBytes)}` : ''}
              </option>
            ))}
          </select>
        </Field>
      ) : null}
      {st.ollamaVersion ? (
        <p className="hint" data-testid="ollama-version">
          Daemon v{st.ollamaVersion} · {st.structured ? 'JSON schema enforced server-side' : 'JSON mode (this build predates schema enforcement)'}
        </p>
      ) : null}
    </>
  );
}

function OpenAiBlock(): JSX.Element {
  const st = useProviders();
  const s = st.settings;
  const [url, setUrl] = useState(s.openaiBaseUrl);
  const [key, setKey] = useState(s.openaiKey);
  const [model, setModel] = useState(s.openaiModel);
  useEffect(() => setUrl(s.openaiBaseUrl), [s.openaiBaseUrl]);
  useEffect(() => setModel(s.openaiModel), [s.openaiModel]);
  return (
    <>
      <Field label="Base URL" wide>
        <input
          className="inp" type="text" value={url} data-testid="openai-url"
          placeholder="http://localhost:1234/v1"
          onChange={(e) => setUrl(e.target.value)}
          onBlur={() => st.set('openaiBaseUrl', url)}
          onKeyDown={(e) => e.stopPropagation()}
        />
      </Field>
      <Field label="API key" wide>
        <input
          className="inp" type="password" value={key} placeholder="(often not needed locally)"
          data-testid="openai-key"
          onChange={(e) => setKey(e.target.value)}
          onBlur={() => st.set('openaiKey', key)}
          onKeyDown={(e) => e.stopPropagation()}
        />
      </Field>
      <RememberKeys />
      <Field label="Model id" wide>
        {st.openaiModels.length ? (
          <SelectInput value={s.openaiModel} options={st.openaiModels} onChange={(v) => st.set('openaiModel', v)} />
        ) : (
          <input
            className="inp" type="text" value={model} placeholder="e.g. qwen2.5-7b-instruct"
            data-testid="openai-model"
            onChange={(e) => setModel(e.target.value)}
            onBlur={() => st.set('openaiModel', model)}
            onKeyDown={(e) => e.stopPropagation()}
          />
        )}
      </Field>
      <div className="sug-act">
        <Button small onClick={() => { void st.refreshModels(); }}>List models</Button>
      </div>
      <p className="hint">The key is stored in this browser only, in localStorage. Nothing is sent anywhere except the base URL above.</p>
    </>
  );
}

/** Keep keys after the tab closes (localStorage) — off by default. */
function RememberKeys(): JSX.Element {
  const st = useProviders();
  return (
    <label className="hint" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
      <input
        type="checkbox" data-testid="remember-keys"
        checked={st.settings.rememberKeys}
        onChange={(e) => st.set('rememberKeys', e.target.checked)}
      />
      Remember API keys on this device (otherwise they are forgotten when the tab closes)
    </label>
  );
}

/**
 * One hosted provider: base URL, BYO key, model.
 *
 * The key is a password field AND is echoed back masked, because a password
 * field alone cannot tell you *which* key is stored — and with four providers
 * sharing this panel, "is that my Groq key or my OpenAI one?" is the question
 * that actually gets asked.
 */
function CloudBlock({ id }: { id: CloudProviderId }): JSX.Element {
  const st = useProviders();
  const preset = CLOUD_PRESETS[id];
  const acc = cloudAccount(st.settings, id);
  const stored = st.settings.cloud[id];
  const models = st.cloudModels[id];
  const [key, setKey] = useState(stored.key);
  const [url, setUrl] = useState(stored.baseUrl);
  const [model, setModel] = useState(stored.model);
  const [workspaceId, setWorkspaceId] = useState(stored.workspaceId);
  useEffect(() => setKey(st.settings.cloud[id].key), [id, st.settings.cloud]);
  useEffect(() => setUrl(st.settings.cloud[id].baseUrl), [id, st.settings.cloud]);
  useEffect(() => setModel(st.settings.cloud[id].model), [id, st.settings.cloud]);
  useEffect(() => setWorkspaceId(st.settings.cloud[id].workspaceId), [id, st.settings.cloud]);
  return (
    <>
      <Field label="API key" wide>
        <input
          className="inp" type="password" value={key}
          placeholder={`${preset.keyName} (starts with ${preset.keyPrefix}…)`}
          data-testid={`cloud-key-${id}`}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => setKey(e.target.value)}
          onBlur={() => st.setCloud(id, 'key', key.trim())}
          onKeyDown={(e) => e.stopPropagation()}
        />
      </Field>
      <p className="hint" data-testid={`cloud-key-mask-${id}`}>
        Stored: <span className="mono">{maskKey(stored.key)}</span>
        {' · '}Get a key at <span className="mono">{preset.keyUrl}</span>
      </p>
      <RememberKeys />
      <p className="hint" data-testid={`cloud-key-note-${id}`}>
        Honest note: a key typed into a web page is visible to that page and to anything running in it. It is kept
        for this browser tab only unless you tick “Remember API keys”, which keeps it in this browser’s localStorage on
        this machine. It is sent to <span className="mono">{acc.baseUrl}</span> and
        nowhere else, and it is never written to the console or to an exported file. If that is not a trade you want,
        use Ollama instead — it needs no key at all.
      </p>
      <Field label="Model" wide>
        {models.length ? (
          <SelectInput value={acc.model} options={models} onChange={(v) => st.setCloud(id, 'model', v)} />
        ) : (
          <SelectInput
            value={model || preset.defaultModel}
            options={preset.models}
            onChange={(v) => { setModel(v); st.setCloud(id, 'model', v); }}
          />
        )}
      </Field>
      {!models.length ? (
        <p className="hint">
          These are current suggestions, not what your key can see — press “List models” to replace them with the
          real list for this account.
        </p>
      ) : null}
      {id === 'anthropic' ? (
        <Field label="Workspace ID (optional)" wide>
          <input
            className="inp" type="text" value={workspaceId}
            placeholder="wrkspc-…"
            data-testid="cloud-workspace-anthropic"
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => setWorkspaceId(e.target.value)}
            onBlur={() => st.setCloud('anthropic', 'workspaceId', workspaceId.trim())}
            onKeyDown={(e) => e.stopPropagation()}
          />
        </Field>
      ) : null}
      {id === 'anthropic' ? (
        <p className="hint" data-testid="cloud-workspace-note-anthropic">
          Only needed if "Test connection" or a request says this key "is not scoped to a workspace" — some
          organization-admin keys need it. Leave blank otherwise; it is sent as the{' '}
          <span className="mono">anthropic-workspace-id</span> header on every request when set.
        </p>
      ) : null}
      <div className="sug-act">
        <Button small kind="primary" onClick={() => { void st.refreshModels(); }} disabled={st.state === 'checking'}>
          {st.state === 'checking' ? 'Checking…' : 'List models'}
        </Button>
      </div>
      <Section title="Advanced: base URL" defaultOpen={false}>
        <Field label="Base URL" wide>
          <input
            className="inp" type="text" value={url} placeholder={preset.baseUrl}
            data-testid={`cloud-url-${id}`}
            onChange={(e) => setUrl(e.target.value)}
            onBlur={() => st.setCloud(id, 'baseUrl', url.trim())}
            onKeyDown={(e) => e.stopPropagation()}
          />
        </Field>
        <p className="hint">Blank uses {preset.baseUrl}. Change it only for a gateway or a regional endpoint.</p>
      </Section>
      <p className="hint" data-testid={`cloud-note-${id}`}>{preset.note}</p>
    </>
  );
}

function WebLlmBlock(): JSX.Element {
  const llm = useAI((a) => a.llm);
  const load = useAI((a) => a.loadLLM);
  const unload = useAI((a) => a.unloadLLM);
  const setModel = useAI((a) => a.setLLMModel);
  const def = LLM_MODELS.find((m) => m.id === llm.modelId) ?? LLM_MODELS[0];
  return (
    <>
      {!llm.available ? (
        <p className="ai-err" data-testid="webgpu-missing">
          This browser has no WebGPU, so an in-browser model cannot run here at all. Chrome/Edge 113+ or Safari 18+
          on a machine with a supported GPU is required — check <code>chrome://gpu</code>. Ollama (above) needs no
          WebGPU and is the better route on this machine.
        </p>
      ) : null}
      <Field label="Model" wide>
        <SelectInput
          value={llm.modelId}
          options={LLM_MODELS.map((m) => ({ value: m.id, label: `${m.label} — ${m.sizeMB} MB download, ~${m.vramMB} MB VRAM` }))}
          onChange={setModel}
        />
      </Field>
      {def.note ? <p className="hint">{def.note}</p> : null}
      {llm.state === 'loading' ? (
        <>
          <Progress value={llm.progress} label={`${Math.round(llm.progress * 100)}%`} />
          <p className="hint" data-testid="webllm-progress">{llm.text ?? 'Fetching model shards…'}</p>
        </>
      ) : null}
      {llm.state === 'error' ? (
        <div className="cp-problem" data-testid="webllm-error">
          <p className="cp-problem-h">The model could not be loaded.</p>
          <p className="hint">{llm.error}</p>
          <CopyBlock
            text={
              'Common causes, in order:\n' +
              '  1. Not enough GPU memory — pick a smaller model in the dropdown above (Llama 3.2 1B needs ~1.1 GB).\n' +
              '  2. The download was interrupted — the cache is resumable, just press Load again.\n' +
              '  3. Browser storage is full or the tab is in private mode — WebLLM caches ~1.5 GB in the Cache Storage API.\n' +
              '  4. WebGPU is present but the adapter cannot compile shaders (common in VMs and remote desktops) — check chrome://gpu.\n\n' +
              'If none of those apply, use Ollama instead: it runs outside the browser and has no WebGPU requirement.'
            }
          />
        </div>
      ) : null}
      <div className="sug-act">
        {llm.state !== 'ready' ? (
          <Button
            small
            kind="primary"
            disabled={!llm.available || llm.state === 'loading'}
            onClick={() => { void load(); }}
          >
            {llm.state === 'loading'
              ? `Loading ${Math.round(llm.progress * 100)}%`
              : llm.state === 'error' ? `Retry (${def.sizeMB} MB)` : `Load model (${def.sizeMB} MB)`}
          </Button>
        ) : (
          <Button small onClick={() => { void unload(); }}>Unload model</Button>
        )}
        {llm.state === 'loading' ? <span className="hint">The first load fetches ~{def.sizeMB} MB; it is cached afterwards.</span> : null}
      </div>
    </>
  );
}

function EmbeddingsBlock(): JSX.Element {
  const embed = useAI((a) => a.embed);
  const load = useAI((a) => a.loadEmbedder);
  return (
    <>
      <p className="hint">
        Optional. Sharpens “find by meaning”, grouping and duplicate detection. Runs on CPU (WASM) if there is no
        WebGPU, so it works almost everywhere. Search still works without it, using word overlap.
      </p>
      {embed.state === 'loading' ? (
        <>
          <Progress value={embed.progress} label={`${Math.round(embed.progress * 100)}%`} />
          <p className="hint">{embed.file ? `Fetching ${embed.file}` : 'Fetching the embedding model…'} ({embed.device})</p>
        </>
      ) : null}
      {embed.state === 'error' ? (
        <div className="cp-problem" data-testid="embed-error">
          <p className="cp-problem-h">The embedding model could not be loaded.</p>
          <p className="hint">{embed.error}</p>
          <p className="hint">
            It is fetched from huggingface.co, so an offline machine or a blocked CDN will fail here. Everything else
            in this panel keeps working; search falls back to word overlap.
          </p>
        </div>
      ) : null}
      <div className="sug-act">
        {embed.state !== 'ready' ? (
          <Button small disabled={embed.state === 'loading'} onClick={() => { void load(); }}>
            {embed.state === 'loading' ? `${Math.round(embed.progress * 100)}%` : embed.state === 'error' ? 'Retry (23 MB)' : 'Load embeddings (23 MB)'}
          </Button>
        ) : <span className="hint">Ready on {embed.device}.</span>}
      </div>
    </>
  );
}

/**
 * Chain-of-thought policy.
 *
 * A reasoning model spends its whole reply budget thinking and then has nothing
 * left for the answer — and for a structured op-plan the thinking buys nothing
 * anyway. "Auto" therefore sends think:false whenever the pipeline is asking
 * for JSON, which is the common case, and leaves prose requests alone.
 */
function ThinkingBlock(): JSX.Element {
  const st = useProviders();
  const version = st.ollamaVersion;
  const supported = !version || supportsThinkParam(version);
  return (
    <>
      <Field label="Thinking">
        <select
          className="inp sel"
          data-testid="think-setting"
          value={st.settings.think}
          onChange={(e) => st.set('think', e.target.value as ThinkSetting)}
          onKeyDown={(e) => e.stopPropagation()}
        >
          <option value="auto">Auto — off for op-plans, on for prose</option>
          <option value="off">Always off (think: false)</option>
          <option value="on">Always on</option>
          <option value="low">Low effort</option>
          <option value="medium">Medium effort</option>
          <option value="high">High effort</option>
        </select>
      </Field>
      <p className="hint" data-testid="think-hint">
        {st.sawThinking
          ? 'This model streams a chain of thought. It is shown in the panel as a collapsed “thinking…” block, never mixed into the answer. '
          : ''}
        {supported
          ? 'Sent as Ollama’s “think” parameter (0.9+). '
          : `Ollama ${version} predates the “think” parameter, so it is not sent — the setting is remembered for when you upgrade. `}
        {st.settings.think === 'auto'
          ? 'If a reply ever arrives as reasoning with an empty answer, the request is retried once with thinking off and a larger budget, and you are told that happened.'
          : 'Auto is the safer choice unless you are deliberately testing a reasoning model.'}
      </p>
    </>
  );
}

/** num_predict / max_tokens, with the automatic sizing spelled out. */
function BudgetBlock(): JSX.Element {
  const st = useProviders();
  const model = st.settings.provider === 'ollama'
    ? st.settings.ollamaModel
    : isCloudProvider(st.settings.provider)
      ? cloudAccount(st.settings, st.settings.provider).model
      : st.settings.openaiModel;
  const auto = budgetFor({ instruction: 'a typical instruction', context: '', model, thinking: st.sawThinking });
  return (
    <>
      <Field label="Reply budget">
        <input
          className="inp num" type="number" min={0} max={65536} step={256}
          value={st.settings.maxTokens}
          data-testid="max-tokens"
          onChange={(e) => st.set('maxTokens', Math.max(0, Math.min(65536, Math.round(Number(e.target.value) || 0))))}
          onKeyDown={(e) => e.stopPropagation()}
        />
      </Field>
      <p className="hint" data-testid="budget-hint">
        {st.settings.maxTokens > 0
          ? `Fixed at ${st.settings.maxTokens} tokens (num_predict / max_tokens).`
          : `0 = sized automatically from the request and the model — about ${auto} tokens for a typical instruction here, and about three times that when a chain of thought has to fit in the same budget.`}
        {' '}A plan of any size needs a few thousand; the old fixed 1500 was the reason large requests came back truncated.
      </p>
    </>
  );
}

function TestBlock(): JSX.Element {
  const st = useProviders();
  const test = st.testConnection;
  const res = st.lastTest;
  return (
    <>
      <div className="sug-act">
        <Button small kind="primary" disabled={st.state === 'checking'} onClick={() => { void test(); }}>
          {st.state === 'checking' ? 'Testing…' : 'Test connection'}
        </Button>
        {st.streaming && st.streamText ? <span className="mono">{st.streamText.slice(-40)}</span> : null}
      </div>
      {res ? (
        <p className={res.ok ? 'hint' : 'ai-err'} data-testid="test-result">
          {res.ok
            ? `${res.model} replied “${res.reply}” in ${res.ms} ms.${res.thinking ? ' It reasoned first — that is a reasoning model, and the thinking is kept out of the answer.' : ''}`
            : res.reasoningOnly
              ? `${res.model} is a reasoning model and answered only in its thinking channel — there was no reply to read. The fix is below.`
              : `Test failed: ${res.error}`}
        </p>
      ) : null}
      {res?.thinking ? (
        <details className="cp-stream cp-thinking" data-testid="test-thinking">
          <summary><span className="pill idle">thought</span> <span className="hint">what the model reasoned before answering</span></summary>
          <pre>{res.thinking}</pre>
        </details>
      ) : null}
    </>
  );
}

/** The capability list — deterministic features first, deliberately. */
export function Capabilities(): JSX.Element {
  const free = CAPABILITIES.filter((c) => !c.needsModel);
  const paid = CAPABILITIES.filter((c) => c.needsModel);
  return (
    <Section title="What works without a model" defaultOpen={false}>
      <ul className="cp-caps" data-testid="caps-free">
        {free.map((c) => (
          <li key={c.title}><b>{c.title}</b> — {c.detail}</li>
        ))}
      </ul>
      <p className="hint">These need a language model (Ollama, Claude, OpenAI, Groq, Gemini, an OpenAI-compatible server, or WebLLM):</p>
      <ul className="cp-caps needs" data-testid="caps-model">
        {paid.map((c) => (
          <li key={c.title}><b>{c.title}</b> — {c.detail}</li>
        ))}
      </ul>
    </Section>
  );
}

export default function ModelSettings({ defaultOpen }: { defaultOpen?: boolean }): JSX.Element {
  const st = useProviders();
  const provider = st.settings.provider;
  const def = providerDef(provider);
  return (
    <Section title="Model settings" defaultOpen={defaultOpen ?? false}>
      <Field label="Provider" wide>
        <select
          className="inp sel"
          data-testid="provider-select"
          value={provider}
          onChange={(e) => st.setProvider(e.target.value as ProviderId)}
          onKeyDown={(e) => e.stopPropagation()}
        >
          {PROVIDERS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select>
      </Field>
      <p className="hint">{def.blurb}</p>

      {provider === 'ollama' ? <OllamaBlock /> : null}
      {provider === 'openai-compatible' ? <OpenAiBlock /> : null}
      {isCloudProvider(provider) ? <CloudBlock id={provider} /> : null}
      {provider === 'webllm' ? <WebLlmBlock /> : null}

      {provider !== 'none' ? (
        <>
          <Field label="Temperature">
            <input
              className="inp num" type="number" min={0} max={2} step={0.1}
              value={st.settings.temperature}
              data-testid="temperature"
              onChange={(e) => st.set('temperature', Math.max(0, Math.min(2, Number(e.target.value) || 0)))}
              onKeyDown={(e) => e.stopPropagation()}
            />
          </Field>
          <Check
            checked={st.settings.jsonMode}
            onChange={(v) => st.set('jsonMode', v)}
            label="Ask the server for JSON (keeps the op-plan parser happy)"
          />
          {/* The same checkbox means four different things on the wire, and
              saying which one avoids the "I ticked JSON and Claude still wrote
              a sentence" report. */}
          <p className="hint" data-testid="json-mode-hint">
            {provider === 'anthropic'
              ? 'Claude has no response_format, so this adds a strict JSON-only system rule and Plota lifts the object out of any fence or preamble in the reply.'
              : provider === 'gemini'
                ? 'Sent as generationConfig.responseMimeType = application/json, which Gemini enforces in the decoder.'
                : provider === 'openai' || provider === 'groq' || provider === 'openai-compatible'
                  ? 'Sent as response_format: {"type":"json_object"}.'
                  : 'Sent as Ollama’s format field — a JSON schema on 0.5+, otherwise plain "json".'}
          </p>
          <ThinkingBlock />
          <BudgetBlock />
          <TestBlock />
        </>
      ) : null}

      {/* cors, mixed-content and reasoning-only are raised at the top of the
          panel instead — showing them twice reads as two separate problems. */}
      <ProblemCard exclude={['cors', 'mixed-content', 'reasoning-only']} />

      <Section title="Embeddings (optional, 23 MB)" defaultOpen={false}>
        <EmbeddingsBlock />
      </Section>
      {provider !== 'webllm' ? (
        <Section title="In-browser WebLLM (optional)" defaultOpen={false}>
          <WebLlmBlock />
        </Section>
      ) : null}
    </Section>
  );
}
