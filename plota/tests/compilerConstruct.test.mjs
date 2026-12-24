/**
 * The compiler's constructor (A0 PR 7.1–7.2): edge roles as construction
 * contracts, frames composed bottom-up, and the constructor in production —
 * judged against the legacy one by the review, the legacy drawing the
 * fallback.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { parseFlowchartIR } from '../src/io/mermaidFlowchart.ts';
import { compileMermaidAlpha } from '../src/layout/compiler/alpha.ts';
import { semanticGraphOfFlow } from '../src/layout/compiler/ir/adapters.ts';
import { analyzeSemantics } from '../src/layout/compiler/ir/analyze.ts';
import { edgeRoles, labelRole, spineEdgeWeight } from '../src/layout/compiler/ir/edgeRoles.ts';
import { SPINE_WEIGHT, spineOf } from '../src/layout/compiler/ir/spine.ts';
import { structuralRoles } from '../src/layout/compiler/ir/roles.ts';
import { constructPlacement } from '../src/layout/compiler/placement/construct.ts';
import { constructHierarchy } from '../src/layout/compiler/placement/hierarchy.ts';
import { evaluateDoc } from '../src/layout/compiler/objective/index.ts';
import { constructVerdict, PRECHECK, setPrecheck, straightCrossings } from '../src/layout/compiler/production.ts';
import { FIXTURES } from './corpus/fixtures.mjs';
import { ALPHA_MORE } from './compilerAlphaSet.mjs';

const graphOf = (src) => {
  const lines = src.split('\n');
  const dir = /^\s*(?:flowchart|graph)\s+(\w\w)/.exec(lines[0])?.[1] ?? 'TD';
  return semanticGraphOfFlow(parseFlowchartIR(lines.slice(1)), dir);
};

test('edge roles: labels read as outcomes; structure gives returns, retries, merges and the spine', () => {
  assert.equal(labelRole('Yes'), 'success');
  assert.equal(labelRole('Yes, modest volume'), 'success');
  assert.equal(labelRole('No, or very large'), 'failure');
  assert.equal(labelRole('Failure'), 'failure');
  assert.equal(labelRole('timeout'), 'exception');
  assert.equal(labelRole('retry'), 'retry');
  assert.equal(labelRole('Records'), null);
  assert.equal(labelRole(null, 'pass'), 'success');
  const g = graphOf(ALPHA_MORE.find((a) => a.id === 'retry').src);
  const a = analyzeSemantics(g);
  const spine = spineOf(g, a, spineEdgeWeight(g, (e) => SPINE_WEIGHT[e.importance]));
  const roles = edgeRoles(g, a, spine, structuralRoles(g, a, spine));
  const role = (from, to) => roles[g.edges.find((e) => e.from === from && e.to === to).index];
  assert.equal(role('B', 'C'), 'success');
  assert.equal(role('B', 'E'), 'failure');
  assert.equal(role('F', 'A'), 'retry', 'a return out of a shape that says retry is a retry, whatever its label');
  assert.equal(role('A', 'B'), 'primary');
});

test('the spine by role: a decision\'s success continues it, its failure does not, though the failure path is longer', () => {
  const g = graphOf(ALPHA_MORE.find((a) => a.id === 'success-failure').src);
  const a = analyzeSemantics(g);
  const plain = spineOf(g, a);
  const byRole = spineOf(g, a, spineEdgeWeight(g, (e) => SPINE_WEIGHT[e.importance]));
  assert.ok(plain.nodes.includes('G'), 'the longest path takes the failure (Roll back)');
  assert.deepEqual(byRole.nodes, ['A', 'B', 'C', 'D', 'E', 'F'], 'by role: Deploy … Live');
});

test('decision rows: an outcome fed by its decision alone stands on the decision\'s rank, beside it', () => {
  const g = graphOf('flowchart TD\n  A([Request]) --> B[Check budget] --> D{Approved?}\n  D -->|Yes| P[Provision]\n  D -->|No| R[Notify rejection]\n  P --> E([Done])');
  const c = constructPlacement(g, analyzeSemantics(g));
  assert.equal(c.rows.get('R'), 'D');
  assert.equal(c.rank.get('R'), c.rank.get('D'));
  assert.equal(c.at.get('R').y, c.at.get('D').y + (g.nodes[g.nodeIndex.get('D')].h - g.nodes[g.nodeIndex.get('R')].h) / 2);
  assert.ok(c.at.get('R').x > c.at.get('D').x, 'beside it (the failure side: after)');
  assert.equal(c.at.get('P').x + 66, c.at.get('D').x + g.nodes[g.nodeIndex.get('D')].w / 2, 'the success continues the spine on its axis');
});

test('return corridors: a return leaves and enters on the side its corridor runs', () => {
  const g = graphOf(ALPHA_MORE.find((a) => a.id === 'loop-nested').src);
  const c = constructPlacement(g, analyzeSemantics(g));
  assert.ok(c.reversed.size >= 2);
  for (const id of c.reversed) {
    const f = c.faces.get(id);
    assert.ok(f, `${id}: faces`);
    assert.equal(f.from, f.to, `${id}: both ends on one side`);
    assert.ok(f.from === 'e' || f.from === 'w', `${id}: across a top-down flow`);
  }
});

test('frames are composed bottom-up: every shape inside its frame, frames apart, deterministic', () => {
  for (const id of ['grouped', 'ecommerce', 'gen-arch-td-b']) {
    const src = FIXTURES.find((f) => f.id === id).src;
    const lines = src.split('\n');
    const at = lines.findIndex((l) => /^\s*(flowchart|graph)\b/.test(l));
    const dir = /^\s*(?:flowchart|graph)\s+(\w\w)/.exec(lines[at])?.[1] ?? 'TD';
    const g = semanticGraphOfFlow(parseFlowchartIR(lines.slice(at + 1)), dir);
    const c = constructHierarchy(g);
    for (const v of g.nodes) {
      if (!v.parent) continue;
      const b = c.boxes.get(v.id), p = c.boxes.get(v.parent);
      assert.ok(b.x >= p.x && b.y >= p.y && b.x + b.w <= p.x + p.w && b.y + b.h <= p.y + p.h, `${id}: ${v.id} inside ${v.parent}`);
    }
    const r = compileMermaidAlpha(src, { compose: false });
    const e = evaluateDoc(r.doc, { dir }).penalty.feasibility;
    for (const [k, v] of Object.entries(e)) assert.equal(v, 0, `${id}: ${k}`);
    assert.deepEqual(compileMermaidAlpha(src, { compose: false }).doc.nodes, r.doc.nodes, `${id}: deterministic`);
  }
});

test('production: the compiler\'s drawing ships only when the review prefers it and the guards hold; legacy otherwise', () => {
  let compiled = 0;
  for (const f of FIXTURES.filter((x) => ['auth', 'git', 'chain', 'fanout', 'tree', 'grouped', 'delivery', 'request', 'gen-flow-td'].includes(x.id))) {
    const dir = /^\s*(?:flowchart|graph)\s+(LR|RL|TD|TB|BT)/m.exec(f.src)?.[1] ?? 'TD';
    const legacy = mermaidToDoc(f.src, { construct: 'legacy' }).doc;
    const shipped = mermaidToDoc(f.src).doc;
    const v = constructVerdict();
    const a = evaluateDoc(shipped, { dir }), b = evaluateDoc(legacy, { dir });
    assert.ok(a.penalty.score <= b.penalty.score, `${f.id}: ${b.penalty.score} → ${a.penalty.score}`);
    assert.ok(a.measures.crossings <= b.measures.crossings && a.measures.hops <= b.measures.hops, `${f.id}: crossings / hops`);
    if (v?.pick === 'compiler') compiled++;
    else assert.deepEqual(shipped.nodes, legacy.nodes, `${f.id}: the legacy drawing when it is kept`);
    assert.deepEqual(mermaidToDoc(f.src).doc.nodes, shipped.nodes, `${f.id}: deterministic`);
  }
  assert.ok(compiled >= 2, `the compiler's drawing ships somewhere (${compiled})`);
});

test('production pre-check (A0 PR 7.5): the compiler\'s placement is skipped only far past the legacy drawing\'s crossings, and skipping changes nothing shipped', () => {
  // centre-to-centre crossings: an X crosses once; connectors sharing an end never count
  const at = { a: { x: 0, y: 0, w: 2, h: 2 }, b: { x: 10, y: 10, w: 2, h: 2 }, c: { x: 10, y: 0, w: 2, h: 2 }, d: { x: 0, y: 10, w: 2, h: 2 } };
  assert.equal(straightCrossings([['a', 'b'], ['c', 'd']], (id) => at[id]), 1);
  assert.equal(straightCrossings([['a', 'b'], ['a', 'c'], ['b', 'c']], (id) => at[id]), 0);
  const fx = FIXTURES.find((x) => x.id === 'ecommerce');
  const skipped = mermaidToDoc(fx.src).doc;
  const v = constructVerdict();
  assert.ok(v?.skipped && v.straight > v.bound, `ecommerce skipped (${v?.straight} > ${v?.bound})`);
  const was = setPrecheck(false);
  try {
    assert.deepEqual(mermaidToDoc(fx.src).doc, skipped, 'the guards refuse what the pre-check skipped: the same drawing ships');
    assert.equal(constructVerdict()?.pick, 'legacy');
  } finally {
    setPrecheck(was);
  }
  const flow = FIXTURES.find((x) => x.id === 'gen-flow-td');
  mermaidToDoc(flow.src);
  const w = constructVerdict();
  assert.equal(w?.pick, 'compiler');
  assert.ok(w.straight + 5 <= w.bound, `a winning chart is well inside the bound (${w.straight} vs ${w.bound}; ${PRECHECK.times}x + ${PRECHECK.plus})`);
});

test('wrapped flowcharts with decision retry loops, wide-rank splitting, and compact legend table', () => {
  const haccp = `---
title: HACCP flow diagram
---
flowchart LR
  receive[Receive raw chicken] --> ccp1{CCP 1: delivery OK?}
  ccp1 -->|No| rejectLoad([Reject the delivery])
  ccp1 -->|Yes| chillRaw[Chilled storage, raw]
  dry[Receive dry ingredients] --> ambient[Ambient storage]
  chillRaw --> prep[Trim, portion and season]
  ambient --> prep
  prep --> cook[Cook]
  cook --> ccp2{CCP 2: cooked through?}
  ccp2 -->|No| more[Continue cooking]
  more --> ccp2
  ccp2 -->|Yes| cool[Blast chill]
  cool --> ccp3{CCP 3: cooled in time?}
  ccp3 -->|No| discard([Discard the batch and record])
  ccp3 -->|Yes| pack[Pack and label]
  pack --> ccp4{CCP 4: metal found?}
  ccp4 -->|Yes| isolate[Isolate the pack and recheck the line]
  isolate --> pack
  ccp4 -->|No| chillStore[Chilled storage, cooked]
  chillStore --> dispatch([Dispatch])`;
  const r = mermaidToDoc(haccp);
  assert.equal(r.ok, true);
  assert.equal(constructVerdict()?.pick, 'compiler');
  const ev = evaluateDoc(r.doc, { dir: 'LR' });
  assert.equal(ev.penalty.bands.struck, 0, 'no self-intersections on same-rank decision retry loops');
  assert.equal(ev.penalty.bands.tracing, 0, 'no crossings');
  assert.equal(ev.penalty.bands.page, 0, 'wrapped into balanced page aspect band');
  assert.ok(ev.penalty.score <= 2.2, `score=${ev.penalty.score}`);

  // compactLegend moves verbose node labels into a reference legend table
  const compact = mermaidToDoc(haccp, { compactLegend: true });
  assert.equal(compact.ok, true);
  assert.ok(compact.doc.nodes.__legend__, 'compact legend table attached');
  assert.match(compact.doc.nodes.__legend__.body ?? '', /N1 \| Diagram \| Isolate the pack and recheck the line/);

  // maxRankWidth splits wide leaf fans across sub-ranks
  const wideG = graphOf('flowchart TD\n  Hub[API Gateway] --> A[Svc 1]\n  Hub --> B[Svc 2]\n  Hub --> C[Svc 3]\n  Hub --> D[Svc 4]\n  Hub --> E[Svc 5]\n  Hub --> F[Svc 6]');
  const cSplit = constructPlacement(wideG, analyzeSemantics(wideG), new Map(), { maxRankWidth: 3 });
  assert.ok(cSplit.layers.length >= 3, 'wide leaf fan split into multiple sub-ranks');
});

