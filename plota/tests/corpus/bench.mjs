/**
 * Layout bench.
 *
 * One row per fixture. Each fixture is Mermaid text, read by the app's real
 * reader (`src/io/mermaid.ts` -> `mermaidToDoc`), which returns a `Doc` whose
 * nodes already carry the placement the layout engine chose. Nothing here
 * re-lays-out anything: the bench measures what the product would draw.
 *
 * Crossings and overlaps come from the repo's own `measure()`
 * (`src/layout/metrics.ts`), fed through the repo's own `graphOfDoc()`
 * (`src/layout/graph.ts`) so the container/leaf split is the one the engine
 * uses. `measure().crossings` is a proper segment intersection on straight
 * centre-to-centre lines with endpoint-sharing excluded, which is exactly the
 * definition the brief asked for, so there is no second implementation here.
 * `aspect`, `ranks`, `read` and `labelfit` are computed locally, because the
 * repo's `aspect` is direction-blind and it has no reading-order or label
 * metric at all.
 *
 * Usage:
 *   ~/.nvm/versions/node/v22.23.2/bin/node \
 *     --import ./tests/resolve.mjs tests/corpus/bench.mjs\
 *     bench.mjs [--json] [--save] [--no-baseline]
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { FIXTURES } from './fixtures.mjs';

// Resolved from this file, not hardcoded: the harness lived outside the repo
// while it was being written and an absolute path came with it.
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const HERE = dirname(fileURLToPath(import.meta.url));
const BASELINE = join(HERE, 'baseline.json');

const { mermaidToDoc } = await import(REPO + '/src/io/mermaid.ts');
const { measure } = await import(REPO + '/src/layout/metrics.ts');
const { graphOfDoc } = await import(REPO + '/src/layout/graph.ts');
// The true label tier: routes for real and runs the product's own avoidance
// pass. Winner-only by design — never call it per candidate.
const { measureRouted, measureRoutedGeometry } = await import(REPO + '/src/layout/routedMetrics.ts');

const argv = process.argv.slice(2);
const asJson = argv.includes('--json');
const save = argv.includes('--save');
const useBaseline = !argv.includes('--no-baseline');

/* ------------------------------------------------------------------ bands */

/**
 * Target aspect (W/H) by declared direction. These are the bands the
 * comparison renderer publishes: a left-to-right chart wants to be wider than
 * tall but no more than half again as wide; a top-down chart wants the
 * reciprocal.
 */
const BAND = {
  LR: [1.0, 1.5],
  RL: [1.0, 1.5],
  TB: [0.67, 1.0],
  TD: [0.67, 1.0],
  BT: [0.67, 1.0],
};

/** Tolerance for "the same coordinate". Matches the TOL in layout/metrics.ts. */
const COORD_TOL = 3;

/* ------------------------------------------------------------- primitives */

const cx = (b) => b.x + b.w / 2;
const cy = (b) => b.y + b.h / 2;

/**
 * Chain-cluster values that sit within `tol` of their neighbour.
 *
 * Sorted-and-chained rather than bucketed, for the reason metrics.ts gives:
 * a bucketed grouping changes when the whole drawing is translated, and the
 * drawing does get translated.
 */
function cluster(items, value, tol) {
  const sorted = [...items].sort((a, b) => value(a) - value(b));
  const out = [];
  let cur = [];
  let last = NaN;
  for (const it of sorted) {
    const v = value(it);
    if (cur.length && v - last > tol) { out.push(cur); cur = []; }
    cur.push(it);
    last = v;
  }
  if (cur.length) out.push(cur);
  return out;
}

const median = (xs) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Rectangles overlap with more than `tol` of interpenetration on both axes. */
const hits = (a, b, tol = 0.5) =>
  Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > tol &&
  Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > tol;

/* ---------------------------------------------------------------- metrics */

/**
 * Fraction of edges that advance along the reading order — wrap-aware.
 *
 * A drawing that wraps reads like text: the last word of a line points back at
 * the margin and is still moving forwards, and a metric that only tests the
 * main axis marks every one of those wraps wrong.
 *
 * Bands (clusters along the main axis) and lanes (clusters along the cross
 * axis) are found first, by chain-clustering the centre with a tolerance of
 * half the median node size on that axis — *not* by exact coordinate equality,
 * which splits a straight chain on a 10px jitter and scored the previous
 * harness 0.60 on a drawing where every edge reads correctly.
 *
 * Two wrap conventions then get a vote, and the drawing is scored under
 * whichever explains it, because the two disagree about which way is forward
 * and the drawing only uses one of them:
 *
 *   serpentine (band-major, what `src/layout/serpentine.ts` emits): consecutive
 *     ranks stack into one band, so reading runs *down* a band and hops to the
 *     next — and every other band is traversed upward. Each band's own
 *     direction is inferred from the majority of its internal edges, so a
 *     boustrophedon's return leg counts as forward and a genuine loop-back
 *     still counts against.
 *
 *   ribbon (lane-major, what `src/layout/ribbon.ts` emits): ranks run along a
 *     lane and the lane wraps, so a later lane is forward whatever the main
 *     axis says.
 *
 * Both collapse to the plain axis test when the drawing has one band or one
 * lane, so a strip, a tree and a fan are unaffected by any of this.
 */
function readingOrder(leaves, edges, dir) {
  const horiz = dir === 'LR' || dir === 'RL';
  const main = horiz ? cx : cy;
  const cross = horiz ? cy : cx;
  const mainSize = horiz ? (n) => n.w : (n) => n.h;
  const crossSize = horiz ? (n) => n.h : (n) => n.w;
  const sign = dir === 'RL' || dir === 'BT' ? -1 : 1;

  const index = (groups) => {
    const m = new Map();
    groups.forEach((g, i) => { for (const n of g) m.set(n.id, i); });
    return m;
  };
  const lanes = cluster(leaves, cross, Math.max(1, median(leaves.map(crossSize)) / 2));
  const bands = cluster(leaves, (n) => main(n) * sign, Math.max(1, median(leaves.map(mainSize)) / 2));
  const laneOf = index(lanes);
  const bandOf = index(bands);

  const byId = new Map(leaves.map((n) => [n.id, n]));
  const real = edges
    .map((e) => [byId.get(e.from), byId.get(e.to)])
    .filter(([a, b]) => a && b && a !== b);

  // Which way each band is read, by majority of the edges inside it.
  const drift = bands.map(() => 0);
  for (const [a, b] of real) {
    if (bandOf.get(a.id) !== bandOf.get(b.id)) continue;
    drift[bandOf.get(a.id)] += Math.sign(laneOf.get(b.id) - laneOf.get(a.id));
  }
  const bandDir = drift.map((d) => (d < 0 ? -1 : 1));

  const tally = (verdict) => {
    let fwd = 0, total = 0;
    for (const [a, b] of real) {
      const v = verdict(a, b);
      if (v === 0) continue;                 // neither with the flow nor against
      total++;
      if (v > 0) fwd++;
    }
    return total ? fwd / total : 1;
  };

  const serpentine = tally((a, b) => {
    const ba = bandOf.get(a.id), bb = bandOf.get(b.id);
    if (bb !== ba) return bb > ba ? 1 : -1;
    return Math.sign(laneOf.get(b.id) - laneOf.get(a.id)) * bandDir[ba];
  });
  const ribbon = tally((a, b) => {
    const la = laneOf.get(a.id), lb = laneOf.get(b.id);
    if (lb !== la) return lb > la ? 1 : -1;
    const d = (main(b) - main(a)) * sign;
    return Math.abs(d) < 1 ? 0 : Math.sign(d);
  });

  return {
    read: Math.max(serpentine, ribbon),
    mode: serpentine >= ribbon ? 'serpentine' : 'ribbon',
    lanes: lanes.length,
    bands: bands.length,
  };
}

/**
 * Labels that would collide.
 *
 * The box is the brief's approximation — 7px per character, 18px tall, centred
 * on the midpoint of the straight centre-to-centre line — and a label counts
 * once however many things it lands on. Containers are not obstacles: a label
 * sitting inside a frame it belongs to is not a defect.
 */
function labelFit(leaves, labelled) {
  const boxes = labelled.map((l) => {
    const w = Math.max(7 * l.text.length, 7);
    return { id: l.id, x: l.mx - w / 2, y: l.my - 9, w, h: 18 };
  });
  let bad = 0;
  for (let i = 0; i < boxes.length; i++) {
    const box = boxes[i];
    let clash = leaves.some((n) => hits(box, n));
    if (!clash) {
      for (let j = 0; j < boxes.length && !clash; j++) {
        if (j !== i && hits(box, boxes[j])) clash = true;
      }
    }
    if (clash) bad++;
  }
  return bad;
}

/* -------------------------------------------------------------- one bench */

function run(fx) {
  const parsed = mermaidToDoc(fx.src);
  if (!parsed.ok) throw new Error(parsed.error || 'reader returned !ok');
  return measureDoc(parsed.doc, fx);
}

/**
 * One row for an already-placed `Doc`. Split out of `run` so a second engine
 * (`engines.mjs`) is measured by exactly this code rather than a copy of it.
 */
export function measureDoc(doc, fx) {
  const dir = doc.meta?.direction || fx.dir || 'LR';
  const horiz = dir === 'LR' || dir === 'RL';

  const g = graphOfDoc(doc);
  const leaves = g.nodes.filter((n) => !n.container);
  if (!leaves.length) throw new Error('no leaf nodes');

  const m = measure({ nodes: g.nodes, edges: g.edges, axis: horiz ? 'x' : 'y' });

  // Extent is taken over every shape, frames included: a container that hangs
  // past its children is part of what the reader sees.
  const all = g.nodes;
  const W = Math.max(...all.map((n) => n.x + n.w)) - Math.min(...all.map((n) => n.x));
  const H = Math.max(...all.map((n) => n.y + n.h)) - Math.min(...all.map((n) => n.y));

  const ratio = W / Math.max(1, H);
  const [lo, hi] = BAND[dir] ?? BAND.LR;
  const dev = ratio < lo ? ratio - lo : ratio > hi ? ratio - hi : 0;   // signed

  // Columns (LR) / rows (TB) the placement actually uses, on the main axis.
  const ranks = cluster(leaves, horiz ? cx : cy, COORD_TOL).length;

  const { read, mode, lanes, bands } = readingOrder(leaves, g.edges, dir);

  const byId = new Map(leaves.map((n) => [n.id, n]));
  const labelled = [];
  for (const e of Object.values(doc.edges)) {
    if (!e.label) continue;
    const a = byId.get(e.from.node);
    const b = byId.get(e.to.node);
    if (!a || !b || a === b) continue;
    labelled.push({ id: e.id, text: String(e.label), mx: (cx(a) + cx(b)) / 2, my: (cy(a) + cy(b)) / 2 });
  }

  return {
    id: fx.id,
    ok: true,
    dir,
    n: leaves.length,
    e: g.edges.length,
    W: Math.round(W),
    H: Math.round(H),
    aspect: round2(Math.max(ratio, 1 / ratio)),
    ratio: round2(ratio),
    band: dev === 0 ? 'PASS' : 'FAIL',
    dev: round2(dev),
    cross: m.crossings,
    occl: m.edgeOcclusions,
    ...(({ lifted, labelEdgeHits }) => ({ lift: lifted, rlab: labelEdgeHits }))(measureRouted(doc)),
    // The same connectors as the canvas routes them. The straight-line tier
    // above draws a connector between two stacked frames as a diagonal
    // through everything between them, which the router never does, so on a
    // framed chart the two can disagree — and the reader sees this one.
    ...(({ crossings, length, overlaps, crowd, bends }) => ({ rcross: crossings, rover: overlaps, rlen: length, crowd, bends }))(measureRoutedGeometry(doc)),
    // share of the drawing covered by shapes — low means empty regions
    // nothing needs (principle P7)
    fill: round2(leaves.reduce((t, n) => t + n.w * n.h, 0) / Math.max(1, W * H)),
    ranks,
    lanes,
    bands,
    mode,
    read: round2(read),
    overlap: m.overlaps,
    labels: labelled.length,
    labelfit: labelFit(leaves, labelled),
  };
}

const round2 = (v) => Math.round(v * 100) / 100;

/* ------------------------------------------------------------------ table */

const COLS = [
  ['id', 'id'],
  ['dir', 'dir'],
  ['n', 'n'],
  ['e', 'e'],
  ['W', 'W'],
  ['H', 'H'],
  ['aspect', 'aspect'],
  ['band', 'band'],
  ['dev', 'dev'],
  ['cross', 'cross'],
  ['occl', 'occl'],
  ['lift', 'lift'],
  ['rcross', 'rcross'],
  ['rover', 'rover'],
  ['rlab', 'rlab'],
  ['rlen', 'rlen'],
  ['crowd', 'crowd'],
  ['bends', 'bends'],
  ['fill', 'fill'],
  ['ranks', 'ranks'],
  ['read', 'read'],
  ['overlap', 'ovlp'],
  ['labelfit', 'lblfit'],
];

/** Metrics worth diffing, and the direction that counts as better. */
const DIFF = [
  ['aspect', 'lower'],
  ['dev', 'zero'],
  ['cross', 'lower'],
  ['occl', 'lower'],
  ['lift', 'lower'],
  ['rcross', 'lower'],
  ['rover', 'lower'],
  ['rlab', 'lower'],
  ['rlen', 'lower'],
  ['crowd', 'lower'],
  ['bends', 'lower'],
  ['fill', 'higher'],
  ['ranks', 'none'],
  ['read', 'higher'],
  ['overlap', 'lower'],
  ['labelfit', 'lower'],
];

function deltaText(row, base) {
  if (!base || base.ok === false) return '';
  const bits = [];
  for (const [k] of DIFF) {
    const a = base[k];
    const b = row[k];
    if (typeof a !== 'number' || typeof b !== 'number') continue;
    const d = round2(b - a);
    if (d === 0) continue;
    bits.push(`${k}${d > 0 ? '+' : ''}${d}`);
  }
  return bits.join(' ');
}

function printTable(rows, baseline) {
  const head = COLS.map(([, h]) => h);
  const body = rows.map((r) =>
    r.ok
      ? COLS.map(([k]) => String(r[k]))
      : [r.id, 'ERR', ...Array(COLS.length - 2).fill('')]);

  const deltas = rows.map((r) => (baseline ? deltaText(r, baseline[r.id]) : ''));
  const anyDelta = deltas.some(Boolean);
  const errs = rows.filter((r) => !r.ok);

  const cells = [head, ...body];
  const w = head.map((_, i) => Math.max(...cells.map((c) => (c[i] ?? '').length)));
  const line = (c) => c.map((v, i) => String(v ?? '').padEnd(w[i])).join('  ');

  console.log(line(head) + (anyDelta ? '  Δ' : ''));
  console.log(w.map((n) => '─'.repeat(n)).join('  ') + (anyDelta ? '  ─' : ''));
  body.forEach((c, i) => {
    const d = deltas[i];
    console.log((line(c) + (d ? '  ' + d : '')).trimEnd());
  });

  for (const r of errs) console.log(`\n  ${r.id}: ${r.error}`);

  const good = rows.filter((r) => r.ok);
  const inBand = good.filter((r) => r.band === 'PASS').length;
  const cross = good.reduce((s, r) => s + r.cross, 0);
  const ovlp = good.reduce((s, r) => s + r.overlap, 0);
  const meanRead = good.length
    ? round2(good.reduce((s, r) => s + r.read, 0) / good.length)
    : 0;
  console.log(
    `\n${inBand}/${good.length} in band · ${cross} crossings · ${ovlp} overlaps · ` +
    `mean reading ${meanRead}` + (errs.length ? ` · ${errs.length} ERROR` : ''));
}

/* ------------------------------------------------------------------- main */

/**
 * Measure every fixture. Exported so the regression gate
 * (`tests/corpus/gate.test.mjs`) measures through exactly the same code the
 * table prints — a gate with its own copy of the measurement would eventually
 * disagree with the table and be believed anyway.
 */
export function measureAll() {
  return FIXTURES.map((fx) => {
    try {
      return run(fx);
    } catch (err) {
      return { id: fx.id, ok: false, error: err?.message ?? String(err) };
    }
  });
}

// Importing this module must not print or write. Only the CLI does that.
const isCli = !!process.argv[1] && process.argv[1].endsWith('bench.mjs');

const rows = isCli ? measureAll() : [];

const baseline = isCli && useBaseline && existsSync(BASELINE)
  ? JSON.parse(readFileSync(BASELINE, 'utf8'))
  : null;

if (!isCli) {
  // imported — nothing to do
} else if (asJson) {
  const good = rows.filter((r) => r.ok);
  console.log(JSON.stringify({
    rows,
    summary: {
      fixtures: rows.length,
      errors: rows.length - good.length,
      inBand: good.filter((r) => r.band === 'PASS').length,
      crossings: good.reduce((s, r) => s + r.cross, 0),
      overlaps: good.reduce((s, r) => s + r.overlap, 0),
      meanRead: good.length ? round2(good.reduce((s, r) => s + r.read, 0) / good.length) : 0,
    },
    delta: baseline
      ? Object.fromEntries(rows.map((r) => [r.id, deltaText(r, baseline[r.id])]).filter(([, d]) => d))
      : null,
  }, null, 2));
} else {
  printTable(rows, baseline);
}

if (save || !existsSync(BASELINE)) {
  writeFileSync(BASELINE, JSON.stringify(Object.fromEntries(rows.map((r) => [r.id, r])), null, 2) + '\n');
  if (!asJson) console.log(`baseline ${save ? 'updated' : 'written'}: ${BASELINE}`);
}

// Only the CLI may set an exit status. This ran at module scope and so killed
// the test runner the moment the regression gate imported this file — the
// symptom was a gate that reported one passing test and silently ran none of
// the others.
if (isCli) process.exitCode = rows.some((r) => !r.ok) ? 1 : 0;
