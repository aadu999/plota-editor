/**
 * Compiler Alpha's archetypes (A0 PR 6.9, extended in PR 7.1): small
 * frameless flows, each one composition question, drawn by the compiler and
 * by today's import and judged by the review's score
 * (`tests/compilerAlpha.test.mjs`, `tools/compiler/alpha.mjs`).
 *
 * `ALPHA` are PR 6.9's five; `ALPHA_MORE` the classes the review asked for
 * next (A0 §10, Phase 7): complex loops (nested returns, a retry), decisions
 * whose outcomes are success and failure, fans that reconverge over three and
 * four branches, multi-decision runbooks — in both directions.
 */
export const ALPHA = [
  { id: 'chain', src: 'flowchart TD\n  A[Receive order] --> B[Validate address] --> C[Charge card] --> D[Pack items] --> E[Ship parcel] --> F([Done])' },
  { id: 'decision', src: 'flowchart TD\n  A([Request]) --> B[Check budget] --> D{Approved?}\n  D -->|Yes| P[Provision]\n  D -->|No| R[Notify rejection]\n  P --> E([Done])' },
  { id: 'merge', src: 'flowchart LR\n  W[Web app] --> Q[Order queue]\n  M[Mobile app] --> Q\n  P[Partner API] --> Q\n  Q --> K[Worker] --> S[(Order store)]' },
  { id: 'loop', src: 'flowchart TD\n  A[Write change] --> T[Run tests] --> Q{Pass?}\n  Q -->|No| F[Fix failure] --> T\n  Q -->|Yes| R[Release]' },
  { id: 'fan', src: 'flowchart LR\n  S[Ingest] --> X[Parse]\n  S --> Y[Enrich]\n  S --> Z[Validate]\n  X --> J[Join]\n  Y --> J\n  Z --> J\n  J --> O[Publish]' },
];

export const ALPHA_MORE = [
  { id: 'loop-nested', src: 'flowchart TD\n  A([Start job]) --> B[Fetch batch] --> C[Process item] --> D{More items?}\n  D -->|Yes| C\n  D -->|No| E{More batches?}\n  E -->|Yes| B\n  E -->|No| F([Done])' },
  { id: 'retry', src: 'flowchart TD\n  A[Send request] --> B{Response OK?}\n  B -->|Yes| C[Parse body] --> D([Done])\n  B -->|No| E[Wait backoff] --> F{Retries left?}\n  F -->|Yes| A\n  F -->|No| G([Give up])' },
  { id: 'retry-lr', src: 'flowchart LR\n  A[Upload file] --> B{Checksum ok?}\n  B -->|Yes| C[Store object] --> D([Done])\n  B -->|No| E[Retry upload] -.-> A' },
  { id: 'success-failure', src: 'flowchart TD\n  A([Deploy]) --> B[Run migrations] --> C{Migrations ok?}\n  C -->|Success| D[Switch traffic] --> E{Health check}\n  E -->|Pass| F([Live])\n  E -->|Fail| G[Roll back]\n  C -->|Failure| G\n  G --> H([Alert on-call])' },
  { id: 'decision-lr', src: 'flowchart LR\n  A([Claim]) --> B[Check policy] --> C{Covered?}\n  C -->|Yes| D[Pay claim] --> F([Closed])\n  C -->|No| E[Send denial] --> F' },
  { id: 'fan3-td', src: 'flowchart TD\n  R[Receive order] --> A[Reserve stock]\n  R --> B[Charge payment]\n  R --> C[Book courier]\n  A --> J[Confirm order]\n  B --> J\n  C --> J\n  J --> Z([Done])' },
  { id: 'fan4-lr', src: 'flowchart LR\n  S[Build image] --> A[Unit tests]\n  S --> B[Lint]\n  S --> C[Security scan]\n  S --> D[Integration tests]\n  A --> G[Quality gate]\n  B --> G\n  C --> G\n  D --> G\n  G --> P[Publish]' },
  { id: 'runbook', src: 'flowchart TD\n  A([Alert fires]) --> B{Service up?}\n  B -->|No| C[Restart service] --> D{Recovered?}\n  D -->|No| E[Page on-call] --> F([Escalated])\n  D -->|Yes| G[Log incident]\n  B -->|Yes| H{Latency high?}\n  H -->|Yes| I[Scale out] --> G\n  H -->|No| J[Close alert]\n  G --> J' },
  { id: 'runbook-lr', src: 'flowchart LR\n  A([Ticket]) --> B{Known issue?}\n  B -->|Yes| C[Apply fix] --> D{Fixed?}\n  B -->|No| E[Investigate] --> C\n  D -->|Yes| F([Resolve])\n  D -->|No| G[Escalate] --> E' },
];
