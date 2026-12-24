/**
 * Ordering refinements (A0 Phase 4, experiment B): passes run on an ordering
 * `layered.ts` has already found (median sweeps + transposition), each
 * accepting a change only when the layer crossings drop, so neither can make
 * the count it minimises worse. Installed with `setLayeredStrategy`, never by
 * default.
 *
 * - `siftLayers` — sifting (C. Matuszewski, R. Schönfeld, P. Molitor, "Using
 *   sifting for k-layer straightline crossing minimization", GD 1999): each
 *   cell in turn, most links first, is taken out of its layer and put back
 *   at the position that crosses least against both neighbouring layers.
 * - `exactSmallLayers` — every layer of at most `EXACT_MAX` cells ordered
 *   exactly against both neighbouring layers held fixed (exact layer-wise
 *   crossing minimisation: M. Jünger, P. Mutzel, "2-layer straightline
 *   crossing minimization: performance of exact and heuristic algorithms",
 *   JGAA 1(1), 1997). With both neighbours fixed the crossings are a sum of
 *   pairwise terms, a linear ordering problem, solved by dynamic programming
 *   over subsets (M. Held, R. M. Karp, "A dynamic programming approach to
 *   sequencing problems", J. SIAM 10(1), 1962).
 *
 * Layers are lists of cell ids; `between[r]` the links from layer r to r + 1
 * (parallel links count as many times as they appear, as `bilayerCrossings`
 * counts them). Deterministic: ties keep the current position.
 */

/** The largest layer `exactSmallLayers` solves exactly (2^8 · 8² steps a layer). */
export const EXACT_MAX = 8;

/** A safety cap on refinement rounds; each round must lower the count to continue. */
const ROUNDS = 10;

type Links = [string, string][];

/** Neighbour positions of each cell of layer r, above and below, under the current order. */
function neighbours(layers: string[][], between: Links[], r: number): { above: Map<string, number[]>; below: Map<string, number[]> } {
  const above = new Map<string, number[]>(), below = new Map<string, number[]>();
  if (r > 0) {
    const pos = new Map(layers[r - 1].map((id, i) => [id, i]));
    for (const [a, b] of between[r - 1]) {
      const p = pos.get(a);
      if (p === undefined) continue;
      (above.get(b) ?? above.set(b, []).get(b)!).push(p);
    }
  }
  if (r + 1 < layers.length) {
    const pos = new Map(layers[r + 1].map((id, i) => [id, i]));
    for (const [a, b] of between[r]) {
      const p = pos.get(b);
      if (p === undefined) continue;
      (below.get(a) ?? below.set(a, []).get(a)!).push(p);
    }
  }
  return { above, below };
}

/** c[i][j]: crossings among the links of cells i and j of the layer when i is left of j. */
function pairCosts(layer: string[], nb: { above: Map<string, number[]>; below: Map<string, number[]> }): number[][] {
  const inv = (a: number[] | undefined, b: number[] | undefined): number => {
    if (!a?.length || !b?.length) return 0;
    let n = 0;
    for (const x of a) for (const y of b) if (x > y) n++;
    return n;
  };
  return layer.map((u) => layer.map((v) => (u === v ? 0 : inv(nb.above.get(u), nb.above.get(v)) + inv(nb.below.get(u), nb.below.get(v)))));
}

/** Crossings of one layer's order against its fixed neighbours, from the pairwise costs. */
const layerCost = (c: number[][], perm: number[]): number => {
  let n = 0;
  for (let i = 0; i < perm.length; i++) for (let j = i + 1; j < perm.length; j++) n += c[perm[i]][perm[j]];
  return n;
};

/** Sifting, in rounds until a round lowers nothing. Returns a new ordering. */
export function siftLayers(layers: string[][], between: Links[]): string[][] {
  const ls = layers.map((l) => [...l]);
  const degree = new Map<string, number>();
  for (const links of between) for (const [a, b] of links) { degree.set(a, (degree.get(a) ?? 0) + 1); degree.set(b, (degree.get(b) ?? 0) + 1); }
  // most links first, then layer, then position
  const cells: { id: string; r: number; d: number; i: number }[] = [];
  ls.forEach((l, r) => l.forEach((id, i) => cells.push({ id, r, d: degree.get(id) ?? 0, i })));
  cells.sort((a, b) => b.d - a.d || a.r - b.r || a.i - b.i);
  for (let round = 0; round < ROUNDS; round++) {
    let gained = 0;
    for (const cell of cells) {
      const layer = ls[cell.r];
      if (layer.length < 2 || !cell.d) continue;
      const nb = neighbours(ls, between, cell.r);
      const c = pairCosts(layer, nb);
      const v = layer.indexOf(cell.id);
      const others = layer.map((_, i) => i).filter((i) => i !== v);
      // cost with v at slot p (before others[p]): Σ_{q<p} c[o_q][v] + Σ_{q≥p} c[v][o_q]
      // (v's own slot is v: the others before it are exactly the cells 0 … v − 1)
      let cost = others.reduce((s, o) => s + c[v][o], 0);
      let best = cost, bestAt = 0;
      let nowCost = v === 0 ? cost : Infinity;
      for (let p = 1; p <= others.length; p++) {
        const o = others[p - 1];
        cost += c[o][v] - c[v][o];
        if (p === v) nowCost = cost;
        if (cost < best) { best = cost; bestAt = p; }
      }
      if (best >= nowCost) continue;
      gained += nowCost - best;
      const order = others.map((o) => layer[o]);
      order.splice(bestAt, 0, cell.id);
      ls[cell.r] = order;
    }
    if (!gained) break;
  }
  return ls;
}

/** The least-crossing order of one layer's cells, by DP over subsets; null when the current one is already least. */
function exactLayer(c: number[][], current: number[]): number[] | null {
  const n = c.length;
  const full = (1 << n) - 1;
  const f = new Float64Array(1 << n).fill(Infinity);
  const last = new Int8Array(1 << n).fill(-1);
  f[0] = 0;
  // f[S] = least cost of placing S first (in some order); adding v after S costs Σ_{u∈S} c[u][v]
  for (let S = 0; S < full; S++) {
    if (f[S] === Infinity) continue;
    for (let v = 0; v < n; v++) {
      if (S & (1 << v)) continue;
      let add = 0;
      for (let u = 0; u < n; u++) if (S & (1 << u)) add += c[u][v];
      const T = S | (1 << v);
      if (f[S] + add < f[T]) { f[T] = f[S] + add; last[T] = v; }
    }
  }
  if (f[full] >= layerCost(c, current)) return null;
  const perm: number[] = [];
  for (let S = full; S; S &= ~(1 << last[S])) perm.unshift(last[S]);
  return perm;
}

/** Each layer of at most `max` cells ordered exactly against fixed neighbours, sweeping down then up until nothing improves. */
export function exactSmallLayers(layers: string[][], between: Links[], max = EXACT_MAX): string[][] {
  const ls = layers.map((l) => [...l]);
  for (let round = 0; round < ROUNDS; round++) {
    let gained = false;
    const seq = round % 2 === 0 ? ls.map((_, r) => r) : ls.map((_, r) => ls.length - 1 - r);
    for (const r of seq) {
      const layer = ls[r];
      if (layer.length < 2 || layer.length > max) continue;
      const c = pairCosts(layer, neighbours(ls, between, r));
      const perm = exactLayer(c, layer.map((_, i) => i));
      if (!perm) continue;
      ls[r] = perm.map((i) => layer[i]);
      gained = true;
    }
    if (!gained && round > 0) break;
  }
  return ls;
}

/**
 * The least layer crossings any ordering of these ranks reaches, exactly, or
 * null when the search is too large. The total is a sum over consecutive
 * layer pairs, so a dynamic program over the layers whose state is one
 * layer's permutation is exact (Viterbi over the chain of layers); it is
 * bounded by `limit` permutation pairs. A measuring tool, never in the
 * layout path.
 */
export function crossingFloor(layers: string[][], between: Links[], limit = 2e8): number | null {
  const perms = (n: number): number[][] => {
    const out: number[][] = [];
    const a = [...Array(n).keys()];
    const rec = (k: number): void => {
      if (k === n) { out.push([...a]); return; }
      for (let i = k; i < n; i++) { [a[k], a[i]] = [a[i], a[k]]; rec(k + 1); [a[k], a[i]] = [a[i], a[k]]; }
    };
    rec(0);
    return out;
  };
  const fact = (n: number): number => (n <= 1 ? 1 : n * fact(n - 1));
  let work = 0;
  for (let r = 0; r + 1 < layers.length; r++) work += fact(layers[r].length) * fact(layers[r + 1].length);
  if (work > limit) return null;
  let prev = perms(layers[0].length).map((p) => ({ p, cost: 0 }));
  for (let r = 0; r + 1 < layers.length; r++) {
    const up = layers[r], down = layers[r + 1];
    const ui = new Map(up.map((id, i) => [id, i])), di = new Map(down.map((id, i) => [id, i]));
    const links = between[r].filter(([a, b]) => ui.has(a) && di.has(b)).map(([a, b]) => [ui.get(a)!, di.get(b)!]);
    const next = perms(down.length).map((p) => ({ p, cost: Infinity }));
    for (const a of prev) {
      const pa = new Int32Array(up.length);
      a.p.forEach((cell, pos) => { pa[cell] = pos; });
      for (const b of next) {
        const pb = new Int32Array(down.length);
        b.p.forEach((cell, pos) => { pb[cell] = pos; });
        let x = 0;
        for (let i = 0; i < links.length; i++) {
          const u1 = pa[links[i][0]], d1 = pb[links[i][1]];
          for (let j = i + 1; j < links.length; j++) {
            const u2 = pa[links[j][0]], d2 = pb[links[j][1]];
            if ((u1 - u2) * (d1 - d2) < 0) x++;
          }
        }
        if (a.cost + x < b.cost) b.cost = a.cost + x;
      }
    }
    prev = next;
  }
  return Math.min(...prev.map((s) => s.cost));
}
