/**
 * The objective sees every review term (A0 PR 6.a).
 *
 *   1. `REVIEW_TERMS` / `REVIEW_PAGE_TERMS` are the review's table
 *      (`tools/review/score.mjs`): same keys, weights, caps, in its order;
 *   2. `reviewDefects` is the audit's `analyseDiagram`, detector for detector:
 *      on the suite's diagrams, the headless geometry written out as the
 *      export writes it (paths, markers, chips, outlines, text boxes) and read
 *      by `tools/audit/detectors.mjs` gives the same defect counts and
 *      crossings, and `scoreDiagram` the same penalty as `reviewScore` — so
 *      the objective can differ from the review only by the geometry the
 *      browser measures (A0 §10 PR 6.a: equal on all 79 review diagrams);
 *   3. `evaluateDoc`'s score is that penalty.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { analyseDiagram } from '../tools/audit/detectors.mjs';
import { PAGE_TERMS, TERMS, scoreDiagram } from '../tools/review/score.mjs';
import { REVIEW_PAGE_TERMS, REVIEW_TERMS, evaluateDoc, reviewDefects, reviewGeometry, reviewScore } from '../src/layout/compiler/objective/index.ts';
import { REVIEW_ONLY_PAGE_TERMS } from '../src/layout/compiler/objective/penalty.ts';
import { routedPolylines } from '../src/routing/render.ts';
import { compilerDiagrams } from './compilerDiagrams.mjs';

test('the objective\'s review table is the review\'s', () => {
  assert.deepEqual(REVIEW_TERMS.map((t) => [t.key, t.w, t.cap ?? null, !!t.sev]), TERMS.map((t) => [t.key, t.w, t.cap ?? null, !!t.sev]));
  // the review-only page terms are scored by the review and read by the portfolio's guard, not summed by the objective
  assert.deepEqual(REVIEW_PAGE_TERMS.map((t) => t.key), PAGE_TERMS.map((t) => t.key).filter((k) => !REVIEW_ONLY_PAGE_TERMS.includes(k)));
  // the review's tiers, in its order: A struck up to D18, B tracing up to D16, C tidy after
  const keys = TERMS.map((t) => t.key);
  const a = keys.indexOf('D18_text_overflows_shape'), b = keys.indexOf('D16_detour');
  REVIEW_TERMS.forEach((t, i) => assert.equal(t.band, i <= a ? 'struck' : i <= b ? 'tracing' : 'tidy', t.key));
});

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const f1 = (v) => (Math.round(v * 1000) / 1000).toString();

/** The headless geometry as the export writes it and the browser measures it — the detectors' input. */
function asExport(G) {
  const parts = [`<svg viewBox="${G.page.x} ${G.page.y} ${G.page.w} ${G.page.h}">`];
  for (const e of G.edges) {
    const pts = G.pts.get(e.id);
    const h = G.heads.get(e.id);
    parts.push(`<g data-edge-id="${esc(e.id)}"><path d="${G.paths.get(e.id) ?? pts.map((p, i) => `${i ? 'L' : 'M'}${f1(p.x)},${f1(p.y)}`).join(' ')}" class="e-${G.cls.get(e.id)}" style="marker-end:${h.end ? 'url(#a)' : 'none'};marker-start:${h.start ? 'url(#a)' : 'none'}"/></g>`);
  }
  for (const [id, r] of G.chips) parts.push(`<g data-edge-label="${esc(id)}"><rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}"/></g>`);
  for (const n of Object.values(G.nodes)) {
    if (n.hidden) continue;
    const rad = G.radius.get(n.id), img = G.images.get(n.id);
    parts.push(`<g data-node-id="${esc(n.id)}" data-kind="${esc(n.kind)}">${rad !== undefined ? `<path d="M0,0 A${rad},${rad} 0 0 1 1,1"/>` : '<rect/>'}`
      + (img ? `<image href="i" x="${img.x}" y="${img.y}" width="${img.w}" height="${img.h}" preserveAspectRatio="none"/>` : '') + '</g>');
  }
  parts.push('</svg>');
  const geom = { nodes: {}, chips: {} };
  for (const n of Object.values(G.nodes)) {
    if (n.hidden) continue;
    geom.nodes[n.id] = { kind: n.kind, poly: (G.outlines.get(n.id) ?? []).map((p) => [p.x, p.y]), texts: (G.texts.get(n.id) ?? []).map((t) => ({ ...t, s: '' })) };
  }
  return { svg: parts.join(''), geom };
}

test('reviewDefects is the audit\'s detectors on the same geometry; reviewScore is the review\'s score', () => {
  let diagrams = 0, defects = 0;
  for (const d of compilerDiagrams()) {
    const doc = d.doc;
    const all = Object.values(doc.edges);
    const routes = routedPolylines(all, doc.nodes, Object.values(doc.nodes).filter((n) => !n.hidden), true);
    const declared = d.format === 'mermaid' ? ({ LR: 'R', RL: 'L', TD: 'D', TB: 'D', BT: 'U' })[/^\s*(?:flowchart|graph)\s+(LR|RL|TD|TB|BT)/m.exec(d.source)?.[1]] ?? null : null;
    const G = reviewGeometry(doc, routes);
    const mine = reviewDefects(G, declared);
    const { svg, geom } = asExport(G);
    const theirs = analyseDiagram({ id: d.id, doc: { nodes: doc.nodes, edges: doc.edges, meta: doc.meta ?? {} }, svg, geom, declared });
    assert.equal(mine.edges, theirs.edges, `${d.id}: connectors`);
    assert.equal(mine.crossings, theirs.crossings.pairs, `${d.id}: crossings`);
    const keys = new Set([...Object.keys(mine.defects), ...Object.keys(theirs.defects)].filter((k) => k !== 'D18_text_overflows_shape'));
    for (const k of keys) assert.equal(mine.defects[k]?.length ?? 0, theirs.defects[k]?.length ?? 0, `${d.id}: ${k}`);
    const ev = evaluateDoc(doc, { declared });
    const routed = { ...ev.measures };
    delete theirs.defects.D18_text_overflows_shape;
    // the review's editorial design terms (score.mjs DESIGN_TERMS) are in the objective
    // too since 2026-10-21: the whole score must match, design rules included
    for (const k of ['crossingUnhopped', 'fanTight', 'portNearCorner', 'tightElbow', 'labelLong', 'focalOver']) {
      assert.equal(mine.design?.counts?.[k] ?? 0, theirs.design?.counts?.[k] ?? 0, `${d.id}: design ${k}`);
    }
    assert.equal(mine.design?.parallel?.band ?? 0, theirs.design?.parallel?.band ?? 0, `${d.id}: design parallel band`);
    // the review-only page terms (D12c) are in the review's score and not in the objective's
    const theirScore = scoreDiagram(theirs, routed);
    const reviewOnly = theirScore.parts.filter((p) => REVIEW_ONLY_PAGE_TERMS.includes(p.key)).reduce((s, p) => s + p.pts, 0);
    assert.ok(Math.abs(reviewScore(mine, routed).score - (theirScore.penalty - reviewOnly)) < 0.015, `${d.id}: score ${reviewScore(mine, routed).score} vs ${theirScore.penalty} - ${reviewOnly}`);
    assert.equal(mine.flowShare, theirs.flowAxis?.share, `${d.id}: flow share`);
    assert.equal(ev.penalty.score, reviewScore(mine, routed).score, `${d.id}: evaluateDoc`);
    diagrams++; defects += Object.values(mine.defects).reduce((s, v) => s + v.length, 0);
  }
  assert.ok(diagrams >= 40 && defects > 100, `${diagrams} diagrams, ${defects} defects`);
  console.log(`# review terms: ${diagrams} diagrams, ${defects} defect instances, equal to the audit's detectors`);
});
