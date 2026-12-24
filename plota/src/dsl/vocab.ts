/**
 * The DSL's vocabulary: diagram modes, friendly shape names, edge style names,
 * colour words and the cloud/vendor icon aliases.
 *
 * Pure data + pure lookups. Nothing here imports React, the store or the DOM,
 * so the whole thing unit-tests from `node:test`.
 */
import type { ShapeKind } from '../engine/types';
import { SHAPES } from '../engine/shapes.ts';

// ───────────────────────────────────────────────────────── modes
export type DslMode = 'flowchart' | 'sequence' | 'erd' | 'cloud';
export const DSL_MODES: DslMode[] = ['flowchart', 'sequence', 'erd', 'cloud'];

export const MODE_LABEL: Record<DslMode, string> = {
  flowchart: 'Flowchart',
  sequence: 'Sequence',
  erd: 'Entity relationship',
  cloud: 'Cloud architecture',
};

export const isMode = (s: string): s is DslMode =>
  (DSL_MODES as string[]).includes(s);

/**
 * Dialects layer a house vocabulary on top of a mode without multiplying the
 * modes: `figure` is the A9 document dialect of `flowchart` (see
 * `src/dsl/figure.ts`). Written as `dialect: figure`, and `mode: figure` is
 * accepted as the friendlier spelling of the same thing.
 */
export type DslDialect = 'none' | 'figure';
export const DSL_DIALECTS: DslDialect[] = ['none', 'figure'];
export const isDialect = (s: string): s is DslDialect =>
  (DSL_DIALECTS as string[]).includes(s);

// ───────────────────────────────────────────────────────── shapes
/**
 * Friendly shape word → engine `ShapeKind`. Every engine kind is also accepted
 * verbatim, so `[shape: bpmnGatewayExclusive]` works without an alias.
 */
export const SHAPE_ALIASES: Record<string, ShapeKind> = {
  // flow
  step: 'process', action: 'process', task: 'process', box: 'process', rect: 'rect',
  begin: 'start', entry: 'start', terminator: 'start',
  finish: 'end', done: 'end', exit: 'end',
  fail: 'stop', error: 'stop', abort: 'stop',
  if: 'decision', choice: 'decision', branch: 'decision', question: 'decision',
  gateway: 'gate', hexagon: 'gate',
  input: 'data', output: 'data', io: 'data',
  db: 'database', datastore: 'store', cylinder: 'store', bucket: 'store',
  doc: 'document', file: 'document', comment: 'note', sticky: 'note',
  // people / systems
  user: 'person', customer: 'person', client: 'person', role: 'person', human: 'person',
  service: 'component', microservice: 'component', app: 'component', module: 'component',
  lambda: 'component', function: 'component', worker: 'component',
  topic: 'queue', broker: 'queue', stream: 'queue', bus: 'queue',
  internet: 'cloud', saas: 'cloud',
  // containers
  container: 'group', boundary: 'group', vpc: 'group', region: 'group', zone: 'group',
  swimlane: 'lane', layer: 'plane', tier: 'plane',
  // records
  entity: 'erdEntity', model: 'erdEntity', relation: 'erdEntity',
  weak: 'erdWeakEntity',
  class: 'umlClass', interface: 'umlInterface',
  // sequence
  participant: 'actor', lifeline: 'actor', system: 'actor',
  // network
  server: 'netServer', host: 'netServer', vm: 'netVm', pod: 'netContainer',
  router: 'netRouter', switch: 'netSwitch', firewall: 'netFirewall',
  lb: 'netLoadBalancer', loadbalancer: 'netLoadBalancer', balancer: 'netLoadBalancer',
  storage: 'netStorage', cluster: 'netCluster', mobile: 'netMobile', laptop: 'netLaptop',
};

const isEngineKind = (s: string): s is ShapeKind =>
  Object.prototype.hasOwnProperty.call(SHAPES, s);

/** Resolve a shape word. Returns undefined when the word is not a shape. */
export function resolveShape(word: string): ShapeKind | undefined {
  const w = word.trim();
  if (!w) return undefined;
  if (isEngineKind(w)) return w;
  const lower = w.toLowerCase();
  if (isEngineKind(lower)) return lower;
  return SHAPE_ALIASES[lower];
}

/** Reverse map, for the code generator: kind → the word we prefer to write. */
export const SHAPE_WORD: Partial<Record<ShapeKind, string>> = {
  process: 'process', start: 'start', end: 'end', stop: 'stop', decision: 'decision',
  gate: 'gate', data: 'data', store: 'store', database: 'database', document: 'document',
  note: 'note', person: 'user', component: 'service', queue: 'queue', cloud: 'cloud',
  card: 'card', group: 'group', lane: 'lane', plane: 'plane', actor: 'actor',
  erdEntity: 'entity', erdWeakEntity: 'weak', umlClass: 'class', icon: 'icon',
  rect: 'rect', ellipse: 'ellipse', text: 'text', image: 'image', triangle: 'triangle',
};

// ───────────────────────────────────────────────────────── edge styles
export const EDGE_STYLE_ALIASES: Record<string, string> = {
  default: 'default', plain: 'default', solid: 'default',
  pass: 'pass', yes: 'pass', ok: 'pass', success: 'pass', green: 'pass',
  fail: 'fail', no: 'fail', error: 'fail', red: 'fail',
  retry: 'retry', amber: 'retry', warn: 'retry',
  async: 'async', dashed: 'async', event: 'async',
  message: 'message', sync: 'message', call: 'message',
  return: 'return', reply: 'return', response: 'return',
  thin: 'thin', faint: 'thin',
};

// ───────────────────────────────────────────────────────── colours
export const COLOR_WORDS: Record<string, string> = {
  blue: '#1F6FB2', navy: '#0B2F52', green: '#1E8E5A', red: '#C0392B',
  amber: '#C77D0A', orange: '#C77D0A', violet: '#6D4FC2', purple: '#6D4FC2',
  slate: '#4B5C6E', grey: '#6B7A8B', gray: '#6B7A8B', teal: '#0E7490',
  pink: '#B53F82', yellow: '#C7A20A', black: '#0B1F3A', white: '#FFFFFF',
};

/**
 * `none` and `transparent` are colours in the DSL's sense — they are things a
 * `background:` can legally be — and both normalise to the one spelling the
 * document stores. Without them `background: none` silently did nothing and
 * transparency was simply not sayable in the language.
 */
export const NO_FILL_WORDS = new Set(['none', 'transparent', 'clear']);

export const resolveColor = (word: string): string | undefined => {
  const w = word.trim();
  if (NO_FILL_WORDS.has(w.toLowerCase())) return 'none';
  if (/^#[0-9a-fA-F]{3,8}$/.test(w)) return w;
  return COLOR_WORDS[w.toLowerCase()];
};

// ───────────────────────────────────────────────────────── icons
/**
 * Cloud/vendor icon aliases → ids in the bundled catalogue
 * (`src/assets/icons/catalog.ts`).
 *
 * The bundled Simple Icons slice carries the open-source vendor marks (Docker,
 * Kubernetes, Postgres, Kafka…) but **not** the AWS/GCP/Azure service marks —
 * those are trademarked and are not in the CC0 set. So an `aws-lambda` alias
 * resolves to the closest neutral Lucide/Tabler glyph, which is honest and
 * still reads correctly on a diagram. Anything not aliased here falls through
 * to a keyword search of the whole catalogue.
 */
export const ICON_ALIASES: Record<string, string> = {
  // ── AWS ───────────────────────────────────────────────
  'aws-lambda': 'lucide:zap',
  'aws-ec2': 'lucide:server',
  'aws-s3': 'lucide:archive',
  'aws-rds': 'lucide:database',
  'aws-aurora': 'lucide:database',
  'aws-dynamodb': 'lucide:database-zap',
  'aws-elasticache': 'lucide:database-zap',
  'aws-redshift': 'lucide:chart-column',
  'aws-sqs': 'lucide:arrow-down-up',
  'aws-sns': 'lucide:radio-tower',
  'aws-eventbridge': 'lucide:workflow',
  'aws-kinesis': 'lucide:activity',
  'aws-api-gateway': 'tabler:api',
  'aws-apigateway': 'tabler:api',
  'aws-cloudfront': 'lucide:globe',
  'aws-route53': 'lucide:route',
  'aws-alb': 'lucide:network',
  'aws-elb': 'lucide:network',
  'aws-vpc': 'lucide:network',
  'aws-ecs': 'lucide:container',
  'aws-fargate': 'lucide:container',
  'aws-eks': 'simple:kubernetes',
  'aws-cognito': 'lucide:key-round',
  'aws-iam': 'lucide:shield-check',
  'aws-kms': 'lucide:key',
  'aws-secrets-manager': 'lucide:folder-lock',
  'aws-certificate-manager': 'lucide:shield-check',
  'aws-acm': 'lucide:shield-check',
  'aws-site-to-site-vpn': 'lucide:shield',
  'aws-vpn': 'lucide:shield',
  'aws-health-dashboard': 'lucide:activity',
  'aws-cloudwatch': 'lucide:activity',
  'aws-step-functions': 'lucide:workflow',
  'aws-sagemaker': 'lucide:brain-circuit',
  'aws-glue': 'lucide:transform',
  'aws-iot-core': 'lucide:antenna',
  // ── GCP ───────────────────────────────────────────────
  'gcp-run': 'lucide:container',
  'gcp-functions': 'lucide:zap',
  'gcp-storage': 'lucide:archive',
  'gcp-bigquery': 'lucide:chart-column',
  'gcp-pubsub': 'lucide:radio-tower',
  'gcp-sql': 'lucide:database',
  'gcp-spanner': 'lucide:database',
  'gcp-gke': 'simple:kubernetes',
  'gcp-lb': 'lucide:network',
  'gcp-iam': 'lucide:shield-check',
  'gcp-cloud': 'simple:googlecloud',
  // ── Azure ─────────────────────────────────────────────
  'azure-functions': 'lucide:zap',
  'azure-vm': 'lucide:server',
  'azure-blob': 'lucide:archive',
  'azure-sql': 'lucide:database',
  'azure-cosmosdb': 'lucide:database-zap',
  'azure-aks': 'simple:kubernetes',
  'azure-service-bus': 'lucide:arrow-down-up',
  'azure-event-hub': 'lucide:radio-tower',
  'azure-cdn': 'lucide:globe',
  'azure-apim': 'tabler:api',
  'azure-key-vault': 'lucide:folder-lock',
  'azure-ad': 'lucide:shield-check',
  'azure-monitor': 'lucide:activity',
  // ── vendors with real marks in the bundle ─────────────
  docker: 'simple:docker',
  kubernetes: 'simple:kubernetes', k8s: 'simple:kubernetes',
  terraform: 'simple:terraform', ansible: 'simple:ansible',
  postgres: 'simple:postgresql', postgresql: 'simple:postgresql',
  mongodb: 'simple:mongodb', mongo: 'simple:mongodb',
  redis: 'simple:redis', influxdb: 'simple:influxdb',
  kafka: 'simple:apachekafka', mqtt: 'simple:eclipsemosquitto', mosquitto: 'simple:eclipsemosquitto',
  grafana: 'simple:grafana', prometheus: 'simple:prometheus',
  opentelemetry: 'simple:opentelemetry',
  github: 'simple:github', gitlab: 'simple:gitlab', jenkins: 'simple:jenkins',
  'github-actions': 'simple:githubactions', sonarqube: 'simple:sonarqubeserver',
  keycloak: 'simple:keycloak', vault: 'simple:vault', openssl: 'simple:openssl',
  letsencrypt: 'simple:letsencrypt',
  python: 'simple:python', rust: 'simple:rust', android: 'simple:android',
  linux: 'simple:linux', raspberrypi: 'simple:raspberrypi',
  bluetooth: 'simple:bluetooth', wireguard: 'simple:wireguard',
  // ── generic ───────────────────────────────────────────
  user: 'lucide:user', users: 'lucide:users', admin: 'lucide:user-cog',
  browser: 'lucide:globe', web: 'lucide:globe', internet: 'lucide:globe',
  mobile: 'lucide:smartphone', phone: 'lucide:smartphone', laptop: 'lucide:laptop',
  server: 'lucide:server', database: 'lucide:database', cache: 'lucide:database-zap',
  queue: 'lucide:arrow-down-up', api: 'tabler:api', webhook: 'tabler:webhook',
  cdn: 'lucide:globe', dns: 'lucide:route', cron: 'lucide:timer', timer: 'lucide:timer',
  firewall: 'lucide:shield', security: 'lucide:shield-check', secret: 'lucide:folder-lock',
  auth: 'lucide:key-round', key: 'lucide:key', lock: 'lucide:lock',
  metrics: 'lucide:chart-line', logs: 'lucide:file-text', alert: 'lucide:siren',
  storage: 'lucide:hard-drive', bucket: 'lucide:archive', file: 'lucide:file',
  cloud: 'lucide:cloud', network: 'lucide:network', gateway: 'lucide:route',
  build: 'lucide:cog', deploy: 'lucide:package-check', test: 'lucide:list-checks',
  ml: 'lucide:brain-circuit', ai: 'lucide:brain-circuit', search: 'lucide:search',
};

/** Normalise an icon word for lookup: `AWS Lambda` / `aws_lambda` → `aws-lambda`. */
export const normaliseIconWord = (w: string): string =>
  w.trim().toLowerCase().replace(/[\s_]+/g, '-').replace(/^-+|-+$/g, '');
