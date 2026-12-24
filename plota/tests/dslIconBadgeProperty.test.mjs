/**
 * Property test: canvas → code → canvas preserves icons, badges and assets.
 *
 * `tests/dslRoundTrip.test.mjs` already asserts the round trip preserves a
 * node's id/kind/text/body/geometry for every template, but its `shape()`
 * snapshot does not look at `image` or `badge` at all — exactly the two
 * things the product-owner bug ("all the cloud icons go empty and never come
 * back") and its sibling ("no option to add badges") are about. This file is
 * that missing half of the property, at two levels:
 *
 *  1. The pure generator/parser (`docToCode` → `codeToDoc`), over every
 *     bundled template.
 *  2. The real app stores (`useEditor` + `useDsl`, the actual canvas → Code
 *     pane → canvas path a user drives), over every template *and* a
 *     synthetic MCP-built AWS diagram — nodes shaped exactly like
 *     `mcp-diagram-server`'s `add_node`/`build_cloud_architecture` output:
 *     `cloudTile` kind, an `asset:<id>` image reference backed by
 *     `doc.meta.assets`, `meta.iconId`/`iconWord`, and a badge.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { codeToDoc, docToCode } from '../src/dsl/index.ts';
import { TEMPLATES } from '../src/dsl/templates.ts';
import { useEditor, emptyDoc } from '../src/engine/store.ts';
import { useDsl } from '../src/dsl/dslStore.ts';

const ed = () => useEditor.getState();
const dsl = () => useDsl.getState();

/** The icon/badge facts a round trip must not change, keyed by label text. */
function artworkFacts(doc) {
  const images = new Set();
  const badges = new Map();
  for (const n of Object.values(doc.nodes)) {
    const key = n.text ?? n.id;
    if (n.image) images.add(key);
    if (n.badge) badges.set(key, n.badge);
  }
  return { images, badges };
}

function assertFactsEqual(before, after, label) {
  assert.deepEqual([...after.images].sort(), [...before.images].sort(), `${label}: which nodes have a picture changed`);
  assert.deepEqual([...after.badges.entries()].sort(), [...before.badges.entries()].sort(), `${label}: which nodes have a badge (or its text) changed`);
}

// ───────────────────────────────────────────── 1. the pure generator/parser

test('docToCode(codeToDoc(src)) preserves every icon and badge, for every template', () => {
  for (const t of TEMPLATES) {
    const a = codeToDoc(t.code).doc;
    const b = codeToDoc(docToCode(a)).doc;
    assertFactsEqual(artworkFacts(a), artworkFacts(b), t.id);
  }
});

// ───────────────────────────────────────────── 2. the real canvas <-> Code pane path

/** Drive the exact path a user drives: load a doc, open Code, pull, edit, apply. */
function roundTripThroughCodePane(doc) {
  ed().loadDoc(doc);
  useDsl.setState({ code: '', diagnostics: [], stale: false, lastGood: '', origin: '', open: false });
  dsl().setOpen(true);
  dsl().pullFromCanvas();
  // the user edits something that has nothing to do with icons — exactly the
  // "editing badges" repro — and applies
  dsl().setCode(dsl().code + '\n', 'you');
  dsl().applyNow();
  return ed().doc;
}

test('canvas -> Code pane -> canvas preserves every icon and badge, for every template', () => {
  for (const t of TEMPLATES) {
    const before = codeToDoc(t.code).doc;
    const beforeFacts = artworkFacts(before);
    if (!beforeFacts.images.size && !beforeFacts.badges.size) continue; // nothing to lose
    const after = roundTripThroughCodePane(before);
    assertFactsEqual(beforeFacts, artworkFacts(after), t.id);
  }
});

/**
 * A document shaped like `mcp-diagram-server`'s `build_cloud_architecture` /
 * `add_node` output: `cloudTile`s whose picture is an `asset:<id>` reference
 * into `doc.meta.assets` (so the server never has to resend SVG bytes it
 * already sent once), each tagged with `meta.iconId`/`iconWord`, one of them
 * carrying a badge the way `add_node({ badge })` or `set_node_data({ badge:
 * true })` would.
 */
function mcpBuiltAwsDiagram() {
  const d = emptyDoc('aws-stack');
  d.meta = {
    assets: {
      lambda: { src: 'data:image/svg+xml;charset=utf-8,<svg data-mark="lambda"/>', name: 'AWS Lambda' },
      dynamo: { src: 'data:image/svg+xml;charset=utf-8,<svg data-mark="dynamodb"/>', name: 'DynamoDB' },
      apigw: { src: 'data:image/svg+xml;charset=utf-8,<svg data-mark="apigateway"/>', name: 'API Gateway' },
    },
  };
  const tile = (id, text, assetId, iconWord, extra = {}) => ({
    id, kind: 'cloudTile', x: 0, y: 0, w: 140, h: 110, text,
    image: { src: `asset:${assetId}`, assetId, fit: 'contain', alt: text, naturalW: 24, naturalH: 24 },
    meta: { iconId: `cloud:${iconWord}`, iconWord },
    styleKey: 'cloudTile', layer: 'base', ...extra,
  });
  d.nodes.api = tile('api', 'API Gateway', 'apigw', 'api gateway');
  d.nodes.fn = tile('fn', 'Lambda', 'lambda', 'aws lambda', { badge: '1' });
  d.nodes.db = tile('db', 'DynamoDB', 'dynamo', 'dynamodb');
  d.order = ['api', 'fn', 'db'];
  d.edges.e1 = { id: 'e1', from: { node: 'api' }, to: { node: 'fn' }, routing: 'orthogonal', styleKey: 'default' };
  d.edges.e2 = { id: 'e2', from: { node: 'fn' }, to: { node: 'db' }, routing: 'orthogonal', styleKey: 'default' };
  // a node whose picture carries no `meta.iconWord` at all — the exact shape
  // `applyPlanTo` used to produce (see `tests/dslIconRoundTrip.test.mjs`) and
  // what any other icon-attaching path that forgets it would still produce.
  // The generator has nothing to print for this one, so only `applyDoc`'s
  // carry-forward (not the DSL text) can keep it.
  d.nodes.q = {
    id: 'q', kind: 'cloudTile', x: 0, y: 0, w: 140, h: 110, text: 'SQS Queue',
    image: { src: 'data:image/svg+xml;charset=utf-8,<svg data-mark="sqs"/>', fit: 'contain', alt: 'SQS Queue', naturalW: 24, naturalH: 24 },
    styleKey: 'cloudTile', layer: 'base',
  };
  d.order.push('q');
  d.edges.e3 = { id: 'e3', from: { node: 'fn' }, to: { node: 'q' }, routing: 'orthogonal', styleKey: 'default' };
  return d;
}

test('canvas -> Code pane -> canvas preserves icons, badges and assets for an MCP-built AWS diagram', () => {
  const before = mcpBuiltAwsDiagram();
  const beforeFacts = artworkFacts(before);
  assert.equal(beforeFacts.images.size, 4);
  assert.equal(beforeFacts.badges.size, 1);

  const after = roundTripThroughCodePane(before);
  assertFactsEqual(beforeFacts, artworkFacts(after), 'mcp-aws-stack');

  // the asset table itself — not just each node's reference into it — survives
  assert.ok(after.meta?.assets?.lambda, 'the Lambda asset is kept');
  assert.ok(after.meta?.assets?.dynamo, 'the DynamoDB asset is kept');
  assert.ok(after.meta?.assets?.apigw, 'the API Gateway asset is kept');
});
