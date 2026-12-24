// A0 PR 9.1: alternative plans measured per graph class. Each alternative rewrites the planner's
// plan (`setPlanOverride`); every Mermaid chart of the corpus and the review set is imported under
// it and scored by the objective (the review's own score, A0 PR 6.a), with its routed crossings and
// time. Prints per class: mean score, Δ against today's plan, charts better / worse, time.
//
//   node --import ./tests/resolve.mjs tools/compiler/plans.mjs [--only alt,alt] [--phm]
import { readFileSync } from 'node:fs';

const ROOT = process.env.ROOT ?? decodeURIComponent(new URL('../..', import.meta.url).pathname).replace(/\/$/, '');
const { mermaidToDoc } = await import(ROOT + '/src/io/mermaid.ts');
const { evaluateDoc } = await import(ROOT + '/src/layout/compiler/objective/index.ts');
const { setPlanOverride, lastPlan, planName, CAPABILITIES } = await import(ROOT + '/src/layout/compiler/plan/index.ts');
const { budgetFor } = await import(ROOT + '/src/layout/compiler/moves/optimize.ts');
const { structuralBudget, structuralStageCount } = await import(ROOT + '/src/layout/compiler/moves/compose.ts');
const { FIXTURES } = await import(ROOT + '/tests/corpus/fixtures.mjs');
const { ARCHETYPES } = await import(ROOT + '/tests/corpus/archetypes.mjs');

const args = process.argv.slice(2);
const flag = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const only = (flag('--only') ?? '').split(',').filter(Boolean);
const charts = [
  ...FIXTURES.map((f) => ({ id: f.id, cls: 'corpus', src: f.src })),
  ...ARCHETYPES.filter((a) => /^\s*(flowchart|graph)\b/m.test(a.src)).map((a) => ({ id: a.id, cls: a.cls, src: a.src })),
  ...(args.includes('--phm') ? [{ id: 'phm', cls: 'phm', src: readFileSync(ROOT + '/tests/corpus/phm.mmd', 'utf8') }] : []),
];
const dirOf = (src) => /^\s*(?:flowchart|graph)\s+(LR|RL|TD|TB|BT)/m.exec(src)?.[1] ?? 'TD';
const named = (p) => ({ ...p, name: planName(p) });
const greedy = (p) => ({ ...p, optimiser: { policy: 'greedy', budget: budgetFor(p.features.connectors), stages: 0, stageBudget: null } });

/** The alternatives: each a plan rewrite, applied only where it changes the plan. */
const ALTS = {
  today: (p) => p,
  // the compiler's constructor judged on every chart up to twelve sections, whatever its size
  'challenger-all': (p) => (p.construction.challenger || p.construction.primary !== 'legacy' || p.features.sections > 12 ? p
    : named({ ...p, construction: { primary: 'legacy', challenger: p.features.containers ? 'hierarchical' : 'compiler' } })),
  // the compiler's constructor judged up to 1.5x its measured bound
  'challenger-1.5x': (p) => {
    const f = p.features, cap = f.containers ? CAPABILITIES.hierarchical.maxShapesFramed : CAPABILITIES.compiler.maxShapes;
    return p.construction.challenger || f.sections > 12 || f.shapes > 1.5 * cap ? p
      : named({ ...p, construction: { primary: 'legacy', challenger: f.containers ? 'hierarchical' : 'compiler' } });
  },
  // no challenger anywhere (what the judged compiler buys)
  'no-challenger': (p) => named({ ...p, construction: { ...p.construction, challenger: null } }),
  // the optimiser past twelve sections (greedy)
  'optimiser-many': (p) => (p.optimiser.policy !== 'none' || p.features.shapes > 120 ? p : named(greedy(p))),
  // greedy only where staged
  'greedy-only': (p) => (p.optimiser.policy === 'staged' ? named(greedy(p)) : p),
  // staged on large charts
  'staged-large': (p) => (p.optimiser.policy === 'greedy' ? named({ ...p, optimiser: { ...p.optimiser, policy: 'staged', stages: structuralStageCount(), stageBudget: structuralBudget(p.features.connectors) } }) : p),
  // both finishing orders where one is finished
  'both-orders': (p) => (p.arrangement.finishing === 'one-order' ? named({ ...p, arrangement: { ...p.arrangement, finishing: 'both-orders' } }) : p),
  // macro arrangement from three sections
  'macro-3': (p) => (!p.arrangement.macro && p.features.containers && p.features.topFrames >= 3 && p.features.topFrames < 5 && p.features.shapes <= 120 ? named({ ...p, arrangement: { ...p.arrangement, macro: true } }) : p),
};

const run = (alt) => {
  setPlanOverride(ALTS[alt]);
  const out = new Map();
  for (const c of charts) {
    const t = performance.now();
    const doc = mermaidToDoc(c.src).doc;
    const ms = performance.now() - t;
    const ev = evaluateDoc(doc, { dir: dirOf(c.src) });
    out.set(c.id, { cls: c.cls, score: ev.penalty.score, crossings: ev.measures.crossings, ms, plan: lastPlan()?.name });
  }
  setPlanOverride(null);
  return out;
};

const base = run('today');
const classes = [...new Set(charts.map((c) => c.cls))];
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
for (const alt of Object.keys(ALTS)) {
  if (alt === 'today' || (only.length && !only.includes(alt))) continue;
  const r = run(alt);
  const rows = [];
  let changed = 0, worseClass = 0, betterClass = 0;
  for (const cls of [...classes, 'all']) {
    const ids = charts.filter((c) => cls === 'all' || c.cls === cls).map((c) => c.id);
    const b = mean(ids.map((id) => base.get(id).score)), a = mean(ids.map((id) => r.get(id).score));
    const better = ids.filter((id) => r.get(id).score < base.get(id).score - 0.01).length;
    const worse = ids.filter((id) => r.get(id).score > base.get(id).score + 0.01).length;
    const touched = ids.filter((id) => r.get(id).plan !== base.get(id).plan).length;
    const tb = ids.reduce((s, id) => s + base.get(id).ms, 0), ta = ids.reduce((s, id) => s + r.get(id).ms, 0);
    if (cls === 'all') changed = touched;
    else if (a > b + 0.02) worseClass++; else if (a < b - 0.02) betterClass++;
    rows.push(`  ${cls.padEnd(14)} ${b.toFixed(2).padStart(6)} -> ${a.toFixed(2).padStart(6)}  Δ ${(a - b).toFixed(2).padStart(6)}  better ${better} worse ${worse}  plans changed ${touched}  time ${(ta / Math.max(1, tb)).toFixed(2)}x`);
  }
  console.log(`${alt}: ${changed} charts re-planned, classes better ${betterClass} / worse ${worseClass}`);
  for (const l of rows) console.log(l);
}
