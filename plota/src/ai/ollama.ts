/**
 * The Ollama transport: `GET /api/version`, `GET /api/tags`, `POST /api/chat`.
 *
 * Everything here is I/O; all parsing and every user-facing message lives in
 * the pure `providers.ts` so it can be tested without a daemon. Nothing throws:
 * failures come back as a typed `ConnectionProblem` with copy-pasteable help.
 */
import type { ConnectionProblem, OllamaModel, StreamEvent } from './providers.ts';
import {
  classifyConnection,
  normaliseBaseUrl,
  ollamaChatBody,
  ollamaReply,
  parseNdjson,
  parseTags,
  parseVersion,
  reasoningProblem,
  splitThinking,
  supportsStructuredOutput,
} from './providers.ts';
import type { ThinkValue } from './reasoning.ts';
import { budgetFor, isUnknownParamError, looksLikeReasoningModel, reasonedButSilent, retryBudget } from './reasoning.ts';

export const pageOrigin = (): string => {
  try {
    return typeof location !== 'undefined' && location.origin && location.origin !== 'null'
      ? location.origin
      : 'http://localhost:5173';
  } catch {
    return 'http://localhost:5173';
  }
};

const isHttpsPage = (): boolean => {
  try {
    return typeof location !== 'undefined' && location.protocol === 'https:';
  } catch {
    return false;
  }
};

/**
 * A loopback host, which the platform calls **potentially trustworthy**.
 *
 * This is the distinction the mixed-content check got wrong, and it matters:
 * `http://localhost` and `http://127.0.0.1` are secure origins by definition
 * (Secure Contexts; MDN "Mixed content": *local resources are considered to be
 * from secure origins, just like HTTPS origins … including loopback addresses
 * such as http://127.0.0.1/ or http://localhost/*). An https page fetching one
 * of them is therefore **not** mixed content and is **not** blocked.
 *
 * Treating it as blocked cost us the real diagnosis. A hosted page that cannot
 * talk to a local daemon is almost always failing CORS — Ollama only answers
 * origins listed in `OLLAMA_ORIGINS` — and `corsHelp` has said exactly how to
 * fix that, with the right command for the user's platform, all along. The
 * short-circuit here meant that help never ran, and the user was told instead
 * that nothing they did to Ollama could help. That was wrong: adding
 * `https://editor.plota.live` to `OLLAMA_ORIGINS` is precisely what works.
 */
const LOOPBACK = /^https?:\/\/(localhost|127(?:\.\d{1,3}){3}|\[::1\]|0\.0\.0\.0)(:\d+)?$/i;
const isLoopback = (baseUrl: string): boolean => LOOPBACK.test(baseUrl.trim());

/**
 * Genuinely blocked before a packet leaves: an https page may not open a
 * plain-http connection to a **non-loopback** host. A LAN address like
 * `http://192.168.1.5:11434` is the real case; localhost is not.
 */
const mixedContent = (baseUrl: string): boolean =>
  isHttpsPage() && /^http:/i.test(baseUrl) && !isLoopback(baseUrl);

/** True when every candidate is blocked outright, so probing cannot help. */
export const localProbeBlocked = (candidates: string[]): boolean =>
  candidates.length > 0 && candidates.every((c) => mixedContent(normaliseBaseUrl(c)));

/**
 * An **idle** timeout, not a total one, and that distinction is a bug fix.
 *
 * The old timer was armed once at request start, so a request that was
 * streaming perfectly well was still aborted at `ms`. Measured: a local 8B
 * emits roughly 20-30 tokens/s, and this file now asks a reasoning model for
 * up to 8192 (16384 on the retry) — 8192 tokens at 20 tok/s is 410 s, well
 * past the old 180 s deadline, so raising the budget without this change would
 * have turned a truncated answer into an aborted one.
 *
 * `bump()` is called on every frame that arrives, so the deadline means "the
 * daemon has gone quiet for this long", which is the only thing worth aborting
 * on. Progress is never punished.
 */
/**
 * …and the cost of that, reproduced: a daemon that keeps emitting is never cut
 * off at all. A fake `/api/chat` that streams one `message.thinking` token
 * every 40 ms and never sends `done` was still running 4011 ms after a call
 * made with `timeoutMs: 300` — because every frame bumped the deadline. The
 * idle timer is the right timer, but on its own it is not a deadline, and
 * "even despite seeing the copilot creating json but it never finishes" is
 * exactly what an unbounded stream looks like from the panel.
 *
 * So there is a second, total deadline. It is deliberately far larger than any
 * healthy run: at the 20-30 tok/s this file measured for a local 8B, the
 * 16384-token reasoning retry is ~550-820 s of legitimate streaming, and the
 * bound is computed at 10 tok/s so a slow CPU-only box is never cut short.
 * What matters is that it is finite.
 */
export const TOKENS_PER_SEC_FLOOR = 10;
/** Model load plus prompt evaluation before the first token appears. */
const STARTUP_MS = 90_000;
/** Nothing legitimate runs this long; past here the daemon is wedged. */
const MAX_TOTAL_MS = 1_200_000;

export const totalDeadlineFor = (maxTokens: number, idleMs: number): number =>
  Math.min(MAX_TOTAL_MS, Math.max(idleMs, STARTUP_MS + (maxTokens / TOKENS_PER_SEC_FLOOR) * 1000));

interface Deadline { signal: AbortSignal; done(): void; bump(): void; expired(): 'idle' | 'total' | undefined }

function withTimeout(ms: number, outer?: AbortSignal, totalMs?: number): Deadline {
  const ctl = new AbortController();
  let fired: 'idle' | 'total' | undefined;
  const blow = (why: 'idle' | 'total') => (): void => { fired ??= why; ctl.abort(new Error('timeout')); };
  let t = setTimeout(blow('idle'), ms);
  const whole = totalMs === undefined ? undefined : setTimeout(blow('total'), totalMs);
  let finished = false;
  const onAbort = (): void => ctl.abort(new Error('aborted'));
  outer?.addEventListener('abort', onAbort);
  return {
    signal: ctl.signal,
    expired: () => fired,
    bump() {
      if (finished) return;
      clearTimeout(t);
      t = setTimeout(blow('idle'), ms);
    },
    done() {
      finished = true;
      clearTimeout(t);
      if (whole !== undefined) clearTimeout(whole);
      outer?.removeEventListener('abort', onAbort);
    },
  };
}

/**
 * Is anything listening at all? `mode: 'no-cors'` gets an opaque response that
 * we cannot read — but *getting* one proves the TCP connection and the HTTP
 * exchange happened, which is exactly how we tell "daemon is down" apart from
 * "daemon is up and CORS blocked the real request".
 */
export async function reachableNoCors(url: string, timeoutMs = 2500): Promise<boolean> {
  const t = withTimeout(timeoutMs);
  try {
    await fetch(url, { mode: 'no-cors', signal: t.signal, cache: 'no-store' });
    return true;
  } catch {
    return false;
  } finally {
    t.done();
  }
}

async function diagnose(baseUrl: string, error: unknown, status?: number): Promise<ConnectionProblem> {
  if (mixedContent(baseUrl)) {
    return classifyConnection({ baseUrl, origin: pageOrigin(), mixedContent: true });
  }
  const reachable = status ? true : await reachableNoCors(`${baseUrl}/api/version`);
  return classifyConnection({ error, status, reachable, baseUrl, origin: pageOrigin() });
}

export interface OllamaProbe {
  ok: boolean;
  baseUrl: string;
  version: string;
  structured: boolean;
  models: OllamaModel[];
  problem?: ConnectionProblem;
}

/** One base URL: version + model list. */
export async function probeOllamaAt(rawBase: string, timeoutMs = 3000): Promise<OllamaProbe> {
  const baseUrl = normaliseBaseUrl(rawBase);
  const empty: OllamaProbe = { ok: false, baseUrl, version: '', structured: false, models: [] };
  if (mixedContent(baseUrl)) {
    return { ...empty, problem: await diagnose(baseUrl, undefined) };
  }
  const t = withTimeout(timeoutMs);
  try {
    const res = await fetch(`${baseUrl}/api/tags`, { signal: t.signal, cache: 'no-store' });
    if (!res.ok) return { ...empty, problem: await diagnose(baseUrl, undefined, res.status) };
    const models = parseTags(await res.json());
    let version = '';
    try {
      const vr = await fetch(`${baseUrl}/api/version`, { signal: t.signal, cache: 'no-store' });
      if (vr.ok) version = parseVersion(await vr.json());
    } catch {
      /* /api/version is not on every build — degrade to the "json" format flag */
    }
    return { ok: true, baseUrl, version, structured: supportsStructuredOutput(version), models };
  } catch (err) {
    return { ...empty, problem: await diagnose(baseUrl, err) };
  } finally {
    t.done();
  }
}

/** Try each candidate URL in turn; the first that answers wins. */
export async function detectOllama(candidates: string[], timeoutMs = 3000): Promise<OllamaProbe> {
  let last: OllamaProbe | undefined;
  for (const c of candidates) {
    const probe = await probeOllamaAt(c, timeoutMs);
    if (probe.ok) return probe;
    // A CORS refusal is a *hit* — the daemon is there. Report it rather than
    // moving on and blaming the last candidate for being offline.
    if (probe.problem?.code === 'cors' || probe.problem?.code === 'mixed-content') return probe;
    last = probe;
  }
  return last ?? { ok: false, baseUrl: normaliseBaseUrl(candidates[0] ?? ''), version: '', structured: false, models: [] };
}

// ───────────────────────────────────────────────── chat
export interface ChatStreamOpts {
  temperature?: number;
  json?: boolean;
  schema?: Record<string, unknown>;
  maxTokens?: number;
  onToken?: (delta: string, whole: string) => void;
  /**
   * Chain-of-thought deltas, kept out of `onToken` on purpose: the panel shows
   * them as a separate collapsed affordance so a reasoning model looks busy
   * rather than frozen, and the JSON parser never sees them.
   */
  onThinking?: (delta: string, whole: string) => void;
  signal?: AbortSignal;
  /** how long the daemon may go **silent** before the request is abandoned */
  timeoutMs?: number;
  /**
   * How long the whole request may run, streaming or not. Defaults to
   * `totalDeadlineFor(budget, timeoutMs)`. Without it `timeoutMs` bounds
   * nothing: a daemon that keeps emitting resets the idle timer for ever, which
   * is reproduced in tests/copilotNeverFinishes.test.mjs.
   */
  hardTimeoutMs?: number;
  /**
   * Ollama's `think`. `undefined` omits the field, which is required on
   * daemons older than 0.9 — resolve it with `resolveThink()`.
   */
  think?: ThinkValue;
  /**
   * False when the daemon predates the `think` parameter. The retry then only
   * raises the budget instead of sending a field the daemon would reject —
   * "we know we cannot ask it to stop thinking" is different information from
   * "we chose not to ask".
   */
  thinkSupported?: boolean;
  /**
   * Allow the automatic "answered only in the thinking channel" retry with
   * think:false and a bigger budget. Default true; the test round-trip turns
   * it off so a diagnosis is reported rather than papered over.
   */
  autoRetry?: boolean;
}

export type TransportResult =
  | { ok: true; text: string; ms: number; model?: string; thinking?: string; notes?: string[] }
  | { ok: false; code: string; message: string; problem?: ConnectionProblem; thinking?: string; notes?: string[] };

/**
 * Fold the transport's notes into the user-facing message.
 *
 * `notes` reaches the store, which shows only the *last* one and then
 * overwrites it with `message` on a failure — so on the path that matters most
 * (a failure that was retried) the retry note was written and then thrown away
 * before anything rendered it. Carrying it in the message means the copilot
 * panel's own note list shows it, because `planEdit` quotes `message` verbatim.
 */
const withNotes = (message: string, notes: string[]): string =>
  (notes.length ? `${message}\n${notes.join('\n')}` : message);

/** One completed request, before any policy is applied to it. */
interface Once {
  /** transport/HTTP failure — nothing was generated */
  fail?: { code: string; message: string; problem?: ConnectionProblem };
  /** the server put an error inside the stream */
  streamError?: string;
  /** raw body text for an HTTP error, used to spot an unknown-parameter reject */
  detail?: string;
  text: string;
  thinking: string;
  model?: string;
  /** a deadline ended the stream; `text`/`thinking` hold what had arrived */
  cutOff?: 'idle' | 'total';
  /** the total ceiling this attempt ran under, for the note */
  ceilingMs?: number;
}

/**
 * `POST /api/chat` with `stream: true`, rendering tokens as they arrive.
 * A local 7B emits its first token after a second or two and then trickles;
 * without streaming the panel looks frozen, which reads as "broken".
 *
 * A *reasoning* model is worse than slow: it streams thousands of tokens into
 * `message.thinking` while `message.content` stays empty, so a transport that
 * only watches `content` sees nothing at all and then reports an empty reply.
 * Both channels are accumulated here, separately, and the empty-answer case is
 * retried once with thinking switched off before it is ever called a failure.
 */
export async function ollamaChat(
  baseRaw: string,
  model: string,
  system: string,
  user: string,
  opts: ChatStreamOpts = {},
): Promise<TransportResult> {
  const baseUrl = normaliseBaseUrl(baseRaw);
  if (!model) {
    return { ok: false, code: 'no-model', message: 'Pick an Ollama model first (the list is under Model settings).' };
  }
  const started = Date.now();
  const notes: string[] = [];
  const budget = opts.maxTokens ?? budgetFor({ instruction: user, model });

  const once = async (think: ThinkValue | undefined, maxTokens: number): Promise<Once> => {
    const idleMs = opts.timeoutMs ?? 180_000;
    const ceilingMs = opts.hardTimeoutMs ?? totalDeadlineFor(maxTokens, idleMs);
    const t = withTimeout(idleMs, opts.signal, ceilingMs);
    const body = ollamaChatBody(model, system, user, {
      temperature: opts.temperature,
      json: opts.json,
      schema: opts.schema,
      maxTokens,
      stream: true,
      ...(think === undefined ? {} : { think }),
    });
    const out: Once = { text: '', thinking: '' };
    try {
      const res = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: t.signal,
      });
      if (!res.ok) {
        const detail = await res.text().catch(() => '');
        const problem = await diagnose(baseUrl, undefined, res.status);
        const hint = /does not support|not found|try pulling/i.test(detail)
          ? `\n\nThe daemon said: ${detail.slice(0, 300)}`
          : '';
        out.detail = detail;
        out.fail = { code: problem.code, message: problem.message + hint, problem };
        return out;
      }

      const consume = (ev: StreamEvent): void => {
        if (ev.error) out.streamError = ev.error;
        if (ev.model) out.model = ev.model;
        if (ev.thinking) {
          out.thinking += ev.thinking;
          opts.onThinking?.(ev.thinking, out.thinking);
        }
        if (ev.text) {
          out.text += ev.text;
          opts.onToken?.(ev.text, out.text);
        }
      };

      const reader = res.body?.getReader?.();
      if (reader) {
        const dec = new TextDecoder();
        let buf = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          // Progress resets the idle deadline: a model that is still streaming
          // is not frozen, however long it has been going.
          t.bump();
          buf += dec.decode(value, { stream: true });
          const { events, rest } = parseNdjson(buf);
          buf = rest;
          events.forEach(consume);
        }
        if (buf.trim()) parseNdjson(buf + '\n').events.forEach(consume);
      } else {
        // no streaming body (some proxies buffer) — take the whole thing
        const raw = await res.text();
        const { events } = parseNdjson(raw.endsWith('\n') ? raw : raw + '\n');
        if (events.length) events.forEach(consume);
        else {
          try {
            const reply = ollamaReply(JSON.parse(raw));
            out.text = reply.text;
            out.thinking = reply.thinking;
          } catch {
            /* leave both empty — the caller reports it honestly */
          }
        }
      }
      // A model whose template does not declare a thinking section streams its
      // chain of thought as `<think>…</think>` inside `content` instead. Peel
      // it off here, once, on the accumulated buffer — doing it per delta is
      // impossible, because a tag routinely straddles two frames.
      const split = splitThinking(out.text, out.thinking);
      out.text = split.text;
      out.thinking = split.thinking;
      return out;
    } catch (err) {
      // A deadline that fires on a stream which has already produced text is
      // not a failure — it is a truncation, and the prefix is worth having.
      // Throwing it away is how a nine-tenths-finished plan became "the model
      // could not answer"; `validatePlan` drops the half-written tail op and
      // keeps everything before it.
      // …but only when what arrived is plausibly the start of a plan. Three
      // characters of prose from a daemon that then died is not a truncated
      // answer, and calling it `ok` would hide a dead daemon behind a parse
      // error. Anything with a `{` or `[` in it is the answer being written;
      // anything else falls through to the real diagnosis, which still carries
      // the reasoning so `planEdit` can salvage from it.
      const why = t.expired();
      if (why && /[[{]/.test(out.text)) {
        out.cutOff = why;
        out.ceilingMs = ceilingMs;
        const split = splitThinking(out.text, out.thinking);
        out.text = split.text;
        out.thinking = split.thinking;
        return out;
      }
      const problem = await diagnose(baseUrl, err);
      out.fail = { code: problem.code, message: problem.message, problem };
      return out;
    } finally {
      t.done();
    }
  };

  const done = (r: Once, extra: Partial<TransportResult> = {}): TransportResult => {
    if (r.cutOff) {
      notes.push(r.cutOff === 'idle'
        ? `${model} stopped sending mid-reply; what had arrived was kept and read as a plan.`
        : `${model} was still streaming after the ${Math.round((r.ceilingMs ?? 0) / 1000)}s ceiling, `
          + 'so the request was ended and the part that had arrived was read as a plan.');
    }
    if (r.fail) return { ok: false, ...r.fail, ...(r.thinking ? { thinking: r.thinking } : {}), notes, ...extra } as TransportResult;
    if (r.streamError) return { ok: false, code: 'server-error', message: r.streamError, ...(r.thinking ? { thinking: r.thinking } : {}), notes };
    return { ok: true, text: r.text, ms: Date.now() - started, model: r.model ?? model, ...(r.thinking ? { thinking: r.thinking } : {}), notes };
  };

  // ── ask a known reasoning model not to think, before it spends the budget
  //
  // Ollama 0.9+ takes `think:false`. For deepseek-r1 / qwq / o1-style models
  // that is the difference between spending 3200 tokens on a chain of thought
  // and spending them on the plan, so it is the default when the caller has no
  // opinion (`think === undefined`). An older daemon rejects the field and the
  // `isUnknownParamError` path below re-sends without it.
  let think = opts.think;
  if (think === undefined && opts.thinkSupported !== false && looksLikeReasoningModel(model)) {
    think = false;
  }
  let first = await once(think, budget);

  // ── an old daemon rejects `think` outright; that must not kill the request
  const rejected = think !== undefined && (
    isUnknownParamError(first.detail ?? '', 'think') ||
    isUnknownParamError(first.fail?.message ?? '', 'think') ||
    isUnknownParamError(first.streamError ?? '', 'think')
  );
  if (rejected) {
    notes.push('This Ollama build does not accept the "think" parameter, so the request was sent again without it.');
    think = undefined;
    first = await once(undefined, budget);
  }

  if (first.fail || first.streamError) return done(first);

  // ── the reported bug: reasoning arrived, an answer never did
  if (reasonedButSilent(first.text, first.thinking)) {
    const bigger = retryBudget(budget);
    // Measured: the reported run sent think:false already (json mode resolves
    // "auto" to off), and the OLD guard was
    //   canAskItToStop = thinkSupported !== false && think !== false
    //   if (autoRetry !== false && (canAskItToStop || think === undefined))
    // which is false for think === false — so the one case the retry was
    // written for was the one case it could not fire in. The fake-daemon
    // repro counted exactly 1 /api/chat request. A reasoning-only reply is
    // retried whenever we are allowed to retry at all; what changes is only
    // *what* the retry can do differently.
    const canAskItToStop = opts.thinkSupported !== false;
    const alreadyAsked = think === false;
    if (opts.autoRetry !== false) {
      notes.push(
        alreadyAsked
          ? `${model} answered only in its thinking channel even though it was asked not to think, so it was ` +
            `asked again with num_predict ${bigger} instead of ${budget} — the reply was cut off by the budget, ` +
            `not by the model finishing.`
          : canAskItToStop
            ? `${model} answered only in its thinking channel, so it was asked again with think:false and ` +
              `num_predict ${bigger} instead of ${budget}.`
            : `${model} answered only in its thinking channel, and this daemon has no "think" parameter to turn that ` +
              `off, so it was asked again with num_predict ${bigger} instead of ${budget}.`,
      );
      const second = await once(canAskItToStop ? false : undefined, bigger);
      if (second.fail || second.streamError) {
        // The retry itself broke — report the original diagnosis, not the retry's.
        const unknown = isUnknownParamError(second.detail ?? '', 'think');
        if (!unknown) return done(second);
      } else if (second.text.trim()) {
        return done(second);
      } else if (second.thinking) {
        second.thinking = `${first.thinking}\n${second.thinking}`;
        return {
          ok: false,
          code: 'reasoning-only',
          message: withNotes(
            canAskItToStop && !alreadyAsked
              ? `${model} returned reasoning but no answer, twice — once with thinking on and once with think:false.`
              : `${model} returned reasoning but no answer, twice — the second time with num_predict ${bigger}.`,
            notes,
          ),
          problem: reasoningProblem(model, { retried: true, budget: bigger }),
          thinking: second.thinking,
          notes,
        };
      }
    }
    return {
      ok: false,
      code: 'reasoning-only',
      message: withNotes(`${model} returned reasoning but no answer (message.content stayed empty).`, notes),
      problem: reasoningProblem(model, { retried: false, budget }),
      thinking: first.thinking,
      notes,
    };
  }

  if (!first.text.trim()) {
    return {
      ok: false,
      code: 'empty',
      message: `${model} returned no text. Try a different model, a lower temperature, or a larger reply budget.`,
      notes,
    };
  }
  return done(first);
}
