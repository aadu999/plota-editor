import assert from 'node:assert/strict';
import test from 'node:test';
import { cos, relate, findByMeaning, smartConnect, duplicatePairs, semanticGroups } from '../src/ai/semantic.ts';
import { nodeActions } from '../src/ai/nodeActions.ts';
import { validatePlan, applyPlan } from '../src/ai/ops.ts';
import { messyDoc, tidyDoc } from '../src/ai/fixtures.ts';

/**
 * A hand-built vector space: three coordinates meaning
 * [certificate-ish, storage-ish, shipping-ish]. It lets the ranking be
 * asserted exactly, with no model anywhere near the test.
 */
const SPACE = {
  'Issue the certificate': [1, 0, 0],
  'Renew the certificate': [0.85, 0.5, 0],      // related, not identical: cos ≈ 0.86
  'Revoke the certificate': [0.8, 0.55, 0],
  'Write the audit log': [0.1, 1, 0.9],
  'Archive the audit log': [0.15, 0.95, 0.95],
  'Ship the crate': [0, 0.05, 0.2],
  certificate: [1, 0, 0],
  'audit trail': [0.12, 0.98, 0.92],
};
const vectors = (t) => (SPACE[t] ? Float32Array.from(SPACE[t]) : undefined);

const node = (id, x, y, text) => ({ id, kind: 'process', x, y, w: 180, h: 60, text, styleKey: 'process', layer: 'base' });

function spaceDoc() {
  const nodes = [
    node('cert1', 100, 100, 'Issue the certificate'),
    node('cert2', 100, 220, 'Renew the certificate'),
    node('cert3', 100, 340, 'Revoke the certificate'),
    node('log1', 700, 100, 'Write the audit log'),
    node('log2', 700, 220, 'Archive the audit log'),
    node('ship', 1200, 700, 'Ship the crate'),
  ];
  return {
    id: 'd', version: 1, title: 'Space', width: 1600, height: 1000,
    nodes: Object.fromEntries(nodes.map((n) => [n.id, n])),
    edges: {}, order: nodes.map((n) => n.id),
    layers: [{ id: 'base', name: 'Base', visible: true, locked: false }],
    theme: tidyDoc().theme,
  };
}

test('cosine is exact for known vectors and safe for missing ones', () => {
  assert.equal(cos([1, 0], [1, 0]), 1);
  assert.equal(Math.round(cos([1, 0], [0, 1]) * 1000), 0);
  assert.equal(cos(undefined, [1, 0]), 0);
  assert.equal(cos([1, 0], [1, 0, 0]), 0, 'mismatched widths score zero, never throw');
  assert.equal(cos([0, 0], [0, 0]), 0);
});

test('relate prefers embeddings and falls back to (discounted) lexical', () => {
  const emb = relate('Issue the certificate', 'Renew the certificate', { vectors });
  assert.equal(emb.via, 'embedding');
  assert.ok(emb.score > 0.85 && emb.score < 0.95, `expected a related-but-distinct pair, got ${emb.score}`);

  const lex = relate('Issue the certificate', 'Renew the certificate', {});
  assert.equal(lex.via, 'lexical');
  assert.ok(lex.score < emb.score);
});

test('find-by-meaning ranks by vector, not by word overlap', () => {
  const doc = spaceDoc();
  const hits = findByMeaning(doc, 'audit trail', { vectors, limit: 3 });
  assert.equal(hits[0].via, 'embedding');
  assert.deepEqual(hits.slice(0, 2).map((h) => h.node.id).sort(), ['log1', 'log2']);
  assert.ok(hits[0].score > 0.9);

  // with no vectors at all it still returns something useful, lexically
  const lexHits = findByMeaning(doc, 'audit log', {});
  assert.equal(lexHits[0].via, 'lexical');
  assert.ok(['log1', 'log2'].includes(lexHits[0].node.id));
});

test('smart connect blends meaning with geometry and emits a connect op', () => {
  const doc = spaceDoc();
  const ranked = smartConnect(doc, 'cert1', { vectors, limit: 5 });
  assert.equal(ranked[0].to, 'cert2', 'the nearest, most-related shape wins');
  assert.ok(ranked[0].reasons.some((r) => /related meaning/.test(r)));
  assert.ok(ranked[0].reasons.includes('same column'));
  const far = ranked.find((c) => c.to === 'ship');
  assert.ok(!far || far.score < ranked[0].score, 'the distant unrelated shape ranks last');

  const check = validatePlan(doc, ranked[0].ops);
  assert.equal(check.ok, true);
  const { doc: after } = applyPlan(doc, check.ops);
  assert.equal(Object.values(after.edges).length, 1);
});

test('smart connect on a decision proposes the missing labelled branch', () => {
  const doc = messyDoc();
  const [best] = smartConnect(doc, 'n_d', { limit: 1 });
  assert.equal(best.label, 'No');
  assert.equal(best.styleKey, 'fail');
  assert.ok(best.reasons.includes('the decision is missing a branch'));
});

test('duplicate detection uses the cosine threshold when vectors exist', () => {
  const doc = spaceDoc();
  doc.nodes.cert3.text = 'Renew the certificate';       // an exact duplicate
  const pairs = duplicatePairs(doc, { vectors });
  assert.ok(pairs.length >= 1);
  assert.deepEqual([pairs[0].a, pairs[0].b].sort(), ['cert2', 'cert3']);
  assert.equal(pairs[0].score, 1, 'identical labels share a vector');
  assert.ok(pairs.every((p) => p.score > 0.92), 'nothing below the cosine threshold is reported');
});

test('semantic grouping clusters by meaning and geometry, and names the cluster', () => {
  const doc = spaceDoc();
  const groups = semanticGroups(doc, { vectors, threshold: 0.8, maxDistance: 600 });
  const ids = groups.map((g) => [...g.ids].sort().join(','));
  assert.ok(ids.includes('cert1,cert2,cert3'), `certs did not cluster: ${ids.join(' | ')}`);
  assert.ok(ids.includes('log1,log2'), `logs did not cluster: ${ids.join(' | ')}`);
  assert.ok(!ids.some((s) => s.includes('ship')), 'the distant, unrelated shape stays out');

  const certGroup = groups.find((g) => g.ids.includes('cert1'));
  assert.match(certGroup.title, /Certificate/i);
  const check = validatePlan(doc, certGroup.ops);
  assert.equal(check.ok, true);
  const { doc: after, result } = applyPlan(doc, check.ops);
  const container = after.nodes[result.addedNodes[0]];
  assert.equal(container.kind, 'group');
  assert.equal(after.nodes.cert1.parent, container.id);
});

test('grouping respects the distance limit', () => {
  const doc = spaceDoc();
  doc.nodes.cert2.x = 5000;   // same meaning, far away
  const groups = semanticGroups(doc, { vectors, threshold: 0.8, maxDistance: 400 });
  assert.ok(!groups.some((g) => g.ids.includes('cert2') && g.ids.includes('cert1')));
});

// ───────────────────────────────────────── inline node actions
test('node actions are context-specific and never more than three', () => {
  const doc = messyDoc();

  const dec = nodeActions(doc, 'n_d').map((a) => a.id);
  assert.ok(dec.includes('missing-branch'));

  const q = nodeActions(doc, 'n_q').map((a) => a.id);
  assert.ok(q.includes('to-decision'));

  const orphan = nodeActions(doc, 'n_orphan').map((a) => a.id);
  assert.ok(orphan.includes('next-step'));

  for (const id of Object.keys(doc.nodes)) {
    assert.ok(nodeActions(doc, id).length <= 3, `${id} offered too many actions`);
  }
  assert.deepEqual(nodeActions(doc, 'nope'), []);
});

test('every node action is a valid, applicable plan', () => {
  const doc = messyDoc();
  for (const id of Object.keys(doc.nodes)) {
    for (const a of nodeActions(doc, id)) {
      const check = validatePlan(doc, a.ops);
      assert.equal(check.ok, true, `${id}/${a.id}: ${JSON.stringify(check.errors ?? [])}`);
    }
  }
  const [first] = nodeActions(doc, 'n_d');
  const { doc: after } = applyPlan(doc, first.ops);
  assert.equal(Object.values(after.edges).filter((e) => e.from.node === 'n_d').length, 2);
});

test('a well-formed node offers nothing at all (the affordance stays quiet)', () => {
  const doc = tidyDoc();
  assert.deepEqual(nodeActions(doc, 'b'), []);
});
