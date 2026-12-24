/**
 * Sugiyama-style hierarchical layout.
 *
 * Four real phases, not a longest-path shortcut:
 *   1. cycle removal      - DFS back edges are reversed, not dropped
 *   2. rank assignment    - longest path, then tightened so edges are short
 *   3. ordering           - dummy chains for long edges, then weighted-median
 *                           sweeps plus adjacent transposition, keeping the
 *                           ordering with the fewest crossings ever seen
 *   4. coordinates        - Brandes & Köpf: four median alignments with
 *                           type-1 conflicts, block compaction, balanced
 *                           (`brandesKoepf.ts`, M21); the older priority/median
 *                           relaxation stays as `coordinates: 'relaxed'`
 *
 * `src/dsl/layout.ts:layerLayout` remains the cheap path the DSL compiler uses
 * when it just needs boxes on rows; this is the one the canvas runs.
 */
import { countEdgeOcclusions } from '../metrics.ts';
import { balancedCoordinates, pairKey } from './brandesKoepf.ts';
import type { BKBalance } from './brandesKoepf.ts';
import type { BranchingOptions, Direction, LayoutEdge, LayoutNode, Placement, SpacingOptions } from '../types.ts';

export interface LayeredInput {
  nodes: LayoutNode[];
  edges: LayoutEdge[];
  direction: Direction;
  spacing: SpacingOptions;
  originX: number;
  originY: number;
  /** ordering sweeps; more is slower and slightly better */
  sweeps?: number;
  /** seed ordering, id -> position within its rank (from preserved intent) */
  seedOrder?: Map<string, number>;
  /** force a node onto a rank (swimlane / user constraint) */
  fixedRank?: Map<string, number>;
  /** snap in-rank coordinates onto a lattice (the orthogonal variant) */
  quantise?: number;
  /** shuffled restarts of the ordering phase; default scales with size, 0 turns them off */
  restarts?: number;
  /**
   * coordinates along the rank: `balanced` is Brandes & Köpf's four
   * alignments balanced (M21); `relaxed` (the default, what every caller that
   * does not judge the two on the routed drawing gets) is the older median
   * relaxation
   */
  coordinates?: 'balanced' | 'relaxed';
  /** how the four balanced drawings combine (default `median`) */
  balance?: BKBalance;
  /** decision-aware layering (M22): south branch aligned, lateral leaves, sinks last */
  branching?: BranchingOptions;
}

export interface LayeredOutput {
  placements: Placement[];
  rank: Record<string, number>;
  order: Record<string, number>;
  rankCount: number;
  /** crossings between adjacent layers, dummies included — what the ordering minimised */
  layerCrossings?: number;
  /** M22: shapes put on their decision's rank beside it, and on which side */
  lateral?: Record<string, 'before' | 'after'>;
}

interface Cell { id: string; along: number; deep: number; real: boolean; pos: number }

const KEY = (a: string, b: string): string => `${a} ${b}`;

/** Shuffled restarts of the ordering phase on a small graph (see `layered`). */
const RESTARTS = 12;

/**
 * A0 Phase 4 experiments: rank and ordering strategies swapped in behind a
 * module switch, so every caller of `layered` (the import, code templates,
 * the DSL) runs them with everything else as it is. Null — today's ranking
 * and ordering — unless a tool installs one (`tools/compiler/experiments.mjs`;
 * the strategies are `layout/compiler/structure/`).
 */
export interface LayeredStrategy {
  /** S2: ranks for an acyclic edge set, in place of `assignRanks` (pinned ranks are the strategy's to honour) */
  rank?: (ids: string[], edges: { from: string; to: string; weight?: number }[], fixed?: Map<string, number>) => Map<string, number>;
  /** S4: refine each descent's ordering; kept only when its layer crossings are fewer */
  refine?: (layers: string[][], between: [string, string][][]) => string[][];
  /** S4: model order (Domrös & von Hanxleden 2022) — declaration order breaks median ties and takes crossing-neutral swaps */
  modelOrder?: boolean;
  /**
   * P2 (A0 PR 5.2): the gap between two consecutive ranks, from the gap today
   * and the connectors that span it (links between the two layers, dummies
   * included — the IR's estimate, before any routing)
   */
  corridor?: (traffic: number, gap: number) => number;
}
let strategy: LayeredStrategy | null = null;
/** Install a strategy (null: today's); returns the one it replaces. */
export function setLayeredStrategy(s: LayeredStrategy | null): LayeredStrategy | null {
  const prev = strategy;
  strategy = s;
  return prev;
}
/** The installed strategy (null: today's). */
export const layeredStrategy = (): LayeredStrategy | null => strategy;

/**
 * A probe on every ranking `layered` makes (OPTIMIZER-PORTFOLIO-1): told the
 * inputs and the ranks today's ranking gave, it changes nothing. The import's
 * portfolio uses it to learn, from one build, whether another ranking would
 * draw the chart any differently — a build that would come out the same is
 * never made.
 */
export type RankProbe = (ids: string[], edges: { from: string; to: string; weight?: number }[], fixed: Map<string, number> | undefined, ranks: Map<string, number>) => void;
let rankProbe: RankProbe | null = null;
/** Install a probe (null: none); returns the one it replaces. */
export function setRankProbe(p: RankProbe | null): RankProbe | null {
  const prev = rankProbe;
  rankProbe = p;
  return prev;
}

/** S2 as configured: the installed strategy's ranks, else `assignRanks`. */
const ranksFor = (
  ids: string[], edges: { from: string; to: string; weight?: number }[], fixed?: Map<string, number>,
): Map<string, number> => {
  if (strategy?.rank) return strategy.rank(ids, edges, fixed);
  const r = assignRanks(ids, edges, fixed);
  if (rankProbe) rankProbe(ids, edges, fixed, r);
  return r;
};

/** DFS back-edge detection; the returned set is what phase 1 reverses. */
export function findBackEdges(ids: string[], edges: LayoutEdge[]): Set<string> {
  const adj = new Map<string, string[]>(ids.map((i) => [i, []]));
  for (const e of edges) if (adj.has(e.from) && adj.has(e.to)) adj.get(e.from)!.push(e.to);
  const state = new Map<string, 0 | 1 | 2>(ids.map((i) => [i, 0]));
  const back = new Set<string>();
  for (const start of ids) {
    if (state.get(start) !== 0) continue;
    const stack: { id: string; i: number }[] = [{ id: start, i: 0 }];
    state.set(start, 1);
    while (stack.length) {
      const top = stack[stack.length - 1];
      const kids = adj.get(top.id)!;
      if (top.i >= kids.length) { state.set(top.id, 2); stack.pop(); continue; }
      const next = kids[top.i++];
      const s = state.get(next) ?? 0;
      if (s === 1) back.add(KEY(top.id, next));
      else if (s === 0) { state.set(next, 1); stack.push({ id: next, i: 0 }); }
    }
  }
  return back;
}

/** Longest-path ranking on an acyclic edge set, then tightened downward. */
export function assignRanks(
  ids: string[], edges: { from: string; to: string }[], fixed?: Map<string, number>,
): Map<string, number> {
  const succ = new Map<string, string[]>(ids.map((i) => [i, []]));
  const pred = new Map<string, string[]>(ids.map((i) => [i, []]));
  for (const e of edges) {
    if (!succ.has(e.from) || !pred.has(e.to) || e.from === e.to) continue;
    succ.get(e.from)!.push(e.to);
    pred.get(e.to)!.push(e.from);
  }
  const rank = new Map<string, number>(ids.map((i) => [i, 0]));

  // longest path: relax until stable, capped so a malformed graph cannot spin
  for (let pass = 0; pass < ids.length + 1; pass++) {
    let moved = false;
    for (const id of ids) {
      const base = rank.get(id)!;
      for (const nx of succ.get(id)!) {
        if (base + 1 > rank.get(nx)!) { rank.set(nx, base + 1); moved = true; }
      }
    }
    if (!moved) break;
  }

  /**
   * Tighten: a node with successors sits one rank above its earliest successor,
   * so a long "shortcut" edge does not strand its source at the top.
   *
   * That is what the loop was for and, for one token, not what it did. `want`
   * read `Math.max(lo, Math.min(hi, current))` — and `Math.min(hi, current)`
   * clamps to where the node already is, so the pass could only ever move a
   * node *earlier*, never later, which is the direction it exists to move
   * things in. Longest-path ranking puts every source at rank 0, so a source
   * was pinned at 0 for ever.
   *
   * Measured on a data-flow chart: `schema[(Schema registry)] -. checked .->
   * validate`, a lone source feeding rank 3. `lo = 0`, `hi = 2`, current 0 —
   * `want` came out 0 and it never moved, leaving the registry three ranks from
   * the only node it touches, at the far left of the drawing. With the clamp
   * removed it sits at rank 2, beside the node it feeds, which is where the
   * renderer we were measured against puts it; the strip's score goes 81.4 to
   * 86.3 and its crossings to zero, and the arrangement search then picks the
   * two-row drawing on its own.
   */
  const order = [...ids].sort((a, b) => rank.get(b)! - rank.get(a)!);
  for (let pass = 0; pass < 4; pass++) {
    let moved = false;
    for (const id of order) {
      const outs = succ.get(id)!;
      if (!outs.length) continue;
      const ins = pred.get(id)!;
      const lo = ins.length ? Math.max(...ins.map((p) => rank.get(p)! + 1)) : 0;
      const hi = Math.min(...outs.map((s) => rank.get(s)! - 1));
      const want = Math.max(lo, hi);
      if (want !== rank.get(id)! && want >= lo && want <= hi) { rank.set(id, want); moved = true; }
    }
    if (!moved) break;
  }

  if (fixed?.size) for (const [id, r] of fixed) if (rank.has(id)) rank.set(id, r);

  const min = Math.min(0, ...rank.values());
  if (min < 0) for (const id of ids) rank.set(id, rank.get(id)! - min);
  return rank;
}

/** Crossings between two adjacent, ordered layers. */
export function bilayerCrossings(
  upper: string[], lower: string[], links: [string, string][],
): number {
  const ui = new Map(upper.map((id, i) => [id, i]));
  const li = new Map(lower.map((id, i) => [id, i]));
  const pairs = links
    .filter((l) => ui.has(l[0]) && li.has(l[1]))
    .map((l) => [ui.get(l[0])!, li.get(l[1])!] as [number, number])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  // crossings = inversions in the lower-endpoint sequence, counted with a
  // Fenwick tree so a 500-shape document stays interactive
  const size = lower.length + 1;
  const bit = new Int32Array(size + 1);
  let n = 0;
  let seenSoFar = 0;
  for (const [, lo] of pairs) {
    let i = lo + 1;
    let greater = seenSoFar;
    while (i > 0) { greater -= bit[i]; i -= i & -i; }   // seen with index <= lo
    n += greater;
    i = lo + 1;
    while (i <= size) { bit[i]++; i += i & -i; }
    seenSoFar++;
  }
  return n;
}


export function layered(input: LayeredInput): LayeredOutput {
  const { nodes, direction, spacing } = input;
  const across = direction === 'right' || direction === 'left';
  const reverse = direction === 'up' || direction === 'left';
  const sweeps = input.sweeps ?? 8;

  const ids = nodes.map((n) => n.id);
  if (!ids.length) return { placements: [], rank: {}, order: {}, rankCount: 0 };
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const along = (n: LayoutNode): number => (across ? n.h : n.w);
  const deep = (n: LayoutNode): number => (across ? n.w : n.h);
  const gapAlong = across ? Math.round(spacing.nodeGap * 0.75) : spacing.nodeGap;
  const gapDeep = spacing.rankGap;

  // 1. cycle removal
  const seen = new Set<string>();
  const clean: LayoutEdge[] = [];
  for (const e of input.edges) {
    if (e.from === e.to || !byId.has(e.from) || !byId.has(e.to)) continue;
    const k = KEY(e.from, e.to);
    if (seen.has(k)) continue;
    seen.add(k);
    clean.push(e);
  }
  const back = findBackEdges(ids, clean);
  // Dedupe *after* reversal, not only before. A two-cycle — `A --> B` and
  // `B -->|no| A`, which is how every retry in a flowchart is written — has its
  // back edge reversed into a second copy of `A --> B`. The pre-reversal
  // dedupe above cannot see that, so the duplicate reached `between[]`, where
  // `bilayerCrossings` counted that node pair twice and `neighbourMedian`
  // weighted it twice in the ordering sweep. Harmless on the measured charts,
  // because a doubled weight on the same pair changes no comparison; wrong on
  // any chart where a doubled pair outvotes a genuine one.
  const kept = new Map<string, { from: string; to: string; weight?: number }>();
  const acyclic: { from: string; to: string; weight?: number }[] = [];
  for (const e of clean) {
    const f: { from: string; to: string; weight?: number } = back.has(KEY(e.from, e.to))
      ? { from: e.to, to: e.from }
      : { from: e.from, to: e.to };
    if (e.weight !== undefined) f.weight = e.weight;
    const k = KEY(f.from, f.to);
    const had = kept.get(k);
    if (had) {
      // a two-cycle's halves: one edge for the ordering, both weights for a weighted ranking
      if (had.weight !== undefined || f.weight !== undefined) had.weight = (had.weight ?? 1) + (f.weight ?? 1);
      continue;
    }
    kept.set(k, f);
    acyclic.push(f);
  }

  // 2. ranks
  const rank = ranksFor(ids, acyclic, input.fixedRank);
  const lateral = input.branching
    ? branchRanks(ids, clean, acyclic, rank, input.branching, input.fixedRank, (id) => along(byId.get(id)!))
    : new Map<string, Lateral>();
  /** M23: a decision row's outcome stands in for its decision in the ordering */
  const repOf = (id: string): string => lateral.get(id)?.decision ?? id;
  const rankCount = Math.max(1, Math.max(...rank.values()) + 1);

  // 3. dummy chains + ordering
  const layers: Cell[][] = Array.from({ length: rankCount }, () => []);
  for (const n of nodes) {
    // a lateral leaf joins its layer after the ordering, beside its decision
    if (lateral.has(n.id)) continue;
    layers[rank.get(n.id)!].push({ id: n.id, along: along(n), deep: deep(n), real: true, pos: 0 });
  }
  /** links between consecutive layers, after dummy insertion */
  const between: [string, string][][] =
    Array.from({ length: Math.max(0, rankCount - 1) }, () => [] as [string, string][]);
  /**
   * The same links with their real ends (M23): a decision row's outcomes take
   * no part in the ordering — their links count as their decision's there, the
   * row moving as one — and get their own back for the coordinates.
   */
  const betweenReal: [string, string][][] =
    Array.from({ length: Math.max(0, rankCount - 1) }, () => [] as [string, string][]);
  let dummy = 0;
  /** each forward edge as the chain of cells it passes, for M22's tie-break */
  const chains: string[][] = [];
  /** model order (an experiment, `LayeredStrategy.modelOrder`): declaration index; a dummy takes its edge's source's */
  const model = strategy?.modelOrder ? new Map(ids.map((id, i) => [id, i])) : null;
  for (const e of acyclic) {
    const r0 = rank.get(e.from)!;
    const r1 = rank.get(e.to)!;
    if (r1 <= r0) continue;                       // flat / inverted: ordering ignores it
    let prev = e.from;
    const chain = [e.from];
    for (let r = r0 + 1; r < r1; r++) {
      const id = ` d${dummy++}`;
      if (model) model.set(id, model.get(e.from)!);
      layers[r].push({ id, along: 14, deep: 0, real: false, pos: 0 });
      between[r - 1].push([repOf(prev), id]);
      betweenReal[r - 1].push([prev, id]);
      prev = id;
      chain.push(id);
    }
    chain.push(e.to);
    chains.push(chain);
    between[r1 - 1].push([repOf(prev), repOf(e.to)]);
    betweenReal[r1 - 1].push([prev, e.to]);
  }

  // initial order: seeded from the drawing when we have one, else declaration
  for (const layer of layers) {
    layer.forEach((c, i) => { c.pos = input.seedOrder?.get(c.id) ?? i * 1000; });
    layer.sort((a, b) => a.pos - b.pos);
  }

  const totalCrossings = (ls: Cell[][]): number => {
    let n = 0;
    for (let r = 0; r + 1 < ls.length; r++) {
      n += bilayerCrossings(ls[r].map((c) => c.id), ls[r + 1].map((c) => c.id), between[r]);
    }
    return n;
  };

  const neighbourMedian = (
    layer: Cell[], links: [string, string][], side: 0 | 1, ref: Cell[],
  ): Map<string, number> => {
    const index = new Map(ref.map((c, i) => [c.id, i]));
    const buckets = new Map<string, number[]>();
    for (const l of links) {
      const self = side === 0 ? l[1] : l[0];
      const other = side === 0 ? l[0] : l[1];
      const oi = index.get(other);
      if (oi === undefined) continue;
      const b = buckets.get(self);
      if (b) b.push(oi); else buckets.set(self, [oi]);
    }
    const out = new Map<string, number>();
    for (const c of layer) {
      const b = buckets.get(c.id);
      if (!b?.length) continue;
      b.sort((x, y) => x - y);
      const m = b.length >> 1;
      out.set(c.id, b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2);
    }
    return out;
  };

  const sortByMedian = (layer: Cell[], med: Map<string, number>): void => {
    const keep = new Map(layer.map((c, i) => [c.id, i]));
    // nodes with no neighbour on that side keep their slot; the rest sort
    const slots = layer.map((c, i) => (med.has(c.id) ? i : -1)).filter((i) => i >= 0);
    const movers = layer.filter((c) => med.has(c.id))
      .sort((a, b) => med.get(a.id)! - med.get(b.id)!
        || (model ? model.get(a.id)! - model.get(b.id)! : 0) || keep.get(a.id)! - keep.get(b.id)!);
    slots.forEach((slot, i) => { layer[slot] = movers[i]; });
  };

  /**
   * Adjacent transposition, costed incrementally.
   *
   * Swapping neighbours u,v only changes crossings among *their* incident
   * edges, so the delta is `|{(a,b) in Nu x Nv : a > b}|` against the same
   * count with the roles swapped. That keeps the pass near-linear in the
   * degree of the two nodes instead of re-counting the whole layer.
   */
  const transpose = (ls: Cell[][]): void => {
    const passes = ls.length > 40 ? 2 : 5;
    for (let guard = 0; guard < passes; guard++) {
      let improved = false;
      for (let r = 0; r + 1 < ls.length; r++) {
        const layer = ls[r];
        if (layer.length < 2) continue;
        const belowPos = new Map(ls[r + 1].map((c, i) => [c.id, i]));
        const abovePos = r > 0 ? new Map(ls[r - 1].map((c, i) => [c.id, i])) : null;
        const below = new Map<string, number[]>();
        for (const l of between[r]) {
          const p = belowPos.get(l[1]);
          if (p === undefined) continue;
          const b = below.get(l[0]);
          if (b) b.push(p); else below.set(l[0], [p]);
        }
        const above = new Map<string, number[]>();
        if (abovePos) {
          for (const l of between[r - 1]) {
            const p = abovePos.get(l[0]);
            if (p === undefined) continue;
            const b = above.get(l[1]);
            if (b) b.push(p); else above.set(l[1], [p]);
          }
        }
        const inversions = (a: number[] | undefined, b: number[] | undefined): number => {
          if (!a?.length || !b?.length) return 0;
          let n = 0;
          for (const x of a) for (const y of b) if (x > y) n++;
          return n;
        };
        for (let i = 0; i + 1 < layer.length; i++) {
          const u = layer[i];
          const v = layer[i + 1];
          const keep = inversions(below.get(u.id), below.get(v.id)) + inversions(above.get(u.id), above.get(v.id));
          const swap = inversions(below.get(v.id), below.get(u.id)) + inversions(above.get(v.id), above.get(u.id));
          // model order: a swap that crosses no more restores declaration order between two shapes
          const restores = !!model && swap === keep && u.real && v.real && model.get(u.id)! > model.get(v.id)!;
          if (swap < keep || restores) { layer[i] = v; layer[i + 1] = u; improved = true; }
        }
      }
      if (!improved) return;
    }
  };

  /** Median sweeps plus transposition from `ls`; the best ordering seen, and its count. */
  const descend = (ls: Cell[][]): { layers: Cell[][]; cross: number } => {
    let best = ls.map((l) => [...l]);
    let bestCross = totalCrossings(ls);
    for (let s = 0; s < sweeps && bestCross > 0; s++) {
      if (s % 2 === 0) {
        for (let r = 1; r < ls.length; r++) {
          sortByMedian(ls[r], neighbourMedian(ls[r], between[r - 1], 0, ls[r - 1]));
        }
      } else {
        for (let r = ls.length - 2; r >= 0; r--) {
          sortByMedian(ls[r], neighbourMedian(ls[r], between[r], 1, ls[r + 1]));
        }
      }
      transpose(ls);
      const c = totalCrossings(ls);
      if (c < bestCross) { bestCross = c; best = ls.map((l) => [...l]); }
    }
    // an experimental refinement (sifting, exact small layers), kept only when it crosses less
    if (strategy?.refine && bestCross > 0) {
      const cell = new Map(best.flatMap((l) => l.map((c) => [c.id, c] as const)));
      const refined = strategy.refine(best.map((l) => l.map((c) => c.id)), between).map((l) => l.map((id) => cell.get(id)!));
      const c = totalCrossings(refined);
      if (c < bestCross) { bestCross = c; best = refined; }
    }
    return { layers: best, cross: bestCross };
  };

  const first = descend(layers);
  const finalLayers0 = first.layers;
  let finalCross = first.cross;

  /**
   * Restarts from shuffled orders.
   *
   * Median sweeps and transposition both hill-climb, so the result is decided
   * by where they start. On `dense` the declaration order leads to 13
   * crossings and roughly a third of random starts lead to 9, with the same
   * ranks — the better ordering is there, the descent just never begins near
   * it. (The Rust prototype found the same 9 by accident: its HashMap
   * iteration order changes between calls, which is a random restart it did
   * not intend.)
   *
   * Deterministic by construction: the shuffles come from a fixed-seed PRNG,
   * so the same graph is the same drawing (WP-02). A restart replaces the
   * first descent only when it is *strictly* better, so a drawing that is
   * already at its best is untouched, and a seeded order from preserved
   * intent keeps winning ties.
   */
  const restarts = finalCross === 0 ? 0 : input.restarts ?? (ids.length <= 60 ? RESTARTS : ids.length <= 150 ? 3 : 0);
  let seed = 0x9e3779b9;
  const rnd = (): number => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pool = [{ layers: finalLayers0, cross: finalCross }];
  for (let k = 0; k < restarts && finalCross > 0; k++) {
    const start = layers.map((l) => {
      const a = [...l];
      for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(rnd() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
      }
      return a;
    });
    const tried = descend(start);
    if (tried.cross <= finalCross) {
      if (tried.cross < finalCross) pool.length = 0;
      finalCross = tried.cross;
      pool.push(tried);
    }
  }

  /** where `finish` put the dummy cells, for the decision-aware tie-break */
  const lastDummies = new Map<string, { x: number; y: number }>();
  /** M23: which decision rows are drawn mirrored (their two outcomes' sides swapped) */
  const sideOf = (l: Lateral, flip?: Set<string>): Lateral['side'] =>
    flip?.has(l.decision) ? (l.side === 'after' ? 'before' : 'after') : l.side;
  /** the layers in their final order with each lateral shape beside its decision */
  const spliced = (ordered: Cell[][], flip?: Set<string>): Cell[][] => {
    const out = lateral.size ? ordered.map((l) => [...l]) : ordered;
    for (const [leaf, l] of lateral) {
      const layer = out[rank.get(l.decision)!];
      const i = layer.findIndex((c) => c.id === l.decision);
      const n = byId.get(leaf)!;
      layer.splice(sideOf(l, flip) === 'after' ? i + 1 : i, 0, { id: leaf, along: along(n), deep: deep(n), real: true, pos: 0 });
    }
    return out;
  };
  /** shapes of a decision row with links of their own, beyond the flat one in */
  const linked = new Set<string>();
  for (const links of betweenReal) for (const [a, b] of links) { if (lateral.has(a)) linked.add(a); if (lateral.has(b)) linked.add(b); }
  const finish = (ordered: Cell[][], flip?: Set<string>): LayeredOutput => {
    // M22: lateral leaves beside their decisions, and the south branches
    const pairGap = new Map<string, number>();
    const finalLayers = spliced(ordered, flip);
    for (const [leaf, l] of lateral) {
      const room = input.branching?.flatRoom?.get(KEY(l.decision, leaf)) ?? 0;
      if (room > gapAlong) pairGap.set(pairKey(l.decision, leaf), room - gapAlong);
    }
    // M23: a decision row with no south branch resumes below from one of its
    // outcomes; the shape it resumes at is centred under the decision (the
    // next decision under this one), by a link from the decision that is not
    // drawn — the alignment's partner — while the outcome keeps its own
    const bkBetween = rowsContinuations(finalLayers, betweenReal, lateral, input.branching?.decisions);
    const forced = input.branching && input.coordinates === 'balanced'
      ? southBranches(finalLayers, bkBetween, input.branching.decisions, lateral) : [];
    // 4. coordinates along the rank: balanced (Brandes & Köpf, M21), or the
    // older priority relaxation when asked for or when no balanced drawing exists
    const balanced = input.coordinates !== 'balanced'
      ? null
      : balancedCoordinates(finalLayers, bkBetween, gapAlong, input.balance ?? 'median', { forced, pairGap });
    if (balanced) {
      // a lateral leaf sits against its decision: the balanced average can
      // leave it anywhere between its two neighbours, and its branch is the
      // run between them. (An outcome with links of its own stays where its
      // block put it: it may head a vertical the loop or flow below runs on.)
      for (const [leaf, l] of lateral) {
        if (linked.has(leaf)) continue;
        const layer = finalLayers[rank.get(l.decision)!];
        const d = layer.find((c) => c.id === l.decision)!;
        const c = layer.find((x) => x.id === leaf)!;
        const sep = (d.along + c.along) / 2 + gapAlong + (pairGap.get(pairKey(l.decision, leaf)) ?? 0);
        const xd = balanced.get(d.id)!;
        balanced.set(leaf, sideOf(l, flip) === 'after' ? xd + sep : xd - sep);
      }
    }
    const coord = new Map<string, number>(balanced ?? []);
    if (!balanced) {
      const span = (layer: Cell[]): number =>
        layer.reduce((s, c) => s + c.along, 0) + gapAlong * Math.max(0, layer.length - 1);
      const widest = Math.max(1, ...finalLayers.map(span));
      for (const layer of finalLayers) {
        let p = (widest - span(layer)) / 2;
        for (const c of layer) { coord.set(c.id, p + c.along / 2); p += c.along + gapAlong; }
      }

      // priority relaxation: pull each cell toward the median of its neighbours,
      // never breaking the minimum separation with the cell beside it
      const degreeOf = new Map<string, number>();
      for (const links of betweenReal) {
        for (const l of links) {
          degreeOf.set(l[0], (degreeOf.get(l[0]) ?? 0) + 1);
          degreeOf.set(l[1], (degreeOf.get(l[1]) ?? 0) + 1);
        }
      }
      const priority = new Map<string, number>();
      for (const layer of finalLayers) {
        for (const c of layer) {
          const d = degreeOf.get(c.id) ?? 0;
          priority.set(c.id, c.real ? d : 1000 + d);   // dummy chains stay straight
        }
      }
      const medianOf = (c: Cell, r: number): number | null => {
        const vals: number[] = [];
        if (r > 0) {
          for (const l of betweenReal[r - 1]) {
            if (l[1] !== c.id) continue;
            const v = coord.get(l[0]);
            if (v !== undefined) vals.push(v);
          }
        }
        if (r + 1 < finalLayers.length) {
          for (const l of betweenReal[r]) {
            if (l[0] !== c.id) continue;
            const v = coord.get(l[1]);
            if (v !== undefined) vals.push(v);
          }
        }
        if (!vals.length) return null;
        vals.sort((a, b) => a - b);
        const m = vals.length >> 1;
        return vals.length % 2 ? vals[m] : (vals[m - 1] + vals[m]) / 2;
      };

      for (let iter = 0; iter < 10; iter++) {
        const seq = iter % 2 === 0
          ? finalLayers.map((_, i) => i)
          : finalLayers.map((_, i) => finalLayers.length - 1 - i);
        for (const r of seq) {
          const layer = finalLayers[r];
          const byPriority = [...layer].sort((a, b) => priority.get(b.id)! - priority.get(a.id)!);
          for (const c of byPriority) {
            const want = medianOf(c, r);
            if (want === null) continue;
            const i = layer.indexOf(c);
            let lo = -Infinity;
            let hi = Infinity;
            for (let j = i - 1; j >= 0; j--) {
              const o = layer[j];
              if (priority.get(o.id)! >= priority.get(c.id)!) {
                lo = coord.get(o.id)! + o.along / 2 + gapAlong + c.along / 2;
                break;
              }
            }
            for (let j = i + 1; j < layer.length; j++) {
              const o = layer[j];
              if (priority.get(o.id)! >= priority.get(c.id)!) {
                hi = coord.get(o.id)! - o.along / 2 - gapAlong - c.along / 2;
                break;
              }
            }
            const target = Math.max(lo, Math.min(hi, want));
            if (!Number.isFinite(target)) continue;
            const delta = target - coord.get(c.id)!;
            if (Math.abs(delta) < 0.5) continue;
            coord.set(c.id, target);
            // drag lower-priority neighbours along so nothing collides
            if (delta > 0) {
              let edgePos = target + c.along / 2;
              for (let j = i + 1; j < layer.length; j++) {
                const o = layer[j];
                const min = edgePos + gapAlong + o.along / 2;
                if (coord.get(o.id)! >= min) break;
                coord.set(o.id, min);
                edgePos = min + o.along / 2;
              }
            } else {
              let edgePos = target - c.along / 2;
              for (let j = i - 1; j >= 0; j--) {
                const o = layer[j];
                const max = edgePos - gapAlong - o.along / 2;
                if (coord.get(o.id)! <= max) break;
                coord.set(o.id, max);
                edgePos = max - o.along / 2;
              }
            }
          }
        }
      }

    }

    if (input.quantise && input.quantise > 1) {
      const q = input.quantise;
      for (const layer of finalLayers) {
        let last = -Infinity;
        for (const c of layer) {
          let v = Math.round(coord.get(c.id)! / q) * q;
          if (v - c.along / 2 < last) v = last + c.along / 2;
          coord.set(c.id, v);
          last = v + c.along / 2 + gapAlong;
        }
      }
    }

    // emit
    const bandDeep = finalLayers.map((layer) => Math.max(0, ...layer.map((c) => c.deep)));
    const depthAt: number[] = [];
    let depth = 0;
    for (let r = 0; r < finalLayers.length; r++) {
      depthAt[r] = depth;
      // the gap after depth slot r holds the links between its layer and the next one down the page
      const link = reverse ? finalLayers.length - 2 - r : r;
      depth += bandDeep[r] + (strategy?.corridor && link >= 0 && link < finalLayers.length - 1
        ? strategy.corridor(new Set(betweenReal[link]?.map(([a, b]) => KEY(a, b))).size, gapDeep) : gapDeep);
    }

    let minAlong = Infinity;
    for (const layer of finalLayers) {
      for (const c of layer) {
        if (c.real) minAlong = Math.min(minAlong, coord.get(c.id)! - c.along / 2);
      }
    }
    if (!Number.isFinite(minAlong)) minAlong = 0;

    const placements: Placement[] = [];
    const rankOut: Record<string, number> = {};
    const orderOut: Record<string, number> = {};
    lastDummies.clear();
    for (let r = 0; r < finalLayers.length; r++) {
      const rr = reverse ? finalLayers.length - 1 - r : r;
      let realIndex = 0;
      for (const c of finalLayers[r]) {
        if (!c.real) {
          if (input.branching) {
            const a = coord.get(c.id)! - minAlong;
            const d = depthAt[rr] + bandDeep[rr] / 2;
            lastDummies.set(c.id, { x: input.originX + (across ? d : a), y: input.originY + (across ? a : d) });
          }
          continue;
        }
        const n = byId.get(c.id)!;
        const a = coord.get(c.id)! - c.along / 2 - minAlong;
        const d = depthAt[rr] + (bandDeep[rr] - c.deep) / 2;
        placements.push({
          id: c.id,
          x: Math.round(input.originX + (across ? d : a)),
          y: Math.round(input.originY + (across ? a : d)),
          w: n.w,
          h: n.h,
        });
        rankOut[c.id] = rr;
        orderOut[c.id] = realIndex++;
      }
    }
    const out: LayeredOutput = { placements, rank: rankOut, order: orderOut, rankCount: finalLayers.length };
    if (lateral.size) out.lateral = Object.fromEntries([...lateral].map(([k, l]) => [k, sideOf(l, flip)]));
    return out;
  };

  /**
   * M23: each decision row may be drawn either way round (its two outcomes'
   * sides swapped); the way that crosses least between the layers, then
   * forces fewest bends along its chains (`chainCost`), then keeps the
   * declared sides, is drawn. Every combination up to six rows; past that the
   * declared sides.
   */
  const rowDecisions = input.branching?.rows ? [...new Set([...lateral.values()].map((l) => l.decision))] : [];
  const finishRows = (ordered: Cell[][]): LayeredOutput => {
    if (!rowDecisions.length || rowDecisions.length > 6) return finish(ordered);
    const flips: Set<string>[] = [];
    let least = Infinity;
    for (let m = 0; m < 1 << rowDecisions.length; m++) {
      const flip = new Set(rowDecisions.filter((_, i) => m & (1 << i)));
      const ls = spliced(ordered, flip);
      let n = 0;
      for (let r = 0; r + 1 < ls.length; r++) n += bilayerCrossings(ls[r].map((c) => c.id), ls[r + 1].map((c) => c.id), betweenReal[r]);
      if (n < least) { least = n; flips.length = 0; }
      if (n === least && flips.length < 8) flips.push(flip);
    }
    if (flips.length === 1) return finish(ordered, flips[0]);
    let best: LayeredOutput | null = null, bestCost = Infinity, bestDummies = new Map(lastDummies);
    for (const flip of flips) {
      const out = finish(ordered, flip);
      const cost = chainCost(out.placements, lastDummies, chains);
      if (cost < bestCost) { best = out; bestCost = cost; bestDummies = new Map(lastDummies); }
    }
    lastDummies.clear();
    for (const [k, v] of bestDummies) lastDummies.set(k, v);
    return best!;
  };

  /**
   * Orderings tied on crossings are not tied on the drawing: on `dense` the
   * nine-crossing orderings carry 0, 1 or 3 edges struck straight through an
   * unrelated shape. So a tie is finished to coordinates and settled by
   * occlusions — the next term down in the engine's lexicographic order — and
   * a remaining tie goes to the first descent, which is the one that honours
   * the seeded order.
   */
  if (pool.length === 1) return { ...finishRows(pool[0].layers), layerCrossings: finalCross };
  let chosen: LayeredOutput | null = null;
  let chosenOccl = Infinity;
  for (const cand of pool) {
    const out = finishRows(cand.layers);
    // M22: a decision-aware drawing is judged nearer to how it routes: by
    // the links of its edge chains that are not straight (the bends forced)
    const occl = input.branching
      ? chainCost(out.placements, lastDummies, chains)
      : countEdgeOcclusions(nodes, new Map(out.placements.map((p) => [p.id, p])), clean);
    if (occl < chosenOccl) { chosen = out; chosenOccl = occl; }
    if (occl === 0) break;
  }
  return { ...chosen!, layerCrossings: finalCross };
}

// ───────────────────────────────────────── M22: decision-aware layering

interface Lateral { decision: string; side: 'before' | 'after' }

/**
 * Rank changes for decision-aware layering (M22), in place on `rank`.
 *
 * *Lateral leaves.* A leaf (no connector out) reached only from one
 * decision, when the decision has another branch to carry on with, may sit
 * on the decision's own rank beside it, its branch a flat edge out of a side
 * vertex: the variation of layered layout that admits same-rank ("flat")
 * edges (Gansner, Koutsofios, North, Vo, IEEE TSE 1993; Eiglsperger,
 * Siebenhaller, Kaufmann, "An efficient implementation of Sugiyama's
 * algorithm for layered graph drawing", GD 2004). The leaf takes no part in
 * the ordering (it has no other connector) and joins its layer beside the
 * decision afterwards. At most one per side; one alone goes before (west in
 * a top-down drawing) when it is declared before the branch that carries on.
 *
 * *Sinks last.* A sink every one of whose feeders is a decision (the
 * outcomes of a decision tree) goes to the last rank, so the outcomes stand
 * on one row.
 *
 * Ranks are then renumbered so no rank is left empty.
 */
function branchRanks(
  ids: string[], clean: LayoutEdge[], acyclic: { from: string; to: string; weight?: number }[],
  rank: Map<string, number>, br: BranchingOptions, fixed?: Map<string, number>,
  alongOf: (id: string) => number = () => 0,
): Map<string, Lateral> {
  const out = new Map<string, Lateral>();
  const outs = new Map<string, string[]>(ids.map((i) => [i, []]));
  const ins = new Map<string, string[]>(ids.map((i) => [i, []]));
  for (const e of clean) {
    if (!outs.has(e.from) || !ins.has(e.to)) continue;
    if (!outs.get(e.from)!.includes(e.to)) outs.get(e.from)!.push(e.to);
    if (!ins.get(e.to)!.includes(e.from)) ins.get(e.to)!.push(e.from);
  }
  const forward = new Set(acyclic.map((e) => KEY(e.from, e.to)));
  const isLeaf = (k: string): boolean => outs.get(k)!.length === 0 && ins.get(k)!.length === 1 && !fixed?.has(k);
  if (br.rows) decisionRows(ids, clean, outs, acyclic, rank, br, out, fixed, alongOf);
  else if (br.lateral) {
    for (const d of ids) {
      if (!br.decisions.has(d) || fixed?.has(d)) continue;
      // children in declaration order, forward branches only
      const kids = outs.get(d)!.filter((k) => forward.has(KEY(d, k)) && rank.get(k)! > rank.get(d)!);
      if (kids.length < 2) continue;
      const leaves = kids.filter((k) => isLeaf(k) && !out.has(k));
      if (!leaves.length) continue;
      const take = leaves.slice(0, Math.min(2, kids.length - 1));
      const rest = kids.filter((k) => !take.includes(k));
      const firstRest = kids.indexOf(rest[0]);
      take.forEach((k, i) => {
        const side: Lateral['side'] = take.length === 2 ? (i === 0 ? 'before' : 'after')
          : kids.indexOf(k) < firstRest ? 'before' : 'after';
        out.set(k, { decision: d, side });
      });
    }
    for (const [k, l] of out) rank.set(k, rank.get(l.decision)!);
  }
  if (br.sinksLast) {
    const last = Math.max(...rank.values());
    for (const k of ids) {
      if (out.has(k) || fixed?.has(k)) continue;
      const feeders = ins.get(k)!;
      if (outs.get(k)!.length || !feeders.length || !feeders.every((f) => br.decisions.has(f))) continue;
      rank.set(k, last);
    }
  }
  // no empty ranks
  const used = [...new Set(rank.values())].sort((a, b) => a - b);
  const to = new Map(used.map((r, i) => [r, i]));
  for (const k of ids) rank.set(k, to.get(rank.get(k)!)!);
  return out;
}

/** An outcome wider than this (along the rank, px) is not put on its decision's row (M23). */
const ROW_ALONG = 240;

/**
 * Decision rows (M23), in place on `rank` and `out`.
 *
 * The compact flowchart convention for a two- or three-way decision: its
 * outcomes stand on the decision's own rank, one each side of it, entered by
 * flat (same-rank) edges out of its side vertices (Gansner, Koutsofios,
 * North, Vo, IEEE TSE 1993; Eiglsperger, Siebenhaller, Kaufmann, GD 2004 —
 * the generalisation of M22's lateral leaves to outcomes that carry on). An
 * outcome may carry on: what follows it goes on the next rank, so a chain of
 * decisions takes one row each. A third branch goes south as before.
 *
 * Ranks: each decision and the outcomes put beside it are one vertex for the
 * ranking (the way Gansner et al. rank a same-rank constraint: merge, rank,
 * expand). An outcome qualifies when the decision is its only forward
 * feeder (so the merged graph stays acyclic: any path into it passes the
 * decision), it is no wider than `ROW_ALONG`, it is not pinned to a rank, it
 * is not itself a decision with two branches or more (that one goes south
 * and makes its own row), and it is not already on another decision's row.
 * Of a three-way decision's branches the one that must go south does
 * (a branching decision, a shared or wide one), else the one that carries
 * on, nearest the middle of the declared order. With a south branch, an
 * outcome that carries on stands beside the decision only if the south one
 * is the decision's own way on (fed by it alone, carrying on): the main
 * flow is not turned sideways for a shared end.
 *
 * Sides: in declared order, the first west (before); a lone outcome on the
 * side it is declared on relative to the south branch. The layered step may
 * draw a row mirrored (`finishRows`).
 */
function decisionRows(
  ids: string[], clean: LayoutEdge[], outs: Map<string, string[]>, acyclic: { from: string; to: string; weight?: number }[],
  rank: Map<string, number>, br: BranchingOptions, out: Map<string, Lateral>,
  fixed: Map<string, number> | undefined, alongOf: (id: string) => number,
): void {
  const forward = new Set(acyclic.map((e) => KEY(e.from, e.to)));
  const declared = new Set(clean.map((e) => KEY(e.from, e.to)));
  // feeders as declared: a loop's return (a reversed back edge) does not feed
  // the shape it leaves — the merged ranking is checked for cycles instead
  const fwdIn = new Map<string, number>(ids.map((i) => [i, 0]));
  for (const e of acyclic) if (declared.has(KEY(e.from, e.to))) fwdIn.set(e.to, (fwdIn.get(e.to) ?? 0) + 1);
  const repOf = (k: string): string => out.get(k)?.decision ?? k;
  /** the ranking with every row merged into one vertex stays acyclic */
  const acyclicMerged = (): boolean => {
    const merged: LayoutEdge[] = [];
    for (const e of acyclic) {
      const a = repOf(e.from), b = repOf(e.to);
      if (a !== b) merged.push({ id: '', from: a, to: b });
    }
    return findBackEdges(ids.filter((k) => !out.has(k)), merged).size === 0;
  };
  const kidsOf = (d: string): string[] =>
    outs.get(d)!.filter((k) => forward.has(KEY(d, k)) && rank.get(k)! > rank.get(d)!);
  const branching = (k: string): boolean => br.decisions.has(k) && kidsOf(k).length >= 2;
  const owners = new Set<string>();
  // decisions top-down, so a chain of decisions is settled in reading order
  const order = ids.filter((d) => br.decisions.has(d)).sort((a, b) => rank.get(a)! - rank.get(b)!);
  for (const d of order) {
    if (fixed?.has(d) || out.has(d)) continue;
    const kids = kidsOf(d);
    if (kids.length < 2 || kids.length > 3) continue;
    const fits = (k: string): boolean => fwdIn.get(k) === 1 && !fixed?.has(k) && !out.has(k) && !owners.has(k)
      && !branching(k) && alongOf(k) <= ROW_ALONG;
    const ok = kids.filter(fits);
    if (!ok.length) continue;
    let south: string | null = null;
    if (kids.length === 3 || ok.length < kids.length) {
      const must = kids.filter((k) => !ok.includes(k));
      if (must.length > 1) continue;
      const mid = (k: string): number => Math.abs(kids.indexOf(k) - (kids.length - 1) / 2);
      const stops = (k: string): number => (kidsOf(k).length ? 0 : 1);
      south = must[0] ?? [...kids].sort((a, b) => stops(a) - stops(b) || mid(a) - mid(b))[0];
    }
    // the flow carries on south: an outcome beside the decision may carry on
    // too only when the south branch is this decision's own way on (fed by it
    // alone, and carrying on) — a row whose way on is sideways, its south
    // branch a shared end, marches the chain off diagonally (`x-cicd-td-2`:
    // every gate's pass beside it, the failure path they share below)
    const carries = (k: string): boolean => kidsOf(k).length > 0;
    const southMain = !!south && fwdIn.get(south) === 1 && carries(south);
    const take = kids.filter((k) => k !== south && ok.includes(k) && (!south || southMain || !carries(k))).slice(0, 2);
    if (!take.length) continue;
    const at = south ? kids.indexOf(south) : take.length === 2 ? kids.indexOf(take[1]) : kids.length;
    const placed: string[] = [];
    take.forEach((k, i) => {
      const side: Lateral['side'] = take.length === 2 ? (i === 0 ? 'before' : 'after')
        : kids.indexOf(k) < at ? 'before' : 'after';
      out.set(k, { decision: d, side });
      if (acyclicMerged()) placed.push(k); else out.delete(k);
    });
    if (placed.length) owners.add(d);
  }
  if (!out.size) return;
  // merge, rank, expand: each row is one vertex for the ranking
  const reps = ids.filter((k) => !out.has(k));
  const merged: { from: string; to: string; weight?: number }[] = [];
  for (const e of acyclic) {
    const a = repOf(e.from), b = repOf(e.to);
    if (a !== b) merged.push(e.weight === undefined ? { from: a, to: b } : { from: a, to: b, weight: e.weight });
  }
  const fixedReps = fixed?.size ? new Map([...fixed].filter(([k]) => !out.has(k))) : undefined;
  const r2 = ranksFor(reps, merged, fixedReps);
  for (const k of ids) rank.set(k, r2.get(repOf(k))!);
}

/**
 * The links the balanced coordinates see (M23): the real ones, plus, for a
 * decision row with no south branch, a link from the decision to the shape
 * the flow resumes at below its outcomes — the one decision an outcome leads
 * to, else the one shape the row leads to at all, when nothing else feeds it.
 * The link is never drawn; it makes that shape the decision's south partner,
 * so the next decision is centred under this one.
 */
function rowsContinuations(
  layers: Cell[][], between: [string, string][][], lateral: Map<string, Lateral>, decisions?: Set<string>,
): [string, string][][] {
  if (!lateral.size || !decisions) return between;
  const out = between.map((l) => [...l]);
  const real = new Set<string>();
  for (const l of layers) for (const c of l) if (c.real) real.add(c.id);
  const rowOf = new Map<string, string[]>();
  for (const [k, l] of lateral) (rowOf.get(l.decision) ?? rowOf.set(l.decision, []).get(l.decision)!).push(k);
  for (let r = 0; r + 1 < layers.length; r++) {
    for (const cell of layers[r]) {
      const members = rowOf.get(cell.id);
      if (!members) continue;
      const links = between[r];
      if (links.some(([a]) => a === cell.id)) continue;            // a south branch of its own
      const downs = links.filter(([a, b]) => members.includes(a) && real.has(b));
      const ds = [...new Set(downs.map(([, b]) => b))];
      const pick = ds.filter((b) => decisions.has(b));
      const to = pick.length === 1 ? pick[0] : ds.length === 1 ? ds[0] : null;
      if (!to || links.filter(([, b]) => b === to).length !== 1) continue;
      out[r].push([cell.id, to]);
    }
  }
  return out;
}

/**
 * The south branch of every decision (M22): which of its children sits on
 * its vertical, as fixed vertical alignments for the balanced coordinates.
 *
 * A decision's children in the next layer are in their final order; the
 * one chosen to go south leaves those before it to the west vertex and
 * those after it to the east, so it is chosen to overflow a side vertex
 * least (one branch per vertex where the vertices allow, P3; a side taken
 * by a lateral leaf holds nothing else), then nearest the middle, then the
 * one that carries the flow on (a child fed by this decision alone, then
 * one with branches of its own) over an outcome shared with other
 * decisions, which should sit centred under all of them. A long branch is
 * aligned all the way down its dummies, and into its child when the child
 * is fed by this branch alone.
 */
function southBranches(
  layers: Cell[][], between: [string, string][][], decisions: Set<string>, lateral: Map<string, Lateral>,
): [string, string][] {
  const succ = new Map<string, string[]>();
  const pred = new Map<string, string[]>();
  // a decision row's outcome feeding a shape counts as its decision (M23)
  const as = (a: string): string => lateral.get(a)?.decision ?? a;
  for (const links of between) {
    for (const [a, b] of links) {
      (succ.get(a) ?? succ.set(a, []).get(a)!).push(b);
      const p = pred.get(b) ?? pred.set(b, []).get(b)!;
      if (!p.includes(as(a))) p.push(as(a));
    }
  }
  const real = new Set<string>();
  for (const l of layers) for (const c of l) if (c.real) real.add(c.id);
  const sides = new Map<string, { before: boolean; after: boolean }>();
  for (const l of lateral.values()) {
    const s = sides.get(l.decision) ?? { before: false, after: false };
    s[l.side] = true;
    sides.set(l.decision, s);
  }
  /** a child, and the dummies down to the shape a long branch ends at */
  const chainOf = (c: string): string[] => {
    const chain = [c];
    let cur = c;
    while (!real.has(cur)) {
      const nx = succ.get(cur);
      if (!nx?.length) break;
      cur = nx[0];
      chain.push(cur);
    }
    return chain;
  };
  const out: [string, string][] = [];
  for (let r = 0; r + 1 < layers.length; r++) {
    const lower = new Map(layers[r + 1].map((c, i) => [c.id, i]));
    for (const cell of layers[r]) {
      if (!cell.real || !decisions.has(cell.id)) continue;
      const downs = (succ.get(cell.id) ?? []).filter((v) => lower.has(v)).sort((a, b) => lower.get(a)! - lower.get(b)!);
      const n = downs.length;
      if (!n) continue;
      const s = sides.get(cell.id);
      const capW = s?.before ? 0 : 1, capE = s?.after ? 0 : 1;
      let best = -1, bestScore = Infinity;
      for (let j = 0; j < n; j++) {
        const chain = chainOf(downs[j]);
        const end = chain[chain.length - 1];
        const fedAlone = (pred.get(end)?.length ?? 0) <= 1;
        const carries = (succ.get(end)?.length ?? 0) > 0;
        const quality = fedAlone ? (carries ? 0 : 1) : (carries ? 2 : 3);
        const overflow = Math.max(0, j - capW) + Math.max(0, n - 1 - j - capE);
        const score = overflow * 100 + Math.abs(j - (n - 1) / 2) * 10 + quality;
        if (score < bestScore) { bestScore = score; best = j; }
      }
      // an end shared with other branches is centred under all of them, not
      // pulled under this one: the alignment stops at its last dummy
      const chain = chainOf(downs[best]);
      const end = chain[chain.length - 1];
      const fedAlone = (pred.get(end)?.length ?? 0) <= 1;
      let prev = cell.id;
      for (const c of chain) {
        if (c === end && real.has(c) && !fedAlone) break;
        out.push([prev, c]);
        prev = c;
      }
    }
  }
  return out;
}

/**
 * A drawing's cost along its chains (M22's tie-break between orderings with
 * as few crossings): the links of edge chains that are not straight, each of
 * which forces the orthogonal router into a bend or two. Shapes struck are
 * not counted: between consecutive layers an orthogonal connector turns in
 * the gap between the ranks and strikes nothing, so the straight-line count
 * the plain tie-break uses (`countEdgeOcclusions`) charges the wrong
 * orderings (measured on `datastore`: the declared order, routed with
 * 10 bends and the outcomes on one row, lost to a mirrored one routed with
 * 14 for a diagonal that no connector draws).
 */
function chainCost(
  placements: Placement[], dummies: Map<string, { x: number; y: number }>, chains: string[][],
): number {
  const box = new Map(placements.map((p) => [p.id, p]));
  const centre = (id: string): { x: number; y: number } | undefined => {
    const p = box.get(id);
    return p ? { x: p.x + p.w / 2, y: p.y + p.h / 2 } : dummies.get(id);
  };
  let bent = 0;
  for (const chain of chains) {
    for (let i = 1; i < chain.length; i++) {
      const a = centre(chain[i - 1]), b = centre(chain[i]);
      if (a && b && Math.abs(a.x - b.x) > 1 && Math.abs(a.y - b.y) > 1) bent++;
    }
  }
  return bent;
}
