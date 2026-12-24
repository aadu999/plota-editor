// A frame (region, VPC, subnet, C4 boundary) must never be drawn over a shape that is not
// in it: members inside, everything else outside with a margin, nested frames too.
//
// Reported: create_architecture_spec laid a C4 system boundary over "Users" and "Stripe".
// Three causes, each pinned here: the Mermaid import's `orderByOutside` moved a section's
// shapes onto a frame nested in the same section; Tidy's geometric containment adopted a
// shape lying on a frame that already had declared members; the DSL's cloud mode never
// placed the members of a nested group. And the check that makes it impossible to pass
// silently: `frameCovers`, counted as an overlap by the objective and named by the critique.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compile } from '../src/layout/compiler/index.ts';
import { codeToDoc } from '../src/dsl/index.ts';
import { archToDsl, bestArrangement } from '../src/repo/render.ts';
import { inferContainment } from '../src/layout/graph.ts';
import { frameCovers } from '../src/layout/frameCover.ts';
import { evaluateDoc } from '../src/layout/compiler/objective/evaluate.ts';
import { critiqueDoc } from '../src/ai/critique.ts';
import { planPipelineTidy, applyTidyPlan } from '../src/layout/tidyPipeline.ts';
import { THEME } from '../src/engine/theme.ts';
import { archSpec, coveredPairs, strayMembers } from './fixtures/archSpecs.mjs';

const node = (id, x, y, w, h, extra = {}) => ({ id, kind: 'process', x, y, w, h, text: id, layer: 'base', ...extra });
const docOf = (nodes, edges = []) => ({
  id: 'd', title: 't', width: 1600, height: 1000, theme: structuredClone(THEME), layers: [{ id: 'base', name: 'Base' }],
  nodes: Object.fromEntries(nodes.map((n) => [n.id, n])),
  edges: Object.fromEntries(edges.map(([a, b], i) => [`e${i}`, { id: `e${i}`, from: { node: a }, to: { node: b }, routing: 'orthogonal', layer: 'base' }])),
});

test('Mermaid: a frame nested in a section is not drawn over the section\'s own shapes', () => {
  const body = `subgraph R[Region]
  subgraph S[Subnet]
    web[Web]
    func[Func]
  end
  bus[Bus]
  storage[Storage]
  cosmos[Cosmos]
  vault[Vault]
  insights[Insights]
end
web --> cosmos
web --> vault
func --> storage
func --> bus
`;
  for (const dir of ['TD', 'LR']) {
    const r = compile({ format: 'mermaid', source: `flowchart ${dir}\n${body}` });
    assert.ok(r.ok, dir);
    assert.deepEqual(coveredPairs(r.doc), [], `${dir}: ${coveredPairs(r.doc).join('; ')}`);
    assert.deepEqual(strayMembers(r.doc), [], dir);
  }
});

test('Tidy does not adopt a shape lying on a frame that has declared members', () => {
  const nodes = [
    { id: 'sys', x: 0, y: 0, w: 600, h: 400, parent: null, container: true },
    { id: 'app', x: 200, y: 150, w: 120, h: 80, parent: 'sys', container: false },
    { id: 'users', x: 20, y: 150, w: 120, h: 80, parent: null, container: false },
    { id: 'stripe', x: 400, y: 280, w: 120, h: 80, parent: null, container: false },
  ];
  assert.equal(inferContainment(nodes), 0);
  assert.equal(nodes[2].parent, null);
  // a panel nobody gave members to is still inferred (hand-drawn diagrams)
  const loose = [
    { id: 'panel', x: 0, y: 0, w: 600, h: 400, parent: null, container: false },
    { id: 'a', x: 20, y: 150, w: 120, h: 80, parent: null, container: false },
    { id: 'b', x: 400, y: 280, w: 120, h: 80, parent: null, container: false },
  ];
  assert.equal(inferContainment(loose), 2);

  // and Tidy on such a drawing moves the non-members out of the boundary
  const d = docOf([
    node('sys', 40, 100, 600, 400, { kind: 'group' }),
    node('app', 240, 250, 140, 70, { parent: 'sys' }),
    node('db', 440, 250, 140, 70, { parent: 'sys' }),
    node('users', 60, 250, 140, 70),
    node('stripe', 440, 400, 140, 70),
  ], [['users', 'app'], ['app', 'db'], ['app', 'stripe']]);
  assert.ok(frameCovers(d).length >= 2, 'the starting point is the reported drawing');
  for (const force of [undefined, { dir: 'LR', source: 'declared' }, { dir: 'TD', source: 'declared' }]) {
    const t = structuredClone(d);
    const p = planPipelineTidy(t, force);
    assert.ok(!('skip' in p));
    applyTidyPlan(t, p.plan);
    assert.deepEqual(coveredPairs(t), [], `${force?.dir ?? 'auto'}: ${coveredPairs(t).join('; ')}`);
  }
});

test('frame over a non-member: measured as an overlap at any depth and named by the critique', () => {
  // a subnet inside a VPC, drawn over a service that sits in another frame
  const d = docOf([
    node('vpc', 0, 0, 500, 400, { kind: 'group' }),
    node('subnet', 20, 40, 300, 200, { kind: 'group', parent: 'vpc' }),
    node('fn', 40, 90, 120, 70, { parent: 'subnet' }),
    node('other', 520, 0, 400, 400, { kind: 'group' }),
    node('svc', 540, 60, 120, 70, { parent: 'other' }),
  ]);
  assert.deepEqual(frameCovers(d), []);
  const clean = evaluateDoc(d).penalty.feasibility.nodeOverlaps;
  // the subnet grows over "svc" (a shape of another branch): siblings-only checks miss it
  d.nodes.subnet.w = 600;
  d.nodes.vpc.w = 680; d.nodes.other.x = 700; d.nodes.svc.x = 560;
  assert.deepEqual(frameCovers(d).map((c) => `${c.frame}>${c.node}`).sort(), ['subnet>svc', 'vpc>svc']);
  assert.ok(evaluateDoc(d).penalty.feasibility.nodeOverlaps > clean, 'counted as infeasible');
  const f = critiqueDoc(d).filter((x) => x.rule === 'frame-covers-non-member');
  assert.ok(f.length >= 2 && f.every((x) => x.severity === 'high' && x.ops.length === 1), JSON.stringify(f.map((x) => x.title)));
  // the finding's own fix moves the shape clear of the frame
  const fix = f.find((x) => x.id === 'frame-cover:subnet:svc');
  const moved = structuredClone(d);
  Object.assign(moved.nodes.svc, fix.ops[0].args);
  assert.ok(!frameCovers(moved).some((c) => c.frame === 'subnet' && c.node === 'svc'));
  // members, ancestors and hidden shapes are never "covered"
  d.nodes.svc.hidden = true;
  assert.ok(!frameCovers(d).some((c) => c.node === 'svc'));
});

test('seeded architecture specs: no frame over a non-member, members inside (DSL build and its arrangement)', () => {
  const seeds = Array.from({ length: 8 }, (_, i) => 1 + i * 7);
  const bad = [];
  for (const seed of seeds) {
    const spec = archSpec(seed);
    const built = codeToDoc(archToDsl(spec).dsl).doc;
    const b = coveredPairs(built, 8);
    if (b.length) bad.push(`${seed} built: ${b.slice(0, 2).join('; ')}`);
    const { doc, chosen } = bestArrangement(built);
    const c = [...coveredPairs(doc, 8), ...strayMembers(doc)];
    if (c.length) bad.push(`${seed} ${chosen}: ${c.slice(0, 2).join('; ')}`);
  }
  assert.deepEqual(bad, []);
});
