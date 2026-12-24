// Spine and satellites (layout/macro.ts `spineColumns`): the sections' main
// path along the flow in order, every other section across from the spine
// section it shares most connectors with, feeders before it, the rest after.
import assert from 'node:assert/strict';
import test from 'node:test';
import { spineColumns, macroCandidates } from '../src/layout/macro.ts';

const sec = (id) => ({ id, w: 200, h: 120, kids: [{ id: `${id}_k`, x: 10, y: 10, w: 80, h: 40 }], line: false });
const link = (a, b, n = 1) => Array.from({ length: n }, () => ({ from: `${a}_k`, to: `${b}_k`, a, b }));
const input = (ids, links, entry) => ({
  entry, sections: ids.map(sec), links, order: ids, across: new Map(ids.map((id, i) => [id, i * 100])),
  gapAlong: 80, gapAcross: 40, kidGap: 40, inset: { x0: 16, y0: 40, x1: 16, y1: 16 }, minW: 160, minH: 96,
});

// a pipeline A → B → C → D → S, a loop back D → B (lighter than the flow), training T
// fed by C and feeding B ×2, and a title block X linked to nothing (the entry by source
// order). The spine is the longest path through the forward edges the weighted feedback
// arc set leaves; with B → C ×2 the flow outweighs T → B and stays forward.
const ids = ['X', 'A', 'B', 'C', 'D', 'T', 'S'];
const links = [...link('A', 'B', 2), ...link('B', 'C', 2), ...link('C', 'D'), ...link('D', 'B'),
  ...link('C', 'T'), ...link('T', 'B', 2), ...link('D', 'S')];

test('the main path runs along the flow in order; others sit across from their strongest partner', () => {
  const cols = spineColumns(input(ids, links, 'X'), null);
  assert.ok(cols);
  const spineOf = (col) => col.find((id) => ['A', 'B', 'C', 'D', 'S'].includes(id));
  assert.deepEqual(cols.map(spineOf), ['A', 'B', 'C', 'D', 'S'], 'an entry with no path out does not start the spine');
  const colOf = (id) => cols.findIndex((c) => c.includes(id));
  assert.equal(colOf('T'), colOf('B'), 'T shares three connectors with B, one with C');
  assert.ok(cols[colOf('T')].indexOf('T') < cols[colOf('T')].indexOf('B'), 'a section feeding its spine section sits before it across');
  assert.equal(colOf('X'), 0, 'a section linked to nothing goes at the start');
});

test('it is offered among the arrangement candidates, and deterministic', () => {
  const names = (c) => c.map((x) => x.name);
  const a = macroCandidates(input(ids, links, 'A')), b = macroCandidates(input(ids, links, 'A'));
  assert.ok(names(a).some((n) => n.startsWith('spine')), names(a).join(', '));
  assert.deepEqual(names(a), names(b));
  assert.equal(spineColumns(input(['A', 'B', 'C'], link('A', 'B')), null), null, 'fewer than four sections: nothing to arrange');
});
