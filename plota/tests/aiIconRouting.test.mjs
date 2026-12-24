/**
 * "the copilot is telling all the icons are missed where as all of it is
 * available."
 *
 * The user was right. `tests/planCorpus.mjs`'s `OLLAMA_ICON_PLAN` is their
 * captured qwen2.5-coder reply: 926 tokens, valid JSON, nine `kind:"icon"`
 * nodes, each naming its AWS service in `styleKey` because that is the field
 * the model reached for. Measured against the validator before this file's
 * subject existed: **17 warnings, 0 of 9 nodes with an icon** — every service
 * name silently dropped by `styleKeyOf`, while `findIconsOffline("aws-s3")`
 * was one import away and answers with the real, bundled Amazon S3 mark at
 * score 950.
 *
 * These tests pin both halves of the fix: the forgiving reader (a non-theme
 * styleKey, and the node's own caption, are read as icon words) and the floor
 * that stops it reading *everything* as an icon.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  validatePlan, applyPlan, iconWordFor, ICON_WORD_MIN_SCORE,
} from '../src/ai/ops.ts';
import { SYSTEM_PLAN } from '../src/ai/copilot.ts';
import { blankDoc, OLLAMA_ICON_PLAN } from './planCorpus.mjs';
import { primeVendorMark, clearVendorMarks } from '../src/assets/icons/vendorMarks.ts';
import { findIconsOffline } from '../src/ai/iconSearch.ts';

const captured = () => validatePlan(blankDoc(), JSON.parse(OLLAMA_ICON_PLAN));
const adds = (v) => v.ops.filter((o) => o.op === 'add_node');

test('the captured reply is valid: the model was never the problem', () => {
  const v = captured();
  assert.equal(v.ok, true);
  assert.equal(v.ops.length, 17);
  assert.equal(adds(v).length, 9);
});

test('every one of the nine service names in styleKey becomes an icon', () => {
  const v = captured();
  // before the fix this was 0
  assert.equal(adds(v).filter((o) => o.args.icon).length, 9);
  assert.deepEqual(adds(v).map((o) => o.args.icon), [
    'aws-s3', 'aws-lambda', 'aws-dynamodb', 'aws-api-gateway', 'aws-sns',
    'aws-sqs', 'aws-kinesis', 'aws-eks', 'aws-rds',
  ]);
  // and the dropped styleKey is reported as an interpretation, not a loss
  const routed = v.warnings.filter((w) => /read as the icon instead/.test(w.message));
  assert.equal(routed.length, 9);
});

test('the applied document actually carries nine drawn glyphs', () => {
  const v = captured();
  const { doc } = applyPlan(blankDoc(), v.ops);
  const nodes = Object.values(doc.nodes);
  assert.equal(nodes.length, 9);
  assert.equal(nodes.filter((n) => n.image?.src).length, 9);
});

test('an icon node with no styleKey falls back to its own caption', () => {
  const doc = blankDoc();
  const v = validatePlan(doc, {
    ops: [
      { op: 'add_node', args: { id: 'a', kind: 'icon', text: 'S3' } },
      { op: 'add_node', args: { id: 'b', kind: 'icon', text: 'API Gateway' } },
      { op: 'add_node', args: { id: 'c', kind: 'icon', text: 'DynamoDB' } },
    ],
  });
  assert.equal(v.ok, true);
  assert.deepEqual(v.ops.map((o) => o.args.icon), ['S3', 'API Gateway', 'DynamoDB']);
  assert.equal(Object.values(applyPlan(doc, v.ops).doc.nodes).filter((n) => n.image?.src).length, 3);
});

test('an ordinary box is never given a logo, however it is captioned', () => {
  // The negative direction, and the reason the caption fallback is gated on
  // `kind:"icon"`: a flowchart step called "DynamoDB" is a step, not a mark.
  const doc = blankDoc();
  const v = validatePlan(doc, {
    ops: [
      { op: 'add_node', args: { id: 'a', kind: 'process', text: 'DynamoDB' } },
      { op: 'add_node', args: { id: 'b', kind: 'store', text: 'S3' } },
      { op: 'add_node', args: { id: 'c', kind: 'decision', text: 'Lambda' } },
    ],
  });
  assert.equal(v.ok, true);
  assert.equal(v.ops.filter((o) => o.args.icon).length, 0);
  assert.equal(Object.values(applyPlan(doc, v.ops).doc.nodes).filter((n) => n.image?.src).length, 0);
});

test('a vague caption on an icon node gets nothing rather than a guess', () => {
  // The second guard: even inside `kind:"icon"`, the 800 floor refuses a word
  // that merely shares a term with some glyph. Measured scores:
  // "Store" 40, "Store Data" 90, "Process payment" no hit at all.
  for (const text of ['Store', 'Store Data', 'Process payment', 'Validate order']) {
    const v = validatePlan(blankDoc(), { ops: [{ op: 'add_node', args: { kind: 'icon', text } }] });
    assert.equal(v.ok, true);
    assert.equal(v.ops[0].args.icon, undefined, `"${text}" should not resolve to an icon`);
  }
});

test('a style word that is not an icon word keeps the old warning', () => {
  // These are what a styleKey normally looks like when the model invents one.
  for (const key of ['primary', 'accent', 'rounded-blue', 'danger', 'muted', 'warning']) {
    const v = validatePlan(blankDoc(), {
      ops: [{ op: 'add_node', args: { kind: 'process', text: 'Step', styleKey: key } }],
    });
    assert.equal(v.ok, true);
    assert.equal(v.ops[0].args.icon, undefined, `"${key}" should not become an icon`);
    assert.match(v.warnings[0].message, /unknown node style key/);
  }
});

test('iconWordFor gates on the search score, not on the drawing resolver', () => {
  // `resolveIcon('aws-flow-arrow')` is confident and wrong — it builds a vendor
  // tile for a word that names no service. `findIconsOffline` returns nothing,
  // which is why it is the gate.
  assert.equal(findIconsOffline('aws-flow-arrow', 1).length, 0);
  assert.equal(iconWordFor('aws-flow-arrow'), undefined);
  assert.equal(ICON_WORD_MIN_SCORE, 800);
  for (const w of ['aws-s3', 'aws-lambda', 'S3', 'API Gateway', 'postgres', 'kubernetes']) {
    assert.ok(iconWordFor(w), `${w} should be an icon word`);
  }
});

test('an edge styleKey we do not have names the ones we do', () => {
  const v = validatePlan(blankDoc(), {
    ops: [
      { op: 'add_node', args: { id: 'a', kind: 'process', text: 'A' } },
      { op: 'add_node', args: { id: 'b', kind: 'process', text: 'B' } },
      { op: 'connect', args: { from: 'a', to: 'b', styleKey: 'aws-flow-arrow' } },
    ],
  });
  assert.equal(v.ok, true);
  const w = v.warnings.find((x) => /edge style key/.test(x.message));
  // An edge draws no picture, so there is nowhere to route the word to; the
  // most the message can do is stop the model guessing again.
  assert.match(w.message, /aws-flow-arrow/);
  assert.match(w.message, /edge styles are: default, pass, fail/);
});

test('an upgraded vendor mark reaches the canvas without re-planning', () => {
  // Why `copilotStore.propose` no longer calls `planEdit` a second time when a
  // real mark arrives: the same ops already draw the new mark, because
  // `applyPlan` resolves icon words at apply time and `resolveIcon`'s memo is
  // invalidated by `vendorMarkRevision()`. The second generation was what made
  // the applied plan disagree with the one the user watched stream.
  clearVendorMarks();
  try {
    const v = validatePlan(blankDoc(), {
      ops: [{ op: 'add_node', args: { id: 'a', kind: 'icon', text: 'Lambda', styleKey: 'aws-lambda' } }],
    });
    assert.equal(v.ops[0].args.icon, 'aws-lambda');
    const before = Object.values(applyPlan(blankDoc(), v.ops).doc.nodes)[0].image.src;
    primeVendorMark('aws-lambda', 'logos:aws-lambda', '<svg id="upgraded-mark"/>');
    const after = Object.values(applyPlan(blankDoc(), v.ops).doc.nodes)[0].image.src;
    assert.notEqual(before, after);
    assert.match(decodeURIComponent(after), /upgraded-mark/);
  } finally {
    clearVendorMarks();
  }
});

test('the planner prompt names the icon argument, with a worked example', () => {
  // The other half of the fix: a forgiving reader is a safety net, not a
  // substitute for telling the model where the logo goes. The captured reply
  // put nine service names in `styleKey` against a prompt that never mentioned
  // `icon` outside the bare op signature.
  assert.match(SYSTEM_PLAN, /A logo goes in "icon", never in "styleKey"/);
  assert.match(SYSTEM_PLAN, /"icon":"aws-s3"/);
  // every word the prompt advertises must actually resolve, or it teaches a lie
  const advertised = ['aws-s3', 'aws-lambda', 'aws-dynamodb', 'aws-api-gateway', 'aws-sns',
    'aws-sqs', 'azure-functions', 'gcp-bigquery', 'postgres', 'redis', 'kubernetes', 'docker'];
  for (const w of advertised) {
    assert.ok(SYSTEM_PLAN.includes(w), `${w} missing from the prompt`);
    assert.ok(iconWordFor(w), `the prompt advertises "${w}" but it resolves to nothing`);
  }
});
