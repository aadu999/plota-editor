/**
 * Connectors styled by meaning (`engine/semanticEdges.ts`), the Technical
 * preset's option after the MIT `diagram-design` arrow rules: muted by
 * default, dashed for return / retry / async, the link colour for API and
 * external calls, the accent for the headline path; the accent on 1–2 focal
 * shapes. Pinned: what each connector is read as; that an author's own key is
 * never touched; that on → off gives the document back exactly; that the
 * Technical defaults already keep "borders, not shadows" and radius ≤ 6–10.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applySemanticEdges, backEdgesOf, edgeMeaning, semanticEdgesOn, setFocal, setHeadline, FOCAL_MAX, MEANING_KEY,
} from '../src/engine/semanticEdges.ts';
import { TECHNICAL_THEME } from '../src/engine/themeTechnical.ts';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { docToSvg } from '../src/io/exportSvg.ts';

const SRC = `flowchart TD
  a[Checkout] -->|POST /orders| b[Order service]
  b -->|publish OrderPlaced| q[Order events]
  b --> c{Paid?}
  c -->|Yes| d[Ship]
  c -->|No| e[Retry payment]
  e -->|retry| c
  d --> f[Notify customer]
  f --> g[Stripe external API]
  b -->|pass| h[Audit]
`;
const build = () => { const r = mermaidToDoc(SRC); assert.ok(r.ok); return r.doc; };
const byLabel = (doc, label) => Object.values(doc.edges).find((e) => e.label === label);
const byEnds = (doc, from, to) => Object.values(doc.edges).find((e) => doc.nodes[e.from.node]?.text === from && doc.nodes[e.to.node]?.text === to);

test('semantic edges: what each connector is read as', () => {
  const doc = build();
  const back = backEdgesOf(doc);
  assert.equal(edgeMeaning(doc, byLabel(doc, 'POST /orders'), back), 'link', 'an HTTP verb');
  assert.equal(edgeMeaning(doc, byLabel(doc, 'publish OrderPlaced'), back), 'async', 'publish');
  assert.equal(edgeMeaning(doc, byLabel(doc, 'retry'), back), 'retry', 'the label says retry');
  assert.equal(edgeMeaning(doc, byEnds(doc, 'Notify customer', 'Stripe external API'), back), 'link', 'to an external system');
  assert.equal(edgeMeaning(doc, byEnds(doc, 'Order service', 'Paid?'), back), null, 'an ordinary step');
  const loop = mermaidToDoc('flowchart LR\n  a[Draft] --> b[Review]\n  b --> a\n').doc;
  const ret = Object.values(loop.edges).find((e) => loop.nodes[e.from.node].text === 'Review');
  assert.equal(edgeMeaning(loop, ret), 'return', 'a back edge closes the loop');
});

test('semantic edges: on restyles ordinary connectors, never an author\'s key; off gives the document back', () => {
  const doc = build();
  const before = structuredClone(doc);
  const pass = byLabel(doc, 'pass');
  const passKey = pass.styleKey;
  const n = applySemanticEdges(doc, true);
  assert.ok(n >= 4, `restyled ${n}`);
  assert.ok(semanticEdgesOn(doc.theme));
  assert.equal(byLabel(doc, 'POST /orders').styleKey, MEANING_KEY.link);
  assert.equal(byLabel(doc, 'publish OrderPlaced').styleKey, 'async');
  assert.equal(byLabel(doc, 'pass').styleKey, passKey, 'the author\'s key stays');
  assert.equal(applySemanticEdges(doc, true), 0, 'applying twice changes nothing');
  for (const id of Object.keys(doc.nodes)) {
    assert.deepEqual([doc.nodes[id].x, doc.nodes[id].y], [before.nodes[id].x, before.nodes[id].y], 'no shape moves');
  }
  applySemanticEdges(doc, false);
  assert.ok(!semanticEdgesOn(doc.theme));
  assert.deepEqual(doc, before, 'off is an exact undo');
});

test('semantic edges: the headline path takes the accent; focal shapes are capped at two', () => {
  const doc = build();
  applySemanticEdges(doc, true);
  const ship = byEnds(doc, 'Order service', 'Paid?');
  setHeadline(doc, [ship.id]);
  applySemanticEdges(doc, true);
  assert.equal(ship.styleKey, MEANING_KEY.headline);
  const link = byLabel(doc, 'POST /orders');
  setHeadline(doc, [link.id]);
  applySemanticEdges(doc, true);
  assert.equal(link.styleKey, 'accent', 'a restyled connector is re-read: headline beats link');
  assert.equal(ship.styleKey ?? 'default', 'default', 'and the old headline goes back to plain');
  const ids = Object.keys(doc.nodes).slice(0, 4);
  const r = setFocal(doc, ids);
  assert.equal(r.focal.length, FOCAL_MAX);
  assert.deepEqual(r.dropped, ids.slice(2));
  assert.equal(Object.values(doc.nodes).filter((x) => x.styleKey === 'focal').length, 2);
  assert.ok(doc.theme.node.focal, 'the focal style is in the theme');
});

test('semantic edges: the export draws them as classes — dashed returns, link and accent strokes', () => {
  const doc = build();
  applySemanticEdges(doc, true);
  setHeadline(doc, [byEnds(doc, 'Order service', 'Paid?').id]);
  applySemanticEdges(doc, true);
  const svg = docToSvg(doc);
  assert.match(svg, /\.e-link\s*\{[^}]*stroke:#2563EB/i);
  assert.match(svg, /\.e-accent\s*\{[^}]*stroke:#D9480F/i);
  assert.match(svg, /\.e-async\s*\{[^}]*stroke-dasharray/);
  assert.match(svg, /class="e-link"/);
  assert.match(svg, /class="e-accent"/);
});

test('Technical defaults already keep the design rules: borders, not shadows; radius ≤ 8', () => {
  for (const [k, s] of Object.entries(TECHNICAL_THEME.node)) {
    if (k.startsWith('fig')) continue; // the figure kit is measured off a printed page
    assert.ok(!s.shadow, `${k} has a shadow`);
    assert.ok((s.radius ?? 0) <= 8, `${k} radius ${s.radius}`);
  }
});
