import test from 'node:test';
import assert from 'node:assert/strict';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { reduceCrossings } from '../src/routing/crossings.ts';

test('Barycenter + swap crossing reduction eliminates tangled 4x4 fan-out crossings', () => {
  // 4 edges leaving top face (x=0..300) in reverse order of their targets at y=200
  const chords = [0, 1, 2, 3].map((i) => ({
    id: `c${i}`,
    from: { group: 'top', rank: 3 - i, point: (r) => ({ x: r * 100, y: 0 }) },
    to: { group: 'bot', rank: i, point: (r) => ({ x: r * 100, y: 200 }) },
  }));
  const res = reduceCrossings(chords);
  assert.ok(res.before > 0);
  assert.equal(res.after, 0);
});

test('Mermaid 12.4 YAML frontmatter (layout: layered, lineHops: arc) configures edgeJumps', () => {
  const src = `---
title: Checkout v12
config:
  layout: layered
  layered:
    edgeRouting: stepped
    lineHops: arc
---
flowchart LR
  A[Cart] --> B[Pay]
  A --> C[Audit]
`;
  const res = mermaidToDoc(src);
  assert.ok(res.ok && res.doc);
  assert.equal(res.doc.title, 'Checkout v12');
  assert.equal(res.doc.exportOptions?.edgeJumps, true);
});

test('24-node 3-subgraph IoT/AWS Mermaid benchmark lays out with 0 shape overlaps and section-colored links', () => {
  const iotSrc = `graph LR
subgraph IoT Device
  A[Flight Telemetry]
  B[Sensor Readings]
  C[Engine Diagnostics]
  D[Historical Sensor Readings]
end
subgraph Data Ingestion Pipeline
  E[Data Transformation]
  F[Data Validation]
  G[Data Encryption]
  H[Error Handling]
  I[Data Deduplication]
  J[Data Partitioning]
  K[Metadata Management]
  L[Real-time Processing]
  M[Batch Processing]
  N[Data Storage]
end
subgraph AWS Services
  O[AWS IoT Core]
  P[AWS IoT Rules Engine]
  Q[AWS Lambda Real-time]
  R[AWS Glue Batch]
  S[Amazon Kinesis Data Streams]
  T[Amazon Kinesis Data Firehose]
  U[Amazon S3]
  V[AWS Glue Data Catalog]
  W[Amazon CloudWatch]
  X[AWS Key Management Service KMS]
end
A --> O
B --> O
C --> O
D --> R
O --> P
P --> E
E --> F
F --> G
G --> N
F --> H
H --> W
F --> I
I --> J
E --> K
P --> Q
Q --> N
R --> Q
R --> N
O --> S
S --> T
T --> U
J --> U
K --> V
G --> X`;

  // budget on the main thread's CPU time, not wall clock: `npm test` runs the
  // files in parallel, and wall time under that contention measured 8.3 s for
  // the same ~3.2 s of work — a budget that tracked the machine's load, not
  // the layout's cost. (process.cpuUsage would count GC/worker threads too.)
  const cpu = typeof process.threadCpuUsage === 'function' ? () => process.threadCpuUsage() : null;
  const t0 = performance.now();
  const c0 = cpu?.();
  const res = mermaidToDoc(iotSrc, { direction: 'LR' });
  const c1 = cpu ? process.threadCpuUsage(c0) : null;
  const ms = c1 ? (c1.user + c1.system) / 1000 : performance.now() - t0;
  assert.ok(res.ok && res.doc);

  const leafNodes = Object.values(res.doc.nodes).filter((n) => n.kind !== 'group');
  assert.equal(leafNodes.length, 24);
  for (let i = 0; i < leafNodes.length; i++) {
    for (let j = i + 1; j < leafNodes.length; j++) {
      const a = leafNodes[i], b = leafNodes[j];
      const overlap =
        a.x < b.x + b.w && a.x + a.w > b.x &&
        a.y < b.y + b.h && a.y + a.h > b.y;
      assert.equal(overlap, false, `Overlap between ${a.id} and ${b.id}`);
    }
  }
  const coloredCrossLinks = Object.values(res.doc.edges).filter((e) => e.meta?.sectionHue !== undefined);
  assert.ok(coloredCrossLinks.length >= 4, 'Cross-subgraph links should be section-colored');
  assert.ok(ms < 5000, `Expected deterministic 24-node portfolio layout < 5000ms CPU, got ${ms.toFixed(1)}ms`);
});
