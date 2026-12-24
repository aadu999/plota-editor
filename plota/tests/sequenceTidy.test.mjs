/**
 * Tidy Up on a document whose structure a graph layout cannot express.
 *
 * The reported defect: pressing Tidy on the OAuth sequence template re-stacked
 * the four actor heads into a cluster while the lifelines and all twelve
 * message arrows stayed exactly where they were — messages pointing at nothing
 * and lifelines hanging off empty space.
 *
 * The cause is structural, not a bad score. `dsl/build.ts` pins every sequence
 * message to two absolute points rather than to nodes, so `graphOfDoc` drops
 * all twelve edges; the lifelines are in `SKIP_KINDS` so they never reach the
 * engine either. What the engine actually receives is four unconnected boxes,
 * and with nothing to rank by it clusters them.
 *
 * So the fix is not a better algorithm. `layout/structured.ts` recognises the
 * two rigid document kinds, refuses by default (which is what keeps a caller
 * that can only write node positions from shredding one), and gives a sequence
 * diagram a tidy built out of its own structure when the caller can commit the
 * connector geometry too.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  REFUSAL, applyLayoutTo, detectStructure, layoutDoc, sequenceTidy, DEFAULT_SPACING,
} from '../src/layout/index.ts';
import { TEMPLATES } from '../src/dsl/templates.ts';
import { codeToDoc } from '../src/dsl/index.ts';

const docOf = (id) => codeToDoc(TEMPLATES.find((t) => t.id === id).code).doc;
const SEQUENCES = ['auth-sequence', 'iot-provisioning'];
const boxes = (doc) =>
  Object.fromEntries(Object.values(doc.nodes).map((n) => [n.id, [n.x, n.y, n.w, n.h]]));
const ends = (doc) =>
  Object.fromEntries(Object.values(doc.edges).map((e) => [e.id,
    [e.from.point?.x ?? e.from.node, e.from.point?.y ?? '', e.to.point?.x ?? e.to.node, e.to.point?.y ?? '']]));
const lifelineXs = (doc) =>
  Object.values(doc.nodes).filter((n) => n.kind === 'lifeline').map((n) => n.x + n.w / 2);
/** every message endpoint sits on some lifeline — the invariant the defect broke */
const orphanMessages = (doc) => {
  const cx = lifelineXs(doc);
  return Object.values(doc.edges).filter((e) =>
    [e.from, e.to].some((end) => end.point && !cx.some((c) => Math.abs(c - end.point.x) < 2)),
  ).map((e) => e.id);
};

// ─────────────────────────────────────────── the structure is recognised

test('a sequence diagram and a figure page are recognised; an ERD is not', () => {
  for (const id of SEQUENCES) assert.equal(detectStructure(docOf(id)), 'sequence');
  assert.equal(detectStructure(docOf('ecommerce-erd')), null);
  assert.equal(detectStructure(docOf('microservices-queue')), null);
  const fig = codeToDoc('mode: figure\nplane p "EDGE" {\n  card a "A" [body: "one"]\n  card b "B" [body: "two"]\n}\n').doc;
  assert.equal(detectStructure(fig), 'figure');
});

// ─────────────────────────────────────────── the defect itself

test('Tidy no longer scatters a sequence diagram: the OAuth actors stay in their row', () => {
  for (const id of SEQUENCES) {
    const doc = docOf(id);
    const before = boxes(doc);
    const result = layoutDoc(doc, {
      algorithm: 'auto', preserveIntent: true, respectLocks: true, containerAware: true,
      structured: 'rebuild',
    });
    applyLayoutTo(doc, result);
    assert.deepEqual(boxes(doc), before, `${id}: an already-tidy sequence diagram was rearranged`);
    assert.equal(result.strategy, 'unchanged');
    assert.equal(result.hints.structure, 'sequence');
    // the actual regression: four heads, one y, left-to-right, each over its line
    const actors = Object.values(doc.nodes).filter((n) => n.kind === 'actor' || n.kind === 'person');
    assert.equal(new Set(actors.map((a) => a.y)).size, 1, `${id}: the heads left their shared row`);
    assert.deepEqual(orphanMessages(doc), []);
  }
});

test('with no opt-in the engine refuses a structured document rather than wrecking it', () => {
  for (const id of SEQUENCES) {
    const doc = docOf(id);
    const before = { nodes: boxes(doc), edges: ends(doc) };
    // this is the shape of the call `ai/copilotStore.ts` makes: it can write
    // node positions but not connector endpoints, so it must never be handed a
    // plan that moves the actors
    const result = layoutDoc(doc, { algorithm: 'auto', preserveIntent: true });
    assert.equal(result.refusal, REFUSAL.sequence);
    assert.equal(result.strategy, 'unchanged');
    assert.equal(result.moved, 0);
    // a refusal still returns a placement for every shape: an empty `positions`
    // is read by that caller as "fall back to the layered guess"
    assert.ok(result.positions.length >= 4, 'a refusal returned no placements');
    assert.deepEqual(applyLayoutTo(doc, result), []);
    assert.deepEqual({ nodes: boxes(doc), edges: ends(doc) }, before);
  }
});

test('a figure page is refused too — it is typeset, not arranged', () => {
  const doc = codeToDoc(`mode: figure
title: Production Architecture Context
plane edge "EDGE  /  Plota" [accent: blue] {
  card a "Sensors" [body: "CAN HS, sensor inputs"]
  card b "Secure Boot" [body: "HABv4 chain of trust"]
}
`).doc;
  const before = boxes(doc);
  for (const structured of [undefined, 'rebuild']) {
    const result = layoutDoc(doc, { algorithm: 'auto', structured });
    assert.equal(result.refusal, REFUSAL.figure);
    assert.deepEqual(applyLayoutTo(doc, result), []);
  }
  assert.deepEqual(boxes(doc), before);
});

// ─────────────────────────────────────────── the tidy it does do

test('a dragged actor is put back, and its lifeline and messages come with it', () => {
  const doc = docOf('auth-sequence');
  const home = boxes(doc);
  const homeEnds = ends(doc);
  doc.nodes.idp.x += 120;
  doc.nodes.idp.y += 40;

  const result = layoutDoc(doc, { algorithm: 'auto', structured: 'rebuild' });
  assert.equal(result.strategy, 'tidied');
  applyLayoutTo(doc, result);
  assert.deepEqual(boxes(doc), home, 'the column did not return to its own lifeline');
  assert.deepEqual(ends(doc), homeEnds, 'the messages did not come back with it');
});

test('re-ordering the cast carries every lifeline and message endpoint across', () => {
  const doc = docOf('auth-sequence');
  const idpHome = doc.nodes.idp.x;
  const apiHome = doc.nodes.api.x;
  doc.nodes.idp.x = apiHome;
  doc.nodes.api.x = idpHome;

  const result = layoutDoc(doc, { algorithm: 'auto', structured: 'rebuild' });
  assert.ok((result.edges ?? []).length > 0, 'no message endpoints were carried');
  applyLayoutTo(doc, result);

  assert.equal(doc.nodes.idp.x, apiHome);
  assert.equal(doc.nodes.api.x, idpHome);
  // each lifeline is centred under its own head, and no message is orphaned
  for (const id of ['user', 'app', 'idp', 'api']) {
    const a = doc.nodes[id];
    const l = doc.nodes[`${id}__life`];
    assert.equal(Math.round(l.x + l.w / 2), Math.round(a.x + a.w / 2), `${id}: lifeline left its head`);
  }
  assert.deepEqual(orphanMessages(doc), []);
  // the conversation's reading order is untouched: same rows, same order
  const rows = Object.values(doc.edges).map((e) => e.from.point.y);
  assert.deepEqual(rows, [...rows].sort((x, y) => x - y));
});

test('the tidy is idempotent and never inflates the diagram', () => {
  for (const id of SEQUENCES) {
    const doc = docOf(id);
    const width = () => Math.max(...Object.values(doc.nodes).map((n) => n.x + n.w));
    const w0 = width();
    doc.nodes[Object.keys(doc.nodes).find((k) => doc.nodes[k].kind === 'actor')].x += 64;
    for (let i = 0; i < 4; i++) applyLayoutTo(doc, layoutDoc(doc, { structured: 'rebuild' }));
    assert.equal(width(), w0, `${id}: repeated tidies changed the diagram's width`);
    assert.deepEqual(orphanMessages(doc), []);
    // and a further run has nothing left to do
    assert.equal(layoutDoc(doc, { structured: 'rebuild' }).moved, 0);
  }
});

// ─────────────────────────────────────────── locks

test('a locked actor anchors the grid; one the pitch cannot reach refuses', () => {
  const anchored = docOf('auth-sequence');
  const home = boxes(anchored);
  anchored.nodes.app.locked = true;
  anchored.nodes.idp.x += 90;
  const ok = layoutDoc(anchored, { structured: 'rebuild' });
  assert.equal(ok.refusal, undefined);
  applyLayoutTo(anchored, ok);
  assert.deepEqual(boxes(anchored), home);

  const stuck = docOf('auth-sequence');
  stuck.nodes.app.locked = true;
  stuck.nodes.app.x += 37;
  const before = boxes(stuck);
  const refused = layoutDoc(stuck, { structured: 'rebuild' });
  assert.match(refused.refusal ?? '', /locked/);
  assert.deepEqual(applyLayoutTo(stuck, refused), []);
  assert.deepEqual(boxes(stuck), before, 'a locked actor was dragged anyway');
});

// ─────────────────────────────────────────── the plain-data entry point

test('sequenceTidy declines a diagram with fewer than two lifelines', () => {
  const doc = docOf('auth-sequence');
  for (const id of ['app__life', 'idp__life', 'api__life']) delete doc.nodes[id];
  const plan = sequenceTidy(doc, DEFAULT_SPACING);
  assert.deepEqual(plan.positions, []);
  assert.equal(plan.moved, 0);
});

// ─────────────────────────────────────────── nothing else changed

test('the documents the engine should lay out are still laid out', () => {
  for (const t of TEMPLATES) {
    const doc = docOf(t.id);
    const result = layoutDoc(doc, { algorithm: 'auto', preserveIntent: true, structured: 'rebuild' });
    if (detectStructure(doc)) continue;
    assert.equal(result.refusal, undefined, `${t.id} was refused`);
    assert.equal(result.hints.structure, undefined, `${t.id} was treated as structured`);
  }
});
