/**
 * The layout regression gate — WP-03.
 *
 * The unit tests assert invariants: nothing overlaps, no rank is lost, a
 * `graph LR` does not come out portrait. They pass equally well on a beautiful
 * drawing and an ugly one. This asserts the *drawing*, against
 * `tests/corpus/baseline.json`.
 *
 * Why it exists as a test rather than a habit: the house rule — every layout
 * change comes with a number — was enforced by discipline alone, and discipline
 * does not survive a hurried afternoon. Three separate times in this engine's
 * history a change that was obviously an improvement made the measured drawing
 * worse. Each was caught by measuring. This is the measurement, run
 * automatically.
 *
 * It lives in `tests/` and not in `tests/corpus/` for one blunt reason: the
 * suite runs `tests/*.test.mjs`, which does not match a subdirectory. A gate
 * that never runs is worse than no gate, because it looks like cover.
 *
 * **It measures through `bench.mjs`'s own `measureAll()`** rather than
 * reimplementing anything. A gate with its own copy of the measurement would
 * eventually disagree with the table, and the table is what people read.
 *
 * ## When this fails
 *
 * Read the message: it names the fixture, the metric, the baseline, the actual
 * and the direction. Then decide which of two things happened.
 *
 * 1. **A regression.** Fix it.
 * 2. **A deliberate trade** — a better drawing that costs one metric. Say so in
 *    the commit message with the numbers, then re-baseline:
 *
 *        node --import ./tests/resolve.mjs tests/corpus/bench.mjs --save
 *
 * `--save` is part of the commit that changes the layout, never a way to make a
 * red test go away.
 *
 * See `docs/internal/architecture/10-foundations.md`.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
/**
 * Loaded lazily, and that is not a style choice. `bench.mjs` uses top-level
 * `await import()`, which makes it an async module; a static import of one
 * makes *this* module async too, and its `test()` calls then register after the
 * runner has already decided what the file contains. The symptom is a file that
 * reports a single passing test and silently runs none of them.
 */
let cached = null;
const corpus = async () => {
  if (!cached) {
    const { measureAll } = await import('./corpus/bench.mjs');
    cached = { measureAll, rows: measureAll() };
  }
  return cached;
};

const HERE = dirname(fileURLToPath(import.meta.url));
const BASELINE = join(HERE, 'corpus', 'baseline.json');
const RESAVE = 'node --import ./tests/resolve.mjs tests/corpus/bench.mjs --save';

/**
 * How much each metric may move before it is a regression.
 *
 * Crossings, overlaps, occlusions and label-on-node hits are **integers
 * describing a broken drawing** and get a tolerance of zero. Allowing "just one
 * more crossing" by tolerance is exactly how a layout engine rots: every change
 * costs one, no change is ever blamed, and a year later the drawings are
 * spaghetti and nothing in the history says when.
 *
 * Aspect, reading order and edge length get a band, because they move with
 * font metrics and a pixel of node sizing should not fail a build.
 *
 * `lift` is bounded but not zero: the avoidance pass legitimately moves a
 * caption when a layout changes shape, and a small change there is noise.
 */
const TOLERANCE = {
  cross:    { max: 0,    kind: 'abs', what: 'edge crossings' },
  overlap:  { max: 0,    kind: 'abs', what: 'node overlaps' },
  occl:     { max: 0,    kind: 'abs', what: 'edges struck through a shape' },
  labelfit: { max: 0,    kind: 'abs', what: 'label collisions' },
  lift:     { max: 2,    kind: 'abs', what: 'labels pushed off the line' },
  rcross:   { max: 0,    kind: 'abs', what: 'crossings between connectors as the canvas routes them' },
  rover:    { max: 0,    kind: 'abs', what: 'pairs of connectors drawn on one track' },
  rlab:     { max: 0,    kind: 'abs', what: 'labels with another connector through them' },
  rlen:     { max: 0.05, kind: 'rel', what: 'total routed connector length' },
  dev:      { max: 0.15, kind: 'abs', what: 'aspect deviation from the band' },
  read:     { max: 0.02, kind: 'abs', what: 'reading order', higherIsBetter: true },
};

const baseline = existsSync(BASELINE)
  ? JSON.parse(readFileSync(BASELINE, 'utf8'))
  : null;

test('the corpus baseline exists', () => {
  assert.ok(baseline, `no ${BASELINE}. Create it with:\n  ${RESAVE}`);
});

test('every fixture parses and measures', async () => {
  const { rows } = await corpus();
  const broken = rows.filter((r) => !r.ok).map((r) => `${r.id}: ${r.error}`);
  assert.deepEqual(broken, [],
    `a fixture that will not measure hides every regression in it:\n  ${broken.join('\n  ')}`);
});

test('the baseline covers every fixture, and no stale ones', async () => {
  const { rows } = await corpus();
  // A fixture added without re-baselining silently escapes the gate, which is
  // worse than having no gate — it looks covered.
  const ours = new Set(rows.map((r) => r.id));
  const theirs = new Set(Object.keys(baseline ?? {}));
  const missing = [...ours].filter((id) => !theirs.has(id));
  const stale = [...theirs].filter((id) => !ours.has(id));
  assert.deepEqual(missing, [],
    `these fixtures are not in the baseline and are therefore unguarded.\n`
    + `  ${missing.join(', ')}\nRe-baseline with:\n  ${RESAVE}`);
  assert.deepEqual(stale, [],
    `the baseline names fixtures that no longer exist: ${stale.join(', ')}`);
});

test('no fixture regresses on any measured quality', async () => {
  const { rows } = await corpus();
  const byId = new Map(rows.map((r) => [r.id, r]));
  const fails = [];
  for (const [id, base] of Object.entries(baseline ?? {})) {
    const row = byId.get(id);
    if (!row?.ok || !base?.ok) continue;
    for (const [metric, rule] of Object.entries(TOLERANCE)) {
      const was = base[metric];
      const now = row[metric];
      if (typeof was !== 'number' || typeof now !== 'number') continue;
      // `read` is the one where higher is better; everything else is a cost
      const delta = rule.higherIsBetter ? was - now : now - was;
      // `rel` is a fraction of the baseline: length moves with node sizing
      const worse = rule.kind === 'rel' ? delta / Math.max(1, was) : delta;
      if (worse > rule.max + 1e-9) {
        fails.push(
          `${id}.${metric} (${rule.what}): baseline ${was}, now ${now}`
          + (rule.max ? ` — tolerance ${rule.max}` : ' — no tolerance'),
        );
      }
    }
  }
  assert.deepEqual(fails, [],
    `\n  ${fails.join('\n  ')}\n\n`
    + `If this is a deliberate trade, say so in the commit with the numbers and\n`
    + `re-baseline:\n  ${RESAVE}\n`);
});

test('the corpus totals do not drift', async () => {
  const { rows } = await corpus();
  // A per-fixture gate can be satisfied while the corpus as a whole slides —
  // one fixture improves, another degrades within tolerance, repeatedly.
  const sum = (rs, k) => rs.filter((r) => r.ok).reduce((s, r) => s + (r[k] ?? 0), 0);
  const baseRows = Object.values(baseline ?? {});
  for (const k of ['cross', 'overlap', 'occl', 'rcross', 'rover']) {
    assert.ok(sum(rows, k) <= sum(baseRows, k),
      `corpus total ${k}: baseline ${sum(baseRows, k)}, now ${sum(rows, k)}.\n`
      + `Every fixture may be inside tolerance and the corpus still worse.`);
  }
});

test('the invariants hold everywhere, baseline or not', async () => {
  const { rows } = await corpus();
  // These are not "do not regress" — they are "never, at any baseline". A
  // baseline recording an overlap would be a bug in the baseline.
  const bad = [];
  for (const r of rows) {
    if (!r.ok) continue;
    if (r.overlap > 0) bad.push(`${r.id}: ${r.overlap} node overlaps`);
    if (!Number.isFinite(r.W) || r.W <= 0) bad.push(`${r.id}: width ${r.W}`);
    if (!Number.isFinite(r.H) || r.H <= 0) bad.push(`${r.id}: height ${r.H}`);
  }
  assert.deepEqual(bad, [], `\n  ${bad.join('\n  ')}`);
});

test('measuring is deterministic', async () => {
  const { measureAll, rows } = await corpus();
  const byId = new Map(rows.map((r) => [r.id, r]));
  // WP-02 made the document id content-derived; this is the property that
  // guarantee exists for. A gate on a non-deterministic measurement is a flaky
  // test, and a flaky gate gets deleted.
  const again = measureAll();
  const drift = [];
  for (const r of again) {
    const first = byId.get(r.id);
    if (!first?.ok || !r.ok) continue;
    for (const k of ['W', 'H', 'cross', 'occl', 'lift', 'rcross', 'rover', 'rlab', 'rlen', 'overlap', 'labelfit']) {
      if (first[k] !== r[k]) drift.push(`${r.id}.${k}: ${first[k]} then ${r[k]}`);
    }
  }
  assert.deepEqual(drift, [], `\n  ${drift.join('\n  ')}`);
});

test('the gate is fast enough to keep', async () => {
  const { measureAll } = await corpus();
  // It runs in the normal suite. A gate that makes the suite slow gets skipped,
  // and a skipped gate is not a gate.
  // scaled by machine load, as tests/layoutBudget.test.mjs is: a reference
  // chart timed just before (~85 ms idle); the factor never goes below 1
  const { mermaidToDoc } = await import('../src/io/mermaid.ts');
  const { FIXTURES } = await import('./corpus/fixtures.mjs');
  const ref = FIXTURES.find((f) => f.id === 'gen-flow-a').src;
  mermaidToDoc(ref);
  let best = Infinity;
  for (let i = 0; i < 3; i++) { const t = performance.now(); mermaidToDoc(ref); best = Math.min(best, performance.now() - t); }
  const k = Math.max(1, best / 85);
  const t0 = Date.now();
  measureAll();
  const ms = Date.now() - t0;
  assert.ok(ms < 10_000 * k, `corpus took ${ms} ms; budget is 10 s × load ${k.toFixed(2)}`);
});
