/**
 * Cloud resource types → the product they are, its icon word and its role.
 *
 * Every IaC dialect names the same product differently (Terraform
 * `aws_lambda_function`, CloudFormation `AWS::Lambda::Function`, CDK
 * `lambda.Function`, Pulumi `aws.lambda.Function`), so each type is first
 * reduced to a provider-less slug (`lambda_function`) and matched once here.
 *
 * `role` decides how a resource is drawn: `tile` (a service), `frame` (a
 * container: VPC, subnet, resource group), `glue` (wiring that becomes an
 * edge between the two things it joins: an event source mapping, an API
 * integration, a subscription) or `hide` (IAM policies, rules, versions:
 * real but noise on an architecture page).
 */
import type { CloudProvider, CloudResource } from './model.ts';

export type Tier = 'edge' | 'api' | 'compute' | 'integration' | 'data' | 'security' | 'ops' | 'network';

export interface CatalogEntry {
  service: string;
  icon?: string;
  tier: Tier;
  role: 'tile' | 'frame' | 'glue' | 'hide';
  container?: CloudResource['container'];
}

type Row = [RegExp, CatalogEntry];
const t = (service: string, icon: string | undefined, tier: Tier): CatalogEntry => ({ service, ...(icon ? { icon } : {}), tier, role: 'tile' });
const frame = (service: string, container: CloudResource['container'], icon?: string): CatalogEntry => ({ service, ...(icon ? { icon } : {}), tier: 'network', role: 'frame', container });
const glue: CatalogEntry = { service: 'wiring', tier: 'integration', role: 'glue' };
const hide: CatalogEntry = { service: 'detail', tier: 'ops', role: 'hide' };

const AWS: Row[] = [
  // wiring first: these name the two things they connect
  [/^lambda_(event_source_mapping|eventsourcemapping|permission|function_url|functionurl|alias|layer|layer_version|version|function_event_invoke_config)/, glue],
  [/^(apigatewayv2|api_gateway|apigateway)_(integration|route|stage|deployment|method|resource|authorizer|integration_response|method_response|api_mapping|domain_name|base_path_mapping|vpc_link)/, glue],
  [/^sns_topic_subscription|^sns_subscription|^s3_bucket_notification|^cloudwatch_event_target|^events?_(target|rule_target)|^lb_listener|^lb_target_group|^alb_listener|^alb_target_group|^elasticloadbalancingv2_(listener|targetgroup)|^pipes_pipe/, glue],
  [/^(iam|cognito_identity_pool_roles)|^s3_bucket_(policy|versioning|public_access|server_side|acl|lifecycle|ownership|cors|website|logging)|^s3_bucketpolicy|^security_group|^vpc_security_group|^ec2_securitygroup|^route_table|^route$|^ec2_route|^network_acl|^main_route|^db_subnet_group|^rds_dbsubnetgroup|^elasticache_subnet_group|^cloudwatch_log_group|^logs_loggroup|^kms_alias|^ssm_parameter|^cloudwatch_metric_alarm|^cloudwatch_alarm|^eip|^ec2_eip|^ecr_lifecycle|^acm_certificate_validation|^route53_record|^route53_recordset|^vpc_endpoint|^ec2_vpcendpoint|^appautoscaling|^applicationautoscaling|^cloudwatch_dashboard|^key_pair|^launch_template|^ec2_launchtemplate|^ecs_task_definition|^ecs_taskdefinition|^ecs_cluster_capacity|^cloudformation|^sqs_queue_policy|^sqs_queuepolicy|^sns_topic_policy|^sns_topicpolicy|^lambda_layerversion|^default_|^flow_log|^subnet_route|^ec2_subnetroutetable|^internet_gateway_attachment|^ec2_vpcgatewayattachment|^dynamodb_table_item/, hide],
  [/^vpc$|^ec2_vpc$|^default_vpc/, frame('VPC', 'vpc', 'aws-vpc')],
  [/^subnet$|^ec2_subnet$/, frame('Subnet', 'subnet')],
  [/^(serverless_function|lambda_function|lambda_nodejs_nodejsfunction|lambda_python_pythonfunction|lambda_go_gofunction|lambda_dockerimagefunction|lambda_singletonfunction|nodejsfunction|pythonfunction)/, t('AWS Lambda', 'aws-lambda', 'compute')],
  [/^(serverless_api|serverless_httpapi|api_gateway_rest_api|apigatewayv2_api|apigateway_restapi|apigateway_lambdarestapi|apigateway_specrestapi|apigatewayv2_httpapi|apigatewayv2_websocketapi|aws_apigatewayv2_alpha_httpapi|apigateway_.*api$)/, t('API Gateway', 'aws-api-gateway', 'api')],
  [/^(cloudfront_distribution|cloudfront_.*distribution)/, t('CloudFront', 'aws-cloudfront', 'edge')],
  [/^(route53_zone|route53_hostedzone|route53_publichostedzone|route53_.*zone)/, t('Route 53', 'aws-route53', 'edge')],
  [/^(wafv2_web_acl|waf_web_acl|wafv2_webacl|waf_)/, t('AWS WAF', 'aws-waf', 'edge')],
  [/^(lb$|alb$|elb$|lb_load_balancer|elasticloadbalancingv2_loadbalancer|elasticloadbalancingv2_applicationloadbalancer|elasticloadbalancingv2_networkloadbalancer|elasticloadbalancing_loadbalancer)/, t('Load Balancer', 'aws-alb', 'edge')],
  [/^(ecs_service|ecs_fargateservice|ecs_ec2service|ecs_patterns_.*service)/, t('ECS Service', 'aws-ecs', 'compute')],
  [/^(ecs_cluster)/, t('ECS Cluster', 'aws-ecs', 'compute')],
  [/^(eks_cluster|eks_|eks_cluster)/, t('Amazon EKS', 'aws-eks', 'compute')],
  [/^(instance$|ec2_instance|autoscaling_group|autoscaling_autoscalinggroup)/, t('Amazon EC2', 'aws-ec2', 'compute')],
  [/^(batch_)/, t('AWS Batch', 'aws-batch', 'compute')],
  [/^(apprunner_service)/, t('App Runner', 'aws-ecs', 'compute')],
  [/^(amplify_app)/, t('AWS Amplify', 'aws-amplify', 'edge')],
  [/^(sfn_state_machine|stepfunctions_statemachine|stepfunctions_)/, t('Step Functions', 'aws-step-functions', 'integration')],
  [/^(sqs_queue)/, t('Amazon SQS', 'aws-sqs', 'integration')],
  [/^(sns_topic)/, t('Amazon SNS', 'aws-sns', 'integration')],
  [/^(cloudwatch_event_rule|events_rule|cloudwatch_event_bus|events_eventbus|scheduler_schedule)/, t('EventBridge', 'aws-eventbridge', 'integration')],
  [/^(kinesis_|kinesisfirehose)/, t('Kinesis', 'aws-kinesis', 'integration')],
  [/^(msk_cluster|msk_)/, t('Amazon MSK', 'aws-msk', 'integration')],
  [/^(appsync_graphql_api|appsync_graphqlapi)/, t('AppSync', 'aws-appsync', 'api')],
  [/^(dynamodb_table|dynamodb_)/, t('DynamoDB', 'aws-dynamodb', 'data')],
  [/^(rds_cluster|rds_dbcluster|rds_databasecluster|rds_serverlesscluster)/, t('Aurora', 'aws-aurora', 'data')],
  [/^(db_instance|rds_dbinstance|rds_databaseinstance|rds_)/, t('Amazon RDS', 'aws-rds', 'data')],
  [/^(elasticache_|memorydb_)/, t('ElastiCache', 'aws-elasticache', 'data')],
  [/^(opensearch_domain|elasticsearch_domain|opensearchservice_domain)/, t('OpenSearch', 'aws-opensearch', 'data')],
  [/^(redshift_)/, t('Redshift', 'aws-redshift', 'data')],
  [/^(s3_bucket$|s3_bucketv2|s3_bucket)/, t('Amazon S3', 'aws-s3', 'data')],
  [/^(efs_file_system|efs_filesystem)/, t('Amazon EFS', 'aws-efs', 'data')],
  [/^(glue_)/, t('AWS Glue', 'aws-glue', 'data')],
  [/^(athena_)/, t('Athena', 'aws-athena', 'data')],
  [/^(cognito_user_pool$|cognito_userpool$|cognito_user_pool)/, t('Cognito', 'aws-cognito', 'security')],
  [/^(secretsmanager_secret$|secretsmanager_secret)/, t('Secrets Manager', 'aws-secrets-manager', 'security')],
  [/^(kms_key)/, t('AWS KMS', 'aws-kms', 'security')],
  [/^(acm_certificate|certificatemanager_)/, t('ACM', 'aws-certificate-manager', 'security')],
  [/^(ecr_repository)/, t('Amazon ECR', 'aws-ecr', 'ops')],
  [/^(ses_)/, t('Amazon SES', 'aws-ses', 'integration')],
  [/^(sagemaker_)/, t('SageMaker', 'aws-sagemaker', 'compute')],
  [/^(bedrock)/, t('Bedrock', 'aws-bedrock', 'compute')],
  [/^(nat_gateway|ec2_natgateway)/, t('NAT Gateway', 'aws-nat-gateway', 'network')],
  [/^(internet_gateway|ec2_internetgateway)/, t('Internet Gateway', 'aws-internet-gateway', 'network')],
];

const AZURE: Row[] = [
  [/^(role_assignment|authorization_roleassignments|key_vault_access_policy|keyvault_vaults_accesspolicies|.*_diagnostic_setting|insights_diagnosticsettings|network_security_group|network_networksecuritygroups|subnet_network_security_group|.*_firewall_rule|.*_firewallrules|.*_virtual_network_rule|key_vault_secret|keyvault_vaults_secrets|app_service_plan|service_plan|web_serverfarms|.*_config$|web_sites_config|monitor_|private_dns|network_privatednszones|private_endpoint|network_privateendpoints|public_ip|network_publicipaddresses|storage_container|storage_storageaccounts_blobservices|cosmosdb_sql_container|documentdb_databaseaccounts_sqldatabases|mssql_database$|sql_servers_databases|.*_sqldatabases|servicebus_queue_authorization|.*_authorization_rule|eventhub_namespace_authorization|user_assigned_identity|managedidentity_)/, hide],
  [/^(servicebus_queue|servicebus_namespaces_queues|servicebus_topic|servicebus_namespaces_topics|eventhub$|eventhub_namespaces_eventhubs|storage_queue)/, glue],
  [/^(resource_group|resources_resourcegroups)$/, frame('Resource group', 'resource-group')],
  [/^(virtual_network|network_virtualnetworks)$/, frame('Virtual network', 'vpc', 'azure-vnet')],
  [/^(subnet|network_virtualnetworks_subnets)$/, frame('Subnet', 'subnet')],
  [/^(linux_function_app|windows_function_app|function_app|web_sites_functionapp)/, t('Azure Functions', 'azure-functions', 'compute')],
  [/^(linux_web_app|windows_web_app|app_service$|web_sites$|web_app)/, t('App Service', 'azure-app-service', 'compute')],
  [/^(static_web_app|static_site|web_staticsites)/, t('Static Web Apps', 'azure-static-web-apps', 'edge')],
  [/^(container_app$|app_containerapps|container_app)/, t('Container Apps', 'azure-container-apps', 'compute')],
  [/^(kubernetes_cluster|containerservice_managedclusters)/, t('Azure AKS', 'azure-aks', 'compute')],
  [/^(linux_virtual_machine|windows_virtual_machine|virtual_machine|compute_virtualmachines)/, t('Virtual Machine', 'azure-vm', 'compute')],
  [/^(container_registry|containerregistry_registries)/, t('Container Registry', 'azure-container-registry', 'ops')],
  [/^(api_management|apimanagement_service)/, t('API Management', 'azure-apim', 'api')],
  [/^(application_gateway|network_applicationgateways)/, t('Application Gateway', 'azure-application-gateway', 'edge')],
  [/^(frontdoor|cdn_frontdoor|cdn_profiles|network_frontdoors)/, t('Front Door', 'azure-front-door', 'edge')],
  [/^(cdn_)/, t('Azure CDN', 'azure-cdn', 'edge')],
  [/^(mssql_server|sql_server|sql_servers$)/, t('Azure SQL', 'azure-sql', 'data')],
  [/^(postgresql_|dbforpostgresql_)/, t('PostgreSQL', 'azure-postgres', 'data')],
  [/^(cosmosdb_account|documentdb_databaseaccounts$)/, t('Cosmos DB', 'azure-cosmosdb', 'data')],
  [/^(redis_cache|cache_redis)/, t('Azure Cache for Redis', 'azure-redis', 'data')],
  [/^(storage_account|storage_storageaccounts$)/, t('Storage Account', 'azure-storage', 'data')],
  [/^(servicebus_namespace|servicebus_namespaces$)/, t('Service Bus', 'azure-service-bus', 'integration')],
  [/^(eventhub_namespace|eventhub_namespaces$)/, t('Event Hubs', 'azure-event-hub', 'integration')],
  [/^(eventgrid_|eventgrid)/, t('Event Grid', 'azure-event-grid', 'integration')],
  [/^(logic_app|logic_workflows)/, t('Logic Apps', 'azure-logic-apps', 'integration')],
  [/^(key_vault$|keyvault_vaults$)/, t('Key Vault', 'azure-key-vault', 'security')],
  [/^(application_insights|insights_components)/, t('Application Insights', 'azure-app-insights', 'ops')],
  [/^(log_analytics_workspace|operationalinsights_workspaces)/, t('Log Analytics', 'azure-log-analytics', 'ops')],
];

const GCP: Row[] = [
  [/^(project_iam|.*_iam_member|.*_iam_binding|.*_iam_policy|service_account|compute_firewall|cloud_run_service_iam|cloud_run_v2_service_iam|storage_bucket_iam|storage_bucket_object|sql_database$|sql_user|compute_router|compute_global_address|project_service|secret_manager_secret_version|pubsub_subscription_iam|pubsub_topic_iam|vpc_access_connector|compute_backend_bucket|compute_url_map|compute_target_https_proxy|compute_target_http_proxy|compute_managed_ssl_certificate|cloudfunctions2?_function_iam)/, hide],
  [/^(pubsub_subscription|eventarc_trigger|cloud_scheduler_job|cloudscheduler_job|compute_backend_service|compute_region_network_endpoint_group)/, glue],
  [/^(compute_network|compute_networks)$/, frame('VPC network', 'vpc', 'gcp-vpc')],
  [/^(compute_subnetwork|compute_subnetworks)$/, frame('Subnet', 'subnet')],
  [/^(cloud_run_service|cloud_run_v2_service|cloudrun_service|cloudrunv2_service)/, t('Cloud Run', 'gcp-run', 'compute')],
  [/^(cloudfunctions_function|cloudfunctions2_function|cloudfunctionsv2_function|cloudfunctions_)/, t('Cloud Functions', 'gcp-functions', 'compute')],
  [/^(container_cluster|container_node_pool)/, t('GKE', 'gcp-gke', 'compute')],
  [/^(compute_instance|compute_instance_template|compute_instance_group)/, t('Compute Engine', 'gcp-compute', 'compute')],
  [/^(app_engine)/, t('App Engine', 'gcp-run', 'compute')],
  [/^(compute_global_forwarding_rule|compute_forwarding_rule)/, t('Cloud Load Balancing', 'gcp-lb', 'edge')],
  [/^(api_gateway_api|apigateway_api|api_gateway_gateway)/, t('API Gateway', 'gcp-lb', 'api')],
  [/^(sql_database_instance|sql_databaseinstance|sqladmin_instance)/, t('Cloud SQL', 'gcp-sql', 'data')],
  [/^(spanner_)/, t('Spanner', 'gcp-spanner', 'data')],
  [/^(firestore_|datastore_)/, t('Firestore', 'gcp-firestore', 'data')],
  [/^(redis_instance)/, t('Memorystore', 'gcp-memorystore', 'data')],
  [/^(bigquery_dataset|bigquery_table|bigquery_)/, t('BigQuery', 'gcp-bigquery', 'data')],
  [/^(storage_bucket)/, t('Cloud Storage', 'gcp-storage', 'data')],
  [/^(pubsub_topic)/, t('Pub/Sub', 'gcp-pubsub', 'integration')],
  [/^(cloud_tasks_queue|cloudtasks_queue)/, t('Cloud Tasks', 'gcp-cloud-tasks', 'integration')],
  [/^(secret_manager_secret)/, t('Secret Manager', 'gcp-secret-manager', 'security')],
  [/^(artifact_registry_repository)/, t('Artifact Registry', 'gcp-artifact-registry', 'ops')],
];

const ROWS: Record<CloudProvider, Row[]> = { aws: AWS, azure: AZURE, gcp: GCP };

/** `aws_lambda_function` / `AWS::Lambda::Function` / `Microsoft.Web/sites` → provider + slug. */
export function typeSlug(type: string): { provider?: CloudProvider; slug: string } {
  const s = type.trim();
  let m = /^(aws|azurerm|azuread|google|google-beta)_(.+)$/.exec(s);
  if (m) return { provider: m[1] === 'aws' ? 'aws' : m[1].startsWith('google') ? 'gcp' : 'azure', slug: m[2].toLowerCase() };
  m = /^(AWS|Alexa)::(\w+)::(\w+)/.exec(s);
  if (m) return { provider: 'aws', slug: `${m[2]}_${m[3]}`.toLowerCase() };
  m = /^Microsoft\.([\w.]+)\/([\w/]+?)(?:@.*)?$/.exec(s);
  if (m) return { provider: 'azure', slug: `${m[1].replace(/\./g, '')}_${m[2].replace(/\//g, '_')}`.toLowerCase() };
  m = /^(aws|azure|azure_native|azurenative|azure-native|gcp|google)\.(\w+)\.(\w+)$/.exec(s);
  if (m) {
    const p: CloudProvider = m[1] === 'aws' ? 'aws' : m[1].startsWith('az') ? 'azure' : 'gcp';
    return { provider: p, slug: `${m[2]}_${pulumiType(m[3])}`.toLowerCase() };
  }
  return { slug: s.toLowerCase().replace(/[^a-z0-9]+/g, '_') };
}

/** Pulumi classes are CamelCase (`BucketV2`, `FunctionApp`): snake them the way Terraform names the same thing. */
const pulumiType = (c: string): string => c.replace(/([a-z0-9])([A-Z])/g, '$1_$2');

/** What a resource type is. Undefined: not a known product (drawn as a plain box only when referenced). */
export function catalogEntry(provider: CloudProvider, slug: string): CatalogEntry | undefined {
  const candidates = [slug, slug.replace(/_/g, '')];
  for (const [re, e] of ROWS[provider]) if (candidates.some((c) => re.test(c))) return e;
  return undefined;
}

/** Azure `Microsoft.Web/sites` is a web app or a function app by its `kind`. */
export function azureSiteEntry(kind: string | undefined): CatalogEntry {
  return /functionapp/i.test(kind ?? '') ? t('Azure Functions', 'azure-functions', 'compute') : t('App Service', 'azure-app-service', 'compute');
}

/** Tier order, left to right on a page. */
export const TIER_ORDER: Tier[] = ['edge', 'api', 'compute', 'integration', 'data', 'security', 'ops', 'network'];

export const TIER_LABEL: Record<Tier, string> = {
  edge: 'Edge', api: 'API', compute: 'Compute', integration: 'Messaging', data: 'Data', security: 'Security', ops: 'Operations', network: 'Network',
};

/** Global (not regional) AWS services: drawn outside the region frame. */
export const AWS_GLOBAL = new Set(['CloudFront', 'Route 53', 'AWS WAF', 'ACM']);

/** Generic icon words for components (all resolve in the bundled catalogue). */
export function componentIcon(type: string, tech = ''): string | undefined {
  const s = tech.toLowerCase();
  if (/postgres/.test(s)) return 'postgres';
  if (/mongo/.test(s)) return 'mongodb';
  if (/redis|valkey/.test(s)) return 'redis';
  if (/kafka|redpanda/.test(s)) return 'kafka';
  if (/grafana/.test(s)) return 'grafana';
  if (/prometheus/.test(s)) return 'prometheus';
  if (/python|django|flask|fastapi/.test(s) && (type === 'service' || type === 'worker' || type === 'web')) return 'python';
  switch (type) {
    case 'database': return 'database';
    case 'cache': return 'cache';
    case 'queue': case 'stream': return 'queue';
    case 'storage': return 'bucket';
    case 'search': return 'search';
    case 'external': return 'globe';
    case 'user': return 'users';
    case 'gateway': return 'network';
    case 'job': return 'cron';
    case 'cli': return 'lucide:terminal';
    case 'library': return 'package';
    default: return undefined;
  }
}
