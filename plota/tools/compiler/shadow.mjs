// The shadow judge (A0 PR 2): where would the layout compiler's lexicographic objective
// choose differently from the import's own judges — and by which band?
//
//   node --import ./tests/resolve.mjs tools/compiler/shadow.mjs [--json <file>] [--only id,id] [--top N] [--banded]
//
// For every corpus fixture and archetype: the chart is imported twice, once as the product
// does (no sink) and once with a shadow sink installed that records each choice
// `docOfFlowIR` makes among routed candidate documents (`src/layout/compiler/objective/
// shadow.ts`). The two documents must be identical — the shadow records, it never acts —
// and the tool says so. After the run every candidate is measured from scratch
// (`evaluateDoc`) and ranked by `comparePenalty`; where its best candidate is strictly
// better than the one the import took, that is a disagreement, attributed to the first
// component of the total order where the two differ (feasibility term, band, tie-break).
// It also checks that the objective's counts of the import's own terms (crossings,
// overlaps, titles, transits, doubled lines, rides, lifted labels, bends, length) agree
// with what the import's judge saw, candidate by candidate.
//
// `--banded` judges with PR 2's banded order (`compareBanded`) instead of the objective
// (`comparePenalty`: feasibility, then the review's weighted sum — A0 §5, PR 5.0).
//
// Deterministic; no clock in any number it prints except the elapsed time line.
import { writeFileSync } from 'node:fs';
import { FIXTURES } from '../../tests/corpus/fixtures.mjs';
import { ARCHETYPES } from '../../tests/corpus/archetypes.mjs';

const ROOT = decodeURIComponent(new URL('../..', import.meta.url).pathname).replace(/\/$/, '');
const { mermaidToDoc } = await import(ROOT + '/src/io/mermaid.ts');
const O = await import(ROOT + '/src/layout/compiler/objective/index.ts');
const { semanticGraphOfFlow } = await import(ROOT + '/src/layout/compiler/ir/index.ts');

const argv = process.argv.slice(2);
const opt = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
const only = new Set((opt('--only') ?? '').split(',').filter(Boolean));
const TOP = Number(opt('--top') ?? 25);
const BANDED = argv.includes('--banded');
const compare = BANDED ? O.compareBanded : O.comparePenalty;
const deciding = BANDED ? O.decidingBandBanded : O.decidingBand;
const t0 = performance.now();

const set = [
  ...FIXTURES.map((f) => ({ id: f.id, cls: 'corpus', src: f.src })),
  ...ARCHETYPES.map((a) => ({ id: a.id, cls: a.cls, src: a.src })),
].filter((d) => !only.size || only.has(d.id));

const geometry = (doc) => JSON.stringify({
  n: Object.values(doc.nodes).map((n) => [n.id, n.x, n.y, n.w, n.h, n.parent ?? null]),
  e: Object.values(doc.edges).map((e) => [e.id, e.from, e.to]),
  w: doc.width, h: doc.height,
});

const BAND_RANK = [...O.FEASIBILITY_ORDER, 'score', ...O.BAND_ORDER, ...O.TIE_ORDER];
// terms shown when explaining a band
const TERMS = {
  struck: ['titles', 'labelEdgeHits', 'labelLabelHits', 'labelNodeHits'],
  tracing: ['overlaps', 'crossings', 'hops', 'meaningsShared', 'doubled', 'foreign'],
  tidy: ['rides', 'lifted', 'bends', 'crowd'],
  page: ['aspect'],
  score: ['titles', 'labelEdgeHits', 'labelLabelHits', 'labelNodeHits', 'overlaps', 'crossings', 'meaningsShared', 'doubled', 'foreign', 'rides', 'lifted', 'bends', 'crowd', 'aspect'],
  bends: ['bends'], length: ['length'], form: ['form'], area: ['area'],
};
// what the import's judge reported, against the objective's own count of the same thing
const AGREE = [
  ['crossings', (m) => m.crossings], ['overlaps', (m) => m.overlaps], ['titles', (m) => m.titles],
  ['labelHits', (m) => m.labelEdgeHits], ['lifted', (m) => m.lifted], ['foreign', (m) => m.foreign],
  ['doubled', (m) => m.doubled], ['rides', (m) => m.rides], ['bends', (m) => m.bends], ['length', (m) => Math.round(m.length)],
  ['conflicts', (m) => m.crossings + m.overlaps], ['hops', (m) => m.hops],
  ['meaningsShared', (m) => m.meaningsShared], ['labelLabelHits', (m) => m.labelLabelHits], ['labelNodeHits', (m) => m.labelNodeHits],
];

const rows = [], findings = [], mismatches = [];
let decisions = 0, perturbed = 0;
for (const d of set) {
  const ref = mermaidToDoc(d.src);
  if (!ref.ok) { console.error(`${d.id}: ${ref.error}`); continue; }
  const got = [];
  O.setShadowSink((dec, session) => got.push({ dec, session }));
  let shadowRun;
  try { shadowRun = mermaidToDoc(d.src); } finally { O.setShadowSink(null); }
  const same = geometry(ref.doc) === geometry(shadowRun.doc);
  if (!same) perturbed++;

  const graphs = new Map();
  const evals = new Map();
  const evalOf = (doc, session) => {
    let e = evals.get(doc);
    if (!e) {
      let g = graphs.get(session.ir);
      if (!g) { g = semanticGraphOfFlow(session.ir, session.dir); graphs.set(session.ir, g); }
      e = O.evaluateDoc(doc, { dir: session.dir, graph: g });
      evals.set(doc, e);
    }
    return e;
  };
  const row = { id: d.id, cls: d.cls, decisions: got.length, disagree: 0, bands: {}, sites: {}, identical: same };
  for (const { dec, session } of got) {
    decisions++;
    const ev = dec.candidates.map((c) => evalOf(c.doc, session));
    // the import's judge and the objective must count the same things the same way
    dec.candidates.forEach((c, i) => {
      for (const [k, f] of AGREE) {
        const seen = c.seen?.[k];
        if (typeof seen !== 'number') continue;
        const mine = f(ev[i].measures);
        if (seen !== mine) mismatches.push({ id: d.id, site: dec.site, cand: c.label, term: k, judge: seen, objective: mine });
      }
    });
    let pick = 0;
    for (let i = 1; i < ev.length; i++) if (compare(ev[i].penalty, ev[pick].penalty) < 0) pick = i;
    const site = (row.sites[dec.site] ??= { n: 0, disagree: 0 });
    site.n++;
    const ch = dec.chosen;
    if (pick === ch || compare(ev[pick].penalty, ev[ch].penalty) >= 0) continue;
    const band = deciding(ev[pick].penalty, ev[ch].penalty);
    row.disagree++; site.disagree++;
    row.bands[band] = (row.bands[band] ?? 0) + 1;
    const a = ev[ch], b = ev[pick];
    const terms = {};
    for (const k of TERMS[band] ?? []) if (a.measures[k] !== b.measures[k]) terms[k] = [round(a.measures[k]), round(b.measures[k])];
    findings.push({
      id: d.id, cls: d.cls, site: dec.site, build: dec.build, band,
      took: dec.candidates[ch].label, prefers: dec.candidates[pick].label,
      tookBands: { ...a.penalty.bands, score: a.penalty.score }, prefersBands: { ...b.penalty.bands, score: b.penalty.score },
      tookFeasibility: a.penalty.feasibility, prefersFeasibility: b.penalty.feasibility,
      tookTie: { ...a.penalty.tie, key: undefined }, prefersTie: { ...b.penalty.tie, key: undefined },
      terms, judgeSaw: { took: dec.candidates[ch].seen ?? null, prefers: dec.candidates[pick].seen ?? null },
    });
  }
  rows.push(row);
  console.error(`${d.id}: ${row.decisions} decisions, ${row.disagree} disagreements${same ? '' : ' — PERTURBED'}`);
}
function round(v) { return typeof v === 'number' ? Math.round(v * 100) / 100 : v; }

// ── report
const pad = (s, n) => String(s).padEnd(n), lp = (s, n) => String(s).padStart(n);
const sum = (xs, f) => xs.reduce((s, x) => s + f(x), 0);
const disagreements = findings.length;
console.log(`# Shadow judge (${BANDED ? 'banded, PR 2' : 'feasibility + review sum, PR 5.0'}) — ${rows.length} charts, ${decisions} judged choices, ${disagreements} disagreements (${(100 * disagreements / Math.max(1, decisions)).toFixed(1)} %)`);
console.log(`documents identical with the shadow installed: ${rows.length - perturbed}/${rows.length}${perturbed ? '  ← PERTURBED' : ''}`);
console.log(`judge/objective term mismatches: ${mismatches.length}${mismatches.length ? '  ← see --json' : ''}`);

console.log('\n## By site (where in docOfFlowIR)');
const sites = {};
for (const r of rows) for (const [k, v] of Object.entries(r.sites)) { const s = (sites[k] ??= { n: 0, disagree: 0, bands: {} }); s.n += v.n; s.disagree += v.disagree; }
for (const f of findings) { const b = sites[f.site].bands; b[f.band] = (b[f.band] ?? 0) + 1; }
console.log(pad('site', 13) + lp('choices', 8) + lp('differ', 8) + '  deciding band');
for (const [k, v] of Object.entries(sites).sort((a, b) => b[1].disagree - a[1].disagree || a[0].localeCompare(b[0]))) {
  console.log(pad(k, 13) + lp(v.n, 8) + lp(v.disagree, 8) + '  ' + Object.entries(v.bands).sort((a, b) => BAND_RANK.indexOf(a[0]) - BAND_RANK.indexOf(b[0])).map(([b, n]) => `${b} ${n}`).join(', '));
}

console.log('\n## By deciding band (the shadow prefers a candidate better in this component; every earlier one ties)');
const bands = {};
for (const f of findings) bands[f.band] = (bands[f.band] ?? 0) + 1;
for (const b of BAND_RANK) if (bands[b]) console.log(pad(b, 16) + lp(bands[b], 5));

console.log('\n## By class');
const classes = {};
for (const r of rows) { const c = (classes[r.cls] ??= { charts: 0, n: 0, disagree: 0, charts_d: 0 }); c.charts++; c.n += r.decisions; c.disagree += r.disagree; if (r.disagree) c.charts_d++; }
console.log(pad('class', 15) + lp('charts', 7) + lp('choices', 8) + lp('differ', 8) + lp('charts w/', 10));
for (const [k, v] of Object.entries(classes)) console.log(pad(k, 15) + lp(v.charts, 7) + lp(v.n, 8) + lp(v.disagree, 8) + lp(v.charts_d, 10));

console.log(`\n## Top findings (most serious band first, then the size of the gap) — first ${TOP}`);
const gap = (f) => {
  const k = f.band;
  if (k in f.tookFeasibility) return f.tookFeasibility[k] - f.prefersFeasibility[k];
  if (k in f.tookBands) return f.tookBands[k] - f.prefersBands[k];
  return (f.tookTie[k] ?? 0) - (f.prefersTie[k] ?? 0);
};
const ranked = [...findings].sort((a, b) => BAND_RANK.indexOf(a.band) - BAND_RANK.indexOf(b.band) || gap(b) - gap(a) || a.id.localeCompare(b.id));
for (const f of ranked.slice(0, TOP)) {
  const t = Object.entries(f.terms).map(([k, [x, y]]) => `${k} ${x}→${y}`).join(', ');
  // the bands that moved: after a deciding band, what it cost; under the sum, every band it is made of
  const later = O.BAND_ORDER.filter((b) => (f.band === 'score' || O.BAND_ORDER.indexOf(b) > O.BAND_ORDER.indexOf(f.band)) && f.tookBands[b] !== f.prefersBands[b])
    .map((b) => `${b} ${round(f.tookBands[b])}→${round(f.prefersBands[b])}`);
  const judge = f.judgeSaw.took && typeof f.judgeSaw.took.penalty === 'number' && typeof f.judgeSaw.prefers?.penalty === 'number'
    ? `; import's penalty ${round(f.judgeSaw.took.penalty)} vs ${round(f.judgeSaw.prefers.penalty)}` : '';
  console.log(`- ${f.id} [${f.cls}] ${f.site} (${f.build}): took "${f.took}", shadow prefers "${f.prefers}" — ${f.band} ${round(gap(f))} better${t ? ` (${t})` : ''}${later.length ? `; ${f.band === 'score' ? 'bands' : 'costs'} ${later.join(', ')}` : ''}${judge}`);
}
console.log(`\n${Math.round((performance.now() - t0) / 1000)} s`);

const out = opt('--json');
if (out) writeFileSync(out, JSON.stringify({ rows, findings, mismatches, decisions, perturbed }, null, 1));
