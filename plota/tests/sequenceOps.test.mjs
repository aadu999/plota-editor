/**
 * SEQ-FIX: a sequence diagram that arrives through the copilot's ops keeps
 * its rows.
 *
 * Reported 2026-10-22: "the sequence graph produced by the MCP was just in a
 * single line rather than being in multiple positions". A sequence message's
 * row lives in its waypoints (`io/mermaid.ts`) or in its two pinned points
 * (`dsl/build.ts`). `docToOps` — the path of the copilot's `import_mermaid` and
 * `diagram_from_text` ops and of the MCP's builders — dropped the first and
 * skipped the second outright, the validator dropped the caption-less
 * lifelines, and `planLayout` (the `auto_layout` fallback) ranked the actors
 * as a graph, away from their lifelines.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { applyPlanTo, validatePlan } from '../src/ai/ops.ts';
import { builderPlan, docToOps } from '../src/ai/builders.ts';
import { planLayout } from '../src/ai/suggest.ts';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { emptyDoc } from '../src/engine/store.ts';

const SEQ = `sequenceDiagram
  participant U as User
  participant W as Web
  participant A as API
  U->>W: open page
  W->>A: GET /items
  A-->>W: items
  W-->>U: render`;

/** Each message between two lifelines, with the row its waypoints put it on. */
function rows(doc) {
  const life = new Set(Object.values(doc.nodes).filter((n) => n.kind === 'lifeline').map((n) => n.id));
  return Object.values(doc.edges)
    .filter((e) => life.has(e.from.node) && life.has(e.to.node))
    .map((e) => ({ e, y: e.waypoints?.[0]?.y, level: e.waypoints?.length >= 2 && e.waypoints[0].y === e.waypoints.at(-1).y }));
}

function assertRows(doc, n) {
  const r = rows(doc);
  assert.equal(r.length, n, 'every message is drawn between two lifelines');
  assert.ok(r.every((m) => m.level), 'every message keeps its two-point row');
  const ys = r.map((m) => m.y);
  assert.equal(new Set(ys).size, n, `every message on its own row: ${ys.join(', ')}`);
  assert.deepEqual(ys, [...ys].sort((a, b) => a - b), 'rows increase in message order');
}

test('the import_mermaid op keeps a sequence\'s rows', () => {
  const doc = emptyDoc();
  const v = validatePlan(doc, [{ op: 'import_mermaid', args: { text: SEQ } }]);
  assert.ok(v.ok);
  applyPlanTo(doc, v.ops);
  assertRows(doc, 4);
});

test('docToOps carries a Mermaid sequence message\'s faces and waypoints', () => {
  const parsed = mermaidToDoc(SEQ);
  assert.ok(parsed.ok);
  const connects = docToOps(emptyDoc(), parsed.doc).filter((o) => o.op === 'connect');
  assert.equal(connects.length, 4);
  assert.ok(connects.every((o) => o.args.waypoints?.length === 2 && o.args.fromPort && o.args.toPort));
});

test('a DSL-built sequence\'s pinned messages become lifeline-to-lifeline connectors, and survive validation', () => {
  const plan = builderPlan(emptyDoc(), 'Client sends login to Auth\nAuth queries DB\nDB returns user to Auth\nAuth replies token to Client', 'sequence');
  assert.ok(plan);
  const connects = plan.ops.filter((o) => o.op === 'connect');
  assert.equal(connects.length, 4, 'no message is dropped');
  // as a loose plan an agent would send back (validate_op_plan / apply_op_plan)
  const doc = emptyDoc();
  const v = validatePlan(doc, JSON.parse(JSON.stringify(plan.ops)));
  assert.ok(v.ok);
  assert.equal(v.ops.filter((o) => o.op === 'add_node' && o.args.kind === 'lifeline').length, 3, 'the lifelines are not taken for a cut-off reply');
  applyPlanTo(doc, v.ops);
  assertRows(doc, 4);
});

test('planLayout declines a sequence diagram rather than re-stack its actors', () => {
  const parsed = mermaidToDoc(SEQ);
  assert.equal(planLayout(parsed.doc), null);
});

test('a flowchart\'s connectors go through docToOps as before: no faces, no waypoints', () => {
  const parsed = mermaidToDoc('flowchart LR\n A --> B\n B --> C');
  const connects = docToOps(emptyDoc(), parsed.doc).filter((o) => o.op === 'connect');
  assert.equal(connects.length, 2);
  assert.ok(connects.every((o) => !o.args.waypoints && !o.args.fromPort && !o.args.toPort));
});
