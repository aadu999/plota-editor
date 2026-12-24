/**
 * The Google Gemini transport: `GET {base}/models`,
 * `POST {base}/models/{model}:streamGenerateContent?alt=sse`.
 *
 * WHY THE NATIVE API AND NOT GOOGLE'S OPENAI SHIM
 * ------------------------------------------------
 * Google also publishes an OpenAI-compatible endpoint at
 * `…/v1beta/openai/chat/completions`, which would have reused
 * `openaiCompat.ts` for free. The native shape is used instead because the two
 * things this pipeline depends on are first-class here and only partially
 * mapped there:
 *
 *   • JSON mode is `generationConfig.responseMimeType: 'application/json'`,
 *     which is decoder-enforced, versus the shim's `response_format` pass-through.
 *   • The reply budget is `generationConfig.maxOutputTokens` — the shim maps
 *     `max_tokens` onto it, but silently, and thought tokens are counted
 *     differently on the two paths.
 *
 * Both are one HTTP call either way, so the deciding factor was which one is
 * documented as stable. Everything parsed here lives in `providers.ts`.
 */
import type { ConnectionProblem } from './providers.ts';
import {
  CLOUD_PRESETS,
  cloudProblem,
  geminiChatBody,
  geminiHeaders,
  geminiModelId,
  geminiReply,
  geminiStopProblem,
  parseGeminiModels,
  parseGeminiSse,
  reasoningProblem,
  splitThinking,
} from './providers.ts';
import { budgetFor, reasonedButSilent } from './reasoning.ts';
import type { ChatStreamOpts, TransportResult } from './ollama.ts';
import type { CloudProbe } from './anthropic.ts';

/** Accept a bare host or a full root; always end up at a `/v1beta`-style root. */
export function geminiBase(raw: string): string {
  const t = (raw ?? '').trim() || CLOUD_PRESETS.gemini.baseUrl;
  const withScheme = /^https?:\/\//i.test(t) ? t : `https://${t}`;
  const clean = withScheme.replace(/\/+$/, '');
  return /\/v\d+[a-z]*$/i.test(clean) ? clean : `${clean}/v1beta`;
}

const noKey = (baseUrl: string): CloudProbe => ({
  ok: false,
  baseUrl,
  models: [],
  problem: {
    code: 'unauthorized',
    message: 'No Google Gemini API key has been entered.',
    help: `Paste a ${CLOUD_PRESETS.gemini.keyName} into the field above. Get one free at ${CLOUD_PRESETS.gemini.keyUrl}.`,
  },
});

/**
 * "Test connection": list the models this key can call.
 *
 * Gemini reports a bad key as HTTP 400 with `status: "INVALID_ARGUMENT"` as
 * often as 401/403, so the raw body is passed to `cloudProblem` and shown —
 * "API key not valid" in the detail is what actually tells the user which of
 * the two it was.
 */
export async function probeGemini(rawBase: string, key: string, timeoutMs = 8000): Promise<CloudProbe> {
  const baseUrl = geminiBase(rawBase);
  if (!key.trim()) return noKey(baseUrl);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(new Error('timeout')), timeoutMs);
  try {
    const res = await fetch(`${baseUrl}/models?pageSize=200`, {
      headers: geminiHeaders(key),
      signal: ctl.signal,
      cache: 'no-store',
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      return { ok: false, baseUrl, models: [], problem: cloudProblem('gemini', { status: res.status, baseUrl, detail }) };
    }
    const raw: unknown = await res.json();
    return { ok: true, baseUrl, models: parseGeminiModels(raw) };
  } catch (err) {
    return { ok: false, baseUrl, models: [], problem: cloudProblem('gemini', { error: err, baseUrl }) };
  } finally {
    clearTimeout(timer);
  }
}

export async function geminiChat(
  rawBase: string,
  key: string,
  model: string,
  system: string,
  user: string,
  opts: ChatStreamOpts = {},
): Promise<TransportResult> {
  const baseUrl = geminiBase(rawBase);
  const id = geminiModelId(model);
  if (!id) return { ok: false, code: 'no-model', message: 'Choose a Gemini model (Test connection lists the ones this key can use).' };
  if (!key.trim()) {
    const problem = noKey(baseUrl).problem as ConnectionProblem;
    return { ok: false, code: 'unauthorized', message: problem.message, problem };
  }

  const started = Date.now();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(new Error('timeout')), opts.timeoutMs ?? 180_000);
  opts.signal?.addEventListener('abort', () => ctl.abort(new Error('aborted')));

  try {
    const res = await fetch(`${baseUrl}/models/${encodeURIComponent(id)}:streamGenerateContent?alt=sse`, {
      method: 'POST',
      headers: geminiHeaders(key),
      body: JSON.stringify(geminiChatBody(system, user, {
        temperature: opts.temperature,
        json: opts.json,
        maxTokens: opts.maxTokens ?? budgetFor({ instruction: user, model: id }),
      })),
      signal: ctl.signal,
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      const problem = cloudProblem('gemini', { status: res.status, baseUrl, detail });
      return { ok: false, code: problem.code, message: problem.message, problem };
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
        const { events, rest } = parseGeminiSse(buf);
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
      const text = await res.text();
      const { events } = parseGeminiSse(text.endsWith('\n') ? text : text + '\n');
      if (events.length) {
        for (const ev of events) {
          if (ev.error) err = ev.error;
          whole += ev.text;
          think += ev.thinking ?? '';
        }
      } else {
        // `:generateContent` (non-streaming) answers with one whole object;
        // tolerated so a gateway that strips SSE still works.
        try {
          const parsed: unknown = JSON.parse(text);
          const reply = geminiReply(parsed);
          whole = reply.text;
          think = reply.thinking;
          err = geminiStopProblem(parsed) || undefined;
        } catch {
          whole = '';
        }
      }
    }

    ({ text: whole, thinking: think } = splitThinking(whole, think));

    // A MAX_TOKENS / SAFETY stop is only fatal when nothing usable came with
    // it — a truncated but parseable plan is still worth handing on, and the
    // salvage path downstream is better at that decision than this one is.
    if (err && !whole.trim()) return { ok: false, code: 'server-error', message: err, ...(think ? { thinking: think } : {}) };

    if (reasonedButSilent(whole, think)) {
      return {
        ok: false,
        code: 'reasoning-only',
        message: `${id} returned only thought parts (every part was marked thought: true).`,
        problem: reasoningProblem(id),
        thinking: think,
      };
    }
    if (!whole.trim()) return { ok: false, code: 'empty', message: `${id} returned no text.` };
    return {
      ok: true,
      text: whole,
      ms: Date.now() - started,
      model: id,
      ...(think ? { thinking: think } : {}),
      ...(err ? { notes: [err] } : {}),
    };
  } catch (e) {
    const problem = cloudProblem('gemini', { error: e, baseUrl });
    return { ok: false, code: problem.code, message: problem.message, problem };
  } finally {
    clearTimeout(timer);
  }
}
