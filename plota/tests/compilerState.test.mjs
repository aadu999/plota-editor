/**
 * The layout compiler's solve state (A0, PR 1.3): built from the semantic
 * graph and a finished document, and emitted back.
 *
 *   1. round trip: `emitDoc(buildSolveState(g, doc), base)` is the document
 *      again — deep-equal and byte-identical as JSON — on every corpus
 *      fixture, code template and archetype, where `base` is the document
 *      with every IR shape's box, every IR connector's ports and the page
 *      size scrambled: the geometry provably comes from the state;
 *   2. the state is sound: ranks partition the shapes into layers ordered
 *      across the flow, reversed and flat edges agree with the ranks, routes
 *      and the crossing index are the canvas's, and the penalty is the
 *      from-scratch measurement of the document;
 *   3. (PR 1.4) provenance: every emitted shape and connector maps to an IR
 *      element by index (same id), or is a passthrough the semantic graph
 *      does not hold, with its reason; the trace is deterministic — two
 *      builds, and a build from a JSON copy of the document, serialise
 *      byte for byte alike.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { semanticGraphOfDoc } from '../src/layout/compiler/ir/index.ts';
import { buildSolveState, irOrigin, traceJSON } from '../src/layout/compiler/state/index.ts';
import { emitDoc, emitDocProvenance } from '../src/layout/compiler/emit/index.ts';
import { comparePenalty, evaluateDoc } from '../src/layout/compiler/objective/index.ts';
import { geometryOfRoutes } from '../src/layout/routedMetrics.ts';
import { compilerDiagrams } from './compilerDiagrams.mjs';

/** The document with everything the state owns overwritten by junk. */
function scrambled(doc, g) {
  const nodes = {};
  for (const [id, n] of Object.entries(doc.nodes)) nodes[id] = g.nodeIndex.has(id) ? { ...n, x: -1, y: -1, w: 1, h: 1 } : n;
  const edges = {};
  for (const [id, e] of Object.entries(doc.edges)) {
    edges[id] = g.edgeIndex.has(id)
      ? { ...e, from: { ...e.from, port: 'ne', soft: true }, to: { ...e.to, port: 'sw' } }
      : e;
  }
  return { ...doc, width: 1, height: 1, nodes, edges };
}

const DIAGRAMS = compilerDiagrams();

test('emit(build(doc)) is the document again, geometry from the state', () => {
  let shapes = 0, connectors = 0, pinned = 0;
  for (const { id, doc } of DIAGRAMS) {
    const g = semanticGraphOfDoc(doc);
    const s = buildSolveState(g, doc);
    const out = emitDoc(s, scrambled(doc, g));
    assert.deepStrictEqual(out, doc, `${id}: round trip`);
    assert.equal(JSON.stringify(out), JSON.stringify(doc), `${id}: serialised`);
    // and no object shared with the base: the emitted document is the caller's
    for (const k of Object.keys(doc.nodes)) assert.notEqual(out.nodes[k], doc.nodes[k], `${id}: ${k} copied`);
    shapes += g.nodes.length; connectors += g.edges.length; pinned += s.ports.ends.size;
  }
  assert.ok(DIAGRAMS.length >= 45, `${DIAGRAMS.length} diagrams`);
  console.log(`# solve state round trip: ${DIAGRAMS.length} diagrams, ${shapes} shapes, ${connectors} connectors, ${pinned} pinned ends`);
});

test('the state is sound: ranks, layers, routes, crossings and penalty agree with the document', () => {
  let rows = 0, flat = 0, reversed = 0;
  for (const { id, doc } of DIAGRAMS) {
    const g = semanticGraphOfDoc(doc);
    const s = buildSolveState(g, doc);
    const { rank, layers } = s.structure;
    const leaves = g.nodes.filter((v) => !v.container).map((v) => v.index);
    // layers partition the shapes, each in rank order and ordered across the flow
    assert.deepStrictEqual([...layers.flat()].sort((a, b) => a - b), leaves, `${id}: layers partition`);
    const axis = g.direction === 'right' || g.direction === 'left' ? 'x' : 'y';
    const across = (v) => (axis === 'y' ? s.placement.x[v] + s.placement.w[v] / 2 : s.placement.y[v] + s.placement.h[v] / 2);
    layers.forEach((l, r) => {
      for (const v of l) assert.equal(rank[v], r, `${id}: rank of ${g.nodes[v].id}`);
      for (let i = 1; i < l.length; i++) assert.ok(across(l[i - 1]) <= across(l[i]), `${id}: rank ${r} order`);
    });
    for (const v of g.nodes) if (v.container) assert.equal(rank[v.index], -1, `${id}: container unranked`);
    for (const e of g.edges) {
      const a = rank[g.nodeIndex.get(e.from)], b = rank[g.nodeIndex.get(e.to)];
      if (e.selfLoop || a < 0 || b < 0) continue;
      assert.equal(s.structure.reversed[e.index] === 1, a > b, `${id}: ${e.id} reversed`);
      assert.equal(s.structure.flat.has(e.index), a === b, `${id}: ${e.id} flat`);
    }
    rows += s.structure.rows.length; flat += s.structure.flat.size; reversed += s.structure.reversed.reduce((x, y) => x + y, 0);

    // the penalty is the from-scratch measurement, and the routes are the ones it measured
    const ev = evaluateDoc(doc, { dir: g.direction, graph: g });
    assert.deepStrictEqual(s.penalty, ev.penalty, `${id}: penalty`);
    assert.equal(comparePenalty(s.penalty, ev.penalty), 0);
    for (const e of g.edges) assert.deepStrictEqual(s.routing.routes.get(e.index), ev.routes[e.id] ?? [], `${id}: ${e.id} route`);
    const irEdges = g.edges.map((e) => doc.edges[e.id]);
    assert.equal(s.routing.crossings.crossings(), geometryOfRoutes(irEdges, doc.nodes, ev.routes).crossings, `${id}: crossings`);
    // label metrics (PR 3.4): the state's index equals measureRouted, through the objective
    const li = s.labels.index;
    assert.deepStrictEqual(
      { labelNodeHits: li.labelNodeHits(), labelEdgeHits: li.labelEdgeHits(), labelLabelHits: li.labelLabelHits(), lifted: li.lifted() },
      { labelNodeHits: ev.measures.labelNodeHits, labelEdgeHits: ev.measures.labelEdgeHits, labelLabelHits: ev.measures.labelLabelHits, lifted: ev.measures.lifted },
      `${id}: label metrics`);
    // ports: every pinned end, numbered on its face
    for (const a of s.ports.ends.values()) assert.ok(a.slot < a.of, `${id}: slot`);
  }
  console.log(`# solve state: ${rows} decision rows, ${flat} flat edges, ${reversed} edges against the ranks`);
});

test('provenance: every emitted element maps to an IR element or is a stated passthrough; the trace is deterministic', () => {
  let mapped = 0;
  const passed = new Map();
  for (const { id, doc } of DIAGRAMS) {
    const g = semanticGraphOfDoc(doc);
    const s = buildSolveState(g, doc);
    const out = emitDoc(s, doc);
    const prov = emitDocProvenance(s, doc);
    const elements = [...Object.keys(out.nodes).map((k) => ['node', k]), ...Object.keys(out.edges).map((k) => ['edge', k])];
    assert.equal(prov.size, elements.length, `${id}: one chain per element`);
    for (const [kind, k] of elements) {
      const chain = prov.get(k);
      assert.ok(chain?.length, `${id}: ${k} has provenance`);
      const o = irOrigin(chain);
      const inGraph = kind === 'node' ? g.nodeIndex.has(k) : g.edgeIndex.has(k);
      if (o) {
        assert.equal(o.kind, kind, `${id}: ${k} kind`);
        const el = kind === 'node' ? g.nodes[o.index] : g.edges[o.index];
        assert.equal(el.id, k, `${id}: ${k} maps to IR ${kind} ${o.index}`);
        assert.deepStrictEqual(chain.slice(1), ['state:doc', 'emit:doc'], `${id}: ${k} steps`);
        mapped++;
      } else {
        assert.ok(!inGraph, `${id}: ${k} is in the IR but passed through`);
        assert.match(chain[0], /^passthrough:(hidden|free-end|kind:\w+|end:.+)$/, `${id}: ${k} reason`);
        const why = chain[0].replace(/^(passthrough:(?:end|kind)):.*/, '$1');
        passed.set(why, (passed.get(why) ?? 0) + 1);
      }
      assert.equal(!!o, inGraph, `${id}: ${k} mapped iff in the IR`);
    }
    // deterministic: twice, and from a JSON copy of the document
    const again = buildSolveState(semanticGraphOfDoc(doc), doc);
    const copy = JSON.parse(JSON.stringify(doc));
    const fromCopy = buildSolveState(semanticGraphOfDoc(copy), copy);
    const want = traceJSON(s.trace, prov);
    assert.equal(traceJSON(again.trace, emitDocProvenance(again, doc)), want, `${id}: trace twice`);
    assert.equal(traceJSON(fromCopy.trace, emitDocProvenance(fromCopy, copy)), want, `${id}: trace from a copy`);
  }
  console.log(`# provenance: ${mapped} elements mapped to the IR; passed through ${JSON.stringify(Object.fromEntries(passed))}`);
});
