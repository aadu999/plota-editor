/**
 * Compact sections (M13, `compactSections`): a long or mostly empty framed
 * chart may wrap into lines, and only when the drawing, as the canvas routes
 * it, holds. Pinned over every framed fixture and three generated charts,
 * not over the one chart that was reported — see PROGRESS.md, M13.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { measureRoutedGeometry } from '../src/layout/routedMetrics.ts';
import { FIXTURES } from './corpus/fixtures.mjs';
import { framedChart } from './corpus/generate.mjs';
import { COMPACT_SECTIONS } from '../src/io/mermaidFlowchart.ts';

const FRAMED = [
  ...FIXTURES.filter((f) => /subgraph/.test(f.src)),
  { id: 'framed-16x5', src: framedChart(16, 5, 77) },
  { id: 'framed-14x6-td', src: framedChart(14, 6, 91, 'TD') },
];

const both = new Map(FRAMED.map((f) => [f.id, {
  plain: mermaidToDoc(f.src, { compactSections: false }).doc,
  compact: mermaidToDoc(f.src, { compactSections: true }).doc,
}]));
// The wrap is chosen on the arrangements as packed; the finishing pass (M16:
// seating, alignment) then runs on whichever won. So the trade compact makes
// is pinned between the two unfinished documents: finished, plain `aircraft`
// has 3 crossings to compact's 5 on a 77 % larger page (PROGRESS.md, M16).
const raw = new Map(FRAMED.map((f) => [f.id, {
  plain: mermaidToDoc(f.src, { compactSections: false, seat: false }).doc,
  compact: mermaidToDoc(f.src, { compactSections: true, seat: false }).doc,
}]));

const top = (doc) => Object.values(doc.nodes).filter((n) => n.kind === 'group' && !n.parent);
const sectionOf = (doc, id) => { let n = doc.nodes[id]; while (n.parent) n = doc.nodes[n.parent]; return n; };

test('on by default up to 16 sections; past that, and with `false`, the plain import', () => {
  for (const f of FRAMED) {
    const def = mermaidToDoc(f.src).doc;
    const { plain, compact } = both.get(f.id);
    const want = top(def).length <= COMPACT_SECTIONS ? compact : plain;
    for (const [id, n] of Object.entries(want.nodes)) {
      assert.deepEqual([def.nodes[id].x, def.nodes[id].y], [n.x, n.y], `${f.id}: ${id} differs from the expected mode`);
    }
  }
});

test('compact never trades the drawing for the page, on any framed chart', () => {
  for (const f of FRAMED) {
    const { plain, compact } = raw.get(f.id);
    const a = measureRoutedGeometry(plain), b = measureRoutedGeometry(compact);
    assert.ok(compact.width * compact.height <= plain.width * plain.height, `${f.id}: page grew`);
    assert.ok(b.crossings + b.overlaps <= a.crossings + a.overlaps,
      `${f.id}: conflicts ${a.crossings}+${a.overlaps} → ${b.crossings}+${b.overlaps}`);
    assert.ok(b.length <= 1.6 * a.length + 1, `${f.id}: length ${Math.round(a.length)} → ${Math.round(b.length)}`);
    // P10: a chart that was landscape stays landscape
    if (plain.width >= plain.height && /LR/.test(f.src.split('\n').find((l) => /flowchart|graph/.test(l)) ?? '')) {
      assert.ok(compact.width >= compact.height, `${f.id}: an LR chart came out portrait`);
    }
  }
});

test('compact keeps every shape in its frame and no two siblings on each other', () => {
  for (const f of FRAMED) {
    const { compact } = both.get(f.id);
    const nodes = Object.values(compact.nodes);
    for (const n of nodes) {
      if (!n.parent) continue;
      const p = compact.nodes[n.parent];
      assert.ok(n.x >= p.x - 0.5 && n.y >= p.y - 0.5 && n.x + n.w <= p.x + p.w + 0.5 && n.y + n.h <= p.y + p.h + 0.5,
        `${f.id}: ${n.id} escapes ${p.id}`);
    }
    const byParent = new Map();
    for (const n of nodes) (byParent.get(n.parent ?? '') ?? byParent.set(n.parent ?? '', []).get(n.parent ?? '')).push(n);
    for (const [, list] of byParent) {
      for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
        const a = list[i], b = list[j];
        assert.ok(!(a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5),
          `${f.id}: ${a.id} overlaps ${b.id}`);
      }
    }
  }
});

test('aircraft: the page is at least 40 % smaller, in proportion, and crosses less', () => {
  const { plain, compact } = raw.get('aircraft');
  const ratio = (compact.width * compact.height) / (plain.width * plain.height);
  assert.ok(ratio <= 0.6, `page ${plain.width}×${plain.height} → ${compact.width}×${compact.height} (${ratio.toFixed(2)})`);
  const aspect = compact.width / compact.height;
  assert.ok(aspect >= 1.2 && aspect <= 2.6, `aspect ${aspect.toFixed(2)}`);
  assert.ok(measureRoutedGeometry(compact).crossings <= measureRoutedGeometry(plain).crossings);
});

test('a generated top-down chart compacts too, at no more crossings', () => {
  const { plain, compact } = raw.get('gen-arch-td-a');
  assert.ok(compact.width * compact.height <= 0.8 * plain.width * plain.height,
    `page ${plain.width}×${plain.height} → ${compact.width}×${compact.height}`);
  assert.ok(measureRoutedGeometry(compact).crossings <= measureRoutedGeometry(plain).crossings);
});

test('compact reads like text: a section is never wholly left of what feeds it, unless on a later line', () => {
  // the user's rule: "the preceding sections must come one after another
  // towards the right"; a line break starts again at the left, lower down
  for (const id of ['aircraft', 'gen-arch-td-a']) {
    const { compact } = both.get(id);
    const horiz = id === 'aircraft';
    const back = [];
    for (const e of Object.values(compact.edges)) {
      const a = sectionOf(compact, e.from.node), b = sectionOf(compact, e.to.node);
      if (a.id === b.id) continue;
      // along the flow and across it, for LR and TD alike
      const aStart = horiz ? a.x : a.y, bEnd = horiz ? b.x + b.w : b.y + b.h;      // along
      const aFoot = horiz ? a.y + a.h : a.x + a.w, bHead = horiz ? b.y : b.x;     // across
      if (bEnd <= aStart && bHead < aFoot) back.push(`${a.id}→${b.id}`);
    }
    assert.deepEqual([...new Set(back)], [], id);
  }
});

// The machine's load as a factor over idle, as in `layoutBudget.test.mjs`: a
// small reference chart (~85 ms idle) timed beside the measurement, never
// below 1, so on an idle machine the budget is exactly the stated one.
const REF = FIXTURES.find((f) => f.id === 'gen-flow-a').src;
const loadFactor = () => {
  const t = performance.now();
  mermaidToDoc(REF);
  return Math.max(1, (performance.now() - t) / 85);
};

test('compact stays inside its time budget (scaled by machine load)', () => {
  const src = FIXTURES.find((f) => f.id === 'aircraft').src;
  let best = Infinity, k = Infinity;
  for (let i = 0; i < 3; i++) {
    k = Math.min(k, loadFactor());
    const t = performance.now();
    mermaidToDoc(src, { compactSections: true });
    best = Math.min(best, performance.now() - t);
  }
  assert.ok(best < 1500 * k, `aircraft compact took ${Math.round(best)} ms (load ×${k.toFixed(2)})`);
  assert.ok(top(both.get('aircraft').compact).length === 15);
});
