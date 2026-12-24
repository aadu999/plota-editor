/**
 * Bench corpus.
 *
 * Every fixture is plain Mermaid text, exactly as an author would paste it, so
 * the harness exercises the same reader the app uses. `dir` is only a fallback:
 * the bench prefers `doc.meta.direction` reported by the reader itself, and a
 * disagreement between the two is itself worth knowing about.
 */

import { decisionFlow, framedChart } from './generate.mjs';

export const FIXTURES = [
  {
    id: 'auth',
    note: 'user authentication flow, two back edges',
    dir: 'LR',
    src: `---
title: User authentication flow
---
graph LR
    User[User] --> Login[Login Page]
    Login --> Creds{Valid Credentials?}
    Creds -->|No| Login
    Creds -->|Yes| MFA{MFA Enabled?}
    MFA -->|No| Session[Create Session]
    MFA -->|Yes| Code[Enter MFA Code]
    Code --> Verify{Code Valid?}
    Verify -->|No| Code
    Verify -->|Yes| Session
    Session --> Dashboard[Dashboard]`,
  },

  {
    id: 'git',
    note: 'mixed shape kinds, two loop-backs',
    dir: 'LR',
    src: `flowchart LR
  Main([main]) --> Feature[feature branch]
  Feature --> Commit@{ shape: doc, label: "Commit" }
  Commit --> PR[[Open PR]]
  PR --> Review[/Code review\\]
  Review -->|changes| Revise[Revise]
  Revise --> Commit
  Review -->|approve| CI{CI pass?}
  CI -->|fail| Fix[Fix]
  Fix --> Commit
  CI -->|pass| Merge[Merge to main]
  Merge --> Deploy([Deploy])`,
  },

  {
    id: 'chain',
    note: 'pure 10-node linear chain',
    dir: 'LR',
    src: `flowchart LR
  S1[Draft] --> S2[Review]
  S2 --> S3[Revise]
  S3 --> S4[Approve]
  S4 --> S5[Build]
  S5 --> S6[Test]
  S6 --> S7[Stage]
  S7 --> S8[Sign off]
  S8 --> S9[Release]
  S9 --> S10[Monitor]`,
  },

  {
    id: 'fanout',
    note: 'one source, six branches, one sink',
    dir: 'TB',
    src: `flowchart TB
  Intake[Intake] --> A[Billing]
  Intake --> B[Shipping]
  Intake --> C[Support]
  Intake --> D[Returns]
  Intake --> E[Fraud]
  Intake --> F[Archive]
  A --> Ledger[Ledger]
  B --> Ledger
  C --> Ledger
  D --> Ledger
  E --> Ledger
  F --> Ledger`,
  },

  {
    id: 'tree',
    note: 'three-level binary tree',
    dir: 'TB',
    src: `flowchart TB
  Root[Root] --> L[Left]
  Root --> R[Right]
  L --> LL[Left left]
  L --> LR[Left right]
  R --> RL[Right left]
  R --> RR[Right right]`,
  },

  {
    id: 'parcel',
    note: '14 nodes, two decisions, one loop-back',
    dir: 'LR',
    src: `flowchart LR
  Order([Order placed]) --> Pick[Pick and pack]
  Pick --> Label[Print label]
  Label --> Depot[(Depot)]
  Depot --> Sort[Sort by route]
  Sort --> Van[Load the van]
  Van --> Attempt[Attempt delivery]
  Attempt --> Home{Someone in?}
  Home -->|Yes| Sign[Take a signature]
  Sign --> Done([Delivered])
  Home -->|No| Card[Leave a card]
  Card --> Retry{Retry today?}
  Retry -->|Yes| Van
  Retry -->|No| Shop[Hold at the local shop]
  Shop --> Collected([Collected])`,
  },

  {
    id: 'grouped',
    note: 'two subgraph containers',
    dir: 'TB',
    src: `flowchart TB
  subgraph Client [Client tier]
    UI[Web UI] --> Gate[API gateway]
  end
  subgraph Core [Service tier]
    Auth[Auth service] --> Users[(User store)]
    Orders[Order service] --> Ledger[(Ledger)]
  end
  Gate --> Auth
  Gate --> Orders
  Ledger --> Report[Nightly report]`,
  },

  {
    id: 'dense',
    note: '20 nodes, 35 edges, many cross links',
    dir: 'LR',
    src: `flowchart LR
  A1[Ingest] --> B1[Parse]
  A1 --> B2[Validate]
  A2[Upload] --> B2
  A2 --> B3[Scan]
  A3[Stream] --> B1
  A3 --> B3
  B1 --> C1[Normalise]
  B2 --> C1
  B2 --> C2[Enrich]
  B3 --> C2
  B3 --> C3[Quarantine]
  C1 --> D1[Index]
  C1 --> D2[Embed]
  C2 --> D2
  C2 --> D3[Score]
  C3 --> D3
  D1 --> E1[Search]
  D2 --> E1
  D2 --> E2[Recommend]
  D3 --> E2
  D3 --> E3[Alert]
  E1 --> F1[API]
  E2 --> F1
  E3 --> F2[Pager]
  F1 --> G1[Client]
  F2 --> G1
  C3 --> E3
  B1 --> D1
  A1 --> C3
  E1 --> F2
  D1 --> E2
  C1 --> D3
  E2 --> G2[Dashboard]
  G1 --> H1[Archive]
  G2 --> H1`,
  },
  {
    id: 'delivery',
    // The parcel chart as it was actually reported, beside a competitor's
    // render of the same source. Eleven labelled edges, which is what makes it
    // the corpus's label-pressure case — the synthetic `parcel` fixture above
    // has four and cannot exercise the avoidance pass at all.
    note: '16 nodes, 19 edges, 11 labelled — reported',
    dir: 'LR',
    src: `---
title: Parcel Delivery
---
flowchart LR
  order([Order placed]) --> pick[Pick and pack]
  pick --> depot[(Depot)]
  pick -. prints .-> label@{ shape: doc, label: "Shipping label" }
  depot --> van[Load onto the van]
  van --> attempt[Attempt delivery]
  attempt --> found{Address found?}
  found -. No .-> depot
  found -- Yes --> in{Someone in?}
  in -- Yes --> sign[Take a signature]
  sign --> damaged{Damaged?}
  damaged -. Yes .-> pick
  damaged -- No --> done([Delivered])
  in -- No --> card[Leave a card]
  card --> choice{Customer option?}
  choice -- Redeliver --> van
  choice -- Collect --> shop[Hold at the local shop]
  shop --> picked{Picked up?}
  picked -- Yes --> done
  picked -- No --> back([Returned to sender])`,
  },
  {
    id: 'aircraft',
    // The aircraft-to-cloud architecture as it was reported, pasted exactly,
    // beside a competitor's render that reads it as five stage columns. The
    // corpus's only chart at this scale: fifteen top-level frames, 75 shapes,
    // and a frame graph ten ranks deep. It is the fixture for folding a framed
    // chart (`foldFrames` in `mermaidFlowchart.ts`) — the search alone turned
    // it into a 0.75 portrait stack.
    note: '15 frames, 75 nodes, 82 edges — reported',
    dir: 'LR',
    src: `flowchart LR

%% =====================================================
%% AIRCRAFT DOMAIN
%% =====================================================

subgraph Aircraft["Aircraft Platform"]
    Sensors["Cabin Equipment<br/>IFE | Galley | Lavatory<br/>Lighting | Seats | Sensors"]

    LRU["LRUs / Controllers"]

    CAN["CAN / ARINC429 / Ethernet<br/>Aircraft Buses"]

    EdgeAgent["Edge Agent"]

    EdgeAI["Local Health Analytics<br/>Anomaly Detection"]

    Buffer["Edge Storage<br/>Encrypted Buffer"]

    Sensors --> LRU
    LRU --> CAN
    CAN --> EdgeAgent

    EdgeAgent --> EdgeAI
    EdgeAgent --> Buffer
end


%% =====================================================
%% FIELD CONNECTIVITY
%% =====================================================

subgraph Connectivity["Aircraft Connectivity Layer"]

    AP["Cabin Access Point"]

    MobG["Mobile Gateway (MobG)"]

    Session["Session Manager"]

    Upload["Chunking + Compression<br/>Encryption + Signing"]

    AP --> MobG
    MobG --> Session
    Session --> Upload

end

Buffer --> AP

%% =====================================================
%% SECURITY LAYER
%% =====================================================

subgraph Security["Trust & Security"]

    PKI["Vendor PKI"]
    Cert["Device Certificates"]
    KMS["AWS KMS"]

    HSM["Key Protection / HSM"]

    PKI --> Cert
    Cert --> Upload
    KMS --> HSM

end


%% =====================================================
%% CIIC CLOUD ENTRY
%% =====================================================

subgraph Ingestion["CIIC Cloud Ingestion"]

    APIGW["API Gateway"]

    Auth["Authentication<br/>Authorization"]

    UploadSvc["Upload Session Service"]

    Manifest["Manifest Service"]

    S3Landing["S3 Landing Zone<br/>Encrypted Immutable Data"]

    Upload --> APIGW
    APIGW --> Auth
    Auth --> UploadSvc
    UploadSvc --> Manifest
    UploadSvc --> S3Landing

end


%% =====================================================
%% EVENT DRIVEN CONTROL PLANE
%% =====================================================

subgraph ControlPlane["Control Plane"]

    EventBridge["EventBridge"]

    SQS["Processing Queues"]

    StepFn["Step Functions"]

    Ledger["Ingestion Ledger<br/>DynamoDB"]

    S3Landing --> EventBridge
    EventBridge --> SQS
    SQS --> StepFn
    StepFn --> Ledger

end


%% =====================================================
%% SECURITY VALIDATION
%% =====================================================

subgraph Validation["Validation & Compliance"]

    Verify["Signature Validation"]

    Header["Custom Header Validation"]

    Replay["Replay Protection"]

    Malware["Payload Inspection"]

    Quarantine["Quarantine Bucket"]

    StepFn --> Verify
    Verify --> Header
    Header --> Replay
    Replay --> Malware

    Malware -->|Failed| Quarantine

end


%% =====================================================
%% PROCESSING FABRIC
%% =====================================================

subgraph Processing["Data Processing Platform"]

    Router["Workload Router"]

    Lambda["Lambda<br/>Small Files"]

    Fargate["ECS/Fargate<br/>Medium Files"]

    EKS["EKS Decode Cluster<br/>Bulk Processing"]

    Glue["Glue Jobs"]

    StepFn --> Router

    Router --> Lambda
    Router --> Fargate
    Router --> EKS
    Router --> Glue

end


%% =====================================================
%% DECODE PLATFORM
%% =====================================================

subgraph Decode["CAN Decode Factory"]

    Decrypt["Decrypt"]

    Unzip["Decompress"]

    Proto["Protobuf Parsing"]

    Normalize["Canonical CAN Frames"]

    Resolver["DBC Resolver"]

    Registry["DBC Registry"]

    Decoder["Signal Decoder"]

    Rules["DQ Rules"]

    Lambda --> Decrypt
    Fargate --> Decrypt
    EKS --> Decrypt
    Glue --> Decrypt

    Decrypt --> Unzip
    Unzip --> Proto
    Proto --> Normalize

    Normalize --> Resolver

    Registry --> Resolver

    Resolver --> Decoder
    Decoder --> Rules

end


%% =====================================================
%% HOT PATH
%% =====================================================

subgraph HotPath["Operational Monitoring"]

    Critical["Critical Fault Detection"]

    State["Current Aircraft State"]

    Realtime["Realtime Notification"]

    Dynamo["Operational DynamoDB"]

    Rules --> Critical

    Critical --> State
    State --> Dynamo

    Critical --> Realtime

end


%% =====================================================
%% LAKEHOUSE
%% =====================================================

subgraph DataLake["Lakehouse"]

    Raw["Raw Zone"]

    Standard["Standardized Zone"]

    Curated["Curated Zone"]

    Product["Product Zone"]

    Catalog["Glue Catalog"]

    LF["Lake Formation"]

    Normalize --> Raw

    Normalize --> Standard

    Rules --> Curated

    Curated --> Product

    Raw --> Catalog
    Standard --> Catalog
    Curated --> Catalog

    Catalog --> LF

end


%% =====================================================
%% ANALYTICS
%% =====================================================

subgraph Analytics["Analytics Platform"]

    Iceberg["Apache Iceberg"]

    Redshift["Redshift"]

    Spectrum["Redshift Spectrum"]

    MV["Materialized Views"]

    DataMart["Fleet Data Mart"]

    Product --> Iceberg

    Iceberg --> Redshift
    Iceberg --> Spectrum

    Redshift --> MV
    MV --> DataMart

end


%% =====================================================
%% AI / DIGITAL TWIN
%% =====================================================

subgraph AI["Advanced Analytics"]

    FeatureStore["Feature Store"]

    PHM["PHM Models"]

    Predictive["Predictive Maintenance"]

    DigitalTwin["Aircraft Digital Twin"]

    DataMart --> FeatureStore

    FeatureStore --> PHM

    PHM --> Predictive

    DataMart --> DigitalTwin

end


%% =====================================================
%% APPLICATION LAYER
%% =====================================================

subgraph Poleen["POLEEN Platform"]

    Authz["RBAC / Tenant Isolation"]

    APIs["Poleen APIs"]

    Web["Poleen Dashboard"]

    Mobile["Mobile App"]

    Reports["Operational Reports"]

    Fleet["Fleet Health View"]

    Authz --> APIs

    Dynamo --> APIs
    DataMart --> APIs
    Predictive --> APIs

    APIs --> Web
    APIs --> Mobile
    APIs --> Reports
    APIs --> Fleet

    Realtime --> Web

end


%% =====================================================
%% OBSERVABILITY
%% =====================================================

subgraph Operations["Observability & Operations"]

    CW["CloudWatch"]

    Xray["X-Ray"]

    Grafana["Grafana"]

    Prom["Prometheus"]

    SIEM["Security SIEM"]

    StepFn --> CW
    StepFn --> Xray

    EKS --> Prom
    Prom --> Grafana

    Verify --> SIEM
    Replay --> SIEM

end


%% =====================================================
%% DEVOPS
%% =====================================================

subgraph Platform["DevSecOps"]

    Git["Git"]

    Argo["ArgoCD"]

    CICD["CI/CD"]

    Terraform["Terraform"]

    Git --> CICD
    CICD --> Argo
    Argo --> EKS
    Terraform --> EKS

end`,
  },
  {
    id: 'incident',
    // The incident-response runbook as it was reported: "the connectors are
    // cluttered and overlapping — the goal is zero overlapping". Two retry
    // loops back into `hypo`, a review loop at `ack`, two dotted feeds. The
    // corpus's connector-clutter case; see `rover` and `rlab` in the bench.
    note: '25 nodes, 28 edges, three loops — reported',
    dir: 'LR',
    src: `flowchart LR
    alert([Alert fires]) --> page[Page primary on-call]
    page --> ack{Ack in 5 min?}
    ack -->|No| esc[Escalate to secondary]
    esc --> ack
    ack -->|Yes| triage[Assess scope and impact]
    book@{ shape: doc, label: "Service runbook" } -. guides .-> triage
    triage --> sev{User impact?}
    sev -->|No| ticket[Fix in business hours]
    ticket --> bau([No incident])
    sev -->|Yes| declare[Declare an incident]
    declare --> ic[Assign incident commander]
    ic --> comms[Open incident channel]
    comms --> status@{ shape: doc, label: "Status page update" }
    comms --> hypo[Form a hypothesis]
    tele[(Telemetry)] -. informs .-> hypo
    hypo --> cause{Recent change?}
    cause -->|Yes| roll[Roll back the change]
    cause -->|No| mit[Apply mitigation]
    roll --> watch{Getting better?}
    mit --> watch
    watch -->|No| hypo
    watch -->|Yes| mon[Monitor for 30 minutes]
    mon --> stable{Still green?}
    stable -->|No| hypo
    stable -->|Yes| resolve[Resolve and update status]
    resolve --> pm@{ shape: doc, label: "Postmortem draft" }
    pm --> actions[File action items]
    actions --> closed([Incident closed])`,
  },
  {
    id: 'request',
    // "The Mermaid diagrams pasted have no difference between what Mermaid
    // generates and what Plota generates" — a request-handling flow as
    // reported: two two-way decisions and a retry loop. Drawn as stock
    // layered layout it takes five rows; with each decision's outcomes either
    // side of it on its own row it is a compact three-by-three grid.
    note: '7 nodes, 7 edges, two two-way decisions and a loop — reported',
    dir: 'TD',
    src: `flowchart TD
  A[Start: Request Received] --> B{Valid Payload?}
  B -->|Yes| C[Process Data]
  B -->|No| D[Return 400 Error]
  C --> E{DB Save Successful?}
  E -->|Yes| F[Return 200 OK]
  E -->|No| G[Retry or Fallback]
  G --> C
`,
  },
  {
    id: 'datastore',
    // "There is no difference in what Plota renders now vs Mermaid" — the
    // data-store decision tree as it was reported: six decisions, one with
    // four outgoing branches, and a shared sink (PostgreSQL) fed from four
    // decisions. The corpus's decision-tree case.
    note: '17 nodes, 16 edges, six decisions — reported',
    dir: 'TD',
    src: `---
title: Decision tree
---
flowchart TD
  start([Choose a data store]) --> data{What is the data?}
  data -->|Embeddings| pgq{Already run PostgreSQL?}
  data -->|Records| access{Main access pattern?}
  data -->|Files and media| obj[(Object storage)]
  pgq -->|No, or very large| vec[(Vector database)]
  pgq -->|Yes, modest volume| pg[(PostgreSQL)]
  access -->|Lookup by key| sub{Sub-millisecond reads?}
  access -->|Transactions and joins| pg
  access -->|Text search| product{Search is the product?}
  access -->|Scans over history| who{Queried by analysts?}
  sub -->|Yes| kv[(Key-value store)]
  sub -->|No| pg
  product -->|Yes| search[(Search engine)]
  product -->|No| pg
  who -->|Yes| wh[(Data warehouse)]
  who -->|Kept for audit only| obj
`,
  },
  {
    id: 'ecommerce',
    // Reported, pasted exactly, beside the competitor's render: a `flowchart TD`
    // of six sections. Ours stacked every section straight down, so each
    // service's connector to its database ran the full height of the page;
    // theirs puts Data beside Services. The corpus's framed top-down case.
    note: '6 frames, 30 nodes, 33 edges, TD — reported',
    dir: 'TD',
    src: `---
title: E-commerce order processing
---
flowchart TD
  subgraph shopper [Shopper]
    web[Web storefront]
    app[Mobile app]
  end
  subgraph edge [Edge]
    cdn[CDN]
    gw[API gateway]
    wh[Webhook handler]
  end
  subgraph svc [Services]
    auth[Auth service]
    catalog[Catalogue service]
    search[Search service]
    cart[Cart service]
    order[Orders service]
    pay[Payments service]
    fraud{Risky?}
    review[Manual review]
    inv[Inventory service]
  end
  subgraph data [Data]
    udb[(Users DB)]
    pdb[(Products DB)]
    sdb[(Search index)]
    odb[(Orders DB)]
    cache[(Session cache)]
  end
  subgraph async [Async jobs]
    q[[Order queue]]
    fulfil[Fulfilment worker]
    mailer[Email worker]
    dlq[(Dead letter queue)]
    cron[Nightly reconcile]
  end
  subgraph ext [Third parties]
    psp[Payments provider]
    courier[Courier API]
    smtp[Email provider]
  end
  web --> cdn
  app --> cdn
  cdn --> gw
  gw --> auth
  gw --> catalog
  gw --> search
  gw --> cart
  gw --> order
  auth --> udb
  catalog --> pdb
  catalog --> cache
  search --> sdb
  cart --> cache
  cart --> inv
  inv --> pdb
  order --> odb
  order --> pay
  pay --> fraud
  fraud -->|No| psp
  fraud -->|Yes| review
  review -->|cleared| psp
  psp -->|payment webhook| wh
  courier -->|tracking webhook| wh
  wh --> order
  order --> q
  q --> fulfil
  q --> mailer
  fulfil --> courier
  fulfil --> odb
  fulfil -->|failed| dlq
  dlq -->|replay| q
  mailer --> smtp
  cron -.-> psp
  cron -.-> odb`,
  },
  // ── generated: not reported, and there to stop a rule being tuned to the
  // charts that were. Deterministic. See `generate.mjs` and
  // `docs/internal/architecture/70-clean-diagram-principles.md`.
  { id: 'gen-arch-a', note: 'generated: 12 frames × 5', dir: 'LR', src: framedChart(12, 5, 3) },
  { id: 'gen-arch-b', note: 'generated: 8 frames × 7', dir: 'LR', src: framedChart(8, 7, 11) },
  { id: 'gen-arch-c', note: 'generated: 18 frames × 4', dir: 'LR', src: framedChart(18, 4, 29) },
  { id: 'gen-flow-a', note: 'generated: 24-step decision flow', dir: 'LR', src: decisionFlow(24, 5) },
  { id: 'gen-flow-b', note: 'generated: 15-step decision flow', dir: 'LR', src: decisionFlow(15, 17) },
  { id: 'gen-arch-td-a', note: 'generated: 10 frames × 5, TD', dir: 'TD', src: framedChart(10, 5, 41, 'TD') },
  { id: 'gen-arch-td-b', note: 'generated: 6 frames × 6, TD', dir: 'TD', src: framedChart(6, 6, 53, 'TD') },
  { id: 'gen-flow-td', note: 'generated: 18-step decision flow, TD', dir: 'TD', src: decisionFlow(18, 23, 'TD') },
];

export default FIXTURES;
