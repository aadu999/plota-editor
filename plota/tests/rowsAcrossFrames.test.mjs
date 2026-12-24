// ROWS-ACROSS: a composite state's final state and the state beside the frame
// were laid out 11 px off one row (the critique's near-miss, on a correct
// state diagram). Shapes side by side in different frames now share the row.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as C from './mermaidCorpus.mjs';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { critiqueDoc } from '../src/ai/critique.ts';
import { snapAcross } from '../src/layout/seat.ts';

test('the state diagram has no shapes almost on a row', () => {
  const r = mermaidToDoc(C.STATE_DIAGRAM);
  assert.ok(r.ok);
  const near = critiqueDoc(r.doc).filter((f) => f.rule === 'near-miss-alignment').map((f) => f.title);
  assert.deepEqual(near, []);
});

const P = (id, x, y, w = 40, h = 40) => ({ id, x, y, w, h });
const inp = (boxes, parents) => ({
  placed: new Map(boxes.map((b) => [b.id, b])),
  parent: (id) => parents[id],
  isFrame: (id) => id.startsWith('F'),
  pad: 10, head: 0,
});

test('snapAcross puts a framed shape and its neighbour outside on one row', () => {
  const out = snapAcross(inp([P('F', 0, 0, 100, 200), P('a', 30, 100), P('b', 200, 111), P('c', 300, 111)], { a: 'F' }));
  const cy = (id) => out.get(id).y + out.get(id).h / 2;
  assert.equal(cy('a'), cy('b'));
  assert.equal(cy('b'), cy('c'), 'shapes on the line move with it');
  assert.equal(cy('b'), 131, 'the line most members are on');
});

test('snapAcross moves the other members when the majority cannot move', () => {
  // `a` cannot go down 11 px: it would leave its frame's content
  const out = snapAcross(inp([P('F', 0, 0, 100, 150), P('a', 30, 100), P('b', 200, 111), P('c', 300, 111)], { a: 'F' }));
  assert.equal(out.get('a').y, 100);
  assert.equal(out.get('b').y, 100);
  assert.equal(out.get('c').y, 100);
});

test('snapAcross leaves siblings, stacked shapes and wide gaps alone', () => {
  const boxes = [P('a', 0, 100), P('b', 200, 115), P('F', 400, 0, 100, 400), P('d', 430, 300), P('e', 30, 330)];
  const out = snapAcross(inp(boxes, { d: 'F' }));
  for (const b of boxes) assert.deepEqual(out.get(b.id), b, b.id);
});
