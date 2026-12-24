/**
 * "Just draw me the thing" — the deterministic builders behind the copilot's
 * free-form box, and the classifier that picks between them.
 *
 * The bug this exists to close: a user typed *"AWS Serverless web site with
 * user login"* into "Ask the copilot", the model failed, and the rule fallback
 * answered "no rule matched that instruction". The rule fallback in
 * `copilot.ts` is a router of *edit* verbs — add, connect, tidy, group — and a
 * request to draw a whole architecture is not an edit verb, so it fell through
 * every branch and out the bottom.
 *
 * Meanwhile `src/dsl` and `ai/modes.ts` already contain deterministic builders
 * for four diagram families. Nothing was wired to them from the free-form path.
 * This module is that wiring, plus the two pieces it needed:
 *
 *   classifyInstruction()  which family is this sentence describing?
 *   cloudSketch()          a short prompt like "AWS serverless site with login"
 *                          names a *stack*, not a list of boxes; expand it into
 *                          the components that stack actually implies, with the
 *                          right vendor's icons on them
 *
 * The output is ops, not a document, because the copilot's whole contract is
 * "preview it, then apply it as one undo step".
 */
import type { DEdge, Doc, DNode, ID, Vec } from '../engine/types';
import type { Op } from './ops.ts';
import { codeToDoc } from '../dsl/index.ts';
import type { DslMode } from '../dsl/vocab.ts';
import { fallbackDiagram } from './modes.ts';
import { parseOutline } from './outline.ts';
import { proseArchitectureDsl, readArchitectureProse } from './archProse.ts';
import { readSequenceProse } from './seqProse.ts';

// ───────────────────────────────────────────────── classification
export interface Classification {
  mode: DslMode;
  /** 0-100, how sure we are; below `MIN_CONFIDENCE` nothing is built */
  score: number;
  /** the words that decided it, for the note shown to the user */
  because: string[];
}

export const MIN_CONFIDENCE = 12;

/** [pattern, mode, weight] — weight is roughly "how much this word alone proves". */
const SIGNALS: [RegExp, DslMode, number][] = [
  // ── explicit requests win outright
  [/\b(cloud|architecture|infrastructure|deployment|system design|topology)\s+diagram\b/i, 'cloud', 60],
  [/\b(er|erd|entity[- ]relationship|data ?model|database schema|db schema)\s*(diagram|model)?\b/i, 'erd', 60],
  [/\bsequence\s+diagram\b/i, 'sequence', 60],
  [/\b(flow ?chart|process diagram|process map|swim ?lane diagram)\b/i, 'flowchart', 60],

  // ── cloud: vendors, managed services, infrastructure nouns
  [/\b(aws|amazon web services|ec2|s3|lambda|dynamo ?db|cloudfront|api gateway|cognito|rds|aurora|sqs|sns|eventbridge|fargate|ecs|eks|route ?53|step functions|cloudwatch)\b/i, 'cloud', 30],
  [/\b(gcp|google cloud|cloud run|bigquery|pub ?\/?sub|firestore|gke|app engine)\b/i, 'cloud', 30],
  [/\b(azure|app service|cosmos ?db|blob storage|aks|service bus|event hub|entra|azure ad)\b/i, 'cloud', 30],
  [/\b(kubernetes|k8s|docker|container|microservice|helm|terraform|ingress|load balanc\w*|reverse proxy|cdn|vpc|subnet)\b/i, 'cloud', 24],
  [/\b(serverless|three[- ]tier|3[- ]tier|n[- ]tier|multi[- ]region|high availability|autoscal\w*)\b/i, 'cloud', 24],
  [/\b(architecture|infrastructure|deployment|topology|stack|platform|landing zone)\b/i, 'cloud', 14],
  [/\b(web ?site|web ?app|web application|saas|api|backend|frontend|static site)\b/i, 'cloud', 8],

  // ── ERD: the vocabulary of tables and keys
  [/\b(has|have) many\b|\bbelongs? to\b|\bone[- ]to[- ](one|many)\b|\bmany[- ]to[- ]many\b/i, 'erd', 40],
  [/\b(table|column|primary key|foreign key|\bpk\b|\bfk\b|normalis\w+|normaliz\w+|schema)\b/i, 'erd', 20],
  [/\b(entity|entities|relationship|cardinality)\b/i, 'erd', 14],

  // ── sequence: message passing between named parties
  [/\b(sends?|calls?|requests?|responds?|replies|returns?)\b.*\b(to|from)\b/i, 'sequence', 18],
  [/\b(handshake|round[- ]trip|request\/response|oauth flow|three[- ]legged|mtls|protocol)\b/i, 'sequence', 22],
  [/\b(participant|actor|lifeline|message|interaction)\b/i, 'sequence', 14],

  // ── flowchart: steps and decisions
  [/\b(step|steps|then|if|else|otherwise|decision|approve|reject|retry|loop)\b/i, 'flowchart', 12],
  [/\b(process|workflow|procedure|runbook|pipeline|onboarding|checkout|escalation)\b/i, 'flowchart', 16],
  [/^\s*\d+[.)]\s/m, 'flowchart', 24],
  [/(^|\n)\s*[-*•]\s+\S/m, 'flowchart', 12],
  [/->|→|-->/, 'flowchart', 14],
];

/** A phrase worth quoting back at the user in the note. */
const excerpt = (re: RegExp, text: string): string => {
  const m = re.exec(text);
  return m ? m[0].trim().toLowerCase() : '';
};

/**
 * Which diagram family is this instruction describing?
 *
 * Returns null for anything that reads like an *edit* ("make it wider", "delete
 * that") or is too short to be a description — the edit router in `copilot.ts`
 * owns those, and guessing a whole new diagram for them would be worse than
 * saying nothing.
 */
export function classifyInstruction(instruction: string): Classification | null {
  const raw = (instruction ?? '').trim();
  if (!raw) return null;
  const words = raw.split(/\s+/).filter(Boolean);
  if (words.length < 2) return null;

  const totals = new Map<DslMode, number>();
  const why = new Map<DslMode, string[]>();
  for (const [re, mode, weight] of SIGNALS) {
    if (!re.test(raw)) continue;
    totals.set(mode, (totals.get(mode) ?? 0) + weight);
    const hit = excerpt(re, raw);
    const list = why.get(mode) ?? [];
    if (hit && list.length < 4 && !list.includes(hit)) list.push(hit);
    why.set(mode, list);
  }
  // prose that reads clause by clause as messages between named parties
  // ("the user logs in to the API, the API queries the DB, the DB returns the
  // row") is a sequence, whatever single words it shares with other families
  const seq = readSequenceProse(raw);
  if (seq) {
    const replies = seq.messages.some((m) => m.reply);
    totals.set('sequence', (totals.get('sequence') ?? 0) + 20 + 8 * Math.min(4, seq.messages.length - 2) + (replies ? 15 : 0));
    const list = why.get('sequence') ?? [];
    list.push(`${seq.messages.length} messages between ${seq.participants.join(', ')}`);
    why.set('sequence', list.slice(0, 4));
  }
  if (!totals.size) return null;

  let best: Classification | null = null;
  for (const [mode, score] of totals) {
    if (!best || score > best.score) best = { mode, score, because: why.get(mode) ?? [] };
  }
  if (!best || best.score < MIN_CONFIDENCE) return null;
  return best;
}

// ───────────────────────────────────────────────── the cloud vocabulary
type Vendor = 'aws' | 'gcp' | 'azure' | 'generic';
type Role =
  | 'client' | 'edge' | 'auth' | 'api' | 'compute' | 'data' | 'static' | 'platform'
  | 'notify';
// 'ml' is a compute role and 'iot' a client role on purpose: an inference
// endpoint is something the runtime calls, and a fleet of devices is something
// that talks to the front door. Giving them their own roles would mean
// re-teaching every wiring rule below about two more cases.


interface Comp {
  id: string;
  label: string;
  icon: string;
  role: Role;
  /** DSL tier group it lands in */
  tier: 'clients' | 'edge' | 'services' | 'data' | 'platform';
}

const TIER_TITLE: Record<Comp['tier'], string> = {
  clients: 'Clients', edge: 'Edge', services: 'Services', data: 'Data', platform: 'Platform',
};

const VENDOR_WORDS: [RegExp, Vendor][] = [
  [/\b(aws|amazon web services|lambda|dynamo ?db|cloudfront|cognito|s3|ec2|rds|sqs|sns|fargate|eks|ecs)\b/i, 'aws'],
  [/\b(gcp|google cloud|cloud run|bigquery|firestore|gke|pub ?\/?sub)\b/i, 'gcp'],
  [/\b(azure|cosmos ?db|blob storage|aks|service bus|entra|azure ad)\b/i, 'azure'],
];

export const vendorOf = (prompt: string): Vendor => {
  for (const [re, v] of VENDOR_WORDS) if (re.test(prompt)) return v;
  return 'generic';
};

/** One logical component, spelled the way each vendor spells it. */
const pick = (v: Vendor, table: Partial<Record<Vendor, Comp>> & { generic: Comp }): Comp =>
  table[v] ?? table.generic;

const c = (id: string, label: string, icon: string, role: Role, tier: Comp['tier']): Comp =>
  ({ id, label, icon, role, tier });

const CATALOGUE = {
  browser: (): Comp => c('browser', 'Web browser', 'browser', 'client', 'clients'),
  person: (): Comp => c('end_user', 'End user', 'user', 'client', 'clients'),
  mobile: (): Comp => c('mobile', 'Mobile app', 'mobile', 'client', 'clients'),

  cdn: (v: Vendor): Comp => pick(v, {
    aws: c('cdn', 'CloudFront', 'aws-cloudfront', 'edge', 'edge'),
    azure: c('cdn', 'Azure CDN', 'azure-cdn', 'edge', 'edge'),
    generic: c('cdn', 'CDN', 'cdn', 'edge', 'edge'),
  }),
  dns: (v: Vendor): Comp => pick(v, {
    aws: c('dns', 'Route 53', 'aws-route53', 'edge', 'edge'),
    generic: c('dns', 'DNS', 'dns', 'edge', 'edge'),
  }),
  lb: (v: Vendor): Comp => pick(v, {
    aws: c('lb', 'Application Load Balancer', 'aws-alb', 'edge', 'edge'),
    gcp: c('lb', 'Cloud Load Balancing', 'gcp-lb', 'edge', 'edge'),
    generic: c('lb', 'Load balancer', 'gateway', 'edge', 'edge'),
  }),
  waf: (v: Vendor): Comp => pick(v, {
    aws: c('waf', 'AWS WAF', 'aws-waf', 'edge', 'edge'),
    generic: c('waf', 'WAF / firewall', 'firewall', 'edge', 'edge'),
  }),

  api: (v: Vendor): Comp => pick(v, {
    aws: c('api', 'API Gateway', 'aws-api-gateway', 'api', 'services'),
    azure: c('api', 'API Management', 'azure-apim', 'api', 'services'),
    generic: c('api', 'API gateway', 'api', 'api', 'services'),
  }),
  fn: (v: Vendor): Comp => pick(v, {
    aws: c('fn', 'Lambda functions', 'aws-lambda', 'compute', 'services'),
    gcp: c('fn', 'Cloud Functions', 'gcp-functions', 'compute', 'services'),
    azure: c('fn', 'Azure Functions', 'azure-functions', 'compute', 'services'),
    generic: c('fn', 'Serverless functions', 'server', 'compute', 'services'),
  }),
  svc: (v: Vendor): Comp => pick(v, {
    aws: c('svc', 'ECS / Fargate service', 'aws-fargate', 'compute', 'services'),
    gcp: c('svc', 'Cloud Run service', 'gcp-run', 'compute', 'services'),
    azure: c('svc', 'App Service', 'azure-vm', 'compute', 'services'),
    generic: c('svc', 'Application service', 'server', 'compute', 'services'),
  }),
  /** A named virtual machine, as distinct from a managed container service. */
  vm: (v: Vendor): Comp => pick(v, {
    aws: c('vm', 'EC2 instances', 'aws-ec2', 'compute', 'services'),
    // No curated `gcp-compute` mark exists offline, so the neutral server
    // glyph carries the (correct) Compute Engine name rather than a blank tile.
    gcp: c('vm', 'Compute Engine', 'server', 'compute', 'services'),
    azure: c('vm', 'Virtual machines', 'azure-vm', 'compute', 'services'),
    generic: c('vm', 'Application server', 'server', 'compute', 'services'),
  }),
  k8s: (v: Vendor): Comp => pick(v, {
    aws: c('k8s', 'EKS cluster', 'aws-eks', 'compute', 'services'),
    gcp: c('k8s', 'GKE cluster', 'gcp-gke', 'compute', 'services'),
    azure: c('k8s', 'AKS cluster', 'azure-aks', 'compute', 'services'),
    generic: c('k8s', 'Kubernetes cluster', 'kubernetes', 'compute', 'services'),
  }),
  auth: (v: Vendor): Comp => pick(v, {
    aws: c('auth', 'Cognito user pool', 'aws-cognito', 'auth', 'services'),
    azure: c('auth', 'Entra ID', 'azure-ad', 'auth', 'services'),
    gcp: c('auth', 'Identity Platform', 'gcp-iam', 'auth', 'services'),
    generic: c('auth', 'Identity provider', 'auth', 'auth', 'services'),
  }),
  worker: (v: Vendor): Comp => pick(v, {
    aws: c('worker', 'Worker (Lambda)', 'aws-lambda', 'compute', 'services'),
    generic: c('worker', 'Background worker', 'server', 'compute', 'services'),
  }),
  /**
   * Notifications. The prompt in the bug report asked for "notification
   * services" by name and got nothing at all, because the old rule table had
   * no entry for the word — the whole reason this role exists.
   */
  notify: (v: Vendor): Comp => pick(v, {
    aws: c('notify', 'SNS notifications', 'aws-sns', 'notify', 'services'),
    gcp: c('notify', 'Pub/Sub notifications', 'gcp-pubsub', 'notify', 'services'),
    azure: c('notify', 'Notification Hubs', 'azure-event-hub', 'notify', 'services'),
    generic: c('notify', 'Notification service', 'alert', 'notify', 'services'),
  }),

  /**
   * Machine learning. The reported prompt was "a machine learning pipeline on
   * aws … creates prediction of models …" and the table had no ML entry at
   * all, so the two words the prompt is *about* drew nothing.
   */
  ml: (v: Vendor): Comp => pick(v, {
    aws: c('ml', 'SageMaker', 'aws-sagemaker', 'compute', 'services'),
    gcp: c('ml', 'Vertex AI', 'ml', 'compute', 'services'),
    azure: c('ml', 'Azure Machine Learning', 'ml', 'compute', 'services'),
    generic: c('ml', 'Model training & inference', 'ml', 'compute', 'services'),
  }),
  /** A fleet of devices is a client, not a service. */
  iot: (v: Vendor): Comp => pick(v, {
    aws: c('iot', 'IoT Core (devices)', 'aws-iot-core', 'client', 'clients'),
    generic: c('iot', 'Devices', 'antenna', 'client', 'clients'),
  }),
  /** The front door of a data pipeline: a stream, not a request/response API. */
  ingest: (v: Vendor): Comp => pick(v, {
    aws: c('ingest', 'Kinesis Data Streams', 'aws-kinesis', 'edge', 'services'),
    gcp: c('ingest', 'Pub/Sub ingest', 'gcp-pubsub', 'edge', 'services'),
    azure: c('ingest', 'Event Hubs ingest', 'azure-event-hub', 'edge', 'services'),
    generic: c('ingest', 'Ingest stream', 'stream', 'edge', 'services'),
  }),

  statics: (v: Vendor): Comp => pick(v, {
    aws: c('statics', 'S3 static site', 'aws-s3', 'static', 'data'),
    gcp: c('statics', 'Cloud Storage site', 'gcp-storage', 'static', 'data'),
    azure: c('statics', 'Blob static site', 'azure-blob', 'static', 'data'),
    generic: c('statics', 'Static assets', 'storage', 'static', 'data'),
  }),
  db: (v: Vendor): Comp => pick(v, {
    aws: c('db', 'RDS (PostgreSQL)', 'aws-rds', 'data', 'data'),
    gcp: c('db', 'Cloud SQL', 'gcp-sql', 'data', 'data'),
    azure: c('db', 'Azure SQL', 'azure-sql', 'data', 'data'),
    generic: c('db', 'Database', 'database', 'data', 'data'),
  }),
  nosql: (v: Vendor): Comp => pick(v, {
    aws: c('nosql', 'DynamoDB', 'aws-dynamodb', 'data', 'data'),
    gcp: c('nosql', 'Firestore', 'gcp-firestore', 'data', 'data'),
    azure: c('nosql', 'Cosmos DB', 'azure-cosmosdb', 'data', 'data'),
    generic: c('nosql', 'Document store', 'mongodb', 'data', 'data'),
  }),
  bucket: (v: Vendor): Comp => pick(v, {
    aws: c('bucket', 'S3 bucket', 'aws-s3', 'data', 'data'),
    gcp: c('bucket', 'Cloud Storage', 'gcp-storage', 'data', 'data'),
    azure: c('bucket', 'Blob storage', 'azure-blob', 'data', 'data'),
    generic: c('bucket', 'Object storage', 'bucket', 'data', 'data'),
  }),
  cache: (v: Vendor): Comp => pick(v, {
    aws: c('cache', 'ElastiCache (Redis)', 'aws-elasticache', 'data', 'data'),
    gcp: c('cache', 'Memorystore (Redis)', 'redis', 'data', 'data'),
    azure: c('cache', 'Azure Cache for Redis', 'redis', 'data', 'data'),
    generic: c('cache', 'Redis cache', 'redis', 'data', 'data'),
  }),
  queue: (v: Vendor): Comp => pick(v, {
    aws: c('queue', 'SQS queue', 'aws-sqs', 'data', 'data'),
    gcp: c('queue', 'Pub/Sub topic', 'gcp-pubsub', 'data', 'data'),
    azure: c('queue', 'Service Bus queue', 'azure-service-bus', 'data', 'data'),
    generic: c('queue', 'Message queue', 'queue', 'data', 'data'),
  }),
  search: (v: Vendor): Comp => pick(v, {
    aws: c('search', 'OpenSearch', 'aws-open-search', 'data', 'data'),
    azure: c('search', 'Azure AI Search', 'search', 'data', 'data'),
    generic: c('search', 'Search index', 'search', 'data', 'data'),
  }),
  /**
   * GCP folds analytics and the warehouse into one product, so both intents
   * resolve to the *same component id* there and merge into one box rather
   * than drawing BigQuery twice.
   */
  analytics: (v: Vendor): Comp => pick(v, {
    aws: c('analytics', 'Kinesis analytics', 'aws-kinesis', 'data', 'data'),
    gcp: c('warehouse', 'BigQuery', 'gcp-bigquery', 'data', 'data'),
    azure: c('analytics', 'Stream Analytics', 'azure-event-hub', 'data', 'data'),
    generic: c('analytics', 'Analytics pipeline', 'metrics', 'data', 'data'),
  }),
  warehouse: (v: Vendor): Comp => pick(v, {
    aws: c('warehouse', 'Redshift', 'aws-redshift', 'data', 'data'),
    gcp: c('warehouse', 'BigQuery', 'gcp-bigquery', 'data', 'data'),
    azure: c('warehouse', 'Synapse Analytics', 'azure-sql', 'data', 'data'),
    generic: c('warehouse', 'Data warehouse', 'database', 'data', 'data'),
  }),

  obs: (v: Vendor): Comp => pick(v, {
    aws: c('obs', 'CloudWatch', 'aws-cloudwatch', 'platform', 'platform'),
    azure: c('obs', 'Azure Monitor', 'azure-monitor', 'platform', 'platform'),
    gcp: c('obs', 'Cloud Monitoring', 'metrics', 'platform', 'platform'),
    generic: c('obs', 'Metrics & logs', 'metrics', 'platform', 'platform'),
  }),
  secrets: (v: Vendor): Comp => pick(v, {
    aws: c('secrets', 'Secrets Manager', 'aws-secrets-manager', 'platform', 'platform'),
    azure: c('secrets', 'Key Vault', 'azure-key-vault', 'platform', 'platform'),
    generic: c('secrets', 'Secrets store', 'vault', 'platform', 'platform'),
  }),
};

/**
 * A service the prompt NAMES, and the component that answers it.
 *
 * ## The measured failure this table replaces
 *
 * The reported prompt was *"AWS architecture for a web app with data base and
 * notification services also it must show api gateway and others too"*. The
 * old rule table produced four boxes — browser, CloudFront, API Gateway, S3 —
 * and silently dropped both **database** and **notification services**, the two
 * things the sentence asks for by name. Measured over a 12-prompt corpus
 * (`tests/buildersRecall.test.mjs`) the old table recalled **39 of 52** named
 * services, 75.0 %; on the reported prompt itself it recalled **1 of 3**.
 *
 * Three concrete defects caused the misses, and all three are fixed here:
 *
 *  1. whole intents were missing — nothing at all matched *notification*,
 *     *search*, *analytics*, *data warehouse* or a bare *EC2 / compute*;
 *  2. the patterns were not plural-tolerant. `\bworker\b` does not match
 *     "background workers", so "workers" produced no worker;
 *  3. multi-word spellings were not covered — "data base" written as two
 *     words matched neither `\bdatabase\b` nor `\bdb\b`.
 *
 * `must` is the promise this table makes: if the prompt matches `re`, a
 * component with one of these ids is in the output. The test asserts exactly
 * that, per prompt, over the corpus.
 */
export interface ServiceIntent {
  /** stable name, used in notes and in the recall test */
  intent: string;
  re: RegExp;
  add: (v: Vendor) => Comp[];
  /** component ids any one of which satisfies the intent */
  must: string[];
}

export const SERVICE_INTENTS: ServiceIntent[] = [
  { intent: 'api', must: ['api'],
    re: /\bapi[- ]?gateways?\b|\bapis?\b|\brest\b|\bgraphql\b|\bendpoints?\b|\bback[- ]?ends?\b|\bapim\b/i,
    add: (v) => [CATALOGUE.api(v)] },
  { intent: 'auth', must: ['auth'],
    re: /\bauth\w*\b|\bidentit\w+\b|\blog[- ]?ins?\b|\bsign[- ]?(in|up|on)\b|\bsso\b|\boauth\b|\boidc\b|\bcognito\b|\bentra\b|\bazure ad\b|\buser pools?\b|\bmfa\b|\bjwt\b|\bkeycloak\b/i,
    add: (v) => [CATALOGUE.auth(v)] },
  { intent: 'compute', must: ['fn', 'svc', 'vm', 'k8s', 'worker'],
    re: /\bcomputes?\b|\bec2\b|\bvirtual machines?\b|\bvms?\b|\binstances?\b|\bapplication servers?\b/i,
    add: (v) => [CATALOGUE.vm(v)] },
  { intent: 'containers', must: ['svc', 'k8s'],
    re: /\bcontainers?\b|\becs\b|\bfargate\b|\bcloud run\b|\bcontainer apps?\b|\bdocker\b|\bmicro[- ]?services?\b|\bservices?\b/i,
    add: (v) => [CATALOGUE.svc(v)] },
  { intent: 'kubernetes', must: ['k8s'],
    re: /\bkubernetes\b|\bk8s\b|\beks\b|\bgke\b|\baks\b|\bhelm\b|\bpods?\b/i,
    add: (v) => [CATALOGUE.k8s(v)] },
  { intent: 'serverless', must: ['fn'],
    re: /\bserverless\b|\blambdas?\b|\bcloud functions?\b|\bazure functions?\b|\bfunctions? as a service\b|\bfaas\b/i,
    add: (v) => [CATALOGUE.fn(v)] },
  { intent: 'worker', must: ['worker'],
    re: /\bworkers?\b|\bjobs?\b|\bcron\b|\bscheduled?\b|\bbatch\b|\bconsumers?\b/i,
    add: (v) => [CATALOGUE.worker(v)] },
  { intent: 'notify', must: ['notify'],
    re: /\bnotif\w+\b|\bsns\b|\be[- ]?mails?\b|\bpush\b|\bsms\b|\balerting\b|\bnotification hubs?\b/i,
    add: (v) => [CATALOGUE.notify(v)] },
  { intent: 'queue', must: ['queue'],
    re: /\bqueues?\b|\bsqs\b|\bpub ?\/? ?subs?\b|\bservice bus\b|\bkafka\b|\btopics?\b|\bevents?\b|\bevent hubs?\b|\beventbridge\b|\basync\b|\bstreams?\b|\bstreaming\b|\bkinesis\b|\bmessage brokers?\b/i,
    add: (v) => [CATALOGUE.queue(v)] },
  { intent: 'database', must: ['db', 'nosql'],
    re: /\bdata ?bases?\b|\bdbs?\b|\bpostgres\w*\b|\bmy ?sql\b|\brds\b|\bauroras?\b|\bsql\b|\brelational\b|\bcloud sql\b|\bazure sql\b/i,
    add: (v) => [CATALOGUE.db(v)] },
  { intent: 'nosql', must: ['nosql'],
    re: /\bdynamo ?db\b|\bdynamo\b|\bcosmos ?db\b|\bfirestore\b|\bmongo\w*\b|\bno ?sql\b|\bdocument stores?\b|\bspanner\b|\bkey[- ]value stores?\b/i,
    add: (v) => [CATALOGUE.nosql(v)] },
  { intent: 'cache', must: ['cache'],
    re: /\bcach\w+\b|\bredis\b|\belasticache\b|\bmemcached?\b|\bmemorystore\b/i,
    add: (v) => [CATALOGUE.cache(v)] },
  { intent: 'storage', must: ['bucket', 'statics'],
    re: /\bbuckets?\b|\bs3\b|\bobject storage\b|\bblobs?\b|\bfile uploads?\b|\buploads?\b|\bmedia\b|\bstorage\b|\bcloud storage\b|\battachments?\b/i,
    add: (v) => [CATALOGUE.bucket(v)] },
  { intent: 'cdn', must: ['cdn'],
    re: /\bcdns?\b|\bcloud ?front\b|\bedge cach\w+\b|\bfront doors?\b/i,
    add: (v) => [CATALOGUE.cdn(v)] },
  { intent: 'dns', must: ['dns'],
    re: /\bdns\b|\broute ?53\b|\bdomains?\b|\bhosted zones?\b/i,
    add: (v) => [CATALOGUE.dns(v)] },
  { intent: 'loadBalancer', must: ['lb'],
    re: /\bload ?balanc\w*\b|\balbs?\b|\belbs?\b|\bnlbs?\b|\bingress\b|\breverse prox\w+\b/i,
    add: (v) => [CATALOGUE.lb(v)] },
  { intent: 'firewall', must: ['waf'],
    re: /\bwafs?\b|\bfirewalls?\b|\bddos\b|\bshield\b/i,
    add: (v) => [CATALOGUE.waf(v)] },
  { intent: 'monitoring', must: ['obs'],
    re: /\bmonitor\w*\b|\bobservab\w+\b|\bmetrics?\b|\blogging\b|\blogs?\b|\balerts?\b|\btracing\b|\bcloud ?watch\b|\bdashboards?\b/i,
    add: (v) => [CATALOGUE.obs(v)] },
  { intent: 'secrets', must: ['secrets'],
    re: /\bsecrets?\b|\bkey ?vault\b|\bkms\b|\bcredentials?\b|\bvault\b/i,
    add: (v) => [CATALOGUE.secrets(v)] },
  { intent: 'search', must: ['search'],
    re: /\bsearch\b|\belastic ?search\b|\bopen ?search\b|\bsolr\b|\balgolia\b|\bfull[- ]text\b/i,
    add: (v) => [CATALOGUE.search(v)] },
  { intent: 'analytics', must: ['analytics', 'warehouse'],
    re: /\banalytics?\b|\bquick ?sight\b|\bathena\b|\betl\b|\bglue\b|\bdata ?flow\b|\bbi\b|\breporting\b/i,
    add: (v) => [CATALOGUE.analytics(v)] },
  { intent: 'warehouse', must: ['warehouse'],
    re: /\bdata ?warehouse\b|\bredshift\b|\bsynapse\b|\bbig ?query\b|\bsnowflake\b|\bolap\b|\blake ?house\b/i,
    add: (v) => [CATALOGUE.warehouse(v)] },
  /**
   * The three intents the reported prompt named and the old table could not
   * see: *machine learning* / *prediction*, *aircraft devices*, and *ingest*.
   * `\bmodels?\b` is deliberately NOT a trigger — "data model" is an ERD, and
   * an intent that fires on it would put SageMaker in a schema diagram.
   */
  { intent: 'ml', must: ['ml'],
    re: /\bmachine learning\b|\bml\b|\bmlops\b|\bsage ?maker\b|\bvertex ai\b|\bdeep learning\b|\bneural\b|\btraining jobs?\b|\btrains? (?:a |the )?models?\b|\bmodel training\b|\binferences?\b|\bpredictions?\b|\bpredicts?\b|\bpredictive\b|\bfeature stores?\b|\bllms?\b/i,
    add: (v) => [CATALOGUE.ml(v)] },
  { intent: 'iot', must: ['iot'],
    re: /\biot\b|\bdevices?\b|\bsensors?\b|\btelemetry\b|\bmqtt\b|\bfleets?\b|\baircraft\b|\bvehicles?\b|\bgateways? devices?\b|\bedge devices?\b/i,
    add: (v) => [CATALOGUE.iot(v)] },
  { intent: 'ingest', must: ['ingest'],
    re: /\bingests?\b|\bingesting\b|\bingestion\b|\bfirehose\b|\bdata pipelines?\b|\bstreaming data\b/i,
    add: (v) => [CATALOGUE.ingest(v)] },
  { intent: 'mobile', must: ['mobile'],
    re: /\bmobile\b|\bios\b|\bandroid\b|\bphones?\b|\bnative apps?\b/i,
    add: () => [CATALOGUE.mobile()] },
  { intent: 'person', must: ['end_user'],
    re: /\busers?\b|\bcustomers?\b|\bvisitors?\b|\bend[- ]?users?\b|\bpeople\b/i,
    add: () => [CATALOGUE.person()] },
];

/**
 * Words that name a *stack* rather than a service, and the components that
 * stack always implies. Nobody writing "serverless" wants one box labelled
 * "serverless"; they want the gateway / function / table triple it is
 * shorthand for. These run after the named services, so anything the prompt
 * spelled out explicitly is already present and is never overwritten.
 */
const EXPANSIONS: { re: RegExp; add: (v: Vendor) => Comp[]; note: string }[] = [
  {
    re: /\bserverless\b|\blambdas?\b|\bcloud functions?\b|\bazure functions?\b/i,
    add: (v) => [CATALOGUE.api(v), CATALOGUE.fn(v), CATALOGUE.nosql(v)],
    note: '"serverless" expanded to a gateway, functions and a managed table',
  },
  {
    re: /\bweb ?sites?\b|\bweb ?apps?\b|\bweb applications?\b|\bstatic sites?\b|\bspa\b|\bfront ?ends?\b/i,
    add: (v) => [CATALOGUE.browser(), CATALOGUE.cdn(v), CATALOGUE.statics(v)],
    note: 'a web front end implies a browser, a CDN and somewhere to serve the assets from',
  },
  {
    // A "machine learning pipeline" is a stack word like "serverless": it
    // implies somewhere the raw data lands and somewhere the model runs, not a
    // single box labelled "pipeline".
    re: /\b(machine learning|ml|data|inference|prediction)\s+pipelines?\b/i,
    add: (v) => [CATALOGUE.ingest(v), CATALOGUE.bucket(v), CATALOGUE.ml(v)],
    note: 'an ML pipeline implies an ingest stream, a data store to land it in and somewhere the model runs',
  },
  {
    re: /\b(login|log ?in|sign ?[- ]?(in|up)|auth\w*|identity|sso|oauth|oidc|user pool|mfa|jwt)\b/i,
    add: (v) => [CATALOGUE.auth(v)],
    note: 'login means an identity provider, drawn separately from the API',
  },
];

/** Generic components a named product replaces, by component id. */
const PRODUCT_NAMES: [string, { re: RegExp; label: string; icon: string }[]][] = [
  ['db', [
    { re: /\bpostgres(?:ql)?\b/i, label: 'PostgreSQL', icon: 'postgres' },
    { re: /\bmy ?sql\b/i, label: 'MySQL', icon: 'database' },
  ]],
  ['nosql', [{ re: /\bmongo ?(?:db)?\b/i, label: 'MongoDB', icon: 'mongodb' }]],
  ['cache', [{ re: /\bredis\b/i, label: 'Redis', icon: 'redis' }]],
  ['queue', [
    { re: /\bkafka\b/i, label: 'Kafka', icon: 'kafka' },
    { re: /\brabbit ?mq\b/i, label: 'RabbitMQ', icon: 'queue' },
  ]],
];

const q = (s: string): string => `"${s.replace(/"/g, '\\"')}"`;

export interface Sketch {
  dsl: string;
  notes: string[];
  components: number;
  /** the service intents the prompt named and this sketch answered */
  intents: string[];
}

/**
 * Which services does this prompt name?
 *
 * Exported because it is the thing the recall test measures and the thing the
 * copilot quotes back at the user — "you asked for a database and notification
 * services; here they are" is only honest if the same function decided both.
 */
export function namedServices(prompt: string): ServiceIntent[] {
  return SERVICE_INTENTS.filter((s) => s.re.test(prompt));
}

/**
 * A short prompt naming a stack → a wired, tiered, icon-matched architecture.
 *
 * This is the deterministic answer to the exact prompt in the bug report. It
 * is not a guess at what a model would have said: it is the diagram the words
 * in the prompt already specify, drawn consistently.
 */
export function cloudSketch(prompt: string): Sketch {
  const v = vendorOf(prompt);
  const comps = new Map<string, Comp>();
  const reasons: string[] = [];
  const put = (list: Comp[]): void => {
    for (const comp of list) if (!comps.has(comp.id)) comps.set(comp.id, comp);
  };

  // 1. every service the prompt names, first, so an explicit word always wins
  const named = namedServices(prompt);
  for (const s of named) put(s.add(v));

  // 2. then the stack shorthands, which only fill gaps
  for (const rule of EXPANSIONS) {
    if (!rule.re.test(prompt)) continue;
    put(rule.add(v));
    if (rule.note) reasons.push(rule.note);
  }

  // Always give the diagram someone to talk to and something to talk through.
  if (![...comps.values()].some((x) => x.role === 'client')) comps.set('browser', CATALOGUE.browser());
  if (![...comps.values()].some((x) => x.role === 'api' || x.role === 'compute')) {
    const api = CATALOGUE.api(v);
    comps.set(api.id, api);
  }

  // A product the prompt names is drawn as that product, with its own mark:
  // "postgres database, redis cache and kafka events" is PostgreSQL, Redis and
  // Kafka, not "Database", "Redis cache" and "Message queue".
  for (const [id, product] of PRODUCT_NAMES) {
    const comp = comps.get(id);
    const said = product.find((p) => p.re.test(prompt));
    if (comp && said && comp.icon !== said.icon && !/^(aws|gcp|azure)-/.test(comp.icon)) {
      comps.set(id, { ...comp, label: said.label, icon: said.icon });
    }
  }

  const all = [...comps.values()];
  const byRole = (r: Role): Comp[] => all.filter((x) => x.role === r);
  const first = (r: Role): Comp | undefined => byRole(r)[0];

  const clients = byRole('client');
  const edges = byRole('edge');
  const api = first('api');
  const computes = byRole('compute');
  const auth = first('auth');
  const statics = first('static');
  const stores = byRole('data');
  const notifiers = byRole('notify');
  const platform = byRole('platform');

  interface Link { a: string; b: string; label?: string; style?: string }
  const links: Link[] = [];
  const link = (a?: Comp, b?: Comp, label?: string, style?: string): void => {
    if (!a || !b || a.id === b.id) return;
    if (links.some((l) => l.a === a.id && l.b === b.id)) return;
    links.push({ a: a.id, b: b.id, ...(label ? { label } : {}), ...(style ? { style } : {}) });
  };

  const frontDoor = edges[0] ?? api ?? computes[0];
  // A person is not a peer of a browser: they use one. Drawing both straight at
  // the CDN says something untrue about the system.
  const person = clients.find((x) => x.id === 'end_user');
  const devices = clients.filter((x) => x.id !== 'end_user');
  if (person && devices.length) {
    for (const d of devices) link(person, d, 'Uses');
  }
  for (const cl of devices.length ? devices : clients) {
    // Devices publish telemetry into a stream; browsers make HTTPS requests.
    link(cl, frontDoor, frontDoor?.id === 'ingest' ? 'Telemetry' : 'HTTPS');
    link(cl, auth, 'Sign in');
  }
  // an edge tier hands off: the CDN to the static assets, everything else to the API
  for (const e of edges) {
    if (e.id === 'cdn' && statics) link(e, statics, 'Static assets');
    link(e, api ?? computes[0], e.id === 'ingest' ? 'Ingest' : 'Origin request');
  }
  // Container services on a cluster run ON it: one "Runs on" link, and the
  // services — not the cluster as well — talk to the stores. Wiring both to
  // everything drew every store twice over (measured: 4 of 8 connectors).
  const cluster = computes.find((x) => x.id === 'k8s');
  const onCluster = cluster ? computes.filter((x) => x.id === 'svc') : [];
  for (const comp of computes) if (!(cluster && onCluster.length && comp === cluster)) link(api, comp, 'Invoke');
  if (api && auth) link(api, auth, 'Verify token');
  for (const svc of onCluster) link(svc, cluster, 'Runs on');
  const runtime = (computes.length ? computes : api ? [api] : []).filter((x) => !(onCluster.length && x === cluster));
  for (const r of runtime) {
    for (const store of stores) link(r, store, /queue/.test(store.id) ? 'Publish' : 'Read / write');
    for (const nf of notifiers) link(r, nf, 'Publish event');
    for (const p of platform) link(r, p, 'Telemetry', 'async');
  }
  // A notifier is what actually reaches the person, when there is one drawn.
  for (const nf of notifiers) link(nf, person, 'Deliver', 'async');

  // Nothing may be left floating: a component the wiring above had no opinion
  // about is still a component the user asked for, so it is attached to the
  // runtime rather than dropped or drawn orphaned.
  const wired = new Set(links.flatMap((l) => [l.a, l.b]));
  for (const comp of all) {
    if (wired.has(comp.id)) continue;
    const anchor = runtime[0] ?? api ?? frontDoor;
    if (!anchor || anchor.id === comp.id) continue;
    link(anchor, comp, 'Uses');
    wired.add(comp.id);
  }

  // ── render as DSL, grouped by tier
  const order: Comp['tier'][] = ['clients', 'edge', 'services', 'data', 'platform'];
  const out: string[] = [`title: ${sketchTitle(prompt, v)}`, 'mode: cloud', ''];
  for (const tier of order) {
    const list = all.filter((x) => x.tier === tier);
    if (!list.length) continue;
    out.push(`group ${tier} ${q(TIER_TITLE[tier])} {`);
    for (const comp of list) {
      // `cloudTile` is the presentation the user asked for: a large service
      // glyph with its caption beneath, instead of the `card` a bare
      // `[icon: …]` used to infer (a 200×80 box with a 20px badge in it).
      // A person is drawn as the person shape, with no mark: a `user` shape
      // carrying an icon drew the stick figure *and* a second small glyph
      // beside its caption (seen on every AWS build with an end user).
      if (comp.role === 'client' && comp.id === 'end_user') out.push(`  ${comp.id} ${q(comp.label)} [shape: user]`);
      else out.push(`  ${comp.id} ${q(comp.label)} [shape: cloudTile, icon: ${comp.icon}]`);
    }
    out.push('}');
  }
  out.push('');
  for (const l of links) {
    out.push(`${l.a} > ${l.b}${l.label ? `: ${l.label}` : ''}${l.style ? ` [style: ${l.style}]` : ''}`);
  }

  const vendorName = v === 'aws' ? 'AWS' : v === 'gcp' ? 'Google Cloud' : v === 'azure' ? 'Azure' : 'vendor-neutral';
  const ids = new Set(all.map((x) => x.id));
  const answered = named.filter((s) => s.must.some((m) => ids.has(m)));
  const notes = [
    `Built by rule from the words in the prompt: ${all.length} components in ${new Set(all.map((x) => x.tier)).size} tiers, ${vendorName} naming and icons.`,
    ...(answered.length
      ? [`Named in the prompt and drawn: ${answered.map((s) => s.intent).join(', ')}.`]
      : []),
    ...reasons.map((r) => `Because ${r}.`),
  ];
  return { dsl: `${out.join('\n')}\n`, notes, components: all.length, intents: answered.map((s) => s.intent) };
}

function sketchTitle(prompt: string, v: Vendor): string {
  const clean = prompt.trim().replace(/^(please\s+)?(draw|make|create|build|show|generate|diagram)\s+(me\s+)?(an?|the)?\s*/i, '').replace(/[.\s]+$/, '');
  const base = clean.length > 62 ? `${clean.slice(0, 59).trimEnd()}…` : clean;
  const named = base.replace(/[^A-Za-z]/g, '').length >= 3 ? base : `${v === 'generic' ? 'Cloud' : v.toUpperCase()} architecture`;
  return named[0].toUpperCase() + named.slice(1);
}

// ───────────────────────────────────────────────── DSL → ops
export interface BuiltPlan {
  ops: Op[];
  notes: string[];
  mode: DslMode;
  /** the source the plan was compiled from, kept for the Code pane */
  dsl: string;
}

/** ids the plan declares must not collide with anything already in the document. */
function aliaser(doc: Doc): (id: string) => string {
  const taken = new Set<string>([...Object.keys(doc.nodes), ...Object.keys(doc.edges)]);
  const map = new Map<string, string>();
  return (id: string): string => {
    const hit = map.get(id);
    if (hit) return hit;
    let candidate = taken.has(id) ? `gen_${id}` : id;
    let i = 2;
    while (taken.has(candidate)) candidate = `gen_${id}_${i++}`;
    taken.add(candidate);
    map.set(id, candidate);
    return candidate;
  };
}

/** Depth of a node's parent chain, so containers are always declared first. */
function depthOf(doc: Doc, id: ID): number {
  let d = 0;
  let cur = doc.nodes[id]?.parent;
  const seen = new Set<ID>([id]);
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    d++;
    cur = doc.nodes[cur]?.parent;
  }
  return d;
}

/**
 * A freshly built document → the ops that reproduce it inside the user's own
 * document, offset clear of whatever is already on the canvas.
 *
 * Going through ops rather than replacing the document is the whole point: the
 * result is previewable as a ghost, applied as exactly one undo step, and
 * mergeable with existing content.
 */
export function docToOps(target: Doc, built: Doc, opts: { offsetX?: number; offsetY?: number } = {}): Op[] {
  const dx = opts.offsetX ?? 0;
  const dy = opts.offsetY ?? 0;
  const alias = aliaser(target);
  const ops: Op[] = [];

  const ids = Object.keys(built.nodes).sort((a, z) => {
    const d = depthOf(built, a) - depthOf(built, z);
    if (d) return d;
    return built.order.indexOf(a) - built.order.indexOf(z);
  });

  for (const id of ids) {
    const n = built.nodes[id];
    const iconWord = typeof n.meta?.iconWord === 'string' ? n.meta.iconWord : undefined;
    ops.push({
      op: 'add_node',
      args: {
        id: alias(id),
        kind: n.kind,
        text: n.text ?? '',
        ...(n.body ? { body: n.body } : {}),
        x: Math.round(n.x + dx), y: Math.round(n.y + dy),
        w: n.w, h: n.h,
        ...(n.badge ? { badge: n.badge } : {}),
        ...(n.styleKey ? { styleKey: n.styleKey } : {}),
        ...(n.parent ? { parent: alias(n.parent) } : {}),
        ...(iconWord ? { icon: iconWord } : {}),
      },
    });
    // `add_node` carries the style *key*; the inline overrides the DSL builder
    // computes (ERD header bands, container title alignment) come next.
    if (n.style && Object.keys(n.style).length) {
      ops.push({ op: 'update_node', args: { id: alias(id), style: n.style } });
    }
  }

  const lifelines = Object.values(built.nodes).filter((n) => n.kind === 'lifeline');
  const shift = (p: Vec): Vec => ({ x: Math.round(p.x + dx), y: Math.round(p.y + dy) });
  for (const e of Object.values(built.edges)) {
    // a sequence's connectors keep their faces and waypoints; any other
    // drawing's are re-routed where they land, as they always were
    const ends = sequenceEnds(e, lifelines) ?? (e.from.node && e.to.node
      ? lifelines.length
        ? { from: e.from.node, to: e.to.node, fromPort: e.from.port, toPort: e.to.port, waypoints: e.waypoints }
        : { from: e.from.node, to: e.to.node }
      : null);
    if (!ends || !built.nodes[ends.from] || !built.nodes[ends.to]) continue;
    const eid = alias(e.id);
    ops.push({
      op: 'connect',
      args: {
        id: eid,
        from: alias(ends.from),
        to: alias(ends.to),
        ...(e.label ? { label: e.label } : {}),
        ...(e.styleKey ? { styleKey: e.styleKey } : {}),
        ...(e.routing ? { routing: e.routing } : {}),
        // a sequence message's row on the lifelines lives in exactly these
        ...(ends.fromPort ? { fromPort: ends.fromPort } : {}),
        ...(ends.toPort ? { toPort: ends.toPort } : {}),
        ...(ends.waypoints?.length ? { waypoints: ends.waypoints.map(shift) } : {}),
      },
    });
    if (e.style && Object.keys(e.style).length) {
      ops.push({ op: 'update_edge', args: { id: eid, style: e.style } });
    }
  }
  return ops;
}

/**
 * A DSL sequence message (`dsl/build.ts`) is pinned to two points, not to
 * nodes, so as ops it would be dropped. It becomes what the Mermaid reader
 * draws: lifeline to lifeline, leaving and landing on the facing sides, its
 * two points kept as waypoints — its row. Null for any other connector.
 */
function sequenceEnds(e: DEdge, lifelines: DNode[]): {
  from: ID; to: ID; fromPort: 'e' | 'w'; toPort: 'e' | 'w'; waypoints: Vec[];
} | null {
  const a = e.from.node ? undefined : e.from.point;
  const b = e.to.node ? undefined : e.to.point;
  if (!a || !b) return null;
  const on = (p: Vec): DNode | undefined => lifelines.find((l) =>
    Math.abs(l.x + l.w / 2 - p.x) <= 2 && p.y >= l.y - 2 && p.y <= l.y + l.h + 2);
  const la = on(a);
  const lb = on(b);
  if (!la || !lb) return null;
  const right = b.x >= a.x && la.id !== lb.id;
  return {
    from: la.id, to: lb.id,
    fromPort: right || la.id === lb.id ? 'e' : 'w',
    toPort: right ? 'w' : 'e',
    waypoints: [a, ...(e.waypoints ?? []), b],
  };
}

/** Where a generated diagram should land so it does not sit on top of the old one. */
export function clearOffset(doc: Doc): { offsetX: number; offsetY: number } {
  const nodes = Object.values(doc.nodes);
  if (!nodes.length) return { offsetX: 0, offsetY: 0 };
  const bottom = Math.max(...nodes.map((n) => n.y + n.h));
  return { offsetX: 0, offsetY: Math.round(bottom + 120) };
}

/**
 * The whole deterministic "draw me this" path: classify, build the DSL, compile
 * it, and turn it into ops. Returns null when the instruction does not describe
 * a diagram — the caller then reports honestly instead of inventing something.
 *
 * `forceMode` skips `classifyInstruction` and builds that family regardless of
 * what the sentence scores as — for a caller that has already decided what it
 * wants (the copilot's `diagram_from_text` op with an explicit `mode`), rather
 * than only reaching this pipeline when the model's own plan failed.
 */
export function builderPlan(doc: Doc, instruction: string, forceMode?: DslMode): BuiltPlan | null {
  const cls = forceMode ? { mode: forceMode, score: 100, because: [] } : classifyInstruction(instruction);
  if (!cls) return null;

  const notes: string[] = [];
  let dsl: string;

  // Prose that states how named services talk to each other is drawn as
  // stated — those services, those relations — before any stack template
  // gets a chance to add what the text did not say.
  // (not a sequence: its parties are lifelines, its relations messages in order)
  const prose = cls.mode === 'cloud' ? readArchitectureProse(instruction) : null;
  if (prose && prose.links.length >= 2) {
    const plan = prosePlan(doc, instruction, prose);
    if (plan) return plan;
  }

  if (cls.mode === 'cloud') {
    // A prompt with real structure (several lines, arrows, a list) is better
    // served by the outline reader; a one-liner naming a stack is not.
    const outline = parseOutline(instruction, { addStart: false, addEnd: false, completeBranches: false });
    if (outline.nodes.length >= 3) {
      const fb = fallbackDiagram(instruction, 'cloud');
      dsl = fb.dsl;
      notes.push(...fb.notes);
    } else {
      const sketch = cloudSketch(instruction);
      dsl = sketch.dsl;
      notes.push(...sketch.notes);
    }
  } else {
    const fb = fallbackDiagram(instruction, cls.mode);
    dsl = fb.dsl;
    notes.push(...fb.notes);
  }

  const compiled = codeToDoc(dsl, { icons: true });
  const nodeCount = Object.keys(compiled.doc.nodes).length;
  if (!nodeCount) return null;

  const ops = docToOps(doc, compiled.doc, clearOffset(doc));
  if (!ops.length) return null;

  notes.unshift(
    `Read as a ${cls.mode === 'erd' ? 'data model' : cls.mode} request` +
    `${cls.because.length ? ` (from “${cls.because.join('”, “')}”)` : ''} and built without a model.`,
  );
  return { ops, notes, mode: cls.mode, dsl };
}

/**
 * Architecture prose → ops: the services the text names as service tiles and
 * the relations it states as labelled connectors, nothing else
 * (`archProse.ts`). Null when the text states no relation between services.
 */
export function prosePlan(doc: Doc, text: string, reading = readArchitectureProse(text), title?: string): BuiltPlan | null {
  if (!reading) return null;
  // a sentence about the system is not a title; the vendor and the word are
  const named = reading.vendor === 'aws' ? 'AWS' : reading.vendor === 'gcp' ? 'Google Cloud' : reading.vendor === 'azure' ? 'Azure' : 'System';
  const dsl = proseArchitectureDsl(reading, title ?? `${named} architecture`);
  const compiled = codeToDoc(dsl, { icons: true });
  if (!Object.keys(compiled.doc.nodes).length) return null;
  const ops = docToOps(doc, compiled.doc, clearOffset(doc));
  if (!ops.length) return null;
  return { ops, notes: [...reading.notes], mode: 'cloud', dsl };
}
