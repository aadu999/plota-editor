import assert from 'node:assert/strict';
import test from 'node:test';
import { shouldAutoSearchIconify } from '../src/ui/iconifyFallback.ts';

test('automatically searches Iconify when no bundled icon matches', () => {
  assert.equal(shouldAutoSearchIconify('special service', 0), true);
});

test('does not auto-search short or locally matched queries', () => {
  assert.equal(shouldAutoSearchIconify('', 0), false);
  assert.equal(shouldAutoSearchIconify('a', 0), false);
  assert.equal(shouldAutoSearchIconify('cloud', 4), false);
});
// ───────────────────────────────────────── failure reporting
test('a failed Iconify request names a cause the user can act on', async () => {
  const { iconifyFailureReason } = await import('../src/ui/iconifyFallback.ts');
  // "unreachable" was the only sentence the panel could say, and the three
  // causes below need three different actions from the user
  const http = Object.assign(new Error('Iconify returned 403'), { status: 403 });
  assert.match(iconifyFailureReason(http, false), /403/);
  assert.match(iconifyFailureReason(http, false), /proxy|mirror/i);

  const slow = Object.assign(new Error('Iconify timed out'), { name: 'TimeoutError' });
  assert.match(iconifyFailureReason(slow, false), /time/i);

  // the case the user actually hit: the single-file build opened off disk
  const refused = new TypeError('Failed to fetch');
  const fromFile = iconifyFailureReason(refused, true);
  assert.match(fromFile, /file:\/\//);
  assert.match(fromFile, /http/, 'says what to do about it');
  const fromHttp = iconifyFailureReason(refused, false);
  assert.doesNotMatch(fromHttp, /file:\/\//, 'does not blame file:// when served over http');
  assert.match(fromHttp, /network|proxy/i);
});

test('a mirror host redirects every Iconify URL, and clearing it restores the default', async () => {
  const m = await import('../src/ui/iconifyFallback.ts');
  try {
    m.setIconifyHost('https://icons.internal.example/');   // trailing slash on purpose
    assert.equal(m.iconifyHost(), 'https://icons.internal.example');
    assert.match(m.iconifySearchUrl('lambda'), /^https:\/\/icons\.internal\.example\/search\?query=lambda/);
    assert.match(m.iconifySvgUrl('logos', 'aws-lambda'), /^https:\/\/icons\.internal\.example\/logos\/aws-lambda\.svg/);
  } finally {
    m.setIconifyHost(null);
  }
  assert.equal(m.iconifyHost(), m.DEFAULT_ICONIFY_HOST);
});

// ───────────────────────────────────────── the request-storm guard
/**
 * The user's report was ~80 console lines from one action: a CORS refusal or a
 * 429 per candidate icon id, with no cap, no breaker and no negative cache.
 * These pin each of those three holes shut with a counted `fetch`.
 */
import {
  clearIconifyCache, iconifyBlockedReason, iconifySVG, iconifySearch,
  iconifyStats, parseRetryAfter, resetIconifyGuard, tryIconifySVG,
} from '../src/ui/iconifyFallback.ts';
import { iconifyDecision } from '../src/ui/iconifyFallback.ts';

const guardReset = () => { resetIconifyGuard(); clearIconifyCache(); };

test('the first CORS refusal stops the session and logs exactly one line', async () => {
  guardReset();
  let calls = 0;
  const f = async () => { calls++; throw new TypeError('Failed to fetch'); };

  const warned = [];
  const realWarn = console.warn;
  console.warn = (...a) => warned.push(a.join(' '));
  try {
    // 80 ids, the shape of the storm the user saw
    const ids = Array.from({ length: 80 }, (_, i) => `logos:svc-${i}`);
    await Promise.all(ids.map((id) => tryIconifySVG(id, { fetch: f })));
  } finally {
    console.warn = realWarn;
  }

  assert.ok(calls <= 4, `at most one pool's worth of requests escaped, got ${calls}`);
  assert.equal(warned.length, 1, 'one notice, not eighty');
  assert.match(warned[0], /CORS|file:\/\//);
  assert.match(warned[0], /bundled/, 'says what still works');
  assert.equal(iconifyStats().suppressed >= 76, true);
  assert.match(iconifyBlockedReason(), /refused/);
  guardReset();
});

test('a 429 backs off for as long as Retry-After asks, and stops the flood', async () => {
  guardReset();
  let calls = 0;
  const f = async () => {
    calls++;
    return { ok: false, status: 429, headers: { get: () => '30' }, text: async () => '' };
  };
  await Promise.all(Array.from({ length: 40 }, (_, i) => tryIconifySVG(`logos:x-${i}`, { fetch: f })));
  assert.ok(calls <= 4, `429 stops the rest, got ${calls}`);
  assert.match(iconifyBlockedReason(), /429/);
  guardReset();
});

test('Retry-After is read as seconds or as an HTTP date, and is bounded', () => {
  const now = 1_700_000_000_000;
  assert.equal(parseRetryAfter('30', now), now + 30_000);
  assert.equal(parseRetryAfter('99999', now), now + 3_600_000, 'capped at an hour');
  assert.equal(parseRetryAfter(null, now), now + 60_000, 'a missing header means a minute');
  assert.equal(parseRetryAfter('nonsense', now), now + 60_000);
  assert.equal(parseRetryAfter(new Date(now + 120_000).toUTCString(), now), now + 120_000);
});

test('concurrency is capped, so a burst cannot look like an attack', async () => {
  guardReset();
  let live = 0;
  let peak = 0;
  const f = async () => {
    live++; peak = Math.max(peak, live);
    await new Promise((r) => setTimeout(r, 5));
    live--;
    return { ok: true, status: 200, text: async () => '<svg/>' };
  };
  await Promise.all(Array.from({ length: 30 }, (_, i) => tryIconifySVG(`logos:p-${i}`, { fetch: f })));
  assert.ok(peak <= 4, `peak in flight ${peak}`);
  assert.equal(iconifyStats().sent, 30, 'all 30 were served, just not at once');
  guardReset();
});

test('a name Iconify does not have is asked for exactly once', async () => {
  guardReset();
  let calls = 0;
  const f = async () => { calls++; return { ok: false, status: 404, text: async () => 'no' }; };
  for (let i = 0; i < 5; i++) await tryIconifySVG('logos:nope', { fetch: f });
  assert.equal(calls, 1, 'the negative cache holds');
  assert.equal(iconifyStats().misses, 1);
  guardReset();
});

test('a payload that is not an SVG counts as a miss rather than being retried', async () => {
  guardReset();
  let calls = 0;
  const f = async () => { calls++; return { ok: true, status: 200, text: async () => '<html>login</html>' }; };
  await tryIconifySVG('logos:portal', { fetch: f });
  await tryIconifySVG('logos:portal', { fetch: f });
  assert.equal(calls, 1);
  guardReset();
});

test('once blocked, the panel is told to stop asking instead of failing silently', async () => {
  guardReset();
  const f = async () => { throw new TypeError('Failed to fetch'); };
  const realWarn = console.warn;
  console.warn = () => {};
  try {
    await iconifySearch('anything', { fetch: f }).catch(() => undefined);
  } finally {
    console.warn = realWarn;
  }
  const d = iconifyDecision({ query: 'anything', bundledCount: 0, enabled: true, online: true });
  assert.equal(d.search, false);
  assert.equal(d.reason, 'blocked');
  assert.match(d.message, /refused/);
  guardReset();
  assert.equal(iconifyDecision({ query: 'anything', bundledCount: 0, enabled: true, online: true }).search, true);
});

test('a proxy 403 is a verdict on the host, not on one icon', async () => {
  guardReset();
  let calls = 0;
  const f = async () => { calls++; return { ok: false, status: 403, text: async () => '' }; };
  const realWarn = console.warn;
  console.warn = () => {};
  try {
    await Promise.all(Array.from({ length: 20 }, (_, i) => tryIconifySVG(`logos:q-${i}`, { fetch: f })));
  } finally {
    console.warn = realWarn;
  }
  assert.ok(calls <= 4, `got ${calls}`);
  guardReset();
});
