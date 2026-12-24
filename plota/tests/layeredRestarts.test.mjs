/**
 * Ordering restarts in `layered` — WP-04, first cut.
 *
 * Median sweeps and transposition hill-climb from the declaration order, and
 * on `dense` that start leads to 13 crossings while about a third of shuffled
 * starts lead to 9 with the same ranks. `layered` now tries a fixed-seed set
 * of shuffled starts, keeps the fewest crossings, and settles a tie on
 * occlusions.
 *
 * Found by running the Rust prototype against the corpus
 * (`tests/corpus/engines.mjs`): it reached 9 on `dense` only on some calls,
 * because its HashMap order changes between calls — an unintended restart.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { layered } from '../src/layout/algorithms/layered.ts';
import { measure } from '../src/layout/metrics.ts';
import { graphOfDoc } from '../src/layout/graph.ts';
import { DEFAULT_SPACING } from '../src/layout/types.ts';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { FIXTURES } from './corpus/fixtures.mjs';

const graphOf = (id) => {
  const fx = FIXTURES.find((f) => f.id === id);
  const g = graphOfDoc(mermaidToDoc(fx.src).doc);
  return { nodes: g.nodes.filter((n) => !n.container), edges: g.edges };
};

const run = (g, extra = {}) => layered({
  nodes: g.nodes, edges: g.edges, direction: 'right',
  spacing: DEFAULT_SPACING, originX: 0, originY: 0, ...extra,
});

const grade = (g, out) => {
  const at = new Map(out.placements.map((p) => [p.id, p]));
  return measure({ nodes: g.nodes.map((n) => ({ ...n, ...at.get(n.id) })), edges: g.edges, axis: 'x' });
};

test('dense: restarts find the 9-crossing ordering the declaration order misses', () => {
  const g = graphOf('dense');
  assert.equal(grade(g, run(g, { restarts: 0 })).crossings, 13, 'the single descent, as before');
  const m = grade(g, run(g));
  assert.equal(m.crossings, 9);
  assert.equal(m.edgeOcclusions, 0, 'a tie on crossings is settled on occlusions');
});

test('restarts are deterministic: the same graph is the same drawing', () => {
  const g = graphOf('dense');
  assert.deepEqual(run(g), run(g));
});

test('a drawing already free of crossings is untouched by restarts', () => {
  for (const id of ['auth', 'chain', 'tree', 'parcel']) {
    const g = graphOf(id);
    const plain = run(g, { restarts: 0 });
    if (grade(g, plain).crossings !== 0) continue;
    assert.deepEqual(run(g), plain, id);
  }
});

test('restarts never make the ordering worse, on what the ordering minimises', () => {
  // Layer crossings (between adjacent ranks, long edges through dummies) are
  // what the sweeps and restarts count. This used to assert on straight-line
  // crossings of the finished placement, and the generated `gen-arch-c`
  // disproved it: 20 -> 23 straight-line, with fewer layer crossings. The two
  // measure different drawings — see P9 in 70-clean-diagram-principles.md.
  for (const fx of FIXTURES) {
    const g = graphOf(fx.id);
    if (!g.nodes.length) continue;
    const before = run(g, { restarts: 0 }).layerCrossings;
    const after = run(g).layerCrossings;
    assert.ok(after <= before, `${fx.id}: ${before} -> ${after}`);
  }
});

test('on the reported charts, restarts do not worsen the straight-line count either', () => {
  for (const id of ['auth', 'git', 'chain', 'parcel', 'dense', 'delivery', 'incident']) {
    const g = graphOf(id);
    assert.ok(grade(g, run(g)).crossings <= grade(g, run(g, { restarts: 0 })).crossings, id);
  }
});
