import assert from 'node:assert/strict';
import test from 'node:test';
import { parseOutline, outlineOps, layoutOutline } from '../src/ai/outline.ts';
import { validatePlan, applyPlan } from '../src/ai/ops.ts';
import { tidyDoc } from '../src/ai/fixtures.ts';

const byText = (g, t) => g.nodes.find((n) => n.text.toLowerCase() === t.toLowerCase());
const edgeBetween = (g, a, b) => g.edges.find((e) => e.from === byText(g, a)?.id && e.to === byText(g, b)?.id);

const ONBOARDING = `# Device onboarding
1. Receive activation request
2. Validate the certificate
3. Is the certificate valid?
   - Yes: Provision credentials
   - No: Quarantine the device
4. Write to the device registry
5. Release to production`;

test('a numbered outline with an indented decision becomes a real branching flow', () => {
  const g = parseOutline(ONBOARDING);
  assert.equal(g.mode, 'outline');
  assert.equal(g.title, 'Device onboarding');

  const decision = byText(g, 'Is the certificate valid?');
  assert.equal(decision.kind, 'decision');

  const yes = edgeBetween(g, 'Is the certificate valid?', 'Provision credentials');
  const no = edgeBetween(g, 'Is the certificate valid?', 'Quarantine the device');
  assert.equal(yes.label, 'Yes');
  assert.equal(yes.styleKey, 'pass');
  assert.equal(no.label, 'No');
  assert.equal(no.styleKey, 'fail');

  // the branch marker is stripped from the label, and the flow continues from
  // the surviving branch only
  assert.ok(byText(g, 'Provision credentials'));
  assert.ok(edgeBetween(g, 'Provision credentials', 'Write to the device registry'));
  assert.equal(edgeBetween(g, 'Quarantine the device', 'Write to the device registry'), undefined);

  // terminators
  assert.equal(byText(g, 'Start').kind, 'start');
  assert.equal(byText(g, 'End').kind, 'end');
  assert.ok(edgeBetween(g, 'Start', 'Receive activation request'));
});

test('shape kinds are inferred from the wording', () => {
  const g = parseOutline(ONBOARDING);
  assert.equal(byText(g, 'Validate the certificate').kind, 'gate');
  assert.equal(byText(g, 'Write to the device registry').kind, 'store');
  assert.equal(byText(g, 'Quarantine the device').kind, 'stop');
});

test('arrow prose is read as relations, with labels from --label--> and : label', () => {
  const g = parseOutline([
    'Order received -> Check stock --in stock--> Pack order -> Ship',
    'Check stock --out of stock--> Backorder',
    'Ship -> Notify customer : email',
  ].join('\n'));
  assert.equal(g.mode, 'arrows');
  assert.equal(edgeBetween(g, 'Check stock', 'Pack order').label, 'in stock');
  assert.equal(edgeBetween(g, 'Check stock', 'Backorder').label, 'out of stock');
  assert.equal(edgeBetween(g, 'Ship', 'Notify customer').label, 'email');
  // a node named twice is reused, not duplicated
  assert.equal(g.nodes.filter((n) => n.text === 'Check stock').length, 1);
});

test('an inline conditional expands into a decision with both branches', () => {
  const g = parseOutline('If the checksum fails then quarantine the unit else release it');
  const d = g.nodes.find((n) => n.kind === 'decision');
  assert.ok(d, 'a decision was created');
  const outs = g.edges.filter((e) => e.from === d.id);
  assert.deepEqual(outs.map((e) => e.label).sort(), ['No', 'Yes']);
  assert.ok(outs.some((e) => byText(g, 'Quarantine the unit')?.id === e.to));
  assert.ok(outs.some((e) => byText(g, 'Release it')?.id === e.to));
});

test('a decision with only one branch in the text gets the missing one added', () => {
  const g = parseOutline(['1. Check the signature', '2. Is it valid?', '   - Yes: Continue on'].join('\n'));
  const d = g.nodes.find((n) => n.kind === 'decision');
  const outs = g.edges.filter((e) => e.from === d.id);
  assert.equal(outs.length, 2);
  assert.deepEqual(outs.map((e) => e.label).sort(), ['No', 'Yes']);
  assert.ok(g.notes.some((n) => /only had one branch/.test(n)));
});

test('a code snippet becomes a flow with the conditional as a decision', () => {
  const g = parseOutline([
    'function handle(req) {',
    '  validate(req)',
    '  if (req.valid) {',
    '    save(req)',
    '    return ok',
    '  } else {',
    '    return error',
    '  }',
    '}',
  ].join('\n'));
  assert.equal(g.mode, 'code');
  const d = g.nodes.find((n) => n.kind === 'decision');
  assert.equal(d.text, 'req.valid?');
  const outs = g.edges.filter((e) => e.from === d.id);
  assert.deepEqual(outs.map((e) => e.label).sort(), ['No', 'Yes']);
  assert.equal(g.nodes.find((n) => n.text === 'handle()').kind, 'start');
  assert.equal(g.nodes.filter((n) => n.kind === 'end').length, 2);
});

test('meeting-note prose becomes one step per line', () => {
  const g = parseOutline(['Collect the samples', 'Run the assay', 'Report the results'].join('\n'));
  assert.equal(g.mode, 'prose');
  assert.ok(edgeBetween(g, 'Collect the samples', 'Run the assay'));
  assert.ok(edgeBetween(g, 'Run the assay', 'Report the results'));
});

test('a prose paragraph is one step per sentence, with "If X, Y. Otherwise Z." as a decision', () => {
  const g = parseOutline('The customer submits an order. The system checks stock. If the item is in stock, payment is '
    + 'charged and the warehouse ships the order. Otherwise the order is back-ordered and the customer is notified. '
    + 'Finally the order is closed.');
  assert.equal(g.mode, 'prose');
  assert.ok(edgeBetween(g, 'The customer submits an order', 'The system checks stock'));
  const d = byText(g, 'The item is in stock?');
  assert.equal(d?.kind, 'decision');
  assert.ok(edgeBetween(g, 'The system checks stock', 'The item is in stock?'));
  assert.equal(edgeBetween(g, 'The item is in stock?', 'Payment is charged and the warehouse ships the order')?.label, 'Yes');
  assert.equal(edgeBetween(g, 'The item is in stock?', 'The order is back-ordered and the customer is notified')?.label, 'No');
  // both branches join the next sentence, whose sequence word is dropped
  assert.ok(edgeBetween(g, 'Payment is charged and the warehouse ships the order', 'The order is closed'));
  assert.ok(edgeBetween(g, 'The order is back-ordered and the customer is notified', 'The order is closed'));
  assert.equal(edgeBetween(g, 'Payment is charged and the warehouse ships the order', 'The order is back-ordered and the customer is notified'), undefined);
});

test('a one-sentence line and an abbreviation stay whole', () => {
  const g = parseOutline('Ask Dr. Smith for approval\nShip it');
  assert.ok(byText(g, 'Ask Dr. Smith for approval'));
  assert.ok(edgeBetween(g, 'Ask Dr. Smith for approval', 'Ship it'));
});

test('empty or junk input degrades to an empty graph, never a throw', () => {
  for (const input of ['', '   \n\n  ', undefined]) {
    const g = parseOutline(input);
    assert.equal(g.mode, 'empty');
    assert.equal(g.nodes.length, 0);
    assert.equal(outlineOps(input ?? '').ops.length, 0);
  }
});

test('layout ranks the flow downward and never overlaps within a row', () => {
  const g = parseOutline(ONBOARDING);
  layoutOutline(g);
  const start = byText(g, 'Start');
  const end = byText(g, 'End');
  assert.ok(end.y > start.y, 'the flow reads downward');
  const rows = new Map();
  for (const n of g.nodes) {
    const list = rows.get(n.row) ?? [];
    list.push(n);
    rows.set(n.row, list);
  }
  for (const list of rows.values()) {
    list.sort((a, b) => a.x - b.x);
    for (let i = 1; i < list.length; i++) {
      assert.ok(list[i].x >= list[i - 1].x + list[i - 1].w, 'row members do not overlap');
    }
  }
  // the two branch targets sit side by side
  assert.equal(byText(g, 'Provision credentials').row, byText(g, 'Quarantine the device').row);
});

test('outline ops validate against the schema and apply to a real document', () => {
  const doc = tidyDoc();
  const { graph, ops } = outlineOps(ONBOARDING, { offsetY: 600 });
  const check = validatePlan(doc, ops);
  assert.equal(check.ok, true, JSON.stringify(check.errors ?? []));
  const { doc: after, result } = applyPlan(doc, check.ops);
  assert.equal(result.addedNodes.length, graph.nodes.length);
  assert.equal(result.addedEdges.length, graph.edges.length);
  // every produced edge points at real nodes
  for (const e of Object.values(after.edges)) {
    assert.ok(after.nodes[e.from.node] || e.from.point, 'edge source exists');
    assert.ok(after.nodes[e.to.node] || e.to.point, 'edge target exists');
  }
  // the new block is offset clear of the existing diagram
  assert.ok(Math.min(...result.addedNodes.map((id) => after.nodes[id].y)) >= 600);
});
