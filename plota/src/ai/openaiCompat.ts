/**
 * The OpenAI-compatible transport: `GET {base}/models`, `POST {base}/chat/completions`.
 * LM Studio, llama.cpp's server, vLLM, LiteLLM and Ollama's own /v1 all speak it.
 */
import type { CloudProviderId, ConnectionProblem } from './providers.ts';
import {
  CLOUD_PRESETS, classifyConnection, cloudProblem, normaliseBaseUrl, openAiChatBody, openAiReply,
  parseSse, reasoningProblem, splitThinking,
} from './providers.ts';
import { budgetFor, reasonedButSilent } from './reasoning.ts';
import type { ChatStreamOpts, TransportResult } from './ollama.ts';
import { pageOrigin, reachableNoCors } from './ollama.ts';

/** Accept "http://host:1234", "…/v1" or "…/v1/" and always end up at "…/v1". */
export function apiBase(raw: string): string {
  const b = normaliseBaseUrl(raw, 'http://localhost:1234/v1');
  return /\/v\d+$/.test(b) ? b : `${b}/v1`;
}

const headers = (key: string): Record<string, string> => {
  const h: Record<string, string> = { 'content-type': 'application/json' };
  if (key.trim()) h.authorization = `Bearer ${key.trim()}`;
  return h;
};

/**
 * `cloud` is set when this transport is being used for OpenAI or Groq rather
 * than a local server. Same wire format, completely different failure modes:
 * "start LM Studio and tick Enable CORS" is worse than useless advice to
 * someone whose api.openai.com key has run out of credit, so the hosted case
 * gets the hosted diagnosis.
 */
async function diagnose(
  baseUrl: string,
  error: unknown,
  status?: number,
  cloud?: CloudProviderId,
  detail?: string,
): Promise<ConnectionProblem> {
  if (cloud) return cloudProblem(cloud, { status, error, baseUrl, detail });
  const reachable = status ? true : await reachableNoCors(baseUrl);
  const p = classifyConnection({ error, status, reachable, baseUrl, origin: pageOrigin() });
  if (p.code === 'offline' || p.code === 'cors') {
    return {
      ...p,
      help:
        `${baseUrl} did not answer the browser.\n\n` +
        `  • LM Studio: Developer tab → start the server, and tick "Enable CORS".\n` +
        `  • llama.cpp: run the server; it allows all origins by default.\n` +
        `  • vLLM: start with --allowed-origins '["${pageOrigin()}"]'.\n` +
        `  • Base URL should end in /v1 (e.g. http://localhost:1234/v1).\n\n` +
        `Original diagnosis:\n${p.help}`,
    };
  }
  return p;
}

export interface OpenAiProbe {
  ok: boolean;
  baseUrl: string;
  models: string[];
  problem?: ConnectionProblem;
}

export async function probeOpenAi(
  rawBase: string,
  key: string,
  timeoutMs = 4000,
  cloud?: CloudProviderId,
): Promise<OpenAiProbe> {
  const baseUrl = apiBase(rawBase);
  if (cloud && !key.trim()) {
    const preset = CLOUD_PRESETS[cloud];
    return {
      ok: false,
      baseUrl,
      models: [],
      problem: {
        code: 'unauthorized',
        message: `No ${preset.label} API key has been entered.`,
        help: `Paste a ${preset.keyName} into the field above. Get one at ${preset.keyUrl}.`,
      },
    };
  }
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(new Error('timeout')), cloud ? Math.max(timeoutMs, 8000) : timeoutMs);
  try {
    const res = await fetch(`${baseUrl}/models`, { headers: headers(key), signal: ctl.signal, cache: 'no-store' });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      return { ok: false, baseUrl, models: [], problem: await diagnose(baseUrl, undefined, res.status, cloud, detail) };
    }
    const raw: unknown = await res.json();
    const data = typeof raw === 'object' && raw !== null && Array.isArray((raw as { data?: unknown[] }).data)
      ? (raw as { data: unknown[] }).data
      : [];
    const models = data
      .map((m) => (typeof m === 'object' && m !== null && typeof (m as { id?: unknown }).id === 'string' ? (m as { id: string }).id : ''))
      .filter(Boolean)
      .sort();
    return { ok: true, baseUrl, models };
  } catch (err) {
    return { ok: false, baseUrl, models: [], problem: await diagnose(baseUrl, err, undefined, cloud) };
  } finally {
    clearTimeout(timer);
  }
}

export async function openAiChat(
  rawBase: string,
  key: string,
  model: string,
  system: string,
  user: string,
  opts: ChatStreamOpts & { cloud?: CloudProviderId } = {},
): Promise<TransportResult> {
  const baseUrl = apiBase(rawBase);
  const cloud = opts.cloud;
  if (!model) return { ok: false, code: 'no-model', message: 'Enter the model id your server exposes (Test connection lists them).' };
  const started = Date.now();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(new Error('timeout')), opts.timeoutMs ?? 180_000);
  opts.signal?.addEventListener('abort', () => ctl.abort(new Error('aborted')));

  try {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: headers(key),
      body: JSON.stringify(openAiChatBody(model, system, user, {
        temperature: opts.temperature,
        json: opts.json,
        maxTokens: opts.maxTokens ?? budgetFor({ instruction: user, model }),
        stream: true,
      })),
      signal: ctl.signal,
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      const problem = await diagnose(baseUrl, undefined, res.status, cloud, detail);
      return {
        ok: false,
        code: problem.code,
        message: problem.message + (detail ? ` — ${detail.slice(0, 200)}` : ''),
        problem,
      };
    }

    let whole = '';
    let think = '';
    let err: string | undefined;
    const reader = res.body?.getReader?.();
    if (reader) {
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const { events, rest } = parseSse(buf);
        buf = rest;
        for (const ev of events) {
          if (ev.error) err = ev.error;
          // Reasoning is accumulated separately and never concatenated into
          // `whole`: it is not the answer, and putting it there is what makes
          // a reasoning model look like a model that returned garbage.
          if (ev.thinking) {
            think += ev.thinking;
            opts.onThinking?.(ev.thinking, think);
          }
          if (ev.text) {
            whole += ev.text;
            opts.onToken?.(ev.text, whole);
          }
        }
      }
    } else {
      const text = await res.text();
      const { events } = parseSse(text.endsWith('\n') ? text : text + '\n');
      if (events.length) {
        for (const ev of events) {
          whole += ev.text;
          think += ev.thinking ?? '';
        }
      } else {
        try {
          const reply = openAiReply(JSON.parse(text));
          whole = reply.text;
          think = reply.thinking;
        } catch {
          whole = '';
        }
      }
    }

    // `<think>…</think>` inside the answer channel is the third place a chain
    // of thought hides (see `splitThinking`); peeled off the accumulated buffer
    // so the reasoning-only diagnosis and the salvage below both see it.
    ({ text: whole, thinking: think } = splitThinking(whole, think));

    if (err) return { ok: false, code: 'server-error', message: err, ...(think ? { thinking: think } : {}) };
    if (reasonedButSilent(whole, think)) {
      // There is no portable "turn thinking off" switch across OpenAI-compatible
      // servers — vLLM, llama.cpp and LM Studio all spell it differently — so
      // this one is diagnosed rather than retried, and the reasoning is handed
      // back so the pipeline can still salvage a plan drafted inside it.
      return {
        ok: false,
        code: 'reasoning-only',
        message: `${model} returned reasoning but no answer (choices[0].delta.content stayed empty).`,
        problem: reasoningProblem(model),
        thinking: think,
      };
    }
    if (!whole.trim()) return { ok: false, code: 'empty', message: `${model} returned no text.` };
    return { ok: true, text: whole, ms: Date.now() - started, model, ...(think ? { thinking: think } : {}) };
  } catch (e) {
    const problem = await diagnose(baseUrl, e, undefined, cloud);
    return { ok: false, code: problem.code, message: problem.message, problem };
  } finally {
    clearTimeout(timer);
  }
}
