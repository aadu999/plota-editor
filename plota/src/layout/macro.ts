/**
 * Macro arrangement of sections (roadmap M20).
 *
 * After M13–M17 the worst drawings left were large sectioned charts whose
 * *section arrangement* was wrong, not their gutters or their routes: an LR
 * microservice chart drawn 1.5 : 1 tall, its Data section a sink column at the
 * far right that every service reached across the whole drawing. Forcing each
 * arrangement the older search had routed it to 49–85 crossings. Those
 * arrangements all come from laying the *frames* out as if they were shapes
 * (`placeLevel` on the top level), then packing them greedily (`flowPack`):
 * neither knows how many connectors run between two sections, nor that one
 * section is the shared sink most of the others feed.
 *
 * This is the textbook answer, on the section graph — sections as
 * super-nodes, an edge weighted by the connectors it stands for (Sugiyama's
 * framework at the macro level, as compound-graph layouts do):
 *
 * 1. *Cycles* broken by a weighted greedy feedback arc set (Eades–Lin–Smyth):
 *    of two sections that feed each other, the lighter direction runs back.
 * 2. *Hubs*: a shared sink — a section most others feed, with no connector
 *    out and none inside (a row of stores, a set of third parties) — is taken
 *    out of the ranks. Its shapes have no order of their own, so they are
 *    laid out again as a line, each store level with what feeds it, and the
 *    line is put where its feeders are: as the next rank, beside them, or as
 *    a band along the flow under them (the drawing a person makes of a
 *    services tier over its data tier).
 * 3. *Ranks* by longest path, sources as late as they can go (a service
 *    nothing upstream feeds belongs beside the other services, not with the
 *    clients), or as hops from the entry.
 * 4. *Order* inside each rank by weighted barycentre sweeps, the order with
 *    fewest weighted crossings between ranks kept, then adjacent swaps.
 * 5. *Wrapping*: a rank much longer across the flow than the drawing is
 *    along it (eight services in one LR column) is split into two or three
 *    sub-columns, column- or row-major, so the drawing keeps the author's
 *    proportion (P10).
 * 6. *Coordinates*: each column placed across the flow by isotonic regression
 *    (pool-adjacent-violators) on where its connected shapes' partners are —
 *    the closest non-overlapping positions, in order, to straight connectors.
 *
 * Everything here is a *proposal*. The caller routes each candidate (P9:
 * judge on the routed drawing; the proxies of M13 ranked these candidates no
 * better than chance) and keeps one only when it routes better than the
 * arrangement it would replace.
 *
 * Works in *flow space*: x along the flow, y across it. A top-down caller
 * transposes in and out.
 */

/** A shape inside a section, relative to the section's top-left (flow space). */
export interface MacroKid { id: string; x: number; y: number; w: number; h: number }

export interface MacroSection {
  id: string;
  w: number;
  h: number;
  /** its shapes, relative; a shape in no section is a section of one */
  kids: MacroKid[];
  /** its shapes may be laid out again as a line (leaves only, no connector between them) */
  line: boolean;
  /** true when this section is a subgraph frame (vs a loose top-level node) */
  group?: boolean;
  /** true when all kids are direct leaf nodes of this section (safe to compact internally) */
  flat?: boolean;
  /** primary flow axis inside this subgraph ('x' for LR/RL, 'y' for TD/BT) */
  subAxis?: 'x' | 'y';
}

/** A connector between two sections: the shapes it joins and their sections. */
export interface MacroLink { from: string; to: string; a: string; b: string; bidirectional?: boolean }

export interface MacroInnerLink { from: string; to: string; sec: string; bidirectional?: boolean }

export interface MacroInput {
  /**
   * The section the author's flow starts in (its first shape nothing feeds):
   * ranked first however the cycles fall, so the drawing starts where the
   * reading does (P10). A swimlane's lanes all feed each other; without it the
   * weights chose Finance, and the request the process starts with sat in
   * the middle of the page.
   */
  entry?: string;
  sections: MacroSection[];
  links: MacroLink[];
  /** the current arrangement's order along the flow, then across: ties and initial orders */
  order: string[];
  /** current across centre of each section, for the initial order inside a rank */
  across: Map<string, number>;
  gapAlong: number;
  gapAcross: number;
  /** gap between two shapes of a line laid out again */
  kidGap: number;
  /** a section's border to its contents, flow space */
  inset: { x0: number; y0: number; x1: number; y1: number };
  /** smallest section, flow space */
  minW: number;
  minH: number;
  /** internal edges inside subgraphs, for dependency-safe vertical compaction */
  innerLinks?: readonly MacroInnerLink[];
  /** across-flow axis in flow space ('y' for LR, 'x' for TD) */
  verticalAxis?: 'x' | 'y';
}

export interface MacroBox { id: string; x: number; y: number; w: number; h: number }

export interface MacroCandidate {
  /** how it was made, for logs and tests */
  name: string;
  /** every section's box, flow space, top-left at the origin's side */
  boxes: Map<string, MacroBox>;
  /** sections laid out again inside: their shapes, relative to the section */
  kids: Map<string, MacroKid[]>;
  /** true for 2D compound grid / compacted-interior proposals */
  compoundGrid?: boolean;
}

const KEY = (a: string, b: string): string => `${a}\u0000${b}`;

/**
 * Weighted greedy feedback arc set (Eades, Lin & Smyth 1993): sinks to the
 * back, sources to the front, otherwise the node whose outgoing weight most
 * exceeds its incoming. Edges that run backwards in the resulting order are
 * the back edges. Ties go to the earlier node in `ids`.
 */
export function feedbackArcs(ids: string[], w: Map<string, number>, first?: string): Set<string> {
  const live = new Set(ids);
  const out = new Map<string, Map<string, number>>(), inn = new Map<string, Map<string, number>>();
  for (const id of ids) { out.set(id, new Map()); inn.set(id, new Map()); }
  for (const [k, v] of w) {
    const [a, b] = k.split('\u0000');
    if (!live.has(a) || !live.has(b) || a === b) continue;
    out.get(a)!.set(b, v); inn.get(b)!.set(a, v);
  }
  const sum = (m: Map<string, number>): number => { let s = 0; for (const [k, v] of m) if (live.has(k)) s += v; return s; };
  const s1: string[] = [], s2: string[] = [];
  if (first && live.has(first)) { s1.push(first); live.delete(first); }
  while (live.size) {
    let moved = true;
    while (moved) {
      moved = false;
      for (const id of ids) {
        if (!live.has(id)) continue;
        if (sum(out.get(id)!) === 0) { s2.unshift(id); live.delete(id); moved = true; }
      }
      for (const id of ids) {
        if (!live.has(id)) continue;
        if (sum(inn.get(id)!) === 0) { s1.push(id); live.delete(id); moved = true; }
      }
    }
    if (!live.size) break;
    let best: string | null = null, bestD = -Infinity;
    for (const id of ids) {
      if (!live.has(id)) continue;
      const d = sum(out.get(id)!) - sum(inn.get(id)!);
      if (d > bestD) { bestD = d; best = id; }
    }
    s1.push(best!); live.delete(best!);
  }
  const pos = new Map([...s1, ...s2].map((id, i) => [id, i]));
  const back = new Set<string>();
  for (const k of w.keys()) {
    const [a, b] = k.split('\u0000');
    if (pos.has(a) && pos.has(b) && pos.get(a)! > pos.get(b)!) back.add(k);
  }
  return back;
}

/**
 * Isotonic placement: items in a fixed order, each wanting its top at
 * `want[i]`, at least `gap` apart — the least-squares closest positions
 * (pool adjacent violators on `want[i] − offset[i]`).
 */
export function isotonic(sizes: number[], want: number[], gap: number, weight?: number[]): number[] {
  const n = sizes.length;
  const off: number[] = [];
  let acc = 0;
  for (let i = 0; i < n; i++) { off.push(acc); acc += sizes[i] + gap; }
  const blocks: { v: number; w: number; n: number }[] = [];
  for (let i = 0; i < n; i++) {
    const wi = weight?.[i] ?? 1;
    blocks.push({ v: want[i] - off[i], w: wi, n: 1 });
    while (blocks.length > 1 && blocks[blocks.length - 2].v > blocks[blocks.length - 1].v) {
      const b = blocks.pop()!, a = blocks.pop()!;
      const w2 = a.w + b.w;
      blocks.push({ v: w2 > 0 ? (a.v * a.w + b.v * b.w) / w2 : (a.v + b.v) / 2, w: w2, n: a.n + b.n });
    }
  }
  const out: number[] = [];
  for (const b of blocks) for (let k = 0; k < b.n; k++) out.push(b.v + off[out.length]);
  return out;
}

/** The section graph: weight per ordered pair of sections. */
function sectionWeights(input: MacroInput): Map<string, number> {
  const w = new Map<string, number>();
  for (const l of input.links) {
    if (l.a === l.b) continue;
    const k = KEY(l.a, l.b);
    w.set(k, (w.get(k) ?? 0) + 1);
    if (l.bidirectional) {
      const kb = KEY(l.b, l.a);
      w.set(kb, (w.get(kb) ?? 0) + 1);
    }
  }
  return w;
}

/**
 * The shared sink, if there is one: a section that may be laid out again as
 * a line, fed by at least three other sections and by at least a quarter of
 * all connectors between sections, with no connector out.
 */
export function findHub(input: MacroInput): string | null {
  const total = input.links.filter((l) => l.a !== l.b).length;
  let best: string | null = null, bestIn = 0;
  for (const s of input.sections) {
    if (!s.line || s.kids.length < 3) continue;
    const ins = input.links.filter((l) => l.b === s.id && l.a !== s.id);
    const outs = input.links.filter((l) => l.a === s.id && l.b !== s.id);
    if (outs.length) continue;
    if (new Set(ins.map((l) => l.a)).size < 3 || ins.length < 0.25 * total) continue;
    if (ins.length > bestIn) { bestIn = ins.length; best = s.id; }
  }
  return best;
}

/**
 * Ranks on an acyclic weighted edge set: longest path from the sources, then
 * each node moved, inside the span its predecessors and successors leave it,
 * to the weighted median of where its neighbours want it (one rank after
 * each predecessor, one before each successor) — the length-minimising step
 * of network-simplex ranking, done greedily. A service nothing upstream
 * feeds moves next to the other services, not to the clients' rank.
 */
export function rankAll(ids: string[], fw: Map<string, number>): Map<string, number> {
  const succ = new Map<string, [string, number][]>(ids.map((id) => [id, []]));
  const pred = new Map<string, [string, number][]>(ids.map((id) => [id, []]));
  for (const [k, v] of fw) {
    const [a, b] = k.split('\u0000');
    if (!succ.has(a) || !succ.has(b)) continue;
    succ.get(a)!.push([b, v]); pred.get(b)!.push([a, v]);
  }
  const rank = new Map<string, number>();
  const visit = (id: string, seen: Set<string>): number => {
    const r = rank.get(id);
    if (r !== undefined) return r;
    if (seen.has(id)) return 0;
    seen.add(id);
    let m = 0;
    for (const [p] of pred.get(id)!) m = Math.max(m, visit(p, seen) + 1);
    rank.set(id, m);
    return m;
  };
  for (const id of ids) visit(id, new Set());
  const top = Math.max(0, ...rank.values());
  // sources as late as their longest path to a sink allows (a service nothing
  // upstream feeds is drawn with the other services, not with the clients),
  // then everything else as early as its predecessors allow
  const down = new Map<string, number>();
  const toSink = (id: string, seen: Set<string>): number => {
    const d = down.get(id);
    if (d !== undefined) return d;
    if (seen.has(id)) return 0;
    seen.add(id);
    let m = 0;
    for (const [s] of succ.get(id)!) m = Math.max(m, toSink(s, seen) + 1);
    down.set(id, m);
    return m;
  };
  const fixed = new Map<string, number>();
  for (const id of ids) if (!pred.get(id)!.length && succ.get(id)!.length) fixed.set(id, top - toSink(id, new Set()));
  if (fixed.size) {
    rank.clear();
    for (const [id, r] of fixed) rank.set(id, r);
    for (const id of ids) visit(id, new Set());
  }
  for (let pass = 0; pass < 6; pass++) {
    let moved = false;
    for (const id of ids) {
      const ps = pred.get(id)!, ss = succ.get(id)!;
      if (!ps.length && !ss.length) continue;
      const lo = ps.length ? Math.max(...ps.map(([p]) => rank.get(p)! + 1)) : 0;
      const hi = ss.length ? Math.min(...ss.map(([s]) => rank.get(s)! - 1)) : top;
      if (hi <= lo) { if (rank.get(id) !== lo && hi === lo) { rank.set(id, lo); moved = true; } continue; }
      const wants: [number, number][] = [...ps.map(([p, v]) => [rank.get(p)! + 1, v] as [number, number]), ...ss.map(([s, v]) => [rank.get(s)! - 1, v] as [number, number])]
        .sort((a, b) => a[0] - b[0]);
      const total = wants.reduce((t, [, v]) => t + v, 0);
      let acc = 0, med = wants[0][0];
      for (const [r, v] of wants) { acc += v; if (acc * 2 >= total) { med = r; break; } }
      const r = Math.max(lo, Math.min(hi, med));
      if (r !== rank.get(id)) { rank.set(id, r); moved = true; }
    }
    if (!moved) break;
  }
  // no empty ranks
  const used = [...new Set(rank.values())].sort((a, b) => a - b);
  const to = new Map(used.map((r, i) => [r, i]));
  for (const [id, r] of rank) rank.set(id, to.get(r)!);
  return rank;
}

/**
 * Ranks as the distance from the entry: each section one rank after the
 * nearest section that feeds it, following the connectors as drawn (no cycle
 * breaking). Longest-path ranking pushes a service that a message bus also
 * feeds one rank further than its siblings; a reader counts hops from the
 * entry. The entry is the source that reaches most; other sources sit one
 * rank before what they feed, and a source that only feeds the hub sits
 * level with the hub's other feeders.
 */
export function rankFromEntry(ids: string[], w: Map<string, number>, hub: string | null, first?: string): Map<string, number> {
  const succ = new Map<string, string[]>(ids.map((id) => [id, []]));
  const fed = new Set<string>();
  for (const k of w.keys()) {
    const [a, b] = k.split('\u0000');
    if (!succ.has(a) || !succ.has(b) || a === b) continue;
    succ.get(a)!.push(b); fed.add(b);
  }
  const bfs = (from: string[]): Map<string, number> => {
    const d = new Map<string, number>(from.map((s) => [s, 0]));
    const q = [...from];
    while (q.length) {
      const c = q.shift()!;
      if (c === hub) continue;
      for (const s of succ.get(c)!) if (!d.has(s)) { d.set(s, d.get(c)! + 1); q.push(s); }
    }
    return d;
  };
  const sources = ids.filter((id) => !fed.has(id) && id !== hub);
  let entry = sources[0] ?? ids[0];
  let reach = -1;
  for (const s of sources) { const n = bfs([s]).size; if (n > reach) { reach = n; entry = s; } }
  if (first && ids.includes(first) && first !== hub) entry = first;
  const rank = bfs([entry]);
  // what the entry does not reach: one rank before the first thing it feeds
  for (let pass = 0; pass < ids.length && rank.size < ids.length; pass++) {
    for (const id of ids) {
      if (rank.has(id)) continue;
      const rs = succ.get(id)!.filter((s) => s !== hub && rank.has(s)).map((s) => rank.get(s)!);
      if (rs.length) rank.set(id, Math.max(0, Math.min(...rs) - 1));
    }
  }
  if (hub) {
    const level = ids.filter((id) => id !== hub && rank.has(id) && succ.get(id)!.includes(hub)).map((id) => rank.get(id)!).sort((a, b) => a - b);
    const med = level.length ? level[Math.floor(level.length / 2)] : 0;
    for (const id of ids) if (!rank.has(id) && succ.get(id)!.includes(hub)) rank.set(id, med);
  }
  for (const id of ids) if (!rank.has(id)) rank.set(id, 0);
  const used = [...new Set(rank.values())].sort((a, b) => a - b);
  const to = new Map(used.map((r, i) => [r, i]));
  for (const [id, r] of rank) rank.set(id, to.get(r)!);
  return rank;
}

interface Layered {
  /** columns along the flow, each a list of section ids in order across */
  ranks: string[][];
}

/** Ranks and crossing-minimised orders on the section graph, the hub left out. */
function layer(input: MacroInput, hub: string | null, ranking: 'longest' | 'entry' = 'longest'): Layered {
  // the hub takes part in the ranking (it pulls its feeders level with each
  // other) but is not placed in a rank
  const all = input.order;
  const rankedIds = new Set(all);
  const wAll = sectionWeights(input);
  const back0 = feedbackArcs(all, wAll, input.entry);
  const fwAll = new Map<string, number>();
  for (const [k, v] of wAll) {
    const [a, b] = k.split('\u0000');
    if (!rankedIds.has(a) || !rankedIds.has(b)) continue;
    const key = back0.has(k) ? KEY(b, a) : k;
    fwAll.set(key, (fwAll.get(key) ?? 0) + v);
  }
  const rank = ranking === 'entry' ? rankFromEntry(all, wAll, hub, input.entry) : rankAll(all, fwAll);
  if (hub) rank.delete(hub);
  const ids = all.filter((id) => id !== hub);
  const idSet = new Set(ids);
  const w = new Map([...wAll].filter(([k]) => {
    const [a, b] = k.split('\u0000');
    return idSet.has(a) && idSet.has(b);
  }));
  const back = feedbackArcs(ids, w, input.entry);
  // forward edges, merged both ways round: a → b with the weight of both directions
  const fw = new Map<string, number>();
  for (const [k, v] of w) {
    const [a, b] = k.split('\u0000');
    const key = back.has(k) ? KEY(b, a) : k;
    fw.set(key, (fw.get(key) ?? 0) + v);
  }
  const R = Math.max(0, ...rank.values()) + 1;
  const ranks: string[][] = Array.from({ length: R }, () => []);
  const by = (id: string): number => input.across.get(id) ?? 0;
  for (const id of ids) ranks[rank.get(id)!].push(id);
  for (const r of ranks) r.sort((p, q) => by(p) - by(q));
  const nonEmpty = ranks.filter((r) => r.length);

  // weighted undirected adjacency, for the sweeps and the crossing count
  const nb = new Map<string, Map<string, number>>(ids.map((id) => [id, new Map()]));
  for (const [k, v] of fw) {
    const [a, b] = k.split('\u0000');
    nb.get(a)!.set(b, (nb.get(a)!.get(b) ?? 0) + v);
    nb.get(b)!.set(a, (nb.get(b)!.get(a) ?? 0) + v);
  }
  const edges = [...fw].map(([k, v]) => { const [a, b] = k.split('\u0000'); return { a, b, v }; });
  const crossings = (rs: string[][]): number => {
    const col = new Map<string, number>(), at = new Map<string, number>();
    rs.forEach((r, i) => r.forEach((id, j) => { col.set(id, i); at.set(id, (j + 0.5) / r.length); }));
    let n = 0;
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i];
      let x1 = col.get(e.a)!, y1 = at.get(e.a)!, x2 = col.get(e.b)!, y2 = at.get(e.b)!;
      if (x1 > x2) { [x1, x2] = [x2, x1]; [y1, y2] = [y2, y1]; }
      for (let j = i + 1; j < edges.length; j++) {
        const f = edges[j];
        if (f.a === e.a || f.a === e.b || f.b === e.a || f.b === e.b) continue;
        let u1 = col.get(f.a)!, v1 = at.get(f.a)!, u2 = col.get(f.b)!, v2 = at.get(f.b)!;
        if (u1 > u2) { [u1, u2] = [u2, u1]; [v1, v2] = [v2, v1]; }
        const lo = Math.max(x1, u1), hi = Math.min(x2, u2);
        if (hi <= lo) continue;
        const ya = (t: number) => (x2 === x1 ? y1 : y1 + ((y2 - y1) * (t - x1)) / (x2 - x1));
        const yb = (t: number) => (u2 === u1 ? v1 : v1 + ((v2 - v1) * (t - u1)) / (u2 - u1));
        const d0 = ya(lo) - yb(lo), d1 = ya(hi) - yb(hi);
        if (d0 * d1 < -1e-9) n += e.v * f.v;
      }
    }
    return n;
  };
  let best = nonEmpty.map((r) => [...r]);
  let bestC = crossings(best);
  let cur = nonEmpty.map((r) => [...r]);
  for (let sweep = 0; sweep < 12 && bestC > 0; sweep++) {
    const down = sweep % 2 === 0;
    const pos = new Map<string, number>();
    cur.forEach((r) => r.forEach((id, j) => pos.set(id, (j + 0.5) / r.length)));
    const seq = down ? cur.map((_, i) => i) : cur.map((_, i) => cur.length - 1 - i);
    const colOf = new Map<string, number>();
    cur.forEach((r, i) => r.forEach((id) => colOf.set(id, i)));
    for (const i of seq) {
      const r = cur[i];
      const key = new Map<string, number>();
      for (const id of r) {
        let s = 0, t = 0;
        for (const [o, v] of nb.get(id)!) {
          const c = colOf.get(o)!;
          if (down ? c < i : c > i) { s += v * pos.get(o)!; t += v; }
        }
        key.set(id, t ? s / t : pos.get(id)!);
      }
      r.sort((p, q) => key.get(p)! - key.get(q)! || pos.get(p)! - pos.get(q)!);
      r.forEach((id, j) => pos.set(id, (j + 0.5) / r.length));
    }
    const c = crossings(cur);
    if (c < bestC) { bestC = c; best = cur.map((r) => [...r]); }
  }
  // adjacent swaps
  for (let round = 0; round < 4 && bestC > 0; round++) {
    let improved = false;
    for (const r of best) {
      for (let j = 0; j + 1 < r.length; j++) {
        [r[j], r[j + 1]] = [r[j + 1], r[j]];
        const c = crossings(best);
        if (c < bestC) { bestC = c; improved = true; } else [r[j], r[j + 1]] = [r[j + 1], r[j]];
      }
    }
    if (!improved) break;
  }
  return { ranks: best };
}

/**
 * Every candidate arrangement this pass proposes, in a fixed order. The
 * caller routes them; nothing here decides.
 */
export function macroCandidates(input: MacroInput): MacroCandidate[] {
  const sec = new Map(input.sections.map((s) => [s.id, s]));
  const hubFound = findHub(input);
  const out: MacroCandidate[] = [];
  const seen = new Set<string>();
  const add = (c: MacroCandidate | null): void => {
    if (!c) return;
    const sig = [...c.boxes.values()].map((b) => `${b.id}${Math.round(b.x)},${Math.round(b.y)}:${Math.round(b.w)}x${Math.round(b.h)}`).sort().join('|');
    if (seen.has(sig)) return;
    seen.add(sig);
    out.push(c);
  };
  const both = (c: MacroCandidate | null): void => {
    if (!c) return;
    add(c);
    const boxes = new Map([...c.boxes].map(([id, b]) => [id, { ...b }]));
    compact(boxes, input);
    normalise(boxes);
    add({ name: `${c.name} compact`, boxes, kids: c.kids, compoundGrid: c.compoundGrid });
  };
  if (input.sections.length < 4) {
    for (const gc of compoundGridCandidates(input, sec, hubFound)) add(gc);
    return out;
  }
  const layouts = new Set<string>();
  // the entry section first, and the cycles broken by weight alone: on a
  // chart whose sections all feed each other (swimlanes) the second can
  // route far better, and the routing decides (P9)
  const starts = input.entry ? [input.entry, undefined] : [undefined];
  const plans: [string | null, 'longest' | 'entry', string | undefined][] = [];
  for (const start of starts) {
    for (const hub of hubFound ? [hubFound, null] : [null]) for (const r of ['longest', 'entry'] as const) plans.push([hub, r, start]);
  }
  for (const [hub, ranking, start] of plans) {
    const { ranks } = layer({ ...input, entry: start }, hub, ranking);
    const lk = `${hub}|${JSON.stringify(ranks)}`;
    if (layouts.has(lk)) continue;
    layouts.add(lk);
    const rk = (ranking === 'entry' ? 'entry ' : '') + (input.entry && !start ? 'free ' : '');
    const tallest = Math.max(...ranks.map((r) => r.reduce((t, id) => t + sec.get(id)!.h, 0) + (r.length - 1) * input.gapAcross));
    for (const k of [1, 2, 3]) {
      for (const mode of k === 1 ? ['col'] as const : ['col', 'row'] as const) {
        const cols = wrap(ranks, sec, input, tallest / k, k, mode);
        if (!cols) continue;
        const placed = place(cols, sec, input);
        const tag = `${rk}k${k}${k > 1 ? mode : ''}`;
        if (!hub) { both({ name: `layered ${tag}`, boxes: placed, kids: new Map() }); continue; }
        both(withHub(placed, cols, hub, 'rank', sec, input, tag));
        both(withHub(placed, cols, hub, 'end', sec, input, tag));
        add(withHub(placed, cols, hub, 'below', sec, input, tag));
      }
    }
  }
  for (const hub of hubFound ? [hubFound, null] : [null]) {
    const cols = bridgeColumns(layer(input, hub, 'longest').ranks, input);
    if (!cols) continue;
    const placed = place(cols, sec, input);
    if (!hub) { both({ name: 'bridge', boxes: placed, kids: new Map() }); continue; }
    both(withHub(placed, cols, hub, 'rank', sec, input, 'bridge'));
    both(withHub(placed, cols, hub, 'end', sec, input, 'bridge'));
    add(withHub(placed, cols, hub, 'below', sec, input, 'bridge'));
  }
  for (const hub of hubFound ? [hubFound, null] : [null]) {
    const cols = spineColumns(input, hub);
    if (!cols) continue;
    const placed = place(cols, sec, input);
    const c: MacroCandidate | null = hub ? withHub(placed, cols, hub, 'below', sec, input, 'spine') : { name: 'spine', boxes: placed, kids: new Map() };
    both(c);
  }
  if (input.sections.length <= 12) {
    for (const gc of compoundGridCandidates(input, sec, hubFound)) add(gc);
  }
  return out;
}

/**
 * Bridges between their partners (M30): a section whose two heaviest
 * partners share a column, and which is not in it, moved into that column
 * between them. Layering puts a section one rank from what feeds it, so a
 * section that both of two stacked sections talk to (a bus between two
 * services) sits a column away and its connectors to the far one cross
 * every bundle leaving the near one; between them, both are a short run
 * across one gutter (`x-microservices-td-2`: 12 routed crossings → 7). A
 * proposal like the others — routed and judged by the caller. Null when no
 * section moves.
 */
export function bridgeColumns(ranks: string[][], input: MacroInput): string[][] | null {
  const w = sectionWeights(input);
  const between = (a: string, b: string): number => (w.get(KEY(a, b)) ?? 0) + (w.get(KEY(b, a)) ?? 0);
  const cols = ranks.map((r) => [...r]);
  const ids = cols.flat();
  const colOf = (id: string): number => cols.findIndex((c) => c.includes(id));
  let moved = false;
  for (const s of ids) {
    const ps = ids.filter((o) => o !== s && between(s, o)).sort((p, q) => between(s, q) - between(s, p));
    if (ps.length < 2) continue;
    const [a, b] = ps;
    const ca = colOf(a), cs = colOf(s);
    if (ca !== colOf(b) || ca === cs) continue;
    cols[cs] = cols[cs].filter((id) => id !== s);
    const c = cols[ca];
    c.splice(Math.max(c.indexOf(a), c.indexOf(b)), 0, s);
    moved = true;
  }
  return moved ? cols.filter((c) => c.length) : null;
}

/**
 * Stacked columns (2D fold): each rank column placed under the earlier column
 * it shares most connectors with while staying within the target aspect `ratio`.
 */
export function stackColumns(cols: string[][], sec: Map<string, MacroSection>, input: MacroInput, ratio: number): string[][] | null {
  const w = sectionWeights(input);
  const len = (c: string[]): number => c.reduce((t, id) => t + sec.get(id)!.h, 0) + (c.length - 1) * input.gapAcross;
  const wid = (c: string[]): number => Math.max(...c.map((id) => sec.get(id)!.w));
  const area = cols.reduce((t, c) => t + (wid(c) + input.gapAlong) * (len(c) + input.gapAcross), 0);
  const limit = Math.max(...cols.map(len), Math.sqrt(area / ratio) * 1.65);
  const between = (p: string[], q: string[]): number =>
    p.reduce((t, a) => t + q.reduce((s, b) => s + (w.get(KEY(a, b)) ?? 0) + (w.get(KEY(b, a)) ?? 0), 0), 0);
  const out: string[][] = [];
  for (const c of cols) {
    let bi = -1, bw = -1;
    out.forEach((o, i) => {
      if (len(o) + input.gapAcross + len(c) > limit * 1.05) return;
      const v = between(o, c);
      if (v > bw) { bw = v; bi = i; }
    });
    if (bi >= 0) out[bi].push(...c);
    else out.push([...c]);
  }
  return out.length < cols.length ? out : null;
}

/**
 * Spine and satellites: the sections' main path laid along the flow in
 * order, every other section across from the spine section it shares most
 * connectors with. On a section graph full of cycles (a pipeline whose
 * stages feed training, which feeds the stages back) longest-path ranks
 * scatter the main path over the page — PHM drew its §2 → §8 flow as a
 * zig-zag, its 48 inter-section connectors 136 of its 168 crossings. A
 * person draws the main path straight and hangs the rest off it.
 *
 * The spine: the longest path (in sections, then in connectors) through the
 * forward edges left by the weighted feedback arc set, from the entry when
 * there is one. A section with no connector to the spine goes beside the
 * satellite it shares most with, or, with none at all, at the start.
 * Across a column: sections mostly feeding the spine section above it, the
 * rest below. A proposal like the others — routed and judged by the caller.
 */
export function spineColumns(input: MacroInput, hub: string | null): string[][] | null {
  const ids = input.order.filter((id) => id !== hub);
  if (ids.length < 4) return null;
  const w = sectionWeights(input);
  const back = feedbackArcs(ids, w, input.entry);
  const succ = new Map<string, string[]>(ids.map((id) => [id, []]));
  const live = new Set(ids);
  for (const k of w.keys()) {
    const [a, b] = k.split('\u0000');
    if (live.has(a) && live.has(b) && a !== b && !back.has(k)) succ.get(a)!.push(b);
  }
  // longest path by (sections, connectors), memoised over the DAG
  const best = new Map<string, { n: number; c: number; next: string | null }>();
  const visit = (id: string): { n: number; c: number; next: string | null } => {
    const hit = best.get(id);
    if (hit) return hit;
    let r = { n: 1, c: 0, next: null as string | null };
    for (const b of succ.get(id)!) {
      const t = visit(b);
      const n = t.n + 1, c = t.c + w.get(KEY(id, b))!;
      if (n > r.n || (n === r.n && c > r.c)) r = { n, c, next: b };
    }
    best.set(id, r);
    return r;
  };
  let start = ids[0];
  for (const id of ids) {
    const a = visit(id), b = visit(start);
    if (a.n > b.n || (a.n === b.n && a.c > b.c)) start = id;
  }
  // the reading starts at the entry, unless its path is much the shorter
  // (an entry section with no connector out is a title block, not a start)
  if (input.entry && live.has(input.entry) && visit(input.entry).n >= 0.75 * visit(start).n) start = input.entry;
  const spine: string[] = [];
  for (let id: string | null = start; id; id = best.get(id)!.next) spine.push(id);
  if (spine.length < 3) return null;
  const between = (a: string, b: string): number => (w.get(KEY(a, b)) ?? 0) + (w.get(KEY(b, a)) ?? 0);
  const at = new Map(spine.map((id, i) => [id, i]));
  const rest = ids.filter((id) => !at.has(id));
  const pending: string[] = [];
  for (const s of rest) {
    let j = -1, bw = 0;
    spine.forEach((p, i) => { const v = between(s, p); if (v > bw) { bw = v; j = i; } });
    if (j >= 0) at.set(s, j); else pending.push(s);
  }
  for (const s of pending) {
    let j = 0, bw = 0;
    for (const [o, i] of at) { const v = between(s, o); if (v > bw) { bw = v; j = i; } }
    at.set(s, j);
  }
  const feeds = (s: string, p: string): boolean => (w.get(KEY(s, p)) ?? 0) >= (w.get(KEY(p, s)) ?? 0);
  return spine.map((p, i) => {
    const sats = ids.filter((s) => s !== p && at.get(s) === i && !spine.includes(s));
    return [...sats.filter((s) => feeds(s, p)), p, ...sats.filter((s) => !feeds(s, p))];
  });
}

/** Ranks split into sub-columns where one is longer across than `limit`. */
function wrap(ranks: string[][], sec: Map<string, MacroSection>, input: MacroInput, limit: number, k: number, mode: 'col' | 'row'): string[][] | null {
  const cols: string[][] = [];
  let wrapped = false;
  for (const r of ranks) {
    const len = r.reduce((t, id) => t + sec.get(id)!.h, 0) + (r.length - 1) * input.gapAcross;
    if (k === 1 || r.length < 3 || len <= limit * 1.05) { cols.push(r); continue; }
    const parts = Math.min(k, r.length);
    const sub: string[][] = Array.from({ length: parts }, () => []);
    if (mode === 'row') r.forEach((id, i) => sub[i % parts].push(id));
    else {
      // consecutive runs of about equal length across
      let acc = 0, j = 0;
      const target = len / parts;
      for (const id of r) {
        const h = sec.get(id)!.h;
        if (j < parts - 1 && acc > 0 && acc + h / 2 > target * (j + 1)) j++;
        sub[j].push(id);
        acc += h + input.gapAcross;
      }
    }
    for (const s of sub) if (s.length) cols.push(s);
    wrapped = true;
  }
  return k === 1 || wrapped ? cols : null;
}

/** Columns along the flow, each placed across by isotonic regression on its partners. */
function place(cols: string[][], sec: Map<string, MacroSection>, input: MacroInput): Map<string, MacroBox> {
  const boxes = new Map<string, MacroBox>();
  let x = 0;
  for (const c of cols) {
    const wmax = Math.max(...c.map((id) => sec.get(id)!.w));
    let y = 0;
    for (const id of c) {
      const s = sec.get(id)!;
      boxes.set(id, { id, x, y, w: s.w, h: s.h });
      y += s.h + input.gapAcross;
    }
    x += wmax + input.gapAlong;
  }
  // centre each column on the tallest
  const tall = Math.max(...cols.map((c) => { const l = c[c.length - 1]; const b = boxes.get(l)!; return b.y + b.h; }));
  for (const c of cols) {
    const l = boxes.get(c[c.length - 1])!;
    const d = (tall - (l.y + l.h)) / 2;
    for (const id of c) boxes.get(id)!.y += d;
  }
  const kidAt = new Map<string, { s: string; cy: number }>();
  for (const s of sec.values()) for (const k of s.kids) kidAt.set(k.id, { s: s.id, cy: k.y + k.h / 2 });
  const links = input.links.filter((l) => l.a !== l.b && boxes.has(l.a) && boxes.has(l.b) && kidAt.has(l.from) && kidAt.has(l.to));
  const order = cols.map((_, i) => i);
  for (let sweep = 0; sweep < 6; sweep++) {
    const seq = sweep % 2 ? [...order].reverse() : order;
    for (const i of seq) {
      const c = cols[i];
      const want: number[] = [], wt: number[] = [];
      for (const id of c) {
        const b = boxes.get(id)!;
        let s = 0, n = 0;
        for (const l of links) {
          if (l.a !== id && l.b !== id) continue;
          const mine = l.a === id ? l.from : l.to, other = l.a === id ? l.to : l.from;
          const ob = boxes.get(l.a === id ? l.b : l.a)!;
          s += ob.y + kidAt.get(other)!.cy - kidAt.get(mine)!.cy;
          n++;
        }
        want.push(n ? s / n : b.y);
        wt.push(n ? n : 0.25);
      }
      const ys = isotonic(c.map((id) => boxes.get(id)!.h), want, input.gapAcross, wt);
      c.forEach((id, j) => { boxes.get(id)!.y = ys[j]; });
    }
  }
  snapRows(cols, boxes, input.gapAcross, 2 * input.gapAcross);
  normalise(boxes);
  return boxes;
}

/**
 * One-dimensional compaction along the flow: each section, in flow order, as
 * far back as the sections before it that share its band across the flow
 * allow. A rank is as wide as its widest section, so a narrow section after
 * a wide one in another band would otherwise keep the whole gap (P7).
 */
function compact(boxes: Map<string, MacroBox>, input: MacroInput): void {
  const list = [...boxes.values()].sort((p, q) => p.x - q.x || p.y - q.y);
  const fedBy = new Map<string, Set<string>>();
  for (const l of input.links) if (l.a !== l.b) (fedBy.get(l.b) ?? fedBy.set(l.b, new Set()).get(l.b)!).add(l.a);
  const done: MacroBox[] = [];
  for (const b of list) {
    let x = 0;
    for (const o of done) {
      if (o.y < b.y + b.h + input.gapAcross / 2 && b.y < o.y + o.h + input.gapAcross / 2) x = Math.max(x, o.x + o.w + input.gapAlong);
      // never starting before what feeds it: the flow still reads forwards
      else if (fedBy.get(b.id)?.has(o.id)) x = Math.max(x, o.x);
    }
    if (x < b.x) b.x = x;
    done.push(b);
  }
}

/**
 * Compaction across the flow: pull each section up as far as preceding bands allow
 * so short frames don't float half-way down beside tall ones.
 */
function compactAcross(boxes: Map<string, MacroBox>, input: MacroInput): void {
  const list = [...boxes.values()].sort((p, q) => p.y - q.y || p.x - q.x);
  const fedBy = new Map<string, Set<string>>();
  for (const l of input.links) if (l.a !== l.b) (fedBy.get(l.b) ?? fedBy.set(l.b, new Set()).get(l.b)!).add(l.a);
  const done: MacroBox[] = [];
  for (const b of list) {
    let y = 0;
    for (const o of done) {
      if (o.x < b.x + b.w + input.gapAlong / 2 && b.x < o.x + o.w + input.gapAlong / 2) {
        y = Math.max(y, o.y + o.h + input.gapAcross);
      } else if (fedBy.get(b.id)?.has(o.id)) {
        y = Math.max(y, o.y);
      }
    }
    if (y < b.y) b.y = y;
    done.push(b);
  }
}

/**
 * Frames on shared lines (P7, M7's grid): each section's leading edge across
 * the flow moved onto a line another column already uses, when one is within
 * `tol` and the move keeps its column's order and gaps. Isotonic placement
 * puts every column where its partners are, which leaves as many distinct
 * edges as sections; a reader sees a grid with a few lines.
 */
export function snapRows(cols: string[][], boxes: Map<string, MacroBox>, gap: number, tol: number): void {
  const lines: number[] = [];
  for (const c of cols) {
    for (let j = 0; j < c.length; j++) {
      const b = boxes.get(c[j])!;
      const prev = j > 0 ? boxes.get(c[j - 1])! : null, next = j + 1 < c.length ? boxes.get(c[j + 1])! : null;
      let best: number | null = null;
      for (const y of lines) {
        if (Math.abs(y - b.y) > tol || (best !== null && Math.abs(y - b.y) >= Math.abs(best - b.y))) continue;
        if (prev && y < prev.y + prev.h + gap) continue;
        if (next && y + b.h + gap > next.y) continue;
        best = y;
      }
      if (best !== null) b.y = best;
      else if (!lines.includes(b.y)) lines.push(b.y);
    }
  }
}

function normalise(boxes: Map<string, MacroBox>): void {
  let x0 = Infinity, y0 = Infinity;
  for (const b of boxes.values()) { x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y); }
  for (const b of boxes.values()) { b.x = Math.round(b.x - x0); b.y = Math.round(b.y - y0); }
}

/**
 * The hub laid out again as a line of its shapes, each level with the
 * shapes that feed it, and placed: as its own column after its last feeder
 * (`rank`), after every column (`end`, M29: the sinks of their own a rank
 * puts past it — third parties, observability — then reached without
 * crossing it; `x-microservices-td-3`: 7 → 1 foreign transits), or as a band along the flow under (`below`) or over (`above`,
 * measured and no longer proposed: PROGRESS.md, M20) everything it is fed by.
 */
function withHub(
  placedIn: Map<string, MacroBox>, cols: string[][], hub: string, where: 'rank' | 'end' | 'below' | 'above',
  sec: Map<string, MacroSection>, input: MacroInput, tag: string,
): MacroCandidate | null {
  const boxes = new Map([...placedIn].map(([k, v]) => [k, { ...v }]));
  const h = sec.get(hub)!;
  const kidSec = new Map<string, { s: string; k: MacroKid }>();
  for (const s of sec.values()) for (const k of s.kids) kidSec.set(k.id, { s: s.id, k });
  const feeds = input.links.filter((l) => l.b === hub && l.a !== hub && boxes.has(l.a) && kidSec.has(l.from));
  if (!feeds.length) return null;
  const along = where === 'rank' || where === 'end' ? 'y' : 'x';
  const centreOf = (id: string): number => {
    const { s, k } = kidSec.get(id)!;
    const b = boxes.get(s)!;
    return along === 'y' ? b.y + k.y + k.h / 2 : b.x + k.x + k.w / 2;
  };
  if (where === 'rank' || where === 'end') {
    // its own column, right after the last column that feeds it; later columns move on
    const colOf = new Map<string, number>();
    cols.forEach((c, i) => c.forEach((id) => colOf.set(id, i)));
    const last = Math.max(...feeds.map((l) => colOf.get(l.a)!));
    if (where === 'end') {
      // after every column: sections past its last feeder (sinks of their
      // own, fed by the hub's feeders) no longer reached through the hub
      if (last === cols.length - 1) return null;
      let right = -Infinity;
      for (const b of boxes.values()) right = Math.max(right, b.x + b.w);
      return line(boxes, hub, h, feeds, centreOf, 'y', right + input.gapAlong, null, input, `${tag} hub ${where}`);
    }
    const lastRight = Math.max(...cols[last].map((id) => boxes.get(id)!.x + boxes.get(id)!.w));
    const kidW = Math.max(...h.kids.map((k) => k.w));
    const hubW = Math.max(input.minW, kidW + input.inset.x0 + input.inset.x1);
    for (let i = last + 1; i < cols.length; i++) for (const id of cols[i]) boxes.get(id)!.x += hubW + input.gapAlong;
    const hx = lastRight + input.gapAlong;
    return line(boxes, hub, h, feeds, centreOf, 'y', hx, null, input, `${tag} hub ${where}`);
  }
  // a band under / over its feeders
  let y0 = Infinity, y1 = -Infinity;
  for (const b of boxes.values()) { y0 = Math.min(y0, b.y); y1 = Math.max(y1, b.y + b.h); }
  return line(boxes, hub, h, feeds, centreOf, 'x', null, where === 'below' ? { y: y1 + input.gapAcross, up: false } : { y: y0 - input.gapAcross, up: true }, input, `${tag} hub ${where}`);
}

function line(
  boxes: Map<string, MacroBox>, hub: string, h: MacroSection, feeds: MacroLink[], centreOf: (id: string) => number,
  axis: 'x' | 'y', hx: number | null, band: { y: number; up: boolean } | null, input: MacroInput, name: string,
): MacroCandidate {
  // each of the hub's shapes wants the mean position of the shapes feeding it
  const want = new Map<string, number>();
  for (const k of h.kids) {
    const fs = feeds.filter((l) => l.to === k.id);
    if (fs.length) want.set(k.id, fs.reduce((t, l) => t + centreOf(l.from), 0) / fs.length);
  }
  // unfed shapes keep their place in the old order, between their neighbours
  const old = [...h.kids].sort((p, q) => (axis === 'y' ? p.y - q.y || p.x - q.x : p.x - q.x || p.y - q.y));
  const fedSet = new Set(want.keys());
  const firstFed = old.find((k) => fedSet.has(k.id));
  let lastWant = firstFed ? want.get(firstFed.id)! - 1 : 0;
  for (const k of old) {
    if (fedSet.has(k.id)) lastWant = want.get(k.id)!;
    else want.set(k.id, lastWant + 0.5);
  }
  const ordered = [...h.kids].sort((p, q) => want.get(p.id)! - want.get(q.id)! || old.indexOf(p) - old.indexOf(q));
  const size = (k: MacroKid): number => (axis === 'y' ? k.h : k.w);
  const pos0 = isotonic(ordered.map(size), ordered.map((k) => want.get(k.id)! - size(k) / 2), input.kidGap,
    ordered.map((k) => (fedSet.has(k.id) ? 1 : 0.01)));
  const cross = Math.max(...h.kids.map((k) => (axis === 'y' ? k.w : k.h)));
  const lo = pos0[0], hi = pos0[pos0.length - 1] + size(ordered[ordered.length - 1]);
  const { x0, y0, x1, y1 } = input.inset;
  let fx: number, fy: number, fw: number, fh: number;
  const kids: MacroKid[] = [];
  if (axis === 'y') {
    fw = Math.max(input.minW, cross + x0 + x1);
    fh = Math.max(input.minH, hi - lo + y0 + y1);
    fx = hx!; fy = lo - y0;
    ordered.forEach((k, i) => kids.push({ id: k.id, x: x0 + (cross - k.w) / 2, y: pos0[i] - lo + y0, w: k.w, h: k.h }));
  } else {
    fw = Math.max(input.minW, hi - lo + x0 + x1);
    fh = Math.max(input.minH, cross + y0 + y1);
    fx = lo - x0;
    fy = band!.up ? band!.y - fh : band!.y;
    ordered.forEach((k, i) => kids.push({ id: k.id, x: pos0[i] - lo + x0, y: y0 + (cross - k.h) / 2, w: k.w, h: k.h }));
  }
  boxes.set(hub, { id: hub, x: fx, y: fy, w: fw, h: fh });
  normalise(boxes);
  return { name, boxes, kids: new Map([[hub, kids]]) };
}

function findBidirectionalPairs(input: MacroInput, _w: Map<string, number>, sec: Map<string, MacroSection>): [string, string][] {
  const isSubgraph = (id: string): boolean => {
    const s = sec.get(id)!;
    return s.group ?? (s.kids.length > 1 || s.line || s.kids[0]?.id !== id);
  };
  // Node-level reachability: two subgraphs are only bidirectionally coupled when
  // their shapes actually form a cycle across them or carry an explicit `<-->`.
  const adj = new Map<string, string[]>();
  const push = (a: string, b: string): void => { (adj.get(a) ?? adj.set(a, []).get(a)!).push(b); };
  for (const l of [...input.links, ...(input.innerLinks ?? [])]) {
    push(l.from, l.to);
    if (l.bidirectional) push(l.to, l.from);
  }
  const reaches = (s: string, t: string): boolean => {
    const seen = new Set([s]), q = [s];
    while (q.length) {
      const n = q.pop()!;
      if (n === t) return true;
      for (const m of adj.get(n) ?? []) if (!seen.has(m)) { seen.add(m); q.push(m); }
    }
    return false;
  };
  const pairs = new Map<string, [string, string]>();
  for (const l of input.links) {
    if (l.a === l.b || !isSubgraph(l.a) || !isSubgraph(l.b)) continue;
    if (!l.bidirectional && !reaches(l.to, l.from)) continue;
    const [p, q] = l.a < l.b ? [l.a, l.b] : [l.b, l.a];
    pairs.set(KEY(p, q), [p, q]);
  }
  return [...pairs.values()];
}

function compoundGridColumns(
  input: MacroInput,
  hub: string | null,
  w: Map<string, number>,
  bidiPairs: [string, string][],
): string[][][] {
  const ids = input.order.filter((id) => id !== hub);
  if (ids.length < 2 || !bidiPairs.length) return [];
  const rankIdx = new Map(ids.map((id, i) => [id, i]));
  const parent = new Map(ids.map((id) => [id, id]));
  const find = (x: string): string => { while (parent.get(x) !== x) x = parent.get(x)!; return x; };
  const union = (a: string, b: string): void => {
    const ra = find(a), rb = find(b);
    if (ra === rb) return;
    if (rankIdx.get(ra)! < rankIdx.get(rb)!) parent.set(rb, ra);
    else parent.set(ra, rb);
  };
  for (const [a, b] of bidiPairs) if (parent.has(a) && parent.has(b)) union(a, b);
  const compMap = new Map<string, string[]>();
  for (const id of ids) {
    const r = find(id);
    (compMap.get(r) ?? compMap.set(r, []).get(r)!).push(id);
  }
  if (input.entry && compMap.has(find(input.entry))) {
    const er = find(input.entry);
    const members = compMap.get(er)!;
    if (members.length >= 3) {
      let outW = 0, inW = 0;
      for (const m of members) {
        if (m === input.entry) continue;
        outW += w.get(KEY(input.entry, m)) ?? 0;
        inW += w.get(KEY(m, input.entry)) ?? 0;
      }
      if (outW >= inW) {
        compMap.set(er, members.filter((m) => m !== input.entry));
        compMap.set(`\u0003${input.entry}`, [input.entry]);
      }
    }
  }
  const clusters: string[][] = [];
  for (const list of compMap.values()) {
    for (let i = 0; i < list.length; i += 3) clusters.push(list.slice(i, i + 3));
  }
  const cidOf = new Map<string, string>();
  const cMembers = new Map<string, string[]>();
  const clusterIds: string[] = [];
  clusters.forEach((ms, idx) => {
    const cid = `C${idx}:${ms[0]}`;
    clusterIds.push(cid);
    cMembers.set(cid, ms);
    for (const m of ms) cidOf.set(m, cid);
  });
  const wc = new Map<string, number>();
  for (const [k, v] of w) {
    const [a, b] = k.split('\u0000');
    const ca = cidOf.get(a), cb = cidOf.get(b);
    if (!ca || !cb || ca === cb) continue;
    wc.set(KEY(ca, cb), (wc.get(KEY(ca, cb)) ?? 0) + v);
  }
  const entryC = input.entry ? cidOf.get(input.entry) : undefined;
  const backC = feedbackArcs(clusterIds, wc, entryC);
  const fwC = new Map<string, number>();
  for (const [k, v] of wc) {
    const [a, b] = k.split('\u0000');
    const key = backC.has(k) ? KEY(b, a) : k;
    fwC.set(key, (fwC.get(key) ?? 0) + v);
  }
  const layouts: string[][][] = [];
  const seenCols = new Set<string>();
  const pushCols = (cols: string[][]): void => {
    const clean = cols.filter((c) => c.length);
    const sig = JSON.stringify(clean);
    if (!seenCols.has(sig)) { seenCols.add(sig); layouts.push(clean); }
  };
  for (const rMap of [rankAll(clusterIds, fwC), rankFromEntry(clusterIds, wc, null, entryC)]) {
    const R = Math.max(0, ...rMap.values()) + 1;
    const baseCols: string[][] = Array.from({ length: R }, () => []);
    for (const cid of clusterIds) {
      const ms = [...cMembers.get(cid)!].sort((a, b) => (input.across.get(a) ?? 0) - (input.across.get(b) ?? 0));
      baseCols[rMap.get(cid)!].push(...ms);
    }
    pushCols(baseCols);
    for (let c = 0; c < baseCols.length; c++) {
      if (baseCols[c].length === 2) {
        pushCols(baseCols.map((col, idx) => (idx === c ? [col[1], col[0]] : [...col])));
      }
    }
  }
  return layouts;
}

function placeGridAligned(cols: string[][], sec: Map<string, MacroSection>, input: MacroInput): Map<string, MacroBox> {
  const boxes = new Map<string, MacroBox>();
  const colW = cols.map((c) => Math.max(...c.map((id) => sec.get(id)!.w)));
  const maxRows = Math.max(...cols.map((c) => c.length));
  const rowH = new Array<number>(maxRows).fill(0);
  for (const c of cols) c.forEach((id, r) => { rowH[r] = Math.max(rowH[r], sec.get(id)!.h); });
  const rowY: number[] = [];
  let accY = 0;
  for (let r = 0; r < maxRows; r++) { rowY.push(accY); accY += rowH[r] + input.gapAcross; }
  let accX = 0;
  cols.forEach((c, ci) => {
    c.forEach((id, r) => {
      const s = sec.get(id)!;
      boxes.set(id, { id, x: accX, y: rowY[r], w: s.w, h: s.h });
    });
    accX += colW[ci] + input.gapAlong;
  });
  normalise(boxes);
  return boxes;
}

function compactAndPullSectionKids(
  boxes: Map<string, MacroBox>,
  sec: Map<string, MacroSection>,
  input: MacroInput,
): { kids: Map<string, MacroKid[]>; secUpdated: Map<string, MacroSection> } {
  const V: 'x' | 'y' = input.verticalAxis ?? 'y';
  const H: 'x' | 'y' = V === 'y' ? 'x' : 'y';
  const sV = V === 'y' ? 'h' : 'w';
  const sH = H === 'x' ? 'w' : 'h';
  const vIn0 = V === 'y' ? input.inset.y0 : input.inset.x0;
  const vIn1 = V === 'y' ? input.inset.y1 : input.inset.x1;
  const hIn0 = H === 'x' ? input.inset.x0 : input.inset.y0;
  const hIn1 = H === 'x' ? input.inset.x1 : input.inset.y1;
  const minVSize = V === 'y' ? input.minH : input.minW;
  const minHSize = H === 'x' ? input.minW : input.minH;

  const kidAbs = new Map<string, { cx: number; cy: number }>();
  for (const s of sec.values()) {
    const b = boxes.get(s.id);
    if (!b) continue;
    for (const k of s.kids) kidAbs.set(k.id, { cx: b.x + k.x + k.w / 2, cy: b.y + k.y + k.h / 2 });
  }
  const outKids = new Map<string, MacroKid[]>();
  const outSec = new Map<string, MacroSection>();
  for (const [id, s] of sec) outSec.set(id, { ...s, kids: s.kids.map((k) => ({ ...k })) });

  for (const s of outSec.values()) {
    const sb = boxes.get(s.id);
    if (!sb || !s.flat || s.kids.length < 2) continue;
    const kids = s.kids;
    const kMap = new Map(kids.map((k) => [k.id, k]));
    const innerRaw = (input.innerLinks ?? []).filter((e) => e.sec === s.id && e.from !== e.to && kMap.has(e.from) && kMap.has(e.to));
    const iw = new Map<string, number>();
    for (const e of innerRaw) {
      iw.set(KEY(e.from, e.to), (iw.get(KEY(e.from, e.to)) ?? 0) + 1);
      if (e.bidirectional) iw.set(KEY(e.to, e.from), (iw.get(KEY(e.to, e.from)) ?? 0) + 1);
    }
    const iBack = feedbackArcs(kids.map((k) => k.id), iw);
    const innerFwd = innerRaw.filter((e) => !iBack.has(KEY(e.from, e.to)));
    const adjIn = new Map<string, string[]>(kids.map((k) => [k.id, []]));
    const predIn = new Map<string, string[]>(kids.map((k) => [k.id, []]));
    for (const e of innerFwd) { adjIn.get(e.from)!.push(e.to); predIn.get(e.to)!.push(e.from); }

    const couplings = new Map<string, Array<{ face: '-V' | '+V' | '-H' | '+H'; targetV: number }>>(kids.map((k) => [k.id, []]));
    for (const l of input.links) {
      if (l.a === l.b || (l.a !== s.id && l.b !== s.id)) continue;
      const mine = l.a === s.id ? l.from : l.to;
      const otherId = l.a === s.id ? l.to : l.from;
      const ob = boxes.get(l.a === s.id ? l.b : l.a);
      if (!ob || !kMap.has(mine)) continue;
      const dV = (ob[V] + ob[sV] / 2) - (sb[V] + sb[sV] / 2);
      const dH = (ob[H] + ob[sH] / 2) - (sb[H] + sb[sH] / 2);
      const face: '-V' | '+V' | '-H' | '+H' = Math.abs(dV) >= Math.abs(dH) ? (dV > 0 ? '+V' : '-V') : (dH > 0 ? '+H' : '-H');
      const partner = kidAbs.get(otherId);
      const py = partner ? (V === 'y' ? partner.cy - sb.y : partner.cx - sb.x) : ob[V] + ob[sV] / 2 - sb[V];
      couplings.get(mine)!.push({ face, targetV: py });
    }

    const sorted = [...kids].sort((a, b) => (a[H] + a[sH] / 2) - (b[H] + b[sH] / 2) || a[V] - b[V] || (a.id < b.id ? -1 : 1));
    const colsV: MacroKid[][] = [];
    for (const k of sorted) {
      const col = colsV[colsV.length - 1];
      const ref = col?.[0];
      if (ref && Math.abs((k[H] + k[sH] / 2) - (ref[H] + ref[sH] / 2)) <= Math.max(ref[sH], k[sH]) * 0.5) {
        col.push(k);
        continue;
      }
      colsV.push([k]);
    }

    const vGap = input.kidGap;
    const colSpans = colsV.map((col) => col.reduce((t, k) => t + k[sV], 0) + vGap * Math.max(0, col.length - 1));
    const newFrameV = Math.max(minVSize, Math.round(vIn0 + Math.max(0, ...colSpans) + vIn1));
    const vLo = vIn0, vHi = newFrameV - vIn1;

    for (let ci = 0; ci < colsV.length; ci++) {
      const col = colsV[ci].sort((a, b) => a[V] - b[V] || (a.id < b.id ? -1 : 1));
      const sizes = col.map((k) => k[sV]);
      const off = [0];
      for (let i = 1; i < col.length; i++) off.push(off[i - 1] + sizes[i - 1] + vGap);
      let wSum = 0, vSum = 0;
      col.forEach((k, i) => {
        let sum = 0, wt = 0;
        for (const c of couplings.get(k.id)!) {
          if (c.face === '-V') { sum += 3 * (vLo + k[sV] / 2); wt += 3; }
          else if (c.face === '+V') { sum += 3 * (vHi - k[sV] / 2); wt += 3; }
          else { sum += 1.5 * Math.max(vLo + k[sV] / 2, Math.min(vHi - k[sV] / 2, c.targetV)); wt += 1.5; }
        }
        for (const p of predIn.get(k.id)!) { const pk = kMap.get(p)!; sum += 2 * (pk[V] + pk[sV] / 2); wt += 2; }
        for (const q of adjIn.get(k.id)!) { const qk = kMap.get(q)!; sum += 2 * (qk[V] + qk[sV] / 2); wt += 2; }
        const want = wt > 0 ? Math.max(vLo, Math.min(vHi - k[sV], sum / wt - k[sV] / 2)) : k[V];
        const w0 = Math.max(0.25, wt);
        wSum += w0;
        vSum += w0 * (want - off[i]);
      });
      const y0 = Math.round(Math.max(vLo, Math.min(vHi - colSpans[ci], wSum > 0 ? vSum / wSum : vLo)));
      col.forEach((k, i) => { k[V] = Math.round(y0 + off[i]); });
    }

    const minHCur = Math.min(...kids.map((k) => k[H]));
    const maxHCur = Math.max(...kids.map((k) => k[H] + k[sH]));
    const newFrameH = Math.max(minHSize, Math.round(hIn0 + (maxHCur - minHCur) + hIn1));
    for (const k of kids) k[H] = Math.round(k[H] - minHCur + hIn0);
    s[sV] = newFrameV;
    s[sH] = newFrameH;
    sb[sV] = newFrameV;
    sb[sH] = newFrameH;
    outKids.set(s.id, kids);
  }
  return { kids: outKids, secUpdated: outSec };
}

function compoundGridCandidates(input: MacroInput, sec: Map<string, MacroSection>, hub: string | null): MacroCandidate[] {
  const w = sectionWeights(input);
  const bidiPairs = findBidirectionalPairs(input, w, sec);
  if (!bidiPairs.length) return [];
  const colPlans = compoundGridColumns(input, hub, w, bidiPairs);
  const out: MacroCandidate[] = [];
  for (let i = 0; i < colPlans.length; i++) {
    const cols = colPlans[i];
    const baseBoxes = placeGridAligned(cols, sec, input);
    out.push({ name: `compound-grid-${i}`, boxes: baseBoxes, kids: new Map(), compoundGrid: true });
    const { kids, secUpdated } = compactAndPullSectionKids(baseBoxes, sec, input);
    if (kids.size) {
      const reBoxes = placeGridAligned(cols, secUpdated, input);
      compactAcross(reBoxes, input);
      compact(reBoxes, input);
      normalise(reBoxes);
      out.push({ name: `compound-grid-tight-${i}`, boxes: reBoxes, kids, compoundGrid: true });
    }
  }
  return out;
}
