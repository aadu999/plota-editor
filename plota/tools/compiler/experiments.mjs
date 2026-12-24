// A0 Phase 4, experiments A and B: rank strategies with everything else fixed, ordering
// strategies with the ranks fixed — each installed in `layered` (`setLayeredStrategy`), never
// a default, and run through today's import, templates, finishing and router.
//
//   node --import ./tests/resolve.mjs tools/compiler/experiments.mjs list
//   node --import ./tests/resolve.mjs tools/compiler/experiments.mjs build <strategy> <dir>
//   node --import ./tests/resolve.mjs tools/compiler/experiments.mjs time  <strategy> <dir>
//   node --import ./tests/resolve.mjs tools/compiler/experiments.mjs table <root> <strategy>…
//   node --import ./tests/resolve.mjs tools/compiler/experiments.mjs judge <root> <judge> <strategy>…
//   node --import ./tests/resolve.mjs tools/compiler/experiments.mjs penalty <dir>
//
// `build` builds the review set into <dir> exactly as `tools/review/collect.mjs` does (it is
// that script, run with the strategy installed), then writes, per diagram, the lexicographic
// penalty (`evaluateDoc`, A0 §5) to penalty.json, the bench rows (`tests/corpus/bench.mjs`'s
// own `measureAll`) to bench.json, and `dense`'s layer crossings with their exact floor for
// its ranks to dense.json. Then `tools/review/measure.sh <dir>` and `analyse.mjs <dir>` score
// it (`tools/compiler/experiments.sh` runs the lot). `time` times the corpus import with the
// strategy (best of 5 per fixture, as the gate's `timing.mjs`) into time.json — run it alone,
// on a quiet machine. `table` prints the per-strategy tables against the first strategy named.
// `judge` simulates the strategies as judged candidates: per diagram, the first strategy named
// (the product) and each later one, built and routed, the better by <judge> shipped — `sum`
// (the objective: feasibility, then the review's weighted sum, `comparePenalty`), `sumhops`
// (the same with hops weighed as crossings, 4), `banded`
// (PR 2's bands, `compareBanded`) or `bandsum` (feasibility, then the four bands added raw) —
// and prints the review per class of what would ship, with every diagram worse than the
// product by more than the gate's 10 %.
//
// Deterministic apart from the times.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const ROOT = decodeURIComponent(new URL('../..', import.meta.url).pathname).replace(/\/$/, '');
const L = await import(ROOT + '/src/layout/algorithms/layered.ts');
const S = await import(ROOT + '/src/layout/compiler/structure/index.ts');
const { LANE_PITCH } = await import(ROOT + '/src/routing/overlap.ts');
const F = await import(ROOT + '/src/layout/serpentine.ts');

/** The strategies: experiment A (ranks) and B (ordering). `today` is the product. */
export const STRATEGIES = {
  today: null,
  // A — ranks, ordering as today
  weighted: { rank: S.weightedRanks },
  simplex: { rank: S.networkSimplexRanks },
  minwidth: { rank: (ids, e, f) => S.minWidthRanks(ids, e, f, S.minWidthOf(ids.length, 1)) },
  'minwidth-1.5': { rank: (ids, e, f) => S.minWidthRanks(ids, e, f, S.minWidthOf(ids.length, 1.5)) },
  // B — ordering, ranks as today
  sift: { refine: S.siftLayers },
  exact: { refine: S.exactSmallLayers },
  model: { modelOrder: true },
  'sift+exact': { refine: (l, b) => S.exactSmallLayers(S.siftLayers(l, b), b) },
  'sift+exact+model': { refine: (l, b) => S.exactSmallLayers(S.siftLayers(l, b), b), modelOrder: true },
  // Phase 5, PR 5.2 — corridors between ranks sized by the connectors spanning them (P14: n × LANE_PITCH + 32)
  corridors: { corridor: (n, gap) => Math.max(gap, n * LANE_PITCH + 32) },
  'corridors-exact': { corridor: (n) => n * LANE_PITCH + 32 },
  // Phase 5, PR 5.4 — structural folding (on in the product since 5.4): `nofold` measures without it
  nofold: { fold: false },
};

const [mode, name, dir] = process.argv.slice(2);
const install = (n) => {
  if (!(n in STRATEGIES)) { console.error(`unknown strategy ${n}; one of ${Object.keys(STRATEGIES).join(', ')}`); process.exit(2); }
  const { fold, ...layered } = STRATEGIES[n] ?? {};
  L.setLayeredStrategy(Object.keys(layered).length ? layered : null);
  F.setStructuralFold(fold ?? true);
};

if (mode === 'list') console.log(Object.keys(STRATEGIES).join('\n'));

/** penalty.json: every built document measured by the objective (`evaluateDoc`) as it is now. */
async function writePenalties(dir) {
  const { evaluateDoc } = await import(ROOT + '/src/layout/compiler/objective/index.ts');
  const meta = JSON.parse(readFileSync(`${dir}/meta.json`, 'utf8'));
  const pen = {};
  for (const m of meta) {
    if (m.error) continue;
    const doc = JSON.parse(readFileSync(`${dir}/doc/${m.id}.json`, 'utf8'));
    const dirWord = { R: 'LR', L: 'RL', D: 'TD', U: 'BT' }[m.declared] ?? 'TD';
    pen[m.id] = evaluateDoc(doc, { dir: dirWord, declared: m.declared ?? null }).penalty;
  }
  writeFileSync(`${dir}/penalty.json`, JSON.stringify(pen));
}

// `penalty <dir>`: re-measure a built strategy with the objective as it is now (no rebuild)
if (mode === 'penalty') await writePenalties(name);

if (mode === 'build') {
  install(name);
  // the review set, built as the review builds it
  process.argv = [process.argv[0], ROOT + '/tools/review/collect.mjs', dir];
  await import('../review/collect.mjs');
  await writePenalties(dir);
  const { measureAll } = await import(ROOT + '/tests/corpus/bench.mjs');
  writeFileSync(`${dir}/bench.json`, JSON.stringify(measureAll()));
  writeFileSync(`${dir}/dense.json`, JSON.stringify(await denseLayers()));
  console.log(`${name}: built`);
}

if (mode === 'time') {
  install(name);
  const { mermaidToDoc } = await import(ROOT + '/src/io/mermaid.ts');
  const { FIXTURES } = await import(ROOT + '/tests/corpus/fixtures.mjs');
  mermaidToDoc(FIXTURES[0].src);
  const out = {};
  for (const fx of FIXTURES) {
    let best = Infinity;
    for (let i = 0; i < 5; i++) { const t = performance.now(); mermaidToDoc(fx.src); best = Math.min(best, performance.now() - t); }
    out[fx.id] = Math.round(best);
  }
  writeFileSync(`${dir}/time.json`, JSON.stringify(out));
  console.log(`${name}: corpus ${Object.values(out).reduce((s, x) => s + x, 0)} ms`);
}

/**
 * `dense` as the ordering sees it: the leaves of the imported chart through `layered` alone
 * (as tests/layeredRestarts.test.mjs runs it), its layer crossings, and the least any ordering
 * of the same ranks reaches (`crossingFloor`, exact).
 */
async function denseLayers() {
  const { mermaidToDoc } = await import(ROOT + '/src/io/mermaid.ts');
  const { graphOfDoc } = await import(ROOT + '/src/layout/graph.ts');
  const { DEFAULT_SPACING } = await import(ROOT + '/src/layout/types.ts');
  const { FIXTURES } = await import(ROOT + '/tests/corpus/fixtures.mjs');
  const fx = FIXTURES.find((f) => f.id === 'dense');
  const g = graphOfDoc(mermaidToDoc(fx.src).doc);
  const nodes = g.nodes.filter((n) => !n.container);
  const out = L.layered({ nodes, edges: g.edges, direction: 'right', spacing: DEFAULT_SPACING, originX: 0, originY: 0 });
  // the layers and links the ordering saw, rebuilt from its ranks (dense is acyclic, no rows)
  const ids = nodes.map((n) => n.id);
  const back = L.findBackEdges(ids, g.edges);
  const layers = Array.from({ length: out.rankCount }, () => []);
  for (const id of ids) layers[out.rank[id]].push(id);
  const between = Array.from({ length: Math.max(0, out.rankCount - 1) }, () => []);
  let d = 0;
  const seen = new Set();
  for (const e of g.edges) {
    const [a, b] = back.has(`${e.from} ${e.to}`) ? [e.to, e.from] : [e.from, e.to];
    if (a === b || seen.has(`${a} ${b}`)) continue;
    seen.add(`${a} ${b}`);
    let prev = a;
    for (let r = out.rank[a] + 1; r < out.rank[b]; r++) { const id = ` d${d++}`; layers[r].push(id); between[r - 1].push([prev, id]); prev = id; }
    if (out.rank[b] > out.rank[a]) between[out.rank[b] - 1].push([prev, b]);
  }
  return { layerCrossings: out.layerCrossings, floor: S.crossingFloor(layers, between), ranks: out.rankCount, widest: Math.max(...layers.map((l) => l.length)) };
}

// ─────────────────────────────────────────────────────────── tables

if (mode === 'table') {
  const root = name;
  const names = process.argv.slice(4);
  const { byClass } = await import('../review/score.mjs');
  const { comparePenalty } = await import(ROOT + '/src/layout/compiler/objective/index.ts');
  const load = (n, f) => (existsSync(`${root}/${n}/${f}`) ? JSON.parse(readFileSync(`${root}/${n}/${f}`, 'utf8')) : null);
  const ref = names[0];
  const r2 = (v) => Math.round(v * 100) / 100;
  const runs = names.map((n) => ({
    n, report: (load(n, 'report.json') ?? []).filter((r) => r.score), pen: load(n, 'penalty.json') ?? {},
    bench: load(n, 'bench.json') ?? [], time: load(n, 'time.json'), dense: load(n, 'dense.json'), meta: load(n, 'meta.json') ?? [],
  }));
  const base = runs[0];
  const classes = byClass(base.report).map((c) => c.cls);
  const md = (head, rows) => [`| ${head.join(' | ')} |`, `|${head.map((_, i) => (i ? '---:' : '---')).join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');

  // 1. review per class (mean penalty) and better/worse diagrams (> 0.5, the sheet's threshold)
  console.log(`\n### Review (tools/review/score.mjs), mean penalty per class; better/worse by > 0.5 against \`${ref}\`\n`);
  console.log(md(['strategy', ...classes, 'overall', 'better', 'worse'], runs.map((r) => {
    const cl = new Map(byClass(r.report).map((c) => [c.cls, c.mean]));
    const all = byClass(r.report, () => 'all')[0]?.mean;
    const bs = new Map(base.report.map((x) => [x.id, x.score.penalty]));
    let better = 0, worse = 0;
    for (const x of r.report) { const b = bs.get(x.id); if (b === undefined) continue; if (x.score.penalty < b - 0.5) better++; if (x.score.penalty > b + 0.5) worse++; }
    return [r.n, ...classes.map((c) => (cl.get(c) ?? NaN).toFixed(2)), (all ?? NaN).toFixed(2), r === base ? '—' : better, r === base ? '—' : worse];
  })));

  // 2. lexicographic penalty: per class, diagrams better / equal / worse by comparePenalty; summed bands
  console.log(`\n### Lexicographic penalty (\`evaluateDoc\`, A0 §5) against \`${ref}\`: diagrams better / worse per class; bands summed per 10 connectors\n`);
  console.log(md(['strategy', ...classes.map((c) => `${c} +/−`), 'struck', 'tracing', 'tidy', 'page'], runs.map((r) => {
    const per = classes.map((c) => {
      let b = 0, w = 0;
      for (const m of base.meta.filter((x) => x.cls === c && !x.error)) {
        const p = r.pen[m.id], q = base.pen[m.id];
        if (!p || !q) continue;
        const k = comparePenalty(p, q);
        if (k < 0) b++; else if (k > 0) w++;
      }
      return r === base ? '—' : `${b}/${w}`;
    });
    const sum = { struck: 0, tracing: 0, tidy: 0, page: 0 };
    for (const p of Object.values(r.pen)) {
      const d = Math.max(p.connectors, 6) / 10;
      for (const k of ['struck', 'tracing', 'tidy']) sum[k] += p.bands[k] / d;
      sum.page += p.bands.page;
    }
    return [r.n, ...per, r2(sum.struck), r2(sum.tracing), r2(sum.tidy), r2(sum.page)];
  })));

  // 3. bench: summed rcross / bends / rlen, aspect out of band, and fixtures changed
  console.log(`\n### Bench (tests/corpus/bench.mjs, ${base.bench.length} fixtures), totals; fixtures better/worse on rcross against \`${ref}\`\n`);
  console.log(md(['strategy', 'rcross', 'bends', 'rlen', 'rover', 'rlab', 'in band', 'mean aspect', 'rcross +/−', 'changed'], runs.map((r) => {
    const ok = r.bench.filter((x) => x.ok);
    const sum = (k) => ok.reduce((s, x) => s + (x[k] ?? 0), 0);
    const bb = new Map(base.bench.map((x) => [x.id, x]));
    let b = 0, w = 0, changed = 0;
    for (const x of ok) {
      const y = bb.get(x.id); if (!y) continue;
      if (x.rcross < y.rcross) b++; if (x.rcross > y.rcross) w++;
      if (x.rcross !== y.rcross || x.bends !== y.bends || x.rlen !== y.rlen || x.W !== y.W || x.H !== y.H) changed++;
    }
    return [r.n, sum('rcross'), sum('bends'), Math.round(sum('rlen')), sum('rover'), sum('rlab'), ok.filter((x) => x.band === 'PASS').length,
      r2(ok.reduce((s, x) => s + x.aspect, 0) / Math.max(1, ok.length)), r === base ? '—' : `${b}/${w}`, r === base ? '—' : changed];
  })));

  // 4. time: corpus import (best of 5) and the review build; dense
  console.log(`\n### Time and \`dense\`\n`);
  console.log(md(['strategy', 'corpus import ms', 'slowest fixture ×', 'review build s', 'dense layer crossings', 'dense floor (its ranks)', 'dense ranks', 'dense widest layer'], runs.map((r) => {
    const t = r.time, tb = base.time;
    let worst = '';
    if (t && tb) {
      let k = 1, at = '';
      for (const [id, ms] of Object.entries(t)) { const b = tb[id]; if (b && ms - b > 20 && ms / b > k) { k = ms / b; at = id; } }
      worst = at ? `${r2(k)} (${at})` : '≤ +20 ms';
    }
    const tot = t ? Object.values(t).reduce((s, x) => s + x, 0) : '';
    return [r.n, tot, worst, r2(r.meta.reduce((s, m) => s + (m.msTotal ?? 0), 0) / 1000), r.dense?.layerCrossings ?? '', r.dense?.floor ?? 'n/a', r.dense?.ranks ?? '', r.dense?.widest ?? ''];
  })));

  // 5. per-diagram review moves > 0.5, for the write-up
  if (process.env.DETAIL) {
    for (const r of runs.slice(1)) {
      const bs = new Map(base.report.map((x) => [x.id, x.score.penalty]));
      const moves = r.report.map((x) => ({ id: x.id, cls: x.cls, b: bs.get(x.id), h: x.score.penalty })).filter((x) => x.b !== undefined && Math.abs(x.h - x.b) > 0.5)
        .sort((a, b) => (b.h - b.b) - (a.h - a.b));
      console.log(`\n${r.n}: ` + moves.map((m) => `${m.id} ${m.b.toFixed(2)}→${m.h.toFixed(2)}`).join(', '));
    }
  }
}

// ─────────────────────────────────────────────────────────── judged candidates

if (mode === 'judge') {
  const root = name, judge = dir;
  const names = process.argv.slice(5);
  const O = await import(ROOT + '/src/layout/compiler/objective/index.ts');
  const { byClass } = await import('../review/score.mjs');
  const load = (n, f) => JSON.parse(readFileSync(`${root}/${n}/${f}`, 'utf8'));
  const bandsum = (a, b) => {
    const fa = O.feasible(a.feasibility), fb = O.feasible(b.feasibility);
    if (fa !== fb || !fa) return O.comparePenalty(a, b);
    const s = (p) => Math.round(100 * (p.bands.struck + p.bands.tracing + p.bands.tidy + p.bands.page)) / 100;
    return s(a) - s(b) || O.comparePenalty(a, b);
  };
  // the objective's sum with hops weighed as crossings (4), as the bands weigh them — a sensitivity check
  const withHops = (p) => {
    const den = Math.max(p.connectors, 6) / 10;
    return Math.round(100 * ((p.bands.struck + p.bands.tracing + p.bands.tidy) / den + p.bands.page)) / 100;
  };
  const sumhops = (a, b) => {
    const fa = O.feasible(a.feasibility), fb = O.feasible(b.feasibility);
    if (fa !== fb || !fa) return O.comparePenalty(a, b);
    return withHops(a) - withHops(b) || O.comparePenalty(a, b);
  };
  const cmp = { sum: O.comparePenalty, sumhops, banded: O.compareBanded, bandsum }[judge];
  if (!cmp) { console.error(`unknown judge ${judge}; sum, sumhops, banded or bandsum`); process.exit(2); }
  const runs = names.map((n) => ({ n, pen: load(n, 'penalty.json'), rep: new Map(load(n, 'report.json').filter((r) => r.score).map((r) => [r.id, r])) }));
  const base = runs[0];
  const shipped = [], worse = [], picks = {};
  for (const [id, r0] of base.rep) {
    let best = base;
    for (const r of runs.slice(1)) {
      if (!r.pen[id] || !r.rep.has(id) || !best.pen[id]) continue;
      if (cmp(r.pen[id], best.pen[id]) < 0) best = r;
    }
    const r = best.rep.get(id);
    picks[best.n] = (picks[best.n] ?? 0) + 1;
    shipped.push(r);
    const b = r0.score.penalty, h = r.score.penalty;
    if (h > b * 1.10 + 0.05) worse.push(`${id} ${b.toFixed(2)} → ${h.toFixed(2)} (${best.n})`);
  }
  const cl = byClass([...base.rep.values()]).map((c) => c.cls);
  const mean = (rows) => new Map(byClass(rows).map((c) => [c.cls, c.mean]));
  const m0 = mean([...base.rep.values()]), m1 = mean(shipped);
  const all = (rows) => byClass(rows, () => 'all')[0].mean;
  const md = (head, rows) => [`| ${head.join(' | ')} |`, `|${head.map((_, i) => (i ? '---:' : '---')).join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');
  console.log(`\n### Judged candidates (${judge}): ${names.join(' vs ')}; picks ${Object.entries(picks).map(([k, v]) => `${k} ${v}`).join(', ')}\n`);
  console.log(md(['', ...cl, 'overall'], [
    [base.n, ...cl.map((c) => m0.get(c).toFixed(2)), all([...base.rep.values()]).toFixed(2)],
    [`judged (${judge})`, ...cl.map((c) => m1.get(c).toFixed(2)), all(shipped).toFixed(2)],
  ]));
  const classesWorse = cl.filter((c) => m1.get(c) > m0.get(c) + 0.02);
  console.log(`\nclasses worse: ${classesWorse.length ? classesWorse.join(', ') : 'none'}; diagrams worse > 10 %: ${worse.length ? worse.join(', ') : 'none'}`);
}
