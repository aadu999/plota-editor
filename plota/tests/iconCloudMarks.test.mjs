/**
 * The bundled cloud tier.
 *
 * Three user reports meet here. "Icon search returns nothing for cloud service
 * names" and ~80 CORS/429 console errors from one generated diagram had the
 * same cause — `grep -c aws src/assets/icons/catalog.ts` was 0, so every
 * AWS/Azure/GCP word had to go to the network. The fix for those was a bundled
 * tier, and the guarantees below still pin it: **every word the app can emit
 * resolves offline**.
 *
 * The third report was about that fix: "i did not like these icons … why isn't
 * it using the iconify icons". It shipped no vendor artwork at all — 45 of 59
 * entries were a brand-coloured square with an interchangeable Lucide glyph.
 * The tier now bakes the real marks out of `@iconify-json/logos` (CC0-1.0) and
 * `@iconify-json/devicon` (MIT) into `cloudArt.ts` at build time, so these
 * tests assert the *artwork*, not just the resolution:
 *
 *   - the large majority of entries carry the service's own mark,
 *   - the remainder still carry the vendor's own real mark on a tile,
 *   - **zero** entries are the artwork-free square the user rejected,
 *   - the grid caption distinguishes one tile from the next.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
  CLOUD_COVERAGE, CLOUD_ICONS, CLOUD_SPECS, VENDOR_COLOUR, cloudIcon, cloudIconOrTile,
  cloudTileSVG, cloudVendorOf, cloudWordOf, isOfficialAwsMark, isRealCloudMark,
} from '../src/assets/icons/cloudMarks.ts';
import { CLOUD_ART, CLOUD_ART_COUNT } from '../src/assets/icons/cloudArt.ts';
import { AWS_CORE_ART } from '../src/assets/icons/awsCoreArt.ts';
import { AWS_ART } from '../src/assets/icons/awsArt.ts';
import { loadAwsArt } from '../src/assets/icons/awsArtStore.ts';
import { ICONS as BASE_ICONS } from '../src/assets/icons/catalog.ts';
import { findIconsOffline, rankBundled } from '../src/ai/iconSearch.ts';
import { resolveIcon } from '../src/dsl/icons.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const BUILDERS = readFileSync(join(HERE, '../src/ai/builders.ts'), 'utf8');

// Most AWS artwork is a lazily loaded chunk; these tests are about the art,
// not the loading, so have all of it in hand. What happens *before* it
// arrives is pinned in tests/awsArchitectureIcons.test.mjs.
await loadAwsArt();

/** Every icon word `builders.ts` can put in a DSL, read out of the source. */
function builderIconWords() {
  const out = new Set();
  for (const m of BUILDERS.matchAll(/c\('[^']*', '[^']*', '([^']*)'/g)) out.add(m[1]);
  return [...out].sort();
}

// ───────────────────────────────────────── the guarantee

test('every icon word the cloud builder can emit resolves with no network', () => {
  const words = builderIconWords();
  assert.ok(words.length >= 50, `expected the full component table, found ${words.length}`);
  const unresolved = words.filter((w) => !resolveIcon(w));
  assert.deepEqual(unresolved, [], 'a generated diagram must never lose an icon');
});

test('every cloud word among them resolves to a cloud mark, not a grey stand-in', () => {
  const cloudWords = builderIconWords().filter((w) => cloudVendorOf(w));
  // 36 when this guarantee was written; 44 once the builder learned to name
  // notifications, analytics, a warehouse, EC2 and Firestore. The guarantee is
  // "every vendor word the builder emits is curated", not a fixed count, so
  // the floor is asserted and each word is then checked individually below.
  assert.ok(cloudWords.length >= 36,
    `expected at least the 36 vendor words measured in the report, found ${cloudWords.length}`);
  for (const w of cloudWords) {
    const entry = cloudIcon(w);
    assert.ok(entry, `${w} has no bundled mark`);
    assert.equal(resolveIcon(w).id, entry.id, w);
  }
});

test('an unlisted cloud service still gets a vendor tile rather than nothing', () => {
  // (`aws-braket` was the AWS example here until the official package brought
  // Braket's own icon; no AWS word that names an AWS icon gets a tile now)
  for (const w of ['aws-nonesuch', 'azure-nonesuch', 'gcp-whatever']) {
    const e = cloudIconOrTile(w);
    assert.ok(e, w);
    // the tile carries the vendor's own real mark, so it is recognisable as
    // that vendor's without being claimed as the service's mark
    assert.ok(e.svg.includes('<rect width="24" height="24" rx="5"'), `${w} is not a tile`);
    assert.ok(e.svg.length > 400, `${w}: the tile carries no vendor mark at all`);
  }
  assert.equal(cloudIconOrTile('postgres'), undefined, 'a neutral word is left alone');
  assert.equal(cloudIconOrTile(''), undefined);
});

// ───────────────────────────────────────── the artwork the user asked for

test('the large majority of cloud entries are the service’s own mark', () => {
  // measured before this change: 14 of 59 real, all Google Cloud, and 45
  // brand-coloured squares with an interchangeable glyph
  assert.equal(CLOUD_COVERAGE.real + CLOUD_COVERAGE.tile, CLOUD_ICONS.length);
  assert.ok(CLOUD_COVERAGE.real >= 75,
    `only ${CLOUD_COVERAGE.real} of ${CLOUD_ICONS.length} entries carry a real service mark`);
  assert.ok(CLOUD_COVERAGE.real / CLOUD_ICONS.length > 0.8,
    `real-mark share is ${(100 * CLOUD_COVERAGE.real / CLOUD_ICONS.length).toFixed(0)}%`);
});

test('AWS is answered entirely by real marks, not tiles', () => {
  const aws = CLOUD_SPECS.filter((sp) => sp.vendor === 'aws');
  const tiles = aws.filter((sp) => !isRealCloudMark(sp.word)).map((sp) => sp.word);
  // SageMaker and IoT Core were tiles until the official AWS package arrived
  assert.deepEqual(tiles, []);
  // 809 official icons, plus the hand-written aliases and three retired services
  assert.ok(aws.length >= 809, `expected every AWS Architecture Icon, found ${aws.length}`);
  // every AWS word but the three services AWS no longer draws is on the official art
  const notOfficial = aws.filter((sp) => !isOfficialAwsMark(sp.word)).map((sp) => sp.word).sort();
  assert.deepEqual(notOfficial, ['aws-codestar', 'aws-mobilehub', 'aws-opsworks']);
  assert.equal(CLOUD_COVERAGE.awsOfficial, 809, 'one browsable tile per official AWS icon');
});

test('the real marks come from the bundle, never from the network', () => {
  const baked = CLOUD_SPECS.filter((sp) => sp.mark?.startsWith('logos:') || sp.mark?.startsWith('devicon:'));
  // the logos AWS marks were replaced by the official ones; what remains is
  // Azure, Google Cloud, Kubernetes and the three retired AWS services
  assert.ok(baked.length >= 12, `only ${baked.length} entries use a baked Iconify mark`);
  for (const sp of baked) {
    assert.ok(CLOUD_ART[sp.mark], `${sp.word}: ${sp.mark} was not baked into cloudArt.ts`);
    assert.equal(cloudIcon(sp.word).svg, CLOUD_ART[sp.mark], sp.word);
  }
  assert.equal(CLOUD_ART_COUNT, Object.keys(CLOUD_ART).length);
  // no runtime fetch can hide in the data: these are complete inline documents
  for (const svg of [...Object.values(CLOUD_ART), ...Object.values(AWS_CORE_ART), ...Object.values(AWS_ART)]) {
    assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" (xmlns:xlink="[^"]+" )?viewBox="0 0 \d+ \d+"/);
    assert.ok(!/https?:\/\/(?!www\.w3\.org)/.test(svg), 'a mark references a remote resource');
  }
});

test('baked marks namespace their internal ids, because 237 repeat upstream', () => {
  // the panel inlines many marks into one document; a duplicate id makes the
  // second gradient (or, in the AWS set, clip path) resolve to the first
  const owners = new Map();
  for (const [key, svg] of Object.entries({ ...CLOUD_ART, ...AWS_CORE_ART, ...AWS_ART })) {
    for (const m of svg.matchAll(/id="([^"]+)"/g)) {
      assert.ok(!owners.has(m[1]), `${m[1]} is defined by both ${owners.get(m[1])} and ${key}`);
      owners.set(m[1], key);
    }
  }
  assert.ok(owners.size > 20, `expected gradient/clip ids to exist at all, found ${owners.size}`);
});

test('no cloud entry is the artwork-free coloured square the user rejected', () => {
  for (const e of CLOUD_ICONS) {
    // the rejected shape: our own rect plus one bundled glyph and no vendor
    // artwork anywhere. Every entry is now either a real mark or a tile whose
    // corner carries the vendor's real mark.
    const tile = e.svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect');
    if (!tile) continue;
    assert.ok(e.svg.includes('<svg x="13" y="13" width="9" height="9"'),
      `${e.id} is a bare vendor square with no vendor mark on it`);
  }
});

test('a mark never recolours with the node ink — a repainted vendor mark is not one', () => {
  for (const e of CLOUD_ICONS) assert.ok(!e.svg.includes('currentColor'), e.id);
});

test('a vendor-badge tile carries a service glyph and the vendor’s real mark', () => {
  const svg = cloudTileSVG('aws', 'lucide:zap');
  assert.match(svg, /<rect width="24" height="24" rx="5" fill="#FFF1DE"\/>/);
  // the glyph, top-left, in the vendor's ink rather than white-on-saturated:
  // 14/24 would thin the catalogue's 1.9 stroke to 1.11 and grey it out
  assert.match(svg, /<svg x="2\.5" y="1\.5" width="14" height="14"/);
  assert.match(svg, /stroke-width="2\.2"/);
  assert.match(svg, /stroke="#232F3E"/);
  // and the vendor's own mark, badged in the corner
  assert.match(svg, /<svg x="13" y="13" width="9" height="9"/);
  // a filled brand glyph must be filled, not stroked, or it disappears
  assert.match(cloudTileSVG('gcp', 'simple:kubernetes'), /fill="#174EA6"/);
  // an id that is not in the catalogue degrades to plate + vendor badge
  const degraded = cloudTileSVG('azure', 'lucide:no-such-glyph');
  assert.match(degraded, /<rect width="24" height="24" rx="5" fill="#E3F0FB"\/><svg x="13"/);
  // the brand colours are still published, for anything that wants them
  assert.equal(VENDOR_COLOUR.aws, '#FF9900');
});

test('only services with no permissive mark fall back, and the panel says which', () => {
  const tiles = CLOUD_SPECS.filter((sp) => !isRealCloudMark(sp.word)).map((sp) => sp.word).sort();
  assert.deepEqual(tiles, [
    'azure-ad', 'azure-apim', 'azure-blob', 'azure-cdn', 'azure-event-hub',
    'azure-functions', 'azure-key-vault', 'azure-monitor', 'azure-service-bus', 'azure-vm',
    'gcp-iam', 'gcp-lb', 'gcp-sql',
  ]);
  assert.ok(isRealCloudMark('aws-s3'), 'AWS marks are real — the official AWS Architecture Icons');
  assert.ok(isRealCloudMark('azure-sql'), 'devicon, MIT');
  assert.ok(isRealCloudMark('gcp-bigquery'));
  assert.equal(isRealCloudMark('azure-blob'), false);
});

// ───────────────────────────────────────── the caption

test('the grid caption distinguishes one tile from the next', () => {
  // the user's screenshot: every AWS tile read "Amazon …". Measured in a real
  // Chromium at the panel's 228px, four columns, 9px nowrap caption: 48 of 59
  // captions clipped. The short name is the service, not the vendor.
  for (const e of CLOUD_ICONS) {
    assert.ok(e.short, `${e.id} has no grid caption`);
    assert.ok(e.short.length <= 16, `${e.id}: "${e.short}" is too long for the caption band`);
    assert.ok(!/^(Amazon|AWS |Microsoft Azure|Azure )/.test(e.short) || e.short === 'AWS' || e.short === 'Azure',
      `${e.id}: "${e.short}" leads with the vendor, which is what clipped`);
    // a word longer than the ~69px caption line breaks mid-word ("CloudFormati/on")
    const long = e.short.split(/\s+/).find((w) => w.length > 14);
    assert.ok(!long, `${e.id}: "${long}" cannot wrap whole`);
  }
  // Two tiles side by side must not print the same caption. With 840 entries
  // the panel lists them by section (an AWS category, or Azure/Google Cloud),
  // so that is where a caption has to be distinct: "Index" is fine once under
  // Analytics (OpenSearch) — a second "Index" there would not be.
  const bySet = new Map();
  for (const e of CLOUD_ICONS) {
    const seen = bySet.get(e.set) ?? new Set();
    assert.ok(!seen.has(e.short.toLowerCase()), `two tiles in ${e.set} print "${e.short}"`);
    seen.add(e.short.toLowerCase());
    bySet.set(e.set, seen);
  }
  // and the full name is still there, for the tooltip and the node label
  assert.equal(cloudIcon('aws-s3').name, 'Amazon S3');
  assert.equal(cloudIcon('aws-s3').short, 'S3');
});

test('an alternate spelling resolves but does not get its own tile', () => {
  // "API Gateway", "Load Balancer" and "Google Cloud" were each rendered twice
  for (const [alias, canonical] of [
    ['aws-apigateway', 'aws-api-gateway'], ['aws-alb', 'aws-elb'], ['gcp-cloud', 'gcp'],
  ]) {
    assert.ok(cloudIcon(alias), alias);
    assert.equal(cloudIcon(alias).svg, cloudIcon(canonical).svg, `${alias} should share the mark`);
    assert.ok(!CLOUD_ICONS.some((e) => e.id === `cloud:${alias}`), `${alias} is browsable twice`);
  }
});

// ───────────────────────────────────────── aliases and search

test('every spelling of a service lands on the same word', () => {
  for (const [q, want] of [
    ['aws-s3', 'aws-s3'], ['s3', 'aws-s3'], ['amazon s3', 'aws-s3'],
    ['Amazon_S3', 'aws-s3'], ['simple:amazons3', 'aws-s3'], ['amazons3', 'aws-s3'],
    ['logos:aws-s3', 'aws-s3'],
    ['lambda', 'aws-lambda'], ['aws lambda', 'aws-lambda'],
    ['api gateway', 'aws-api-gateway'], ['route 53', 'aws-route53'],
    ['cosmos db', 'azure-cosmosdb'], ['entra', 'azure-ad'],
    ['big query', 'gcp-bigquery'], ['cloud run', 'gcp-run'],
    ['pub sub', 'gcp-pubsub'], ['logos:google-cloud', 'gcp-cloud'],
  ]) {
    assert.equal(cloudWordOf(q), want, q);
  }
  assert.equal(cloudWordOf('postgres'), undefined);
  assert.equal(cloudWordOf('  '), undefined);
});

test('the queries the user typed find the right thing first', () => {
  // measured before the cloud tier existed: 0 hits for every one of these
  for (const [q, want] of [
    ['s3', 'cloud:aws-s3'],
    ['lambda', 'cloud:aws-lambda'],
    ['api gateway', 'cloud:aws-api-gateway'],
    ['rds', 'cloud:aws-rds'],
    ['sns', 'cloud:aws-sns'],
    ['cloudfront', 'cloud:aws-cloudfront'],
    ['dynamodb', 'cloud:aws-dynamodb'],
    ['bigquery', 'cloud:gcp-bigquery'],
    ['cosmos db', 'cloud:azure-cosmosdb'],
  ]) {
    assert.equal(findIconsOffline(q, 8)[0].id, want, q);
  }
});

test('a bare vendor name lists that vendor, and only that vendor', () => {
  for (const [q, prefix, least] of [['aws', 'cloud:aws', 10], ['azure', 'cloud:azure', 10], ['gcp', 'cloud:gcp', 8]]) {
    const hits = rankBundled(q, 40).filter((h) => h.id.startsWith('cloud:'));
    assert.ok(hits.length >= least, `“${q}” found ${hits.length}`);
    assert.ok(hits.every((h) => h.id.startsWith(prefix)), `“${q}” leaked another vendor`);
  }
});

test('a word a person would use instead of the product name still finds it', () => {
  for (const [q, want] of [
    ['notification', 'cloud:aws-sns'],
    ['warehouse', 'cloud:aws-redshift'],
    ['secrets', 'cloud:aws-secrets-manager'],
  ]) {
    assert.ok(findIconsOffline(q, 12).some((h) => h.id === want), `${q} → ${want}`);
  }
});

test('nothing in the catalogue duplicates a baked mark’s path data', () => {
  // the single-file build must not carry the same artwork twice
  const catalogue = new Set(BASE_ICONS.map((i) => i.svg));
  for (const [key, svg] of Object.entries(CLOUD_ART)) {
    assert.ok(!catalogue.has(svg), `${key} is also in catalog.ts`);
  }
});
