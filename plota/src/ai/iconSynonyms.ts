/**
 * Cross-cloud synonym, acronym, and typo-tolerance expansion for icon search.
 * Inspired by ArkDraw's `src/search/synonyms.ts`.
 *
 * Keeps direct matches highest-ranked while allowing queries like "vnet",
 * "k8s", "vm", "blob", "dwh", or "lamda" to resolve across AWS/Azure/GCP/K8s.
 */

export const ICON_SYNONYM_GROUPS: readonly (readonly string[])[] = [
  ['aws', 'amazon web services'],
  ['gcp', 'google cloud', 'google cloud platform'],
  ['azure', 'microsoft azure'],
  ['oci', 'oracle cloud'],
  ['vnet', 'virtual network', 'vpc', 'virtual private cloud', 'vcn', 'network'],
  ['subnet', 'subnetwork'],
  ['lb', 'load balancer', 'elb', 'alb', 'nlb', 'application gateway', 'front door', 'cloud load balancing'],
  ['dns', 'route 53', 'route53', 'cloud dns', 'dns zone'],
  ['cdn', 'content delivery network', 'cloudfront', 'cloud cdn', 'edge'],
  ['waf', 'web application firewall', 'firewall', 'cloud armor', 'shield', 'nsg', 'security group'],
  ['vpn', 'virtual private network', 'vpn gateway'],
  ['nat', 'nat gateway'],
  ['igw', 'internet gateway', 'gateway'],
  ['peering', 'vpc peering', 'vnet peering', 'transit gateway', 'tgw'],
  ['apigw', 'api gateway', 'api management', 'apim', 'apigee'],
  ['privatelink', 'private link', 'private endpoint', 'private service connect'],
  ['vm', 'virtual machine', 'ec2', 'compute engine', 'gce', 'instance', 'server', 'compute'],
  ['asg', 'auto scaling', 'autoscaling', 'vmss', 'scale set', 'mig'],
  ['serverless', 'faas', 'lambda', 'lamda', 'azure functions', 'function app', 'cloud functions', 'cloud run'],
  ['k8s', 'kubernetes', 'kube', 'eks', 'aks', 'gke', 'oke', 'cluster'],
  ['container', 'containers', 'docker', 'ecs', 'fargate', 'aci', 'cloud run', 'container apps'],
  ['registry', 'ecr', 'acr', 'artifact registry', 'gcr'],
  ['s3', 'bucket', 'object storage', 'blob', 'blob storage', 'storage account', 'gcs', 'cloud storage'],
  ['ebs', 'disk', 'block storage', 'managed disk', 'persistent disk', 'volume', 'ssd'],
  ['efs', 'file storage', 'fsx', 'azure files', 'filestore', 'nfs'],
  ['glacier', 'archive', 'cold storage', 'backup'],
  ['db', 'database', 'rdbms', 'sql', 'relational database'],
  ['rds', 'aurora', 'azure sql', 'cloud sql', 'alloydb', 'postgres', 'postgress', 'postgresql', 'mysql', 'mariadb'],
  ['nosql', 'dynamodb', 'ddb', 'cosmos', 'cosmosdb', 'firestore', 'mongodb', 'bigtable'],
  ['cache', 'redis', 'memcached', 'elasticache', 'memorystore', 'azure cache'],
  ['dwh', 'data warehouse', 'redshift', 'bigquery', 'synapse', 'snowflake'],
  ['search', 'elasticsearch', 'opensearch', 'ai search'],
  ['queue', 'mq', 'sqs', 'service bus', 'rabbitmq', 'amazon mq'],
  ['pubsub', 'pub/sub', 'sns', 'topic', 'notification', 'event grid', 'eventarc'],
  ['stream', 'streaming', 'kinesis', 'event hubs', 'kafka', 'msk', 'dataflow'],
  ['eventbridge', 'event bus', 'events'],
  ['workflow', 'step functions', 'logic apps', 'composer', 'airflow'],
  ['etl', 'glue', 'data factory', 'dataproc', 'pipeline'],
  ['iam', 'identity', 'entra', 'azure ad', 'active directory', 'ram'],
  ['secrets', 'vault', 'secrets manager', 'key vault', 'secret manager', 'kms'],
  ['logs', 'logging', 'monitoring', 'cloudwatch', 'cloud monitoring', 'log analytics', 'prometheus', 'grafana'],
  ['ai', 'ml', 'machine learning', 'bedrock', 'sagemaker', 'vertex ai', 'openai', 'llm'],
  ['user', 'users', 'client', 'browser', 'customer', 'mobile'],
  ['internet', 'globe', 'web', 'www'],
];

const TERM_TO_SYNONYMS = new Map<string, string[]>();
for (const group of ICON_SYNONYM_GROUPS) {
  for (const phrase of group) {
    const existing = TERM_TO_SYNONYMS.get(phrase) ?? [];
    for (const alt of group) {
      if (alt !== phrase && !existing.includes(alt)) existing.push(alt);
    }
    TERM_TO_SYNONYMS.set(phrase, existing);
  }
}

/** Return synonym expansions for a single normalised term or whole phrase. */
export function synonymsFor(term: string): string[] {
  const clean = term.trim().toLowerCase();
  return TERM_TO_SYNONYMS.get(clean) ?? [];
}
