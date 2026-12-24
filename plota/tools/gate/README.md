# Release gate

    tools/gate/run.sh <base-rev> [allow-file]

No phase may make Plota worse. The gate fails on:

1. any failing test (`npm test`);
2. any review class mean, or the overall mean, worse than at `<base-rev>`
   (`tools/review/run.sh --base`, 0.02 noise allowance);
3. any single diagram worse by more than 10 % that is not listed in the allow
   file — one id per line, each a trade stated in the commit;
4. layout time: a corpus fixture more than 1.25× and 50 ms slower, or the
   corpus total more than 1.10× (`time:<id>` / `time:total` in the allow file
   for a stated trade).

About 5–6 minutes. Every layout-compiler phase (`A0-layout-compiler.md`) runs
it against the branch head it started from before it is merged.

## One ruler for both sides

`tools/review/run.sh --base <rev>` checks `<rev>` out in a temporary worktree
and **builds** its drawings with that tree's code (`collect.mjs` is this
tree's, run with `ROOT` = the base tree: the base's layout, router, exporter
and routed metrics). Everything after the build is this tree's: the browser
measurements (`measure.sh`, `geomAll.js`), the detectors
(`tools/audit/detectors.mjs`, with the design rules of this tree's
`src/layout/designRules.ts`), the score (`tools/review/score.mjs`) and the
sheet. So when a commit changes the ruler — a new term or a new weight — the
base is re-scored with the new ruler and the gate's Δ shows only what the
drawings changed; a ruler-only commit gates at Δ 0.00 on every class. The
absolute means move with the ruler; compare them only within one run.
(2026-10-08: the design terms, `DESIGN_TERMS` / `DESIGN_PAGE_TERMS`, were
added this way — overall 4.40 → 4.62 on both sides, Δ 0.00.)
