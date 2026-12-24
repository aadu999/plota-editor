// designReport.mjs <outdir> [--json]
//
// The editorial design rules (`src/layout/designRules.ts`) over a review run: reads
// <outdir>/report.json (tools/review/analyse.mjs, or the MCP review's), and prints per rule how
// many instances and how many diagrams, the label-gap distribution, and the diagrams over the
// complexity budget. A report beside the review — `tools/review/score.mjs` never reads it.
//
//   tools/review/run.sh --out /tmp/rev && node tools/audit/designReport.mjs /tmp/rev/head
import { readFileSync } from 'node:fs';
import { RULE_KEYS, RULE_TEXT } from '../../src/layout/designRules.ts';

const dir = process.argv[2];
if (!dir) { console.error('usage: designReport.mjs <outdir> [--json]'); process.exit(2); }
const rows = JSON.parse(readFileSync(`${dir}/report.json`, 'utf8')).filter((r) => r.detect?.design && !r.detect.design.error);

function summarise(list) {
  const rules = Object.fromEntries(RULE_KEYS.map((k) => [k, { instances: 0, diagrams: 0 }]));
  const gap = { onLine: 0, tight: 0, ok: 0, far: 0 };
  const over = [];
  const byClass = {};
  for (const r of list) {
    const d = r.detect.design;
    for (const k of RULE_KEYS) {
      const n = d.counts[k] ?? 0;
      rules[k].instances += n;
      if (n) rules[k].diagrams++;
      const c = (byClass[r.cls ?? '·'] ??= { n: 0 });
      if (n) c[k] = (c[k] ?? 0) + 1;
    }
    for (const g of Object.keys(gap)) gap[g] += d.labelGap?.[g] ?? 0;
    if (d.budget?.over) over.push({ id: r.id, cls: r.cls, ...d.budget });
  }
  for (const r of list) byClass[r.cls ?? '·'].n++;
  return { diagrams: list.length, rules, labelGap: gap, overBudget: over, byClass };
}

const s = summarise(rows);
if (process.argv.includes('--json')) { console.log(JSON.stringify(s, null, 1)); process.exit(0); }
const pad = (v, n) => String(v).padEnd(n), lp = (v, n) => String(v).padStart(n);
console.log(`${s.diagrams} diagrams (${dir})\n`);
console.log(pad('rule', 18) + lp('instances', 10) + lp('diagrams', 10) + '  what (source rule)');
for (const k of RULE_KEYS) console.log(pad(k, 18) + lp(s.rules[k].instances, 10) + lp(s.rules[k].diagrams, 10) + `  ${RULE_TEXT[k].label} (${RULE_TEXT[k].rule})`);
const g = s.labelGap, L = g.onLine + g.tight + g.ok + g.far;
console.log(`\nlabel chip vs its own line (${L} chips): on the line ${g.onLine}, under 6 px ${g.tight}, 6–10 px ${g.ok}, over 10 px ${g.far}`);
console.log(`over the complexity budget: ${s.overBudget.length} of ${s.diagrams}`);
for (const [cls, c] of Object.entries(s.byClass)) {
  const hit = RULE_KEYS.filter((k) => c[k]).map((k) => `${k} ${c[k]}`).join(', ');
  console.log(`  ${pad(cls, 14)} n=${lp(c.n, 3)}  diagrams with: ${hit || '—'}`);
}
