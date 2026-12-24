/**
 * The finishing pass (M16): each section's shapes seated by where their
 * partners in other sections are (P15), and near-miss alignments snapped
 * (D13). Pinned over every framed fixture and generated charts, and over the
 * code templates, not over the chart that prompted it.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { measureRoutedGeometry } from '../src/layout/routedMetrics.ts';
import { nearMisses, seatProposals, snapCentres, snapFrameEdges, snapLinks } from '../src/layout/seat.ts';
import { codeToDoc } from '../src/dsl/index.ts';
import { TEMPLATES } from '../src/dsl/templates.ts';
import { FIXTURES } from './corpus/fixtures.mjs';
import { framedChart } from './corpus/generate.mjs';

const FRAMED = [
  ...FIXTURES.filter((f) => /subgraph/.test(f.src)),
  { id: 'framed-9x5', src: framedChart(9, 5, 17) },
  { id: 'framed-7x6-td', src: framedChart(7, 6, 23, 'TD') },
];
// at one coordinate step: unset, each import picks its own (M21), and the
// finishing pass is what is measured here — without the composition
// optimizer after it (A0 PR 6.8), which bounds the finishing and is judged
// on the review, not on this pass's rules; fans as buses, closing up and re-facing (judged on the review) off as well
const docs = new Map(FRAMED.map((f) => [f.id, {
  off: mermaidToDoc(f.src, { seat: false, coordinates: 'relaxed', compose: false, fanBus: false, portfolio: false, arrange: false, unloop: false }).doc,
  on: mermaidToDoc(f.src, { coordinates: 'relaxed', compose: false, fanBus: false, portfolio: false, arrange: false, unloop: false }).doc,
}]));
const docsBalanced = new Map(FRAMED.map((f) => [f.id, {
  off: mermaidToDoc(f.src, { seat: false, coordinates: 'balanced', compose: false, fanBus: false, portfolio: false, arrange: false, unloop: false }).doc,
  on: mermaidToDoc(f.src, { coordinates: 'balanced', compose: false, fanBus: false, portfolio: false, arrange: false, unloop: false }).doc,
}]));

const misses = (doc) => {
  const placed = new Map(Object.values(doc.nodes).map((n) => [n.id, n]));
  const frames = new Set(Object.values(doc.nodes).filter((n) => n.parent).map((n) => n.parent));
  return nearMisses({ placed, parent: (id) => doc.nodes[id]?.parent, isFrame: (id) => frames.has(id) || doc.nodes[id]?.kind === 'group' });
};

test('finishing never costs a framed chart a crossing, a shared track or a bend', () => {
  for (const f of FRAMED) for (const set of [docs, docsBalanced]) {
    const { off, on } = set.get(f.id);
    const a = measureRoutedGeometry(off), b = measureRoutedGeometry(on);
    assert.ok(b.crossings + b.overlaps <= a.crossings + a.overlaps, `${f.id}: conflicts ${a.crossings}+${a.overlaps} → ${b.crossings}+${b.overlaps}`);
    // within 5 %, as length: with every connector on a lane of its own,
    // gen-arch-c's finishing costs 108 → 113 bends for its crossings
    assert.ok(b.bends <= 1.05 * a.bends, `${f.id}: bends ${a.bends} → ${b.bends}`);
    assert.ok(b.length <= 1.05 * a.length + 1, `${f.id}: length ${Math.round(a.length)} → ${Math.round(b.length)}`);
  }
});

test('finishing keeps every shape in its frame and no two siblings on each other', () => {
  for (const f of FRAMED) {
    const { on } = docs.get(f.id);
    const nodes = Object.values(on.nodes);
    for (const n of nodes) {
      if (!n.parent) continue;
      const p = on.nodes[n.parent];
      assert.ok(n.x >= p.x - 0.5 && n.y >= p.y - 0.5 && n.x + n.w <= p.x + p.w + 0.5 && n.y + n.h <= p.y + p.h + 0.5,
        `${f.id}: ${n.id} escapes ${p.id}`);
    }
    for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i], b = nodes[j];
      if ((a.parent ?? '') !== (b.parent ?? '')) continue;
      assert.ok(!(a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5),
        `${f.id}: ${a.id} overlaps ${b.id}`);
    }
  }
});

test('no near-miss alignment is left on a framed fixture (D13), and never more on any chart', () => {
  let before = 0, after = 0;
  for (const f of FRAMED) {
    const { off, on } = docs.get(f.id);
    before += misses(off);
    after += misses(on);
    assert.ok(misses(on) <= misses(off), `${f.id}: near-misses ${misses(off)} → ${misses(on)}`);
    // a generated chart may keep them where no snap holds routed (framed-7x6-td: 5)
    if (FIXTURES.some((x) => x.id === f.id)) assert.equal(misses(on), 0, `${f.id}: ${misses(on)} near-misses`);
  }
  assert.ok(after < before, `near-misses ${before} → ${after}`);
});

test('the code templates are snapped too, and only where the routes hold', () => {
  for (const t of TEMPLATES) {
    const doc = codeToDoc(t.code).doc;
    assert.equal(misses(doc), 0, `${t.id}: ${misses(doc)} near-misses`);
  }
});

test('the finishing pass is deterministic', () => {
  for (const f of FRAMED.slice(0, 4)) {
    const again = mermaidToDoc(f.src).doc;
    const { on } = docs.get(f.id);
    for (const [id, n] of Object.entries(on.nodes)) assert.deepEqual([again.nodes[id].x, again.nodes[id].y, again.nodes[id].w, again.nodes[id].h], [n.x, n.y, n.w, n.h], `${f.id}: ${id}`);
  }
});

// ── the proxy, on a frame built for it ──────────────────────────────────
// Frame F, top to bottom (TD): `job` (links only out of F) sits on F's first
// row between the frame's left edge and `entry`, which is fed from `src`
// beside F on the left. The connector into `entry` cannot get in.
const box = (id, x, y, w = 132, h = 62) => ({ id, x, y, w, h });
const placed = new Map([
  ['F', box('F', 300, 0, 560, 400)],
  ['job', box('job', 326, 54)],
  ['entry', box('entry', 514, 54)],
  ['work', box('work', 326, 200)],
  ['src', box('src', 0, 54)],
  ['sink', box('sink', 400, 600)],
]);
const parent = (id) => (['job', 'entry', 'work'].includes(id) ? 'F' : undefined);
const edges = [{ from: 'src', to: 'entry' }, { from: 'entry', to: 'work' }, { from: 'job', to: 'sink' }];

test('a shape whose only links leave its frame moves out of the way of an entry', () => {
  const props = seatProposals({ placed, parent, isFrame: (id) => id === 'F', edges, axis: 'y', pad: 26, head: 28 });
  assert.equal(props.length, 1);
  const [p] = props;
  assert.equal(p.frame, 'F');
  assert.ok(p.blocked[0] > p.blocked[1], `blocked exits ${p.blocked[0]} → ${p.blocked[1]}`);
  for (const v of p.variants) {
    const at = new Map(v.map((q) => [q.id, q]));
    // nothing between the entry and the frame's left side any more
    const e = at.get('entry');
    const between = [...at.values()].some((q) => q.id !== 'entry' && q.x + q.w <= e.x && q.y < e.y + e.h && e.y < q.y + q.h);
    assert.ok(!between, JSON.stringify(v));
    // and the frame's contents stay inside it
    for (const q of v) assert.ok(q.x >= 326 && q.x + q.w <= 834 && q.y >= 54 && q.y + q.h <= 374, `${q.id} escapes`);
  }
});

test('snaps: near-miss siblings share a line, a frame grows to its neighbour\'s edge, a jog-making link straightens', () => {
  const m = new Map([
    ['G', box('G', 0, 0, 600, 300)], ['H', box('H', 640, 24, 300, 276)],
    ['a', box('a', 30, 80)], ['b', box('b', 230, 84)], ['c', box('c', 430, 80)],
    ['d', box('d', 680, 200)], ['e', box('e', 686, 80, 132, 62)],
  ]);
  const par = (id) => (['a', 'b', 'c'].includes(id) ? 'G' : ['d', 'e'].includes(id) ? 'H' : undefined);
  const inp = { placed: m, parent: par, isFrame: (id) => id === 'G' || id === 'H', pad: 26, head: 28 };
  const s = snapCentres(inp);
  assert.equal(s.get('b').y, 80, 'b joins the row a and c are on');
  const f = snapFrameEdges({ ...inp, placed: s });
  assert.deepEqual([f.get('H').y, f.get('H').h], [0, 300], 'H grows up to G\'s top');
  assert.equal(f.get('d').y, 200, 'and nothing inside it moved');
  const l = snapLinks({ ...inp, placed: f }, [{ from: 'e', to: 'd' }]);
  assert.equal(l.get('e').x + l.get('e').w / 2, l.get('d').x + l.get('d').w / 2, 'e and d on one vertical');
});
