/**
 * M20 — macro arrangement of sections (`layout/macro.ts`).
 *
 * The section graph laid out as a layered graph of super-nodes: cycles broken
 * by weight, a shared sink laid out again as a line beside what feeds it,
 * ranks from the entry or by longest path, orders by weighted barycentre,
 * long ranks wrapped, columns placed by isotonic regression. Judged on the
 * routed drawing (P9). Each claim is general: built on small hand-made
 * inputs, on a generated services-and-stores chart, and on the archetypes
 * the review sheet found worst.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { feedbackArcs, findHub, isotonic, macroCandidates, rankAll, rankFromEntry } from '../src/layout/macro.ts';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { measureRoutedGeometry } from '../src/layout/routedMetrics.ts';
import { archetype } from './corpus/archetypes.mjs';

const K = (a, b) => `${a}\u0000${b}`;
const W = (pairs) => new Map(pairs.map(([a, b, v]) => [K(a, b), v ?? 1]));

// ── isotonic placement
test('isotonic placement keeps order and gaps, and is exact when it can be', () => {
  assert.deepEqual(isotonic([10, 10, 10], [0, 100, 200], 5), [0, 100, 200], 'feasible wants are kept');
  const ys = isotonic([40, 40, 40], [100, 100, 100], 10);
  for (let i = 1; i < ys.length; i++) assert.ok(ys[i] >= ys[i - 1] + 40 + 10 - 1e-9, 'gap respected');
  // three items all wanting 100: pooled around it, the middle one on it
  assert.ok(Math.abs(ys[1] - 100) < 1e-9);
  // a heavier item moves less
  const [a, b] = isotonic([10, 10], [50, 40], 0, [10, 1]);
  assert.ok(Math.abs(a - 50) < Math.abs(b - 40) + 1e-9 && b >= a + 10 - 1e-9);
});

// ── cycles
test('of two sections feeding each other, the lighter direction runs back', () => {
  const back = feedbackArcs(['A', 'B', 'C'], W([['A', 'B', 1], ['B', 'A', 3], ['B', 'C', 1]]));
  assert.ok(back.has(K('A', 'B')) && !back.has(K('B', 'A')));
  assert.equal(feedbackArcs(['A', 'B', 'C'], W([['A', 'B'], ['B', 'C'], ['A', 'C']])).size, 0, 'a DAG has no back edges');
});

// ── ranks
test('a source nothing upstream feeds ranks with the sections it sits beside, not with the entry', () => {
  // Clients → Edge → S1, S2; S3 is fed by nothing; all three feed Data
  const ids = ['Clients', 'Edge', 'S1', 'S2', 'S3', 'Data'];
  const fw = W([['Clients', 'Edge'], ['Edge', 'S1'], ['Edge', 'S2'], ['S1', 'Data'], ['S2', 'Data'], ['S3', 'Data']]);
  for (const r of [rankAll(ids, fw), rankFromEntry(ids, fw, 'Data')]) {
    assert.equal(r.get('S3'), r.get('S1'));
    assert.ok(r.get('Clients') < r.get('Edge') && r.get('Edge') < r.get('S1'));
  }
});

test('ranked from the entry, a service a message bus also feeds stays level with its siblings', () => {
  // Edge feeds A and B; A publishes to Bus; Bus feeds B (twice)
  const ids = ['Edge', 'A', 'B', 'Bus'];
  const w = W([['Edge', 'A'], ['Edge', 'B'], ['A', 'Bus'], ['Bus', 'B', 2]]);
  const r = rankFromEntry(ids, w, null);
  assert.equal(r.get('A'), r.get('B'));
  assert.ok(r.get('Bus') > r.get('A'));
  // the longest path pushes B one rank further — the case the entry ranking is for
  const back = feedbackArcs(ids, w);
  const fw = new Map([...w].filter(([k]) => !back.has(k)));
  const l = rankAll(ids, fw);
  assert.ok(l.get('B') > l.get('A'));
});

// ── the hub and the candidates
const kids = (prefix, n, w = 120, h = 50, gap = 30) =>
  Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}`, x: 26, y: 54 + i * (h + gap), w, h }));
const section = (id, ks, line = false) => ({
  id, kids: ks, line,
  w: Math.max(...ks.map((k) => k.x + k.w)) + 26,
  h: Math.max(...ks.map((k) => k.y + k.h)) + 26,
});
/** an entry, six services of two shapes each, and a store per service in one section */
const servicesAndStores = () => {
  const sections = [section('Edge', kids('e', 1))];
  const links = [];
  for (let s = 0; s < 6; s++) {
    sections.push(section(`S${s}`, kids(`s${s}_`, 2)));
    links.push({ from: 'e0', to: `s${s}_0`, a: 'Edge', b: `S${s}` });
    links.push({ from: `s${s}_1`, to: `db${5 - s}`, a: `S${s}`, b: 'Data' });
  }
  sections.push(section('Data', kids('db', 6), true));
  const order = sections.map((s) => s.id);
  const across = new Map(order.map((id, i) => [id, i * 100]));
  return {
    sections, links, order, across,
    gapAlong: 84, gapAcross: 56, kidGap: 56,
    inset: { x0: 26, y0: 54, x1: 26, y1: 26 }, minW: 160, minH: 96,
  };
};

test('the shared sink is found; a section with a connector out, or links inside, is not one', () => {
  const inp = servicesAndStores();
  assert.equal(findHub(inp), 'Data');
  const out = { ...inp, links: [...inp.links, { from: 'db0', to: 'e0', a: 'Data', b: 'Edge' }] };
  assert.equal(findHub(out), null, 'a hub has no connector out');
  const notLine = { ...inp, sections: inp.sections.map((s) => (s.id === 'Data' ? { ...s, line: false } : s)) };
  assert.equal(findHub(notLine), null, 'a section with an order of its own is not laid out again');
});

test('every proposal places every section once, overlapping nothing, the stores inside their section', () => {
  const inp = servicesAndStores();
  const cands = macroCandidates(inp);
  assert.ok(cands.length >= 4);
  assert.ok(cands.some((c) => c.kids.has('Data')), 'the hub is laid out again in some proposals');
  for (const c of cands) {
    assert.equal(c.boxes.size, inp.sections.length, c.name);
    const bs = [...c.boxes.values()];
    for (let i = 0; i < bs.length; i++) for (let j = i + 1; j < bs.length; j++) {
      const p = bs[i], q = bs[j];
      assert.ok(!(p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h), `${c.name}: ${p.id} on ${q.id}`);
    }
    const ks = c.kids.get('Data');
    if (!ks) continue;
    const f = c.boxes.get('Data');
    for (const k of ks) assert.ok(k.x >= 0 && k.y >= 0 && k.x + k.w <= f.w + 0.5 && k.y + k.h <= f.h + 0.5, `${c.name}: ${k.id} escapes`);
    for (let i = 0; i < ks.length; i++) for (let j = i + 1; j < ks.length; j++) {
      const p = ks[i], q = ks[j];
      assert.ok(!(p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h), `${c.name}: ${p.id} on ${q.id}`);
    }
  }
});

test('a store laid out again sits level with what feeds it, in its feeders’ order', () => {
  const inp = servicesAndStores();
  const c = macroCandidates(inp).find((x) => x.name === 'k1 hub rank');
  assert.ok(c, 'the plain layered proposal with the hub as its own column');
  const ks = new Map(c.kids.get('Data').map((k) => [k.id, k]));
  const f = c.boxes.get('Data');
  // service s feeds db(5 − s): across the flow, the stores run in the services' order
  const at = (s) => { const b = c.boxes.get(`S${s}`); return b.y + b.h / 2; };
  const st = (s) => { const k = ks.get(`db${5 - s}`); return f.y + k.y + k.h / 2; };
  const services = [0, 1, 2, 3, 4, 5].sort((a, b) => at(a) - at(b));
  for (let i = 1; i < services.length; i++) assert.ok(st(services[i]) > st(services[i - 1]), 'stores in feeder order');
});

// ── on documents
const sound = (doc, label) => {
  const nodes = Object.values(doc.nodes);
  for (const n of nodes) {
    if (!n.parent) continue;
    const p = doc.nodes[n.parent];
    assert.ok(n.x >= p.x - 0.5 && n.y >= p.y - 0.5 && n.x + n.w <= p.x + p.w + 0.5 && n.y + n.h <= p.y + p.h + 0.5, `${label}: ${n.id} escapes ${p.id}`);
  }
  const by = new Map();
  for (const n of nodes) (by.get(n.parent ?? '') ?? by.set(n.parent ?? '', []).get(n.parent ?? '')).push(n);
  for (const list of by.values()) for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const a = list[i], b = list[j];
    assert.ok(!(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h), `${label}: ${a.id} on ${b.id}`);
  }
};
const conflicts = (doc) => { const g = measureRoutedGeometry(doc); return g.crossings + g.overlaps; };
const span = (doc) => {
  const ns = Object.values(doc.nodes);
  return {
    w: Math.max(...ns.map((n) => n.x + n.w)) - Math.min(...ns.map((n) => n.x)),
    h: Math.max(...ns.map((n) => n.y + n.h)) - Math.min(...ns.map((n) => n.y)),
  };
};

/** a services tier over a shared store section, eight services: a generated chart, not a reported one */
const storesChart = (dir) => {
  const L = [`flowchart ${dir}`, '  subgraph Clients', '    web[Web] & app[App]', '  end', '  subgraph Edge', '    gw[Gateway]', '  end', '  web --> gw', '  app --> gw'];
  const svc = ['Auth', 'Orders', 'Cart', 'Search', 'Billing', 'Shipping', 'Notify', 'Support'];
  for (const s of svc) L.push(`  subgraph ${s}`, `    ${s}A[${s} API] --> ${s}W[${s} worker]`, '  end', `  gw --> ${s}A`);
  L.push('  subgraph Data');
  for (const s of svc) L.push(`    ${s}DB[(${s} DB)]`);
  L.push('  end');
  // each service's worker writes its own store; the stores are declared in another order
  svc.forEach((s, i) => L.push(`  ${s}W --> ${svc[(i * 3) % svc.length]}DB`));
  return L.join('\n');
};

test('a services tier with a shared store section: no more conflicts than without the pass, sound, the way it reads', () => {
  for (const dir of ['LR', 'TD']) {
    const src = storesChart(dir);
    const on = mermaidToDoc(src), off = mermaidToDoc(src, { macro: false });
    assert.ok(on.ok && off.ok);
    sound(on.doc, `stores ${dir}`);
    assert.ok(conflicts(on.doc) <= conflicts(off.doc), `${dir}: ${conflicts(on.doc)} > ${conflicts(off.doc)}`);
    // an arrangement the pass chose keeps the author's direction (P10)
    const moved = Object.values(on.doc.nodes).some((n) => off.doc.nodes[n.id].x !== n.x || off.doc.nodes[n.id].y !== n.y);
    const s = span(on.doc);
    if (moved && dir === 'LR') assert.ok(s.w >= s.h, `LR came out portrait: ${s.w} × ${s.h}`);
  }
});

test('the worst sectioned archetypes route with far fewer crossings, and an LR chart comes out landscape', () => {
  // x-microservices-lr-3 and x-swimlane-td-3 drew 60 and 13 routed
  // crossings at the base (`23359ae`); a third fewer is the floor here
  for (const [cls, seed, dir] of [['microservices', 3, 'LR'], ['swimlane', 3, 'TD']]) {
    const src = archetype(cls, seed, dir);
    const on = mermaidToDoc(src), off = mermaidToDoc(src, { macro: false });
    sound(on.doc, `${cls}-${dir}-${seed}`);
    const a = measureRoutedGeometry(off.doc).crossings, b = measureRoutedGeometry(on.doc).crossings;
    assert.ok(b <= (2 * a) / 3, `${cls} ${dir} ${seed}: ${a} → ${b}`);
    if (dir === 'LR') { const s = span(on.doc); assert.ok(s.w >= s.h, `LR portrait: ${s.w} × ${s.h}`); }
  }
});

test('charts with few sections are left alone', () => {
  const src = 'flowchart LR\n  subgraph A\n    a1 --> a2\n  end\n  subgraph B\n    b1 --> b2\n  end\n  subgraph C\n    c1\n  end\n  a2 --> b1\n  b2 --> c1';
  const on = mermaidToDoc(src), off = mermaidToDoc(src, { macro: false });
  assert.deepEqual(Object.values(on.doc.nodes).map((n) => [n.id, n.x, n.y]), Object.values(off.doc.nodes).map((n) => [n.id, n.x, n.y]));
});
