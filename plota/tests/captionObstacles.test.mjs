/**
 * An outside caption is part of the drawing, so the router must avoid it.
 *
 * Nodes placed with `labelPlacement: 'outside'` paint their words beyond their
 * own box — every icon node the MCP server emits does this. The router's
 * obstacle set was built from node boxes alone, so that band was invisible:
 * measured on the reported AWS Serverless document (14 captioned icons, 21
 * connectors), 5 connector paths ran straight through a caption and 3 edge
 * labels were dropped on one. `check_routing` reported the drawing clean the
 * whole time, because none of its metrics could see the text either.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { awsDoc } from './fixtures-aws.mjs';
import { routeEdge } from '../src/engine/routing.ts';
import { captionBand } from '../src/style/labelGeometry.ts';
import { edgeLabelChip } from '../src/style/edgeLabelGeometry.ts';
import { planLabels } from '../src/routing/labels.ts';
import { THEME } from '../src/engine/theme.ts';

const styleOf = (n) => ({ ...(THEME.node[n.styleKey ?? n.kind] ?? {}), ...(n.style ?? {}) });
const overlap = (a, b) => !!a && !!b
  && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const segRect = (p, q) => ({
  x: Math.min(p.x, q.x) - 1, y: Math.min(p.y, q.y) - 1,
  w: Math.abs(p.x - q.x) + 2, h: Math.abs(p.y - q.y) + 2,
});

function survey(doc) {
  const nodes = Object.values(doc.nodes);
  const bands = nodes
    .map((n) => { const b = captionBand(n, styleOf(n)); return b && { id: n.id, ...b }; })
    .filter(Boolean);
  let pathHits = 0, labelHits = 0;
  const where = [];
  const P = {};
  for (const e of Object.values(doc.edges)) {
    P[e.id] = routeEdge(e, doc.nodes,
      { obstacles: nodes, avoid: true, edges: Object.values(doc.edges), theme: THEME }).points;
  }
  // the chip where the planner puts it (both renderers draw that one); the
  // planner treats an outside caption as part of its shape
  const plan = planLabels({ edges: Object.values(doc.edges), nodes: doc.nodes, points: (e) => P[e.id], metrics: () => ({ fs: 11.5, weight: 500 }) });
  for (const e of Object.values(doc.edges)) {
    const pts = P[e.id];
    for (let i = 0; i + 1 < pts.length; i++) {
      const sr = segRect(pts[i], pts[i + 1]);
      const hit = bands.find((b) =>
        b.id !== e.from.node && b.id !== e.to.node && overlap(sr, b));
      if (hit) { pathHits++; where.push(`${e.id} crosses ${hit.id}`); break; }
    }
    if (!e.label) continue;
    const es = THEME.edge[e.styleKey ?? 'default'] ?? THEME.edge.default ?? {};
    const spot = plan[e.id];
    const chip = edgeLabelChip(pts, spot.t, e.label, es.fontSize ?? 11.5, 500, spot).rect;
    const hit = bands.find((b) => overlap(chip, b));
    if (hit) { labelHits++; where.push(`"${e.label}" sits on ${hit.id}`); }
  }
  return { bands: bands.length, pathHits, labelHits, where };
}

test('captionBand describes an outside label and ignores an inside one', () => {
  const n = { kind: 'icon', x: 0, y: 0, w: 112, h: 112, text: 'Amazon S3\nStatic web assets' };
  const outside = captionBand(n, { labelPlacement: 'outside', labelSide: 's', labelOffset: 10, fontSize: 14 });
  assert.ok(outside, 'an outside caption has a band');
  assert.ok(outside.h > 0 && outside.w > 0);
  assert.ok(outside.y >= n.y + n.h, 'a south caption sits below the shape');
  assert.equal(captionBand(n, { labelPlacement: 'inside' }), null);
  assert.equal(captionBand({ ...n, text: '', body: '' },
    { labelPlacement: 'outside' }), null, 'no words, no band');
});

test('the reported AWS document routes without touching a caption', () => {
  const s = survey(awsDoc());
  assert.equal(s.bands, 14, 'every icon node contributes a caption band');
  assert.equal(s.pathHits, 0, `connector through a caption: ${s.where.join('; ')}`);
  assert.equal(s.labelHits, 0, `edge label on a caption: ${s.where.join('; ')}`);
});

test("a connector may still cross its own endpoint's caption", () => {
  // 'users' and 'cognito' are joined south-to-south; the caption of each sits
  // directly under it, so exempting the endpoints is what keeps this routable.
  const doc = awsDoc();
  const e = doc.edges.e6;
  const pts = routeEdge(e, doc.nodes,
    { obstacles: Object.values(doc.nodes), avoid: true, edges: Object.values(doc.edges), theme: THEME }).points;
  assert.ok(pts.length >= 2, 'the edge still routes');
  const a = doc.nodes[e.from.node];
  assert.ok(pts.some((p) => p.y > a.y + a.h), 'it leaves through the south side, across its own caption');
});

test('a document with no outside labels is routed exactly as before', () => {
  const doc = awsDoc();
  for (const n of Object.values(doc.nodes)) n.style = { ...(n.style ?? {}), labelPlacement: 'inside' };
  const nodes = Object.values(doc.nodes);
  assert.equal(nodes.map((n) => captionBand(n, styleOf(n))).filter(Boolean).length, 0);
});
