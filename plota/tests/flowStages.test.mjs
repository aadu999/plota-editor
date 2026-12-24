import test from 'node:test';
import assert from 'node:assert/strict';
import { computeFlowStages, edgeStepNumber, flowEnds, flowSeqCss, flowSeqAnim, FLOW_STEP_SEC, FLOW_TRAVEL_SEC } from '../src/style/edgeFlow.ts';

const node = (id, x, y, extra = {}) => ({ id, kind: 'rect', x, y, w: 120, h: 60, text: id, ...extra });
const edge = (id, from, to, extra = {}) => ({ id, from: { node: from }, to: { node: to }, routing: 'orthogonal', ...extra });
const docOf = (nodes, edges) => ({
  nodes: Object.fromEntries(nodes.map((n) => [n.id, n])),
  edges: Object.fromEntries(edges.map((e) => [e.id, e])),
  order: nodes.map((n) => n.id),
});
const st = (plan, id) => plan.stages.get(id);

test('a chain plays one connector per step', () => {
  const d = docOf([node('A', 0, 0), node('B', 200, 0), node('C', 400, 0), node('D', 600, 0)],
    [edge('ab', 'A', 'B'), edge('bc', 'B', 'C'), edge('cd', 'C', 'D')]);
  const p = computeFlowStages(d);
  assert.deepEqual([st(p, 'ab'), st(p, 'bc'), st(p, 'cd')], [0, 1, 2]);
  assert.equal(p.maxStage, 2);
});

test('branches leaving one shape fire together; a join waits for its slowest input', () => {
  const d = docOf([node('A', 0, 0), node('B', 200, -100), node('C', 200, 100), node('X', 400, 100), node('J', 600, 0)],
    [edge('ab', 'A', 'B'), edge('ac', 'A', 'C'), edge('cx', 'C', 'X'), edge('bj', 'B', 'J'), edge('xj', 'X', 'J')]);
  const p = computeFlowStages(d);
  assert.equal(st(p, 'ab'), 0);
  assert.equal(st(p, 'ac'), 0);
  assert.equal(st(p, 'cx'), 1);
  assert.equal(st(p, 'bj'), 1);
  assert.equal(st(p, 'xj'), 2);
});

test('the story starts at the user, not at every shape nothing points into', () => {
  const d = docOf([
    node('mon', 0, 400, { text: 'Monitoring' }),
    node('user', 0, 0, { text: 'User' }), node('api', 200, 0, { text: 'API' }), node('db', 400, 0, { text: 'Database' }),
  ], [edge('ua', 'user', 'api'), edge('ad', 'api', 'db'), edge('ma', 'mon', 'api')]);
  const p = computeFlowStages(d);
  assert.equal(st(p, 'ua'), 0);
  assert.equal(st(p, 'ad'), 1);
  // the side story plays after the main one, and does not delay it
  assert.ok(st(p, 'ma') > st(p, 'ad'), `monitoring at ${st(p, 'ma')}`);
});

test('a loop back fires with the decision\'s other branch', () => {
  // Start → Validate → OK? ; OK? -no-> Validate ; OK? -yes-> Ship
  const d = docOf([node('S', 0, 0, { kind: 'start' }), node('V', 200, 0), node('Q', 400, 0, { kind: 'decision' }), node('Ship', 600, 0)],
    [edge('sv', 'S', 'V'), edge('vq', 'V', 'Q'), edge('no', 'Q', 'V', { label: 'No' }), edge('yes', 'Q', 'Ship', { label: 'Yes' })]);
  const p = computeFlowStages(d);
  assert.deepEqual(['sv', 'vq'].map((id) => st(p, id)), [0, 1]);
  assert.equal(st(p, 'no'), 2);
  assert.equal(st(p, 'yes'), 2);
});

test('a retry plays when its source is reached', () => {
  const d = docOf([node('A', 0, 0), node('B', 200, 0), node('C', 400, 0), node('D', 600, 0)],
    [edge('ab', 'A', 'B'), edge('bc', 'B', 'C'), edge('cd', 'C', 'D'), edge('r', 'B', 'A', { styleKey: 'retry' })]);
  const p = computeFlowStages(d);
  assert.equal(st(p, 'r'), 1);
  assert.equal(st(p, 'cd'), 2);
});

test('a sequence drawn as free lines over lifelines plays row by row', () => {
  const life = (id, x) => node(id, x, 160, { kind: 'lifeline', w: 2, h: 600 });
  const head = (id, x) => node(id, x - 60, 100, { kind: 'actor', w: 120, h: 50 });
  const msg = (id, x1, x2, y, extra = {}) => ({ id, from: { point: { x: x1, y } }, to: { point: { x: x2, y } }, routing: 'straight', ...extra });
  const d = docOf([life('l1', 100), life('l2', 300), head('A', 101), head('B', 301)], [
    msg('m2', 300, 100, 300, { styleKey: 'return' }), msg('m1', 100, 300, 240), msg('m3', 100, 300, 360),
  ]);
  const p = computeFlowStages(d);
  assert.deepEqual(['m1', 'm2', 'm3'].map((id) => st(p, id)), [0, 1, 2]);
  const ends = flowEnds(d, d.edges.m1);
  assert.deepEqual([ends.from, ends.to, ends.row], ['A', 'B', true]);
});

test('numbered labels set the order', () => {
  const d = docOf([node('A', 0, 0), node('B', 200, 0), node('C', 400, 0)],
    [edge('x', 'A', 'B', { label: '3. Store' }), edge('y', 'B', 'C', { label: '1) Ask' }), edge('z', 'C', 'A', { label: 'Step 2 reply' })]);
  const p = computeFlowStages(d);
  assert.deepEqual([st(p, 'y'), st(p, 'z'), st(p, 'x')], [0, 1, 2]);
  assert.equal(edgeStepNumber({ label: '④ done' }), 4);
  assert.equal(edgeStepNumber({ label: 'HTTPS 443' }), null);
});

test('a sequence diagram plays message by message, replies in place', () => {
  const life = (id, x) => node(id, x, 60, { kind: 'lifeline', w: 2, h: 400 });
  const d = docOf([life('L0', 0), life('L1', 200), life('L2', 400)], [
    edge('m1', 'L0', 'L1', { styleKey: 'message', meta: { seq: 1 } }),
    edge('m2', 'L1', 'L2', { styleKey: 'message', meta: { seq: 2 } }),
    edge('m3', 'L2', 'L1', { styleKey: 'return', meta: { seq: 3 } }),
    edge('m4', 'L1', 'L0', { styleKey: 'return', meta: { seq: 4 } }),
  ]);
  const p = computeFlowStages(d);
  assert.deepEqual(['m1', 'm2', 'm3', 'm4'].map((id) => st(p, id)), [0, 1, 2, 3]);
});

test('a pinned stage wins', () => {
  const d = docOf([node('A', 0, 0), node('B', 200, 0), node('C', 400, 0)],
    [edge('ab', 'A', 'B', { style: { flowStage: 5 } }), edge('bc', 'B', 'C')]);
  const p = computeFlowStages(d);
  assert.equal(st(p, 'ab'), 5);
  assert.equal(p.maxStage, 5);
});

test('no two comets are in the air at once, however long the story', () => {
  for (const n of [1, 4, 12, 40]) {
    const plan = { maxStage: n, cycleSec: (n + 1) * FLOW_STEP_SEC + 1.6 };
    assert.ok(FLOW_TRAVEL_SEC < FLOW_STEP_SEC);
    const css = flowSeqCss(plan);
    // the head's flight ends at travel / cycle of the loop, for every length
    const m = new RegExp(`@keyframes dg-fs${n}-head\\{0%\\{[^}]*\\}[0-9.]+%\\{[^}]*\\}([0-9.]+)%`).exec(css);
    assert.ok(m, css.slice(0, 200));
    const landsAt = (Number(m[1]) / 100) * plan.cycleSec;
    assert.ok(Math.abs(landsAt - FLOW_TRAVEL_SEC) < 0.02, `lands at ${landsAt}s for ${n} steps`);
    assert.match(css, new RegExp(`dg-fs${n}-wire-${n}\\{`));
    assert.equal(flowSeqAnim(plan, 'head', 3).animationDelay, `${(3 * FLOW_STEP_SEC).toFixed(2)}s`);
    assert.equal(flowSeqAnim(plan, 'wire', 3).animationDelay, '0s');
  }
});
