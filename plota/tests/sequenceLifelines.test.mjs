// SEQ-LIFELINES: a DSL sequence (diagram_from_text's sequence reading) whose
// parties differ in height — "User" drawn as a person 120 px tall, "API" a
// 58 px box — started every lifeline under the tallest head, 72 px below
// the boxes (review D15 "lifeline detached" ×2). Heads keep their top row
// and each lifeline starts just under its own head (and a person's caption).
import test from 'node:test';
import assert from 'node:assert/strict';
import { builderPlan } from '../src/ai/builders.ts';
import { applyPlan } from '../src/ai/ops.ts';
import { emptyDoc } from '../src/engine/store.ts';
import { reviewSummary } from '../src/layout/reviewSummary.ts';
import { buildDoc, parse } from '../src/dsl/index.ts';

const gaps = (doc) => Object.values(doc.nodes).filter((n) => n.kind === 'lifeline').map((l) => {
  const head = Object.values(doc.nodes).find((n) => n.kind !== 'lifeline' && Math.abs(n.x + n.w / 2 - (l.x + l.w / 2)) < 3 && n.y < l.y);
  const bottom = head.y + head.h + (head.kind === "person" ? 20 : 0);
  return { head: head.text, gap: l.y - bottom };
});

test('diagram_from_text sequence prose: every lifeline touches its head', () => {
  const d = emptyDoc({ title: 'S' });
  const plan = builderPlan(d, 'the user logs in to the API, the API queries the DB, the DB returns the row, the API returns a token', 'sequence');
  assert.ok(plan);
  const r = applyPlan(d, plan.ops);
  const doc = r.doc ?? d;
  for (const g of gaps(doc)) assert.ok(g.gap >= 0 && g.gap <= 12, `${g.head}: ${g.gap} px`);
  assert.ok(!reviewSummary(doc).top.some((t) => t.key === 'D15_lifeline_detached'));
});

test('a DSL sequence with heads of different heights: one top row, lifelines attached', () => {
  const { doc } = buildDoc(parse(`mode: sequence

user "User" [shape: user]
api "API"
db "Database cluster with a long name"

user > api: login
api > db: query
db > api: rows [style: return]
`));
  const heads = Object.values(doc.nodes).filter((n) => n.kind !== 'lifeline' && !n.meta?.dslLifelineOf && n.text);
  const tops = new Set(heads.filter((n) => ['User', 'API', 'Database cluster with a long name'].includes(n.text)).map((n) => Math.round(n.y)));
  assert.equal(tops.size, 1, `heads share a top row: ${[...tops]}`);
  for (const g of gaps(doc)) assert.ok(g.gap >= 0 && g.gap <= 12, `${g.head}: ${g.gap} px`);
  // messages still below every lifeline's start
  const top = Math.max(...Object.values(doc.nodes).filter((n) => n.kind === 'lifeline').map((l) => l.y));
  for (const e of Object.values(doc.edges)) {
    const y = e.from.point?.y ?? e.waypoints?.[0]?.y;
    assert.ok(y > top + 20, `message at ${y} under the lifelines' start ${top}`);
  }
});
