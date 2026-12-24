/**
 * The layout compiler's headless entry point and Scene IR (A0, PR 1.5).
 *
 *   1. headless: nothing under `src/layout/compiler/` imports — directly or
 *      through anything it imports — React, the editor store, the canvas, a
 *      `.tsx` component or a package; the compiler's own files read no clock
 *      and touch no DOM;
 *   2. scene → SVG is byte-identical to today's export on every corpus
 *      fixture and code template, with the appearance document's geometry
 *      scrambled (the geometry is the scene's); the scene's labels and hops
 *      are the ones the file draws; the compiled document is the import's;
 *   3. `compile` is deterministic: the same request twice gives the same
 *      scene, penalty and trace, byte for byte;
 *   4. Plota JSON in renders as saved; unreadable input, an unknown profile
 *      or format give `ok: false` and a diagnostic; a direction override
 *      lays the chart out the other way.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile, sceneToSvg } from '../src/layout/compiler/index.ts';
import { traceJSON } from '../src/layout/compiler/state/index.ts';
import { semanticGraphOfDoc } from '../src/layout/compiler/ir/index.ts';
import { routedPolylines } from '../src/routing/render.ts';
import { docToSvg } from '../src/io/exportSvg.ts';
import { docToJson, jsonToDoc } from '../src/io/serialize.ts';
import { compilerDiagrams } from './compilerDiagrams.mjs';
import { ALGORITHM_VERSION } from '../src/layout/fingerprint.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const COMPILER = join(ROOT, 'src/layout/compiler');

// ── 1. the import closure
function filesUnder(dir) {
  const out = [];
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) out.push(...filesUnder(p));
    else if (/\.tsx?$/.test(f)) out.push(p);
  }
  return out;
}
function resolveSpec(from, spec) {
  const b = resolve(dirname(from), spec);
  for (const c of [b, `${b}.ts`, `${b}.tsx`, `${b}/index.ts`]) if (existsSync(c) && statSync(c).isFile()) return c;
  return null;
}
/** Value imports and re-exports of a module (type-only ones are erased and do not load). */
function importsOf(file) {
  const src = readFileSync(file, 'utf8');
  const out = [];
  for (const m of src.matchAll(/(?:^|\n)\s*(?:import|export)\s+(type\s+)?(?:[^'";]*?\sfrom\s+)?['"]([^'"]+)['"]/g)) if (!m[1]) out.push(m[2]);
  for (const m of src.matchAll(/import\(\s*['"]([^'"]+)['"]\s*\)/g)) out.push(m[1]);
  return out;
}
// the UI packages: the editor's stores are zustand stores (`engine/store.ts`, `workspace/store.ts`,
// `dsl/dslStore.ts`, …), so a module that reaches one imports zustand and is caught here
const FORBIDDEN_PACKAGES = /^(react|react-dom|zustand|immer)(\/|$)/;
const FORBIDDEN_FILES = /\/src\/canvas\/|\/src\/engine\/store\.ts$|\.tsx$/;

test('headless: the compiler imports no store, canvas, React, component or package — directly or transitively', () => {
  const roots = filesUnder(COMPILER);
  const seen = new Map();
  const stack = [...roots];
  const bad = [];
  while (stack.length) {
    const f = stack.pop();
    if (seen.has(f)) continue;
    seen.set(f, true);
    for (const spec of importsOf(f)) {
      if (!spec.startsWith('.')) {
        // the compiler's own files import nothing but relative modules; below them, no UI package
        if (f.startsWith(COMPILER) || FORBIDDEN_PACKAGES.test(spec)) bad.push(`${relative(ROOT, f)} → ${spec}`);
        continue;
      }
      const to = resolveSpec(f, spec);
      assert.ok(to, `${relative(ROOT, f)}: ${spec} resolves`);
      if (FORBIDDEN_FILES.test(to)) bad.push(`${relative(ROOT, f)} → ${relative(ROOT, to)}`);
      stack.push(to);
    }
  }
  assert.deepStrictEqual(bad, [], 'forbidden imports');
  // and nothing outside the closure's own text decides by the clock or reaches for the DOM
  for (const f of roots) {
    const src = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    assert.doesNotMatch(src, /\b(document|window|localStorage|navigator)\s*\.|Date\.now|performance\.now|new Date\(|Math\.random/, `${relative(ROOT, f)}: DOM or clock`);
  }
  assert.ok(seen.size > roots.length, 'the closure was walked');
  console.log(`# headless: ${roots.length} compiler files, ${seen.size} modules in the import closure`);
});

// ── 2–3. corpus and templates
const DIAGRAMS = compilerDiagrams({ archetypes: 'none' });
/** id → the traced compile of test 2, for the determinism check */
const FIRST = new Map();

/** The compiled document with every element the scene draws given junk geometry. */
function scrambled(doc, scene) {
  const drawn = new Set([...scene.nodes, ...scene.frames].map((n) => n.id));
  const lines = new Set(scene.edges.map((e) => e.id));
  const nodes = {}, edges = {};
  for (const [id, n] of Object.entries(doc.nodes)) nodes[id] = drawn.has(id) ? { ...n, x: 3, y: 5, w: 7, h: 11 } : n;
  for (const [id, e] of Object.entries(doc.edges)) {
    edges[id] = lines.has(id) && e.from.node && e.to.node
      ? { ...e, from: { ...e.from, port: 'ne', soft: true }, to: { ...e.to, port: 'sw' } }
      : e;
  }
  return { ...doc, width: 13, height: 17, nodes, edges };
}

test('scene → SVG is byte-identical to today\'s export on the corpus and the templates', () => {
  let bytes = 0, labels = 0, hops = 0;
  for (const { id, format, source, doc } of DIAGRAMS) {
    const today = docToSvg(doc);
    const r = compile({ source, format, trace: true });
    assert.ok(r.ok, `${id}: compiled`);
    FIRST.set(id, r);
    assert.deepStrictEqual(r.doc, doc, `${id}: the compiled document is the import's`);
    const svg = sceneToSvg(r.scene, scrambled(r.doc, r.scene));
    assert.equal(svg, today, `${id}: scene → SVG`);
    bytes += svg.length;
    // the scene's labels and hops are the ones the file draws
    const sceneLabels = r.scene.edges.filter((e) => e.label).length;
    assert.equal(sceneLabels, (today.match(/data-edge-label="/g) ?? []).length, `${id}: labels`);
    for (const e of r.scene.edges) {
      if (!e.label) continue;
      const g = new RegExp(`<g data-edge-label="${e.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"><rect x="([-\\d.]+)" y="([-\\d.]+)" width="([\\d.]+)" height="([\\d.]+)"`).exec(today);
      if (!g) continue; // a chip with no background (labelFill none) has no rect to compare
      const [x, y, w, h] = g.slice(1).map(Number);
      assert.ok(Math.abs(x - e.label.rect.x) < 0.06 && Math.abs(y - e.label.rect.y) < 0.06 && Math.abs(w - e.label.rect.w) < 0.06 && Math.abs(h - e.label.rect.h) < 0.06,
        `${id}: ${e.id} chip ${[x, y, w, h]} vs ${JSON.stringify(e.label.rect)}`);
    }
    const sceneHops = r.scene.edges.reduce((n, e) => n + e.hops.length, 0);
    assert.equal(sceneHops, (today.match(/A5,5 0 0 /g) ?? []).length, `${id}: hops`);
    labels += sceneLabels; hops += sceneHops;
    // the routes the scene carries are the ones the objective measures (the canvas's, P9)
    const g = semanticGraphOfDoc(r.doc);
    const measured = routedPolylines(Object.values(r.doc.edges), r.doc.nodes, Object.values(r.doc.nodes).filter((n) => !n.hidden), true);
    for (const e of r.scene.edges) if (g.edgeIndex.has(e.id)) assert.deepStrictEqual(e.route, measured[e.id], `${id}: ${e.id} route`);
  }
  assert.ok(DIAGRAMS.length >= 31, `${DIAGRAMS.length} diagrams`);
  console.log(`# scene → SVG: ${DIAGRAMS.length} diagrams byte-identical (${(bytes / 1024).toFixed(0)} KiB), ${labels} label chips, ${hops} hops`);
});

test('compile is deterministic: scene, penalty and trace byte for byte', () => {
  for (const { id, format, source } of DIAGRAMS.filter((_, i) => i % 3 === 0)) {
    const a = FIRST.get(id), b = compile({ source, format, trace: true });
    assert.equal(JSON.stringify(a.scene), JSON.stringify(b.scene), `${id}: scene`);
    assert.equal(JSON.stringify(a.penalty), JSON.stringify(b.penalty), `${id}: penalty`);
    assert.equal(traceJSON(a.trace), traceJSON(b.trace), `${id}: trace`);
    // every scene element carries its provenance, and the trace has a chain for it ending in emit:scene
    for (const el of [...a.scene.nodes, ...a.scene.frames, ...a.scene.edges]) {
      const chain = a.trace.provenance.get(el.id);
      assert.equal(chain?.[0], el.origin, `${id}: ${el.id} origin`);
      if (/^ir:/.test(el.origin)) assert.equal(chain[chain.length - 1], 'emit:scene');
    }
    assert.deepStrictEqual(a.version, { algorithm: ALGORITHM_VERSION, compiler: a.version.compiler });
  }
});

test('Plota JSON renders as saved; bad input and options fail with a diagnostic; a direction override applies', () => {
  for (const { id, doc } of DIAGRAMS.filter((d) => d.kind === 'template' || d.id === 'request')) {
    const json = docToJson(doc);
    const r = compile({ source: json, format: 'plota-json' });
    assert.ok(r.ok, `${id}: json compiled`);
    assert.equal(sceneToSvg(r.scene, r.doc), docToSvg(jsonToDoc(json).doc), `${id}: json → SVG`);
  }
  for (const bad of [
    { source: '', format: 'mermaid' },
    { source: 'quadrantChart\n  x-axis Low --> High', format: 'mermaid' },
    { source: '{ not json', format: 'plota-json' },
    { source: 'flowchart TD\n A --> B', format: 'mermaid', profile: 'fastest' },
    { source: 'A --> B', format: 'svg' },
  ]) {
    const r = compile(bad);
    assert.equal(r.ok, false, JSON.stringify(bad));
    assert.equal(r.scene, null);
    assert.ok(r.diagnostics.some((d) => d.level === 'error'), `${JSON.stringify(bad)}: an error diagnostic`);
  }
  const request = DIAGRAMS.find((d) => d.id === 'request');
  const lr = compile({ source: request.source, format: 'mermaid', direction: 'LR' });
  assert.ok(lr.ok);
  assert.equal(lr.scene.direction, 'right');
  assert.equal(compile({ source: request.source, format: 'mermaid' }).scene.direction, 'down');
  const tpl = DIAGRAMS.find((d) => d.kind === 'template');
  const right = compile({ source: tpl.source, format: 'dsl', direction: 'LR' });
  assert.ok(right.ok, 'dsl with a direction override');
});
