/**
 * The Iconify tier: the one place that knows how to talk to the public
 * Iconify API, and the only place that decides whether talking to it is
 * appropriate right now.
 *
 * Everything here is written so the interesting parts stay testable without a
 * network: the URL builders, the response parsers and the "should we even try"
 * decision are pure functions, and every network call takes an injectable
 * `fetch` plus a hard timeout. A blocked, slow or absent network must degrade
 * to the bundled catalogue — never hang, never throw out of the caller.
 *
 * Nothing fetched here is bundled into the build. Icons arrive on demand at
 * the user's request and are cached for the session (and, when the browser
 * allows it, in `localStorage`) so a mark is fetched once.
 */

// ───────────────────────────────────────────────── host

export const DEFAULT_ICONIFY_HOST = 'https://api.iconify.design';

let hostOverride: string | null = null;

/**
 * Point the client somewhere else — a self-hosted Iconify, or a fixture
 * server in a test. `globalThis.__ICONIFY_API__` does the same thing without
 * a code path, which is how the Playwright runs exercise the wiring while the
 * public API is unreachable.
 */
export function setIconifyHost(host: string | null): void {
  hostOverride = host && host.trim() ? host.trim().replace(/\/+$/, '') : null;
}

/**
 * Why a request failed, in words the user can act on.
 *
 * "Iconify is unreachable" was the only thing the panel could say, and it is
 * the least useful true sentence available: the three causes need three
 * different actions. A `TypeError` from `fetch` with no status is the browser
 * refusing the request — which is what happens to every cross-origin fetch
 * from a page opened as a `file://` URL, the way the single-file build is
 * usually opened — and the fix is to serve the file over http, not to check
 * the network.
 */
export function iconifyFailureReason(err: unknown, fromFile = isFileOrigin()): string {
  const e = err as { name?: string; message?: string; status?: number } | null;
  if (e?.name === 'IconifyBlocked' || e?.name === 'IconifyBackoff') return e.message ?? 'Iconify is not being called.';
  if (e?.name === 'IconifyMiss') return 'Iconify does not have that icon.';
  if (e && typeof e.status === 'number') {
    return `Iconify answered ${e.status}. The catalogue may be blocked by a proxy — set a mirror below.`;
  }
  if (e?.name === 'TimeoutError' || /timed? ?out/i.test(e?.message ?? '')) {
    return 'Iconify did not answer in time. Try again, or set a mirror below.';
  }
  if (fromFile) {
    return 'The browser blocked the request because this page was opened from a file:// URL. '
      + 'Serve the .html over http (or set a mirror below) and Iconify search works.';
  }
  return 'Iconify could not be reached — no network, or a proxy is blocking it. '
    + 'The bundled sets still work; a mirror can be set below.';
}

/** Is this page running straight off disk? `fetch` is heavily restricted there. */
export function isFileOrigin(): boolean {
  if (typeof location === 'undefined') return false;
  return location.protocol === 'file:';
}

export function iconifyHost(): string {
  if (hostOverride) return hostOverride;
  const g = (globalThis as { __ICONIFY_API__?: unknown }).__ICONIFY_API__;
  if (typeof g === 'string' && g.trim()) return g.trim().replace(/\/+$/, '');
  return DEFAULT_ICONIFY_HOST;
}

export const iconifySearchUrl = (q: string, limit = 48): string =>
  `${iconifyHost()}/search?query=${encodeURIComponent(q)}&limit=${limit}`;

export const iconifySvgUrl = (prefix: string, slug: string, height = 24): string =>
  `${iconifyHost()}/${encodeURIComponent(prefix)}/${encodeURIComponent(slug)}.svg?height=${height}`;

/** Existence check for a batch of names inside one collection. One request. */
export const iconifyProbeUrl = (prefix: string, names: string[]): string =>
  `${iconifyHost()}/${encodeURIComponent(prefix)}.json?icons=${names.map(encodeURIComponent).join(',')}`;

// ───────────────────────────────────────────────── the decision

export interface IconifyHit {
  /** `iconify:<prefix>:<slug>` — the id an icon node carries */
  id: string;
  /** `<prefix>:<slug>` — the id the API speaks */
  full: string;
  prefix: string;
  slug: string;
  name: string;
  set: string;
  licence?: string;
}

export type IconifySkip =
  | 'ok'
  | 'short-query'
  | 'offline'
  | 'disabled'
  | 'satisfied-locally'
  /** the session-wide circuit breaker has tripped; see `iconifyBlockedReason` */
  | 'blocked';

export interface IconifyDecision {
  search: boolean;
  reason: IconifySkip;
  /** honest one-liner for the UI; never blames the user */
  message: string;
}

/**
 * Legacy shape kept because the Icons panel and its test both read it: search
 * Iconify automatically when the bundled catalogue came up empty.
 */
export function shouldAutoSearchIconify(query: string, bundledCount: number): boolean {
  return query.trim().length >= 2 && bundledCount === 0;
}

/**
 * The full decision, with a reason. Separated from the effect so the offline
 * behaviour is a unit test rather than a manual disconnect.
 */
export function iconifyDecision(input: {
  query: string;
  bundledCount: number;
  /** user has switched the tier on explicitly */
  enabled?: boolean;
  /** `navigator.onLine`, or whatever the caller knows */
  online?: boolean;
}): IconifyDecision {
  const q = input.query.trim();
  const auto = shouldAutoSearchIconify(q, input.bundledCount);
  const wanted = !!input.enabled || auto;
  if (q.length < 2) {
    return { search: false, reason: 'short-query', message: 'Type at least two characters.' };
  }
  if (!wanted) {
    return {
      search: false,
      reason: 'satisfied-locally',
      message: `${input.bundledCount} bundled icon${input.bundledCount === 1 ? '' : 's'} matched — turn on Iconify to search online too.`,
    };
  }
  if (input.online === false) {
    return {
      search: false,
      reason: 'offline',
      message: 'Offline — showing the bundled catalogue only.',
    };
  }
  const blocked = iconifyBlockedReason();
  if (blocked) return { search: false, reason: 'blocked', message: blocked };
  return { search: true, reason: 'ok', message: 'Searching Iconify…' };
}

/** `navigator.onLine` where it exists, optimistic where it does not. */
export function browserOnline(): boolean {
  const nav = (globalThis as { navigator?: { onLine?: boolean } }).navigator;
  return nav?.onLine !== false;
}

// ───────────────────────────────────────────────── parsers (pure)

interface SearchPayload {
  icons?: unknown;
  collections?: Record<string, { name?: unknown; license?: { title?: unknown } }>;
}

/** Iconify's `/search` payload → hits, tolerating a partial or odd response. */
export function parseIconifySearch(json: unknown): IconifyHit[] {
  const payload = (json ?? {}) as SearchPayload;
  const list = Array.isArray(payload.icons) ? payload.icons : [];
  const out: IconifyHit[] = [];
  for (const raw of list) {
    if (typeof raw !== 'string' || !raw.includes(':')) continue;
    const idx = raw.indexOf(':');
    const prefix = raw.slice(0, idx);
    const slug = raw.slice(idx + 1);
    if (!prefix || !slug) continue;
    const coll = payload.collections?.[prefix];
    out.push({
      id: 'iconify:' + raw,
      full: raw,
      prefix,
      slug,
      name: slug.replace(/-/g, ' '),
      set: typeof coll?.name === 'string' ? coll.name : prefix,
      ...(typeof coll?.license?.title === 'string' ? { licence: coll.license.title } : {}),
    });
  }
  return out;
}

/**
 * Iconify's `/{prefix}.json?icons=…` payload → which of the asked-for names
 * this collection actually carries. Aliases count as present.
 */
export function parseIconifyProbe(json: unknown, asked: string[]): {
  found: string[];
  missing: string[];
} {
  const payload = (json ?? {}) as {
    icons?: Record<string, unknown>;
    aliases?: Record<string, unknown>;
    not_found?: unknown;
  };
  const notFound = new Set(Array.isArray(payload.not_found) ? payload.not_found.map(String) : []);
  const have = new Set([
    ...Object.keys(payload.icons ?? {}),
    ...Object.keys(payload.aliases ?? {}),
  ]);
  const found: string[] = [];
  const missing: string[] = [];
  for (const name of asked) {
    if (have.has(name) && !notFound.has(name)) found.push(name);
    else missing.push(name);
  }
  return { found, missing };
}

// ───────────────────────────────────────────────── cache

const MEM = new Map<string, string>();
const LS_KEY = 'dg.iconify.svg.v1';
const LS_LIMIT = 240;

function lsRead(): Record<string, string> {
  try {
    const raw = (globalThis as { localStorage?: Storage }).localStorage?.getItem(LS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch { return {}; }
}

function lsWrite(full: string, svg: string): void {
  try {
    const store = (globalThis as { localStorage?: Storage }).localStorage;
    if (!store) return;
    const all = lsRead();
    all[full] = svg;
    const keys = Object.keys(all);
    if (keys.length > LS_LIMIT) for (const k of keys.slice(0, keys.length - LS_LIMIT)) delete all[k];
    store.setItem(LS_KEY, JSON.stringify(all));
  } catch { /* private mode, quota, no storage — the memory cache still works */ }
}

let hydrated = false;
function hydrate(): void {
  if (hydrated) return;
  hydrated = true;
  for (const [k, v] of Object.entries(lsRead())) if (typeof v === 'string') MEM.set(k, v);
}

/** A previously fetched glyph, or undefined. Never touches the network. */
export function cachedIconifySVG(full: string): string | undefined {
  hydrate();
  return MEM.get(full);
}

/** Seed the cache — used by tests and by an offline warm start. */
export function primeIconifySVG(full: string, svg: string): void {
  hydrate();
  MEM.set(full, svg);
  lsWrite(full, svg);
}

export function clearIconifyCache(): void {
  MEM.clear();
  hydrated = false;
  try { (globalThis as { localStorage?: Storage }).localStorage?.removeItem(LS_KEY); } catch { /* ignore */ }
}

export const iconifyCacheSize = (): number => { hydrate(); return MEM.size; };

// ───────────────────────────────────────────────── network

// ───────────────────────────────────────────────── the guard
/**
 * Why this exists, in the user's own words: ~80 console lines of
 *
 *   Access to fetch at 'https://api.iconify.design/…' has been blocked by CORS
 *   net::ERR_FAILED 429 (Too Many Requests)
 *
 * from one generated diagram. Three separate faults produced that:
 *
 *  1. no concurrency cap — 108 requests went out at once, which is itself what
 *     earned the 429;
 *  2. no circuit breaker — every one of the 108 failed the same way and logged
 *     the same message, because a CORS refusal is not per-request information;
 *  3. no negative cache — a name Iconify does not have was re-asked forever.
 *
 * So: at most `MAX_INFLIGHT` requests are in the air, the *first* refusal or
 * 429 stops the whole session and prints exactly one line, a 429 with a
 * `Retry-After` is honoured rather than hammered, and a confirmed miss is
 * remembered. The root fix is upstream — `assets/icons/cloudMarks.ts` answers
 * cloud words offline so they never get here — but this tier has to be safe on
 * its own, because the icon browser can still be pointed at any query.
 */

const MAX_INFLIGHT = 4;

interface Guard {
  /** set once a refusal or 429 has been seen; every later call fails free */
  blocked: string | null;
  /** epoch ms before which nothing is sent, from a 429's Retry-After */
  until: number;
  /** requests actually put on the wire this session */
  sent: number;
  /** requests refused by this guard rather than sent */
  suppressed: number;
}

const guard: Guard = { blocked: null, until: 0, sent: 0, suppressed: 0 };

/** Names the API confirmed it does not have. Never asked for twice. */
const MISSES = new Set<string>();

/** The one-liner explaining why nothing is being sent, or null when it is. */
export function iconifyBlockedReason(): string | null {
  if (guard.blocked) return guard.blocked;
  if (Date.now() < guard.until) {
    return `Iconify asked us to wait ${Math.ceil((guard.until - Date.now()) / 1000)}s (429). `
      + 'The bundled catalogue is unaffected.';
  }
  return null;
}

/** Counters, for tests and for the report. */
export const iconifyStats = (): Readonly<Guard> & { misses: number } =>
  ({ ...guard, misses: MISSES.size });

/** Clear the breaker, the backoff and the negative cache. Tests, and "Retry". */
export function resetIconifyGuard(): void {
  guard.blocked = null;
  guard.until = 0;
  guard.sent = 0;
  guard.suppressed = 0;
  MISSES.clear();
}

const fail = (name: string, message: string): Error => {
  const e = new Error(message);
  e.name = name;
  return e;
};

/**
 * Trip the breaker and say so **once**. The whole point is that the second
 * through eightieth identical failures are noise, not information.
 */
function trip(reason: string): void {
  if (guard.blocked) return;
  guard.blocked = reason;
  const log = (globalThis as { console?: Console }).console;
  log?.warn?.(
    `[iconify] ${reason} No further Iconify requests will be made this session `
    + `(${guard.sent} sent). The bundled icon catalogue is unaffected; `
    + 'use the mirror box in the Icons panel, or reload, to try again.',
  );
}

/** `Retry-After` is seconds or an HTTP date; anything else means "a minute". */
export function parseRetryAfter(header: string | null | undefined, now = Date.now()): number {
  if (!header) return now + 60_000;
  const secs = Number(header.trim());
  if (Number.isFinite(secs) && secs >= 0) return now + Math.min(secs, 3600) * 1000;
  const at = Date.parse(header);
  return Number.isFinite(at) && at > now ? Math.min(at, now + 3_600_000) : now + 60_000;
}

/** A small pool, so a burst of icon requests cannot look like an attack. */
let inflight = 0;
const waiting: (() => void)[] = [];

async function slot(): Promise<() => void> {
  if (inflight >= MAX_INFLIGHT) await new Promise<void>((res) => waiting.push(res));
  inflight++;
  let done = false;
  return () => {
    if (done) return;
    done = true;
    inflight--;
    waiting.shift()?.();
  };
}

export interface NetOpts {
  fetch?: typeof fetch;
  signal?: AbortSignal;
  /** hard ceiling, so a hung proxy can never wedge the panel (default 6s) */
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT = 6000;

async function getJSON(url: string, opts: NetOpts): Promise<unknown> {
  const text = await getText(url, opts);
  return JSON.parse(text) as unknown;
}

function refuse(): never {
  guard.suppressed++;
  throw fail(guard.blocked ? 'IconifyBlocked' : 'IconifyBackoff', iconifyBlockedReason() ?? 'blocked');
}

async function getText(url: string, opts: NetOpts): Promise<string> {
  if (iconifyBlockedReason()) refuse();
  const f = opts.fetch ?? (globalThis as { fetch?: typeof fetch }).fetch;
  if (!f) throw new Error('no fetch in this environment');

  const release = await slot();
  // Checked again on the way out of the queue, not only on the way in. The
  // first check cannot help a burst: 80 callers enter `getText` synchronously,
  // long before the first `fetch` has had a chance to fail. Measured with 80
  // ids and a refusing fetch — 80 requests went out with the single check, 4
  // with this one.
  if (iconifyBlockedReason()) { release(); refuse(); }
  const ctl = new AbortController();
  const onAbort = (): void => ctl.abort();
  opts.signal?.addEventListener('abort', onAbort, { once: true });
  // Which side pulled the plug matters to the message the panel shows, and an
  // AbortError cannot tell you: the caller's own abort (a newer keystroke) is
  // not a failure at all, while ours is a timeout worth reporting.
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctl.abort(); }, opts.timeoutMs ?? DEFAULT_TIMEOUT);
  try {
    guard.sent++;
    const res = await f(url, { signal: ctl.signal });
    if (res.status === 429) {
      guard.until = parseRetryAfter(res.headers?.get?.('Retry-After'));
      trip('Iconify rate-limited us (429).');
      throw Object.assign(new Error('Iconify returned 429'), { status: 429 });
    }
    if (!res.ok) {
      const err = new Error(`Iconify returned ${res.status}`) as Error & { status: number };
      err.status = res.status;
      // 403/451 from a proxy is a standing verdict on the whole host, not on
      // this one icon: retrying the other 79 names cannot change it.
      if (res.status === 403 || res.status === 451) trip(`Iconify answered ${res.status}.`);
      throw err;
    }
    return await res.text();
  } catch (err) {
    if (timedOut) {
      const e = new Error('Iconify timed out');
      e.name = 'TimeoutError';
      throw e;
    }
    // A TypeError with no status is the browser refusing the request outright:
    // CORS, a blocked origin, or a `file://` page. Every subsequent request
    // from this page will be refused identically, so stop after the first.
    const e = err as { name?: string; status?: number };
    if (e?.name === 'TypeError' && e.status === undefined && !opts.signal?.aborted) {
      trip('The browser refused the request (CORS, or the page was opened from a file:// URL).');
    }
    throw err;
  } finally {
    clearTimeout(timer);
    release();
    opts.signal?.removeEventListener('abort', onAbort);
  }
}

export async function iconifySearch(q: string, opts: NetOpts & { limit?: number } = {}): Promise<IconifyHit[]> {
  return parseIconifySearch(await getJSON(iconifySearchUrl(q, opts.limit ?? 48), opts));
}

/**
 * Which of `names` collection `prefix` really has. This is what lets the
 * vendor-mark table be a list of *candidates* rather than a guess: the API
 * itself says which spelling exists, in one request per collection.
 */
export async function iconifyProbe(prefix: string, names: string[], opts: NetOpts = {}): Promise<string[]> {
  if (!names.length) return [];
  const json = await getJSON(iconifyProbeUrl(prefix, names), opts);
  return parseIconifyProbe(json, names).found;
}

/**
 * One glyph, cached after the first fetch — and after the first *miss*. A name
 * Iconify does not have is a permanent fact for this session; re-asking is
 * what turned a handful of bad guesses into a wall of console errors.
 */
export async function iconifySVG(full: string, opts: NetOpts = {}): Promise<string> {
  const hit = cachedIconifySVG(full);
  if (hit) return hit;
  if (MISSES.has(full)) {
    guard.suppressed++;
    throw fail('IconifyMiss', `Iconify has no ${full} (asked once already).`);
  }
  const idx = full.indexOf(':');
  if (idx < 1) throw new Error(`not an Iconify id: ${full}`);
  let svg: string;
  try {
    svg = await getText(iconifySvgUrl(full.slice(0, idx), full.slice(idx + 1)), opts);
  } catch (err) {
    if ((err as { status?: number }).status === 404) MISSES.add(full);
    throw err;
  }
  if (!/^\s*<svg/i.test(svg)) {
    MISSES.add(full);
    throw new Error('Iconify returned an unexpected payload');
  }
  const clean = svg
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject\b[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|xlink:href)\s*=\s*(['"])\s*(?:javascript:|data:text\/html)[\s\S]*?\2/gi, '$1=$2#$2');
  primeIconifySVG(full, clean);
  return clean;
}

/** Same, but a failure is `undefined` rather than a throw. */
export async function tryIconifySVG(full: string, opts: NetOpts = {}): Promise<string | undefined> {
  try { return await iconifySVG(full, opts); } catch { return undefined; }
}
