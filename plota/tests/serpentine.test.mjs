/**
 * Snaking a long flow through a grid.
 *
 * Reported as "plota is plotting wrong diagrams if mermaid is pasted", with
 * a screenshot beside the competing renderer's drawing of the same source. The
 * chart was a `graph LR` authentication flow: eight nodes, eight ranks, 1673 ×
 * 166 — an aspect of 10.08, where stock Mermaid managed 6.4 and the renderer
 * we were compared with managed 2.7.
 *
 * The first answer was `ribbon.ts`, which wrapped the ranks into bands the way
 * text wraps. It fixed the number and not the drawing, because a wrapped band
 * begins again at the left margin and the connector into it has to fly the
 * whole band width backwards. The second is this: consecutive ranks stack into
 * one *column* instead, so the wrap is a short hop between two side-by-side
 * cells.
 *
 * The reference throughout is the competing renderer's own output, read off
 * the screenshot as a lattice. Its five box centres sit at x ∈ {510, 767, 978,
 * 1180, 1390} and its two at y ∈ {433, 668}, and all ten edges are unit steps
 * on that 5 × 2 lattice. Reproducing it is the test.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { chunkRanks, rowCounts, snake, snakeRows } from '../src/layout/serpentine.ts';
import { forwardFraction, rankCountOf, ranksOf } from '../src/layout/ranks.ts';
import { mermaidToDoc } from '../src/io/mermaid.ts';

const AUTH = `---
title: User authentication flow
---
graph LR
    User[User] --> Login[Login Page]
    Login --> Creds{Valid Credentials?}
    Creds -->|No| Login
    Creds -->|Yes| MFA{MFA Enabled?}
    MFA -->|No| Session[Create Session]
    MFA -->|Yes| Code[Enter MFA Code]
    Code --> Verify{Code Valid?}
    Verify -->|No| Code
    Verify -->|Yes| Session
    Session --> Dashboard[Dashboard]`;

/** A row of boxes on one rank each, `n` ranks long. */
const strip = (n, w = 120, h = 60, gap = 80) =>
  Array.from({ length: n }, (_, i) => ({ id: `n${i}`, x: i * (w + gap), y: 0, w, h }));

const bbox = (list) => ({
  w: Math.max(...list.map((p) => p.x + p.w)) - Math.min(...list.map((p) => p.x)),
  h: Math.max(...list.map((p) => p.y + p.h)) - Math.min(...list.map((p) => p.y)),
});

// ───────────────────────────────────────────── the snake rule

test('a column continues from the row the column before it left from', () => {
  // This is the whole rule, and it is what keeps the transition between two
  // columns a sideways hop rather than a diagonal across the drawing.
  assert.deepEqual(snakeRows([2, 2, 2, 2], 2), [[0, 1], [1, 0], [0, 1], [1, 0]]);
  assert.deepEqual(snakeRows([3, 3, 3], 3), [[0, 1, 2], [2, 1, 0], [0, 1, 2]]);
});

test('a ragged column never visits a row twice', () => {
  // A direction that flips at the boundary bounces off it mid-column and
  // visits one row twice, which silently drops a rank because two ranks then
  // claim the same cell. Columns (2,3,3) in a three-row grid is the smallest
  // case: the first column ends on row 1 and there is no contiguous run of
  // three starting there.
  for (const columns of [[2, 3, 3], [1, 2, 2, 2, 1], [1, 3, 3, 1], [3, 1, 3], [2, 1, 2, 3]]) {
    const rows = Math.max(...columns);
    const out = snakeRows(columns, rows);
    assert.equal(out.length, columns.length);
    out.forEach((run, i) => {
      assert.equal(run.length, columns[i], `column ${i} lost a rank`);
      assert.equal(new Set(run).size, run.length, `column ${i} visits a row twice`);
      assert.ok(run.every((r) => r >= 0 && r < rows), `column ${i} left the grid`);
      // contiguous, in one direction
      const step = run.length > 1 ? run[1] - run[0] : 1;
      assert.ok(Math.abs(step) === 1 || run.length === 1);
      run.forEach((r, k) => assert.equal(r, run[0] + step * k, `column ${i} is not one run`));
    });
  }
});

test('every rank lands in exactly one cell, at every shape of grid', () => {
  for (let n = 4; n <= 20; n++) {
    for (let rows = 2; rows <= 6; rows++) {
      for (let first = 1; first <= rows; first++) {
        const columns = chunkRanks(n, rows, first);
        assert.equal(columns.reduce((a, b) => a + b, 0), n,
          `${n} ranks, ${rows} rows, first ${first}: chunking lost a rank`);
        const cells = new Set();
        snakeRows(columns, rows).forEach((run, col) => {
          for (const r of run) {
            const key = `${col},${r}`;
            assert.ok(!cells.has(key), `${n}/${rows}/${first}: two ranks in cell ${key}`);
            cells.add(key);
          }
        });
        assert.equal(cells.size, n);
      }
    }
  }
});

// ───────────────────────────────────────────── the geometry

test('a snake keeps every node it was given', () => {
  const items = strip(9);
  for (let rows = 2; rows <= 5; rows++) {
    for (let first = 1; first <= rows; first++) {
      const s = snake({ items, axis: 'x', gapAlong: 80, gapAcross: 80 }, rows, first);
      assert.equal(s.items.length, items.length);
      assert.deepEqual(
        [...s.items.map((p) => p.id)].sort(),
        [...items.map((p) => p.id)].sort(),
      );
    }
  }
});

test('a snake turns a strip the short way round', () => {
  const items = strip(10);
  const before = bbox(items);
  const s = snake({ items, axis: 'x', gapAlong: 80, gapAcross: 80 }, 2, 2);
  const after = bbox(s.items);
  assert.ok(after.w < before.w, 'the drawing should get narrower');
  assert.ok(after.h > before.h, 'and taller');
  assert.equal(s.cols, 5, '10 ranks two at a time is five columns');
  assert.equal(s.rows, 2);
});

test('rows line up across columns', () => {
  // Packing each column independently saves a few pixels and costs the
  // alignment that is the only thing making a snake legible.
  const items = strip(12);
  const s = snake({ items, axis: 'x', gapAlong: 80, gapAcross: 80 }, 3, 3);
  const byRow = new Map();
  for (const p of s.items) {
    const r = s.rowOf.get(p.id);
    if (!byRow.has(r)) byRow.set(r, []);
    byRow.get(r).push(p.y);
  }
  for (const [r, ys] of byRow) {
    assert.equal(new Set(ys).size, 1, `row ${r} is not on one line: ${ys}`);
  }
});

test('no two nodes overlap after snaking', () => {
  const items = strip(11, 140, 70, 60);
  const s = snake({ items, axis: 'x', gapAlong: 60, gapAcross: 60 }, 3, 2);
  for (let i = 0; i < s.items.length; i++) {
    for (let j = i + 1; j < s.items.length; j++) {
      const a = s.items[i], b = s.items[j];
      const hit = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
      assert.ok(!hit, `${a.id} overlaps ${b.id}`);
    }
  }
});

test('one column is not a snake', () => {
  const items = strip(3);
  const s = snake({ items, axis: 'x', gapAlong: 80, gapAcross: 80 }, 4, 4);
  assert.equal(s.cols, 1);
  assert.deepEqual(s.items.map((p) => p.x), items.map((p) => p.x), 'nothing should move');
});

test('rowCounts declines to reshape a chart too short to need it', () => {
  assert.deepEqual(rowCounts(3), []);
  assert.ok(rowCounts(8).includes(2));
  assert.ok(rowCounts(8).every((r) => r >= 2 && r < 8));
});

// ───────────────────────────────────────────── ranks read off the placement

test('two nodes on one rank are one rank, whatever their widths', () => {
  // `layered` centres each node inside its rank band, so a wide node and a
  // narrow node on the same rank have leading edges several pixels apart.
  // Reading the leading edge called that two ranks — and on the reported
  // charts an 8-rank flow read as 5 and a 14-node flow as 7 against 4 real
  // columns, which then drove the whole arrangement search.
  const items = [
    { id: 'a', x: 0, y: 0, w: 120, h: 60 },
    // same rank as `a`: centres equal at 60, leading edges 15 apart
    { id: 'b', x: 15, y: 100, w: 90, h: 60 },
    { id: 'c', x: 200, y: 0, w: 120, h: 60 },
  ];
  const r = ranksOf(items, 'x');
  assert.equal(r.get('a'), r.get('b'), 'a and b share a rank');
  assert.notEqual(r.get('a'), r.get('c'), 'c does not');
  assert.equal(rankCountOf(items, 'x'), 2);
});

test('the rank count of a real chart is its column count', () => {
  const items = strip(6);
  assert.equal(rankCountOf(items, 'x'), 6);
  assert.equal(rankCountOf([], 'x'), 0);
});

// ───────────────────────────────────────────── reading order

test('reading order counts the edges that stopped reading, not only the ones that turned', () => {
  // An edge that has gone purely vertical in a `graph LR` is not neutral. An
  // earlier version skipped it as "neither with the flow nor against", which
  // is how a five-row stack of vertical connectors scored a perfect 1.00.
  const items = [
    { id: 'a', x: 0, y: 0, w: 100, h: 60 },
    { id: 'b', x: 0, y: 100, w: 100, h: 60 },   // directly below a
    { id: 'c', x: 200, y: 0, w: 100, h: 60 },   // to the right of a
  ];
  assert.equal(forwardFraction(items, [{ from: 'a', to: 'b' }], 'x', 1), 0,
    'a purely vertical edge advances nothing in an LR chart');
  assert.equal(forwardFraction(items, [{ from: 'a', to: 'c' }], 'x', 1), 1);
  assert.equal(forwardFraction(items, [{ from: 'c', to: 'a' }], 'x', 1), 0);
  assert.equal(forwardFraction(items, [{ from: 'c', to: 'a' }], 'x', -1), 1,
    'an RL chart reads the other way');
  assert.equal(forwardFraction(items, [], 'x', 1), 1, 'no edges is not a failure');
});

test('reading order falls as rows rise', () => {
  // This is the property that makes it usable as an objective: every extra row
  // converts a step along the author's axis into a step across it.
  const items = strip(8);
  const edges = Array.from({ length: 7 }, (_, i) => ({ from: `n${i}`, to: `n${i + 1}` }));
  const read = [2, 3, 4].map((rows) =>
    forwardFraction(snake({ items, axis: 'x', gapAlong: 80, gapAcross: 80 }, rows, rows).items,
      edges, 'x', 1));
  assert.ok(read[0] > read[1], `two rows (${read[0]}) should read better than three (${read[1]})`);
  assert.ok(read[1] >= read[2], `three (${read[1]}) at least as well as four (${read[2]})`);
});

// ───────────────────────────────────────────── the reported chart, end to end

// The serpentine is a pass of the legacy constructor: these pin it (A0 PR 7.2 judges the
// compiler's constructor against it on every import, `layout/compiler/production.ts`).
const LEGACY = { construct: 'legacy' };

test('the reported chart comes out as five columns of two rows', () => {
  const r = mermaidToDoc(AUTH, LEGACY);
  assert.ok(r.ok);
  const ns = Object.values(r.doc.nodes);
  assert.equal(ns.length, 8);

  const cx = (n) => n.x + n.w / 2;
  const cy = (n) => n.y + n.h / 2;
  const cols = [...new Set(ns.map(cx))].sort((a, b) => a - b);
  const rows = [...new Set(ns.map(cy))].sort((a, b) => a - b);
  assert.equal(cols.length, 5, `expected five columns, got ${cols.length}`);
  assert.equal(rows.length, 2, `expected two rows, got ${rows.length}`);

  const at = {};
  for (const n of ns) at[n.text] = [cols.indexOf(cx(n)), rows.indexOf(cy(n))];
  // the competing renderer's lattice, read off its own output
  assert.deepEqual(at['User'], [0, 0]);
  assert.deepEqual(at['Login Page'], [1, 0]);
  assert.deepEqual(at['Valid Credentials?'], [1, 1]);
  assert.deepEqual(at['MFA Enabled?'], [2, 1]);
  assert.deepEqual(at['Enter MFA Code'], [2, 0]);
  assert.deepEqual(at['Code Valid?'], [3, 0]);
  assert.deepEqual(at['Create Session'], [3, 1]);
  assert.deepEqual(at['Dashboard'], [4, 1]);
});

test('every edge of the reported chart is a unit step on that lattice', () => {
  // The property that makes the drawing readable, stated directly: no
  // connector skips a column or a row, so none of them has anything to cross.
  const r = mermaidToDoc(AUTH, LEGACY);
  const ns = Object.values(r.doc.nodes);
  const cols = [...new Set(ns.map((n) => n.x + n.w / 2))].sort((a, b) => a - b);
  const rows = [...new Set(ns.map((n) => n.y + n.h / 2))].sort((a, b) => a - b);
  const cell = new Map(ns.map((n) => [n.id,
    [cols.indexOf(n.x + n.w / 2), rows.indexOf(n.y + n.h / 2)]]));

  const far = [];
  for (const e of Object.values(r.doc.edges)) {
    const a = cell.get(e.from.node);
    const b = cell.get(e.to.node);
    if (!a || !b) continue;
    const d = Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]);
    if (d !== 1) far.push(`${e.from.node}→${e.to.node} is ${d} steps`);
  }
  assert.deepEqual(far, [], `\n  ${far.join('\n  ')}`);
});

test('the chart stays left-to-right, because its author said so', () => {
  const r = mermaidToDoc(AUTH, LEGACY);
  const ns = Object.values(r.doc.nodes);
  const w = Math.max(...ns.map((n) => n.x + n.w)) - Math.min(...ns.map((n) => n.x));
  const h = Math.max(...ns.map((n) => n.y + n.h)) - Math.min(...ns.map((n) => n.y));
  assert.ok(w > h, `a graph LR must not come out portrait — got ${w}x${h}`);
  // An earlier revision scored aspect as max(w/h, h/w), which cannot tell the
  // two apart, and produced 585x686 for this source.
  assert.ok(w / h <= 6, `and must not run off the page — got ${(w / h).toFixed(2)}`);
});

test('a short chart is left alone', () => {
  // Four nodes at 13:1 are perfectly readable left to right, and snaking them
  // two-by-two costs the reader the one thing a short chain has going for it.
  const r = mermaidToDoc('flowchart LR\n  A[Alpha] --> B[Bravo] --> C[Charlie] --> D[Delta]');
  const ns = Object.values(r.doc.nodes);
  assert.equal(new Set(ns.map((n) => n.y)).size, 1, 'four nodes should stay on one line');
});

test('a chart with frames is never reshaped', () => {
  // `absolute()` places a subgraph's children relative to the frame and both
  // end up in the same map, so moving a rank out from under its frame produces
  // a diagram that is wrong rather than merely wide.
  const r = mermaidToDoc(`flowchart LR
  subgraph Intake
    A[One] --> B[Two] --> C[Three]
  end
  subgraph Work
    D[Four] --> E[Five] --> F[Six]
  end
  C --> D`);
  assert.ok(r.ok);
  for (const n of Object.values(r.doc.nodes)) {
    if (!n.parent) continue;
    const f = r.doc.nodes[n.parent];
    assert.ok(n.x >= f.x && n.y >= f.y && n.x + n.w <= f.x + f.w && n.y + n.h <= f.y + f.h,
      `${n.id} escaped its frame ${n.parent}`);
  }
});
