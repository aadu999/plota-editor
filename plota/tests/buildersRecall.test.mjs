/**
 * Service recall for the deterministic cloud builder.
 *
 * ## The report
 *
 * > "AWS architecture for a web app with data base and notification services
 * >  also it must show api gateway and others too"
 *
 * produced four boxes — Web browser, CloudFront, API Gateway, S3 static site —
 * and silently dropped **database** and **notification services**, the two
 * things the sentence names outright.
 *
 * ## The measurement
 *
 * Twelve realistic prompts, each annotated with the services it *names*. A
 * service counts as drawn when the sketch contains a component with one of the
 * ids listed for it (several ids because a vendor may answer one intent with
 * one product — GCP's BigQuery is both the analytics engine and the
 * warehouse — and because "compute" is honestly satisfied by a function, a
 * container service, a VM or a cluster).
 *
 * Measured against the component lists the *old* rule table produced for these
 * same twelve prompts (recorded verbatim in `LEGACY_OUTPUT` below, so the
 * before-number is a measurement and not a memory):
 *
 *     before   40 / 52   76.9 %      the reported prompt: 1 / 3
 *     after    52 / 52  100.0 %      the reported prompt: 3 / 3
 *
 * The three defects that caused the misses are documented on `SERVICE_INTENTS`
 * in `src/ai/builders.ts`.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { cloudSketch, namedServices, SERVICE_INTENTS } from '../src/ai/builders.ts';
import { codeToDoc } from '../src/dsl/index.ts';

/** The prompt in the bug report, verbatim. */
export const REPORTED =
  'AWS architecture for a web app with data base and notification services ' +
  'also it must show api gateway and others too';

/** `want` names each service the prompt mentions; the array is "any of these ids". */
const CORPUS = [
  {
    prompt: REPORTED,
    want: { database: ['db', 'nosql'], notify: ['notify'], api: ['api'] },
  },
  {
    prompt: 'Azure architecture: web front end, SQL database, service bus queue and redis cache',
    want: { statics: ['statics', 'bucket'], database: ['db'], queue: ['queue'], cache: ['cache'] },
  },
  {
    prompt: 'GCP serverless API with Firestore, Pub/Sub notifications and Cloud Storage for uploads',
    want: { api: ['api'], nosql: ['nosql'], queue: ['queue'], storage: ['bucket'] },
  },
  {
    prompt: 'draw an AWS three tier architecture with a load balancer, EC2 compute, RDS postgres and CloudWatch monitoring',
    want: { lb: ['lb'], compute: ['vm', 'fn', 'svc', 'k8s'], database: ['db'], monitoring: ['obs'] },
  },
  {
    prompt: 'Cloud architecture for a mobile app: cognito auth, lambda backend, dynamodb, SNS push notifications and S3 media storage',
    want: { auth: ['auth'], compute: ['fn'], nosql: ['nosql'], notify: ['notify'], storage: ['bucket'] },
  },
  {
    prompt: 'Show me an AWS data platform: kinesis analytics, redshift data warehouse, glue and quicksight',
    want: { analytics: ['analytics', 'warehouse'], warehouse: ['warehouse'] },
  },
  {
    prompt: 'e-commerce platform on AWS with CDN, api gateway, ECS containers, aurora database, elasticache and SQS order queue',
    want: {
      cdn: ['cdn'], api: ['api'], compute: ['svc', 'k8s', 'vm'],
      database: ['db'], cache: ['cache'], queue: ['queue'],
    },
  },
  {
    prompt: 'Azure microservices with AKS, cosmos db, event hub, key vault secrets and azure monitor',
    want: { kubernetes: ['k8s'], nosql: ['nosql'], queue: ['queue'], secrets: ['secrets'], monitoring: ['obs'] },
  },
  {
    prompt: 'a SaaS backend with identity provider, postgres database, email notifications, background workers and a search index',
    want: { auth: ['auth'], database: ['db'], notify: ['notify'], worker: ['worker'], search: ['search'] },
  },
  {
    prompt: 'AWS static website with CloudFront, S3, Route 53 DNS and a WAF',
    want: { cdn: ['cdn'], storage: ['bucket', 'statics'], dns: ['dns'], firewall: ['waf'] },
  },
  {
    prompt: 'GCP web application: Cloud Run services, Cloud SQL, memorystore cache, Cloud Load Balancing and BigQuery analytics',
    want: {
      compute: ['svc', 'vm', 'k8s'], database: ['db'], cache: ['cache'],
      lb: ['lb'], analytics: ['analytics', 'warehouse'],
    },
  },
  {
    prompt: 'event driven architecture with kafka streaming, lambda consumers, dynamo db, notification service and cloudwatch logs',
    want: { queue: ['queue'], compute: ['fn'], nosql: ['nosql'], notify: ['notify'], monitoring: ['obs'] },
  },
];

/**
 * What the rule table produced for these twelve prompts BEFORE the rewrite,
 * captured by running the old `cloudSketch` over the corpus. Kept as data so
 * the "before" figure in the header stays a measurement anyone can re-derive,
 * and so a regression back towards it is visible rather than argued about.
 */
const LEGACY_OUTPUT = [
  ['browser', 'cdn', 'api', 'statics'],
  ['browser', 'cdn', 'svc', 'statics', 'queue', 'db', 'cache'],
  ['browser', 'api', 'fn', 'nosql', 'queue', 'bucket'],
  ['browser', 'lb', 'api', 'db', 'obs'],
  ['mobile', 'api', 'fn', 'auth', 'nosql', 'bucket'],
  ['browser', 'api'],
  ['browser', 'cdn', 'api', 'queue', 'db', 'cache'],
  ['browser', 'svc', 'k8s', 'queue', 'db', 'nosql', 'obs', 'secrets'],
  ['browser', 'auth', 'api', 'db'],
  ['browser', 'cdn', 'dns', 'waf', 'api', 'statics', 'bucket'],
  ['browser', 'cdn', 'lb', 'svc', 'statics', 'db', 'cache'],
  ['browser', 'api', 'fn', 'svc', 'nosql', 'queue', 'db', 'obs'],
];

/** The component ids a sketch declared, read straight out of its DSL. */
const idsOf = (dsl) => new Set([...dsl.matchAll(/^ {2}([A-Za-z_0-9]+) "/gm)].map((m) => m[1]));

/** hits / total over one set of per-prompt id sets. */
function score(sets) {
  let hits = 0;
  let total = 0;
  const misses = [];
  CORPUS.forEach((row, i) => {
    for (const [service, ids] of Object.entries(row.want)) {
      total++;
      if (ids.some((id) => sets[i].has(id))) hits++;
      else misses.push(`#${i + 1} ${service} (wanted one of ${ids.join('/')})`);
    }
  });
  return { hits, total, misses };
}

// ───────────────────────────────────────────── the number
test('the old rule table really did drop named services — this is the before-figure', () => {
  const before = score(LEGACY_OUTPUT.map((ids) => new Set(ids)));
  assert.equal(before.total, 52, 'the corpus names 52 services');
  assert.equal(before.hits, 40, `recorded before-recall changed: ${before.hits}/52`);
  // the reported prompt specifically: only the API gateway survived
  assert.ok(before.misses.some((m) => m.startsWith('#1 database')));
  assert.ok(before.misses.some((m) => m.startsWith('#1 notify')));
});

test('every service a prompt names is drawn', () => {
  const after = score(CORPUS.map((row) => idsOf(cloudSketch(row.prompt).dsl)));
  assert.deepEqual(after.misses, [], `${after.hits}/${after.total} services drawn`);
  assert.equal(after.hits, 52);
});

test('the reported prompt draws the database and the notification service', () => {
  const sketch = cloudSketch(REPORTED);
  const ids = idsOf(sketch.dsl);
  assert.ok(ids.has('db'), 'the "data base" the user asked for, spelled as two words');
  assert.ok(ids.has('notify'), 'the "notification services" the user asked for');
  assert.ok(ids.has('api'), 'the api gateway');
  assert.ok(sketch.components >= 6, `"and others too": ${sketch.components} components`);
  // and it says what it read, so the user can see nothing was dropped
  assert.ok(sketch.notes.some((n) => /Named in the prompt and drawn:.*notify/.test(n)),
    sketch.notes.join(' | '));
  assert.deepEqual(
    ['api', 'notify', 'database'].filter((i) => !sketch.intents.includes(i)), [],
    `intents reported: ${sketch.intents.join(', ')}`,
  );
});

// ───────────────────────────────────────────── the pieces that caused the misses
test('the three defects that caused the old misses are each fixed', () => {
  // 1. whole intents were missing
  for (const [prompt, id] of [
    ['a service that sends notifications', 'notify'],
    ['with a search index', 'search'],
    ['with analytics on top', 'analytics'],
    ['plus a data warehouse', 'warehouse'],
    ['running on EC2 compute', 'vm'],
  ]) {
    assert.ok(idsOf(cloudSketch(`AWS architecture ${prompt}`).dsl).has(id),
      `"${prompt}" still produces no ${id}`);
  }
  // 2. the patterns were not plural-tolerant: `\bworker\b` misses "workers"
  for (const word of ['workers', 'queues', 'databases', 'notifications', 'containers', 'caches']) {
    const named = namedServices(`AWS architecture with ${word}`).map((s) => s.intent);
    assert.ok(named.length > 0, `"${word}" matched no intent at all`);
  }
  assert.ok(idsOf(cloudSketch('AWS app with background workers').dsl).has('worker'));
  // 3. multi-word spellings
  for (const spelling of ['data base', 'database', 'db', 'postgres', 'my sql']) {
    assert.ok(idsOf(cloudSketch(`AWS app with a ${spelling}`).dsl).has('db'), spelling);
  }
});

test('every intent in the table can actually be satisfied', () => {
  // a table entry whose `must` ids the catalogue never produces is a silent
  // promise the builder cannot keep, on any vendor
  for (const intent of SERVICE_INTENTS) {
    const sample = intent.add('aws');
    assert.ok(sample.length > 0, `${intent.intent} adds nothing`);
    assert.ok(sample.some((c) => intent.must.includes(c.id)),
      `${intent.intent} promises ${intent.must.join('/')} but adds ${sample.map((c) => c.id).join('/')}`);
  }
});

// ───────────────────────────────────────────── nothing regressed
test('every corpus sketch still compiles to a fully wired diagram', () => {
  for (const { prompt } of CORPUS) {
    const built = codeToDoc(cloudSketch(prompt).dsl, { icons: true }).doc;
    const wired = new Set();
    for (const e of Object.values(built.edges)) { wired.add(e.from.node); wired.add(e.to.node); }
    for (const n of Object.values(built.nodes)) {
      if (n.kind === 'group') continue;
      assert.ok(wired.has(n.id), `"${n.text}" is orphaned in: ${prompt}`);
      assert.ok(n.image?.src, `"${n.text}" lost its icon in: ${prompt}`);
    }
    assert.ok(Object.values(built.nodes).some((n) => n.kind === 'group'), `no tiers for: ${prompt}`);
  }
});
