import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DSL_MODES, MODE_SPECS, fallbackDiagram, generateDiagram, extractDsl, titleOf,
  sequenceSteps, erdRelations, iconWordFor, MODE_EXAMPLES,
} from '../src/ai/modes.ts';
import { codeToDoc } from '../src/dsl/index.ts';

const clean = (dsl, label) => {
  const r = codeToDoc(dsl);
  assert.deepEqual(r.diagnostics.filter((d) => d.severity === 'error'), [], `${label}: ${dsl}`);
  return r.doc;
};

const PROMPTS = {
  flowchart: `1. Receive the order
2. Is the payment authorised?
   - Yes: reserve stock
   - No: cancel the order
3. Ship the parcel
4. Send the confirmation email`,
  cloud: `Users hit the CDN
CDN -> load balancer
load balancer -> web frontend
web frontend -> api service
api service -> postgres database
api service -> redis cache
api service -> kafka topic
kafka topic -> billing worker`,
  sequence: `User submits the login form to the web app
Web app sends the credentials to the identity provider
Identity provider returns a token to the web app
Web app requests the profile from the API
API returns the profile to the web app`,
  erd: `A customer has many orders.
An order has many line items.
A line item belongs to a product.
A customer has one billing address.`,
};

// ───────────────────────────────────────────── the prompts
test('the example in every prompt is a valid answer that keeps the prompt\'s own rules', () => {
  for (const mode of DSL_MODES) {
    assert.ok(MODE_SPECS[mode].system.includes(MODE_EXAMPLES[mode]), `${mode}: the prompt carries it`);
    const doc = clean(MODE_EXAMPLES[mode], mode);
    assert.equal(doc.meta.dslMode, mode);
    for (const e of Object.values(doc.edges)) assert.ok((e.label ?? '').length <= 14, `${mode}: "${e.label}" is over 14 characters`);
    assert.ok(Object.keys(doc.nodes).length <= 9 && Object.keys(doc.edges).length >= 1, mode);
  }
});

test('a retry shows the model the reply it has to correct', async () => {
  const seen = [];
  await generateDiagram({ prompt: 'Draw it', mode: 'flowchart', chat: async (_s, user) => { seen.push(user); return { ok: true, text: 'only_one "Shape"' }; } });
  assert.equal(seen.length, 2);
  assert.match(seen[1], /only_one "Shape"/);
});

// ───────────────────────────────────────────── the four fallbacks
test('every mode produces a real diagram with no model at all', async () => {
  for (const mode of DSL_MODES) {
    const out = await generateDiagram({ prompt: PROMPTS[mode], mode });
    assert.equal(out.source, 'deterministic');
    assert.equal(out.mode, mode);
    const doc = clean(out.dsl, mode);
    assert.ok(Object.keys(doc.nodes).length >= 4, `${mode} produced ${Object.keys(doc.nodes).length} shapes`);
    assert.ok(Object.keys(doc.edges).length >= 3, `${mode} produced ${Object.keys(doc.edges).length} connectors`);
    assert.equal(doc.meta.dslMode, mode);
    assert.ok(out.notes.some((n) => /no model|without a model/i.test(n)), `${mode} did not say it ran without a model`);
  }
});

test('the flowchart fallback keeps the decision and both of its branches', () => {
  const doc = clean(fallbackDiagram(PROMPTS.flowchart, 'flowchart').dsl, 'flowchart');
  const decision = Object.values(doc.nodes).find((n) => n.kind === 'decision');
  assert.ok(decision, 'no decision was produced');
  const out = Object.values(doc.edges).filter((e) => e.from.node === decision.id);
  assert.equal(out.length, 2);
  assert.deepEqual(out.map((e) => e.label).sort(), ['No', 'Yes']);
  assert.deepEqual(out.map((e) => e.styleKey).sort(), ['fail', 'pass']);
  assert.ok(Object.values(doc.nodes).some((n) => n.kind === 'start'));
  assert.ok(Object.values(doc.nodes).some((n) => n.kind === 'end'));
});

test('the cloud fallback groups by tier and finds icons', () => {
  const out = fallbackDiagram(PROMPTS.cloud, 'cloud');
  const doc = clean(out.dsl, 'cloud');
  const groups = Object.values(doc.nodes).filter((n) => n.kind === 'group').map((n) => n.text);
  assert.ok(groups.length >= 3, `expected several tiers, got ${groups}`);
  assert.ok(groups.includes('Data'));
  const icons = Object.values(doc.nodes).filter((n) => n.image);
  assert.ok(icons.length >= 3, `expected icons, got ${icons.length}`);
  assert.ok(Object.values(doc.nodes).some((n) => n.meta?.iconWord === 'postgres'));
  assert.ok(Object.values(doc.nodes).some((n) => n.meta?.iconWord === 'redis'));
});

test('icon words are matched from the longest phrase down', () => {
  assert.equal(iconWordFor('Postgres database'), 'postgres');
  assert.equal(iconWordFor('AWS Lambda handler'), 'aws-lambda');
  assert.equal(iconWordFor('Redis cache'), 'redis');
  assert.equal(iconWordFor('zzqq wobble'), undefined);
});

test('the sequence fallback finds participants and orders the messages', () => {
  const { actors, messages } = sequenceSteps(PROMPTS.sequence);
  assert.ok(actors.length >= 3, `expected several participants, got ${actors}`);
  assert.ok(messages.length >= 4);
  const doc = clean(fallbackDiagram(PROMPTS.sequence, 'sequence').dsl, 'sequence');
  const ys = Object.values(doc.edges).map((e) => e.from.point.y);
  for (let i = 1; i < ys.length; i++) assert.ok(ys[i] > ys[i - 1], 'messages descend the page');
  assert.ok(Object.values(doc.nodes).some((n) => n.kind === 'lifeline'));
  assert.ok(Object.values(doc.edges).some((e) => e.styleKey === 'return'), 'a reply is styled as a return');
});

test('the ERD fallback reads "has many", "belongs to" and "vice versa"', () => {
  const { tables, rels } = erdRelations(`A customer has many orders.
An order has many line items.
A line item belongs to a product.
Products have many tags and vice versa.`);
  const names = [...tables.keys()];
  assert.ok(names.includes('customers'));
  assert.ok(names.includes('orders'));
  assert.ok(names.includes('line_items'));
  assert.ok(names.includes('products'));
  assert.ok(names.some((n) => n.includes('tag')), `no join or tag table in ${names}`);
  assert.ok(rels.some((r) => r.from === 'orders' && r.to === 'customers' && r.column === 'customer_id'));
  assert.ok(rels.some((r) => r.from === 'line_items' && r.to === 'orders'));
  const doc = clean(fallbackDiagram(PROMPTS.erd, 'erd').dsl, 'erd');
  for (const e of Object.values(doc.edges)) {
    assert.equal(e.style.start, 'crowMany');
    assert.equal(e.style.end, 'crowOne');
  }
});

test('an unreadable prompt still produces a skeleton rather than nothing', async () => {
  for (const mode of DSL_MODES) {
    const out = await generateDiagram({ prompt: '???', mode });
    const doc = clean(out.dsl, mode);
    assert.ok(Object.keys(doc.nodes).length >= 2, `${mode} produced nothing`);
    assert.ok(out.notes.some((n) => /skeleton|without a model|no model/i.test(n)));
  }
});

test('titles come from the first line, without its list marker', () => {
  assert.equal(titleOf('1. Receive the order\n2. Ship it', 'X'), 'Receive the order');
  assert.equal(titleOf('- draw a login flow', 'X'), 'Login flow');
  assert.equal(titleOf('42\nmore', 'Flowchart'), 'Flowchart');
  assert.equal(titleOf('', 'Flowchart'), 'Flowchart');
  assert.ok(titleOf('a'.repeat(200), 'X').length <= 64);
});

// ───────────────────────────────────────────── the model path
const chatReturning = (...replies) => {
  const queue = [...replies];
  const seen = [];
  const fn = async (system, user) => {
    seen.push({ system, user });
    const next = queue.shift();
    return next === undefined ? { ok: false, code: 'empty', message: 'no more replies' } : next;
  };
  fn.seen = seen;
  return fn;
};

test('a good model reply is used verbatim, after being parsed', async () => {
  const dsl = 'title: From the model\nmode: flowchart\n\na "Step one" [shape: start]\nb "Step two"\n\na > b\n';
  const chat = chatReturning({ ok: true, text: '```\n' + dsl + '```' });
  const out = await generateDiagram({ prompt: 'anything', mode: 'flowchart', chat });
  assert.equal(out.source, 'model');
  assert.equal(out.dsl.trim(), dsl.trim());
  const doc = clean(out.dsl, 'model');
  assert.equal(doc.title, 'From the model');
  assert.equal(chat.seen.length, 1);
  assert.match(chat.seen[0].system, /flowchart/i);
});

test('the model is told about the language and the mode it is drawing', async () => {
  for (const mode of DSL_MODES) {
    assert.match(MODE_SPECS[mode].system, /The diagram language:/);
    assert.match(MODE_SPECS[mode].system, new RegExp(`mode: ${mode}`));
  }
  assert.match(MODE_SPECS.erd.system, /pk id/);
  assert.match(MODE_SPECS.cloud.system, /icon/);
  assert.match(MODE_SPECS.sequence.system, /participant/i);
});

test('a reply that does not parse is retried with the diagnostics, then succeeds', async () => {
  const bad = 'title: Broken\nmode: flowchart\n\na >\n@@@\n';
  const good = 'mode: flowchart\n\na "One"\nb "Two"\n\na > b\n';
  const chat = chatReturning({ ok: true, text: bad }, { ok: true, text: good });
  const out = await generateDiagram({ prompt: 'p', mode: 'flowchart', chat });
  assert.equal(out.source, 'model');
  assert.equal(chat.seen.length, 2);
  assert.match(chat.seen[1].user, /could not be parsed/);
  assert.match(chat.seen[1].user, /line 4/);
  assert.equal(out.attempts.length, 2);
  assert.ok(out.attempts[0].errors.length > 0);
});

test('a model that keeps failing hands over to the deterministic builder', async () => {
  const chat = chatReturning(
    { ok: true, text: 'here you go: @@@ nope @@@' },
    { ok: true, text: 'still nonsense !!!' },
  );
  const out = await generateDiagram({ prompt: PROMPTS.flowchart, mode: 'flowchart', chat });
  assert.equal(out.source, 'deterministic');
  assert.equal(chat.seen.length, 2);
  assert.ok(out.notes.some((n) => /did not parse/i.test(n)));
  const doc = clean(out.dsl, 'fallback');
  assert.ok(Object.keys(doc.nodes).length >= 4);
});

test('an unreachable model falls back immediately and says why', async () => {
  const chat = chatReturning({ ok: false, code: 'offline', message: 'connection refused' });
  const out = await generateDiagram({ prompt: PROMPTS.cloud, mode: 'cloud', chat });
  assert.equal(out.source, 'deterministic');
  assert.ok(out.notes.some((n) => /offline/.test(n) && /connection refused/.test(n)));
});

test('a reply with only one shape is not accepted as a diagram', async () => {
  const chat = chatReturning({ ok: true, text: 'mode: flowchart\n\nlonely\n' });
  const out = await generateDiagram({ prompt: PROMPTS.flowchart, mode: 'flowchart', chat, retries: 0 });
  assert.equal(out.source, 'deterministic');
});

test('fenced, prefixed and bare replies all yield the same source', () => {
  const body = 'mode: flowchart\na\nb\na > b';
  assert.equal(extractDsl('```\n' + body + '\n```'), body);
  assert.equal(extractDsl('```eraser\n' + body + '\n```'), body);
  assert.equal(extractDsl('Sure! Here is your diagram:\n\n' + body), body);
  assert.equal(extractDsl(body), body);
});
