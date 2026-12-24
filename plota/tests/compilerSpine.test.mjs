/**
 * The spine and the structural roles of the semantic graph (A0, PRs 2.2–2.3).
 *
 *   1. on random DAGs the spine's length equals the brute-force longest
 *      weighted path, and on random cyclic graphs it is a simple path that
 *      starts in a component nothing feeds and ends in one that feeds nothing,
 *      crossing each component once;
 *   2. the spine of each corpus decision flow against its main path, read by
 *      hand from the Mermaid source (the list below, written before the
 *      algorithm was run); deterministic, and the same from the flow IR and
 *      from the imported document;
 *   3. (PR 2.3) roles: hubs are spine shapes with a fan; gateways are cut
 *      vertices (brute force: removing one splits its component) on a
 *      container boundary that separate shapes of different containers;
 *      removing the returns leaves every component acyclic, and no spine
 *      edge is a return; roles are stable under renaming every shape and
 *      connector, on the corpus, the archetypes and random graphs.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  analyzeSemantics, buildSemanticGraph, semanticGraphOfDoc, semanticGraphOfFlow, spineOf, SPINE_WEIGHT,
  stronglyConnected, structuralRoles, FAN_MIN,
} from '../src/layout/compiler/ir/index.ts';
import { parseFlowchartIR } from '../src/io/mermaidFlowchart.ts';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { FIXTURES } from './corpus/fixtures.mjs';
import { ARCHETYPES } from './corpus/archetypes.mjs';
import { lcg } from './compilerDiagrams.mjs';

function randomGraph(seed, { n = 10, p = 0.25, dag = false } = {}) {
  const r = lcg(seed);
  const imp = ['primary', 'normal', 'normal', 'secondary'];
  const nodes = Array.from({ length: n }, (_, i) => ({ id: `n${i}`, kind: 'process', w: 100, h: 50 }));
  const edges = [];
  for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) {
    if (a === b || (dag && b <= a) || r() >= p) continue;
    edges.push({ id: `e${edges.length}`, from: `n${a}`, to: `n${b}`, importance: imp[Math.floor(r() * 4)] });
  }
  return buildSemanticGraph(nodes, edges, 'down', 'test');
}

/** The longest weighted path of a DAG by enumerating every path. */
function bruteLongest(g) {
  const out = g.nodes.map(() => []);
  for (const e of g.edges) out[g.nodeIndex.get(e.from)].push([g.nodeIndex.get(e.to), SPINE_WEIGHT[e.importance]]);
  let best = 0;
  const walk = (v, len) => { best = Math.max(best, len); for (const [w, x] of out[v]) walk(w, len + x); };
  for (let v = 0; v < g.nodes.length; v++) walk(v, 0);
  return best;
}

/** A spine is a path of the graph, with its edges joining consecutive shapes, its length their weights. */
function assertPath(g, s, tag) {
  assert.equal(s.edges.length, Math.max(0, s.nodes.length - 1), `${tag}: edge count`);
  assert.equal(new Set(s.nodes).size, s.nodes.length, `${tag}: simple`);
  let len = 0;
  s.edges.forEach((id, i) => {
    const e = g.edges[g.edgeIndex.get(id)];
    assert.equal(e.from, s.nodes[i], `${tag}: edge ${id} from`);
    assert.equal(e.to, s.nodes[i + 1], `${tag}: edge ${id} to`);
    len += SPINE_WEIGHT[e.importance];
  });
  assert.equal(len, s.length, `${tag}: length`);
}

test('spine: the longest weighted path on random DAGs; a simple path through the condensation on cyclic graphs', () => {
  for (let seed = 1; seed <= 60; seed++) {
    const g = randomGraph(seed, { n: 3 + (seed % 9), p: 0.15 + (seed % 4) * 0.08, dag: true });
    const s = spineOf(g, analyzeSemantics(g));
    assertPath(g, s, `dag ${seed}`);
    assert.equal(s.length, bruteLongest(g), `dag ${seed}: longest`);
  }
  for (let seed = 1; seed <= 60; seed++) {
    const g = randomGraph(seed + 1000, { n: 4 + (seed % 12), p: 0.1 + (seed % 5) * 0.05 });
    const a = analyzeSemantics(g);
    const s = spineOf(g, a);
    assertPath(g, s, `cyclic ${seed}`);
    if (!s.nodes.length) continue;
    const comp = (id) => a.sccOf.get(id);
    const fedFromOutside = (k) => g.edges.some((e) => comp(e.to) === k && comp(e.from) !== k);
    const feedsOutside = (k) => g.edges.some((e) => comp(e.from) === k && comp(e.to) !== k);
    assert.ok(!fedFromOutside(comp(s.nodes[0])), `cyclic ${seed}: starts where nothing feeds`);
    assert.ok(!feedsOutside(comp(s.nodes[s.nodes.length - 1])), `cyclic ${seed}: ends where nothing leaves`);
    // each component crossed once: its shapes on the spine are consecutive
    const seen = new Set();
    s.nodes.forEach((v, i) => {
      if (i && comp(s.nodes[i - 1]) !== comp(v)) { assert.ok(!seen.has(comp(v)), `cyclic ${seed}: component re-entered`); }
      seen.add(comp(v));
    });
    assert.deepStrictEqual(spineOf(g, a), s, `cyclic ${seed}: deterministic`);
  }
});

/**
 * The main path of each corpus decision flow, read from its Mermaid source:
 * the run a reader names as "the flow", every decision taking the branch that
 * carries the process on (the happy path). Written down before the spine was
 * computed. `datastore` is left out: a decision tree, every leaf an outcome,
 * has no main path to read.
 */
const MAIN_PATHS = {
  auth: 'User Login Creds MFA Code Verify Session Dashboard',
  git: 'Main Feature Commit PR Review CI Merge Deploy',
  parcel: 'Order Pick Label Depot Sort Van Attempt Home Sign Done',
  delivery: 'order pick depot van attempt found in sign damaged done',
  incident: 'alert page ack triage sev declare ic comms hypo cause roll watch mon stable resolve pm actions closed',
  request: 'A B C E F',
  'gen-flow-a': Array.from({ length: 24 }, (_, i) => `S${i}`).join(' '),
  'gen-flow-b': Array.from({ length: 15 }, (_, i) => `S${i}`).join(' '),
  'gen-flow-td': Array.from({ length: 18 }, (_, i) => `S${i}`).join(' '),
};
/**
 * Where the longest path is not the reader's main path, measured: the
 * failure branch is longer than the happy one (`parcel`: no one in → card →
 * retry → shop → collected, 4 shapes against sign → delivered, 2; `delivery`:
 * no one in → card → customer option → shop → picked up → delivered). No
 * structural rule separates these from `incident`, whose decision `User
 * impact?` has the same shape — a short branch to a sink and a long one —
 * and whose main path is the long one: the main path is semantic there.
 */
const LONGER_THAN_MAIN = {
  parcel: 'Order Pick Label Depot Sort Van Attempt Home Card Retry Shop Collected',
  delivery: 'order pick depot van attempt found in card choice shop picked done',
};

function flowGraph(src) {
  const lines = src.split('\n');
  const head = lines.findIndex((l) => /^\s*(flowchart|graph)\b/.test(l));
  const dir = /(?:flowchart|graph)\s+(\w\w)/.exec(lines[head])?.[1] ?? 'TD';
  return semanticGraphOfFlow(parseFlowchartIR(lines.slice(head + 1)), dir);
}

test('spine of the corpus decision flows against their hand-read main paths; deterministic; flow IR = imported document', () => {
  let agree = 0;
  for (const [id, want] of Object.entries(MAIN_PATHS)) {
    const f = FIXTURES.find((x) => x.id === id);
    const g = flowGraph(f.src);
    const s = spineOf(g, analyzeSemantics(g));
    assertPath(g, s, id);
    const got = s.nodes.join(' ');
    if (LONGER_THAN_MAIN[id]) {
      assert.notEqual(got, want, `${id}: now agrees — move it out of LONGER_THAN_MAIN`);
      assert.equal(got, LONGER_THAN_MAIN[id], `${id}: the measured structural spine`);
    } else {
      assert.equal(got, want, `${id}: spine`);
      agree++;
    }
    // the same from the document the import draws, and the same twice
    const d = mermaidToDoc(f.src).doc;
    const gd = semanticGraphOfDoc(d);
    assert.equal(spineOf(gd, analyzeSemantics(gd)).nodes.join(' '), got, `${id}: from the document`);
    assert.deepStrictEqual(spineOf(g, analyzeSemantics(g)), s, `${id}: twice`);
  }
  assert.equal(agree, Object.keys(MAIN_PATHS).length - Object.keys(LONGER_THAN_MAIN).length);
  console.log(`# spine: ${agree}/${Object.keys(MAIN_PATHS).length} corpus decision flows on their main path; ${Object.keys(LONGER_THAN_MAIN).join(', ')} take the longer failure branch`);
});

// ── PR 2.3: structural roles

/** Random graphs with shapes spread over a few containers. */
function framedGraph(seed) {
  const r = lcg(seed + 5000);
  const n = 5 + (seed % 14), frames = 1 + (seed % 3);
  const nodes = Array.from({ length: frames }, (_, i) => ({ id: `f${i}`, kind: 'group', container: true }));
  for (let i = 0; i < n; i++) nodes.push({ id: `n${i}`, kind: r() < 0.2 ? 'decision' : 'process', w: 100, h: 50, parent: r() < 0.8 ? `f${Math.floor(r() * frames)}` : null });
  const edges = [];
  const p = 0.08 + (seed % 4) * 0.05;
  for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) if (a !== b && r() < p) edges.push({ id: `e${edges.length}`, from: `n${a}`, to: `n${b}` });
  return buildSemanticGraph(nodes, edges, 'down', 'test');
}

/** Rename every shape and connector (a bijection that keeps source order). */
function renamed(g) {
  const nid = (id) => `q${[...id].reverse().join('')}~${id.length}`;
  const eid = (id) => `r:${id}`;
  return buildSemanticGraph(
    g.nodes.map((v) => ({ id: nid(v.id), kind: v.kind, label: v.label, w: v.w, h: v.h, parent: v.parent && nid(v.parent), container: v.container, locked: v.locked })),
    g.edges.map((e) => ({ id: eid(e.id), from: nid(e.from), to: nid(e.to), label: e.label, bidirectional: e.bidirectional, importance: e.importance, styleKey: e.styleKey })),
    g.direction, g.source,
  );
}

function checkRoles(g, tag) {
  const a = analyzeSemantics(g);
  const spine = spineOf(g, a);
  const roles = structuralRoles(g, a, spine);
  const ix = (id) => g.nodeIndex.get(id);
  // hubs: spine shapes with FAN_MIN partners on a side
  for (const h of roles.hubs) {
    assert.ok(spine.nodes.includes(h), `${tag}: hub ${h} on the spine`);
    assert.ok([...a.fanOut, ...a.fanIn].some((f) => f.hub === h && f.partners.length >= FAN_MIN), `${tag}: hub ${h} fans`);
  }
  // gateways: brute force — removing it splits its component, separating two containers
  const shapes = g.nodes.filter((v) => !v.container).map((v) => v.index);
  const und = new Map(shapes.map((v) => [v, new Set()]));
  for (const e of g.edges) { const u = ix(e.from), v = ix(e.to); if (u !== v && und.has(u) && und.has(v)) { und.get(u).add(v); und.get(v).add(u); } }
  const pieces = (banned) => {
    const lab = new Map(); let k = 0;
    for (const s of shapes) {
      if (s === banned || lab.has(s)) continue;
      const st = [s]; lab.set(s, k);
      while (st.length) { const v = st.pop(); for (const w of und.get(v)) if (w !== banned && !lab.has(w)) { lab.set(w, k); st.push(w); } }
      k++;
    }
    return lab;
  };
  const whole = pieces(-1);
  const parent = (v) => g.nodes[v].parent ?? '';
  for (const v of shapes) {
    const without = pieces(v);
    const mine = shapes.filter((u) => u !== v && whole.get(u) === whole.get(v));
    const split = new Set(mine.map((u) => without.get(u))).size > 1;
    const separates = split && mine.some((x) => mine.some((y) => without.get(x) !== without.get(y) && parent(x) !== parent(y)));
    const boundary = [...und.get(v)].some((w) => parent(w) !== parent(v));
    assert.equal(roles.gateways.includes(g.nodes[v].id), separates && boundary, `${tag}: gateway ${g.nodes[v].id}`);
  }
  // returns: none on the spine; without them (and self-loops) the graph is acyclic
  for (const e of spine.edges) assert.ok(!roles.returns.includes(e), `${tag}: spine edge ${e} is not a return`);
  const back = new Set(roles.returns);
  const succ = g.nodes.map(() => []);
  for (const e of g.edges) if (!e.selfLoop && !back.has(e.id)) succ[ix(e.from)].push(ix(e.to));
  for (const c of stronglyConnected(g.nodes.length, succ)) assert.equal(c.length, 1, `${tag}: a cycle survives the returns`);
  // stable under renaming
  const h = renamed(g);
  const ah = analyzeSemantics(h);
  const rh = structuralRoles(h, ah, spineOf(h, ah));
  const back2 = (id) => g.nodes[h.nodeIndex.get(id)].id, backE = (id) => g.edges[h.edgeIndex.get(id)].id;
  assert.deepStrictEqual({ hubs: rh.hubs.map(back2), gateways: rh.gateways.map(back2), returns: rh.returns.map(backE) }, roles, `${tag}: renamed`);
  return roles;
}

test('roles: hubs, gateways and returns hold their definitions and are stable under renaming', () => {
  let hubs = 0, gateways = 0, returns = 0, charts = 0;
  for (const f of [...FIXTURES, ...ARCHETYPES]) {
    if (!/^\s*(flowchart|graph)\b/m.test(f.src)) continue;
    const r = checkRoles(flowGraph(f.src), f.id);
    hubs += r.hubs.length; gateways += r.gateways.length; returns += r.returns.length; charts++;
  }
  for (let seed = 1; seed <= 80; seed++) checkRoles(framedGraph(seed), `framed ${seed}`);
  console.log(`# roles: ${charts} flowcharts — ${hubs} hubs, ${gateways} gateways, ${returns} returns`);
  assert.ok(hubs > 0 && gateways > 0 && returns > 0);
});
