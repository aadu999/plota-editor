/**
 * The Mermaid flowchart reader, on the shape of file that broke it.
 *
 * The reported bug was "all subgraph grouping is lost and everything lays out
 * flat". The cause was not the parser — `mermaidFlowchart.ts` handled
 * `subgraph` correctly — it was that nothing imported it: `mermaid.ts`, the
 * only module the paste handler and the file importer reach, ran a flat
 * scanner that skipped `subgraph`/`end`/`direction`/`classDef` lines. These
 * tests pin the numbers that regression would move, measured on a 13-subgraph
 * `flowchart LR` of ~35 shapes and ~49 connectors.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { measureRoutedGeometry } from '../src/layout/routedMetrics.ts';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { docOfFlowIR, parseFlowchartIR } from '../src/io/mermaidFlowchart.ts';
import { measure } from '../src/layout/metrics.ts';

const ARCHITECTURE = `%%{init: {'theme':'base'}}%%
flowchart LR
  %% ── edge-to-cloud telemetry platform
  subgraph Aircraft["Aircraft / Edge"]
    direction TB
    ACQ([Sensor Acquisition])
    FDR[(Flight Data Recorder)]
    EDGE[[Edge Gateway<br/>ARINC 429]]
    ACQ --> FDR
    ACQ & FDR --> EDGE
  end

  subgraph AWSIngress["AWS Ingress"]
    direction TB
    IOT[AWS IoT Core]
    KIN[[Kinesis Data Streams]]
    SQS[/SQS Buffer/]
    IOT --> KIN
    KIN --> SQS
  end

  subgraph Landing["Landing Zone"]
    RAW[(S3 Raw)]
    QUAR[(S3 Quarantine)]
  end

  subgraph Routing["Routing"]
    RT{Route by Tail #}
    EB[[EventBridge]]
    RT -->|valid| EB
    RT -->|"malformed<br/>payload"| QUAR
  end

  subgraph Control["Control Plane"]
    CFG[Config Service]
    SEC[[Secrets Manager]]
    IAM((IAM))
  end

  subgraph Processing["Processing"]
    direction LR
    GLUE[[Glue ETL]]
    EMR[[EMR Serverless]]
    LAM(Lambda Enrich)
    GLUE --> EMR
    EMR --> LAM
  end

  subgraph DBC["DBC Decoding"]
    DEC[[DBC Decoder]]
    SIG[(Signal Store)]
    DEC --> SIG
  end

  subgraph Lake["Data Lake"]
    CUR[(S3 Curated)]
    ICE[[Iceberg Tables]]
    CAT[[Glue Catalog]]
    CUR --> ICE
    ICE --> CAT
  end

  subgraph Analytics["Analytics"]
    ATH[[Athena]]
    QS[[QuickSight]]
    RED[(Redshift)]
    ATH --> QS
    RED --> QS
  end

  subgraph Poleen["Poleen Suite"]
    PAPI[Poleen API]
    PUI[[Poleen Web UI]]
    PAPI --> PUI
  end

  subgraph Predictive["Predictive Maintenance"]
    FE[Feature Engineering]
    TRN[[SageMaker Training]]
    INF([Inference Endpoint])
    FE --> TRN
    TRN --> INF
  end

  subgraph Operations["Operations"]
    CW[[CloudWatch]]
    ALM{{Alarm Router}}
    OPS([Ops Dashboard])
    CW --> ALM
    ALM --> OPS
  end

  subgraph CICD["CI/CD"]
    GIT[(CodeCommit)]
    BLD[[CodeBuild]]
    DEP[[CodePipeline]]
    GIT --> BLD
    BLD --> DEP
  end

  EDGE -->|MQTT| IOT
  SQS --> RAW
  RAW --> RT
  EB -- decode --> DEC
  EB --> GLUE
  SIG --> CUR
  LAM --> CUR
  CAT --> ATH
  CAT --> RED
  CUR --> FE
  INF --> PAPI
  SIG --> PAPI
  QS --> OPS
  CFG --> EDGE
  CFG --> GLUE
  SEC --> IOT
  IAM --> SEC
  DEP --> GLUE
  DEP --> LAM
  DEP --> PAPI
  CW -.-> IOT
  CW -.-> GLUE
  CW -.-> PAPI
  ALM --> OPS
  QUAR -.->|replay| RT
  PUI --> OPS
  RED --> PAPI
  ICE --> FE

  classDef aws fill:#ff9900,stroke:#7a4a00,color:#111
  classDef store fill:#dfe9f5,stroke:#33587f
  class IOT,KIN,SQS,EB aws
  class RAW,QUAR,CUR,SIG,RED,GIT store
  style OPS fill:#e8f7e8,stroke:#2f7a2f
  linkStyle 0 stroke:#999`;

const parse = (src) => {
  const r = mermaidToDoc(src);
  assert.equal(r.ok, true, r.ok ? '' : r.error);
  return r;
};

const shapesOf = (doc) => Object.values(doc.nodes);
const groupsOf = (doc) => shapesOf(doc).filter((n) => n.kind === 'group');

const quality = (doc) => measure({
  nodes: shapesOf(doc).map((n) => ({
    id: n.id, x: n.x, y: n.y, w: n.w, h: n.h,
    parent: n.parent ?? null, container: n.kind === 'group',
  })),
  edges: Object.values(doc.edges).map((e, i) => ({ id: `e${i}`, from: e.from.node, to: e.to.node })),
});

test('every subgraph of the reported file becomes a real group', () => {
  const { doc, warnings } = parse(ARCHITECTURE);
  const groups = groupsOf(doc);
  // the flat scanner this replaced produced 0 of these
  assert.equal(groups.length, 13, 'one group per subgraph');
  assert.deepEqual(
    groups.map((g) => g.id).sort(),
    ['AWSIngress', 'Aircraft', 'Analytics', 'CICD', 'Control', 'DBC', 'Lake',
      'Landing', 'Operations', 'Poleen', 'Predictive', 'Processing', 'Routing'],
  );
  assert.equal(groups.find((g) => g.id === 'Aircraft').text, 'Aircraft / Edge');
  assert.equal(groups.find((g) => g.id === 'AWSIngress').text, 'AWS Ingress');
  assert.equal(warnings.length, 0, `parsed clean, got ${JSON.stringify(warnings)}`);
});

test('every grouped shape is parented and drawn inside its frame', () => {
  const { doc } = parse(ARCHITECTURE);
  const all = shapesOf(doc);
  const by = new Map(all.map((n) => [n.id, n]));
  const parented = all.filter((n) => n.parent);
  assert.equal(parented.length, 35, 'every leaf sits in the subgraph that declared it');
  for (const n of parented) {
    const p = by.get(n.parent);
    assert.ok(p, `${n.id} points at a real frame`);
    assert.ok(
      n.x >= p.x && n.y >= p.y && n.x + n.w <= p.x + p.w && n.y + n.h <= p.y + p.h,
      `${n.id} is inside ${p.id}`,
    );
  }
});

test('the imported architecture measures as a grouped drawing, not a flat one', () => {
  const { doc } = parse(ARCHITECTURE);
  const m = quality(doc);
  // before this reader was wired in: score 56.4, 62 crossings, 70 occlusions.
  //
  // The straight-line floors below were 78 / 24 / 14 until frames were put on
  // a grid (`snapGrid`, principle P7). The grid takes this chart's frames
  // from 13 distinct tops to 3 and its height −26 %, at routed crossings
  // 27 → 29 and routed length −3 %; the straight-line tier, which draws each
  // frame-to-frame connector as a diagonal, reads that as 80.3 → 77.9, 20 → 27
  // crossings and 11 → 19 occlusions. Framed charts are judged on the routed
  // tier (P9), asserted below; these floors now only guard against a return
  // to the flat reading, which is what this test exists for.
  assert.ok(m.score >= 76, `quality ${m.score}`);
  assert.ok(m.crossings <= 30, `crossings ${m.crossings}`);
  assert.ok(m.edgeOcclusions <= 22, `shapes struck through ${m.edgeOcclusions}`);
  const r = measureRoutedGeometry(doc);
  assert.ok(r.crossings <= 30, `routed crossings ${r.crossings}`);
  assert.equal(r.overlaps, 0, 'no two connectors on one track');
  const tops = new Set(Object.values(doc.nodes).filter((n) => n.kind === 'group' && !n.parent).map((n) => Math.round(n.y)));
  assert.ok(tops.size <= 4, `frames on ${tops.size} distinct tops`);
  assert.equal(m.overlaps, 0);
  assert.equal(m.containerViolations, 0);
  // 5596 px of ribbon was the old single layered/right run
  assert.ok(doc.width <= 4200, `canvas width ${doc.width}`);
  assert.equal(doc.meta.groups, 13);
});

test('nested subgraphs keep their nesting and their own direction', () => {
  const { doc } = parse([
    'flowchart TB',
    'subgraph Cloud["Cloud Region"]',
    '  direction LR',
    '  subgraph Net[Networking]',
    '    VPC[VPC] --> SUB[Subnets]',
    '  end',
    '  subgraph App[Application]',
    '    direction TB',
    '    ALB[[ALB]] --> SVC[Service]',
    '  end',
    '  SUB --> ALB',
    'end',
    'User([User]) --> ALB',
  ].join('\n'));
  const groups = groupsOf(doc);
  assert.equal(groups.length, 3);
  assert.equal(doc.nodes.Net.parent, 'Cloud');
  assert.equal(doc.nodes.App.parent, 'Cloud');
  assert.equal(doc.nodes.VPC.parent, 'Net');
  assert.equal(doc.nodes.ALB.parent, 'App');
  assert.equal(doc.nodes.User.parent, undefined, 'a top-level node has no frame');
  const cloud = doc.nodes.Cloud;
  for (const id of ['Net', 'App']) {
    const g = doc.nodes[id];
    assert.ok(g.x >= cloud.x && g.x + g.w <= cloud.x + cloud.w, `${id} inside Cloud`);
  }
  // `direction TB` inside App: its two children stack, they do not sit side by side
  assert.ok(doc.nodes.SVC.y > doc.nodes.ALB.y, 'App stacks on TB');
  // `direction LR` on Cloud: its two frames sit side by side
  assert.ok(doc.nodes.App.x > doc.nodes.Net.x, 'Cloud runs LR');
});

test('an ungrouped flowchart is still read as a plain ranked flow', () => {
  const { doc } = parse('flowchart LR\n  A[Start] --> B[Middle]\n  B --> C[Done]');
  assert.equal(groupsOf(doc).length, 0);
  assert.equal(shapesOf(doc).length, 3);
  assert.ok(doc.nodes.B.x > doc.nodes.A.x && doc.nodes.C.x > doc.nodes.B.x, 'left to right');
});

// ───────────────────────────────────────────── syntax coverage

const edgeSig = (ir) => ir.edges.map((e) => [
  e.from, e.to, e.label ?? '', e.dashed ? 'dash' : '', e.thick ? 'thick' : '',
  e.headless ? 'open' : '', e.bidirectional ? 'both' : '', e.endHead ?? '',
].filter(Boolean).join(':'));

const SYNTAX = [
  ['piped label', 'A -->|go now| B', ['A:B:go now:arrow']],
  ['inline label', 'A -- go now --> B', ['A:B:go now:arrow']],
  ['inline dotted label', 'A -. retry .-> B', ['A:B:retry:dash:arrow']],
  ['inline thick label', 'A == fast ==> B', ['A:B:fast:thick:arrow']],
  ['ampersand fan-out', 'A & B --> C & D', ['A:C:arrow', 'A:D:arrow', 'B:C:arrow', 'B:D:arrow']],
  ['ampersand mid-chain', 'A --> B & C --> D', ['A:B:arrow', 'A:C:arrow', 'B:D:arrow', 'C:D:arrow']],
  ['headless links', 'A --- B', ['A:B:open:none']],
  ['circle terminator', 'A --o B', ['A:B:circle']],
  ['cross terminator', 'A --x B', ['A:B:bar']],
  ['bidirectional', 'A <--> B', ['A:B:both:arrow']],
  ['statement semicolons', 'A --> B; B --> C;', ['A:B:arrow', 'B:C:arrow']],
];

for (const [name, src, want] of SYNTAX) {
  test(`reads ${name}`, () => {
    const ir = parseFlowchartIR(src.split('\n'));
    assert.deepEqual(edgeSig(ir), want);
    assert.deepEqual(ir.warnings, []);
  });
}

test('reads every node shape the file uses', () => {
  const ir = parseFlowchartIR([
    'a[rect] --> b(round) --> c([stadium]) --> d[(store)] --> e{decide}',
    'e --> f[[subroutine]] --> g((circle)) --> h{{hexagon}} --> i[/parallel/] --> j>flag]',
  ]);
  assert.deepEqual(
    [...ir.nodes.values()].map((n) => `${n.id}=${n.kind}`),
    ['a=process', 'b=process', 'c=start', 'd=store', 'e=decision',
      'f=subroutine', 'g=ellipse', 'h=gate', 'i=data', 'j=note'],
  );
  assert.deepEqual(ir.warnings, []);
});

test('quoted labels survive br tags, entities and dash runs', () => {
  const ir = parseFlowchartIR([
    'A["first line<br/>second line"] --> B',
    'C["a --> b is the rule"] --> D',
    'E["Tail #quot;N123#quot;"] --> F',
  ]);
  // a <br/> is the author's line break, kept as one
  assert.equal(ir.nodes.get('A').label, 'first line\nsecond line');
  // the old regex scanner split this label on its own arrow and lost the edge
  assert.equal(ir.nodes.get('C').label, 'a --> b is the rule');
  assert.equal(ir.nodes.get('E').label, 'Tail "N123"');
  assert.equal(ir.edges.length, 3);
  assert.deepEqual(ir.warnings, []);
});

test('classDef, class and :::  reach the shape as style', () => {
  const ir = parseFlowchartIR([
    'classDef aws fill:#ff9900,stroke:#7a4a00,color:#111',
    'A[One]:::aws --> B[Two]',
    'class B aws',
    'style B stroke-width:4',
  ]);
  const doc = docOfFlowIR(ir, { dir: 'LR' });
  assert.equal(doc.nodes.A.style.fill, '#ff9900');
  assert.equal(doc.nodes.A.style.stroke, '#7a4a00');
  assert.equal(doc.nodes.B.style.fill, '#ff9900');
  assert.equal(doc.nodes.B.style.strokeWidth, 4);
});

test('comments and init directives never reach the graph', () => {
  const { doc, warnings } = parse([
    "%%{init: {'theme':'base'}}%%",
    'flowchart LR',
    '  %% a whole-line note',
    '  A[One] --> B[Two] %% a trailing note',
    // a `%%` inside quotes is content, not the start of a comment
    '  C["50%% of runs done"] --> B',
  ].join('\n'));
  assert.deepEqual(warnings, []);
  assert.equal(shapesOf(doc).length, 3);
  assert.equal(doc.nodes.C.text, '50%% of runs done');
});
