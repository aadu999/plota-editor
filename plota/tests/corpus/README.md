# Layout benchmark corpus

Answers one question that the unit tests cannot: **did a layout change actually
improve anything, or did it just move the problem?**

The unit tests assert invariants — nothing overlaps, no rank is lost, a `graph
LR` does not come out portrait. They pass equally well on a beautiful drawing
and an ugly one. This measures the drawing.

```bash
~/.nvm/versions/node/v22.23.2/bin/node --import ./tests/resolve.mjs tests/corpus/bench.mjs
```

(The `node` on PATH is v20 and cannot resolve the repo's `.ts` imports.)

| flag | effect |
|---|---|
| `--json` | machine-readable output |
| `--save` | rewrite `baseline.json` from this run |
| `--no-baseline` | suppress the Δ column |

A run prints one row per fixture and a Δ column against `baseline.json`. **Δ is
the output that matters** — the absolute numbers are only meaningful relative to
a previous run. Re-baseline with `--save` deliberately, as part of the commit
that changes the layout, never to make a diff go away.

Each fixture is Mermaid text read by the real reader (`src/io/mermaid.ts`), so
the bench measures what the product would draw. Nothing here re-lays anything
out.

## Comparing another engine

`engines.mjs` runs the Rust `plota-layout` prototype on the same fixtures and
measures it with the same code (`measureDoc`), printing `ts → rust` per cell.
It loads a prebuilt wasm bundle from `PLOTA_LAYOUT_WASM` and skips cleanly when
there is none. The crate is non-deterministic, so each fixture is compiled
`--runs=N` times (default 15) and the median sample is shown with the spread.
`--family=architecture|flowchart|auto` sets the crate's family hint.

```bash
~/.nvm/versions/node/v22.23.2/bin/node --import ./tests/resolve.mjs tests/corpus/engines.mjs --family=architecture
```

## Columns

`crossings` and `overlaps` come from the repo's own `measure()`
(`src/layout/metrics.ts`) through its own `graphOfDoc()`, so the container/leaf
split is the engine's. The rest are computed locally, because `measure()` has no
direction-aware aspect, no reading-order term and **no label term at all**:

- **aspect / band / dev** — against the target for the *declared* axis: LR/RL
  want `[1.0, 1.5]`, TB/BT the reciprocal. `max(w/h, h/w)` cannot tell "too
  tall" from "too wide" and was a real bug; this is signed.
- **ranks** — distinct columns along the declared axis.
- **read** — fraction of edges advancing the way a reader moves. Band-aware: a
  connector that turns into the next row of a wrapped drawing counts as
  forward, the way the last word of a line of text does. Rows are clustered at
  half the median node size, **not** by exact coordinate equality — that splits
  on a 10 px difference and scored a straight chain 0.60.
- **lblfit** — edge labels overlapping a node or another label, approximating
  each label as 7 px per character by 18 px at the edge midpoint.

## Known limits of this harness

State them before trusting a number:

- `lblfit` uses straight centre-to-centre midpoints. The real pipeline routes
  orthogonally and runs an avoidance pass (`src/routing/labels.ts`), so this
  **understates** collisions. Measured on `parcel`: this model says 0, the real
  router says 8 of 11 labels need a perpendicular lift and 7 pairs still
  overlap. Treat `lblfit` as a floor.
- Crossings are on straight lines, not on routed polylines. Two edges that do
  not cross as straight segments can still cross once routed.
- `edgeOcclusions` — an edge struck through an unrelated shape — is in
  `measure()` but is not surfaced here. It should be; it is the failure mode
  wrapping most needs to be gated on.

## Fixtures

`auth`, `git`, `chain`, `fanout`, `tree`, `parcel`, `grouped`, `dense` — chosen
to cover a long chain, back edges, a fan, a tree, subgraphs, and one chart dense
enough to be hard (20 nodes, 35 edges). `auth`, `git` and `parcel` are real
sources that were reported as drawn badly.

Add a fixture whenever a chart is reported. A fixture that reproduces a
complaint is worth more than one invented to be difficult.

## What it currently says

`dense` carries 13 crossings and is the only fixture with any. `fanout`, `tree`
and `grouped` fail the aspect band and are never reshaped, because the wrapping
pass bails below six ranks — a rank with six siblings in it is exactly as
unreadable as a six-rank strip and nothing touches it.

1 of 8 fixtures is inside the aspect band, against 4 of 8 before the wrapping
work. That is a deliberate trade: the objective ranks reading order above
squareness, so charts come out wider and read the way their author wrote them.
If that trade is ever revisited, the lever is the band ordering in
`snakeIfStrip`, not the aspect ceiling.

See `docs/internal/mermaid-import-and-layout.md` for why each of those is the
way it is.
