/**
 * Cloud and platform services, by name — and when one deserves a service tile.
 *
 * Reported (MCP): "the mcp generated uses not aws icon connector instead it puts
 * in to a shape not the full icon". An agent that names an AWS service got a
 * regular box with a small mark in it, the connectors meeting the box, instead
 * of the `cloudTile` the builders draw (a large mark with its caption beneath,
 * connectors meeting the glyph — `engine/anchors.ts`). Every path that took a
 * service name or a service icon decided the shape on its own, and most
 * decided "box".
 *
 * This module is the one place that decides, for every path:
 *
 *   `serviceTileKind`   a node carrying a service mark becomes a tile unless it
 *                       is a shape that means something else (a person, a
 *                       decision, a container, a table, a UML/BPMN/ERD stencil)
 *   `findServices`      every service named in a sentence, with its position —
 *                       what `archProse.ts` reads relations between
 *   `serviceForLabel`   does this caption name a service? (a Mermaid node
 *                       labelled "DynamoDB", a spec node called "API Gateway")
 *
 * Pure: names, patterns and icon words only. Icons resolve through
 * `dsl/icons.ts`, the same resolver every other path uses.
 */
import type { DNode, ShapeKind } from '../engine/types.ts';
import { resolveIcon } from '../dsl/icons.ts';

export type ServiceVendor = 'aws' | 'gcp' | 'azure' | 'generic';
/** Where a service sits in a request's path; used to order a drawing, never to add to it. */
export type ServiceRole = 'client' | 'edge' | 'auth' | 'api' | 'compute' | 'messaging' | 'data' | 'platform';

export interface ServiceName {
  /** stable key, one per service (two mentions of one key are one node) */
  key: string;
  /** caption, as the vendor spells it */
  name: string;
  /** icon word for `dsl/icons.resolveIcon` */
  icon: string;
  vendor: ServiceVendor;
  role: ServiceRole;
  /** a product name (Lambda, BigQuery) rather than a common noun (database, users) */
  product: boolean;
}

interface Entry {
  re: string;
  key: string;
  name: string;
  icon: string;
  vendor: ServiceVendor;
  role: ServiceRole;
  /** for a common noun: the vendor's own product name and mark, when the prose is about that vendor */
  byVendor?: Partial<Record<Exclude<ServiceVendor, 'generic'>, { name?: string; icon: string }>>;
}

const P = (vendor: ServiceVendor, role: ServiceRole) =>
  (key: string, name: string, icon: string, re: string): Entry => ({ key, name, icon, re, vendor, role });

const aws = {
  edge: P('aws', 'edge'), auth: P('aws', 'auth'), api: P('aws', 'api'), compute: P('aws', 'compute'),
  msg: P('aws', 'messaging'), data: P('aws', 'data'), plat: P('aws', 'platform'), client: P('aws', 'client'),
};
const gcp = {
  edge: P('gcp', 'edge'), auth: P('gcp', 'auth'), api: P('gcp', 'api'), compute: P('gcp', 'compute'),
  msg: P('gcp', 'messaging'), data: P('gcp', 'data'), plat: P('gcp', 'platform'),
};
const az = {
  edge: P('azure', 'edge'), auth: P('azure', 'auth'), api: P('azure', 'api'), compute: P('azure', 'compute'),
  msg: P('azure', 'messaging'), data: P('azure', 'data'), plat: P('azure', 'platform'),
};
const gen = {
  client: P('generic', 'client'), edge: P('generic', 'edge'), auth: P('generic', 'auth'), api: P('generic', 'api'),
  compute: P('generic', 'compute'), msg: P('generic', 'messaging'), data: P('generic', 'data'), plat: P('generic', 'platform'),
};

/**
 * The vocabulary. Patterns are matched case-insensitively on word boundaries;
 * where two overlap the longer wins ("Kinesis Data Firehose" over "Kinesis").
 */
const ENTRIES: Entry[] = [
  // ── AWS
  aws.api('aws-apigw', 'API Gateway', 'aws-api-gateway', '(?:amazon |aws )?api[- ]?gateway'),
  aws.compute('aws-lambda', 'Lambda', 'aws-lambda', '(?:aws )?lambdas?(?: functions?)?'),
  aws.data('aws-dynamodb', 'DynamoDB', 'aws-dynamodb', '(?:amazon )?dynamo ?db(?: tables?)?'),
  aws.data('aws-s3', 'S3', 'aws-s3', '(?:amazon )?s3(?: buckets?)?'),
  aws.auth('aws-cognito', 'Cognito', 'aws-cognito', '(?:amazon )?cognito(?: user pools?)?'),
  aws.edge('aws-cloudfront', 'CloudFront', 'aws-cloudfront', '(?:amazon )?cloud ?front'),
  aws.msg('aws-sqs', 'SQS', 'aws-sqs', '(?:amazon )?sqs(?: queues?)?'),
  aws.msg('aws-sns', 'SNS', 'aws-sns', '(?:amazon )?sns(?: topics?)?'),
  aws.msg('aws-eventbridge', 'EventBridge', 'aws-eventbridge', '(?:amazon )?event ?bridge'),
  aws.msg('aws-firehose', 'Data Firehose', 'aws-kinesis-firehose', '(?:amazon )?(?:kinesis )?(?:data )?firehose'),
  aws.msg('aws-kinesis', 'Kinesis', 'aws-kinesis', '(?:amazon )?kinesis(?: data streams?)?'),
  aws.compute('aws-sfn', 'Step Functions', 'aws-step-functions', '(?:aws )?step functions?'),
  aws.data('aws-aurora', 'Aurora', 'aws-aurora', '(?:amazon )?aurora'),
  aws.data('aws-rds', 'RDS', 'aws-rds', '(?:amazon )?rds'),
  aws.data('aws-elasticache', 'ElastiCache', 'aws-elasticache', '(?:amazon )?elasti ?cache'),
  aws.edge('aws-route53', 'Route 53', 'aws-route53', '(?:amazon )?route ?53'),
  aws.compute('aws-ecs', 'ECS', 'aws-ecs', '(?:amazon )?ecs'),
  aws.compute('aws-eks', 'EKS', 'aws-eks', '(?:amazon )?eks'),
  aws.compute('aws-fargate', 'Fargate', 'aws-fargate', '(?:aws )?fargate'),
  aws.compute('aws-ec2', 'EC2', 'aws-ec2', '(?:amazon )?ec2(?: instances?)?'),
  aws.edge('aws-alb', 'Application Load Balancer', 'aws-alb', 'application load balancers?|alb|elb'),
  aws.plat('aws-cloudwatch', 'CloudWatch', 'aws-cloudwatch', '(?:amazon )?cloud ?watch'),
  aws.plat('aws-secrets', 'Secrets Manager', 'aws-secrets-manager', '(?:aws )?secrets manager'),
  aws.plat('aws-kms', 'KMS', 'aws-kms', '(?:aws )?kms'),
  aws.compute('aws-sagemaker', 'SageMaker', 'aws-sagemaker', '(?:amazon )?sage ?maker'),
  aws.compute('aws-bedrock', 'Bedrock', 'aws-bedrock', '(?:amazon )?bedrock'),
  aws.data('aws-athena', 'Athena', 'aws-athena', '(?:amazon )?athena'),
  aws.compute('aws-glue', 'Glue', 'aws-glue', '(?:aws )?glue(?: jobs?)?'),
  aws.data('aws-redshift', 'Redshift', 'aws-redshift', '(?:amazon )?redshift'),
  aws.data('aws-opensearch', 'OpenSearch', 'aws-open-search', '(?:amazon )?open ?search'),
  aws.edge('aws-waf', 'AWS WAF', 'aws-waf', '(?:aws )?waf'),
  aws.client('aws-iot', 'IoT Core', 'aws-iot-core', '(?:aws )?iot core'),
  aws.msg('aws-ses', 'SES', 'aws-ses', '(?:amazon )?ses'),
  aws.api('aws-appsync', 'AppSync', 'aws-appsync', '(?:aws )?app ?sync'),
  aws.edge('aws-amplify', 'Amplify', 'aws-amplify', '(?:aws )?amplify'),
  aws.data('aws-timestream', 'Timestream', 'aws-timestream', '(?:amazon )?timestream'),
  aws.plat('aws-ecr', 'ECR', 'aws-ecr', '(?:amazon )?ecr'),
  aws.plat('aws-xray', 'X-Ray', 'aws-x-ray', '(?:aws )?x-ray'),
  aws.data('aws-efs', 'EFS', 'aws-efs', '(?:amazon )?efs'),
  aws.msg('aws-msk', 'MSK', 'aws-msk', '(?:amazon )?msk'),
  aws.data('aws-documentdb', 'DocumentDB', 'aws-documentdb', '(?:amazon )?document ?db'),
  aws.data('aws-neptune', 'Neptune', 'aws-neptune', '(?:amazon )?neptune'),
  aws.data('aws-quicksight', 'QuickSight', 'aws-quicksight', '(?:amazon )?quick ?sight'),
  aws.compute('aws-beanstalk', 'Elastic Beanstalk', 'aws-elastic-beanstalk', '(?:aws )?elastic beanstalk'),
  aws.plat('aws-codepipeline', 'CodePipeline', 'aws-codepipeline', '(?:aws )?code ?pipeline'),
  aws.plat('aws-codebuild', 'CodeBuild', 'aws-codebuild', '(?:aws )?code ?build'),
  // ── Google Cloud
  gcp.compute('gcp-run', 'Cloud Run', 'gcp-run', '(?:google )?cloud run'),
  gcp.compute('gcp-functions', 'Cloud Functions', 'gcp-functions', '(?:google )?cloud functions?'),
  gcp.data('gcp-firestore', 'Firestore', 'gcp-firestore', '(?:cloud )?firestore'),
  gcp.data('gcp-bigquery', 'BigQuery', 'gcp-bigquery', '(?:google )?big ?query'),
  gcp.msg('gcp-pubsub', 'Pub/Sub', 'gcp-pubsub', '(?:cloud |google )?pub ?/? ?sub(?: topics?)?'),
  gcp.data('gcp-storage', 'Cloud Storage', 'gcp-storage', '(?:google )?cloud storage(?: buckets?)?|gcs'),
  gcp.compute('gcp-gke', 'GKE', 'gcp-gke', '(?:google )?gke|google kubernetes engine'),
  gcp.data('gcp-sql', 'Cloud SQL', 'gcp-sql', '(?:google )?cloud sql'),
  gcp.data('gcp-memorystore', 'Memorystore', 'gcp-memorystore', '(?:cloud )?memorystore'),
  gcp.compute('gcp-dataflow', 'Dataflow', 'gcp-dataflow', '(?:cloud )?dataflow'),
  gcp.compute('gcp-dataproc', 'Dataproc', 'gcp-dataproc', '(?:cloud )?dataproc'),
  gcp.data('gcp-spanner', 'Spanner', 'gcp-spanner', '(?:cloud )?spanner'),
  gcp.data('gcp-bigtable', 'Bigtable', 'gcp-bigtable', '(?:cloud )?big ?table'),
  gcp.compute('gcp-vertex', 'Vertex AI', 'gcp-vertex-ai', 'vertex(?: ai)?'),
  gcp.compute('gcp-appengine', 'App Engine', 'gcp-app-engine', '(?:google )?app engine'),
  gcp.compute('gcp-gce', 'Compute Engine', 'gcp-compute-engine', '(?:google )?compute engine'),
  gcp.edge('gcp-lb', 'Cloud Load Balancing', 'gcp-load-balancing', 'cloud load balanc\\w*'),
  gcp.edge('gcp-cdn', 'Cloud CDN', 'gcp-cdn', 'cloud cdn'),
  gcp.edge('gcp-armor', 'Cloud Armor', 'gcp-armor', 'cloud armor'),
  gcp.auth('gcp-identity', 'Identity Platform', 'gcp-identity-platform', '(?:google )?identity platform'),
  gcp.api('gcp-apigee', 'Apigee', 'gcp-apigee', 'apigee'),
  gcp.plat('gcp-monitoring', 'Cloud Monitoring', 'gcp-monitoring', 'cloud monitoring'),
  gcp.plat('gcp-logging', 'Cloud Logging', 'gcp-logging', 'cloud logging'),
  gcp.data('gcp-looker', 'Looker', 'gcp-looker', 'looker(?: studio)?'),
  gcp.compute('gcp-scheduler', 'Cloud Scheduler', 'gcp-scheduler', 'cloud scheduler'),
  gcp.msg('gcp-tasks', 'Cloud Tasks', 'gcp-tasks', 'cloud tasks'),
  gcp.compute('gcp-composer', 'Cloud Composer', 'gcp-composer', 'cloud composer'),
  gcp.plat('gcp-secrets', 'Secret Manager', 'gcp-secret-manager', 'secret manager'),
  // ── Azure
  az.compute('az-functions', 'Azure Functions', 'azure-functions', 'azure functions?|function apps?'),
  az.compute('az-appservice', 'App Service', 'azure-app-service', '(?:azure )?app services?'),
  az.data('az-cosmos', 'Cosmos DB', 'azure-cosmosdb', '(?:azure )?cosmos ?db'),
  az.data('az-blob', 'Blob Storage', 'azure-blob', '(?:azure )?blob storage|azure blobs?'),
  az.msg('az-servicebus', 'Service Bus', 'azure-service-bus', '(?:azure )?service bus'),
  az.msg('az-eventhubs', 'Event Hubs', 'azure-event-hub', '(?:azure )?event hubs?'),
  az.msg('az-eventgrid', 'Event Grid', 'azure-event-grid', '(?:azure )?event grid'),
  az.compute('az-aks', 'AKS', 'azure-aks', '(?:azure )?aks|azure kubernetes service'),
  az.api('az-apim', 'API Management', 'azure-apim', '(?:azure )?api management|apim'),
  az.edge('az-frontdoor', 'Front Door', 'azure-front-door', '(?:azure )?front door'),
  az.auth('az-entra', 'Entra ID', 'azure-ad', '(?:microsoft )?entra(?: id)?|azure ad|azure active directory'),
  az.data('az-sql', 'Azure SQL', 'azure-sql', 'azure sql(?: database)?'),
  az.data('az-redis', 'Azure Cache for Redis', 'azure-redis', 'azure cache(?: for redis)?'),
  az.plat('az-keyvault', 'Key Vault', 'azure-key-vault', '(?:azure )?key vault'),
  az.plat('az-monitor', 'Azure Monitor', 'azure-monitor', 'azure monitor'),
  az.plat('az-appinsights', 'Application Insights', 'azure-application-insights', 'application insights|app insights'),
  az.compute('az-logicapps', 'Logic Apps', 'azure-logic-apps', '(?:azure )?logic apps?'),
  az.compute('az-containerapps', 'Container Apps', 'azure-container-apps', '(?:azure )?container apps?'),
  az.edge('az-staticweb', 'Static Web Apps', 'azure-static-web-apps', '(?:azure )?static web apps?'),
  az.edge('az-cdn', 'Azure CDN', 'azure-cdn', 'azure cdn'),
  az.edge('az-appgw', 'Application Gateway', 'azure-application-gateway', '(?:azure )?application gateway'),
  az.data('az-synapse', 'Synapse Analytics', 'azure-synapse', '(?:azure )?synapse(?: analytics)?'),
  az.compute('az-datafactory', 'Data Factory', 'azure-data-factory', '(?:azure )?data factory'),
  az.compute('az-openai', 'Azure OpenAI', 'azure-openai', 'azure openai'),
  az.compute('az-vm', 'Virtual Machines', 'azure-vm', 'azure (?:virtual machines?|vms?)'),
  // ── platform products (any cloud)
  gen.data('postgres', 'PostgreSQL', 'postgres', 'postgres(?:ql)?'),
  gen.data('mysql', 'MySQL', 'database', 'my ?sql'),
  gen.data('mongodb', 'MongoDB', 'mongodb', 'mongo ?(?:db)?'),
  gen.data('redis', 'Redis', 'redis', 'redis'),
  gen.msg('kafka', 'Kafka', 'kafka', '(?:apache )?kafka'),
  gen.msg('rabbitmq', 'RabbitMQ', 'queue', 'rabbit ?mq'),
  gen.data('elasticsearch', 'Elasticsearch', 'search', 'elastic ?search'),
  gen.compute('kubernetes', 'Kubernetes', 'kubernetes', 'kubernetes|k8s'),
  gen.compute('docker', 'Docker', 'docker', 'docker'),
  gen.edge('nginx', 'NGINX', 'server', 'nginx'),
  gen.auth('auth0', 'Auth0', 'lock', 'auth0'),
  gen.auth('okta', 'Okta', 'lock', 'okta'),
  gen.data('snowflake', 'Snowflake', 'database', 'snowflake'),
  gen.plat('datadog', 'Datadog', 'metrics', 'datadog'),
  gen.plat('grafana', 'Grafana', 'grafana', 'grafana'),
  gen.plat('prometheus', 'Prometheus', 'prometheus', 'prometheus'),
  gen.plat('github', 'GitHub', 'github', 'github(?: actions)?'),
  // ── common nouns: a vendor's product when the prose is about that vendor
  { ...gen.api('api-gateway', 'API gateway', 'api', 'api[- ]?gateways?'),
    byVendor: { aws: { name: 'API Gateway', icon: 'aws-api-gateway' }, azure: { name: 'API Management', icon: 'azure-apim' } } },
  { ...gen.edge('cdn', 'CDN', 'cdn', 'cdns?'),
    byVendor: { aws: { name: 'CloudFront', icon: 'aws-cloudfront' }, azure: { name: 'Azure CDN', icon: 'azure-cdn' }, gcp: { name: 'Cloud CDN', icon: 'gcp-cdn' } } },
  { ...gen.edge('lb', 'Load balancer', 'gateway', 'load balancers?'),
    byVendor: { aws: { name: 'Application Load Balancer', icon: 'aws-alb' }, gcp: { name: 'Cloud Load Balancing', icon: 'gcp-load-balancing' } } },
  { ...gen.data('object-storage', 'Object storage', 'bucket', 'object storage|(?:storage )?buckets?'),
    byVendor: { aws: { name: 'S3', icon: 'aws-s3' }, gcp: { name: 'Cloud Storage', icon: 'gcp-storage' }, azure: { name: 'Blob Storage', icon: 'azure-blob' } } },
  gen.client('users', 'Users', 'users', '(?:end[- ]?)?users?|customers?|visitors?|shoppers?|people'),
  gen.client('browser', 'Web browser', 'browser', '(?:web )?browsers?'),
  gen.client('web-app', 'Web app', 'browser', 'web ?(?:apps?|sites?|front ?ends?|applications?|clients?)|front ?ends?|spa'),
  gen.client('mobile', 'Mobile app', 'mobile', 'mobile(?: apps?| clients?)?|ios apps?|android apps?'),
  gen.client('devices', 'Devices', 'antenna', '(?:iot )?devices?|sensors?'),
  gen.data('database', 'Database', 'database', 'databases?|db'),
  gen.data('cache', 'Cache', 'database', 'caches?'),
  gen.msg('queue', 'Message queue', 'queue', '(?:message |job |work )?queues?'),
  gen.api('api', 'API', 'api', 'rest api|apis?|back ?ends?'),
];

/** Common nouns that are also verbs ("caches", "queues"). */
const VERB_NOUNS = new Set(['cache', 'queue']);
/** "<qualifier> service|worker|server" — a component named by its job. */
const COMPONENT = /(?<![\w-])((?:[a-z][\w-]*\s+){1,2})(services?|workers?|servers?|microservices?)(?![\w-])/gi;
/** Words that cannot qualify a component name. */
const STOP = new Set(['a', 'an', 'the', 'and', 'or', 'which', 'that', 'who', 'to', 'from', 'into', 'in', 'on', 'by', 'with', 'via', 'of', 'for', 'its', 'their', 'our', 'each', 'every', 'is', 'are', 'calls', 'call', 'reads', 'writes', 'sends', 'uses', 'invokes', 'through', 'then', 'it', 'they', 'this', 'these', 'all', 'some', 'app', 'web', 'cloud', 'notification']);

const COMPILED = ENTRIES.map((e) => ({ e, re: new RegExp(`(?<![\\w-])(?:${e.re})(?![\\w-])`, 'gi') }));

/** Which cloud is this text about? The first vendor named, product or brand. */
export function serviceVendor(text: string): ServiceVendor {
  const t = text.toLowerCase();
  const said = (re: RegExp): number => { const m = re.exec(t); return m ? m.index : Infinity; };
  const at = {
    aws: said(/\b(aws|amazon web services|amazon)\b/),
    gcp: said(/\b(gcp|google cloud)\b/),
    azure: said(/\b(azure|microsoft)\b/),
  };
  // a product name says the vendor as plainly as the vendor's own name
  for (const m of findServices(text, 'generic')) {
    if (m.service.vendor !== 'generic' && m.start < at[m.service.vendor]) at[m.service.vendor] = m.start;
  }
  const best = (Object.entries(at) as [Exclude<ServiceVendor, 'generic'>, number][]).sort((a, b) => a[1] - b[1])[0];
  return best[1] < Infinity ? best[0] : 'generic';
}

export interface ServiceMention {
  start: number;
  end: number;
  /** the words as written */
  text: string;
  service: ServiceName;
}

const named = (e: Entry, vendor: ServiceVendor): ServiceName => {
  const v = vendor !== 'generic' ? e.byVendor?.[vendor] : undefined;
  return {
    key: v ? `${e.key}:${vendor}` : e.key,
    name: v?.name ?? e.name,
    icon: v?.icon ?? e.icon,
    vendor: v ? vendor : e.vendor,
    role: e.role,
    product: e.vendor !== 'generic' || !!v || !['users', 'browser', 'web-app', 'mobile', 'devices', 'database', 'cache', 'queue', 'api'].includes(e.key),
  };
};

/**
 * Every service named in `text`, left to right, overlaps resolved longest
 * first. `vendor` turns a common noun ("API gateway", "CDN") into that
 * vendor's product; omit it and it is read from the text.
 */
export function findServices(text: string, vendor?: ServiceVendor): ServiceMention[] {
  const v = vendor ?? serviceVendor(text);
  const hits: ServiceMention[] = [];
  for (const { e, re } of COMPILED) {
    re.lastIndex = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      if (!m[0]) { re.lastIndex++; continue; }
      // "App Service caches sessions", "the worker queues jobs": a verb, not a cache
      if (VERB_NOUNS.has(e.key) && /s$/i.test(m[0]) && /^\s+[a-z]/.test(text.slice(m.index + m[0].length))
        && !/^\s+(?:and|or|in|on|for|with|to|from|via|behind|that|which)\b/i.test(text.slice(m.index + m[0].length))) continue;
      hits.push({ start: m.index, end: m.index + m[0].length, text: m[0], service: named(e, v) });
    }
  }
  // a component the text names by its job: "the orders service", "a payment worker"
  COMPONENT.lastIndex = 0;
  for (let m = COMPONENT.exec(text); m; m = COMPONENT.exec(text)) {
    const words = m[1].trim().split(/\s+/);
    while (words.length && STOP.has(words[0].toLowerCase())) words.shift();
    if (!words.length || words.some((w) => STOP.has(w.toLowerCase()))) continue;
    const start = m.index + m[0].length - (words.join(' ').length + 1 + m[2].length);
    const caption = `${words.join(' ')} ${m[2].toLowerCase().replace(/s$/, '')}`;
    const name = caption[0].toUpperCase() + caption.slice(1);
    hits.push({
      start, end: m.index + m[0].length, text: text.slice(start, m.index + m[0].length),
      service: { key: `component:${name.toLowerCase().replace(/\s+/g, '-')}`, name, icon: 'server', vendor: 'generic', role: 'compute', product: false },
    });
  }
  hits.sort((a, b) => (b.end - b.start) - (a.end - a.start) || a.start - b.start);
  const kept: ServiceMention[] = [];
  for (const h of hits) if (!kept.some((k) => h.start < k.end && k.start < h.end)) kept.push(h);
  return kept.sort((a, b) => a.start - b.start);
}

/**
 * Does this caption name a service? A product name anywhere in it does
 * ("Orders table (DynamoDB)"); a common noun only when it is most of the
 * caption ("Database", "Message queue") and `common` allows it — "Check the
 * user's basket" is a step, not a Users tile.
 */
export function serviceForLabel(label: string, opts: { vendor?: ServiceVendor; common?: boolean } = {}): ServiceName | undefined {
  const text = (label ?? '').replace(/<br\s*\/?>/gi, ' ').replace(/\s+/g, ' ').trim();
  if (!text || text.length > 60) return undefined;
  const found = findServices(text, opts.vendor);
  const product = found.find((m) => m.service.product);
  if (product) return product.service;
  if (!opts.common || found.length !== 1) return undefined;
  const letters = (s: string): number => s.replace(/[^a-z0-9]/gi, '').length;
  return letters(found[0].text) >= 0.6 * letters(text) ? found[0].service : undefined;
}

/** True when the mark is a vendor or product mark, not a generic pictogram. */
export function isServiceMark(iconWord: string | undefined): boolean {
  if (!iconWord) return false;
  const r = resolveIcon(iconWord);
  if (!r) return false;
  // a vendor word whose mark has not loaded yet is still a service
  if (r.fallback) return /^(aws|gcp|google|azure)[- ]/i.test(iconWord.trim());
  return /^(cloud|simple|logos|aws[^:]*|azure|gcp):/.test(r.id);
}

/**
 * Shapes that mean something besides "this is a service": a person, a choice,
 * a container, a table, a lifeline, a stencil from a notation. A service mark
 * on one of these is decoration and the shape stays. Everything else — the
 * boxes an agent reaches for by habit (`process`, `rect`, `card`, `store`,
 * `database`, `component`, the network glyphs) — becomes the tile.
 */
const KEEPS_ITS_SHAPE = /^(cloudTile|icon|image|text|person|actor|umlActor|decision|gate|group|lane|plane|pool|figure|fig[A-Z]\w*|lifeline|activation|fragment|table|uml\w*|bpmn\w*|erd\w*|note|start|end|junction|smallCircle|doubleCircle|forkBar|brace\w*)$/;

/**
 * The shape a node carrying `iconWord` should have. A service mark with no
 * shape asked for, or with a plain box, is a `cloudTile`; `keepShape` is the
 * agent saying "I really want the box".
 */
export function serviceTileKind(kind: ShapeKind | undefined, iconWord: string | undefined, keepShape = false): ShapeKind | undefined {
  if (!iconWord) return kind;
  if (!kind) return 'cloudTile';
  if (keepShape || KEEPS_ITS_SHAPE.test(kind)) return kind;
  return isServiceMark(iconWord) ? 'cloudTile' : kind;
}

/** For tests and catalogues: every service the vocabulary knows. */
export const SERVICE_NAMES: readonly ServiceName[] = ENTRIES.map((e) => named(e, 'generic'));

export interface TileOptions {
  /** node id → icon word, for nodes whose mark was given explicitly (Mermaid `@{ icon: … }`) */
  icons?: Record<string, string>;
  /**
   * Also tile nodes whose caption names a service — but only on a drawing
   * that is about services: at least `minProducts` captions naming a product
   * (default 2). A flowchart with one step called "Save to S3" stays a flowchart.
   */
  auto?: boolean;
  minProducts?: number;
}

/**
 * Turn the service nodes of a finished document into service tiles, in place:
 * kind, mark, the tile's own size about the same centre, and none of the box
 * paint. Returns the ids changed. Shapes that mean something besides "this is
 * a service" keep their shape (`serviceTileKind`). The caller re-lays the
 * drawing out: a tile is not the size of the box it replaces.
 */
export function tileServices(
  doc: { nodes: Record<string, DNode> },
  opts: TileOptions = {},
  size: [number, number] = [148, 164],
): string[] {
  const nodes = Object.values(doc.nodes);
  const caption = (n: DNode): string => `${n.text ?? ''}`.trim();
  const vendor = serviceVendor(nodes.map(caption).join('. '));
  const wanted = new Map<string, string>();
  for (const [id, word] of Object.entries(opts.icons ?? {})) if (doc.nodes[id] && resolveIcon(word)) wanted.set(id, word);
  if (opts.auto) {
    const candidates = nodes.filter((n) => !KEEPS_ITS_SHAPE.test(n.kind) && !n.image);
    const products = candidates.filter((n) => serviceForLabel(caption(n), { vendor })?.product);
    if (products.length >= (opts.minProducts ?? 2)) {
      // On a cloud chart a common noun is that cloud's service ("API gateway"
      // on an AWS chart is API Gateway); on a vendor-neutral chart only the
      // products get marks — a "Pricing service" box stays a box rather than
      // becoming a tile with a generic server glyph.
      for (const n of candidates) {
        if (wanted.has(n.id)) continue;
        const s = serviceForLabel(caption(n), { vendor, common: vendor !== 'generic' });
        if (s && !s.key.startsWith('component:') && resolveIcon(s.icon)) wanted.set(n.id, s.icon);
      }
    }
  }
  const changed: string[] = [];
  for (const [id, word] of wanted) {
    const n = doc.nodes[id];
    if (KEEPS_ITS_SHAPE.test(n.kind) && n.kind !== 'icon' && n.kind !== 'cloudTile') continue;
    const mark = resolveIcon(word)!;
    const cx = n.x + n.w / 2, cy = n.y + n.h / 2;
    n.kind = 'cloudTile';
    n.styleKey = 'cloudTile';
    n.w = size[0]; n.h = size[1];
    n.x = Math.round(cx - n.w / 2); n.y = Math.round(cy - n.h / 2);
    n.image = { src: mark.src, fit: 'contain', alt: mark.name, naturalW: 24, naturalH: 24 };
    n.meta = { ...(n.meta ?? {}), iconWord: word, iconId: mark.id };
    if (n.style) {
      const { fill: _f, stroke: _s, strokeWidth: _w, fillGradient: _g, ...rest } = n.style;
      if (Object.keys(rest).length) n.style = rest; else delete n.style;
    }
    changed.push(id);
  }
  return changed;
}
