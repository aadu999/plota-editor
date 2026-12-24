/**
 * SEQ-QUALITY: the quality rulers are diagram-type-aware.
 *
 * Reported 2026-10-22: the MCP quality report called a correct sequence
 * diagram defective — every message "through a shape" (a message crosses the
 * lifelines and activations between its two ends by design), every lifeline
 * "outside its frame" (its parent is its actor, not a frame), labels "on a
 * shape" (a fragment is a frame, a lifeline a 2 px rule) and every actor "not
 * connected" (messages attach to the lifeline, never to the actor). The same
 * report is audited here for every diagram type the app draws: a correct
 * example of each reports no false defect, and a deliberately broken one
 * (overlapping shapes, a dangling connector, a connector through an unrelated
 * shape) is still flagged.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import * as C from './mermaidCorpus.mjs';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { evaluateDoc } from '../src/layout/compiler/objective/index.ts';
import { measureRouted } from '../src/layout/routedMetrics.ts';
import { critiqueDoc } from '../src/ai/critique.ts';
import { findIssues } from '../src/ai/suggest.ts';
import { reviewSummary } from '../src/layout/reviewSummary.ts';
import { buildDoc, parse as parseDsl } from '../src/dsl/index.ts';

export const SEQ = `sequenceDiagram
  participant U as User
  participant W as Web
  participant A as API
  participant D as DB
  U->>W: open page
  activate W
  W->>A: GET /items
  A->>D: query
  D-->>A: rows
  Note over A,D: cached 60s
  Note right of D: replica
  alt found
    A-->>W: 200 items
  else missing
    A-->>W: 404
  end
  loop every 5s
    W->>A: poll
  end
  W-->>U: render
  deactivate W`;

const TYPES = {
  sequence: SEQ,
  flowchart: `flowchart LR
  A[Request] --> B{Valid?}
  B -->|yes| C[Save]
  B -->|no| D[Reject]
  C --> E[Reply]
  D --> E`,
  architecture: `architecture-beta
    group api(cloud)[API Layer]
    service gw(server)[Gateway] in api
    service db(database)[Database] in api
    service disk(disk)[Storage] in api
    gw:R --> L:db
    db:B --> T:disk`,
  c4container: `C4Container
  Person(u, "User")
  System_Boundary(b, "Shop") {
    Container(web, "Web", "React")
    Container(api, "API", "Go")
    ContainerDb(db, "DB", "Postgres")
  }
  Rel(u, web, "uses")
  Rel(web, api, "calls")
  Rel(api, db, "reads")`,
  class: C.CLASS_DIAGRAM,
  state: C.STATE_DIAGRAM,
  erd: C.ER_DIAGRAM,
  journey: C.JOURNEY,
  timeline: C.TIMELINE,
  gitGraph: C.GITGRAPH,
  c4context: C.C4CONTEXT,
  requirement: C.REQUIREMENT,
  block: C.BLOCK_BETA,
  mindmap: C.MINDMAP,
};

/** What the MCP quality report (`quality.ts` `qualityOf`) reads as a defect, and the advice it lists. */
function report(d) {
  const ev = evaluateDoc(d);
  const f = ev.penalty.feasibility;
  const l = measureRouted(d, undefined, ev.routes);
  return {
    feasibility: f,
    labels: l.labelNodeHits + l.labelEdgeHits + l.labelLabelHits,
    titles: ev.measures.titles,
    critique: critiqueDoc(d),
    lint: findIssues(d),
  };
}

const parse = (src) => {
  const r = mermaidToDoc(src);
  assert.ok(r.ok, r.error);
  return r.doc;
};

/** Rules that would be false on these correct drawings: they claim a defect the diagram type has by design. */
const FALSE_ADVICE = /not connected|has no connections|travel together|shapes? (is|are) a different size/;

for (const [type, src] of Object.entries(TYPES)) {
  test(`a correct ${type} diagram reports no defect`, () => {
    const r = report(parse(src));
    assert.deepEqual(r.feasibility, { lostEdges: 0, routingFailures: 0, nodeOverlaps: 0, containment: 0, throughShapes: 0 });
    assert.equal(r.labels, 0, 'connector labels on a shape, a line or another label');
    assert.equal(r.titles, 0, 'connectors through a frame title');
    const advice = r.critique.filter((f) => FALSE_ADVICE.test(f.title)).map((f) => f.title);
    if (type !== 'flowchart') assert.deepEqual(advice, [], 'critique');
    assert.deepEqual(r.lint.filter((s) => /orphan|dangling/.test(s.id)).map((s) => s.title), [], 'lint');
  });

  test(`a broken ${type} diagram is still flagged`, () => {
    // overlapping shapes: a second top-level shape moved onto the first
    const d = parse(src);
    const solid = Object.values(d.nodes).filter((n) => !n.hidden && !['group', 'fragment', 'lifeline', 'activation'].includes(n.kind));
    const a = solid.find((n) => solid.some((m) => m !== n && (m.parent ?? '') === (n.parent ?? '')));
    const tops = [a, solid.find((m) => m !== a && (m.parent ?? '') === (a?.parent ?? ''))];
    assert.ok(tops[0] && tops[1], `${type}: two sibling shapes`);
    tops[1].x = tops[0].x + 4; tops[1].y = tops[0].y + 4;
    assert.ok(report(d).feasibility.nodeOverlaps > 0, 'overlap flagged');

    // a dangling connector
    const g = parse(src);
    g.edges.ghost = { id: 'ghost', from: { node: tops[0].id }, to: { node: 'no-such-shape' } };
    const r = report(g);
    assert.ok(r.critique.some((f) => f.rule === 'dangling-edge'), 'critique: dangling');
    assert.ok(r.lint.some((s) => s.id.startsWith('issue:dangling')), 'lint: dangling');

    // a connector through an unrelated shape: a box dropped on a drawn connector's path
    const h = parse(src);
    const ev = evaluateDoc(h);
    const ctr = (n) => ({ x: n.x + n.w / 2, y: n.y + n.h / 2 });
    let mid = null, edge = null;
    for (const x of Object.values(h.edges)) {
      const pts = ev.routes[x.id] ?? [];
      if (x.waypoints?.length) {
        // a sequence message: its waypoints are its row, and the router keeps them
        const i = pts.findIndex((p, k) => k > 0 && Math.hypot(p.x - pts[k - 1].x, p.y - pts[k - 1].y) > 80);
        if (i > 0) { mid = { x: (pts[i].x + pts[i - 1].x) / 2, y: (pts[i].y + pts[i - 1].y) / 2 }; edge = x; break; }
      } else if (x.from.node && x.to.node) {
        // anything else is routed round obstacles live: draw it straight, so the box is in its way
        const a = ctr(h.nodes[x.from.node]), b = ctr(h.nodes[x.to.node]);
        if (Math.hypot(a.x - b.x, a.y - b.y) > 160) { mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; edge = x; x.routing = 'straight'; break; }
      }
    }
    if (!edge) return; // a type with no connector long enough to block (block-beta: none at all)
    h.nodes.blocker = { id: 'blocker', kind: 'process', x: mid.x - 12, y: mid.y - 12, w: 24, h: 24, text: '' };
    h.order.push('blocker');
    const after = report(h);
    assert.ok(after.feasibility.throughShapes > 0, `${type}: connector through an unrelated shape flagged`);
  });
}

test('the review summary of a correct sequence names no through-shape, label or detached-lifeline defect', () => {
  const s = reviewSummary(parse(SEQ));
  const keys = s.top.map((t) => t.key);
  for (const k of ['D9_through_shape', 'label_on_shape', 'D15_lifeline_detached']) assert.ok(!keys.includes(k), `${k} in ${keys}`);
});

test('a DSL-built sequence (point-pinned messages) reports its actors as connected', () => {
  const { doc } = buildDoc(parseDsl(`mode: sequence

user "User"
api "API"
db "DB"

user > api: login
api > db: query
db > api: row [style: return]
api > user: token [style: return]
`));
  const r = report(doc);
  assert.deepEqual(r.critique.filter((f) => f.rule === 'orphan').map((f) => f.title), []);
  assert.deepEqual(r.lint.filter((s) => s.id.startsWith('issue:orphan')).map((s) => s.title), []);
  assert.equal(r.feasibility.throughShapes, 0);
});
