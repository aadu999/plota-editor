/**
 * The icon tool: ranking, alias resolution, vendor-mark candidates, caching
 * and the offline decision.
 *
 * The public Iconify API is not reachable from CI (and may not be reachable
 * from a user's network either), so every network call here runs against a
 * recorded fixture of the real API's response shape — `tests/fixtures/iconify`.
 * That is deliberate: the parsers are pinned to the payload Iconify actually
 * returns, and the offline path is exercised for real rather than described.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
  DEFAULT_ICONIFY_HOST, browserOnline, cachedIconifySVG, clearIconifyCache,
  iconifyDecision, iconifyProbe, iconifyProbeUrl, iconifySVG, iconifySearch,
  iconifySearchUrl, iconifySvgUrl, parseIconifyProbe, parseIconifySearch,
  primeIconifySVG, resetIconifyGuard, setIconifyHost, shouldAutoSearchIconify,
  tryIconifySVG,
} from '../src/ui/iconifyFallback.ts';
import {
  VENDOR_MARKS, cachedVendorMark, clearVendorMarks, iconWordsIn, isVendorWord,
  markCandidates, primeVendorMark, resolveVendorMark, vendorMarkRevision,
  vendorOfWord, warmVendorMarks,
} from '../src/assets/icons/vendorMarks.ts';
import {
  aliasHit, findIcons, findIconsOffline, mergeHits, queryTerms, rankBundled,
  rankRemote, scoreEntry, vendorHit,
} from '../src/ai/iconSearch.ts';
import { resolveIcon, resolveIconId } from '../src/dsl/icons.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const fixture = (name) => readFileSync(join(HERE, 'fixtures/iconify', name), 'utf8');

const SEARCH_LAMBDA = fixture('search-lambda.json');
const PROBE_LOGOS = fixture('probe-logos.json');
const PROBE_EMPTY = fixture('probe-empty.json');
const LAMBDA_SVG = fixture('aws-lambda.svg');

/**
 * The recorded probe/SVG shapes, re-keyed for a service the bundle has *no*
 * genuine mark for.
 *
 * `aws-lambda` used to exercise the remote path because the bundle only had a
 * coloured tile for it. It now carries the real `logos:aws-lambda` mark, baked
 * in at build time, so `resolveVendorMark` correctly declines to ask the
 * network — measured below as 0 requests. Azure Blob Storage is one of the 15
 * services no permissively licensed set covers, so it is what still needs the
 * remote path, and these keep that machinery under test. Only the icon name
 * differs from the recorded fixtures; the payload shape is untouched.
 */
const PROBE_AZURE = PROBE_LOGOS.replace(/aws-lambda/g, 'azure-blob-storage');
const AZURE_BLOB_SVG = LAMBDA_SVG.replace('aws-lambda', 'azure-blob-storage');

/** A `fetch` that serves the recorded fixtures and records what was asked. */
function fakeFetch(routes, log = []) {
  return async (url) => {
    log.push(String(url));
    for (const [match, body] of routes) {
      if (String(url).includes(match)) {
        return { ok: true, status: 200, text: async () => body };
      }
    }
    return { ok: false, status: 404, text: async () => 'not found' };
  };
}

const reset = () => {
  clearIconifyCache(); clearVendorMarks(); setIconifyHost(null); resetIconifyGuard();
};

// ───────────────────────────────────────────── URLs

test('builds Iconify URLs against the public API by default', () => {
  reset();
  assert.equal(iconifySearchUrl('aws lambda', 10), `${DEFAULT_ICONIFY_HOST}/search?query=aws%20lambda&limit=10`);
  assert.equal(iconifySvgUrl('logos', 'aws-lambda'), `${DEFAULT_ICONIFY_HOST}/logos/aws-lambda.svg?height=24`);
  assert.equal(iconifyProbeUrl('logos', ['aws-s3', 'aws-ec2']), `${DEFAULT_ICONIFY_HOST}/logos.json?icons=aws-s3,aws-ec2`);
});

test('the host is overridable, for a self-hosted Iconify or a fixture server', () => {
  reset();
  setIconifyHost('http://127.0.0.1:8123/');
  assert.equal(iconifySearchUrl('x', 1), 'http://127.0.0.1:8123/search?query=x&limit=1');
  setIconifyHost(null);
  assert.ok(iconifySearchUrl('x', 1).startsWith(DEFAULT_ICONIFY_HOST));
});

// ───────────────────────────────────────────── parsers, against the real shape

test('parses a recorded Iconify search response', () => {
  const hits = parseIconifySearch(JSON.parse(SEARCH_LAMBDA));
  const ids = hits.map((h) => h.full);
  assert.deepEqual(ids, ['logos:aws-lambda', 'skill-icons:aws-light', 'mdi:lambda', 'carbon:function', 'devicon:amazonwebservices']);
  const logo = hits[0];
  assert.equal(logo.prefix, 'logos');
  assert.equal(logo.slug, 'aws-lambda');
  assert.equal(logo.id, 'iconify:logos:aws-lambda');
  assert.equal(logo.set, 'SVG Logos');
  assert.equal(logo.licence, 'CC0 1.0');
  assert.equal(logo.name, 'aws lambda');
});

test('a malformed or empty search payload yields no hits rather than throwing', () => {
  assert.deepEqual(parseIconifySearch(null), []);
  assert.deepEqual(parseIconifySearch({}), []);
  assert.deepEqual(parseIconifySearch({ icons: 'nope' }), []);
  assert.deepEqual(parseIconifySearch({ icons: [1, {}, 'nocolon'] }), []);
});

test('the existence probe reads icons, aliases and not_found', () => {
  const asked = ['aws-lambda', 'aws-lambda-icon', 'aws-lambda-service', 'aws-lambdaa'];
  const { found, missing } = parseIconifyProbe(JSON.parse(PROBE_LOGOS), asked);
  assert.deepEqual(found, ['aws-lambda', 'aws-lambda-icon']);
  assert.deepEqual(missing, ['aws-lambda-service', 'aws-lambdaa']);
});

test('a collection that has none of the asked-for names reports them all missing', () => {
  const { found, missing } = parseIconifyProbe(JSON.parse(PROBE_EMPTY), ['azure-nonesuch']);
  assert.deepEqual(found, []);
  assert.deepEqual(missing, ['azure-nonesuch']);
});

// ───────────────────────────────────────────── the offline decision

test('auto-searches Iconify only when the bundled catalogue came up empty', () => {
  assert.equal(shouldAutoSearchIconify('special service', 0), true);
  assert.equal(shouldAutoSearchIconify('', 0), false);
  assert.equal(shouldAutoSearchIconify('a', 0), false);
  assert.equal(shouldAutoSearchIconify('cloud', 4), false);
});

test('the decision explains itself in every case', () => {
  assert.deepEqual(
    iconifyDecision({ query: 'a', bundledCount: 0, online: true }),
    { search: false, reason: 'short-query', message: 'Type at least two characters.' },
  );
  const local = iconifyDecision({ query: 'cloud', bundledCount: 3, online: true });
  assert.equal(local.search, false);
  assert.equal(local.reason, 'satisfied-locally');
  assert.match(local.message, /3 bundled icons matched/);

  const off = iconifyDecision({ query: 'lambda', bundledCount: 0, online: false });
  assert.equal(off.search, false);
  assert.equal(off.reason, 'offline');
  assert.match(off.message, /bundled catalogue only/);

  const go = iconifyDecision({ query: 'lambda', bundledCount: 0, online: true });
  assert.equal(go.search, true);
  assert.equal(go.reason, 'ok');
});

test('an explicit switch beats a local match, but never beats being offline', () => {
  assert.equal(iconifyDecision({ query: 'cloud', bundledCount: 9, enabled: true, online: true }).search, true);
  assert.equal(iconifyDecision({ query: 'cloud', bundledCount: 9, enabled: true, online: false }).reason, 'offline');
});

test('browserOnline is optimistic when the environment says nothing', () => {
  assert.equal(browserOnline(), true);
});

test('iconifySearch fetches and parses in one step', async () => {
  reset();
  const log = [];
  const hits = await iconifySearch('lambda', { fetch: fakeFetch([['/search?', SEARCH_LAMBDA]], log), limit: 48 });
  assert.equal(hits[0].full, 'logos:aws-lambda');
  assert.match(log[0], /\/search\?query=lambda&limit=48$/);
});

test('iconifyProbe asks one collection about a batch of names', async () => {
  reset();
  const log = [];
  const found = await iconifyProbe('logos', ['aws-lambda', 'aws-lambdaa'], { fetch: fakeFetch([['logos.json?icons=', PROBE_LOGOS]], log) });
  assert.deepEqual(found, ['aws-lambda']);
  assert.equal(log.length, 1, 'one request for the whole batch');
  assert.deepEqual(await iconifyProbe('logos', [], {}), [], 'nothing to ask means no request');
});

// ───────────────────────────────────────────── caching

test('a glyph is fetched once and served from cache after that', async () => {
  reset();
  const log = [];
  const f = fakeFetch([['logos/aws-lambda.svg', LAMBDA_SVG]], log);
  const a = await iconifySVG('logos:aws-lambda', { fetch: f });
  const b = await iconifySVG('logos:aws-lambda', { fetch: f });
  assert.equal(a, LAMBDA_SVG);
  assert.equal(b, LAMBDA_SVG);
  assert.equal(log.length, 1, 'the second call must not hit the network');
  assert.equal(cachedIconifySVG('logos:aws-lambda'), LAMBDA_SVG);
});

test('the cache can be primed and cleared', () => {
  reset();
  assert.equal(cachedIconifySVG('logos:aws-s3'), undefined);
  primeIconifySVG('logos:aws-s3', '<svg/>');
  assert.equal(cachedIconifySVG('logos:aws-s3'), '<svg/>');
  clearIconifyCache();
  assert.equal(cachedIconifySVG('logos:aws-s3'), undefined);
});

test('a non-SVG payload is rejected rather than cached', async () => {
  reset();
  const f = fakeFetch([['logos/aws-lambda.svg', '<html>login</html>']]);
  await assert.rejects(() => iconifySVG('logos:aws-lambda', { fetch: f }), /unexpected payload/);
  assert.equal(cachedIconifySVG('logos:aws-lambda'), undefined);
});

test('a failed fetch is undefined, not a throw, on the forgiving path', async () => {
  reset();
  const f = async () => { throw new Error('ECONNREFUSED'); };
  assert.equal(await tryIconifySVG('logos:aws-lambda', { fetch: f }), undefined);
});

test('a request that never settles is cut off by the timeout', async () => {
  reset();
  const f = (url, init) => new Promise((_res, rej) => {
    init.signal.addEventListener('abort', () => rej(new Error('aborted')));
  });
  const started = Date.now();
  assert.equal(await tryIconifySVG('logos:aws-lambda', { fetch: f, timeoutMs: 40 }), undefined);
  assert.ok(Date.now() - started < 2000, 'must not hang');
});

// ───────────────────────────────────────────── vendor-mark candidates

test('vendor words are recognised, neutral words are not', () => {
  assert.equal(vendorOfWord('aws-lambda'), 'aws');
  assert.equal(vendorOfWord('gcp-run'), 'gcp');
  assert.equal(vendorOfWord('azure-aks'), 'azure');
  assert.equal(vendorOfWord('postgres'), undefined);
  assert.equal(isVendorWord('kubernetes'), false);
  assert.equal(isVendorWord('aws'), true);
});

test('candidates are ordered: curated, then derived, then the vendor badge', () => {
  const c = markCandidates('aws-lambda');
  assert.equal(c[0], 'logos:aws-lambda', 'the curated per-service mark leads');
  assert.ok(c.includes('logos:aws'), 'the vendor badge is a last resort');
  assert.ok(c.indexOf('logos:aws-lambda') < c.indexOf('logos:aws'));
});

test('an unknown vendor service still gets something to probe', () => {
  const c = markCandidates('aws-braket');
  assert.deepEqual(c.slice(0, 1), ['logos:aws-braket'], 'derived from the word itself');
  assert.ok(c.includes('skill-icons:aws-light'));
  assert.deepEqual(markCandidates('postgres'), [], 'a neutral word has no vendor mark');
});

test('every curated candidate is a well-formed Iconify id', () => {
  for (const [word, list] of Object.entries(VENDOR_MARKS)) {
    assert.ok(list.length, `${word} has candidates`);
    for (const id of list) assert.match(id, /^[a-z0-9-]+:[a-z0-9-]+$/, `${word} → ${id}`);
  }
});

test('the four names from the report all have a per-service candidate first', () => {
  for (const [word, want] of [
    ['aws-lambda', 'logos:aws-lambda'],
    ['aws-s3', 'logos:aws-s3'],
    ['gcp-run', 'logos:google-cloud-run'],
    ['azure-aks', 'logos:azure-kubernetes-service'],
  ]) {
    assert.equal(markCandidates(word)[0], want);
  }
});

// ───────────────────────────────────────────── vendor-mark resolution

test('resolves a real mark by probing which candidate exists, then fetching it', async () => {
  reset();
  const log = [];
  const f = fakeFetch([['logos.json?icons=', PROBE_AZURE], ['logos/azure-blob-storage.svg', AZURE_BLOB_SVG]], log);
  // `remote` is opt-in: without it the bundled answer stands and nothing is sent
  const mark = await resolveVendorMark('azure-blob', { fetch: f, remote: true });
  assert.equal(mark.full, 'logos:azure-blob-storage');
  assert.equal(mark.svg, AZURE_BLOB_SVG);
  assert.ok(log.some((u) => u.includes('logos.json?icons=')), 'existence is probed, not assumed');
  assert.ok(log.some((u) => u.includes('logos/azure-blob-storage.svg')));
});

test('a word whose real mark is already bundled never asks the network', () => {
  reset();
  // AWS words are answered from the bundled official AWS Architecture Icons,
  // genuine mark and all
  const mark = cachedVendorMark('aws-lambda');
  assert.equal(mark.full, 'cloud:aws-lambda');
  assert.equal(mark.bundled, true);
  assert.equal(mark.genuine, true, 'this is the real Lambda mark, not a stand-in');
  // the Compute category's orange tile, as AWS draws it
  assert.ok(mark.svg.includes('fill="#ED7100"'), 'the AWS Lambda icon, in its own colours');
});

test('a resolved mark is cached and costs no further requests', async () => {
  reset();
  const log = [];
  const f = fakeFetch([['logos.json?icons=', PROBE_AZURE], ['logos/azure-blob-storage.svg', AZURE_BLOB_SVG]], log);
  await resolveVendorMark('azure-blob', { fetch: f, remote: true });
  const n = log.length;
  const again = await resolveVendorMark('Azure Blob', { fetch: f, remote: true });
  assert.equal(again.full, 'logos:azure-blob-storage');
  assert.equal(log.length, n, 'the second resolve is served from cache');
  assert.equal(cachedVendorMark('azure-blob').full, 'logos:azure-blob-storage');
});

test('the revision counter moves when a mark lands, so memoised callers refresh', async () => {
  reset();
  const before = vendorMarkRevision();
  primeVendorMark('aws-s3', 'logos:aws-s3', '<svg/>');
  assert.notEqual(vendorMarkRevision(), before);
});

test('nothing on Iconify still yields a bundled tile, and the miss is not re-probed', async () => {
  reset();
  const log = [];
  const f = fakeFetch([['logos.json?icons=', PROBE_EMPTY]], log);
  // an unlisted Azure service: no curated entry, so the tile is derived
  const first = await resolveVendorMark('azure-nonesuch', { fetch: f, remote: true });
  assert.equal(first.full, 'cloud:azure-nonesuch');
  assert.equal(first.bundled, true);
  assert.equal(first.genuine, undefined, 'a tile is never passed off as the real mark');
  const n = log.length;
  assert.ok(n > 0, 'remote was genuinely attempted');
  await resolveVendorMark('azure-nonesuch', { fetch: f, remote: true });
  assert.equal(log.length, n, 'a known miss is not re-probed');
});

test('a word that is not a cloud word at all resolves to nothing', async () => {
  reset();
  assert.equal(await resolveVendorMark('postgres'), undefined);
  assert.equal(cachedVendorMark('postgres'), undefined);
});

test('an unreachable network costs the diagram nothing — the bundle answers', async () => {
  reset();
  let calls = 0;
  const f = async () => { calls++; throw new Error('CONNECT tunnel failed, response 403'); };
  // a word whose real mark is bundled does not even try — 0 requests, and the
  // answer is the genuine mark rather than a degraded one
  const bundled = await resolveVendorMark('aws-lambda', { fetch: f, remote: true });
  assert.equal(bundled.full, 'cloud:aws-lambda');
  assert.equal(bundled.genuine, true);
  assert.equal(calls, 0, 'a mark we already hold is never fetched again');

  // a word with no permissively licensed mark does try, and still never fails
  const mark = await resolveVendorMark('azure-blob', { fetch: f, remote: true });
  assert.equal(mark.full, 'cloud:azure-blob', 'never throws, never returns nothing');
  assert.equal(mark.bundled, true);
  assert.ok(calls > 0);

  // and the default path never asks in the first place — this is the fix for
  // the ~80-error console dump: 108 requests measured before, 0 now
  reset();
  calls = 0;
  assert.equal(await warmVendorMarks(['aws-lambda', 'aws-s3'], { fetch: f }), 2);
  assert.equal(calls, 0, 'warming a diagram makes no requests at all');
});

test('warming every word the cloud builder can emit makes zero requests', async () => {
  reset();
  let calls = 0;
  const f = async () => { calls++; throw new TypeError('Failed to fetch'); };
  const WORDS = [
    'aws-alb', 'aws-api-gateway', 'aws-cloudfront', 'aws-cloudwatch', 'aws-cognito',
    'aws-dynamodb', 'aws-eks', 'aws-elasticache', 'aws-fargate', 'aws-lambda', 'aws-rds',
    'aws-route53', 'aws-s3', 'aws-secrets-manager', 'aws-sqs', 'azure-ad', 'azure-aks',
    'azure-apim', 'azure-blob', 'azure-cdn', 'azure-cosmosdb', 'azure-functions',
    'azure-key-vault', 'azure-monitor', 'azure-service-bus', 'azure-sql', 'azure-vm',
    'gcp-functions', 'gcp-gke', 'gcp-iam', 'gcp-lb', 'gcp-pubsub', 'gcp-run',
    'gcp-spanner', 'gcp-sql', 'gcp-storage',
  ];
  assert.equal(await warmVendorMarks(WORDS, { fetch: f }), WORDS.length, 'every word answered');
  assert.equal(calls, 0);
});

test('warming reports how many real marks arrived, and skips neutral words', async () => {
  reset();
  const f = fakeFetch([['logos.json?icons=', PROBE_LOGOS], ['logos/aws-lambda.svg', LAMBDA_SVG]]);
  assert.equal(await warmVendorMarks(['aws-lambda', 'postgres', 'user'], { fetch: f }), 1);
  assert.equal(await warmVendorMarks(['postgres'], { fetch: f }), 0);
});

test('icon words are lifted out of a DSL source', () => {
  const dsl = 'group services "Services" {\n  fn "Lambda" [icon: aws-lambda]\n  db "Store" [icon: aws-dynamodb]\n  fn2 "Also" [icon: aws-lambda]\n}';
  assert.deepEqual(iconWordsIn(dsl), ['aws-lambda', 'aws-dynamodb']);
});

// ───────────────────────────────────────────── DSL resolution

test('aws-lambda resolves offline to the bundled AWS mark, not a grey bolt', () => {
  reset();
  const r = resolveIcon('aws-lambda');
  assert.ok(r, 'a diagram never loses its icon');
  assert.equal(r.id, 'cloud:aws-lambda');
  assert.ok(r.src.startsWith('data:image/svg+xml'));
  // and it is AWS's own Architecture Icon for Lambda, in its published colours
  // — the Compute orange #ED7100 tile with the white λ, 64×64 as AWS draws it,
  // not a tile we painted. The node ink cannot repaint it: no `currentColor`.
  const svg = decodeURIComponent(r.src);
  assert.ok(svg.includes('viewBox="0 0 64 64"') && svg.includes('fill="#ED7100"') && svg.includes('fill="#FFFFFF"'),
    'not the official Lambda icon');
  assert.ok(!svg.includes('currentColor'));
});

test('a neutral word is not labelled a fallback', () => {
  reset();
  const r = resolveIcon('postgres');
  assert.equal(r.id, 'simple:postgresql');
  assert.equal(r.fallback, undefined);
  assert.equal(r.source, 'bundled');
});

test('once the real mark is cached, the DSL uses it instead of the tile', () => {
  reset();
  assert.equal(resolveIcon('aws-lambda').id, 'cloud:aws-lambda');
  primeVendorMark('aws-lambda', 'logos:aws-lambda', LAMBDA_SVG);
  const r = resolveIcon('aws-lambda');
  assert.equal(r.id, 'logos:aws-lambda', 'the memo must not mask a warmed mark');
  assert.equal(r.source, 'iconify');
  assert.equal(r.fallback, undefined);
  assert.ok(r.src.startsWith('data:image/svg+xml'));
  reset();
});

test('alias resolution itself is unchanged', () => {
  reset();
  assert.deepEqual(resolveIconId('AWS Lambda'), { id: 'lucide:zap', exact: true });
  assert.deepEqual(resolveIconId('lucide:server'), { id: 'lucide:server', exact: true });
  assert.equal(resolveIconId('aws-quantum-nonsense-thing'), undefined);
});

// ───────────────────────────────────────────── ranking

test('scoring prefers an exact name, then prefix, then substring, then tags', () => {
  const e = { id: 'lucide:database', name: 'Database', set: 'lucide', tags: ['db', 'storage'], svg: '' };
  assert.equal(scoreEntry(e, ['database']), 100);
  assert.equal(scoreEntry(e, ['data']), 60);
  assert.equal(scoreEntry(e, ['base']), 40);
  assert.equal(scoreEntry(e, ['db']), 30);
  assert.equal(scoreEntry(e, ['stor']), 18);
  assert.equal(scoreEntry(e, ['unrelated']), -1, 'one unmatched term disqualifies the entry');
});

test('queryTerms splits on spaces, underscores and slashes', () => {
  assert.deepEqual(queryTerms(' Cloud_Run/service '), ['cloud', 'run', 'service']);
  assert.deepEqual(queryTerms('   '), []);
});

test('the bundled catalogue is searchable and ordered by score', () => {
  const hits = rankBundled('database', 5);
  assert.ok(hits.length);
  assert.equal(hits[0].name.toLowerCase(), 'database');
  assert.ok(hits.every((h) => h.source === 'bundled' && h.svg));
  for (let i = 1; i < hits.length; i++) assert.ok(hits[i - 1].score >= hits[i].score);
});

test('an alias hit outranks a plain catalogue hit, but a stand-in is demoted and labelled', () => {
  const plain = aliasHit('postgres');
  assert.equal(plain.score, 900);
  assert.equal(plain.note, undefined);
  const stand = aliasHit('aws-lambda');
  assert.equal(stand.id, 'lucide:zap');
  assert.equal(stand.score, 400);
  assert.match(stand.note, /trademarked/);
  assert.equal(aliasHit('nothing-like-this'), undefined);
});

test('a cached vendor mark outranks everything', () => {
  reset();
  assert.equal(vendorHit('aws-lambda'), undefined);
  primeVendorMark('aws-lambda', 'logos:aws-lambda', LAMBDA_SVG);
  const v = vendorHit('aws-lambda');
  assert.equal(v.id, 'logos:aws-lambda');
  assert.equal(v.score, 1000);
  assert.equal(v.source, 'vendor-mark');
  assert.equal(v.set, 'SVG Logos');
  reset();
});

test('remote ranking prefers a real logo over a generic pictogram', () => {
  const hits = rankRemote('lambda', parseIconifySearch(JSON.parse(SEARCH_LAMBDA)));
  assert.equal(hits[0].id, 'iconify:logos:aws-lambda');
  const logo = hits.find((h) => h.id === 'iconify:logos:aws-lambda');
  const generic = hits.find((h) => h.id === 'iconify:carbon:function');
  assert.ok(logo.score > generic.score);
});

test('merging de-duplicates by id and keeps the better score', () => {
  const a = { id: 'x:y', name: 'y', set: 's', source: 'bundled', score: 10 };
  const b = { id: 'x:y', name: 'y', set: 's', source: 'alias', score: 90 };
  const merged = mergeHits([a], [b], [undefined]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].score, 90);
});

// ───────────────────────────────────────────── the tool end to end

test('findIcons answers offline, from the bundle alone, and says so', async () => {
  reset();
  const out = await findIcons('database', { offlineOnly: true });
  assert.ok(out.hits.length);
  assert.equal(out.source, 'bundled');
  assert.equal(out.degraded, true);
  assert.match(out.note, /Iconify not consulted/);
});

test('offline, an AWS word returns the bundled mark and says what it is', () => {
  reset();
  const hits = findIconsOffline('aws-lambda');
  assert.ok(hits.length);
  assert.equal(hits[0].id, 'cloud:aws-lambda');
  assert.equal(hits[0].source, 'bundled');
  assert.match(hits[0].note, /AWS's own Architecture Icon/, 'says where the artwork came from');
  assert.equal(hits[0].set, 'AWS Architecture Icons');
  // a Google Cloud mark still says it came from a CC0/MIT set
  assert.match(findIconsOffline('gcp-run')[0].note, /inlined at build time/);
  // and a service with no permissive mark is still labelled honestly
  reset();
  assert.match(findIconsOffline('azure-blob')[0].note, /no permissively licensed mark exists/);
  // the neutral Lucide answer survives underneath as an alternative
  assert.ok(hits.some((h) => h.id === 'lucide:zap'));
});

test('the queries the user reported as empty all find something now', () => {
  reset();
  // measured before the cloud tier: every one of these returned 0 hits
  for (const q of ['aws', 's3', 'lambda', 'api gateway', 'azure', 'rds', 'sns',
    'notification', 'cloudfront', 'gcp', 'bigquery', 'dynamodb', 'cosmos db',
    'amazon s3', 'simple:amazons3', 'aws-s3', 'pub/sub', 'entra']) {
    const hits = findIconsOffline(q, 12);
    assert.ok(hits.length > 0, `“${q}” found nothing`);
  }
  // a bare vendor name lists that vendor's services rather than one badge
  assert.ok(findIconsOffline('aws', 12).length >= 10);
  assert.ok(findIconsOffline('azure', 12).length >= 10);
});

test('every spelling of one service lands on the same bundled mark', () => {
  reset();
  for (const q of ['aws-s3', 's3', 'amazon s3', 'amazon-s3', 'simple:amazons3', 'AWS_S3']) {
    assert.equal(findIconsOffline(q, 4)[0].id, 'cloud:aws-s3', q);
  }
});

test('findIcons upgrades a mark-less word when Iconify answers', async () => {
  reset();
  const f = fakeFetch([
    ['logos.json?icons=', PROBE_AZURE],
    ['logos/azure-blob-storage.svg', AZURE_BLOB_SVG],
    ['/search?', SEARCH_LAMBDA],
  ]);
  // Azure Blob Storage is one of the 15 services no CC0/MIT set carries, so the
  // remote tier is still worth something for it
  const out = await findIcons('azure-blob', { fetch: f, online: true, remote: true });
  assert.equal(out.hits[0].id, 'logos:azure-blob-storage');
  assert.equal(out.hits[0].source, 'vendor-mark');
  assert.equal(out.hits[0].svg, AZURE_BLOB_SVG);
  assert.equal(out.degraded, false);
  assert.match(out.note, /real azure blob mark/i);
  reset();
});

test('findIcons degrades to the bundle when the network is blocked mid-flight', async () => {
  reset();
  const f = async () => { throw new Error('CONNECT tunnel failed, response 403'); };
  const out = await findIcons('aws-lambda', { fetch: f, online: true, remote: true });
  assert.ok(out.hits.length, 'the bundled mark survives a blocked network');
  assert.equal(out.hits[0].id, 'cloud:aws-lambda');
  assert.equal(out.degraded, true);
  assert.match(out.note, /unreachable/);
});

test('an AWS query no longer reaches for the network on its own', async () => {
  reset();
  let calls = 0;
  const f = async () => { calls++; throw new TypeError('Failed to fetch'); };
  const out = await findIcons('aws-lambda', { fetch: f, online: true });
  assert.equal(calls, 0, 'the bundle answers, so nothing is sent');
  assert.equal(out.hits[0].id, 'cloud:aws-lambda');
});

test('findIcons reports honestly when the browser says it is offline', async () => {
  reset();
  const out = await findIcons('quokka', { online: false });
  assert.equal(out.degraded, true);
  assert.match(out.note, /bundled catalogue only|Nothing bundled/);

  // a cloud word is no longer degraded when offline: the bundle is the answer
  const cloud = await findIcons('lambda', { online: false });
  assert.equal(cloud.hits[0].id, 'cloud:aws-lambda');
  assert.equal(cloud.source, 'bundled');
});

test('an empty query asks rather than guesses', async () => {
  const out = await findIcons('   ');
  assert.deepEqual(out.hits, []);
  assert.equal(out.source, 'none');
  assert.equal(out.degraded, false);
});
