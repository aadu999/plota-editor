/**
 * The Anthropic (Claude) transport: `GET {base}/v1/models`,
 * `POST {base}/v1/messages`.
 *
 * It cannot share `openaiCompat.ts` because every layer differs:
 *
 *   auth      `x-api-key: …` + `anthropic-version: 2023-06-01`, not Bearer
 *   browser   `anthropic-dangerous-direct-browser-access: true` is REQUIRED or
 *             the API sends no CORS headers and the call dies as an opaque
 *             "TypeError: Failed to fetch" with no status to diagnose
 *   body      `system` is a top-level field, not a message; `max_tokens` is
 *             mandatory; there is no `response_format`
 *   reply     `content: [{type:'text', text}]`, not `choices[].message`
 *   stream    typed SSE events (`content_block_delta`), not completion chunks
 *
 * All the parsing and every message lives in the pure `providers.ts`; this file
 * is only I/O. Nothing throws — failures come back as a typed result.
 */
import type { ConnectionProblem } from './providers.ts';
import {
  extractJsonObject,
  CLOUD_PRESETS,
  anthropicChatBody,
  anthropicHeaders,
  anthropicReply,
  cloudProblem,
  parseAnthropicModels,
  parseAnthropicSse,
  reasoningProblem,
  splitThinking,
} from './providers.ts';
import { budgetFor, reasonedButSilent } from './reasoning.ts';
import type { ChatStreamOpts, TransportResult } from './ollama.ts';

/** Accept a bare host or one that already carries /v1; always end up at the root. */
export function anthropicBase(raw: string): string {
  const t = (raw ?? '').trim() || CLOUD_PRESETS.anthropic.baseUrl;
  const withScheme = /^https?:\/\//i.test(t) ? t : `https://${t}`;
  return withScheme.replace(/\/+$/, '').replace(/\/v1$/i, '');
}

export interface CloudProbe {
  ok: boolean;
  baseUrl: string;
  models: string[];
  problem?: ConnectionProblem;
}

/**
 * "Test connection" for Claude: list the models the key can see.
 *
 * `/v1/models` is the cheapest call that proves the key — it bills nothing and
 * still returns 401 for a bad key, so it separates "the key is wrong" from
 * "the model id is wrong" before a single token is generated.
 */
export async function probeAnthropic(
  rawBase: string,
  key: string,
  timeoutMs = 8000,
  workspaceId?: string,
): Promise<CloudProbe> {
  const baseUrl = anthropicBase(rawBase);
  if (!key.trim()) {
    return {
      ok: false,
      baseUrl,
      models: [],
      problem: {
        code: 'unauthorized',
        message: 'No Anthropic API key has been entered.',
        help: `Paste an ${CLOUD_PRESETS.anthropic.keyName} into the field above. Get one at ${CLOUD_PRESETS.anthropic.keyUrl}.`,
      },
    };
  }
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(new Error('timeout')), timeoutMs);
  try {
    const res = await fetch(`${baseUrl}/v1/models?limit=100`, {
      headers: anthropicHeaders(key, workspaceId),
      signal: ctl.signal,
      cache: 'no-store',
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      return { ok: false, baseUrl, models: [], problem: cloudProblem('anthropic', { status: res.status, baseUrl, detail }) };
    }
    const raw: unknown = await res.json();
    return { ok: true, baseUrl, models: parseAnthropicModels(raw) };
  } catch (err) {
    return { ok: false, baseUrl, models: [], problem: cloudProblem('anthropic', { error: err, baseUrl }) };
  } finally {
    clearTimeout(timer);
  }
}

/** Hard ceiling on one request, however steadily it streams. */
const ANTHROPIC_MAX_TOTAL_MS = 15 * 60_000;

export async function anthropicChat(
  rawBase: string,
  key: string,
  model: string,
  system: string,
  user: string,
  opts: ChatStreamOpts = {},
  workspaceId?: string,
): Promise<TransportResult> {
  const baseUrl = anthropicBase(rawBase);
  if (!model) return { ok: false, code: 'no-model', message: 'Choose a Claude model (Test connection lists the ones this key can use).' };
  if (!key.trim()) {
    const problem = cloudProblem('anthropic', { status: 401, baseUrl });
    return { ok: false, code: 'unauthorized', message: 'No Anthropic API key has been entered.', problem };
  }

  const started = Date.now();
  const ctl = new AbortController();
  // `timeoutMs` is how long the API may go *silent*: every received chunk
  // re-arms it, so a long plan that is still streaming is never cut off. A
  // fixed whole-request timer used to abort big generations mid-reply.
  const idleMs = opts.timeoutMs ?? 120_000;
  let timer = setTimeout(() => ctl.abort(new Error('timeout')), idleMs);
  const bump = (): void => { clearTimeout(timer); timer = setTimeout(() => ctl.abort(new Error('timeout')), idleMs); };
  const ceiling = setTimeout(() => ctl.abort(new Error('timeout')), ANTHROPIC_MAX_TOTAL_MS);
  opts.signal?.addEventListener('abort', () => ctl.abort(new Error('aborted')));
  const json = !!opts.json;
  let whole = '';

  try {
    const res = await fetch(`${baseUrl}/v1/messages`, {
      method: 'POST',
      headers: anthropicHeaders(key, workspaceId),
      body: JSON.stringify(anthropicChatBody(model, system, user, {
        temperature: opts.temperature,
        json,
        maxTokens: opts.maxTokens ?? budgetFor({ instruction: user, model }),
        stream: true,
      })),
      signal: ctl.signal,
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      const problem = cloudProblem('anthropic', { status: res.status, baseUrl, detail });
      return { ok: false, code: problem.code, message: problem.message, problem };
    }

    let think = '';
    let err: string | undefined;
    const reader = res.body?.getReader?.();
    if (reader) {
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        bump();
        buf += dec.decode(value, { stream: true });
        const { events, rest } = parseAnthropicSse(buf);
        buf = rest;
        for (const ev of events) {
          if (ev.error) err = ev.error;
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
      // No streaming body reader (node's fetch in a test, or a proxy that
      // buffered). Both shapes are accepted: an SSE blob, or a plain Message.
      const text = await res.text();
      const { events } = parseAnthropicSse(text.endsWith('\n') ? text : text + '\n');
      if (events.length) {
        for (const ev of events) {
          if (ev.error) err = ev.error;
          whole += ev.text;
          think += ev.thinking ?? '';
        }
      } else {
        try {
          const reply = anthropicReply(JSON.parse(text));
          whole = reply.text;
          think = reply.thinking;
        } catch {
          whole = '';
        }
      }
    }

    ({ text: whole, thinking: think } = splitThinking(whole, think));

    if (err) return { ok: false, code: 'server-error', message: err, ...(think ? { thinking: think } : {}) };

    // JSON mode is a system rule, not a prefill (current models reject one),
    // so a reply can still arrive fenced or with a stray line around it.
    if (json && whole.trim()) whole = extractJsonObject(whole);

    if (reasonedButSilent(whole, think)) {
      return {
        ok: false,
        code: 'reasoning-only',
        message: `${model} returned thinking blocks but no text block.`,
        problem: reasoningProblem(model),
        thinking: think,
      };
    }
    if (!whole.trim()) return { ok: false, code: 'empty', message: `${model} returned no text.` };
    return { ok: true, text: whole, ms: Date.now() - started, model, ...(think ? { thinking: think } : {}) };
  } catch (e) {
    const problem = cloudProblem('anthropic', { error: e, baseUrl });
    if (whole) {
      // The connection was up and streaming: this is not a CORS block, so do
      // not send the user off to check proxies and extensions.
      const why = problem.code === 'timeout' ? `went silent for ${Math.round(idleMs / 1000)}s` : 'dropped the connection';
      problem.message = `${model} ${why} after ${whole.length.toLocaleString()} characters of the reply.`;
      problem.help = 'The reply was cut off mid-stream (network hiccup, laptop sleep, or an API overload). Retry; for very large diagrams, ask for one section at a time.';
      return { ok: false, code: 'stream-cut', message: problem.message, problem };
    }
    return { ok: false, code: problem.code, message: problem.message, problem };
  } finally {
    clearTimeout(timer);
    clearTimeout(ceiling);
  }
}
