/**
 * "the copilot always fails — The model's JSON failed validation 2 time(s);
 * falling back to the rule-based planner."
 *
 * That sentence was the *whole* account. `planEdit` had already captured the
 * exact validation errors and the raw reply in `attempts` — 800 characters of
 * it — and then told the user a number. Fourteen op names, every id in the
 * document and every shape kind could each have been the rule that fired, and
 * nothing said which. Every report of this bug therefore arrived with nothing
 * to act on, including the one this work started from.
 *
 * The panel renders `PlanOutcome.notes` line by line (CopilotPanel.tsx), so
 * putting the errors there is what puts them in front of the user.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { planEdit, attemptNotes } from '../src/ai/copilot.ts';
import { messyDoc, tidyDoc } from '../src/ai/fixtures.ts';

const recorded = (...replies) => {
  const calls = [];
  const fn = async (system, user) => {
    calls.push({ system, user });
    const next = replies[Math.min(calls.length - 1, replies.length - 1)];
    return typeof next === 'string' ? { ok: true, text: next } : next;
  };
  fn.calls = calls;
  return fn;
};

/** A plan that is well-formed JSON and still wrong: it names shapes that do not exist. */
const HALLUCINATED = '{"note":"linking them up","ops":['
  + '{"op":"connect","args":{"from":"n_start","to":"n_payment_gateway"}},'
  + '{"op":"connect","args":{"from":"n_payment_gateway","to":"n_ledger"}}]}';

test('the notes name the rule that fired, not just how many times it fired', async () => {
  const out = await planEdit({ doc: messyDoc(), instruction: 'tidy the layout', chat: recorded(HALLUCINATED), retries: 1 });
  const notes = out.notes.join('\n');
  assert.equal(out.source, 'deterministic');
  assert.match(notes, /failed validation 2 time\(s\)/);
  // the part that was missing
  assert.match(notes, /unknown node id "n_payment_gateway"/);
  assert.match(notes, /unknown node id "n_ledger"/);
  assert.match(notes, /Attempt 1 was rejected — 3 problems/);
  assert.match(notes, /Attempt 2 was rejected/);
});

test('the notes quote what the model actually sent, so it can be pasted into a report', async () => {
  const out = await planEdit({ doc: messyDoc(), instruction: 'wire up payments', chat: recorded(HALLUCINATED) });
  const quoted = out.notes.find((n) => n.startsWith('It sent:'));
  assert.ok(quoted, 'the raw reply is shown');
  assert.match(quoted, /"op":"connect"/);
});

test('a reply with no JSON at all says so, rather than "expected an array of operations"', async () => {
  const chat = recorded('I would be happy to help! Which part of the diagram did you want changed?');
  const out = await planEdit({ doc: messyDoc(), instruction: 'tidy the layout', chat });
  const notes = out.notes.join('\n');
  assert.match(notes, /no JSON was found in the answer at all/);
  assert.doesNotMatch(notes, /expected an array of operations/);
});

test('a long list of problems is cut, never silently emptied', () => {
  const errors = Array.from({ length: 40 }, (_, i) => `ops[${i}].to: unknown node id "x${i}"`);
  const [head] = attemptNotes([{ raw: '{"ops":[]}', errors }]);
  assert.match(head, /40 problems/);
  assert.match(head, /unknown node id "x0"/);
  assert.match(head, /…and 34 more/);
});

test('a very long reply is excerpted rather than dumped whole', () => {
  const raw = `{"ops":[${'"pad",'.repeat(400)}]}`;
  const lines = attemptNotes([{ raw, errors: ['ops: the plan is empty'] }]);
  const sent = lines.find((l) => l.startsWith('It sent:'));
  assert.ok(sent.length < 300, `${sent.length} characters is a note, not a dump`);
  assert.match(sent, /…$/);
});

test('an attempt with no recorded problem still produces a line, not silence', () => {
  const lines = attemptNotes([{ raw: '', errors: [] }]);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /no specific problem was recorded/);
});

test('nothing is added to the notes when the model succeeds', async () => {
  const good = '{"ops":[{"op":"add_node","args":{"kind":"process","text":"New step"}}]}';
  const out = await planEdit({ doc: tidyDoc(), instruction: 'add a step', chat: recorded(good) });
  assert.equal(out.source, 'model');
  assert.deepEqual(out.attempts, []);
  assert.doesNotMatch(out.notes.join('\n'), /rejected|failed validation/);
});
