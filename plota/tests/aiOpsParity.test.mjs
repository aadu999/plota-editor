/**
 * The copilot ↔ MCP parity ops added in ops.ts: `diagram_from_text`,
 * `build_erd`, `build_table`, `set_table_cell`, `set_node_data`,
 * `apply_format_rules`, `import_mermaid`, `apply_critique_fix`.
 *
 * Each is a thin, validated entry point onto logic that already exists
 * elsewhere in the app (builders.ts, stencils/erd.ts, stencils/table.ts,
 * data/props.ts, data/rules.ts, io/mermaid.ts, critique.ts) — these tests
 * assert the wiring, not the underlying algorithms (which have their own
 * test files already).
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { validatePlan, applyPlanTo, OP_NAMES } from '../src/ai/ops.ts';
import { messyDoc, tidyDoc } from '../src/ai/fixtures.ts';

const NEW_OPS = [
  'diagram_from_text', 'build_erd', 'build_table', 'set_table_cell',
  'set_node_data', 'apply_format_rules', 'import_mermaid', 'apply_critique_fix',
];

test('the new ops are in the vocabulary a model/WebMCP plan may use', () => {
  for (const name of NEW_OPS) assert.ok(OP_NAMES.includes(name), `${name} missing from OP_NAMES`);
});

// ───────────────────────────────────────────── diagram_from_text
test('diagram_from_text builds a cloud diagram with real icon tiles, no model needed', () => {
  const doc = tidyDoc();
  const v = validatePlan(doc, [{ op: 'diagram_from_text', args: { text: 'AWS serverless web app with S3 and Lambda' } }]);
  assert.equal(v.ok, true, JSON.stringify(v.errors));
  const res = applyPlanTo(doc, v.ops);
  assert.ok(res.addedNodes.length >= 2, 'drew more than one shape');
  const hasIcon = res.addedNodes.some((id) => doc.nodes[id]?.image?.src);
  assert.ok(hasIcon, 'at least one added shape carries a real icon');
});

test('diagram_from_text can force a family instead of classifying the sentence', () => {
  const doc = tidyDoc();
  const v = validatePlan(doc, [{ op: 'diagram_from_text', args: { text: 'Orders and Customers', mode: 'erd' } }]);
  assert.equal(v.ok, true, JSON.stringify(v.errors));
  assert.equal(v.ops[0].args.mode, 'erd');
});

test('diagram_from_text rejects empty text and an unknown mode is a warning, not a failure', () => {
  const doc = tidyDoc();
  const empty = validatePlan(doc, [{ op: 'diagram_from_text', args: { text: '  ' } }]);
  assert.equal(empty.ok, false);
  const badMode = validatePlan(doc, [{ op: 'diagram_from_text', args: { text: 'checkout flow', mode: 'nonsense' } }]);
  assert.equal(badMode.ok, true);
  assert.equal(badMode.ops[0].args.mode, undefined);
  assert.match(badMode.warnings.map((w) => w.message).join(' '), /unknown mode/);
});

// ───────────────────────────────────────────── build_erd
test('build_erd draws entities with attribute bodies and a crow\'s-foot relationship', () => {
  const doc = tidyDoc();
  const v = validatePlan(doc, [{
    op: 'build_erd',
    args: {
      entities: [
        { id: 'cust', name: 'Customer', attributes: ['PK id: uuid', 'name: text'] },
        { id: 'ord', name: 'Order', attributes: ['PK id: uuid', 'FK customer_id: uuid'] },
      ],
      relationships: [{ from: 'cust', to: 'ord', cardinality: '1-n' }],
    },
  }]);
  assert.equal(v.ok, true, JSON.stringify(v.errors));
  const res = applyPlanTo(doc, v.ops);
  assert.equal(res.addedNodes.length, 2);
  const [custId, ordId] = res.addedNodes;
  const cust = doc.nodes[custId];
  assert.equal(cust.kind, 'erdEntity');
  assert.equal(cust.text, 'Customer');
  assert.match(cust.body, /PK id: uuid/);
  assert.equal(cust.style?.bodyColor, 'none', 'the stencil draws the attribute rows itself');
  assert.equal(res.addedEdges.length, 1);
  const edge = doc.edges[res.addedEdges[0]];
  assert.equal(edge.style?.start, 'crowOne');
  assert.equal(edge.style?.end, 'crowMany');
});

test('build_erd drops relationships naming an entity it was not given, keeps the rest', () => {
  const doc = tidyDoc();
  const v = validatePlan(doc, [{
    op: 'build_erd',
    args: {
      entities: [{ name: 'Customer' }],
      relationships: [{ from: 'Customer', to: 'Ghost', cardinality: '1-n' }],
    },
  }]);
  assert.equal(v.ok, true);
  assert.equal(v.ops[0].args.relationships, undefined);
  assert.match(v.warnings.map((w) => w.message).join(' '), /must name an entity declared/);
});

test('build_erd with no entities is dropped', () => {
  const doc = tidyDoc();
  const v = validatePlan(doc, [{ op: 'build_erd', args: { entities: [] } }]);
  assert.equal(v.ok, false);
});

// ───────────────────────────────────────────── build_table / set_table_cell
test('build_table creates a table node and set_table_cell edits one cell', () => {
  const doc = tidyDoc();
  const v = validatePlan(doc, [
    { op: 'build_table', args: { id: 't1', rows: [['Name', 'Qty'], ['Widget', '3']] } },
  ]);
  assert.equal(v.ok, true, JSON.stringify(v.errors));
  const res = applyPlanTo(doc, v.ops);
  assert.equal(res.addedNodes.length, 1);
  const tableId = res.addedNodes[0];
  assert.equal(doc.nodes[tableId].kind, 'table');
  assert.equal(doc.nodes[tableId].meta.table.cells[1][0], 'Widget');

  const v2 = validatePlan(doc, [{ op: 'set_table_cell', args: { id: tableId, row: 1, col: 1, value: '9' } }]);
  assert.equal(v2.ok, true, JSON.stringify(v2.errors));
  applyPlanTo(doc, v2.ops);
  assert.equal(doc.nodes[tableId].meta.table.cells[1][1], '9');
});

test('set_table_cell on a non-table node is refused without throwing', () => {
  const doc = tidyDoc();
  const v = validatePlan(doc, [{ op: 'set_table_cell', args: { id: 'a', row: 0, col: 0, value: 'x' } }]);
  assert.equal(v.ok, true);
  const res = applyPlanTo(doc, v.ops);
  assert.deepEqual(res.changedNodes, []);
  assert.match(res.log.join(' '), /not a table/);
});

// ───────────────────────────────────────────── set_node_data / apply_format_rules
test('set_node_data sets typed facts and a badge, apply_format_rules colours by them', () => {
  const doc = tidyDoc();
  const v1 = validatePlan(doc, [{ op: 'set_node_data', args: { id: 'b', data: { Owner: 'Ops', Cost: 42 }, badge: 'Owner' } }]);
  assert.equal(v1.ok, true, JSON.stringify(v1.errors));
  applyPlanTo(doc, v1.ops);
  assert.equal(doc.nodes.b.meta.data.props.Owner.value, 'Ops');
  assert.equal(doc.nodes.b.meta.data.props.Cost.value, 42);
  assert.equal(doc.nodes.b.badge, 'Ops'.slice(0, 6));

  const v2 = validatePlan(doc, [{
    op: 'apply_format_rules',
    args: { rules: [{ prop: 'Owner', op: 'eq', value: 'Ops', style: { fill: '#FEF3C7' } }] },
  }]);
  assert.equal(v2.ok, true, JSON.stringify(v2.errors));
  const res = applyPlanTo(doc, v2.ops);
  assert.equal(doc.nodes.b.style?.fill, '#FEF3C7');
  assert.match(res.log.join(' '), /1 shape\(s\) changed/);
  assert.ok(Array.isArray(doc.meta.formatRules) && doc.meta.formatRules.length === 1);
});

test('set_node_data can clear a property and turn the badge off', () => {
  const doc = tidyDoc();
  applyPlanTo(doc, [{ op: 'set_node_data', args: { id: 'b', data: { Owner: 'Ops' }, badge: 'Owner' } }]);
  assert.equal(doc.nodes.b.badge, 'Ops');
  const v = validatePlan(doc, [{ op: 'set_node_data', args: { id: 'b', clear: ['Owner'], badge: null } }]);
  assert.equal(v.ok, true, JSON.stringify(v.errors));
  applyPlanTo(doc, v.ops);
  assert.equal(doc.nodes.b.meta?.data, undefined);
  assert.equal(doc.nodes.b.badge, undefined);
});

test('set_node_data on an unknown id is rejected by validation', () => {
  const doc = tidyDoc();
  const v = validatePlan(doc, [{ op: 'set_node_data', args: { id: 'nope', data: { X: 1 } } }]);
  assert.equal(v.ok, false);
});

test('apply_format_rules with no "rules" re-applies whatever the document already has stored', () => {
  const doc = tidyDoc();
  applyPlanTo(doc, [
    { op: 'set_node_data', args: { id: 'b', data: { Owner: 'Ops' } } },
    { op: 'apply_format_rules', args: { rules: [{ prop: 'Owner', op: 'eq', value: 'Ops', style: { fill: '#AAA' } }] } },
  ]);
  doc.nodes.b.style = undefined; // simulate a manual clear
  const v = validatePlan(doc, [{ op: 'apply_format_rules', args: {} }]);
  assert.equal(v.ok, true);
  applyPlanTo(doc, v.ops);
  assert.equal(doc.nodes.b.style?.fill, '#AAA');
});

// ───────────────────────────────────────────── import_mermaid
test('import_mermaid merges a parsed flowchart into the current document', () => {
  const doc = tidyDoc();
  const before = Object.keys(doc.nodes).length;
  const v = validatePlan(doc, [{ op: 'import_mermaid', args: { text: 'flowchart TD\nX[Start] --> Y[End]' } }]);
  assert.equal(v.ok, true, JSON.stringify(v.errors));
  const res = applyPlanTo(doc, v.ops);
  assert.ok(res.addedNodes.length >= 2);
  assert.equal(Object.keys(doc.nodes).length, before + res.addedNodes.length);
});

test('import_mermaid with no text is dropped', () => {
  const doc = tidyDoc();
  const v = validatePlan(doc, [{ op: 'import_mermaid', args: { text: '' } }]);
  assert.equal(v.ok, false);
});

// ───────────────────────────────────────────── apply_critique_fix
test('apply_critique_fix(rule) applies only that rule\'s mechanical fix', () => {
  const doc = messyDoc();
  const before = doc.nodes.n_validate.text;
  assert.match(before, /\.$/, 'fixture label ends in a period');
  const v = validatePlan(doc, [{ op: 'apply_critique_fix', args: { rule: 'label-punctuation' } }]);
  assert.equal(v.ok, true, JSON.stringify(v.errors));
  const res = applyPlanTo(doc, v.ops);
  assert.ok(res.changedNodes.includes('n_validate'));
  assert.doesNotMatch(doc.nodes.n_validate.text, /\.$/);
});

test('apply_critique_fix with no args defaults to "all" and fixes more than one finding', () => {
  const doc = messyDoc();
  const v = validatePlan(doc, [{ op: 'apply_critique_fix', args: {} }]);
  assert.equal(v.ok, true);
  assert.equal(v.ops[0].args.all, true);
  const res = applyPlanTo(doc, v.ops);
  assert.ok(res.changedNodes.length + res.removedNodes.length > 1);
});

test('apply_critique_fix(rule) that matches nothing is a harmless no-op', () => {
  const doc = tidyDoc();
  const v = validatePlan(doc, [{ op: 'apply_critique_fix', args: { rule: 'no-such-rule' } }]);
  assert.equal(v.ok, true);
  const res = applyPlanTo(doc, v.ops);
  assert.deepEqual(res.changedNodes, []);
});

// ───────────────────────────────────────────── chat intents that are not ops
test('directIntent routes export requests and Mermaid overview splits, nothing else', async () => {
  const { directIntent } = await import('../src/ai/intents.ts');
  assert.deepEqual(directIntent('export as PNG'), { kind: 'export', format: 'png' });
  assert.deepEqual(directIntent('download the drawio file'), { kind: 'export', format: 'drawio' });
  assert.deepEqual(directIntent('Export'), { kind: 'export', format: 'dialog' });
  const src = 'flowchart LR\n  subgraph a [A]\n  x-->y\n  end';
  assert.deepEqual(directIntent(`split into an overview and detail pages\n${src}`), { kind: 'mermaid-views', source: src });
  assert.equal(directIntent(src), null, 'plain Mermaid stays with the planner');
  assert.equal(directIntent('add a box called export queue'), null);
});
