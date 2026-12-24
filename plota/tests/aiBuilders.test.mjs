/**
 * The deterministic "draw me this" path.
 *
 * The reported prompt — "AWS Serverless web site with user login" on a nearly
 * empty canvas — used to fall out of the bottom of the rule router with "no
 * rule matched that instruction". These tests pin the behaviour that replaced
 * that: classify the sentence, build the right family of diagram, and hand back
 * ops that apply as one undo step, with no model anywhere.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyInstruction, cloudSketch, clearOffset, docToOps, builderPlan, vendorOf,
} from '../src/ai/builders.ts';
import { deterministicPlan, planEdit } from '../src/ai/copilot.ts';
import { applyPlan, validatePlan } from '../src/ai/ops.ts';
import { codeToDoc } from '../src/dsl/index.ts';

/** A blank canvas: the state the user was in when they hit the bug. */
const doc = () => codeToDoc('title: Blank\nmode: flowchart\n').doc;

// ───────────────────────────────────────────── classification
test('the reported prompt classifies as a cloud architecture', () => {
  const c = classifyInstruction('AWS Serverless web site with user login');
  assert.ok(c, 'it must classify at all — this is the bug');
  assert.equal(c.mode, 'cloud');
  assert.ok(c.because.length, 'and be able to say why');
});

test('each family is recognised from ordinary wording', () => {
  assert.equal(classifyInstruction('a data model for customers, orders and line items').mode, 'erd');
  assert.equal(classifyInstruction('users have many orders and orders belong to a customer').mode, 'erd');
  assert.equal(classifyInstruction('sequence diagram of the OAuth login').mode, 'sequence');
  assert.equal(classifyInstruction('the onboarding process step by step with an approval decision').mode, 'flowchart');
  assert.equal(classifyInstruction('kubernetes cluster behind a load balancer with postgres').mode, 'cloud');
});

test('an edit verb or a fragment is left to the edit router', () => {
  assert.equal(classifyInstruction(''), null);
  assert.equal(classifyInstruction('bigger'), null);
  assert.equal(classifyInstruction('summon a unicorn'), null);
});

// ───────────────────────────────────────────── the cloud sketch
test('a stack name expands into the components it implies, with vendor icons', () => {
  const s = cloudSketch('AWS Serverless web site with user login');
  assert.equal(vendorOf('AWS Serverless web site with user login'), 'aws');
  assert.match(s.dsl, /mode: cloud/);
  for (const want of ['aws-cloudfront', 'aws-api-gateway', 'aws-lambda', 'aws-cognito', 'aws-dynamodb', 'aws-s3']) {
    assert.match(s.dsl, new RegExp(want), `expected an ${want} component`);
  }
  assert.match(s.dsl, /group clients/);
  assert.match(s.dsl, /group data/);
  assert.ok(s.components >= 6, `expected a real diagram, got ${s.components} components`);
  assert.ok(s.notes.some((n) => /serverless/.test(n)), 'and an explanation of the expansion');
});

test('the same shape of prompt on another vendor gets that vendor’s services', () => {
  const gcp = cloudSketch('serverless web app on Google Cloud with login');
  assert.match(gcp.dsl, /gcp-functions/);
  assert.match(gcp.dsl, /Identity Platform/);
  const azure = cloudSketch('azure serverless site with sign in');
  assert.match(azure.dsl, /azure-functions/);
  assert.match(azure.dsl, /Entra ID/);
  const plain = cloudSketch('a web app with an api, a database and a queue');
  assert.equal(vendorOf('a web app with an api, a database and a queue'), 'generic');
  assert.match(plain.dsl, /icon: database/);
});

test('the sketch is always wired — no orphan components', () => {
  const built = codeToDoc(cloudSketch('AWS Serverless web site with user login').dsl, { icons: true }).doc;
  const wired = new Set();
  for (const e of Object.values(built.edges)) { wired.add(e.from.node); wired.add(e.to.node); }
  const leaves = Object.values(built.nodes).filter((n) => n.kind !== 'group' && !n.parent === false);
  for (const n of leaves) {
    if (n.kind === 'group') continue;
    assert.ok(wired.has(n.id), `"${n.text}" is not connected to anything`);
  }
});

// ───────────────────────────────────────────── DSL → ops
test('a built document becomes ops that reproduce it, containers first', () => {
  const built = codeToDoc(cloudSketch('AWS Serverless web site with user login').dsl, { icons: true }).doc;
  const ops = docToOps(doc(), built);
  const declared = new Set();
  for (const op of ops) {
    if (op.op === 'add_node') {
      if (op.args.parent) {
        assert.ok(declared.has(op.args.parent), `parent "${op.args.parent}" must be declared first`);
      }
      declared.add(op.args.id);
    }
  }
  const check = validatePlan(doc(), ops);
  assert.equal(check.ok, true, check.ok ? '' : JSON.stringify(check.errors));
});

test('generated ids never collide with ids already in the document', () => {
  const target = doc();
  const built = codeToDoc('title: t\nmode: cloud\n\napi "API" [icon: api]\ndb "DB" [icon: database]\n\napi > db\n').doc;
  // Put a node called "api" in the way.
  const seeded = applyPlan(target, [{ op: 'add_node', args: { kind: 'process', text: 'existing' } }]).doc;
  seeded.nodes.api = { ...Object.values(seeded.nodes)[0], id: 'api' };
  seeded.order.push('api');
  const ops = docToOps(seeded, built);
  const check = validatePlan(seeded, ops);
  assert.equal(check.ok, true, check.ok ? '' : JSON.stringify(check.errors));
  assert.ok(ops.some((o) => o.op === 'add_node' && o.args.id !== 'api'));
});

test('a generated diagram lands clear of what is already on the canvas', () => {
  const target = applyPlan(doc(), [{ op: 'add_node', args: { kind: 'process', text: 'existing', x: 0, y: 0, w: 200, h: 100 } }]).doc;
  const off = clearOffset(target);
  assert.ok(off.offsetY >= 100, 'below the existing content');
  assert.deepEqual(clearOffset(doc()), { offsetX: 0, offsetY: 0 }, 'and at the origin on an empty canvas');
});

// ───────────────────────────────────────────── through the copilot
test('with no model at all the reported prompt produces a real AWS diagram', () => {
  const plan = deterministicPlan(doc(), 'AWS Serverless web site with user login');
  assert.ok(plan, 'the rule fallback must now match this');
  assert.equal(plan.intent, 'build:cloud');
  const { doc: after } = applyPlan(doc(), plan.ops);
  const nodes = Object.values(after.nodes);
  const shapes = nodes.filter((n) => n.kind !== 'group');
  assert.ok(shapes.length >= 6, `expected a real diagram, got ${shapes.length} shapes`);
  assert.ok(nodes.some((n) => n.kind === 'group'), 'tiered into containers');
  assert.ok(shapes.filter((n) => n.image).length >= 5, 'with icons on the components');
  assert.ok(Object.keys(after.edges).length >= 5, 'and wired together');
  const labels = shapes.map((n) => n.text).join(' | ');
  for (const want of ['Lambda', 'Cognito', 'API Gateway', 'DynamoDB']) {
    assert.ok(labels.includes(want), `expected "${want}" in: ${labels}`);
  }
});

test('planEdit with no model returns that diagram as a deterministic plan', async () => {
  const out = await planEdit({ doc: doc(), instruction: 'AWS Serverless web site with user login' });
  assert.equal(out.source, 'deterministic');
  assert.equal(out.error, undefined);
  assert.ok(out.ops.length >= 10);
  assert.ok(out.notes.some((n) => /cloud request/.test(n)), out.notes.join(' | '));
});

test('a described data model and a described sequence also build', async () => {
  const erd = await planEdit({ doc: doc(), instruction: 'a data model where customers have many orders and orders have many line items' });
  assert.equal(erd.source, 'deterministic');
  const erdDoc = applyPlan(doc(), erd.ops).doc;
  assert.ok(Object.values(erdDoc.nodes).some((n) => /order/i.test(n.text ?? '')), 'the entities are there');

  const seq = await planEdit({ doc: doc(), instruction: 'sequence diagram: the app sends a token request to the identity provider' });
  assert.equal(seq.source, 'deterministic');
  assert.ok(seq.ops.length >= 2);
});

test('the builder never fires for an ordinary edit instruction', () => {
  const seeded = applyPlan(doc(), [
    { op: 'add_node', args: { id: 'a', kind: 'process', text: 'Alpha' } },
    { op: 'add_node', args: { id: 'b', kind: 'process', text: 'Beta' } },
  ]).doc;
  assert.equal(deterministicPlan(seeded, 'tidy the layout').intent, 'layout');
  assert.equal(deterministicPlan(seeded, 'connect Alpha to Beta').intent, 'connect');
  assert.equal(deterministicPlan(seeded, 'summon a unicorn'), null);
});

test('builderPlan returns null rather than inventing something', () => {
  assert.equal(builderPlan(doc(), 'summon a unicorn'), null);
  assert.equal(builderPlan(doc(), 'bigger'), null);
});
