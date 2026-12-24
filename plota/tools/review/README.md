# Review sheet

One page that answers "did this change make the diagrams better, everywhere?" without pasting
anything into another tool (M14, `docs/internal/architecture/90-quality-roadmap.md`).

    tools/review/run.sh                    # this tree only
    tools/review/run.sh --base 9397fa3     # before/after against any git revision
    tools/review/run.sh --base main --out /tmp/rev

Writes `out/review.html` (self-contained: open it from disk), plus `out/scores.txt` (per diagram,
per class, overall), `out/summary.md` (the class table, to paste into a commit) and
`out/review.json` (scores only, for scripts). About 80 s with a base, 45 s without. Needs Node 22
(found under `~/.nvm` if `node` is older) and the gstack `browse` binary.

## What is on it

Every diagram of three sets, 77 in all:

| set | source | why |
|---|---|---|
| corpus | `tests/corpus/fixtures.mjs` | the reported charts and the generated budget charts |
| templates | `src/dsl/templates.ts` | what ships |
| archetypes | `tests/corpus/archetypes.mjs` | 8 realistic classes × LR/TD × 3 seeds, 8–90 shapes: microservice architecture (6–14 sections), data/ETL pipeline, CI/CD with gates, state machine, incident runbook, org tree, ERD, cross-team swimlane |

Archetypes are review material, **not** a gate: they are not in the bench, `baseline.json` or the
fixtures, so changing one never churns a regression number. With `--base`, the base revision is
checked out in a temporary `git worktree` and its corpus and templates are built from *its*
source; the archetypes, detectors and score always come from *this* tree, so both sides are
measured with one ruler.

Each card shows the drawing (markers on the worst defects: red = struck text or shape, orange =
which line goes where, grey = untidy), its penalty and its top five defects with the points each
costs. With a base, before and after sit side by side, sorted worst regression first; the class
table at the top counts diagrams better / worse by more than 0.5. Click a drawing to see it full
size.

## The score (`score.mjs`)

    penalty = 10 × Σ (weight × instances) / max(connectors, 6)  +  Σ page terms

Lower is better. The connector part is **points per 10 connectors**, so an 8-connector state
machine and a 90-connector org chart are on one scale (one crossing in ten connectors = 4 points;
the floor of 6 stops one defect on a tiny chart from topping every table). Page terms (fill,
aspect, empty holes, sparse or slack frames, sections out of order, irregular sizes) are flat and
light: a roomy page is still readable, a struck label is not.

Weights are by how badly the defect reads (full table, with the reason for each, under "Weights
and why" on the sheet and in `TERMS`):

| tier | points | defects |
|---|---|---|
| A — text or shape struck | 5–8 | connector through a shape (8), through a frame title (6), through a label (6), label on label (6), label on shape / on title, connector through its own shape (5), text spilling out of its shape (4) |
| B — which line goes where | 2–5 | two connectors on one track (5), crossing (4), Yes/No sharing a track (4), doubled line (4), label nearer another line (4), end short of its shape (3), through a foreign frame (2.5), two heads on one point, label far, detour (2) |
| C — untidy | 0.25–1.5 | against the flow (1.5), title band, border ride, jog, head after bend, head on corner, decision off vertex (1), crowded heads, lifted label, near-miss alignment, crowded channel, extra bends (≤ 0.5) |
| C — design (`DESIGN_TERMS`, 2026-10-08) | 0.25–1 | crossing without a hop (1), attach points under 12 px apart on one face (both ends), parallel runs 9–12 px apart, port within 8 px of a corner (0.5), elbow tighter than r = 6 (0.25) |
| page — design (`DESIGN_PAGE_TERMS`) | flat | connector labels over 14 characters (0.1 each, cap 1), more than 2 accented elements (0.3) |

The design terms are the editorial rules of `src/layout/designRules.ts` (the MIT `diagram-design`
rules, `docs/internal/architecture/85-design-rules.md`), read from the detectors' separate `design`
report. Over-budget, label on / near its line, shadow, radius and accessibility stay at 0
(advice). They are kept out of `TERMS` / `PAGE_TERMS` because those two are mirrored term for
term by the layout compiler's objective (`src/layout/compiler/objective/penalty.ts`); the
compiler does not optimise the design terms.

Inputs are the audit detectors (`tools/audit/detectors.mjs`, measured on the exported SVG) and
the routed metrics (`src/layout/routedMetrics.ts`). Where both see the same thing (labels crossed,
labels overlapping) the larger count is taken, never the sum. Length-type defects (doubled lines,
foreign-frame transits, border rides, title-band runs) scale by their measured length, clamped to
0.5–2×. Pairwise detectors (near-miss alignment) are capped at half the connector count. The score
is a pure function of its inputs; `tests/reviewScore.test.mjs` pins that, and that the archetype
generators give the same text for the same seed. It does **not** pin score values: they are meant
to move.

## Pipeline

| step | file | |
|---|---|---|
| build | `collect.mjs` | builds every diagram from `ROOT` the way a paste / a template does (`tools/audit/lib.mjs`), writes the SVG, the doc and the routed metrics, and one `measure.html` with every SVG in its own shadow root |
| measure | `measure.sh`, `geomAll.js` | browser outlines and text boxes for all diagrams after one page load, and icon ink boxes (`tools/audit/iconInk.mjs`) |
| detect + score | `analyse.mjs` | `analyseDiagram` + `scoreDiagram` per diagram → `report.json` |
| page | `sheet.mjs` | `review.html`, `review.json`, `summary.md` |

The head build runs while the base builds; the browser steps run one after the other.

## Adding an archetype class

Add a generator to `tests/corpus/archetypes.mjs` (use the `rng` it is given, never
`Math.random`), register it in `CLASSES` with three sizes, and run the test. Realistic labels
matter: the detectors measure text boxes, so "Step 3" hides label problems that "Request change
approval" shows.
