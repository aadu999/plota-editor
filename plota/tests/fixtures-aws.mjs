/** Page 1 of the user's MCP-generated AWS Serverless document, rebuilt. */
const I = (id, x, y, text) => [id, {
  id, kind: 'icon', x, y, w: 112, h: 112, text,
  image: { src: `asset:${id}`, assetId: id, fit: 'contain' },
  styleKey: 'icon', layer: 'base',
  style: { color: '#232F3E', fontSize: 14, fontWeight: 600, bodyColor: '#5F6B7A',
           labelPlacement: 'outside', labelSide: 's', labelOffset: 10 },
}];

const N = Object.fromEntries([
  I('users',  64,  650, 'Web & Mobile Users'),
  I('r53',    337, 628, 'Amazon Route 53\nDNS & domain'),
  I('waf',    492, 120, 'AWS WAF\nWeb protection'),
  I('cf',     607, 628, 'Amazon CloudFront\nCDN & TLS edge'),
  I('s3',     710, 374, 'Amazon S3\nStatic web assets'),
  I('apigw',  710, 882, 'Amazon API Gateway\nHTTPS API'),
  I('cognito',928, 628, 'Amazon Cognito\nIdentity, MFA & JWT'),
  I('lambda', 928, 1136,'AWS Lambda\nBusiness logic'),
  I('ddb',    1246,1136,'Amazon DynamoDB\nProfiles & app data'),
  I('ses',    1146,374, 'Amazon SES\nVerification email'),
  I('sqs',    1146,1390,'Amazon SQS\nAsync queue & DLQ'),
  I('worker', 1464,1390,'Worker Lambda\nBackground jobs'),
  I('cw',     1364,882, 'Amazon CloudWatch\nLogs, metrics & alarms'),
  I('kms',    1464,374, 'AWS KMS\nEncryption keys'),
]);
N.note1 = { id:'note1', kind:'note', x:64, y:120, w:350, h:190, layer:'base',
  text:'How to read this view', style:{} };
N.note2 = { id:'note2', kind:'note', x:64, y:1170, w:560, h:270, layer:'base',
  text:'Security and availability assumptions', style:{} };

const E = (id, from, to, label, styleKey='default', fp, tp) => [id, {
  id, from: { node: from, ...(fp?{port:fp}:{}) }, to: { node: to, ...(tp?{port:tp}:{}) },
  routing: 'orthogonal', label, styleKey, layer: 'base', waypoints: [],
}];

const EDGES = Object.fromEntries([
  E('e1','users','r53','DNS query','default','e','w'),
  E('e2','r53','cf','Alias A/AAAA target','thin','e','w'),
  E('e3','waf','cf','Web ACL association','thin','s','n'),
  E('e4','cf','s3','Origin fetch via OAC'),
  E('e5','cf','apigw','HTTPS /api/* origin request'),
  E('e6','users','cognito','Sign-up / sign-in / refresh','default','s','s'),
  E('e7','cognito','ses','Verification / recovery email','async'),
  E('e8','cognito','users','ID, access, refresh tokens','return','n','n'),
  E('e9','apigw','cognito','Cognito authorizer validates JWT','thin'),
  E('e10','apigw','lambda','Invoke Lambda proxy integration'),
  E('e11','lambda','ddb','CRUD user and application data'),
  E('e12','lambda','sqs','Enqueue asynchronous job','async'),
  E('e13','sqs','worker','Event-source batch and retries','async'),
  E('e14','worker','ddb','Persist job result / status'),
  E('e15','s3','kms','SSE-KMS key association','thin','n','n'),
  E('e16','ddb','kms','DynamoDB KMS key association','thin'),
  E('e17','lambda','kms','KMS Decrypt for configuration','thin'),
  E('e18','apigw','cw','Access logs and API metrics','thin'),
  E('e19','lambda','cw','Function logs, metrics, traces','thin'),
  E('e20','worker','cw','Worker logs, errors, DLQ alarms','thin'),
  E('e21','users','cf','HTTPS request / response','default','e','w'),
]);

export const awsDoc = () => ({
  id: 'doc_aws', version: 1, title: 'AWS Serverless Web Application with User Management',
  width: 1640, height: 1614,
  nodes: structuredClone(N), edges: structuredClone(EDGES),
  order: Object.keys(N), layers: [{ id:'base', name:'Base', visible:true, locked:false }],
  theme: {}, meta: {},
});
