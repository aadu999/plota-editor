/**
 * Engine comparison: the TypeScript engine against the Rust `plota-layout`
 * crate, on the same corpus, measured by the same code.
 *
 * This is WP-20's first deliverable (`docs/internal/architecture/50-rust-prototype.md`):
 * before anyone argues about adopting the crate, run it on the drawings we
 * already argue about.
 *
 * How it stays fair:
 *
 *   - Both engines start from the *same* `Doc` — the one `mermaidToDoc`
 *     returns. Node sizes, labels, containers and edges are the reader's; only
 *     positions are replaced by the crate's.
 *   - Both are measured by `bench.mjs`'s own `measureDoc`, including
 *     `measureRouted`, which routes with *our* router and places labels with
 *     *our* avoidance pass. So this compares **placement**, not routing — which
 *     is the right question, because the survey already says not to trade our
 *     Hanan-grid router for the crate's port-and-lane one.
 *
 * The crate is **not vendored**. It is loaded from a prebuilt wasm-bindgen
 * bundle outside the repo:
 *
 *   PLOTA_LAYOUT_WASM=/path/to/dir   (holds plota_layout.js + plota_layout_bg.wasm)
 *
 * defaulting to where the prototype was surveyed. If it is not there the
 * script says so and exits 0 — nothing in the suite depends on it.
 *
 * Usage:
 *   ~/.nvm/versions/node/v22.23.2/bin/node \
 *     --import ./tests/resolve.mjs tests/corpus/engines.mjs [--json] [--family=X]
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { FIXTURES } from './fixtures.mjs';
import { measureDoc } from './bench.mjs';

const WASM_DIR = process.env.PLOTA_LAYOUT_WASM
  || join(homedir(), 'Downloads/grok-workspace/public/wasm');

const argv = process.argv.slice(2);
const asJson = argv.includes('--json');
const family = (argv.find((a) => a.startsWith('--family=')) ?? '').slice(9) || 'flowchart';
const familyIn = family === 'auto' ? '' : family;

const { mermaidToDoc } = await import('../../src/io/mermaid.ts');
const { CONTAINER_KINDS } = await import('../../src/engine/transform.ts');
const CONTAINER_SET = new Set(CONTAINER_KINDS);

/* ------------------------------------------------------------ the crate */

async function loadCrate() {
  const js = join(WASM_DIR, 'plota_layout.js');
  const bin = join(WASM_DIR, 'plota_layout_bg.wasm');
  if (!existsSync(js) || !existsSync(bin)) return null;
  const mod = await import(js);
  mod.initSync({ module: readFileSync(bin) });
  return (input) => JSON.parse(mod.compile_layout(JSON.stringify(input)));
}

/**
 * Our shape kinds -> the crate's roles. It only reads a handful: `decision`
 * (drawn as a diamond in its flowchart pass) and the storage family (a flow
 * tends to end at storage — the `+0.25` backbone bonus).
 */
const ROLE = {
  decision: 'decision',
  store: 'database',
  cylinder: 'database',
  database: 'database',
  data: 'storage',
};

const isContainer = (doc, n) =>
  CONTAINER_SET.has(n.kind) || Object.values(doc.nodes).some((c) => c.parent === n.id);

/** `Doc` -> the crate's `Input`. Leaves only; a container is a group, not a node. */
function inputOf(doc, dir) {
  const all = Object.values(doc.nodes).filter((n) => !n.hidden);
  const containers = new Set(all.filter((n) => isContainer(doc, n)).map((n) => n.id));
  const leaves = all.filter((n) => !containers.has(n.id));
  const leafIds = new Set(leaves.map((n) => n.id));

  const members = new Map();
  for (const n of leaves) {
    if (n.parent && containers.has(n.parent)) {
      if (!members.has(n.parent)) members.set(n.parent, []);
      members.get(n.parent).push(n.id);
    }
  }

  return {
    direction: dir === 'TD' ? 'TB' : dir,
    family: familyIn,
    nodes: leaves.map((n) => ({
      id: n.id,
      label: String(n.text ?? n.label ?? ''),
      w: n.w,
      h: n.h,
      role: ROLE[n.kind] ?? '',
      group: n.parent && containers.has(n.parent) ? n.parent : null,
    })),
    edges: Object.values(doc.edges)
      .filter((e) => !e.hidden && leafIds.has(e.from.node) && leafIds.has(e.to.node))
      .map((e) => ({ id: e.id, source: e.from.node, target: e.to.node, label: String(e.label ?? '') })),
    groups: [...members].map(([id, m]) => ({ id, label: String(doc.nodes[id].text ?? ''), members: m })),
  };
}

/**
 * Write the crate's positions into a copy of `doc`. Containers the crate did
 * not place (nested frames, which its single `group` field cannot express) are
 * refit around their children, innermost first.
 */
function applyTo(doc, out) {
  const next = structuredClone(doc);
  const placed = new Map([...out.nodes, ...out.groups].map((b) => [b.id, b]));
  for (const n of Object.values(next.nodes)) {
    const b = placed.get(n.id);
    if (b) Object.assign(n, { x: b.x, y: b.y, w: b.w, h: b.h });
  }
  const PAD = 16, TITLE = 24;
  const depth = (n) => (n.parent && next.nodes[n.parent] ? 1 + depth(next.nodes[n.parent]) : 0);
  const frames = Object.values(next.nodes)
    .filter((n) => isContainer(next, n) && !placed.has(n.id))
    .sort((a, b) => depth(b) - depth(a));
  for (const f of frames) {
    const kids = Object.values(next.nodes).filter((c) => c.parent === f.id);
    if (!kids.length) continue;
    const x0 = Math.min(...kids.map((c) => c.x)), y0 = Math.min(...kids.map((c) => c.y));
    const x1 = Math.max(...kids.map((c) => c.x + c.w)), y1 = Math.max(...kids.map((c) => c.y + c.h));
    Object.assign(f, { x: x0 - PAD, y: y0 - PAD - TITLE, w: x1 - x0 + 2 * PAD, h: y1 - y0 + 2 * PAD + TITLE });
  }
  return next;
}

/* ---------------------------------------------------------------- table */

const KEYS = ['aspect', 'band', 'cross', 'occl', 'lift', 'read', 'overlap', 'labelfit'];

function verdict(ts, rs) {
  // Hard defects first, in the order the regression gate treats as zero-tolerance.
  for (const k of ['overlap', 'cross', 'occl']) {
    if (rs[k] !== ts[k]) return rs[k] < ts[k] ? 'rust' : 'ts';
  }
  if (rs.band !== ts.band) return rs.band === 'PASS' ? 'rust' : 'ts';
  if (rs.read !== ts.read) return rs.read > ts.read ? 'rust' : 'ts';
  return 'tie';
}

const crate = await loadCrate();
if (!crate) {
  console.log(`plota-layout wasm not found in ${WASM_DIR} — set PLOTA_LAYOUT_WASM. Skipping.`);
  process.exit(0);
}

/**
 * The crate is **not deterministic**: identical input gives different drawings
 * on successive calls in one process (std `HashMap` seeds advance per
 * instance, so iteration order changes call to call). One call is therefore
 * one sample, not a measurement. Each fixture is compiled `--runs` times; the
 * row shows the median sample by defect count, and the spread beside it.
 */
const runs = Math.max(1, Number((argv.find((a) => a.startsWith('--runs=')) ?? '').slice(7)) || 15);
const defects = (r) => r.overlap * 1e6 + r.cross * 1e3 + r.occl;

const rows = [];
for (const fx of FIXTURES) {
  const parsed = mermaidToDoc(fx.src);
  if (!parsed.ok) { rows.push({ id: fx.id, error: parsed.error }); continue; }
  const doc = parsed.doc;
  const dir = doc.meta?.direction || fx.dir || 'LR';
  try {
    const ts = measureDoc(doc, fx);
    const input = inputOf(doc, dir);
    const samples = [];
    const shapes = new Set();
    for (let i = 0; i < runs; i++) {
      const t0 = performance.now();
      const out = crate(input);
      const ms = performance.now() - t0;
      if (!out.ok) throw new Error(out.error ?? 'crate returned !ok');
      shapes.add(JSON.stringify(out.nodes.map((n) => [n.id, Math.round(n.x), Math.round(n.y)])));
      samples.push({ rs: measureDoc(applyTo(doc, out), fx), ms, plan: out.plan });
    }
    samples.sort((a, b) => defects(a.rs) - defects(b.rs));
    const mid = samples[samples.length >> 1];
    const span = (k) => {
      const v = samples.map((x) => x.rs[k]);
      return [Math.min(...v), Math.max(...v)];
    };
    rows.push({
      id: fx.id, ts, rs: mid.rs, best: samples[0].rs, plan: mid.plan,
      ms: Math.round((samples.reduce((t, x) => t + x.ms, 0) / runs) * 10) / 10,
      distinct: shapes.size, cross: span('cross'), occl: span('occl'),
      win: verdict(ts, mid.rs),
    });
  } catch (err) {
    rows.push({ id: fx.id, error: err?.message ?? String(err) });
  }
}

const range = ([lo, hi]) => (lo === hi ? String(lo) : `${lo}–${hi}`);

if (asJson) {
  console.log(JSON.stringify(rows, null, 2));
} else {
  const head = ['id', ...KEYS, 'cross∈', 'occl∈', 'distinct', 'ms', 'plan', 'better'];
  const body = rows.map((r) => r.error
    ? [r.id, `ERR ${r.error}`]
    : [r.id, ...KEYS.map((k) => `${r.ts[k]} → ${r.rs[k]}`), range(r.cross), range(r.occl),
      `${r.distinct}/${runs}`, String(r.ms), r.plan.primary, r.win]);
  const w = head.map((_, i) => Math.max(...[head, ...body].map((c) => String(c[i] ?? '').length)));
  const line = (c) => c.map((v, i) => String(v ?? '').padEnd(w[i])).join('  ').trimEnd();
  console.log(`TS engine → plota-layout (family=${family}, ${runs} runs, median sample), each cell "ts → rust"\n`);
  console.log(line(head));
  console.log(w.map((n) => '─'.repeat(n)).join('  '));
  body.forEach((c) => console.log(line(c)));
  const ok = rows.filter((r) => !r.error);
  const sum = (side, k) => ok.reduce((s, r) => s + r[side][k], 0);
  const tally = (who) => ok.filter((r) => r.win === who).length;
  console.log(`\ntotals ts → rust: ` + ['cross', 'occl', 'overlap', 'labelfit', 'lift']
    .map((k) => `${k} ${sum('ts', k)} → ${sum('rs', k)}`).join(' · ') +
    ` · in band ${ok.filter((r) => r.ts.band === 'PASS').length} → ${ok.filter((r) => r.rs.band === 'PASS').length}`);
  console.log(`better: ts ${tally('ts')} · rust ${tally('rust')} · tie ${tally('tie')}` +
    ` · non-deterministic on ${ok.filter((r) => r.distinct > 1).length}/${ok.length} fixtures` +
    (rows.length - ok.length ? ` · ${rows.length - ok.length} ERROR` : ''));
}
