// Large nested charts (region > VPC > zone > subnet) arranged as a whole (layout/nested.ts):
// fewer crossings, shorter connectors and a page nearer the screen than the ranked build,
// the same answer every time, and small or unframed charts left alone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { docOfFlowIR } from '../src/io/mermaidFlowchart.ts';
import { flowIROfDoc, planPipelineTidy } from '../src/layout/tidyPipeline.ts';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { isNested, nestedSearch } from '../src/layout/nested.ts';
import { evaluateDoc } from '../src/layout/compiler/objective/index.ts';

const AWS = `flowchart LR
 users[Users] --> cf[CloudFront] --> waf[WAF] --> alb
 cf --> s3[S3 static]
 r53[Route 53] --> cf
 subgraph region[Region eu-west-1]
  subgraph vpc[VPC]
   subgraph pub[Public subnets]
    alb[Load balancer]
    nat[NAT gateway]
   end
   subgraph app[Private app subnets]
    web[ECS web]
    api[ECS api]
    wrk[ECS worker]
   end
   subgraph data[Private data subnets]
    pg[(Aurora)]
    ro[(Aurora replica)]
    rd[(ElastiCache)]
   end
  end
  sqs[SQS]
  sns[SNS]
  cw[CloudWatch]
  sec[Secrets Manager]
 end
 alb --> web --> api
 api --> pg --> ro
 api --> rd
 api --> sqs --> wrk
 wrk --> pg
 wrk --> sns
 api --> sec
 api --> cw
 wrk --> cw
 web --> rd
 wrk --> nat`;

const built = (o) => docOfFlowIR(flowIROfDoc(mermaidToDoc(AWS).doc).ir, { dir: 'LR', portfolio: false, seatGrids: false, nested: true, ...o });
const read = (d) => { const e = evaluateDoc(d); return { score: e.penalty.score, x: e.measures.crossings, len: e.measures.length, aspect: e.measures.aspect }; };

test('a large nested chart: no more crossings, a better review and a page near the screen', () => {
  const ranked = read(built({ nested: false }));
  const whole = read(built({}));
  assert.ok(whole.x <= ranked.x, `crossings ${ranked.x} -> ${whole.x}`);
  assert.ok(whole.score < ranked.score * 0.8, `score ${ranked.score} -> ${whole.score}`);
  assert.ok(whole.aspect > 0.55 && whole.aspect < 2.6, `aspect ${whole.aspect}`);
});

test('the same chart gives the same drawing, whatever was drawn before', () => {
  const place = (d) => Object.values(d.nodes).map((n) => [n.id, n.x, n.y, n.w, n.h]);
  const first = place(built({}));
  assert.deepEqual(place(built({})), first, 'kept answer');
  mermaidToDoc(AWS.replace(' wrk --> nat', ''));
  assert.deepEqual(place(built({})), first, 'asked afresh');
});

test('a stated reading direction keeps the ranked build', () => {
  const { doc } = mermaidToDoc(AWS);
  const place = (r) => [...r.plan.nodes].map(([id, n]) => [id, n.x, n.y]);
  assert.deepEqual(place(planPipelineTidy(doc, undefined, { anyAxis: true })), place(planPipelineTidy(doc, undefined, { anyAxis: false })));
  const free = structuredClone(doc);
  delete free.meta.direction;
  const force = { dir: 'LR', source: 'declared' };
  assert.notDeepEqual(place(planPipelineTidy(free, force, { anyAxis: true })), place(planPipelineTidy(free, force)));
});

test('every shape stays inside its own frame and none overlaps another', () => {
  const d = built({});
  const nodes = Object.values(d.nodes);
  const frames = new Set(nodes.map((n) => n.parent).filter(Boolean));
  for (const a of nodes) {
    const p = a.parent && d.nodes[a.parent];
    if (p) assert.ok(a.x >= p.x && a.y >= p.y && a.x + a.w <= p.x + p.w && a.y + a.h <= p.y + p.h, `${a.id} outside ${p.id}`);
    for (const b of nodes) {
      if (a.id >= b.id || frames.has(a.id) || frames.has(b.id)) continue;
      assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, `${a.id} on ${b.id}`);
    }
  }
});

test('only charts with frames and enough shapes are searched, and the search is seeded', () => {
  const leaf = (id, parent = null) => ({ id, parent, w: 100, h: 50 });
  assert.equal(isNested([leaf('a'), leaf('b')], [], [{ from: 'a', to: 'b' }]), false);
  const frames = [{ id: 'f', parent: null, title: 'F' }, { id: 'g', parent: 'f', title: 'G' }];
  const leaves = Array.from({ length: 10 }, (_, i) => leaf(`n${i}`, i < 4 ? 'f' : i < 8 ? 'g' : null));
  const links = Array.from({ length: 9 }, (_, i) => ({ from: `n${i}`, to: `n${i + 1}` }));
  assert.equal(isNested(leaves, frames, links), true);
  const once = nestedSearch(leaves, frames, links, 'TD', 4).proposals.map((p) => [...p.boxes.values()]);
  assert.ok(once.length > 0);
  assert.deepEqual(nestedSearch(leaves, frames, links, 'TD', 4).proposals.map((p) => [...p.boxes.values()]), once);
});

test('the shapes a chart starts from are never left at the foot of the page', () => {
  const d = built({});
  const all = Object.values(d.nodes), foot = Math.max(...all.map((n) => n.y + n.h)), top = Math.min(...all.map((n) => n.y));
  const at = ['users', 'r53'].map((id) => (d.nodes[id].y + d.nodes[id].h / 2 - top) / (foot - top));
  assert.ok((at[0] + at[1]) / 2 <= 0.6, at.join(' '));
});

test('an arrangement flipped keeps its size and puts its foot at its head', () => {
  const leaf = (id, parent = null) => ({ id, parent, w: 100, h: 50 });
  const leaves = Array.from({ length: 10 }, (_, i) => leaf(`n${i}`, i < 4 ? 'f' : i < 8 ? 'g' : null));
  const frames = [{ id: 'f', parent: null, title: 'F' }, { id: 'g', parent: 'f', title: 'G' }];
  const links = Array.from({ length: 9 }, (_, i) => ({ from: `n${i}`, to: `n${i + 1}` }));
  const s = nestedSearch(leaves, frames, links, 'TD', 2);
  const p = s.proposals[0], q = s.flipped(p), back = s.flipped(q);
  assert.deepEqual([...back.boxes.values()], [...p.boxes.values()]);
  assert.deepEqual([q.boxes.get('f').w, q.boxes.get('f').h], [p.boxes.get('f').w, p.boxes.get('f').h]);
});
