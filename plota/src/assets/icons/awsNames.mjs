/**
 * Names for the official AWS Architecture Icons — used by `build-catalog.mjs`.
 *
 * The package names every icon by its file (`Arch_Amazon-Simple-Storage-Service_48.svg`,
 * `Res_Amazon-VPC_NAT-Gateway_48.svg`). Three things are derived from that here:
 *
 *  - `name` — the full name, for the tooltip and a placed node's caption;
 *  - `short` — the caption the icon grid prints under a tile. The rule the
 *    grid's CSS was measured against (`src/ui/styles.css`, `.icon-l`): at the
 *    real 228 px panel the caption is ~69 px wide, two lines of 8.5 px type,
 *    so a short name is **at most 16 characters**, **no word over 14** (a
 *    longer one breaks mid-word, "CloudFormati/on"), and never leads with
 *    "Amazon"/"AWS" (the old grid read "Amazon …" thirteen times over);
 *  - `words` — the slugs `[icon: …]` and search resolve, all `aws-` prefixed.
 *
 * `SHORT` holds the abbreviations AWS itself uses (S3, ECS, IAM …) and the
 * hand-shortened captions for names that do not fit. `build-catalog.mjs`
 * fails if any caption breaks the rule, so a new AWS release that adds a long
 * name stops the build rather than shipping a clipped caption.
 */

/** AWS category folder → the label AWS uses for it. */
export const CATEGORY_LABEL = {
  'Analytics': 'Analytics',
  'Application-Integration': 'Application Integration',
  'Artificial-Intelligence': 'Artificial Intelligence',
  'Blockchain': 'Blockchain',
  'Business-Applications': 'Business Applications',
  'Cloud-Financial-Management': 'Cloud Financial Management',
  'Compute': 'Compute',
  'Containers': 'Containers',
  'Customer-Enablement': 'Customer Enablement',
  'Customer-Experience': 'Customer Experience',
  'Databases': 'Databases',
  'Developer-Tools': 'Developer Tools',
  'End-User-Computing': 'End User Computing',
  'Front-End-Web-Mobile': 'Front-End Web & Mobile',
  'Games': 'Games',
  'General-Icons': 'General',
  'Internet-of-Things': 'Internet of Things',
  'Management-Tools': 'Management & Governance',
  'Media-Services': 'Media Services',
  'Migration-Modernization': 'Migration & Modernization',
  'Multicloud-and-Hybrid': 'Multicloud & Hybrid',
  'Networking-Content-Delivery': 'Networking & Content Delivery',
  'Quantum-Technologies': 'Quantum Technologies',
  'Satellite': 'Satellite',
  'Security-Identity': 'Security, Identity & Compliance',
  'Serverless': 'Serverless',
  'Storage': 'Storage',
};

/** Resource folders that use a different spelling of the same category. */
const RES_CATEGORY = { 'IoT': 'Internet-of-Things', 'Management-Governance': 'Management-Tools' };

/**
 * Service base name (file, minus `Arch_`/`_48`) → caption. Absent means "the
 * name without its Amazon/AWS prefix", which fits for most.
 */
export const SHORT = {
  'Amazon-Simple-Storage-Service': 'S3',
  'Amazon-Simple-Storage-Service-Glacier': 'S3 Glacier',
  'Amazon-Simple-Queue-Service': 'SQS',
  'Amazon-Simple-Notification-Service': 'SNS',
  'Amazon-Simple-Email-Service': 'SES',
  'Amazon-Elastic-Container-Service': 'ECS',
  'Amazon-Elastic-Kubernetes-Service': 'EKS',
  'Amazon-Elastic-Container-Registry': 'ECR',
  'Amazon-Elastic-Block-Store': 'EBS',
  'Amazon-Elastic-File-System': 'EFS',
  'Amazon-Virtual-Private-Cloud': 'VPC',
  'Amazon-VPC': 'VPC',
  'Amazon-VPC-Lattice': 'VPC Lattice',
  'AWS-Identity-and-Access-Management': 'IAM',
  'AWS-Identity-Access-Management': 'IAM',
  'AWS-IAM-Identity-Center': 'Identity Center',
  'AWS-Key-Management-Service': 'KMS',
  'AWS-Database-Migration-Service': 'DMS',
  'Amazon-Managed-Streaming-for-Apache-Kafka': 'MSK',
  'Amazon-MSK': 'MSK',
  'Amazon-Managed-Workflows-for-Apache-Airflow': 'MWAA (Airflow)',
  'Amazon-Managed-Service-for-Apache-Flink': 'Managed Flink',
  'Amazon-Managed-Service-for-Prometheus': 'Prometheus',
  'Amazon-Managed-Grafana': 'Managed Grafana',
  'Amazon-Managed-Blockchain': 'Blockchain',
  'Amazon-Kinesis-Data-Streams': 'Data Streams',
  'Amazon-Kinesis-Video-Streams': 'Video Streams',
  'Amazon-OpenSearch-Service': 'OpenSearch',
  'Amazon-Route-53': 'Route 53',
  'Amazon-API-Gateway': 'API Gateway',
  'Elastic-Load-Balancing': 'Load Balancing',
  'Amazon-EC2-Auto-Scaling': 'EC2 Auto Scaling',
  'Amazon-EC2-Image-Builder': 'Image Builder',
  'Amazon-Elastic-VMware-Service': 'Elastic VMware',
  'Amazon-Lightsail-for-Research': 'Lightsail Res.',
  'AWS-Serverless-Application-Repository': 'Serverless Repo',
  'AWS-Parallel-Computing-Service': 'Parallel Compute',
  'AWS-SimSpace-Weaver': 'SimSpace Weaver',
  'AWS-Elastic-Beanstalk': 'Beanstalk',
  'AWS-Elastic-Disaster-Recovery': 'Disaster Recov.',
  'Elastic-Fabric-Adapter': 'EFA',
  'AWS-Nitro-Enclaves': 'Nitro Enclaves',
  'AWS-Outposts-family': 'Outposts',
  'AWS-Outposts-rack': 'Outposts rack',
  'AWS-Outposts-servers': 'Outposts servers',
  'AWS-Compute-Optimizer': 'Compute Optim.',
  'Red-Hat-OpenShift-Service-on-AWS': 'ROSA (OpenShift)',
  'Amazon-ECS-Anywhere': 'ECS Anywhere',
  'Amazon-EKS-Anywhere': 'EKS Anywhere',
  'Amazon-EKS-Distro': 'EKS Distro',
  'Oracle-Database-at-AWS': 'Oracle Database',
  'Amazon-DocumentDB': 'DocumentDB',
  'AWS-Certificate-Manager': 'Cert Manager',
  'AWS-Private-Certificate-Authority': 'Private CA',
  'AWS-Resource-Access-Manager': 'Resource Access',
  'AWS-Payment-Cryptography': 'Payment Crypto',
  'AWS-Security-Incident-Response': 'Incident Resp.',
  'Amazon-Verified-Permissions': 'Verified Perms',
  'Amazon-Cloud-Directory': 'Cloud Directory',
  'AWS-Directory-Service': 'Directory Svc',
  'AWS-Firewall-Manager': 'Firewall Manager',
  'AWS-Network-Firewall': 'Network Firewall',
  'AWS-Application-Discovery-Service': 'App Discovery',
  'AWS-Application-Migration-Service': 'App Migration',
  'AWS-Data-Transfer-Terminal': 'Data Terminal',
  'AWS-Mainframe-Modernization': 'Mainframe Mod.',
  'AWS-Migration-Evaluator': 'Migration Eval.',
  'AWS-Transfer-Family': 'Transfer Family',
  'AWS-Application-Auto-Scaling': 'App Auto Scaling',
  'AWS-Backint-Agent': 'Backint Agent',
  'AWS-Console-Mobile-Application': 'Console Mobile',
  'AWS-Distro-for-OpenTelemetry': 'OTel Distro',
  'AWS-Health-Dashboard': 'Health Dashboard',
  'AWS-Management-Console': 'Console',
  'AWS-Resilience-Hub': 'Resilience Hub',
  'AWS-Resource-Explorer': 'Resource Expl.',
  'AWS-Service-Catalog': 'Service Catalog',
  'AWS-Service-Management-Connector': 'Service Mgmt',
  'AWS-Telco-Network-Builder': 'Telco Network',
  'AWS-Trusted-Advisor': 'Trusted Advisor',
  'AWS-User-Notifications': 'Notifications',
  'AWS-Well-Architected-Tool': 'Well-Arch. Tool',
  'AWS-Systems-Manager': 'Systems Manager',
  'AWS-License-Manager': 'License Manager',
  'AWS-Partner-Central': 'Partner Central',
  'AWS-Elemental-Appliances-&-Software': 'Elemental Appl.',
  'AWS-Elemental-Conductor': 'Elem. Conductor',
  'AWS-Elemental-MediaConnect': 'MediaConnect',
  'AWS-Elemental-MediaConvert': 'MediaConvert',
  'AWS-Elemental-MediaLive': 'MediaLive',
  'AWS-Elemental-MediaPackage': 'MediaPackage',
  'AWS-Elemental-MediaStore': 'MediaStore',
  'AWS-Elemental-MediaTailor': 'MediaTailor',
  'AWS-Elemental-Inference': 'Elemental AI',
  'Amazon-Interactive-Video-Service': 'IVS',
  'AWS-Thinkbox-Deadline': 'Deadline',
  'AWS-Thinkbox-Krakatoa': 'Krakatoa',
  'AWS-Client-VPN': 'Client VPN',
  'AWS-Global-Accelerator': 'Global Accel.',
  'AWS-Site-to-Site-VPN': 'Site-to-Site VPN',
  'AWS-Transit-Gateway': 'Transit Gateway',
  'AWS-Verified-Access': 'Verified Access',
  'Amazon-Application-Recovery-Controller': 'Recovery Control',
  'AWS-Cloud-Development-Kit': 'CDK',
  'AWS-Cloud-Control-API': 'Cloud Control',
  'AWS-Command-Line-Interface': 'CLI',
  'AWS-Fault-Injection-Service': 'Fault Injection',
  'AWS-Infrastructure-Composer': 'Infra Composer',
  'AWS-Tools-and-SDKs': 'Tools & SDKs',
  'AWS-Clean-Rooms': 'Clean Rooms',
  'AWS-Data-Exchange': 'Data Exchange',
  'AWS-Entity-Resolution': 'Entity Resolve',
  'Amazon-Data-Firehose': 'Data Firehose',
  'AWS-B2B-Data-Interchange': 'B2B Interchange',
  'AWS-Express-Workflows': 'Express Flows',
  'AWS-Deep-Learning-AMIs': 'DL AMIs',
  'AWS-Deep-Learning-Containers': 'DL Containers',
  'Amazon-Augmented-AI-A2I': 'Augmented AI',
  'Amazon-Bedrock-AgentCore': 'AgentCore',
  'Amazon-Comprehend-Medical': 'Comprehend Med.',
  'Amazon-Elastic-Inference': 'Elastic Infer.',
  'Amazon-Fraud-Detector': 'Fraud Detector',
  'Amazon-Lookout-for-Equipment': 'Lookout Equip.',
  'Amazon-Lookout-for-Vision': 'Lookout Vision',
  'Amazon-SageMaker-AI': 'SageMaker AI',
  'Amazon-SageMaker-Ground-Truth': 'Ground Truth',
  'Amazon-SageMaker-Studio-Lab': 'Studio Lab',
  'Apache-MXNet-on-AWS': 'MXNet',
  'PyTorch-on-AWS': 'PyTorch',
  'TensorFlow-on-AWS': 'TensorFlow',
  'AWS-End-User-Messaging': 'User Messaging',
  'AWS-Supply-Chain': 'Supply Chain',
  'Amazon-Pinpoint-APIs': 'Pinpoint APIs',
  'Amazon-WorkDocs-SDK': 'WorkDocs SDK',
  'AWS-Billing-Conductor': 'Billing Cond.',
  'AWS-Cost-and-Usage-Report': 'Cost & Usage',
  'AWS-Cost-Explorer': 'Cost Explorer',
  'Reserved-Instance-Reporting': 'RI Reporting',
  'AWS-Training-Certification': 'Training & Cert.',
  'AWS-Professional-Services': 'Pro Services',
  'AWS-Managed-Services': 'Managed Services',
  'AWS-rePost-Private': 'rePost Private',
  'Amazon-GameLift-Servers': 'GameLift Servers',
  'Amazon-GameLift-Streams': 'GameLift Streams',
  'AWS-IoT-Device-Defender': 'Device Defender',
  'AWS-IoT-Device-Management': 'Device Mgmt',
  'AWS-IoT-ExpressLink': 'ExpressLink',
  'AWS-IoT-Device-Tester': 'Device Tester',
  'AWS-Location-Service': 'Location',
  'Amazon-Location-Service': 'Location',
  'AWS-Device-Farm': 'Device Farm',
  'AWS-Ground-Station': 'Ground Station',
  'AWS-Interconnect': 'Interconnect',
  'AWS-RTB-Fabric': 'RTB Fabric',
  'AWS-Storage-Gateway': 'Storage Gateway',
  'AWS-Snowball-Edge': 'Snowball Edge',
  'Amazon-FSx-for-Lustre': 'FSx Lustre',
  'Amazon-FSx-for-NetApp-ONTAP': 'FSx ONTAP',
  'Amazon-FSx-for-OpenZFS': 'FSx OpenZFS',
  'Amazon-FSx-for-WFS': 'FSx Windows',
  'Amazon-S3-on-Outposts': 'S3 on Outposts',
  'Amazon-Security-Lake': 'Security Lake',
  'AWS-Lake-Formation': 'Lake Formation',
  'AWS-Glue-DataBrew': 'Glue DataBrew',
  'AWS-Cloud-Digital-Interface': 'CDI',
  'AWS-Data-Exchange-for-APIs': 'Data Exch. APIs',
  'Amazon-CloudWatch': 'CloudWatch',
  'AWS-CloudFormation': 'CloudFormation',
  'AWS-Step-Functions': 'Step Functions',
  'AWS-Secrets-Manager': 'Secrets Manager',
  'AWS-Marketplace': 'Marketplace',
  'AWS-IoT-Greengrass': 'Greengrass',
  'AWS-IoT-SiteWise': 'SiteWise',
  'AWS-IoT-TwinMaker': 'TwinMaker',
  'AWS-IoT-FleetWise': 'FleetWise',
  'AWS-IoT-Events': 'IoT Events',
  'AWS-IoT-Core': 'IoT Core',
  'AWS-IoT': 'IoT',
};

/** Resource captions that do not fit, or read badly, mechanically. */
const RES_SHORT = {
  'AWS-Backup_AWS-Backup-for-AWS-CloudFormation': 'CloudFormation',
  'AWS-Backup_AWS-Backup-support-for-Amazon-FSx-for-NetApp-ONTAP': 'For FSx ONTAP',
  'AWS-Backup_AWS-Backup-support-for-Amazon-S3': 'For S3',
  'AWS-Backup_AWS-Backup-Support-for-VMware-Workloads': 'For VMware',
  'AWS-Backup_Recovery-Point-Objective': 'RPO',
  'AWS-Backup_Recovery-Time-Objective': 'RTO',
  'AWS-Backup_Virtual-Machine-Monitor': 'VM Monitor',
  'AWS-Backup_Compliance-Reporting': 'Compliance Rep.',
  'AWS-Cloud-WAN_Transit-Gateway-Route-Table-Attachment': 'TGW RT Attach',
  'AWS-Cloud-WAN_Core-Network-Edge': 'Core Net Edge',
  'AWS-Database-Migration-Service_Database-migration-workflow-or-job': 'Migration Job',
  'AWS-Identity-Access-Management_Long-Term-Security-Credential': 'Long-term Cred.',
  'AWS-Identity-Access-Management_Temporary-Security-Credential': 'Temporary Cred.',
  'AWS-Identity-Access-Management_Data-Encryption-Key': 'Data Key',
  'AWS-Identity-Access-Management_IAM-Access-Analyzer': 'Access Analyzer',
  'AWS-Identity-Access-Management_IAM-Roles-Anywhere': 'Roles Anywhere',
  'AWS-Identity-Access-Management_AWS-STS-Alternate': 'STS (alt)',
  'AWS-Key-Management-Service_External-Key-Store': 'External Keys',
  'AWS-Application-Discovery-Service_AWS-Agentless-Collector': 'Agentless Coll.',
  'AWS-Application-Discovery-Service_AWS-Discovery-Agent': 'Discovery Agent',
  'AWS-Application-Discovery-Service_Migration-Evaluator-Collector': 'Evaluator Coll.',
  'AWS-Directory-Service_AWS-Managed-Microsoft-AD': 'Managed AD',
  'AWS-Elemental-MediaConnect_MediaConnect-Gateway': 'MediaConnect GW',
  'Amazon-Elastic-Block-Store_Amazon-Data-Lifecycle-Manager': 'Lifecycle Mgr',
  'Amazon-Elastic-Block-Store_Multiple-Volumes': 'Volumes',
  'Amazon-Elastic-File-System_EFS-Intelligent-Tiering': 'EFS Int. Tiering',
  'Amazon-Elastic-File-System_EFS-One-Zone-Infrequent-Access': 'One Zone-IA',
  'Amazon-Elastic-File-System_EFS-Standard-Infrequent-Access': 'Standard-IA',
  'Amazon-Elastic-File-System_EFS-One-Zone': 'One Zone',
  'Amazon-Elastic-File-System_EFS-Standard': 'EFS Standard',
  'Amazon-Elastic-File-System_Elastic-Throughput': 'Elastic Thruput',
  'Amazon-File-Cache_Hybrid-NFS-linked-datasets': 'Hybrid NFS',
  'Amazon-File-Cache_On-premises-NFS-linked-datasets': 'On-prem NFS',
  'Amazon-File-Cache_S3-linked-datasets': 'S3-linked',
  'Amazon-Simple-Storage-Service_S3-Multi-Region-Access-Points': 'Multi-Region AP',
  'Amazon-Simple-Storage-Service_S3-Object-Lambda-Access-Points': 'Obj Lambda AP',
  'Amazon-Simple-Storage-Service_S3-Glacier-Deep-Archive': 'Deep Archive',
  'Amazon-Simple-Storage-Service_S3-Glacier-Flexible-Retrieval': 'Glacier Flexible',
  'Amazon-Simple-Storage-Service_S3-Glacier-Instant-Retrieval': 'Glacier Instant',
  'Amazon-Simple-Storage-Service_S3-Intelligent-Tiering': 'Intelligent Tier',
  'Amazon-Simple-Storage-Service_S3-Replication-Time-Control': 'Replication TC',
  'Amazon-Simple-Storage-Service_S3-Batch-Operations': 'Batch Operations',
  'Amazon-Simple-Storage-Service_S3-Express-One-Zone': 'Express One Zone',
  'Amazon-Simple-Storage-Service_General-Access-Points': 'Access Points',
  'Amazon-Simple-Storage-Service_Bucket-With-Objects': 'Bucket + Objects',
  'Amazon-Simple-Storage-Service_S3-Object-Lambda': 'Object Lambda',
  'Amazon-Simple-Storage-Service_S3-Storage-Lens': 'Storage Lens',
  'Amazon-Simple-Storage-Service_S3-Object-Lock': 'Object Lock',
  'Amazon-DynamoDB_Amazon-DynamoDB-Accelerator': 'DAX',
  'Amazon-DynamoDB_Standard-Infrequent-Access-Table-Class': 'Std-IA Table',
  'Amazon-DynamoDB_Standard-Access-Table-Class': 'Standard Table',
  'Amazon-DynamoDB_Global-secondary-index': 'GSI',
  'Amazon-Aurora_Trusted-Language-Extensions-for-PostgreSQL': 'Aurora TLE',
  'Amazon-RDS_Trusted-Language-Extensions-for-PostgreSQL': 'RDS TLE',
  'Amazon-Aurora_Amazon-Aurora-Instance-alternate': 'Instance (alt)',
  'Amazon-Aurora_Amazon-RDS-Instance': 'RDS Instance',
  'Amazon-Aurora_Amazon-RDS-Instance-Aternate': 'RDS Inst. (alt)',
  'Amazon-Aurora-MariaDB-Instance-Alternate': 'MariaDB (alt)',
  'Amazon-Aurora-MySQL-Instance-Alternate': 'MySQL (alt)',
  'Amazon-Aurora-Oracle-Instance-Alternate': 'Oracle (alt)',
  'Amazon-Aurora-PostgreSQL-Instance-Alternate': 'PostgreSQL (alt)',
  'Amazon-Aurora-SQL-Server-Instance-Alternate': 'SQL Server (alt)',
  'Amazon-Aurora-MariaDB-Instance': 'MariaDB',
  'Amazon-Aurora-MySQL-Instance': 'MySQL',
  'Amazon-Aurora-Oracle-Instance': 'Oracle',
  'Amazon-Aurora-PIOPS-Instance': 'PIOPS',
  'Amazon-Aurora-PostgreSQL-Instance': 'PostgreSQL',
  'Amazon-Aurora-SQL-Server-Instance': 'SQL Server',
  'Amazon-Aurora-Instance': 'Aurora Instance',
  'Amazon-RDS-Proxy-Instance-Alternate': 'RDS Proxy (alt)',
  'Amazon-RDS-Proxy-Instance': 'RDS Proxy',
  'Amazon-RDS_Blue-Green-Deployments': 'Blue/Green',
  'Amazon-RDS_Multi-AZ-DB-Cluster': 'Multi-AZ Cluster',
  'Amazon-EC2_AWS-Microservice-Extractor-for-.NET': '.NET Extractor',
  'Amazon-EC2_Instance-with-CloudWatch': 'With CloudWatch',
  'Amazon-EC2_Elastic-IP-Address': 'Elastic IP',
  'Amazon-Elastic-Container-Service_ECS-Service-Connect': 'Service Connect',
  'Amazon-Elastic-Container-Service_CopiIoT-CLI': 'Copilot CLI',
  'Amazon-Elastic-Kubernetes-Service_EKS-on-Outposts': 'EKS on Outposts',
  'Amazon-OpenSearch-Service_Cluster-Administrator-Node': 'Admin Node',
  'Amazon-OpenSearch-Service_OpenSearch-Dashboards': 'Dashboards',
  'Amazon-OpenSearch-Service_OpenSearch-Ingestion': 'Ingestion',
  'Amazon-Redshift_Data-Sharing-Governance': 'Data Sharing',
  'Amazon-Redshift_Dense-Compute-Node': 'Dense Compute',
  'Amazon-Redshift_Dense-Storage-Node': 'Dense Storage',
  'Amazon-Redshift_Query-Editor-v2.0': 'Query Editor',
  'Amazon-Redshift_Streaming-Ingestion': 'Streaming Ingest',
  'Amazon-DataZone_Business-Data-Catalog': 'Business Catalog',
  'Amazon-Athena_Data-Source-Connectors': 'Data Connectors',
  'Amazon-CloudSearch_Search-Documents': 'Search Documents',
  'Amazon-MSK_Amazon-MSK-Connect': 'MSK Connect',
  'AWS-Glue_AWS-Glue-for-Ray': 'Glue for Ray',
  'Amazon-EventBridge_Custom-Event-Bus': 'Custom Event Bus',
  'Amazon-EventBridge_Default-Event-Bus': 'Default Bus',
  'Amazon-EventBridge_Saas-Partner-Event': 'SaaS Event',
  'Amazon-EventBridge_Schema-Registry': 'Schema Registry',
  'Amazon-EventBridge-Event': 'Event',
  'Amazon-Simple-Notification-Service_Email-Notification': 'Email Notif.',
  'Amazon-Simple-Notification-Service_HTTP-Notification': 'HTTP Notif.',
  'Amazon-SageMaker-AI_Geospatial-ML': 'Geospatial ML',
  'Amazon-SageMaker-AI_Shadow-Testing': 'Shadow Testing',
  'Amazon-Textract_Analyze-Lending': 'Analyze Lending',
  'Amazon-Managed-Blockchain_Blockchain': 'Blockchain (res)',
  'AWS-Elastic-Beanstalk_Application': 'Beanstalk App',
  'AWS-Elastic-Beanstalk_Deployment': 'Beanstalk Deploy',
  'AWS-Lambda_Lambda-Function': 'Lambda Function',
  'AWS-Cloud9_Cloud9': 'Cloud9 IDE',
  'AWS-Amplify_AWS-Amplify-Studio': 'Amplify Studio',
  'AWS-IoT_Alexa_Enabled-Device': 'Alexa Device',
  'AWS-IoT_Alexa_Voice-Service': 'Alexa Voice',
  'AWS-IoT_Alexa_Skill': 'Alexa Skill',
  'AWS-IoT-Core_Device-Advisor': 'Device Advisor',
  'AWS-IoT-Core_Device-Location': 'Device Location',
  'AWS-IoT-Device-Defender_IoT-Device-Jobs': 'Device Jobs',
  'AWS-IoT-Device-Management_Fleet-Hub': 'Fleet Hub',
  'AWS-IoT-Greengrass_Component-Machine-Learning': 'ML Component',
  'AWS-IoT-Greengrass_Component-Nucleus': 'Nucleus',
  'AWS-IoT-Greengrass_Component-Private': 'Private Comp.',
  'AWS-IoT-Greengrass_Component-Public': 'Public Comp.',
  'AWS-IoT-Greengrass_Interprocess-Communication': 'IPC',
  'AWS-IoT-Greengrass_Stream-Manager': 'Stream Manager',
  'AWS-IoT-SiteWise_Asset-Hierarchy': 'Asset Hierarchy',
  'AWS-IoT-SiteWise_Asset-Properties': 'Asset Properties',
  'AWS-IoT_Thing_Temperature-Humidity-Sensor': 'Temp/Humidity',
  'AWS-IoT_Thing_Temperature-Vibration-Sensor': 'Temp/Vibration',
  'AWS-IoT_Thing_Temperature-Sensor': 'Temp Sensor',
  'AWS-IoT_Thing_Humidity-Sensor': 'Humidity Sensor',
  'AWS-IoT_Thing_Vibration-Sensor': 'Vibration Sensor',
  'AWS-IoT_Thing_Medical-Emergency': 'Medical Emerg.',
  'AWS-IoT_Thing_Police-Emergency': 'Police Emerg.',
  'AWS-IoT_Thing_FreeRTOS-Device': 'FreeRTOS Device',
  'AWS-IoT_Thing_Industrial-PC': 'Industrial PC',
  'AWS-IoT_Over-Air-Update': 'OTA Update',
  'AWS-IoT_LoRaWAN-Protocol': 'LoRaWAN',
  'AWS-IoT_HTTP2-Protocol': 'HTTP/2',
  'AWS-IoT_HTTP_Protocol': 'HTTP',
  'AWS-IoT_MQTT_Protocol': 'MQTT',
  'AWS-IoT_Lambda_Function': 'Lambda (IoT)',
  'AWS-IoT_Fire-TV_Stick': 'Fire TV Stick',
  'AWS-IoT_Fire_TV': 'Fire TV',
  'AWS-IoT_Device-Gateway': 'Device Gateway',
  'AWS-IoT_Desired-State': 'Desired State',
  'AWS-IoT_Reported-State': 'Reported State',
  'AWS-IoT-Hardware-Board': 'Hardware Board',
  'AWS-IoT-Device-Tester': 'Device Tester',
  'AWS-IoT-Rule': 'IoT Rule',
  'Amazon-CloudWatch_Cross-account-Observability': 'Cross-account',
  'Amazon-CloudWatch_Event-Event-Based': 'Event (event)',
  'Amazon-CloudWatch_Event-Time-Based': 'Event (time)',
  'Amazon-CloudWatch_Metrics-Insights': 'Metrics Insights',
  'Amazon-CloudWatch_Data-Protection': 'Data Protection',
  'AWS-CloudTrail_CloudTrail-Lake': 'CloudTrail Lake',
  'AWS-License-Manager_Application-Discovery': 'App Discovery',
  'AWS-License-Manager_License-Blending': 'License Blending',
  'AWS-Organizations_Management-Account': 'Mgmt Account',
  'AWS-Organizations_Organizational-Unit': 'Org Unit',
  'AWS-Systems-Manager_Application-Manager': 'App Manager',
  'AWS-Systems-Manager_Maintenance-Windows': 'Maint. Windows',
  'AWS-Systems-Manager_Incident-Manager': 'Incident Manager',
  'AWS-Systems-Manager_Parameter-Store': 'Parameter Store',
  'AWS-Systems-Manager_Change-Calendar': 'Change Calendar',
  'AWS-Systems-Manager_Session-Manager': 'Session Manager',
  'AWS-Trusted-Advisor_Checklist-Fault-Tolerant': 'Fault Tolerance',
  'AWS-Trusted-Advisor_Checklist-Performance': 'Performance',
  'AWS-Trusted-Advisor_Checklist-Security': 'Security Check',
  'AWS-Trusted-Advisor_Checklist-Cost': 'Cost Check',
  'AWS-Transfer-Family_AWS-AS2': 'AS2',
  'AWS-Transfer-Family_AWS-FTP': 'FTP',
  'AWS-Transfer-Family_AWS-FTPS': 'FTPS',
  'AWS-Transfer-Family_AWS-SFTP': 'SFTP',
  'Amazon-CloudFront_Download-Distribution': 'Download Dist.',
  'Amazon-CloudFront_Streaming-Distribution': 'Streaming Dist.',
  'Amazon-CloudFront_Functions': 'CF Functions',
  'Amazon-Route-53-Hosted-Zone': 'Hosted Zone',
  'Amazon-Route-53_Resolver-DNS-Firewall': 'DNS Firewall',
  'Amazon-Route-53_Resolver-Query-Logging': 'Query Logging',
  'Amazon-Route-53_Readiness-Checks': 'Readiness Checks',
  'Amazon-Route-53_Routing-Controls': 'Routing Controls',
  'Amazon-VPC_Elastic-Network-Adapter': 'ENA',
  'Amazon-VPC_Elastic-Network-Interface': 'ENI',
  'Amazon-VPC_Network-Access-Analyzer': 'Access Analyzer',
  'Amazon-VPC_Network-Access-Control-List': 'Network ACL',
  'Amazon-VPC_Reachability-Analyzer': 'Reachability',
  'Amazon-VPC_Virtual-private-cloud-VPC': 'VPC (resource)',
  'Amazon-VPC_Peering-Connection': 'Peering',
  'Amazon-VPC_Traffic-Mirroring': 'Traffic Mirror',
  'Amazon-VPC_VPN-Connection': 'VPN Connection',
  'AWS-App-Mesh_Virtual-Gateway': 'Virtual Gateway',
  'AWS-Direct-Connect_Gateway': 'DX Gateway',
  'AWS-Transit-Gateway_Attachment': 'TGW Attachment',
  'Elastic-Load-Balancing_Application-Load-Balancer': 'ALB',
  'Elastic-Load-Balancing_Classic-Load-Balancer': 'Classic LB',
  'Elastic-Load-Balancing_Gateway-Load-Balancer': 'Gateway LB',
  'Elastic-Load-Balancing_Network-Load-Balancer': 'NLB',
  'Amazon-Braket_Embedded-Simulator': 'Embedded Sim.',
  'Amazon-Braket_Managed-Simulator': 'Managed Sim.',
  'Amazon-Braket_Noise-Simulator': 'Noise Sim.',
  'Amazon-Braket_Tensor-Network': 'Tensor Network',
  'Amazon-Braket_Simulator-1': 'Simulator 1',
  'Amazon-Braket_Simulator-2': 'Simulator 2',
  'Amazon-Braket_Simulator-3': 'Simulator 3',
  'Amazon-Braket_Simulator-4': 'Simulator 4',
  'AWS-Certificate-Manager_Certificate-Authority': 'Cert Authority',
  'AWS-Shield_AWS-Shield-Advanced': 'Shield Advanced',
  'AWS-Storage-Gateway_Amazon-FSx-File-Gateway': 'FSx File GW',
  'AWS-Storage-Gateway_Amazon-S3-File-Gateway': 'S3 File GW',
  'AWS-Storage-Gateway_Noncached-Volume': 'Noncached Vol.',
  'AWS-Storage-Gateway_Virtual-Tape-Library': 'Virtual Tape Lib',
  'AWS-Storage-Gateway_Cached-Volume': 'Cached Volume',
  'AWS-Snowball_Snowball-Import-Export': 'Import/Export',
  'Amazon-Pinpoint_Journey': 'Journey',
  'AWS-Mainframe-Modernization_Analyzer': 'MF Analyzer',
  'AWS-Mainframe-Modernization_Compiler': 'MF Compiler',
  'AWS-Mainframe-Modernization_Converter': 'MF Converter',
  'AWS-Mainframe-Modernization_Developer': 'MF Developer',
  'AWS-Mainframe-Modernization_Runtime': 'MF Runtime',
  'AWS-Management-Console': 'Console',
  'Programming-Language': 'Prog. Language',
  'Generic-Application': 'Application',
  'Authenticated-User': 'Auth. User',
  'Magnifying-Glass': 'Search',
  'AWS-Cloud-Digital-Interface': 'CDI',
  'Amazon-Simple-Storage-Service_S3-On-Outposts': 'Outposts (res)',
  'Amazon-Simple-Storage-Service_VPC-Access-Points': 'VPC Access Pts',
  'Amazon-ElastiCache_ElastiCache-for-Valkey': 'Valkey',
  'Amazon-ElastiCache_ElastiCache-for-Redis': 'Redis OSS',
  'Amazon-ElastiCache_ElastiCache-for-Memcached': 'Memcached',
};

/** Group icon file stem → [word, name, short]. */
export const GROUPS = {
  'AWS-Cloud': ['aws-group-cloud', 'AWS Cloud', 'Cloud'],
  'AWS-Cloud_Dark': ['aws-group-cloud-dark', 'AWS Cloud (dark)', 'Cloud (dark)'],
  'AWS-Cloud-logo': ['aws-group-cloud-logo', 'AWS Cloud logo', 'Cloud logo'],
  'AWS-Cloud-logo_Dark': ['aws-group-cloud-logo-dark', 'AWS Cloud logo (dark)', 'Logo (dark)'],
  'Region': ['aws-group-region', 'AWS Region', 'Region'],
  'Virtual-private-cloud-VPC': ['aws-group-vpc', 'Virtual private cloud (VPC)', 'VPC group'],
  'Public-subnet': ['aws-group-public-subnet', 'Public subnet', 'Public subnet'],
  'Private-subnet': ['aws-group-private-subnet', 'Private subnet', 'Private subnet'],
  'AWS-Account': ['aws-group-account', 'AWS Account', 'Account'],
  'Auto-Scaling-group': ['aws-group-auto-scaling', 'Auto Scaling group', 'Auto Scaling'],
  'Corporate-data-center': ['aws-group-corporate-data-center', 'Corporate data center', 'Data center'],
  'EC2-instance-contents': ['aws-group-ec2-instance-contents', 'EC2 instance contents', 'EC2 contents'],
  'Server-contents': ['aws-group-server-contents', 'Server contents', 'Server contents'],
  'Spot-Fleet': ['aws-group-spot-fleet', 'Spot Fleet', 'Spot Fleet'],
  'AWS-IoT-Greengrass-Deployment': ['aws-group-iot-greengrass-deployment', 'AWS IoT Greengrass Deployment', 'Greengrass dep.'],
};

/** Short captions for the category icons (all fit except these). */
const CAT_SHORT = {
  'Application-Integration': 'App Integration',
  'Artificial-Intelligence': 'AI',
  'Business-Applications': 'Business Apps',
  'Cloud-Financial-Management': 'Cloud Financial',
  'Customer-Enablement': 'Cust. Enablement',
  'Customer-Experience': 'Cust. Experience',
  'Front-End-Web-Mobile': 'Web & Mobile',
  'Internet-of-Things': 'IoT',
  'Management-Tools': 'Management',
  'Migration-Modernization': 'Migration',
  'Multicloud-and-Hybrid': 'Multicloud',
  'Networking-Content-Delivery': 'Networking',
  'Quantum-Technologies': 'Quantum',
  'Security-Identity': 'Security',
  'End-User-Computing': 'End User Comp.',
};

export const slug = (s) => s.toLowerCase()
  .replace(/&/g, 'and').replace(/\.net/g, 'dotnet').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

const words = (base) => base.trim().replace(/-/g, ' ').replace(/\s+/g, ' ');
const vendorless = (s) => s.replace(/^(Amazon|AWS)\s+/, '');
const vendorOf = (base) => (/^Amazon[-\s]/.test(base) ? 'Amazon' : /^AWS[-\s]/.test(base) ? 'AWS' : '');

/** The caption rule, as code. Returns the reason a caption fails, or ''. */
export function captionFault(short) {
  if (!short) return 'empty';
  if (short.length > 16) return `${short.length} chars`;
  const long = short.split(/\s+/).find((w) => w.length > 14);
  if (long) return `"${long}" is ${long.length} chars in one word`;
  if (/^(Amazon|AWS)\b/.test(short)) return 'leads with the vendor';
  return '';
}

export function serviceShort(base) {
  return SHORT[base] ?? vendorless(words(base));
}

/**
 * Every vendored icon, named. `manifest` is the importer's `manifest.json`.
 * Returns entries in manifest order with `key` = the vendored path minus `.svg`.
 */
export function awsCatalogue(manifest) {
  const serviceBases = manifest.icons.filter((i) => i.set === 'services')
    .map((i) => i.file.split('/').pop().replace(/^Arch_|_48\.svg$/g, '').replace(/_Light$/, ''));
  // resource prefixes spelled differently from the service file
  const knownPrefixes = [...new Set([...serviceBases, ...Object.keys(SHORT)])].sort((a, b) => b.length - a.length);

  const out = [];
  for (const it of manifest.icons) {
    const key = it.file.replace(/\.svg$/, '');
    const file = it.file.split('/').pop();
    if (it.set === 'services') {
      const base = file.replace(/^Arch_|_48\.svg$/g, '').replace(/_Light$/, '');
      const name = words(base).replace(/ & /g, ' & ');
      out.push({
        key, kind: 'service', category: it.category, base, name,
        short: serviceShort(base), word: `aws-${slug(vendorless(name))}`,
        alt: [slug(name), slug(vendorless(name))],
      });
    } else if (it.set === 'resources') {
      const stem = file.replace(/^Res_|_48(_Light)?\.svg$/g, '').trim();
      const category = RES_CATEGORY[it.category] ?? it.category;
      let svc = '', res = stem;
      if (stem.includes('_')) {
        const i = stem.indexOf('_');
        svc = stem.slice(0, i); res = stem.slice(i + 1);
      } else {
        const p = knownPrefixes.find((b) => stem.startsWith(b + '-'));
        if (p) { svc = p; res = stem.slice(p.length + 1); }
      }
      const resWords = words(res.replace(/_/g, ' '));
      const svcShort = svc ? serviceShort(svc) : '';
      // "Lambda Lambda Function" → "Lambda Function"; "Amazon MSK Amazon MSK Connect"
      let resPart = vendorless(resWords);
      if (svcShort && resPart.toLowerCase().startsWith(svcShort.toLowerCase() + ' ')) {
        resPart = resPart.slice(svcShort.length + 1);
      }
      const vendor = vendorOf(svc);
      // "Amazon S3 Standard", but "AWS Elastic Beanstalk Application": an
      // abbreviation AWS itself uses stands in for the name, a shortened
      // caption does not
      const svcName = /^[A-Z0-9]{2,5}$/.test(svcShort) ? svcShort : vendorless(words(svc));
      const name = svc
        ? `${vendor ? vendor + ' ' : ''}${svcName} ${resPart}`.replace(/\s+/g, ' ').trim()
        : resWords;
      const short = RES_SHORT[stem] ?? vendorless(resWords);
      out.push({
        key, kind: 'resource', category, base: stem, service: svc, name, short,
        word: `aws-${slug(svc ? `${vendorless(words(svc))} ${resPart}` : `resource ${resWords}`)}`,
        alt: svc
          ? [slug(`${svcShort} ${resPart}`), slug(`${vendorless(words(svc))} ${vendorless(resWords)}`)]
          : [slug(`general ${resWords}`)],
      });
    } else if (it.set === 'groups') {
      const stem = file.replace(/_32(_Dark)?\.svg$/, (_m, d) => (d ? '_Dark' : ''));
      const g = GROUPS[stem];
      if (!g) throw new Error(`unnamed AWS group icon ${file} — add it to GROUPS in awsNames.mjs`);
      out.push({ key, kind: 'group', category: 'Groups', base: stem, word: g[0], name: g[1], short: g[2], alt: [] });
    } else if (it.set === 'categories') {
      const cat = file.replace(/^Arch-Category_|_48\.svg$/g, '');
      const label = CATEGORY_LABEL[cat] ?? words(cat);
      out.push({
        key, kind: 'category', category: 'Categories', base: cat,
        word: `aws-category-${slug(cat)}`, name: `AWS category: ${label}`,
        short: CAT_SHORT[cat] ?? label, alt: [`aws-category-${slug(label)}`],
      });
    }
  }
  // Two services ship in two category folders each (Compute Optimizer in
  // Compute and Management, Kinesis Video Streams in Analytics and Media).
  // Same artwork both times — keep the first, so the grid shows it once.
  const seen = new Set();
  const once = out.filter((e) => {
    if (e.kind !== 'service') return true;
    if (seen.has(e.base)) return false;
    seen.add(e.base);
    return true;
  });
  // `key` is what the app refers to an icon by — `svc/Amazon-Simple-Storage-Service`,
  // `res/Amazon-VPC_NAT-Gateway`, `grp/Region`, `cat/Compute` — and `file` the
  // vendored path it is read from
  const PREFIX = { service: 'svc', resource: 'res', group: 'grp', category: 'cat' };
  for (const e of once) { e.file = `${e.key}.svg`; e.key = `${PREFIX[e.kind]}/${e.base}`; }
  // a resource whose word a service already owns (EC2 Auto Scaling) yields
  const taken = new Set(once.filter((e) => e.kind === 'service').map((e) => e.word));
  for (const e of once) {
    if (e.kind === 'resource' && taken.has(e.word)) e.word += '-resource';
    taken.add(e.word);
  }
  return once;
}
