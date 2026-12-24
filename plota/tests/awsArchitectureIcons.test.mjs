/**
 * The official AWS Architecture Icons (package 07312026), bundled.
 *
 * What the user asked for: "every AWS icon available", from the package AWS
 * publishes for architecture diagrams, instead of the 65 `logos` marks and the
 * vendor-badge tiles that stood in for the rest. These tests pin:
 *
 *  - the counts baked (302 services, 466 resources, 15 groups, 26 categories);
 *  - that the vendored files paint exactly what AWS's files paint (element,
 *    colour, fill-rule and transform inventory recorded from the source);
 *  - that the minifier's path re-spelling draws the same points;
 *  - resolution: the spellings people use, the words the templates and the
 *    cloud builder emit, and the services that were tiles before;
 *  - the split bundle: the app's own words never wait for the lazy chunk, a
 *    lazy word is honest until it arrives and real after;
 *  - group icons as frame badges, and canvas/export agreement for the tiles.
 *
 * Order matters in this file: the first tests run before `loadAwsArt()`.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { AWS_ICONS, AWS_PACKAGE_VERSION } from '../src/assets/icons/awsIndex.ts';
import { AWS_CORE_ART } from '../src/assets/icons/awsCoreArt.ts';
import { awsArt, awsArtLoaded, loadAwsArt } from '../src/assets/icons/awsArtStore.ts';
import {
  AWS_ICON_COUNTS, CLOUD_ICONS, CLOUD_SPECS, awsKeyOfWord, cloudIcon, cloudWordOf, isOfficialAwsMark,
} from '../src/assets/icons/cloudMarks.ts';
import { cachedVendorMark, pendingAwsWords, vendorMarkRevision, warmVendorMarks } from '../src/assets/icons/vendorMarks.ts';
import { resolveIcon } from '../src/dsl/icons.ts';
import { useEditor } from '../src/engine/store.ts';
import { upgradePendingAwsIcons } from '../src/assets/icons/awsArtUpgrade.ts';
import { ICON_ALIASES } from '../src/dsl/vocab.ts';
import { TEMPLATES } from '../src/dsl/templates.ts';
import { codeToDoc } from '../src/dsl/index.ts';
import { docToSvg } from '../src/io/exportSvg.ts';
import { DEFAULT_EXPORT } from '../src/engine/types.ts';
import { iconTileIconBox } from '../src/style/iconTileGeometry.ts';
import { iconInkBox } from '../src/style/iconInk.ts';
import { flattenPath } from '../src/engine/pathFlatten.ts';
import { compactPath, inventory, minify } from '../scripts/awsSvgMinify.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const VENDOR = join(ROOT, 'vendor/aws-architecture-icons');
const MANIFEST = JSON.parse(readFileSync(join(VENDOR, 'manifest.json'), 'utf8'));
const BUILDERS = readFileSync(join(ROOT, 'src/ai/builders.ts'), 'utf8');

const builderWords = () => [...new Set([...BUILDERS.matchAll(/c\('[^']*', '[^']*', '([^']*)'/g)].map((m) => m[1]))];
const templateWords = () => [...new Set(TEMPLATES.flatMap((t) => [...t.code.matchAll(/\[icon:\s*([\w-]+)\]/g)].map((m) => m[1])))];
const svgOf = (src) => decodeURIComponent(src.slice(src.indexOf(',') + 1));

// ───────────────────────────────────────── before the lazy chunk arrives

test('the words the app emits resolve to official art with nothing loaded', () => {
  assert.equal(awsArtLoaded(), false, 'this test must run before loadAwsArt()');
  const aws = [...builderWords(), ...templateWords()].filter((w) => /^aws(-|$)/.test(w));
  assert.ok(aws.length >= 20, `expected the builder's and templates' AWS words, found ${aws.length}`);
  for (const w of aws) {
    assert.ok(isOfficialAwsMark(cloudWordOf(w)), `${w} is not on the official AWS artwork`);
    const r = resolveIcon(w);
    assert.ok(r && !r.fallback, `${w} came back as a stand-in`);
    assert.equal(svgOf(r.src), AWS_CORE_ART[awsKeyOfWord(cloudWordOf(w))], `${w}: not the core artwork`);
  }
  // the group icons are core too: a frame badge never waits
  for (const i of AWS_ICONS.filter((x) => x.kind === 'group')) assert.ok(AWS_CORE_ART[i.key], i.key);
});

test('a lazy AWS word is honest before its artwork arrives, and real after', async () => {
  assert.equal(awsArtLoaded(), false);
  // a diagram typed in the second before the chunk lands…
  const early = codeToDoc('title: t\nmode: cloud\nq "Braket" [icon: aws-braket]\nu "User" [icon: aws-user]\n').doc;
  assert.equal(early.nodes.q.image, undefined, 'no stand-in exists for Braket, so no picture yet');
  assert.match(svgOf(early.nodes.u.image.src), /stroke="#0F4C81"|currentColor|#0F4C81/, 'the catalogue user glyph stands in');
  useEditor.getState().loadDoc(early);
  // Braket was a vendor-badge tile before; its icon is in the lazy chunk
  assert.equal(cachedVendorMark('aws-braket'), undefined, 'no stand-in is passed off as the mark');
  assert.ok(pendingAwsWords().has('aws-braket'), 'the word is remembered for the doc upgrader');
  // a word with a catalogue stand-in says it is one, and why
  const before = resolveIcon('aws-user');
  assert.equal(before.fallback, true);
  assert.match(before.note, /still loading/);
  const rev = vendorMarkRevision();
  // the copilot warms its plan's words before applying it: that fetches the chunk
  await warmVendorMarks(['aws-braket']);
  assert.equal(awsArtLoaded(), true);
  assert.notEqual(vendorMarkRevision(), rev, 'memoised resolutions must see the new artwork');
  const r = resolveIcon('aws-braket');
  assert.ok(r && !r.fallback && r.id === 'cloud:aws-braket');
  assert.equal(svgOf(r.src), awsArt('svc/Amazon-Braket'));
  assert.equal(resolveIcon('aws-user').fallback, undefined);
  // …is redrawn with the real icons once it has, in one undo step
  const past = useEditor.getState().past.length;
  assert.equal(upgradePendingAwsIcons(), 2);
  const live = useEditor.getState().doc;
  assert.equal(svgOf(live.nodes.q.image.src), awsArt('svc/Amazon-Braket'));
  assert.equal(svgOf(live.nodes.u.image.src), awsArt('res/User'));
  assert.equal(useEditor.getState().past.length, past + 1);
  assert.equal(upgradePendingAwsIcons(), 0, 'and only once');
});

// ───────────────────────────────────────── the package

test('every service, resource, group and category icon is baked', async () => {
  await loadAwsArt();
  assert.equal(AWS_PACKAGE_VERSION, '07312026');
  assert.deepEqual(AWS_ICON_COUNTS, { service: 302, resource: 466, group: 15, category: 26 });
  assert.equal(AWS_ICONS.length, 809);
  for (const i of AWS_ICONS) assert.ok(awsArt(i.key), `${i.key} has no artwork`);
  // and every vendored file is in the index (two services ship in two
  // category folders each, and AWS Marketplace's dark variant is not taken)
  const files = new Set(MANIFEST.icons.map((m) => m.file));
  assert.equal(files.size, 811);
});

test('the vendored files paint exactly what AWS’s files paint', () => {
  // `inventory` is recorded from the source file by the importer; the copy
  // must have the same drawing elements, colours, fill rules and transforms
  let n = 0;
  for (const m of MANIFEST.icons) {
    const svg = readFileSync(join(VENDOR, m.file), 'utf8');
    assert.deepEqual(inventory(svg), m.source, m.file);
    assert.ok(!/<title>|<\?xml|<!--/.test(svg), `${m.file}: metadata left in`);
    n++;
  }
  assert.equal(n, 811);
});

test('an id survives only where something points at it, and is unique', () => {
  const owners = new Map();
  for (const m of MANIFEST.icons) {
    const svg = readFileSync(join(VENDOR, m.file), 'utf8');
    const ids = [...svg.matchAll(/\sid="([^"]+)"/g)].map((x) => x[1]);
    const refs = new Set([...svg.matchAll(/url\(#([^)]+)\)/g)].map((x) => x[1]));
    for (const id of ids) {
      assert.ok(refs.has(id), `${m.file}: unreferenced id ${id}`);
      assert.ok(!owners.has(id), `${id} is in ${owners.get(id)} and ${m.file}`);
      owners.set(id, m.file);
    }
    for (const r of refs) assert.ok(ids.includes(r), `${m.file}: dangling url(#${r})`);
  }
  assert.equal(owners.size, 16, 'the 16 clip paths the package uses');
});

test('the path re-spelling draws the same points', () => {
  const paths = [
    // AWS Lambda, as exported (absolute, comma pairs, closing L before Z)
    'M22.6794094,52 L13.5740701,52 L23.8376189,30.41 L28.3997494,39.861 L22.6794094,52 Z M24.7269406,27.667 C24.5606285,27.321 24.2120702,27.103 23.8306478,27.103 L23.8276601,27.103 Z',
    // every command, both cases, implicit repeats, and arcs
    'm10 10 5 5 h10 v-4 H40 V2 l-3 4 3 4z M50 50 c1 2 3 4 5 6 s7 8 9 10 q2 2 4 0 t4 0 a5 5 0 0 1 10 0 A3 4 30 1 0 90 90 Z',
    'M0.5,0.5 L0.5,10.5 L10.25,10.5 Z m 3 3 l -1 -1.5 L 3.75 3.25 z',
  ];
  // a closing lineto to the start, then Z, visits the start twice; dropping
  // the lineto visits it once — the same outline, one duplicate point fewer
  const dedupe = (pts) => pts.filter((p, i) => i === 0 || Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y) > 1e-9);
  for (const d of paths) {
    for (const drop of [false, true]) {
      const c = compactPath(d, drop);
      const a = flattenPath(d, 0.05), b = flattenPath(c, 0.05);
      assert.equal(a.length, b.length, `${c}: subpaths`);
      for (let s = 0; s < a.length; s++) {
        const pa = dedupe(a[s].points), pb = dedupe(b[s].points);
        assert.equal(pa.length, pb.length, `${c}: point count`);
        for (let i = 0; i < pb.length; i++) {
          // 3-decimal rounding of the source's 7 moves a point < 0.0008 units
          assert.ok(Math.hypot(pa[i].x - pb[i].x, pa[i].y - pb[i].y) < 0.002, `${c}: point ${i} moved`);
        }
        assert.equal(a[s].closed, b[s].closed);
      }
    }
  }
  assert.ok(compactPath(paths[0], true).length < paths[0].length * 0.6, 'and is shorter');
});

test('minify keeps the root’s own paint and drops what cannot paint', () => {
  const src = '<?xml version="1.0"?><svg width="74" height="74" viewBox="0 0 74 74" fill="none" version="1.1" '
    + 'xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><title>x</title>'
    + '<g id="Layer"><rect id="r" x="1.0000004" y="1" width="72" height="72" stroke="#879196"></rect></g></svg>';
  const out = minify(src, 'k');
  assert.equal(out, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 74 74" fill="none">'
    + '<g><rect x="1" y="1" width="72" height="72" stroke="#879196"/></g></svg>');
});

// ───────────────────────────────────────── resolution

test('the spellings people use land on the official icon', () => {
  for (const [q, word] of [
    ['Amazon S3', 'aws-s3'], ['S3', 'aws-s3'], ['amazon simple storage service', 'aws-s3'],
    ['AWS Lambda', 'aws-lambda'], ['Lambda', 'aws-lambda'],
    ['Elastic Load Balancing', 'aws-elb'], ['ALB', 'aws-alb'], ['aws-alb', 'aws-alb'],
    ['Amazon DynamoDB', 'aws-dynamodb'], ['aws-identity-and-access-management', 'aws-iam'],
    ['Amazon Elastic Kubernetes Service', 'aws-eks'], ['aws-sagemaker', 'aws-sagemaker'],
    ['aws-iot-core', 'aws-iot-core'], ['Amazon Braket', 'aws-braket'], ['bedrock', 'aws-bedrock'],
    ['aws-nlb', 'aws-elastic-load-balancing-network-load-balancer'],
    ['aws-s3-standard', 'aws-simple-storage-service-standard'],
    ['aws-vpc-nat-gateway', 'aws-nat-gateway'], ['aws-region', 'aws-region'],
    ['aws-group-vpc', 'aws-vpc-group'], ['aws-asg', 'aws-auto-scaling-group'],
  ]) {
    assert.equal(cloudWordOf(q), word, q);
    assert.ok(isOfficialAwsMark(word), `${q} → ${word} is not official art`);
    const r = resolveIcon(q.replace(/\s+/g, '-'));
    assert.ok(r && !r.fallback, `${q} did not resolve`);
    assert.equal(svgOf(r.src), awsArt(awsKeyOfWord(word)), `${q}: wrong artwork`);
  }
});

test('the services that were vendor-badge tiles are real now', () => {
  for (const [w, key] of [['aws-sagemaker', 'svc/Amazon-SageMaker-AI'], ['aws-iot-core', 'svc/AWS-IoT-Core'],
    ['aws-braket', 'svc/Amazon-Braket'], ['aws-guardduty', 'svc/Amazon-GuardDuty']]) {
    const e = cloudIcon(w);
    assert.equal(e.svg, awsArt(key), w);
    assert.ok(!e.svg.includes('rx="5"'), `${w} is still a tile`);
  }
});

test('plain words in non-AWS diagrams are not captured by the AWS set', () => {
  // the general resource icons are called User, Users, Server, Database …;
  // the bare words must keep meaning what they meant
  for (const w of ['users', 'user', 'server', 'database', 'search', 'firewall', 'region', 'account',
    'internet', 'client', 'mobile', 'kafka', 'redis', 'postgres', 'docker', 'network', 'api', 'cron']) {
    const r = resolveIcon(w);
    assert.ok(!r || !r.id.startsWith('cloud:aws'), `${w} now draws ${r?.id}`);
  }
  // nor does any word of the DSL vocabulary that is not an AWS word
  for (const k of Object.keys(ICON_ALIASES)) {
    if (/^(aws|amazon)/.test(k)) continue;
    const word = cloudWordOf(k);
    assert.ok(!word || !word.startsWith('aws') || ['shield'].includes(k), `${k} now resolves to ${word}`);
  }
});

test('every AWS spec is browsable once, under its AWS category', () => {
  const aws = CLOUD_ICONS.filter((e) => e.id.startsWith('cloud:aws'));
  assert.equal(aws.length, 809 + 3, 'the 809 official icons plus the three retired services');
  for (const e of aws) assert.match(e.set, /^aws:/, e.id);
  const sets = new Set(aws.map((e) => e.set));
  assert.ok(sets.has('aws:Compute') && sets.has('aws:Groups') && sets.has('aws:Categories'));
  // a word is never shadowed: every spec's own word resolves to itself
  for (const sp of CLOUD_SPECS) assert.equal(cloudWordOf(sp.word), sp.word, sp.word);
});

// ───────────────────────────────────────── on the page

test('a group icon badges a frame', () => {
  const { doc } = codeToDoc(`title: t
mode: cloud
group vpc "VPC" [icon: aws-vpc-group] {
  web "Web" [icon: aws-ec2]
}
group sub "Public subnet" [icon: aws-public-subnet] {
  lb "ALB" [icon: aws-alb]
}
lb > web
`);
  const vpc = doc.nodes.vpc, sub = doc.nodes.sub;
  assert.equal(vpc.kind, 'group');
  assert.equal(svgOf(vpc.image.src), awsArt('grp/Virtual-private-cloud-VPC'));
  assert.equal(svgOf(sub.image.src), awsArt('grp/Public-subnet'));
  const svg = docToSvg({ ...doc, exportOptions: { ...DEFAULT_EXPORT, includeHeader: false, includeFooter: false } });
  assert.ok(svg.includes(vpc.image.src) && svg.includes(sub.image.src), 'the badges are exported');
});

test('official AWS tiles export on exactly the box the canvas draws', () => {
  const { doc } = codeToDoc(`title: t
mode: cloud
a "S3" [icon: aws-s3]
b "Braket" [icon: aws-braket]
c "NAT" [icon: aws-nat-gateway]
d "Bucket" [icon: aws-s3-bucket]
a > b
c > d
`);
  const svg = docToSvg({ ...doc, exportOptions: { ...DEFAULT_EXPORT, includeHeader: false, includeFooter: false } });
  const num1 = (v) => v.toFixed(1).replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1');
  for (const n of Object.values(doc.nodes)) {
    assert.equal(n.kind, 'cloudTile', n.id);
    const box = iconTileIconBox({ x: n.x, y: n.y, w: n.w, h: n.h });
    assert.ok(svg.includes(`<image href="${n.image.src}" x="${num1(box.x)}" y="${num1(box.y)}" `
      + `width="${num1(box.w)}" height="${num1(box.h)}" preserveAspectRatio="xMidYMid meet"/>`), n.id);
  }
});

test('the ink-box reader: what it reads, and what it leaves to the square', () => {
  // `style/iconInk.ts` bails on a transform or a clipPath. Measured on this
  // package: 119 icons wrap their glyph in `<g transform="translate(…)">` (93
  // services, 25 categories, 1 resource) and 15 services clip. For a service
  // that costs nothing — its ink *is* the full coloured square, which is the
  // fallback — and every service it can read proves it.
  const count = { ok: 0, transform: 0, clip: 0 };
  for (const i of AWS_ICONS) {
    const svg = awsArt(i.key);
    const box = iconInkBox('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg));
    if (box) {
      count.ok++;
      if (i.kind === 'service' || i.kind === 'group') {
        assert.ok(box.x < 0.01 && box.y < 0.01 && box.w > 0.99 && box.h > 0.99, `${i.key}: ink is not the square`);
      }
    } else if (/\stransform=/.test(svg)) count.transform++;
    else if (/<clipPath/.test(svg)) count.clip++;
    else assert.fail(`${i.key}: unreadable for no known reason`);
  }
  assert.deepEqual(count, { ok: 675, transform: 119, clip: 15 });
});
