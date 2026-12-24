/** Conditional formatting: operators, types, and non-destructive application. */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evalRule, newRule, readRules, planNode, planDocument, applyPlan, applyRules,
  describeRule, RULE_OPS, isUnary, APPLIED_META,
} from '../src/data/rules.ts';

/** a fresh node every time — tests below mutate the props in place */
const node = (props, extra = {}) => ({
  id: 'n1', kind: 'process', x: 0, y: 0, w: 10, h: 10,
  meta: { data: { props: structuredClone(props) } }, ...extra,
});

const P = {
  owner: { type: 'string', value: 'Operations' },
  cost: { type: 'number', value: 1200 },
  live: { type: 'boolean', value: true },
  off: { type: 'boolean', value: false },
  due: { type: 'date', value: '2026-05-01' },
  link: { type: 'url', value: 'https://example.test/a' },
  blank: { type: 'string', value: '' },
};

const rule = (patch) => ({ ...newRule('owner'), ...patch });
const hit = (patch) => evalRule(rule(patch), node(P));

test('every operator is exercised on its natural type', () => {
  // strings (case-insensitive)
  assert.equal(hit({ prop: 'owner', op: 'eq', value: 'operations' }), true);
  assert.equal(hit({ prop: 'owner', op: 'eq', value: 'Finance' }), false);
  assert.equal(hit({ prop: 'owner', op: 'ne', value: 'Finance' }), true);
  assert.equal(hit({ prop: 'owner', op: 'contains', value: 'era' }), true);
  assert.equal(hit({ prop: 'owner', op: 'contains', value: '' }), false);
  assert.equal(hit({ prop: 'owner', op: 'startsWith', value: 'Oper' }), true);
  assert.equal(hit({ prop: 'owner', op: 'endsWith', value: 'ions' }), true);
  assert.equal(hit({ prop: 'link', op: 'contains', value: 'example' }), true);

  // numbers
  assert.equal(hit({ prop: 'cost', op: 'gt', value: '1000' }), true);
  assert.equal(hit({ prop: 'cost', op: 'gt', value: '5000' }), false);
  assert.equal(hit({ prop: 'cost', op: 'gte', value: '1200' }), true);
  assert.equal(hit({ prop: 'cost', op: 'lt', value: '1200' }), false);
  assert.equal(hit({ prop: 'cost', op: 'lte', value: '1200' }), true);
  assert.equal(hit({ prop: 'cost', op: 'eq', value: '1200' }), true);
  assert.equal(hit({ prop: 'cost', op: 'ne', value: '7' }), true);

  // booleans
  assert.equal(hit({ prop: 'live', op: 'isTrue' }), true);
  assert.equal(hit({ prop: 'live', op: 'isFalse' }), false);
  assert.equal(hit({ prop: 'off', op: 'isFalse' }), true);
  assert.equal(hit({ prop: 'live', op: 'eq', value: 'true' }), true);
  assert.equal(hit({ prop: 'live', op: 'ne', value: 'true' }), false);

  // dates
  assert.equal(hit({ prop: 'due', op: 'before', value: '2026-06-01' }), true);
  assert.equal(hit({ prop: 'due', op: 'after', value: '2026-06-01' }), false);
  assert.equal(hit({ prop: 'due', op: 'after', value: '2026-01-01' }), true);
  assert.equal(hit({ prop: 'due', op: 'eq', value: '2026-05-01' }), true);

  // presence
  assert.equal(hit({ prop: 'blank', op: 'empty' }), true);
  assert.equal(hit({ prop: 'blank', op: 'notEmpty' }), false);
  assert.equal(hit({ prop: 'owner', op: 'notEmpty' }), true);
  assert.equal(hit({ prop: 'missing', op: 'empty' }), true);
  assert.equal(hit({ prop: 'missing', op: 'eq', value: 'x' }), false, 'a missing property never matches a comparison');

  // every declared operator is reachable and unary flags are honest
  assert.equal(RULE_OPS.length, 15);
  assert.equal(isUnary('empty'), true);
  assert.equal(isUnary('eq'), false);
});

test('a rule is inert when disabled, filtered by kind, or has no property', () => {
  assert.equal(evalRule(rule({ prop: 'owner', op: 'notEmpty', enabled: false }), node(P)), false);
  assert.equal(evalRule(rule({ prop: 'owner', op: 'notEmpty', kind: 'decision' }), node(P)), false);
  assert.equal(evalRule(rule({ prop: 'owner', op: 'notEmpty', kind: 'process' }), node(P)), true);
  assert.equal(evalRule(rule({ prop: '', op: 'notEmpty' }), node(P)), false);
  assert.equal(evalRule(rule({ prop: 'owner', op: 'notEmpty' }), { kind: 'process', meta: undefined }), false);
});

test('later rules win, and the result is recorded so it can be lifted', () => {
  const rules = [
    rule({ id: 'r1', prop: 'cost', op: 'gt', value: '1000', style: { fill: '#fee', stroke: '#900' } }),
    rule({ id: 'r2', prop: 'live', op: 'isTrue', style: { fill: '#efe' } }),
  ];
  const n = node(P, { style: { strokeWidth: 3 } });
  const plan = planNode(n, rules);
  assert.deepEqual(plan.matched, ['r1', 'r2']);
  assert.equal(plan.style.fill, '#efe', 'the later rule wins on fill');
  assert.equal(plan.style.stroke, '#900');
  assert.equal(plan.style.strokeWidth, 3, 'unrelated manual style survives');
  assert.deepEqual(plan.applied, { fill: '#efe', stroke: '#900' });
});

test('lifting: rules stop matching, their styling goes away', () => {
  const rules = [rule({ prop: 'cost', op: 'gt', value: '1000', style: { fill: '#fee' } })];
  const doc = { nodes: { n1: node(P, { style: { strokeWidth: 2 } }) } };
  assert.equal(applyPlan(doc, planDocument(doc, rules)), 1);
  assert.equal(doc.nodes.n1.style.fill, '#fee');
  assert.deepEqual(doc.nodes.n1.meta[APPLIED_META], { fill: '#fee' });

  // the data changes so the rule no longer matches → the fill is lifted, the
  // user's own stroke width stays
  doc.nodes.n1.meta.data.props.cost = { type: 'number', value: 10 };
  applyPlan(doc, planDocument(doc, rules));
  assert.equal(doc.nodes.n1.style.fill, undefined);
  assert.equal(doc.nodes.n1.style.strokeWidth, 2);
  assert.equal(doc.nodes.n1.meta[APPLIED_META], undefined);
});

test('a manual override after the rule ran is never clobbered', () => {
  const rules = [rule({ prop: 'cost', op: 'gt', value: '1000', style: { fill: '#fee' } })];
  const doc = { nodes: { n1: node(P) } };
  applyPlan(doc, planDocument(doc, rules));
  assert.equal(doc.nodes.n1.style.fill, '#fee');

  // the user picks their own fill …
  doc.nodes.n1.style = { ...doc.nodes.n1.style, fill: '#123456' };
  // … and the rule stops matching: the manual value is kept, not reverted
  doc.nodes.n1.meta.data.props.cost = { type: 'number', value: 1 };
  applyPlan(doc, planDocument(doc, rules));
  assert.equal(doc.nodes.n1.style.fill, '#123456');

  // while the rule still matches, re-running is idempotent
  const doc2 = { nodes: { n1: node(P) } };
  applyPlan(doc2, planDocument(doc2, rules));
  const once = JSON.stringify(doc2.nodes.n1);
  assert.equal(applyPlan(doc2, planDocument(doc2, rules)), 0, 're-applying changes nothing');
  assert.equal(JSON.stringify(doc2.nodes.n1), once);
});

test('applyRules reads the rules off the document', () => {
  const doc = {
    nodes: { n1: node(P) },
    meta: { formatRules: [rule({ prop: 'owner', op: 'eq', value: 'Operations', style: { fill: '#abc' } })] },
  };
  assert.equal(applyRules(doc), 1);
  assert.equal(doc.nodes.n1.style.fill, '#abc');
  assert.equal(readRules(doc).length, 1);
  assert.deepEqual(readRules({ meta: { formatRules: 'junk' } }), []);
  assert.equal(readRules({ meta: { formatRules: [{ prop: 'a', op: 'weird' }] } })[0].op, 'eq');
  assert.match(describeRule(rule({ prop: 'cost', op: 'gt', value: '5', style: { fill: '#eee' } })), /cost > “5” → fill #eee/);
  assert.match(describeRule(rule({ prop: 'cost', op: 'empty' })), /cost is empty/);
});
