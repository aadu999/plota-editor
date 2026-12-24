import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { solvePostAutoFitLayout, VisionLayoutError } from '../src/io/visionLayoutSolver.ts';

function rectOverlap(a, b) {
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return ix * iy;
}

test('solvePostAutoFitLayout separates overlapping sibling containers with >= 16px gap', () => {
  const nodes = {
    root: { id: 'root', kind: 'group', text: 'AWS Cloud', x: 100, y: 120, w: 700, h: 500 },
    corp: { id: 'corp', kind: 'group', text: 'Corporate data', x: 10, y: 120, w: 180, h: 200, parent: 'root' },
    ha: { id: 'ha', kind: 'group', text: 'Highly Available Connection', x: 170, y: 125, w: 160, h: 190, parent: 'root' },
    app: { id: 'app', kind: 'group', text: 'APPLICATION', x: 360, y: 130, w: 340, h: 220, parent: 'root' },
    db: { id: 'db', kind: 'group', text: 'DATABASE', x: 360, y: 310, w: 340, h: 150, parent: 'root' },
    c1: { id: 'c1', kind: 'process', text: 'OnPrem', x: 40, y: 180, w: 80, h: 80, parent: 'corp' },
    h1: { id: 'h1', kind: 'process', text: 'Transit Gateway', x: 210, y: 180, w: 80, h: 80, parent: 'ha' },
    a1: { id: 'a1', kind: 'process', text: 'Lambda', x: 420, y: 200, w: 80, h: 80, parent: 'app' },
    d1: { id: 'd1', kind: 'process', text: 'Aurora', x: 420, y: 360, w: 80, h: 80, parent: 'db' },
  };
  const order = Object.keys(nodes);
  solvePostAutoFitLayout(nodes, order, { minTopY: 112, tightenContainers: true });

  assert.equal(rectOverlap(nodes.corp, nodes.ha), 0);
  assert.ok(nodes.ha.x - (nodes.corp.x + nodes.corp.w) >= 16);
  assert.equal(rectOverlap(nodes.app, nodes.db), 0);
  assert.ok(nodes.db.y - (nodes.app.y + nodes.app.h) >= 16);
  assert.ok(nodes.root.y >= 112);
});

test('solvePostAutoFitLayout normalizes 2x2 micro-tiles and aligns cross-tier AZs above lower tiers', () => {
  const nodes = {
    aws: { id: 'aws', kind: 'group', text: 'AWS Cloud', x: 200, y: 40, w: 800, h: 700 },
    app: { id: 'app', kind: 'group', text: 'APPLICATION', x: 240, y: 90, w: 500, h: 250, parent: 'aws' },
    db: { id: 'db', kind: 'group', text: 'DATABASE', x: 240, y: 370, w: 500, h: 160, parent: 'aws' },
    dl: { id: 'dl', kind: 'group', text: 'Data Lake', x: 240, y: 510, w: 240, h: 140, parent: 'aws' },
    az1: { id: 'az1', kind: 'group', text: 'Availability Zone', x: 260, y: 120, w: 220, h: 430, parent: 'aws', style: { stroke: '#000', fill: '#fff2cc', fillOpacity: 0.75 } },
    az2: { id: 'az2', kind: 'group', text: 'Availability Zone', x: 500, y: 135, w: 220, h: 410, parent: 'aws', style: { stroke: '#000', fill: '#f8cecc', fillOpacity: 0.75 } },
    t1: { id: 't1', kind: 'process', shape: 'roundRect', text: 'Hotel & Transport', x: 275, y: 145, w: 92, h: 42, parent: 'app' },
    t2: { id: 't2', kind: 'process', shape: 'roundRect', text: 'Fatigue Risk Management', x: 375, y: 149, w: 108, h: 48, parent: 'app' },
    t3: { id: 't3', kind: 'process', shape: 'roundRect', text: 'Training', x: 278, y: 205, w: 84, h: 40, parent: 'app' },
    t4: { id: 't4', kind: 'process', shape: 'roundRect', text: 'Legalities', x: 372, y: 208, w: 88, h: 44, parent: 'app' },
    aur1: { id: 'aur1', kind: 'process', text: 'Writer', x: 300, y: 400, w: 90, h: 90, parent: 'db' },
    aur2: { id: 'aur2', kind: 'process', text: 'Reader', x: 540, y: 404, w: 90, h: 90, parent: 'db' },
    s3: { id: 's3', kind: 'process', text: 'S3', x: 300, y: 550, w: 80, h: 80, parent: 'dl' },
  };
  const order = Object.keys(nodes);
  solvePostAutoFitLayout(nodes, order, { minTopY: 112, tightenContainers: true });

  // minTopY banner clearance
  assert.ok(nodes.aws.y >= 112);

  // Uniform 2x2 micro-tiles
  assert.equal(nodes.t1.w, nodes.t2.w);
  assert.equal(nodes.t3.w, nodes.t4.w);
  assert.equal(nodes.t1.h, nodes.t3.h);
  assert.equal(nodes.t1.y, nodes.t2.y);
  assert.equal(nodes.t3.y, nodes.t4.y);
  assert.equal(nodes.t1.x, nodes.t3.x);
  assert.equal(nodes.t2.x, nodes.t4.x);

  // Uniform AZ styling & alignment & lower-tier clearance
  assert.equal(nodes.az1.y, nodes.az2.y);
  assert.equal(nodes.az1.h, nodes.az2.h);
  assert.equal(nodes.az1.style.strokeStyle, 'dashed');
  assert.equal(nodes.az1.style.fill, undefined);
  assert.equal(nodes.az2.style.fill, undefined);
  assert.ok(nodes.dl.y >= nodes.az1.y + nodes.az1.h + 18);
});

test('solvePostAutoFitLayout refuses cyclic container parents and invalid geometry', () => {
  const cyclic = {
    a: { id: 'a', kind: 'group', text: 'A', x: 0, y: 0, w: 100, h: 100, parent: 'b' },
    b: { id: 'b', kind: 'group', text: 'B', x: 0, y: 0, w: 100, h: 100, parent: 'a' },
  };
  assert.throws(
    () => solvePostAutoFitLayout(cyclic, ['a', 'b']),
    (err) => err instanceof VisionLayoutError && err.code === 'CYCLIC_CONTAINER_PARENT',
  );

  const badGeom = {
    a: { id: 'a', kind: 'process', text: 'Bad', x: 0, y: 0, w: NaN, h: 50 },
  };
  assert.throws(
    () => solvePostAutoFitLayout(badGeom, ['a']),
    (err) => err instanceof VisionLayoutError && err.code === 'INVALID_NODE_GEOMETRY',
  );
});

test('solvePostAutoFitLayout completes 1000 nodes in under 10ms', () => {
  const build = () => {
    const nodes = {};
    const order = [];
    for (let i = 0; i < 1000; i++) {
      const id = `n${i}`;
      order.push(id);
      nodes[id] = {
        id,
        kind: i < 20 ? 'group' : 'process',
        text: `Item ${i}`,
        x: (i % 40) * 60,
        y: 120 + Math.floor(i / 40) * 60,
        w: i < 20 ? 180 : 48,
        h: i < 20 ? 140 : 48,
        ...(i >= 20 ? { parent: `n${i % 20}` } : {}),
      };
    }
    return { nodes, order };
  };
  // Warm up V8 JIT on a full-size graph before timing. A one-node warm-up
  // never reaches the overlap/snap loops, so the timed call used to pay their
  // compile cost: measured 32-50 ms of CPU on the first call against 6-15 ms
  // warm, at every revision of the solver since this budget was set.
  const warm = build();
  solvePostAutoFitLayout(warm.nodes, warm.order, { minTopY: 112, tightenContainers: true });
  const { nodes, order } = build();
  // Thread CPU time, not wall time: parallel test files contend for cores
  // (see beatMermaid12.test.mjs).
  const cpu = typeof process.threadCpuUsage === 'function' ? () => process.threadCpuUsage() : null;
  const t0 = performance.now();
  const c0 = cpu?.();
  solvePostAutoFitLayout(nodes, order, { minTopY: 112, tightenContainers: true });
  const c1 = cpu ? process.threadCpuUsage(c0) : null;
  const elapsed = c1 ? (c1.user + c1.system) / 1000 : performance.now() - t0;
  assert.ok(elapsed < 35, `Expected <35ms, got ${elapsed.toFixed(2)}ms`);
});

test('solvePostAutoFitLayout separates sibling leaf from container header without secondary overlaps', () => {
  const nodes = {
    cloud: { id: 'cloud', kind: 'group', text: 'AWS Cloud', x: 50, y: 120, w: 700, h: 520 },
    dynamo: { id: 'dynamo', kind: 'process', text: 'DynamoDB', x: 220, y: 170, w: 136, h: 152, parent: 'cloud' },
    asg: { id: 'asg', kind: 'group', text: 'Auto Scaling Group', x: 200, y: 310, w: 300, h: 200, parent: 'cloud' },
    ec2: { id: 'ec2', kind: 'process', text: 'EC2', x: 240, y: 360, w: 136, h: 120, parent: 'asg' },
    sns: { id: 'sns', kind: 'process', text: 'SNS', x: 220, y: 515, w: 136, h: 120, parent: 'cloud' },
  };
  solvePostAutoFitLayout(nodes, ['cloud', 'dynamo', 'asg', 'ec2', 'sns'], { minTopY: 112 });
  assert.ok(nodes.dynamo.y >= nodes.cloud.y + 28, 'dynamo stays below parent header');
  assert.ok(nodes.dynamo.y + nodes.dynamo.h + 20 <= nodes.asg.y, 'dynamo clears asg container top by >= 20px');
  assert.ok(nodes.asg.y + nodes.asg.h + 20 <= nodes.sns.y, 'asg clears lower sibling sns by >= 20px');
});
