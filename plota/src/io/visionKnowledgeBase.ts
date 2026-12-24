/**
 * Internal High-Quality Cloud Architecture Knowledge Base for Plota Vision Import
 * Distilled from 316 AWS Reference Architectures + Plota's 916-icon catalog.
 *
 * Provides:
 *  - OCR typo normalization ("aamazon s3 website" -> "Amazon S3 website" -> aws-s3)
 *  - Strict separation between Service nodes, Container/Group boundaries, and Legends
 *  - Canonical AWS/Cloud service-to-icon mapping
 *  - Directed flow priors for tie-breaking ambiguous arrowheads
 */

import { serviceForLabel } from '../ai/services.ts';

export type RegionRole = 'legend' | 'container' | 'service';

const CAMEL_BRANDS = new Set([
  'CloudFront', 'CloudFormation', 'CloudWatch', 'CloudTrail', 'OpenID',
  'AppSync', 'DynamoDB', 'ElastiCache', 'QuickSight', 'OpenSearch',
  'SageMaker', 'EventBridge', 'DirectConnect', 'Route53', 'StepFunctions',
]);

const CLOUD_LEXICON_TOKENS = [
  'Amazon', 'CloudWatch', 'CloudFormation', 'CloudFront', 'CloudTrail', 'DynamoDB',
  'ElastiCache', 'EventBridge', 'StepFunctions', 'SageMaker', 'OpenSearch',
  'Notification', 'Destination', 'Availability', 'Tracking', 'Scaling', 'Graviton',
  'Deployable', 'Solution', 'Monitoring', 'Management', 'Authentication', 'Application',
] as const;

function editDistLe2(a: string, b: string): number {
  const la = a.length, lb = b.length;
  if (Math.abs(la - lb) > 2) return 3;
  const dp = new Array<number>(lb + 1);
  for (let j = 0; j <= lb; j++) dp[j] = j;
  for (let i = 1; i <= la; i++) {
    let prev = dp[0];
    dp[0] = i;
    let rowMin = dp[0];
    for (let j = 1; j <= lb; j++) {
      const tmp = dp[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
      prev = tmp;
      if (dp[j] < rowMin) rowMin = dp[j];
    }
    if (rowMin > 2) return 3;
  }
  return dp[lb];
}

function fuzzyRepairWord(word: string): string {
  if (word.length < 6 || !/^[A-Za-z]+$/.test(word)) return word;
  const low = word.toLowerCase();
  for (const canon of CLOUD_LEXICON_TOKENS) {
    if (canon.toLowerCase() === low) return word;
  }
  let best = word;
  let bestD = 3;
  for (const canon of CLOUD_LEXICON_TOKENS) {
    const cLow = canon.toLowerCase();
    const d = editDistLe2(low, cLow);
    if (d < bestD && (d <= 1 || (word.length >= 9 && d <= 2))) {
      bestD = d;
      best = canon;
    }
  }
  return best;
}

export function normalizeVisionText(raw: string): string {
  if (!raw) return '';
  let t = raw
    .replace(/^[^\x00-\x7F]+\s*/, '')
    .replace(/\s*[^\x00-\x7F]+$/, '');

  // Fix common OCR misspellings of cloud vendors & services
  t = t
    .replace(/\ba+\s*m+\s*a\s*z[o0]n?\b/gi, 'Amazon')
    .replace(/\ba+\s*w+\s*s\b|\baiws\b|\ba\/vs\b|\baw5\b/gi, 'AWS')
    .replace(/\b(?:1oT|l0T|loT|l0t)\b/g, 'IoT')
    .replace(/\bav[as]ill?[ia]b[ia]lity\s*z[o0]ne\b/gi, 'Availability Zone')
    .replace(/\bpub[il]c\s*hosted\b/gi, 'Public Hosted')
    .replace(/\bgatenay\b|\bgatevvay\b|\bgaleway\b/gi, 'Gateway')
    .replace(/\b(?:ap|aft|ar)\s+gateway\b/gi, 'API Gateway')
    .replace(/\bclou[o0]watch\b|\bcloudvvatch\b/gi, 'CloudWatch')
    .replace(/\bclou[o0]trai[l1]\b|\bcloudtrall\b/gi, 'CloudTrail')
    .replace(/\b(?:goud|qoud|coud)f?r[o0]nt\b|\bFromt\b/gi, 'CloudFront')
    .replace(/\bLooeles\s*Monitoring\s*&?\b/gi, 'Logging & Monitoring')
    .replace(/\bHaghly\s*Available\b/gi, 'Highly Available Connection')
    .replace(/\bnazon\b/gi, 'Amazon')
    .replace(/\bS53\b/gi, 'S3')
    .replace(/\bBuck\b/gi, 'Bucket')
    .replace(/\b1am\b/gi, 'IAM')
    .replace(/\bamazon\s*53\b|\bamazon\s*3(?=\s+(?:event|object|bucket|put|get|notification|trigger|upload))/gi, 'Amazon S3')
    .replace(/\bs\s+bject\s+upload\b/gi, 'S3 object upload')
    .replace(/\bmanage\s*nent\b/gi, 'Management')
    .replace(/\bmanag\b|\bmanage\b(?=\s*$)/gi, 'Manager')
    .replace(/\bcerti[fl]?[il]cate\b|\bcerificate\b/gi, 'Certificate')
    .replace(/\bweb\s*site\b|\bwcbsilc\b|\bwebsi[l1]e\b|\bwebsde\b|\bwebside\b/gi, 'Website')
    .replace(/\bbuch\b/gi, 'Bucket')
    .replace(/\bdwect\b/gi, 'Direct')
    .replace(/\bmcmbers\b/gi, 'members')
    .replace(/\bsyslems\b/gi, 'systems')
    .replace(/\bsnc-?[1l][o0]-?ste\s*vpn\b|\bshe-?(?:to|10)-?ste\s*vpn\b|\bsite-?[l1i]o-?site\s*vpn\b|\bstie-?to-?ske\s*vpn\b/gi, 'Site-to-Site VPN')
    .replace(/\braw\s*dal[al]\b/gi, 'Raw Data')
    .replace(/\bcomputed\s*dal[al]\b/gi, 'Computed Data')
    .replace(/\blooaies\s*monitoring\s*&?\b|\blogging\s*(?:&|and)?\s*mo[ns]itoring(?:\s*&)?/gi, 'Logging & Monitoring')
    .replace(/\blogging\s*&\s*monitoring\s*&+\s*$/gi, 'Logging & Monitoring')
    .replace(/\bdata\s*la\b/gi, 'Data Lake')
    .replace(/\bvirter\b|\bw\s+riter\b/gi, 'Writer')
    .replace(/\bseceny\b/gi, 'Security')
    .replace(/\banagtics\b/gi, 'Analytics')
    .replace(/\bleg[ao]?l[il1t]{0,3}[eé]?[sz]?\b|\blegalit[il1]es\b|\blegales\b|\blegalnes\b/gi, 'Legalities')
    .replace(/\bscailing\b|\bscaing\b/gi, 'Scaling')
    .replace(/\b(aurra|asazan|areazen|asror2|asrona|arralcn)\b/gi, 'Aurora')
    .replace(/\bcomponenttemplate\b/gi, 'component template')
    .replace(/\bDockerimage\b/gi, 'Docker image')
    .replace(/\bS3replication\b/gi, 'S3 replication')
    .replace(/\bECRreplication\b/gi, 'ECR replication')
    .replace(/\bAvailablity\b/gi, 'Availability')
    .replace(/\bh[io]gh[a-z]*\s*availab[a-z]*(?:\s*conn[a-z]*)?\b/gi, 'Highly Available Connection')
    .replace(/\bRrsk\s+Managemen\b/gi, 'Risk Management')
    .replace(/\bAmaz\s+Cognito\b/gi, 'Amazon Cognito')
    .replace(/\bF[ai][tl]?[il1]?gue\s+(?:R[il]?sk\s+)?(?:Managem[a-z]*|[\w&.-]+)$/gi, 'Fatigue Risk Management')
    .replace(/\bF[ai][tl]?[il1]?gue\b/gi, 'Fatigue')
    .replace(/\bTraming\b|\bTraning\b/gi, 'Training')
    .replace(/^(?:.*\b(?:tol|tel)\b.*\b(?:transp|stranspo)\b.*|(?:hotel\s*)?&\s*tran[a-z]*)$/gi, 'Hotel & Transport')
    .replace(/\bPutac\b|\bPub[ao]ic\b/gi, 'Public')
    .replace(/\b[VW]S\s+Key\s+Manag\w*/gi, 'AWS Key Management Service')
    .replace(/\bGateway\s+Avi\b/gi, 'Amazon API Gateway')
    .replace(/\bmob[il1]le\s*a[p]{1,2}s?\b/gi, 'Mobile Apps')
    .replace(/\bcrew\s*m[ce]mbers?\b/gi, 'Crew members')
    .replace(/\b(?:priv[ai]te|prlvate)\s*(?:alb|al8|a1b|alr)\b/gi, 'Private ALB')
    .replace(/\bdata[be]a[sz]e?\b|\bdatae\b|\bdatab\b/gi, 'DATABASE')
    .replace(/\b[Rr][ce][ao]d[ceoa]?r\b|\b[Rr]eade[rn]?\b/gi, 'Reader')
    .replace(/\b(?:[VW]|VV)[rn][il1t]?[t1][ceoa]?r\b/gi, 'Writer');

  t = t.replace(/\b(AWS|Amazon|OpenID|Docker|Data|Step|Cloud)(S3|[A-Z][a-z0-9]+)/g, (m, a, b) =>
    CAMEL_BRANDS.has(m) ? m : `${a} ${b}`,
  );
  t = t.split(/\s+/).map(fuzzyRepairWord).join(' ');
  return t.replace(/\s+/g, ' ').trim();
}

export const SERVICE_ICON_RULES: Array<[RegExp, string]> = [
  [/template/i, 'file'],
  [/docker\s*image|\bdocker\b/i, 'docker'],
  [/certificate\s*manag|\bacm\b/i, 'aws-certificate-manager'],
  [/route\s*53|hosted\s*zone|\bdns\b/i, 'aws-route53'],
  [/cloud\s*front|\bcdn\b/i, 'aws-cloudfront'],
  [/\bwaf\b|web\s*application\s*firewall/i, 'aws-waf'],
  [/cognito/i, 'aws-cognito'],
  [/open\s*id|\boidc\b/i, 'key'],
  [/app\s*sync/i, 'aws-appsync'],
  [/api\s*gateway|^gateway$/i, 'aws-api-gateway'],
  [/step\s*functions/i, 'aws-step-functions'],
  [/cloud\s*formation/i, 'aws-cloudformation'],
  [/\blambda\b/i, 'aws-lambda'],
  [/\bfargate\b/i, 'aws-fargate'],
  [/\becs\b|elastic\s*container\s*service/i, 'aws-ecs'],
  [/\beks\b|kubernetes/i, 'aws-eks'],
  [/\becr\b|amazonecr|elastic\s*container\s*registry/i, 'aws-ecr'],
  [/nginx|web\s*server.*ec2|\bec2\b|\bspot\s*instances?\b|\bgraviton\b/i, 'aws-ec2'],
  [/auto\s*scaling/i, 'aws-auto-scaling-group'],
  [/code\s*commit/i, 'aws-codecommit'],
  [/dynamo\s*db/i, 'aws-dynamodb'],
  [/\baurora\b/i, 'aws-aurora'],
  [/\brds\b|read\s*replica|stand-?by/i, 'aws-rds'],
  [/redshift/i, 'aws-redshift'],
  [/elasti\s*cache|\bredis\b|\bmemcached\b/i, 'aws-elasticache'],
  [/s3\s*event\s*notification|event\s*notification/i, 'aws-eventbridge'],
  [/\bs3\b|s3\s*website|website\s*bucket|\bbucket\b/i, 'aws-s3'],
  [/amazon\s*mq|\bmq\b/i, 'aws-mq'],
  [/\bsqs\b|simple\s*queue/i, 'aws-sqs'],
  [/\bsns\b|simple\s*notification/i, 'aws-sns'],
  [/event\s*bridge/i, 'aws-eventbridge'],
  [/kinesis\s*data\s*streams/i, 'aws-kinesis-data-streams'],
  [/kinesis/i, 'aws-kinesis'],
  [/greengrass\s*component/i, 'aws-iot-greengrass-component'],
  [/greengrass\s*message\s*broker|interprocess\s*communication/i, 'aws-iot-greengrass-interprocess-communication'],
  [/greengrass/i, 'aws-iot-greengrass'],
  [/iot\s*core/i, 'aws-iot-core'],
  [/critical\s*iot\s*devices?|freertos\s*device/i, 'aws-iot-thing-freertos-device'],
  [/iot\s*devices?|iot\s*sensor|temperature\s*sensor/i, 'aws-iot-thing-temperature-sensor'],
  [/\biot\b/i, 'aws-iot-core'],
  [/\bglue\b/i, 'aws-glue'],
  [/athena/i, 'aws-athena'],
  [/quick\s*sight/i, 'aws-quicksight'],
  [/open\s*search|elastic\s*search/i, 'aws-opensearch'],
  [/sage\s*maker/i, 'aws-sagemaker'],
  [/bedrock/i, 'aws-bedrock'],
  [/internet\s*gateway/i, 'aws-internet-gateway'],
  [/nat\s*gateway/i, 'aws-nat-gateway'],
  [/direct\s*connect/i, 'aws-direct-connect'],
  [/\bvpn\b|site-to-site/i, 'aws-site-to-site-vpn'],
  [/transit\s*gateway/i, 'aws-transit-gateway'],
  [/load\s*balancer|\balb\b|\bnlb\b|\belb\b/i, 'aws-alb'],
  [/cloud\s*watch|time[- ]?based\s*event/i, 'aws-cloudwatch'],
  [/cloud\s*trail/i, 'aws-cloudtrail'],
  [/health\s*dashboard/i, 'aws-health-dashboard'],
  [/\biam\b/i, 'aws-iam'],
  [/key\s*management|\bkms\b/i, 'aws-kms'],
  [/secrets\s*manager/i, 'aws-secrets-manager'],
  [/certificate\s*manager|\bacm\b/i, 'aws-certificate-manager'],
  [/\bshield\b/i, 'aws-shield'],
  [/guard\s*duty/i, 'aws-guardduty'],
  [/security\s*hub/i, 'aws-security-hub'],
  [/inspector/i, 'aws-inspector'],
  [/\befs\b/i, 'aws-efs'],
  [/\bfsx\b/i, 'aws-fsx'],
  [/amplify/i, 'aws-amplify'],
  [/mobile\s*apps?|\bmobile\b|\bphone\b|\bsmartphone\b/i, 'smartphone'],
  [/api\s*access|\bui\b|browser|web\s*portal/i, 'laptop'],
  [/crew\s*members?|corporate\s*users?|\busers?\b/i, 'user'],
  [/core\s*router|\brouter\b/i, 'router'],
  [/other\s*systems|\bserver\b/i, 'server'],
];

export function resolveVisionServiceIcon(rawText: string): string | undefined {
  const norm = normalizeVisionText(rawText)
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/amazon([a-z0-9])/gi, 'amazon $1')
    .replace(/aws([a-z0-9])/gi, 'aws $1')
    .replace(/\bio\s+t\b/gi, 'iot');
  if (!norm) return undefined;
  for (const [re, icon] of SERVICE_ICON_RULES) {
    if (re.test(norm)) return icon;
  }
  return serviceForLabel(norm)?.icon;
}

const CONTAINER_BADGE_RULES: Array<[RegExp, string]> = [
  [/\baws\s*cloud\b/i, 'aws-group-cloud-logo-dark'],
  [/\bcloud\b/i, 'aws-cloud'],
  [/\bedge\b|\bserver\b/i, 'aws-group-server-contents'],
  [/\bdata\s*center\b|\bon-?premises\b/i, 'aws-group-corporate-data-center'],
  [/\bauto\s*scaling\b/i, 'aws-auto-scaling-group'],
  [/\bvpc\b/i, 'aws-vpc-group'],
  [/\bregion\b/i, 'aws-region'],
  [/\bgreengrass\b/i, 'aws-group-iot-greengrass-deployment'],
  [/\bec2\b/i, 'aws-group-ec2-instance-contents'],
];

export function resolveContainerBadgeIcon(rawTitle: string): string | undefined {
  const norm = normalizeVisionText(rawTitle);
  for (const [re, icon] of CONTAINER_BADGE_RULES) {
    if (re.test(norm)) return icon;
  }
  return undefined;
}

const LEGEND_RE = /^(legend|key|symbols|notation)\b/i;
const CONTAINER_RE = /\b(workflow|account|cloud|vpc|subnet|availability\s*zone|auto\s*scaling(\s*group)?|zone|tier|region|cluster|data\s*store|compute(\s+implementation)?|user\s*interface|authentication|on-premises|corporate\s*data(\s*center)?|data\s*center|security|logging|monitoring|data\s*lake|edge|network|database|application|analytics|highly\s*available\s*connection)\b/i;

export function classifyRegionRole(rawText: string): RegionRole {
  const norm = normalizeVisionText(rawText);
  if (LEGEND_RE.test(norm)) return 'legend';
  const hasExplicitContainerWord = CONTAINER_RE.test(norm);
  const icon = resolveVisionServiceIcon(norm);
  // A service like "Amazon S3 Website Bucket" or "ALB" must NEVER become a container
  // unless it explicitly names a container/workflow boundary (e.g. "AWS Step Functions workflow").
  if (icon === 'aws-route53') return 'service';
  if (icon && !hasExplicitContainerWord) return 'service';
  if (hasExplicitContainerWord) return 'container';
  return 'service';
}

/**
 * Directed flow priors distilled from 316 AWS reference architectures.
 * Used as a tie-breaker when a visual connector has ambiguous arrowhead density.
 */
export const FLOW_RANK_ORDER: Record<string, number> = {
  user: 1,
  smartphone: 1,
  laptop: 2,
  router: 2,
  server: 2,
  'aws-direct-connect': 3,
  'aws-site-to-site-vpn': 3,
  'aws-transit-gateway': 4,
  'aws-auto-scaling': 7,
  'aws-auto-scaling-group': 7,
  'aws-iot-thing-freertos-device': 1,
  'aws-iot-thing-temperature-sensor': 1,
  'aws-iot-sensor': 1,
  'aws-route53': 3,
  'aws-waf': 4,
  'aws-cloudfront': 5,
  'aws-cognito': 5,
  key: 5,
  'aws-api-gateway': 6,
  'aws-appsync': 6,
  'aws-alb': 7,
  'aws-iot-greengrass-component': 7,
  'aws-iot-greengrass': 7,
  'aws-iot-greengrass-interprocess-communication': 8,
  'aws-lambda': 8,
  'aws-ecs': 8,
  'aws-eks': 8,
  'aws-fargate': 8,
  'aws-ec2': 8,
  'aws-iot-core': 9,
  'aws-step-functions': 9,
  'aws-cloudformation': 9,
  'aws-sqs': 9,
  'aws-sns': 9,
  'aws-eventbridge': 9,
  'aws-kinesis': 10,
  'aws-kinesis-data-streams': 10,
  'aws-elasticache': 10,
  'aws-dynamodb': 10,
  'aws-aurora': 10,
  'aws-rds': 10,
  'aws-s3': 11,
  'aws-quicksight': 12,
  'aws-cloudwatch': 12,
  'aws-cloudtrail': 12,
  'aws-health-dashboard': 12,
  'aws-iam': 11,
  'aws-kms': 11,
  'aws-secrets-manager': 11,
  'aws-certificate-manager': 11,
};

export type VisionDiagramType =
  | 'iot-edge'
  | 'aws-architecture'
  | 'azure-architecture'
  | 'gcp-architecture'
  | 'flowchart'
  | 'generic';

export function inferDiagramTypeAndLegend(
  containers: Array<{ text?: string }>,
  nodes: Array<{ icon?: string; shape?: string; text?: string }>,
): { diagramType: VisionDiagramType; legend: Array<[string, string]> } {
  const hasShapes = nodes.some((n) => Boolean(n.shape));
  const iconsStr = nodes.map((n) => n.icon || '').join(' ').toLowerCase();
  const contStr = containers.map((c) => c.text || '').join(' ').toLowerCase();

  if (iconsStr.includes('iot') || iconsStr.includes('greengrass') || /\bedge\b/.test(contStr)) {
    return {
      diagramType: 'iot-edge',
      legend: [
        ['process', 'Edge / IoT Device'],
        ['data', 'Broker / Stream'],
        ['e', 'Telemetry / Message Flow'],
      ],
    };
  }
  if (iconsStr.includes('aws-') || /\baws\b/.test(contStr)) {
    return {
      diagramType: 'aws-architecture',
      legend: [
        ['process', 'AWS Service'],
        ['data', 'Storage / Database'],
        ['e', 'Request / Data Flow'],
        ['edash', 'Async / Replication'],
      ],
    };
  }
  if (iconsStr.includes('azure-') || /\bazure\b/.test(contStr)) {
    return {
      diagramType: 'azure-architecture',
      legend: [
        ['process', 'Azure Service'],
        ['data', 'Data Store'],
        ['e', 'Data Flow'],
      ],
    };
  }
  if (iconsStr.includes('gcp-') || /\bgoogle\s*cloud\b|\bgcp\b/.test(contStr)) {
    return {
      diagramType: 'gcp-architecture',
      legend: [
        ['process', 'GCP Service'],
        ['data', 'Data Store'],
        ['e', 'Data Flow'],
      ],
    };
  }
  if (hasShapes) {
    return {
      diagramType: 'flowchart',
      legend: [
        ['start', 'Start / Trigger'],
        ['process', 'Process Step'],
        ['decision', 'Decision / Branch'],
        ['e', 'Primary Flow'],
        ['eyes', 'Yes / Pass'],
        ['eno', 'No / Fail'],
      ],
    };
  }
  return {
    diagramType: 'generic',
    legend: [
      ['process', 'Component / Node'],
      ['data', 'Store / Resource'],
      ['e', 'Primary Connection'],
      ['edash', 'Secondary / Async'],
    ],
  };
}
