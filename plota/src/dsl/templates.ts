/**
 * The template gallery.
 *
 * Every starting diagram is authored in the DSL, which is the point: the whole
 * gallery is a few kilobytes of text, it doubles as the language's regression
 * suite (there is a round-trip property test over every entry) and anything a
 * user opens can be edited as code straight away.
 *
 * A template ships tidy: whole-diagram Tidy on it must say "Already tidy"
 * (`tests/templatesTidy.test.mjs`). Where the mode layout loses to the Tidy
 * pipeline the template says `layout: tidy`, which compiles it through that
 * pipeline rather than baking coordinates; the ones without it already beat it.
 */
import type { DslMode } from './vocab.ts';

export interface Template {
  id: string;
  name: string;
  mode: DslMode;
  /** one line for the gallery card */
  blurb: string;
  tags: string[];
  code: string;
}

export const TEMPLATES: Template[] = [
  {
    id: 'aws-three-tier',
    name: 'AWS three-tier web app',
    mode: 'cloud',
    blurb: 'Edge, application and data tiers inside one VPC, fronted by a CDN.',
    tags: ['cloud', 'aws', 'architecture', 'web'],
    code: `title: AWS three-tier web app
mode: cloud
layout: tidy

visitors "Visitors" [icon: users]
cdn "CloudFront" [icon: aws-cloudfront]
dns "Route 53" [icon: aws-route53]

group edge "Edge" {
  waf "WAF" [icon: aws-waf]
  alb "Application load balancer" [icon: aws-alb]
}

group app "Application tier" {
  web "Web servers" [icon: aws-ec2]
  api "API service" [icon: aws-lambda]
  jobs "Background workers" [icon: aws-ecs]
}

group data "Data tier" {
  primary "Aurora primary" [icon: aws-rds]
  replica "Aurora replica" [icon: aws-rds]
  cache "ElastiCache" [icon: aws-elasticache]
  objects "S3 assets" [icon: aws-s3]
}

group ops "Operations" {
  logs "CloudWatch" [icon: aws-cloudwatch]
  secrets "Secrets Manager" [icon: aws-secrets-manager]
}

visitors > dns: DNS lookup
visitors > cdn: HTTPS
cdn > waf
waf > alb
alb > web
web > api: REST
api > cache: read through
api > primary: SQL
primary > replica: replication
api > jobs: enqueue
jobs > objects: write reports
api > secrets [style: thin]
api > logs [style: thin]
`,
  },
  {
    id: 'microservices-queue',
    name: 'Microservices with a queue',
    mode: 'cloud',
    blurb: 'Synchronous edge, asynchronous core, one broker in the middle.',
    tags: ['cloud', 'microservices', 'kafka', 'architecture'],
    code: `title: Microservices with a queue
mode: cloud
layout: tidy

client "Web & mobile clients" [icon: users]
gateway "API gateway" [icon: api]

group sync "Request path" {
  orders "Order service" [icon: docker]
  catalog "Catalog service" [icon: docker]
  identity "Identity service" [icon: keycloak]
}

broker "Kafka" [icon: kafka]

group async "Event consumers" {
  billing "Billing worker" [icon: docker]
  shipping "Shipping worker" [icon: docker]
  search "Search indexer" [icon: search]
}

group stores "State" {
  orderdb "Orders DB" [icon: postgres]
  catalogdb "Catalog DB" [icon: postgres]
  cache "Redis" [icon: redis]
  index "Search index" [icon: search]
}

client > gateway: HTTPS
gateway > identity: verify token
gateway > orders
gateway > catalog
orders > orderdb
catalog > catalogdb
catalog > cache: read through
orders > broker: OrderPlaced
broker > billing
broker > shipping
broker > search
search > index
`,
  },
  {
    id: 'cicd-pipeline',
    name: 'CI/CD pipeline',
    mode: 'flowchart',
    blurb: 'Commit to production, with the gates that can stop a release.',
    tags: ['flowchart', 'ci', 'devops', 'pipeline'],
    code: `title: CI/CD pipeline
mode: flowchart

commit "Push to main" [shape: start]
build "Build & unit test"
scan "Static analysis"
gate1 "Quality gate passed?" [shape: decision]
package "Build container image"
staging "Deploy to staging"
e2e "End-to-end suite"
gate2 "Sign-off given?" [shape: decision]
release "Promote to production"
smoke "Production smoke test"
rollback "Roll back release" [shape: stop]
done "Release recorded" [shape: end]
fix "Open a defect" [shape: stop]

commit > build
build > scan
scan > gate1
gate1 > package: Yes [style: pass]
gate1 > fix: No [style: fail]
package > staging
staging > e2e
e2e > gate2
gate2 > release: Yes [style: pass]
gate2 > fix: No [style: fail]
release > smoke
smoke > done: Healthy [style: pass]
smoke > rollback: Failed [style: fail]
`,
  },
  {
    id: 'auth-sequence',
    name: 'OAuth 2.0 authorisation code',
    mode: 'sequence',
    blurb: 'Browser, application and identity provider, message by message.',
    tags: ['sequence', 'auth', 'oauth', 'security'],
    code: `title: OAuth 2.0 authorisation code flow
mode: sequence

user "User agent" [shape: user]
app "Application"
idp "Identity provider"
api "Resource API"

user > app: GET /dashboard
app > user: 302 to /authorize [style: return]
user > idp: GET /authorize
idp > user: Login and consent [style: return]
user > idp: Submit credentials
idp > user: 302 with code [style: return]
user > app: GET /callback?code
app > idp: POST /token (code + secret)
idp > app: access_token + id_token [style: return]
app > api: GET /me with bearer token
api > app: Profile payload [style: return]
app > user: Signed-in dashboard [style: return]
`,
  },
  {
    id: 'ecommerce-erd',
    name: 'E-commerce data model',
    mode: 'erd',
    blurb: 'Customers, orders, line items, products and payments.',
    tags: ['erd', 'database', 'schema', 'sql'],
    code: `title: E-commerce data model
mode: erd
layout: tidy

customers {
  pk id: uuid
  email: text
  full_name: text
  created_at: timestamptz
}

addresses {
  pk id: uuid
  fk customer_id: uuid
  line1: text
  city: text
  country: char(2)
}

orders {
  pk id: uuid
  fk customer_id: uuid
  fk shipping_address_id: uuid
  status: text
  placed_at: timestamptz
  total_cents: integer
}

order_items {
  pk id: uuid
  fk order_id: uuid
  fk product_id: uuid
  quantity: integer
  unit_price_cents: integer
}

products {
  pk id: uuid
  sku: text
  name: text
  price_cents: integer
}

payments {
  pk id: uuid
  fk order_id: uuid
  provider: text
  amount_cents: integer
  captured_at: timestamptz
}

addresses.customer_id > customers.id
orders.customer_id > customers.id
orders.shipping_address_id > addresses.id
order_items.order_id > orders.id
order_items.product_id > products.id
payments.order_id > orders.id
`,
  },
  {
    id: 'incident-response',
    name: 'Incident response',
    mode: 'flowchart',
    blurb: 'Detection through to the post-incident review, with severity gates.',
    tags: ['flowchart', 'process', 'incident', 'operations'],
    code: `title: Incident response
mode: flowchart

alert "Alert fires" [shape: start]
triage "On-call triages"
real "Real incident?" [shape: decision]
close "Close as noise" [shape: end]
severity "Severity 1 or 2?" [shape: decision]
declare "Declare an incident"
comms "Open the incident channel"
page "Page the incident commander"
mitigate "Apply mitigation"
verify "Impact cleared?" [shape: decision]
escalate "Escalate to the next tier"
resolve "Mark resolved"
review "Post-incident review"
actions "File follow-up actions"
done "Incident closed" [shape: end]

alert > triage
triage > real
real > close: No [style: fail]
real > severity: Yes [style: pass]
severity > page: Yes [style: pass]
severity > declare: No
page > declare
declare > comms
comms > mitigate
mitigate > verify
verify > resolve: Yes [style: pass]
verify > escalate: No [style: fail]
escalate > mitigate: retry [style: retry]
resolve > review
review > actions
actions > done
`,
  },
  {
    id: 'order-state-machine',
    name: 'Order state machine',
    mode: 'flowchart',
    blurb: 'Every state an order can be in, and the events that move it.',
    tags: ['flowchart', 'state machine', 'states'],
    code: `title: Order state machine
mode: flowchart
direction: right
layout: tidy

created "Created" [shape: start]
pending "Pending payment"
paid "Paid"
picking "Picking"
shipped "Shipped"
delivered "Delivered" [shape: end]
cancelled "Cancelled" [shape: stop]
refunded "Refunded" [shape: stop]

created > pending: submit
pending > paid: payment captured [style: pass]
pending > cancelled: timeout [style: fail]
paid > picking: stock reserved
paid > refunded: customer cancels [style: fail]
picking > shipped: handed to carrier
shipped > delivered: proof of delivery [style: pass]
shipped > refunded: lost in transit [style: fail]
`,
  },
  {
    id: 'iot-provisioning',
    name: 'Device provisioning sequence',
    mode: 'sequence',
    blurb: 'A factory-fresh device earning its operational identity.',
    tags: ['sequence', 'iot', 'security', 'provisioning'],
    code: `title: Device provisioning
mode: sequence

device "Device"
gateway "Provisioning gateway"
ca "Certificate authority"
registry "Device registry"

device > gateway: Hello + birth certificate
gateway > ca: Validate birth certificate
ca > gateway: Valid [style: return]
gateway > registry: Look up serial
registry > gateway: Enrolment record [style: return]
gateway > ca: Issue operational certificate
ca > gateway: Signed certificate [style: return]
gateway > device: Certificate + broker endpoint [style: return]
device > registry: Report firmware version
registry > device: Configuration bundle [style: return]
`,
  },
  {
    id: 'k8s-cluster',
    name: 'Kubernetes cluster',
    mode: 'cloud',
    blurb: 'Ingress, namespaces, workloads and the state behind them.',
    tags: ['cloud', 'kubernetes', 'containers', 'architecture'],
    code: `title: Kubernetes cluster
mode: cloud
layout: tidy

users "Users" [icon: users]
ingress "Ingress controller" [icon: network]

group cluster "Cluster" [icon: kubernetes] {
  frontend "frontend deployment" [icon: docker]
  backend "backend deployment" [icon: docker]
  worker "worker deployment" [icon: docker]
  cron "nightly cronjob" [icon: cron]
}

group platform "Platform services" {
  metrics "Prometheus" [icon: prometheus]
  dash "Grafana" [icon: grafana]
  secrets "Vault" [icon: vault]
}

group state "Persistent state" {
  db "PostgreSQL" [icon: postgres]
  cache "Redis" [icon: redis]
  bus "Kafka" [icon: kafka]
}

users > ingress: HTTPS
ingress > frontend
frontend > backend: internal REST
backend > db
backend > cache
backend > bus: publish
bus > worker: consume
cron > backend: nightly reconcile
metrics > backend [style: thin]
metrics > dash [style: thin]
backend > secrets [style: thin]
`,
  },
];

export const templateById = (id: string): Template | undefined =>
  TEMPLATES.find((t) => t.id === id);

export const templatesByMode = (mode: DslMode): Template[] =>
  TEMPLATES.filter((t) => t.mode === mode);
