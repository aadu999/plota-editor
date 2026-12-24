/**
 * Offline AWS / Azure / Google Cloud marks — the real ones.
 *
 * ## What the user reported, and what was actually wrong
 *
 * "i did not like these icons (which you added Cloud · AWS / Azure / Google
 * Cloud) for template — why isn't it using the iconify icons for template".
 *
 * They were right. The previous tier shipped **no vendor artwork at all**: 45
 * of its 59 entries were a rounded square in the vendor's brand colour with an
 * interchangeable Lucide glyph. Rendered at the real panel width (228 px: the
 * `--w-left: 291px` left panel minus rail, border and scroll padding) that came
 * out as **32 near-identical orange squares**, and **48 of the 59 captions were
 * clipped** — the AWS group read "Amazon …" thirteen times over.
 *
 * The reasoning behind that design was half right. Simple Icons *did* withdraw
 * its AWS and Azure marks (`ls node_modules/simple-icons/icons | grep -iE
 * 'aws|amazon|azure'` → no matches). But that is a fact about one package, not
 * about the world:
 *
 *  - **`@iconify-json/logos`, CC0-1.0** carries **65 real AWS service marks**
 *    (`Object.keys(icons).filter(n => n.startsWith('aws')).length` → 65), plus
 *    `google-cloud`, `google-cloud-run`, `google-cloud-functions`, `firebase`,
 *    `kubernetes` and `azure`.
 *  - **`@iconify-json/devicon`, MIT** adds `azuresqldatabase`, `cosmosdb`,
 *    `azuredatafactory` and `azuredevops`.
 *
 * Both are devDependencies. `build-catalog.mjs` reads their `icons.json` and
 * bakes the referenced marks into `./cloudArt.ts` at build time, so the answer
 * to "why isn't it using the iconify icons" is now: it is — inlined, which also
 * means **zero network requests at runtime** and a build that still works from
 * `file://`. Measured: 0 requests, same as the tier this replaces.
 *
 * ## Where a real mark genuinely does not exist
 *
 * Azure's per-service architecture icons are not in any permissively licensed
 * set — checked across `logos`, `devicon`, `skill-icons` and `vscode-icons`,
 * none of which carries Blob Storage, Functions, Service Bus, Event Hubs, CDN,
 * API Management, Key Vault, Entra ID or Monitor. Those (and Cloud SQL, Cloud
 * Load Balancing, Google Cloud IAM, SageMaker, IoT Core) fall back to a
 * **vendor-badge tile**: a light plate carrying a service glyph in the vendor's
 * ink *and the vendor's own real mark* badged in the corner. That is still real
 * artwork identifying the vendor, and each tile's glyph differs, so the failure
 * mode the user hit — a wall of interchangeable squares — cannot recur.
 *
 * ## AWS: the official Architecture Icons
 *
 * AWS is no longer drawn from the `logos` set. AWS publishes its own
 * Architecture Icons for exactly this use — customers and partners drawing
 * architecture diagrams (aws.amazon.com/architecture/icons) — and the package
 * (release 07312026) is vendored under `vendor/aws-architecture-icons/` and
 * baked by `build-catalog.mjs`: **302 services, 466 resources, 15 group icons
 * and 26 category icons**, 809 in all, grouped in the panel by AWS's own
 * categories. Every `aws-…` word resolves to one of them — the hand-written
 * block below for the words the app itself emits, and one generated spec per
 * icon for the rest (`AWS_SPECS`). Three services AWS has retired and no
 * longer draws (CodeStar, Mobile Hub, OpsWorks) keep their `logos` mark, so no
 * AWS word falls back to a vendor-badge tile any more; only a word naming no
 * AWS icon at all (`aws-nonesuch`) still gets one.
 *
 * Most of that artwork is loaded on demand — `awsArtStore.ts` explains the
 * split and what a caller sees before it arrives.
 *
 * Coverage over the 44 vendor words `src/ai/builders.ts` can emit: AWS 21/21
 * on the official artwork; Google Cloud 7/10 and Azure 3/13 real marks, the
 * rest vendor-badge tiles as before. `CLOUD_COVERAGE` recomputes the counts
 * and `tests/iconCloudMarks.test.mjs` asserts them.
 *
 * Vendor names are used nominatively, to identify the service. Licences and
 * AWS's terms: see ./LICENSES.md.
 */
import { ICONS } from './catalog.ts';
import { CLOUD_ART } from './cloudArt.ts';
import { AWS_CATEGORY_LABEL, AWS_ICONS } from './awsIndex.ts';
import type { AwsIcon } from './awsIndex.ts';
import { awsArt, loadAwsArt } from './awsArtStore.ts';
import type { IconEntry } from './types.ts';

export type CloudVendor = 'aws' | 'azure' | 'gcp';

/** Vendor brand colours, as each vendor publishes them. */
export const VENDOR_COLOUR: Record<CloudVendor, string> = {
  aws: '#FF9900',
  azure: '#0078D4',
  gcp: '#4285F4',
};

/**
 * Plate and ink for a vendor-badge tile.
 *
 * The old tile put a white glyph on saturated brand colour; at the 22 px the
 * panel draws, a 1.9 stroke scaled to 16/24 measured 1.27 px and greyed out.
 * A dark ink on a light tint holds contrast at any size, and leaves the corner
 * free for the vendor's real mark.
 */
const VENDOR_PLATE: Record<CloudVendor, { tint: string; ink: string; mark: string }> = {
  aws: { tint: '#FFF1DE', ink: '#232F3E', mark: 'logos:aws' },
  azure: { tint: '#E3F0FB', ink: '#0F5EA8', mark: 'logos:azure' },
  gcp: { tint: '#E8F0FE', ink: '#174EA6', mark: 'logos:google-cloud' },
};

export const VENDOR_LABEL: Record<CloudVendor, string> = {
  aws: 'AWS', azure: 'Azure', gcp: 'Google Cloud',
};

/**
 * Prefixes a user or a model might type for each vendor. Order matters only in
 * that the first spelling registered for a bare service name wins.
 */
const VENDOR_PREFIXES: Record<CloudVendor, string[]> = {
  aws: ['aws', 'amazon', 'amazonaws'],
  azure: ['azure', 'microsoft-azure', 'microsoftazure', 'ms'],
  gcp: ['gcp', 'google-cloud', 'googlecloud', 'google'],
};

interface Spec {
  /** the canonical word, e.g. `aws-s3` */
  word: string;
  vendor: CloudVendor;
  /** the service's full name, used for the node caption and the tooltip */
  name: string;
  /**
   * What the icon grid prints under the tile: the *service* name without the
   * vendor prefix. Measured reason: at 228 px the grid gives a caption ~50 px,
   * and "Amazon DynamoDB" clipped to "Amazon Dy" — seven of the nine visible
   * characters were the vendor, identical on 32 tiles. "DynamoDB" fits whole.
   */
  short: string;
  /**
   * The real mark: `aws:<key>` for an official AWS Architecture Icon
   * (`awsIndex.ts`), a key into `CLOUD_ART` (`logos:` / `devicon:`, baked from
   * the Iconify packages) or a `simple:` id already in the catalogue. Absent
   * when no permissively licensed mark for this service exists anywhere.
   */
  mark?: string;
  /** the AWS icon behind an `aws:` mark — its category, words and names */
  aws?: AwsIcon;
  /** AWS category for a mark that is not from the AWS package (retired services) */
  awsCategory?: string;
  /** catalogue id of the service glyph drawn on a vendor-badge tile */
  glyph?: string;
  /** extra search words a user would plausibly type */
  also?: string;
  /**
   * An alternate spelling that must resolve but must not appear in the grid.
   * `aws-apigateway` and `aws-api-gateway` are the same service and the same
   * mark; listing both put two identical "API Gateway" tiles side by side.
   */
  alias?: boolean;
  /** never register the bare tail (`organizations`) as an alias — too generic a word */
  noBare?: boolean;
}

const CATALOGUE = new Map(ICONS.map((i) => [i.id, i]));

/** A service with its own real mark. */
const m = (word: string, name: string, short: string, mark: string, also = ''): Spec => ({
  word, vendor: vendorOfWord(word), name, short, mark, also,
});
/** A service with no permissively licensed mark — a vendor-badge tile. */
const t = (word: string, name: string, short: string, glyph: string, also = ''): Spec => ({
  word, vendor: vendorOfWord(word), name, short, glyph, also,
});

function vendorOfWord(word: string): CloudVendor {
  return word.startsWith('aws') ? 'aws' : word.startsWith('azure') ? 'azure' : 'gcp';
}

/**
 * The hand-written specs: every word the templates, the cloud builder and the
 * DSL vocabulary emit, with the caption and search words a person expects.
 * Their AWS artwork is in the main bundle (`awsCoreArt.ts` is generated from
 * the `'aws:…'` keys in this list), so none of them ever waits on a download.
 */
const HAND_SPECS: Spec[] = [
  // ── AWS — the official Architecture Icons (awsIndex.ts) ─────────────
  // The words the app emits itself. Every other AWS icon gets a generated
  // spec in AWS_SPECS below; these hand-written ones keep the ids, captions
  // and search words saved documents and tests already use.
  m('aws', 'Amazon Web Services', 'AWS', 'aws:grp/AWS-Cloud-logo', 'amazon web services vendor cloud'),
  m('aws-amplify', 'AWS Amplify', 'Amplify', 'aws:svc/AWS-Amplify', 'amplify frontend hosting'),
  m('aws-api-gateway', 'Amazon API Gateway', 'API Gateway', 'aws:svc/Amazon-API-Gateway', 'api gateway rest http endpoint apigateway'),
  { ...m('aws-apigateway', 'Amazon API Gateway', 'API Gateway', 'aws:svc/Amazon-API-Gateway', 'api gateway rest http endpoint'), alias: true },
  m('aws-app-mesh', 'AWS App Mesh', 'App Mesh', 'aws:svc/AWS-App-Mesh', 'mesh service envoy'),
  m('aws-appflow', 'Amazon AppFlow', 'AppFlow', 'aws:svc/Amazon-AppFlow', 'appflow integration saas transfer'),
  m('aws-appsync', 'AWS AppSync', 'AppSync', 'aws:svc/AWS-AppSync', 'appsync graphql api'),
  m('aws-athena', 'Amazon Athena', 'Athena', 'aws:svc/Amazon-Athena', 'athena query sql analytics'),
  m('aws-aurora', 'Amazon Aurora', 'Aurora', 'aws:svc/Amazon-Aurora', 'aurora database db sql relational'),
  m('aws-backup', 'AWS Backup', 'Backup', 'aws:svc/AWS-Backup', 'backup restore snapshot'),
  m('aws-batch', 'AWS Batch', 'Batch', 'aws:svc/AWS-Batch', 'batch job compute queue'),
  m('aws-certificate-manager', 'AWS Certificate Manager', 'Cert Manager', 'aws:svc/AWS-Certificate-Manager', 'acm certificate tls ssl'),
  m('aws-cloudformation', 'AWS CloudFormation', 'CloudFormation', 'aws:svc/AWS-CloudFormation', 'cloudformation iac stack template'),
  m('aws-cloudfront', 'Amazon CloudFront', 'CloudFront', 'aws:svc/Amazon-CloudFront', 'cloudfront cdn edge cache distribution'),
  m('aws-cloudsearch', 'Amazon CloudSearch', 'CloudSearch', 'aws:svc/Amazon-CloudSearch', 'cloudsearch search index'),
  m('aws-cloudtrail', 'AWS CloudTrail', 'CloudTrail', 'aws:svc/AWS-CloudTrail', 'cloudtrail audit log trail'),
  m('aws-cloudwatch', 'Amazon CloudWatch', 'CloudWatch', 'aws:svc/Amazon-CloudWatch', 'cloudwatch metrics logs monitoring observability alarm'),
  m('aws-codebuild', 'AWS CodeBuild', 'CodeBuild', 'aws:svc/AWS-CodeBuild', 'codebuild ci build'),
  m('aws-codecommit', 'AWS CodeCommit', 'CodeCommit', 'aws:svc/AWS-CodeCommit', 'codecommit git repository scm'),
  m('aws-codedeploy', 'AWS CodeDeploy', 'CodeDeploy', 'aws:svc/AWS-CodeDeploy', 'codedeploy deploy release'),
  m('aws-codepipeline', 'AWS CodePipeline', 'CodePipeline', 'aws:svc/AWS-CodePipeline', 'codepipeline cd pipeline'),
  { ...m('aws-codestar', 'AWS CodeStar', 'CodeStar', 'logos:aws-codestar', 'codestar project'), awsCategory: 'Developer-Tools' },
  m('aws-cognito', 'Amazon Cognito', 'Cognito', 'aws:svc/Amazon-Cognito', 'cognito auth identity login sso user pool'),
  m('aws-config', 'AWS Config', 'Config', 'aws:svc/AWS-Config', 'config compliance rules'),
  m('aws-documentdb', 'Amazon DocumentDB', 'DocumentDB', 'aws:svc/Amazon-DocumentDB', 'documentdb mongo nosql database db'),
  m('aws-dynamodb', 'Amazon DynamoDB', 'DynamoDB', 'aws:svc/Amazon-DynamoDB', 'dynamodb dynamo nosql database db table'),
  m('aws-health-dashboard', 'AWS Health Dashboard', 'Health Dashboard', 'aws:svc/AWS-Health-Dashboard', 'health personal dashboard status'),
  m('aws-ec2', 'Amazon EC2', 'EC2', 'aws:svc/Amazon-EC2', 'ec2 vm instance compute server'),
  m('aws-ecs', 'Amazon ECS', 'ECS', 'aws:svc/Amazon-Elastic-Container-Service', 'ecs container containers task'),
  m('aws-eks', 'Amazon EKS', 'EKS', 'aws:svc/Amazon-Elastic-Kubernetes-Service', 'eks kubernetes k8s cluster'),
  m('aws-elastic-beanstalk', 'AWS Elastic Beanstalk', 'Beanstalk', 'aws:svc/AWS-Elastic-Beanstalk', 'beanstalk paas deploy'),
  m('aws-elasticache', 'Amazon ElastiCache', 'ElastiCache', 'aws:svc/Amazon-ElastiCache', 'elasticache cache redis memcached'),
  m('aws-elb', 'Elastic Load Balancing', 'Load Balancer', 'aws:svc/Elastic-Load-Balancing', 'elb load balancer balancing ingress'),
  // ALB is a flavour of ELB; the diagram convention is the ELB service icon,
  // and the ALB resource icon is `aws-alb-resource`.
  { ...m('aws-alb', 'AWS Application Load Balancer', 'Load Balancer', 'aws:svc/Elastic-Load-Balancing', 'alb application load balancer balancing ingress'), alias: true },
  m('aws-eventbridge', 'Amazon EventBridge', 'EventBridge', 'aws:svc/Amazon-EventBridge', 'eventbridge event events bus routing'),
  m('aws-fargate', 'AWS Fargate', 'Fargate', 'aws:svc/AWS-Fargate', 'fargate container containers serverless'),
  m('aws-glacier', 'Amazon S3 Glacier', 'Glacier', 'aws:svc/Amazon-Simple-Storage-Service-Glacier', 'glacier archive cold storage'),
  m('aws-glue', 'AWS Glue', 'Glue', 'aws:svc/AWS-Glue', 'glue etl transform pipeline'),
  m('aws-iam', 'AWS IAM', 'IAM', 'aws:svc/AWS-Identity-and-Access-Management', 'iam identity access policy role permission'),
  m('aws-keyspaces', 'Amazon Keyspaces', 'Keyspaces', 'aws:svc/Amazon-Keyspaces', 'keyspaces cassandra database db'),
  m('aws-kinesis', 'Amazon Kinesis', 'Kinesis', 'aws:svc/Amazon-Kinesis', 'kinesis stream streaming firehose'),
  m('aws-kms', 'AWS KMS', 'KMS', 'aws:svc/AWS-Key-Management-Service', 'kms key encryption crypto'),
  m('aws-lake-formation', 'AWS Lake Formation', 'Lake Formation', 'aws:svc/AWS-Lake-Formation', 'lake formation data lake'),
  m('aws-lambda', 'AWS Lambda', 'Lambda', 'aws:svc/AWS-Lambda', 'lambda function serverless compute fn'),
  m('aws-lightsail', 'Amazon Lightsail', 'Lightsail', 'aws:svc/Amazon-Lightsail', 'lightsail vps vm'),
  { ...m('aws-mobilehub', 'AWS Mobile Hub', 'Mobile Hub', 'logos:aws-mobilehub', 'mobile hub app'), awsCategory: 'Front-End-Web-Mobile' },
  m('aws-mq', 'Amazon MQ', 'MQ', 'aws:svc/Amazon-MQ', 'mq broker activemq rabbitmq queue message'),
  m('aws-msk', 'Amazon MSK', 'MSK', 'aws:svc/Amazon-Managed-Streaming-for-Apache-Kafka', 'msk kafka stream broker'),
  m('aws-neptune', 'Amazon Neptune', 'Neptune', 'aws:svc/Amazon-Neptune', 'neptune graph database db'),
  m('aws-open-search', 'Amazon OpenSearch', 'OpenSearch', 'aws:svc/Amazon-OpenSearch-Service', 'opensearch elasticsearch search index'),
  { ...m('aws-opsworks', 'AWS OpsWorks', 'OpsWorks', 'logos:aws-opsworks', 'opsworks chef puppet config'), awsCategory: 'Management-Tools' },
  m('aws-quicksight', 'Amazon QuickSight', 'QuickSight', 'aws:svc/Amazon-Quick', 'quicksight bi dashboard analytics'),
  m('aws-rds', 'Amazon RDS', 'RDS', 'aws:svc/Amazon-RDS', 'rds database db sql postgres mysql relational'),
  m('aws-redshift', 'Amazon Redshift', 'Redshift', 'aws:svc/Amazon-Redshift', 'redshift warehouse analytics sql'),
  m('aws-route53', 'Amazon Route 53', 'Route 53', 'aws:svc/Amazon-Route-53', 'route53 route dns domain zone'),
  m('aws-s3', 'Amazon S3', 'S3', 'aws:svc/Amazon-Simple-Storage-Service', 's3 bucket object storage blob static'),
  m('aws-secrets-manager', 'AWS Secrets Manager', 'Secrets Manager', 'aws:svc/AWS-Secrets-Manager', 'secrets secret credential vault manager'),
  m('aws-ses', 'Amazon SES', 'SES', 'aws:svc/Amazon-Simple-Email-Service', 'ses email mail smtp'),
  m('aws-shield', 'AWS Shield', 'Shield', 'aws:svc/AWS-Shield', 'shield ddos protection'),
  m('aws-sns', 'Amazon SNS', 'SNS', 'aws:svc/Amazon-Simple-Notification-Service', 'sns notification notifications topic push pubsub fanout'),
  m('aws-sqs', 'Amazon SQS', 'SQS', 'aws:svc/Amazon-Simple-Queue-Service', 'sqs queue message messaging async'),
  m('aws-step-functions', 'AWS Step Functions', 'Step Functions', 'aws:svc/AWS-Step-Functions', 'step functions workflow orchestration state machine'),
  m('aws-systems-manager', 'AWS Systems Manager', 'Systems Manager', 'aws:svc/AWS-Systems-Manager', 'ssm systems manager patch parameter'),
  m('aws-timestream', 'Amazon Timestream', 'Timestream', 'aws:svc/Amazon-Timestream', 'timestream timeseries database db'),
  m('aws-vpc', 'Amazon VPC', 'VPC', 'aws:svc/Amazon-Virtual-Private-Cloud', 'vpc network subnet vnet'),
  m('aws-waf', 'AWS WAF', 'WAF', 'aws:svc/AWS-WAF', 'waf firewall web application'),
  m('aws-xray', 'AWS X-Ray', 'X-Ray', 'aws:svc/AWS-X-Ray', 'xray trace tracing observability'),
  m('aws-sagemaker', 'Amazon SageMaker AI', 'SageMaker', 'aws:svc/Amazon-SageMaker-AI', 'sagemaker ml ai model training'),
  m('aws-iot-core', 'AWS IoT Core', 'IoT Core', 'aws:svc/AWS-IoT-Core', 'iot core device mqtt telemetry'),
  m('aws-ecr', 'Amazon ECR', 'ECR', 'aws:svc/Amazon-Elastic-Container-Registry', 'ecr container registry image docker'),
  m('aws-efs', 'Amazon EFS', 'EFS', 'aws:svc/Amazon-EFS', 'efs file system nfs storage'),
  m('aws-ebs', 'Amazon EBS', 'EBS', 'aws:svc/Amazon-Elastic-Block-Store', 'ebs block storage volume disk'),
  m('aws-bedrock', 'Amazon Bedrock', 'Bedrock', 'aws:svc/Amazon-Bedrock', 'bedrock genai llm foundation model'),
  m('aws-emr', 'Amazon EMR', 'EMR', 'aws:svc/Amazon-EMR', 'emr hadoop spark big data'),
  m('aws-direct-connect', 'AWS Direct Connect', 'Direct Connect', 'aws:svc/AWS-Direct-Connect', 'direct connect dx dedicated link'),
  m('aws-transit-gateway', 'AWS Transit Gateway', 'Transit Gateway', 'aws:svc/AWS-Transit-Gateway', 'transit gateway tgw hub network'),
  { ...m('aws-organizations', 'AWS Organizations', 'Organizations', 'aws:svc/AWS-Organizations', 'organizations accounts ou'), noBare: true },
  m('aws-guardduty', 'Amazon GuardDuty', 'GuardDuty', 'aws:svc/Amazon-GuardDuty', 'guardduty threat detection security'),
  m('aws-nat-gateway', 'NAT gateway', 'NAT Gateway', 'aws:res/Amazon-VPC_NAT-Gateway', 'nat gateway egress vpc'),
  m('aws-internet-gateway', 'Internet gateway', 'Internet Gateway', 'aws:res/Amazon-VPC_Internet-Gateway', 'igw internet gateway vpc'),
  m('aws-region', 'AWS Region', 'Region', 'aws:grp/Region', 'region group frame'),
  m('aws-account', 'AWS Account', 'Account', 'aws:grp/AWS-Account', 'account group frame'),
  m('aws-cloud', 'AWS Cloud', 'Cloud', 'aws:grp/AWS-Cloud', 'aws cloud group frame boundary'),
  m('aws-public-subnet', 'Public subnet', 'Public subnet', 'aws:grp/Public-subnet', 'public subnet group frame'),
  m('aws-private-subnet', 'Private subnet', 'Private subnet', 'aws:grp/Private-subnet', 'private subnet group frame'),
  m('aws-auto-scaling-group', 'Auto Scaling group', 'Auto Scaling', 'aws:grp/Auto-Scaling-group', 'asg auto scaling group frame'),
  m('aws-vpc-group', 'Virtual private cloud (VPC)', 'VPC group', 'aws:grp/Virtual-private-cloud-VPC', 'vpc group frame boundary'),

  // ── Azure ──────────────────────────────────────────────────────────
  m('azure', 'Microsoft Azure', 'Azure', 'logos:azure', 'azure microsoft vendor cloud'),
  m('azure-sql', 'Azure SQL Database', 'SQL Database', 'devicon:azuresqldatabase', 'sql database db relational'),
  m('azure-cosmosdb', 'Azure Cosmos DB', 'Cosmos DB', 'devicon:cosmosdb', 'cosmos cosmosdb db nosql database document'),
  m('azure-data-factory', 'Azure Data Factory', 'Data Factory', 'devicon:azuredatafactory', 'data factory etl pipeline'),
  m('azure-devops', 'Azure DevOps', 'DevOps', 'devicon:azuredevops', 'devops pipeline ci cd boards'),
  // AKS *is* Kubernetes; the Kubernetes mark (logos, CC0) is the real artwork.
  m('azure-aks', 'Azure Kubernetes Service', 'AKS', 'logos:kubernetes', 'aks kubernetes k8s cluster'),
  t('azure-functions', 'Azure Functions', 'Functions', 'lucide:zap', 'functions function serverless compute fn'),
  t('azure-vm', 'Azure Virtual Machine', 'Virtual Machine', 'lucide:server', 'vm virtual machine app service compute server'),
  t('azure-blob', 'Azure Blob Storage', 'Blob Storage', 'lucide:archive', 'blob storage bucket object static'),
  t('azure-service-bus', 'Azure Service Bus', 'Service Bus', 'lucide:arrow-down-up', 'service bus queue message messaging async'),
  t('azure-event-hub', 'Azure Event Hubs', 'Event Hubs', 'lucide:radio-tower', 'event hub hubs events stream ingest'),
  t('azure-cdn', 'Azure CDN', 'CDN', 'lucide:globe', 'cdn edge cache front door'),
  t('azure-apim', 'Azure API Management', 'API Management', 'tabler:api', 'apim api gateway management rest endpoint'),
  t('azure-key-vault', 'Azure Key Vault', 'Key Vault', 'lucide:folder-lock', 'key vault secret secrets credential'),
  t('azure-ad', 'Microsoft Entra ID', 'Entra ID', 'lucide:shield-check', 'ad entra identity directory auth sso login'),
  t('azure-monitor', 'Azure Monitor', 'Monitor', 'lucide:activity', 'monitor metrics logs monitoring observability insights'),

  // ── Google Cloud ───────────────────────────────────────────────────
  m('gcp', 'Google Cloud', 'Google Cloud', 'logos:google-cloud', 'gcp google cloud vendor'),
  { ...m('gcp-cloud', 'Google Cloud', 'Google Cloud', 'logos:google-cloud', 'gcp google cloud'), alias: true },
  m('gcp-run', 'Cloud Run', 'Cloud Run', 'logos:google-cloud-run', 'run container containers serverless service'),
  m('gcp-functions', 'Cloud Functions', 'Cloud Functions', 'logos:google-cloud-functions', 'functions function serverless compute fn'),
  m('gcp-gke', 'Google Kubernetes Engine', 'GKE', 'logos:kubernetes', 'gke kubernetes k8s cluster'),
  m('gcp-firestore', 'Firestore', 'Firestore', 'logos:firebase', 'firestore firebase nosql database document'),
  // Simple Icons (CC0) still carries these four; monochrome, but the real mark.
  m('gcp-storage', 'Cloud Storage', 'Cloud Storage', 'simple:googlecloudstorage', 'storage bucket object gcs blob static'),
  m('gcp-bigquery', 'BigQuery', 'BigQuery', 'simple:googlebigquery', 'bigquery warehouse analytics sql query'),
  m('gcp-pubsub', 'Pub/Sub', 'Pub/Sub', 'simple:googlepubsub', 'pubsub pub sub queue topic messaging notification'),
  m('gcp-spanner', 'Cloud Spanner', 'Cloud Spanner', 'simple:googlecloudspanner', 'spanner database db sql'),
  t('gcp-sql', 'Cloud SQL', 'Cloud SQL', 'lucide:database', 'sql database db relational postgres mysql'),
  t('gcp-lb', 'Cloud Load Balancing', 'Load Balancing', 'lucide:network', 'lb load balancer balancing ingress'),
  t('gcp-iam', 'Google Cloud IAM', 'Cloud IAM', 'lucide:shield-check', 'iam identity access policy role auth'),
];

// ───────────────────────────────────────────────── the rest of AWS

const AWS_BY_KEY = new Map(AWS_ICONS.map((i) => [i.key, i]));
const awsKeyOf = (mark: string | undefined): string | undefined =>
  mark?.startsWith('aws:') ? mark.slice(4) : undefined;

// a hand-written spec owns its icon: it is the tile, its words are aliases
for (const sp of HAND_SPECS) {
  const key = awsKeyOf(sp.mark);
  if (key) sp.aws = AWS_BY_KEY.get(key);
}
const claimed = new Set(HAND_SPECS.map((sp) => awsKeyOf(sp.mark)).filter(Boolean));
const handWords = new Set(HAND_SPECS.map((sp) => sp.word));

/**
 * One spec per AWS icon no hand-written spec claims, from the generated index:
 * word, full name and grid caption all come from `awsNames.mjs`. A generated
 * word a hand-written spec already uses (`aws-sagemaker` is the builder's
 * SageMaker AI; the package also has the newer unified "Amazon SageMaker") is
 * qualified with its category instead.
 */
const AWS_SPECS: Spec[] = AWS_ICONS.filter((i) => !claimed.has(i.key)).map((i) => ({
  word: handWords.has(i.word) ? `${i.word}-${i.category.toLowerCase()}` : i.word,
  vendor: 'aws' as const,
  name: i.name,
  short: i.short,
  mark: `aws:${i.key}`,
  aws: i,
  also: [i.kind === 'service' ? '' : i.kind, i.kind === 'group' ? 'frame boundary' : ''].join(' '),
}));

/**
 * Every cloud word the app can produce, plus the ones a user types: the
 * hand-written specs, then one per remaining AWS Architecture Icon.
 */
export const CLOUD_SPECS: Spec[] = [...HAND_SPECS, ...AWS_SPECS];

// ───────────────────────────────────────────────── tile composition

/**
 * Pull a glyph's inner markup and painting style out of a catalogue entry.
 *
 * The two outline families paint differently from the brand family — Lucide and
 * Tabler are stroked, Simple Icons are filled — so the tile has to carry the
 * right one over or the glyph vanishes.
 */
function glyphParts(id: string): { viewBox: string; inner: string; filled: boolean } | undefined {
  const entry = CATALOGUE.get(id);
  if (!entry) return undefined;
  const open = /<svg\b([^>]*)>/i.exec(entry.svg);
  if (!open) return undefined;
  const vb = /viewBox="([^"]+)"/i.exec(open[1]);
  const inner = entry.svg.slice((open.index ?? 0) + open[0].length, entry.svg.lastIndexOf('</svg>'));
  return { viewBox: vb ? vb[1] : '0 0 24 24', inner, filled: /fill="currentColor"/i.test(open[1]) };
}

/** The inner markup and viewBox of a baked vendor mark. */
function markParts(key: string): { viewBox: string; inner: string } | undefined {
  const svg = CLOUD_ART[key];
  if (!svg) return undefined;
  const open = /<svg\b([^>]*)>/i.exec(svg);
  if (!open) return undefined;
  const vb = /viewBox="([^"]+)"/i.exec(open[1]);
  return {
    viewBox: vb ? vb[1] : '0 0 24 24',
    inner: svg.slice((open.index ?? 0) + open[0].length, svg.lastIndexOf('</svg>')),
  };
}

/**
 * A vendor-badge tile: light plate, service glyph in the vendor's ink, and the
 * vendor's **real** mark badged bottom-right.
 *
 * Used only where no permissively licensed service mark exists (15 of the 44
 * words the builder emits; 15 of the 94 browsable entries). The glyph sits
 * top-left in a 14×14 of the 24×24 plate and the badge in a 9×9 corner, both
 * via nested `<svg>` so the source path data is reused verbatim.
 *
 * Stroke width is raised to 2.2 because 14/24 would otherwise thin the
 * catalogue's 1.9 stroke to 1.11 px and grey it out at panel size.
 *
 * Deliberately contains no `currentColor`: a mark that recoloured with the node
 * ink would stop being a mark.
 */
export function cloudTileSVG(vendor: CloudVendor, glyphId: string): string {
  const plate = VENDOR_PLATE[vendor];
  const g = glyphParts(glyphId);
  const badge = markParts(plate.mark);
  const shell = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">';
  const bg = `<rect width="24" height="24" rx="5" fill="${plate.tint}"/>`;
  const paint = g?.filled
    ? `fill="${plate.ink}"`
    : `fill="none" stroke="${plate.ink}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"`;
  const glyph = g
    ? `<svg x="2.5" y="1.5" width="14" height="14" viewBox="${g.viewBox}" ${paint}>` +
      `${g.inner.replace(/currentColor/g, plate.ink)}</svg>`
    : '';
  const mark = badge
    ? `<svg x="13" y="13" width="9" height="9" viewBox="${badge.viewBox}">${badge.inner}</svg>`
    : '';
  return `${shell}${bg}${glyph}${mark}</svg>`;
}

// ───────────────────────────────────────────────── the entries

const tokens = (...parts: string[]): string[] =>
  [...new Set(parts.join(' ').toLowerCase().split(/[\s/]+/).filter((tk) => tk.length > 1))];

/** `aws-s3` → `cloud:aws-s3`. A distinct set so the browser can group them. */
export const cloudIconId = (word: string): string => `cloud:${word}`;

/**
 * The real artwork for a spec, from the baked set or the catalogue.
 *
 * The four marks that still come from Simple Icons (BigQuery, Cloud Storage,
 * Pub/Sub, Cloud Spanner) are monochrome silhouettes painted `currentColor`,
 * which the node would resolve to its ink — a Google mark rendered in heading
 * blue is not a Google mark. They are fixed to the vendor's published colour
 * here, the same rule every baked mark already obeys.
 */
function markSVG(spec: Spec): string | undefined {
  if (!spec.mark) return undefined;
  const awsKey = awsKeyOf(spec.mark);
  if (awsKey) return awsArt(awsKey);
  const baked = CLOUD_ART[spec.mark];
  if (baked) return baked;
  const svg = CATALOGUE.get(spec.mark)?.svg;
  return svg?.replace(/currentColor/g, VENDOR_COLOUR[spec.vendor]);
}

/**
 * True when the spec has real artwork, whether or not it is downloaded yet. An
 * AWS icon from the lazy chunk counts: it *is* the service's own mark, it is
 * just one `import()` away (`awsArtStore.ts`).
 */
function hasMark(spec: Spec): boolean {
  const awsKey = awsKeyOf(spec.mark);
  return awsKey ? AWS_BY_KEY.has(awsKey) : !!markSVG(spec);
}

/** True while an AWS icon's artwork is still on its way. */
const pendingArt = (spec: Spec): boolean => {
  const awsKey = awsKeyOf(spec.mark);
  return !!awsKey && AWS_BY_KEY.has(awsKey) && !awsArt(awsKey);
};

/**
 * The panel section an entry is listed under. AWS entries are grouped by
 * AWS's own categories (`aws:Compute`, `aws:Storage` …, then `aws:Groups` and
 * `aws:Categories`); Azure and Google Cloud stay in the one `cloud` section.
 */
function setOf(spec: Spec): string {
  if (spec.vendor !== 'aws') return 'cloud';
  const cat = spec.aws?.category ?? spec.awsCategory;
  return cat ? `aws:${cat}` : 'aws:Groups';
}

function entryFor(spec: Spec): IconEntry {
  const tail = spec.word.replace(/^(aws|azure|gcp)-?/, '');
  const cat = spec.aws?.category ?? spec.awsCategory;
  let resolved: string | undefined;
  const entry = {
    id: cloudIconId(spec.word),
    name: spec.name,
    short: spec.short,
    set: setOf(spec),
    // Every vendor spelling goes in as a tag, because `scoreEntry` matches
    // whole tags: without `aws` on all the AWS entries a bare "aws" query
    // returned 0 hits, which is exactly what the user reported.
    tags: tokens(
      spec.word,
      spec.word.replace(/-/g, ' '),
      tail,
      tail.replace(/-/g, ' '),
      VENDOR_PREFIXES[spec.vendor].join(' '),
      VENDOR_LABEL[spec.vendor],
      spec.name,
      spec.short,
      spec.also ?? '',
      cat ? (AWS_CATEGORY_LABEL[cat] ?? cat).replace(/[,&]/g, ' ') : '',
      (spec.aws?.alt ?? []).join(' ').replace(/-/g, ' '),
      'cloud',
    ),
    svg: '',
  } as IconEntry;
  // The artwork is read on use rather than copied in: an AWS icon from the
  // lazy chunk has none until `loadAwsArt()` settles, and an entry built
  // before that must not keep a stale answer. `''` means "on its way" — the
  // panel draws a loading tile and `cachedVendorMark` declines to answer, so
  // no stand-in is ever passed off as the mark.
  Object.defineProperty(entry, 'svg', {
    enumerable: true,
    get(): string {
      if (resolved) return resolved;
      const svg = markSVG(spec);
      if (svg) return (resolved = svg);
      if (pendingArt(spec)) return '';
      return (resolved = cloudTileSVG(spec.vendor, spec.glyph ?? 'lucide:cloud-cog'));
    },
  });
  return entry;
}

/** Every spec's entry, alternate spellings included — the resolution table. */
const ALL_ENTRIES: IconEntry[] = CLOUD_SPECS.map(entryFor);

/**
 * The browsable cloud tier: one tile per distinct service.
 *
 * Alternate spellings still resolve through `cloudIcon`, they just do not get
 * their own tile — three duplicate pairs ("API Gateway", "Load Balancer",
 * "Google Cloud") were otherwise rendered twice, side by side.
 */
export const CLOUD_ICONS: IconEntry[] = ALL_ENTRIES.filter((_, i) => !CLOUD_SPECS[i].alias);

export const CLOUD_ICON_COUNT = CLOUD_ICONS.length;

/**
 * The entries an empty icon search lists: every hand-written spec (Azure,
 * Google Cloud and the AWS words the app emits) and the AWS group icons.
 */
export const CLOUD_FEATURED_IDS: ReadonlySet<string> = new Set(
  CLOUD_SPECS.filter((sp) => !sp.alias && (HAND_SPECS.includes(sp) || sp.aws?.kind === 'group'))
    .map((sp) => cloudIconId(sp.word)),
);

/** How many official AWS icons are bundled, by kind — the panel quotes them. */
export const AWS_ICON_COUNTS = {
  service: AWS_ICONS.filter((i) => i.kind === 'service').length,
  resource: AWS_ICONS.filter((i) => i.kind === 'resource').length,
  group: AWS_ICONS.filter((i) => i.kind === 'group').length,
  category: AWS_ICONS.filter((i) => i.kind === 'category').length,
};

/**
 * How many browsable entries carry the service's own mark, and how many a
 * vendor-badge tile. Counted over `CLOUD_ICONS`, which is what the panel shows.
 */
export const CLOUD_COVERAGE = {
  real: CLOUD_SPECS.filter((sp) => !sp.alias && hasMark(sp)).length,
  tile: CLOUD_SPECS.filter((sp) => !sp.alias && !hasMark(sp)).length,
  /** of the real ones, how many are AWS's own Architecture Icons */
  awsOfficial: CLOUD_SPECS.filter((sp) => !sp.alias && !!awsKeyOf(sp.mark) && hasMark(sp)).length,
};

const BY_WORD = new Map(CLOUD_SPECS.map((sp, i) => [sp.word, ALL_ENTRIES[i]]));
const SPEC_BY_WORD = new Map(CLOUD_SPECS.map((sp) => [sp.word, sp]));

/** True when the bundled mark is the service's own, not a vendor-badge tile. */
export const isRealCloudMark = (word: string): boolean => {
  const sp = SPEC_BY_WORD.get(word);
  return !!sp && hasMark(sp);
};

/** True when the word's art is an official AWS Architecture Icon. */
export const isOfficialAwsMark = (word: string): boolean => {
  const sp = SPEC_BY_WORD.get(word);
  return !!sp && !!awsKeyOf(sp.mark) && hasMark(sp);
};

/**
 * True while this word's artwork is still being fetched — and starts the
 * fetch. `cachedVendorMark` asks before trusting an entry's `svg`.
 */
export function cloudArtPending(word: string): boolean {
  const sp = SPEC_BY_WORD.get(word);
  if (!sp || !pendingArt(sp)) return false;
  void loadAwsArt();
  return true;
}

/** The AWS icon key behind a word (`svc/AWS-Lambda`), if it has one. */
export const awsKeyOfWord = (word: string): string | undefined => awsKeyOf(SPEC_BY_WORD.get(word)?.mark);

// ───────────────────────────────────────────────── alias resolution

/**
 * Alias → canonical word.
 *
 * The user reported typing `s3`, `lambda`, `api gateway`; the AI emits
 * `aws-s3`; an Iconify id like `simple:amazons3` or `logos:aws-s3` can arrive
 * from a pasted document. All of those have to land on the same entry, so every
 * vendor spelling is registered, hyphenated *and* run together (`amazon-s3` and
 * `amazons3`), and the bare service name is registered for whichever vendor
 * claims it first — `sql` is Azure's here only because Azure is listed before
 * GCP, and both are one keystroke away in search.
 */
const ALIAS = new Map<string, string>();

function register(alias: string, word: string): void {
  const a = alias.trim().toLowerCase();
  if (!a || ALIAS.has(a)) return;
  ALIAS.set(a, word);
  const squashed = a.replace(/-/g, '');
  if (squashed !== a && !ALIAS.has(squashed)) ALIAS.set(squashed, word);
}

/** The word an exact, already-normalised spelling is registered for. */
function cloudWordOfExact(spelling: string): string | undefined {
  return ALIAS.get(spelling);
}

// pass 1: exact words and vendor-prefixed spellings — never ambiguous
for (const sp of CLOUD_SPECS) {
  register(sp.word, sp.word);
  const tail = sp.word.replace(/^(aws|azure|gcp)-/, '');
  if (tail !== sp.word) for (const p of VENDOR_PREFIXES[sp.vendor]) register(`${p}-${tail}`, sp.word);
}
// pass 1b: the AWS package's own spellings — `aws-simple-storage-service`,
// `amazon-simple-storage-service`, `aws-vpc-nat-gateway` — for every AWS icon,
// pointing at the hand-written word where one owns the icon
for (const sp of CLOUD_SPECS) {
  if (!sp.aws) continue;
  register(sp.aws.word, sp.word);
  const tail = sp.aws.word.replace(/^aws-/, '');
  for (const p of VENDOR_PREFIXES.aws) register(`${p}-${tail}`, sp.word);
  for (const alt of sp.aws.alt ?? []) {
    if (/^(aws|amazon)-/.test(alt)) register(alt, sp.word);
    else for (const p of VENDOR_PREFIXES.aws) register(`${p}-${alt}`, sp.word);
  }
}
// pass 2: bare service names, first vendor to claim one keeps it. Only the
// hand-written services: a bare `region`, `account` or `firewall` is a plain
// word in a diagram that has nothing to do with AWS, and the 700 generated
// specs would otherwise claim hundreds of them (`users`, `server`, `search`).
for (const sp of HAND_SPECS) {
  if (sp.noBare || (sp.aws && sp.aws.kind !== 'service')) continue;
  const tail = sp.word.replace(/^(aws|azure|gcp)-/, '');
  if (tail !== sp.word) register(tail, sp.word);
}
// pass 2b: AWS product names that are not ordinary words, bare
for (const name of [
  'braket', 'cloud9', 'cloudshell', 'codeartifact', 'codecatalyst', 'codeguru', 'codewhisperer',
  'comprehend', 'corretto', 'datazone', 'datasync', 'finspace', 'fleetwise', 'freertos', 'bottlerocket',
  'greengrass', 'iot-greengrass', 'sitewise', 'iot-sitewise', 'twinmaker', 'iot-twinmaker', 'kendra', 'macie',
  'memorydb', 'outposts', 'outposts-family', 'polly', 'rekognition', 'textract', 'transcribe', 'workspaces',
  'workmail', 'workdocs', 'wickr', 'cloudhsm', 'pinpoint', 'appfabric', 'appconfig', 'app-runner',
  'cloud-map', 'privatelink', 'global-accelerator', 'security-hub', 'elastic-container-registry',
  'elastic-kubernetes-service', 'elastic-container-service', 'simple-storage-service',
  'simple-queue-service', 'simple-notification-service', 'simple-email-service',
  'identity-and-access-management', 'key-management-service', 'virtual-private-cloud', 'data-firehose',
  'sagemaker-ai', 'managed-grafana', 'eventbridge-scheduler', 'iot-core', 'snowball', 'gamelift-servers',
]) {
  const word = cloudWordOfExact(`aws-${name}`);
  if (word) register(name, word);
}
// pass 3: a handful of spellings the passes above cannot derive
for (const [alias, word] of [
  ['amazon-web-services', 'aws'], ['amazonwebservices', 'aws'],
  ['microsoft-azure', 'azure'], ['windows-azure', 'azure'],
  ['google-cloud-platform', 'gcp'], ['googlecloudplatform', 'gcp'],
  ['route-53', 'aws-route53'], ['route53', 'aws-route53'],
  ['api-gateway', 'aws-api-gateway'], ['apigw', 'aws-api-gateway'],
  ['dynamo', 'aws-dynamodb'], ['dynamo-db', 'aws-dynamodb'],
  ['cosmos', 'azure-cosmosdb'], ['cosmos-db', 'azure-cosmosdb'],
  ['entra', 'azure-ad'], ['entra-id', 'azure-ad'], ['azure-active-directory', 'azure-ad'],
  ['pub-sub', 'gcp-pubsub'], ['google-pubsub', 'gcp-pubsub'],
  ['cloud-run', 'gcp-run'], ['cloud-functions', 'gcp-functions'],
  ['cloud-sql', 'gcp-sql'], ['cloud-storage', 'gcp-storage'],
  ['big-query', 'gcp-bigquery'], ['google-bigquery', 'gcp-bigquery'],
  ['elastic-load-balancing', 'aws-elb'], ['load-balancer', 'aws-alb'],
  ['secrets-manager', 'aws-secrets-manager'], ['secretsmanager', 'aws-secrets-manager'],
  ['step-functions', 'aws-step-functions'], ['stepfunctions', 'aws-step-functions'],
  ['event-hubs', 'azure-event-hub'], ['eventhub', 'azure-event-hub'],
  ['servicebus', 'azure-service-bus'], ['keyvault', 'azure-key-vault'],
  ['app-service', 'azure-vm'], ['blob-storage', 'azure-blob'],
  ['elastic-cache', 'aws-elasticache'], ['opensearch', 'aws-open-search'],
  ['s3-glacier', 'aws-glacier'], ['acm', 'aws-certificate-manager'],
  ['aws-acm', 'aws-certificate-manager'], ['aws-vpn', 'aws-site-to-site-vpn'],
  ['vpn', 'aws-site-to-site-vpn'], ['site-to-site-vpn', 'aws-site-to-site-vpn'],
  ['ssm', 'aws-systems-manager'], ['beanstalk', 'aws-elastic-beanstalk'],
  ['aws-asg', 'aws-auto-scaling-group'], ['aws-auto-scaling', 'aws-auto-scaling-group'], ['aws-subnet-public', 'aws-public-subnet'],
  ['aws-subnet-private', 'aws-private-subnet'], ['aws-igw', 'aws-internet-gateway'],
  ['aws-natgw', 'aws-nat-gateway'], ['aws-tgw', 'aws-transit-gateway'], ['aws-dx', 'aws-direct-connect'],
] as [string, string][]) register(alias, word);
// …and a few that point at generated words, looked up rather than spelled out
for (const [alias, official] of [
  ['aws-alb-resource', 'aws-elastic-load-balancing-application-load-balancer'],
  ['aws-application-load-balancer', 'aws-elastic-load-balancing-application-load-balancer'],
  ['aws-nlb', 'aws-elastic-load-balancing-network-load-balancer'],
  ['nlb', 'aws-elastic-load-balancing-network-load-balancer'],
  ['aws-network-load-balancer', 'aws-elastic-load-balancing-network-load-balancer'],
  ['aws-gwlb', 'aws-elastic-load-balancing-gateway-load-balancer'],
  ['aws-s3-bucket', 'aws-simple-storage-service-bucket'],
  ['aws-lambda-function', 'aws-lambda-function'],
  ['aws-ec2-instance', 'aws-ec2-instance'],
  ['aws-dynamodb-table', 'aws-dynamodb-table'],
  ['aws-sqs-queue', 'aws-simple-queue-service-queue'],
  ['aws-sns-topic', 'aws-simple-notification-service-topic'],
  ['aws-iam-role', 'aws-identity-access-management-role'],
  ['aws-user', 'aws-resource-user'], ['aws-users', 'aws-resource-users'],
  ['aws-client', 'aws-resource-client'], ['aws-internet', 'aws-resource-internet'],
  ['aws-mobile-client', 'aws-resource-mobile-client'], ['aws-server', 'aws-resource-server'],
] as [string, string][]) {
  const word = cloudWordOfExact(official);
  if (word) register(alias, word);
}

const COLLECTION_PREFIX = /^(?:simple|logos|iconify|skill-icons|devicon|cloud|mdi|carbon):/;

/** Normalise anything a user, a model or a pasted document might write. */
export function cloudWordOf(query: string): string | undefined {
  let q = query.trim().toLowerCase().replace(/[\s_.]+/g, '-').replace(/^-+|-+$/g, '');
  if (!q) return undefined;
  // `iconify:logos:aws-lambda` carries two prefixes
  while (COLLECTION_PREFIX.test(q)) q = q.replace(COLLECTION_PREFIX, '');
  return ALIAS.get(q) ?? ALIAS.get(q.replace(/-/g, ''));
}

/** The bundled entry for any cloud spelling, or undefined for a neutral word. */
export function cloudIcon(query: string): IconEntry | undefined {
  const w = cloudWordOf(query);
  return w ? BY_WORD.get(w) : undefined;
}

/**
 * A cloud word we have no specific entry for (`aws-braket`) still resolves —
 * to a vendor-badge tile with a generic service glyph. That is what makes the
 * "never fire a remote request for a vendor word" guarantee total rather than
 * true-for-the-words-we-happened-to-list.
 */
const GENERIC_GLYPH: [RegExp, string][] = [
  [/(db|database|sql|table|store)/, 'lucide:database'],
  [/(queue|sqs|bus|topic|message|event)/, 'lucide:arrow-down-up'],
  [/(function|lambda|serverless)/, 'lucide:zap'],
  [/(storage|bucket|blob|s3|archive)/, 'lucide:archive'],
  [/(cdn|edge|front)/, 'lucide:globe'],
  [/(api|gateway|apim)/, 'tabler:api'],
  [/(auth|identity|iam|cognito|entra|ad)/, 'lucide:shield-check'],
  [/(key|secret|vault|kms)/, 'lucide:folder-lock'],
  [/(monitor|watch|metric|log|trace)/, 'lucide:activity'],
  [/(kube|k8s|container|ecs|aks|gke|eks)/, 'lucide:container'],
  [/(vm|ec2|server|compute|instance)/, 'lucide:server'],
  [/(net|vpc|lb|balanc|route|dns)/, 'lucide:network'],
  [/(ml|ai|sagemaker|model)/, 'lucide:brain-circuit'],
];

const derived = new Map<string, IconEntry>();

/** The vendor family a word belongs to, or undefined for a neutral word. */
export function cloudVendorOf(word: string): CloudVendor | undefined {
  const w = word.trim().toLowerCase().replace(/[\s_]+/g, '-');
  if (/^(aws|amazon)(-|$)/.test(w)) return 'aws';
  if (/^(gcp|google-cloud|googlecloud)(-|$)/.test(w)) return 'gcp';
  if (/^(azure|microsoft-azure)(-|$)/.test(w)) return 'azure';
  return undefined;
}

/**
 * The bundled answer for any cloud word at all: the curated entry when there
 * is one, otherwise a tile derived on the spot. Only ever returns undefined
 * for a word that is not a cloud word.
 */
export function cloudIconOrTile(query: string): IconEntry | undefined {
  const hit = cloudIcon(query);
  if (hit) return hit;
  const w = query.trim().toLowerCase().replace(/[\s_.]+/g, '-').replace(/^-+|-+$/g, '');
  const vendor = cloudVendorOf(w);
  if (!vendor) return undefined;
  const cached = derived.get(w);
  if (cached) return cached;
  const tail = w.replace(/^(aws|amazon|gcp|google-cloud|googlecloud|azure|microsoft-azure)-?/, '');
  const glyph = GENERIC_GLYPH.find(([re]) => re.test(tail))?.[1] ?? 'lucide:cloud-cog';
  const short = tail.replace(/-/g, ' ') || VENDOR_LABEL[vendor];
  const entry: IconEntry = {
    id: cloudIconId(w),
    name: `${VENDOR_LABEL[vendor]} ${tail.replace(/-/g, ' ') || 'service'}`.trim(),
    short,
    set: 'cloud',
    tags: tokens(w, w.replace(/-/g, ' '), tail, VENDOR_PREFIXES[vendor].join(' '), 'cloud'),
    svg: cloudTileSVG(vendor, glyph),
  };
  derived.set(w, entry);
  return entry;
}
