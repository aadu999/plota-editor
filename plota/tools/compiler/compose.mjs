// A0 Phase 6, experiment C for the composition optimizer (PR 6.1–6.7): the move families run on
// the review set's built documents, one family (or a list) at a time, and judged by the objective,
// which is the review's own score (PR 6.a: equal to score.mjs on 79 of 79).
//
//   node --import ./tests/resolve.mjs tools/compiler/compose.mjs <built-dir> <families|all|none>
//     [--extra <composition weights json>] [--budget <BUDGET json>] [--bent <points>] [--class <cls>] [--only id,id] [--json out.json]
//
// <built-dir> is a review build (`tools/review/run.sh` leaves it in out/head: doc/*.json and
// meta.json). <families> is a comma list of `moves/generators.ts` FAMILIES (`all` for every one,
// `none` for the drawing as built). Per diagram: the review score before and after, the moves kept,
// the search's steps and its mode-A closure, the optimizer's time; per class: the mean before and
// after, diagrams better / worse (by more than 0.01); and over the corpus fixtures the bench's
// routed crossings and bends (rcross, bends) before and after. Deterministic apart from times.
import { readFileSync, writeFileSync } from 'node:fs';

const ROOT = decodeURIComponent(new URL('../..', import.meta.url).pathname).replace(/\/$/, '');
const { optimizeDoc, budgetFor, BUDGET, scaleBudget } = await import(ROOT + '/src/layout/compiler/moves/index.ts');
const { FAMILIES: COMPOSITION } = await import(ROOT + '/src/layout/compiler/moves/generators.ts');
const { STRUCTURAL } = await import(ROOT + '/src/layout/compiler/moves/structural.ts');
const FAMILIES = { ...COMPOSITION, ...STRUCTURAL };
const { evaluateDoc } = await import(ROOT + '/src/layout/compiler/objective/index.ts');

const args = process.argv.slice(2);
const flag = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const [dir, fams] = args;
const only = new Set((flag('--only') ?? '').split(',').filter(Boolean));
const G = await import(ROOT + '/src/layout/compiler/moves/generators.ts');
if (flag('--bent')) G.setBent(+flag('--bent'));
if (flag('--budget')) Object.assign(BUDGET, JSON.parse(flag('--budget')));
const extraW = flag('--extra') ? JSON.parse(flag('--extra')) : null;
// composition terms (PR 6.2), loaded only when weighted
const { compositionTerms } = extraW ? await import(ROOT + '/src/layout/compiler/moves/composition.ts') : {};
const { SEARCH_ORDER } = await import(ROOT + '/src/layout/compiler/moves/generators.ts');
// `all`: the optimizer's list; `all+x,y`: that list with families x, y after it
const names = fams === 'all' ? SEARCH_ORDER.map((g) => g.kind) : fams === 'none' ? [] : fams.startsWith('all+') ? [...SEARCH_ORDER.map((g) => g.kind), ...fams.slice(4).split(',')] : fams.split(',');
const gens = names.map((n) => { if (!FAMILIES[n]) throw new Error(`unknown family ${n}`); return FAMILIES[n]; });
const cls = flag('--class');
// later stages (A0 PR 8.8-8.9): --stages '[{"gens":"a,b","budget":"x1"|{steps,routed},"diagnostic":true,"deep":{...}}]'
// a budget "xF" is budgetFor(E) scaled by F; `--diag` makes the first stage diagnostic too
const stagesSpec = flag('--stages') ? JSON.parse(flag('--stages')) : [];
const stagesFor = (E) => stagesSpec.map((st) => {
  const b = budgetFor(E);
  const budget = typeof st.budget === 'string' ? scaleBudget(b, +st.budget.slice(1)) : st.budget ?? b;
  return { gens: st.gens.split(',').map((n) => { if (!FAMILIES[n]) throw new Error(`unknown family ${n}`); return FAMILIES[n]; }), budget, diagnostic: !!st.diagnostic, deep: st.deep };
});
const meta = JSON.parse(readFileSync(`${dir}/meta.json`, 'utf8')).filter((m) => !m.error && (!only.size || only.has(m.id)) && (!cls || m.cls === cls));
const word = { R: 'LR', L: 'RL', D: 'TD', U: 'BT' };

const rows = [];
for (const m of meta) {
  const doc = JSON.parse(readFileSync(`${dir}/doc/${m.id}.json`, 'utf8'));
  const dirWord = word[m.declared] ?? undefined;
  const t0 = performance.now();
  const E = Object.keys(doc.edges).length;
  const r = optimizeDoc(doc, { dir: dirWord, gens, steps: gens.length ? budgetFor(E) : 0, extra: extraW ? (s) => compositionTerms(s, extraW) : undefined, stages: stagesFor(E) });
  const ms = performance.now() - t0;
  const before = r.before ?? evaluateDoc(doc, { dir: dirWord, declared: m.declared ?? null }).penalty;
  const evA = evaluateDoc(r.doc, { dir: dirWord, declared: m.declared ?? null });
  const evB = r.kept.length ? evaluateDoc(doc, { dir: dirWord, declared: m.declared ?? null }) : evA;
  rows.push({
    id: m.id, cls: m.cls, before: evB.penalty.score, after: evA.penalty.score, kept: r.kept, steps: r.search?.steps ?? 0,
    closure: r.search?.rerouted ?? 0, verified: r.verified, ms: Math.round(ms), sum: r.sum ?? null,
    rcross: [evB.measures.crossings, evA.measures.crossings], bends: [evB.measures.bends, evA.measures.bends],
  });
  void before;
  process.stderr.write(`${m.id}: ${evB.penalty.score} -> ${evA.penalty.score} ${r.kept.join(' ')} (${Math.round(ms)} ms, ${r.search?.steps ?? 0} steps)\n`);
}

const r2 = (v) => Math.round(v * 100) / 100;
const classes = [...new Set(rows.map((r) => r.cls))];
console.log(`families: ${names.join(', ') || 'none'}${extraW ? ` extra ${JSON.stringify(extraW)}` : ''}`);
console.log('| class | n | before | after | better | worse |');
console.log('|---|---:|---:|---:|---:|---:|');
for (const c of [...classes, 'overall']) {
  const rs = c === 'overall' ? rows : rows.filter((r) => r.cls === c);
  const mean = (k) => r2(rs.reduce((s, r) => s + r[k], 0) / rs.length);
  console.log(`| ${c} | ${rs.length} | ${mean('before')} | ${mean('after')} | ${rs.filter((r) => r.after < r.before - 0.01).length} | ${rs.filter((r) => r.after > r.before + 0.01).length} |`);
}
const corpus = rows.filter((r) => r.cls === 'corpus');
const sum = (k, i) => corpus.reduce((s, r) => s + r[k][i], 0);
console.log(`corpus rcross ${sum('rcross', 0)} -> ${sum('rcross', 1)}, bends ${sum('bends', 0)} -> ${sum('bends', 1)}; optimizer ${rows.reduce((s, r) => s + r.ms, 0)} ms over ${rows.length}, corpus ${corpus.reduce((s, r) => s + r.ms, 0)} ms; ${rows.reduce((s, r) => s + r.steps, 0)} steps, ${rows.filter((r) => r.kept.length).length} diagrams changed`);
for (const r of rows.filter((x) => x.kept.length || Math.abs(x.after - x.before) > 0.01)) console.log(`  ${r.id}: ${r.before} -> ${r.after} [${r.kept.join(' ')}]`);
if (flag('--json')) writeFileSync(flag('--json'), JSON.stringify(rows, null, 1));
