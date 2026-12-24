/**
 * Grid occupancy and dynamic expansion (A0 PRs 5.1, 5.3).
 *
 *   1. (5.1) the grid of a solve state, emitted with no edit, gives back every
 *      shape's box within 0.5 px on every diagram; on frameless Mermaid flows
 *      every rank is one line along the flow (the grid is the ranks and the
 *      order within them), and the occupancy is a bijection between shapes
 *      and cells;
 *   2. (5.3) random corridor expansions and line insertions never make two
 *      sibling shapes overlap or put a shape outside its container, keep
 *      every shape's order on both axes, renumber the occupancy consistently,
 *      and undo restores the grid bit for bit;
 *   3. (5.2) corridor traffic estimated from the IR is the brute-force count
 *      of connectors whose ends lie either side of each gap between ranks,
 *      and widening every corridor to P14's width gives each its room
 *      without an overlap; undo restores.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { semanticGraphOfDoc } from '../src/layout/compiler/ir/index.ts';
import { buildSolveState } from '../src/layout/compiler/state/index.ts';
import { buildGrid, copyPlacement, corridorNeeds, estimateTraffic, widenCorridors } from '../src/layout/compiler/placement/index.ts';
import { compilerDiagrams, lcg } from './compilerDiagrams.mjs';

const DIAGRAMS = compilerDiagrams().map((d) => {
  const g = semanticGraphOfDoc(d.doc);
  return { ...d, g, s: buildSolveState(g, d.doc) };
});

/** P1 as `evaluateDoc` counts it: sibling boxes overlapping by > 0.5 px, children outside their container by > 0.5 px. */
function violations(g, p) {
  const byParent = new Map();
  for (const v of g.nodes) {
    const k = v.parent && g.nodeIndex.has(v.parent) ? v.parent : '';
    if (!byParent.has(k)) byParent.set(k, []);
    byParent.get(k).push(v.index);
  }
  const E = 0.5;
  let overlaps = 0, outside = 0;
  for (const list of byParent.values()) {
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j];
      if (Math.min(p.x[a] + p.w[a], p.x[b] + p.w[b]) - Math.max(p.x[a], p.x[b]) > E
        && Math.min(p.y[a] + p.h[a], p.y[b] + p.h[b]) - Math.max(p.y[a], p.y[b]) > E) overlaps++;
    }
  }
  for (const v of g.nodes) {
    const c = v.parent ? g.nodeIndex.get(v.parent) : undefined;
    if (c === undefined) continue;
    if (p.x[v.index] < p.x[c] - E || p.y[v.index] < p.y[c] - E
      || p.x[v.index] + p.w[v.index] > p.x[c] + p.w[c] + E || p.y[v.index] + p.h[v.index] > p.y[c] + p.h[c] + E) outside++;
  }
  return { overlaps, outside };
}

const serial = (grid) => JSON.stringify({ lines: grid.lines, col: [...grid.col], row: [...grid.row], traffic: grid.traffic, ranks: grid.rankOfLine, cells: [...grid.cellOf] });

test('5.1: the grid gives back the placement; on frameless flows its rows are the ranks', () => {
  let shapes = 0, frameless = 0, worst = 0;
  for (const { id, g, s, kind, doc } of DIAGRAMS) {
    const grid = buildGrid(s);
    const p = copyPlacement(s.placement);
    grid.emit(p);
    for (const v of g.nodes) {
      const d = Math.max(Math.abs(p.x[v.index] - s.placement.x[v.index]), Math.abs(p.y[v.index] - s.placement.y[v.index]),
        Math.abs(p.w[v.index] - s.placement.w[v.index]), Math.abs(p.h[v.index] - s.placement.h[v.index]));
      worst = Math.max(worst, d);
      assert.ok(d <= 0.5, `${id}: ${v.id} off by ${d}`);
    }
    // occupancy: one shape per cell, and the cell's lines are the shape's
    const leaves = g.nodes.filter((v) => !v.container);
    const cells = new Set();
    for (const v of leaves) {
      const c = grid.col[v.index], r = grid.row[v.index];
      assert.ok(c >= 0 && r >= 0, `${id}: ${v.id} on the grid`);
      assert.equal(grid.occupant(c, r), v.index);
      cells.add(`${c} ${r}`);
    }
    assert.equal(cells.size, leaves.length, `${id}: a cell per shape`);
    // lines ascending; every line occupied; corridor widths are the gaps between bands
    for (const k of ['x', 'y']) {
      const ls = grid.lines[k];
      for (let i = 1; i < ls.length; i++) assert.ok(ls[i].at > ls[i - 1].at, `${id}: ${k} lines ascending`);
      for (let i = 0; i + 1 < ls.length; i++) {
        const w = grid.corridor(k === 'y' ? 'h' : 'v', i).width;
        assert.ok(Math.abs(w - (ls[i + 1].at - ls[i + 1].size / 2 - ls[i].at - ls[i].size / 2)) < 1e-9);
      }
    }
    shapes += leaves.length;
    if (kind !== 'template' && !g.nodes.some((v) => v.container) && doc.meta?.kind === 'flowchart') {
      frameless++;
      const flow = grid.flow;
      const ranks = s.structure.layers.filter((l) => l.length).length;
      assert.equal(grid.lines[flow].length, ranks, `${id}: one line per rank`);
      // the order within a rank is the order across the grid
      for (const l of s.structure.layers) {
        const across = flow === 'x' ? grid.row : grid.col;
        for (let i = 1; i < l.length; i++) assert.ok(across[l[i]] > across[l[i - 1]], `${id}: order kept`);
      }
    }
  }
  assert.ok(frameless >= 10, `${frameless} frameless flows`);
  console.log(`# grid: ${DIAGRAMS.length} diagrams, ${shapes} shapes, ${frameless} frameless flows one line per rank, worst emit ${worst.toFixed(3)} px`);
});

test('5.3: expansion and insertion never overlap, never leave a container, keep order; undo restores', () => {
  const r = lcg(53);
  let edits = 0;
  for (const { id, g, s } of DIAGRAMS) {
    const grid = buildGrid(s);
    const base = copyPlacement(s.placement);
    grid.emit(base);
    const before = violations(g, base);
    const start = serial(grid);
    const undos = [];
    const leaves = g.nodes.filter((v) => !v.container).map((v) => v.index);
    for (let step = 0; step < 12; step++) {
      const k = r() < 0.5 ? 'x' : 'y';
      const n = grid.lines[k].length;
      const at = Math.floor(r() * (n + 1));
      const occBefore = new Map(leaves.map((v) => [v, [grid.col[v], grid.row[v]]]));
      if (r() < 0.6) undos.push(grid.expand(k, at - 1, Math.round(r() * 120)));
      else {
        undos.push(grid.insertLine(k, at, Math.round(r() * 80), Math.round(r() * 60)));
        assert.equal(grid.lines[k].length, n + 1);
        for (const v of leaves) {
          const [c0, r0] = occBefore.get(v);
          const idx = k === 'x' ? c0 : r0;
          assert.equal(k === 'x' ? grid.col[v] : grid.row[v], idx >= at ? idx + 1 : idx, `${id}: renumbered`);
        }
      }
      edits++;
      const p = copyPlacement(s.placement);
      grid.emit(p);
      const after = violations(g, p);
      assert.ok(after.overlaps <= before.overlaps && after.outside <= before.outside, `${id}: step ${step} ${JSON.stringify(after)}`);
      // order on both axes: shapes apart on an axis stay apart in the same order
      for (const a of leaves) for (const b of leaves) {
        if (base.x[a] + base.w[a] <= base.x[b] + 0.5) assert.ok(p.x[a] + p.w[a] <= p.x[b] + 0.5 + 1e-9, `${id}: x order`);
        if (base.y[a] + base.h[a] <= base.y[b] + 0.5) assert.ok(p.y[a] + p.h[a] <= p.y[b] + 0.5 + 1e-9, `${id}: y order`);
      }
      for (const v of leaves) assert.equal(grid.occupant(grid.col[v], grid.row[v]), v);
    }
    while (undos.length) undos.pop()();
    assert.equal(serial(grid), start, `${id}: undo`);
    assert.equal(before.overlaps + before.outside, 0, `${id}: the drawing itself is feasible`);
  }
  console.log(`# grid expansion: ${edits} random edits on ${DIAGRAMS.length} diagrams, no overlap, nothing outside its container`);
});

test('5.2: corridor traffic from the IR, widened to P14 without an overlap', () => {
  let corridors = 0, short = 0;
  for (const { id, g, s } of DIAGRAMS) {
    const grid = buildGrid(s);
    const start = serial(grid);
    const t = estimateTraffic(s, grid);
    const k = grid.flow, line = k === 'x' ? grid.col : grid.row;
    for (let i = 0; i < t.length; i++) {
      let n = 0;
      for (const e of g.edges) {
        const a = line[g.nodeIndex.get(e.from)], b = line[g.nodeIndex.get(e.to)];
        if (!e.selfLoop && a >= 0 && b >= 0 && Math.min(a, b) <= i && Math.max(a, b) > i) n++;
      }
      assert.equal(t[i], n, `${id}: corridor ${i}`);
    }
    const needs = corridorNeeds(grid);
    corridors += needs.length; short += needs.filter((x) => x > 0).length;
    const undo = widenCorridors(grid, needs);
    assert.ok(corridorNeeds(grid).every((x) => x === 0), `${id}: every corridor has its room`);
    const p = copyPlacement(s.placement);
    grid.emit(p);
    const v = violations(g, p);
    assert.equal(v.overlaps + v.outside, 0, `${id}: widened`);
    undo();
    grid.traffic[k] = new Array(t.length).fill(0);
    assert.equal(serial(grid), start, `${id}: undo`);
  }
  console.log(`# corridors: ${corridors} gaps between lines along the flow, ${short} narrower than P14's width for their IR traffic`);
});
