import assert from 'node:assert/strict';
import test from 'node:test';
import { critiqueDoc, critiqueSummary, mergeDuplicateOps } from '../src/ai/critique.ts';
import { validatePlan, applyPlan, planDiff } from '../src/ai/ops.ts';
import { messyDoc, tidyDoc } from '../src/ai/fixtures.ts';
import { labelOps, overflows, terminologyOps } from '../src/ai/labels.ts';
import { contrastRatio, caseStyleOf, toTitleCase, toSentenceCase, shortenLabel } from '../src/ai/text.ts';

const rules = (fs) => [...new Set(fs.map((f) => f.rule))].sort();
const of = (fs, rule) => fs.filter((f) => f.rule === rule);

test('the seeded messy document trips every rule it was built to trip', () => {
  const found = rules(critiqueDoc(messyDoc()));
  for (const rule of [
    'dangling-edge', 'overlap', 'inconsistent-size', 'near-miss-alignment',
    'missing-branch', 'unlabelled-branch', 'shape-contradicts-text',
    'label-punctuation', 'inconsistent-case', 'inconsistent-terminology',
    'duplicate-label', 'low-contrast', 'orphan',
  ]) {
    assert.ok(found.includes(rule), `${rule} was not reported (got ${found.join(', ')})`);
  }
});

test('a tidy document produces no findings at all', () => {
  const fs = critiqueDoc(tidyDoc());
  assert.deepEqual(fs, []);
  assert.match(critiqueSummary(fs), /No layout or wording problems/);
});

test('every fix is a schema-valid plan against the document it came from', () => {
  const doc = messyDoc();
  for (const f of critiqueDoc(doc)) {
    if (!f.ops.length) continue;
    const check = validatePlan(doc, f.ops);
    assert.equal(check.ok, true, `${f.rule}: ${JSON.stringify(check.errors ?? [])}`);
  }
});

test('applying the overlap fix actually separates the two shapes', () => {
  const doc = messyDoc();
  const f = of(critiqueDoc(doc), 'overlap')[0];
  const { doc: after } = applyPlan(doc, f.ops);
  const [a, b] = f.nodes.map((id) => after.nodes[id]);
  const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  assert.ok(ox <= 0 || oy <= 0, 'the shapes no longer overlap');
  assert.equal(of(critiqueDoc(after), 'overlap').length, 0, 'and the rule stops firing');
});

test('the missing-branch fix creates a second, labelled outcome', () => {
  const doc = messyDoc();
  const f = of(critiqueDoc(doc), 'missing-branch')[0];
  assert.equal(f.severity, 'high');
  const { doc: after } = applyPlan(doc, f.ops);
  const outs = Object.values(after.edges).filter((e) => e.from.node === 'n_d');
  assert.equal(outs.length, 2);
  assert.ok(outs.some((e) => e.label === 'No' && e.styleKey === 'fail'));
  assert.equal(of(critiqueDoc(after), 'missing-branch').length, 0);
});

test('the unlabelled-branch fix labels the branch', () => {
  const doc = messyDoc();
  const f = of(critiqueDoc(doc), 'unlabelled-branch')[0];
  const { doc: after } = applyPlan(doc, f.ops);
  assert.equal(after.edges[f.edges[0]].label, 'Yes');
});

test('a rectangle phrased as a question is offered as a decision', () => {
  const doc = messyDoc();
  const f = of(critiqueDoc(doc), 'shape-contradicts-text').find((x) => x.nodes[0] === 'n_q');
  assert.match(f.title, /phrased as a question/);
  const { doc: after } = applyPlan(doc, f.ops);
  assert.equal(after.nodes.n_q.kind, 'decision');
});

test('terminology drift picks the majority term and rewrites the rest', () => {
  const doc = messyDoc();
  const f = of(critiqueDoc(doc), 'inconsistent-terminology')[0];
  const { doc: after } = applyPlan(doc, f.ops);
  const texts = Object.values(after.nodes).map((n) => n.text.toLowerCase());
  assert.ok(!texts.some((t) => /\bverify\b/.test(t)), 'verify is gone');
  assert.ok(!texts.some((t) => /\bcheck\b/.test(t)), 'check is gone');
  assert.ok(texts.filter((t) => /\bvalidate\b/.test(t)).length >= 3);
});

test('low contrast is measured with the WCAG ratio and fixed with a readable colour', () => {
  const doc = messyDoc();
  const f = of(critiqueDoc(doc), 'low-contrast')[0];
  assert.equal(f.nodes[0], 'n_log');
  const before = contrastRatio('#E2E8F0', '#F1F5F9');
  assert.ok(before < 1.5, `expected an unreadable pair, got ${before}`);
  const { doc: after } = applyPlan(doc, f.ops);
  const ratio = contrastRatio(after.nodes.n_log.style.color, after.nodes.n_log.style.fill);
  assert.ok(ratio > 4.5, `expected a readable pair, got ${ratio}`);
  assert.equal(of(critiqueDoc(after), 'low-contrast').length, 0);
});

test('near-miss alignment only fires inside the tolerance, and the fix aligns centres', () => {
  const doc = messyDoc();
  const f = of(critiqueDoc(doc), 'near-miss-alignment').find((x) => /row/.test(x.title));
  const { doc: after } = applyPlan(doc, f.ops);
  const centres = f.nodes.map((id) => after.nodes[id].y + after.nodes[id].h / 2);
  assert.ok(Math.max(...centres) - Math.min(...centres) <= 1);
  // wide-apart shapes are never reported
  const far = critiqueDoc(tidyDoc(), { alignTol: 2 });
  assert.equal(of(far, 'near-miss-alignment').length, 0);
});

test('crossing connectors are detected geometrically', () => {
  const doc = tidyDoc();
  doc.nodes.d = { id: 'd', kind: 'process', x: 400, y: 100, w: 120, h: 60, text: 'Right top', styleKey: 'process', layer: 'base' };
  doc.nodes.e = { id: 'e', kind: 'process', x: 400, y: 340, w: 120, h: 60, text: 'Right bottom', styleKey: 'process', layer: 'base' };
  doc.order.push('d', 'e');
  doc.edges.x1 = { id: 'x1', from: { node: 'a' }, to: { node: 'e' }, routing: 'straight', styleKey: 'default', layer: 'base' };
  doc.edges.x2 = { id: 'x2', from: { node: 'd' }, to: { node: 'c' }, routing: 'straight', styleKey: 'default', layer: 'base' };
  const f = of(critiqueDoc(doc), 'crossing-connectors')[0];
  assert.ok(f, 'the crossing was found');
  assert.equal(f.ops[0].op, 'auto_layout');
});

test('inconsistent sizing resizes the odd one out to the modal size', () => {
  const doc = messyDoc();
  const f = of(critiqueDoc(doc), 'inconsistent-size')[0];
  const { doc: after } = applyPlan(doc, f.ops);
  for (const id of f.nodes) {
    assert.equal(after.nodes[id].w, 200);
    assert.equal(after.nodes[id].h, 64);
  }
});

test('duplicates are advisory, and the merge plan re-points connectors before deleting', () => {
  const doc = messyDoc();
  const dup = of(critiqueDoc(doc), 'duplicate-label')[0];
  assert.deepEqual(dup.ops, [], 'merging is never applied behind the user’s back');
  doc.edges.dup_in = { id: 'dup_in', from: { node: 'n_start' }, to: { node: 'n_provision2' }, routing: 'orthogonal', styleKey: 'default', layer: 'base' };
  const ops = mergeDuplicateOps(doc, 'n_provision', 'n_provision2');
  const check = validatePlan(doc, ops);
  assert.equal(check.ok, true);
  const { doc: after } = applyPlan(doc, check.ops);
  assert.equal(after.nodes.n_provision2, undefined);
  assert.equal(after.edges.dup_in.to.node, 'n_provision', 'the connector survived, re-pointed');
});

test('a finding’s fix changes only what it claims to change', () => {
  const doc = messyDoc();
  const f = of(critiqueDoc(doc), 'label-punctuation')[0];
  const { doc: after } = applyPlan(doc, f.ops);
  const d = planDiff(doc, after);
  assert.equal(d.added.length + d.removed.length + d.moved.length, 0);
  assert.deepEqual(d.relabelled.map((x) => x.after.id), f.nodes);
  assert.equal(after.nodes.n_validate.text, 'Validate the certificate');
});

test('disabled rules are skipped', () => {
  const found = rules(critiqueDoc(messyDoc(), { disable: ['overlap', 'orphan'] }));
  assert.ok(!found.includes('overlap'));
  assert.ok(!found.includes('orphan'));
});

// ───────────────────────────────────────── label helpers
test('case detection and conversion round-trip sensibly, keeping acronyms', () => {
  assert.equal(caseStyleOf('Validate The Certificate'), 'title');
  assert.equal(caseStyleOf('Validate the certificate'), 'sentence');
  assert.equal(caseStyleOf('VALIDATE'), 'upper');
  assert.equal(toTitleCase('validate the API key'), 'Validate the API Key');
  assert.equal(toSentenceCase('Validate The API Key'), 'Validate the API key');
  // a product's own capitals survive (apply_critique_fix used to write "Cloudfront")
  assert.equal(toTitleCase('CloudFront'), 'CloudFront');
  assert.equal(toSentenceCase('Query PostgreSQL And DynamoDB'), 'Query PostgreSQL and DynamoDB');
});

test('shortenLabel drops filler before it truncates', () => {
  assert.equal(shortenLabel('Validate the certificate that was issued', 4), 'Validate certificate was issued');
  assert.equal(shortenLabel('Two words', 5), 'Two words');
});

test('labelOps: consistent case + terminology in one pass, scoped to a selection', () => {
  const doc = messyDoc();
  const all = labelOps(doc, [], 'consistent');
  assert.ok(all.length >= 3);
  const check = validatePlan(doc, all);
  assert.equal(check.ok, true);
  const { doc: after } = applyPlan(doc, check.ops);
  assert.equal(after.nodes.n_validate.text, 'Validate the certificate');
  assert.equal(after.nodes.n_check.text, 'Validate the serial number');

  const scoped = labelOps(doc, ['n_validate'], 'strip-punctuation');
  assert.equal(scoped.length, 1);
  assert.equal(scoped[0].args.id, 'n_validate');
});

test('shorten-to-fit only touches labels that overflow', () => {
  const doc = tidyDoc();
  doc.nodes.b.text = 'Validate every certificate that the device presented during activation';
  assert.equal(overflows(doc, doc.nodes.b), true);
  assert.equal(overflows(doc, doc.nodes.a), false);
  const ops = labelOps(doc, [], 'shorten-to-fit');
  assert.equal(ops.length, 1);
  assert.equal(ops[0].args.id, 'b');
  assert.ok(ops[0].args.text.split(/\s+/).length < 8);
});

test('terminologyOps is a no-op when only one term of a cluster is used', () => {
  const nodes = [
    { id: '1', kind: 'process', x: 0, y: 0, w: 10, h: 10, text: 'Validate the input' },
    { id: '2', kind: 'process', x: 0, y: 0, w: 10, h: 10, text: 'Validate the output' },
  ];
  assert.deepEqual(terminologyOps(nodes), []);
});
