/**
 * Balanced coordinate assignment for a layered drawing (M21).
 *
 * Source: U. Brandes and B. Köpf, "Fast and simple horizontal coordinate
 * assignment", Graph Drawing 2001 (LNCS 2265), with the correction in
 * U. Brandes, J. Walter and J. Zink, "Erratum: Fast and simple horizontal
 * coordinate assignment" (2020). Our own implementation from the papers.
 *
 * Given the layers in their final order (dummy cells for long edges
 * included), it returns the centre of every cell along its layer:
 *
 *   1. type-1 conflicts — a segment between two real cells, or a real and a
 *      dummy, that crosses an *inner* segment (dummy to dummy) is marked, so
 *      long edges win the alignment and run straight;
 *   2. four alignments, top-down / bottom-up × leftmost / rightmost: every
 *      cell is put in one vertical *block* with the median of its neighbours
 *      in the previous layer, when that keeps blocks from crossing;
 *   3. horizontal compaction — each block placed as close as the cells left
 *      of it allow, blocks grouped into *classes* compacted together, then
 *      the classes shifted apart. The original paper computed the class
 *      shifts inside the recursive placement, which the erratum shows can
 *      leave two cells of different classes closer than the separation. Here
 *      the shifts are a separate longest-path pass over the class graph, so
 *      every separation holds by construction (the erratum's requirement);
 *   4. balancing — the four drawings aligned to the narrowest (leftmost ones
 *      by their left edge, rightmost by their right edge) and each cell put
 *      at the average of its two median candidates.
 *
 * Separation is per pair, `(along(u) + along(v)) / 2 + gap`, because our
 * cells are boxes of different sizes, not points; a pair may ask for more
 * (`BKOptions.pairGap`: a flat edge's run, room for its label).
 *
 * Fixed vertical alignments (M22, `BKOptions.forced`): a pair of cells in
 * consecutive layers that must share one vertical — a decision and the child
 * its south branch leads to. Brandes & Köpf's alignment honours one by
 * construction once every competing segment is out of the way: each forced
 * cell's only alignment candidate is its partner, and every other segment at
 * either end, or crossing the pair, is marked like a type-1 conflict. In all
 * four drawings the pair is then one block, so the balanced average keeps
 * them on one line too.
 */

export interface BKCell { id: string; along: number; real: boolean }

export type BKBalance = 'median' | 'narrowest';

export interface BKOptions {
  /** pairs `[upper, lower]` in consecutive layers that must share a vertical; they may not cross or share a cell */
  forced?: [string, string][];
  /** extra separation between two neighbouring cells, keyed `pairKey(a, b)` either way round */
  pairGap?: Map<string, number>;
}

/** Key of a pair of cells for `BKOptions.pairGap`. */
export const pairKey = (a: string, b: string): string => `${a}\u0000${b}`;

const PAIR = (a: string, b: string): string => `${a}\u0000${b}`;

/**
 * Segments that cross an inner segment (both ends dummies) — the type-1
 * conflicts of Brandes & Köpf, Alg. 1. `between[r]` holds links from layer
 * `r` to layer `r + 1`. Returned as `upper\0lower` keys.
 */
export function markType1Conflicts(layers: BKCell[][], between: [string, string][][]): Set<string> {
  const marked = new Set<string>();
  const dummy = new Set<string>();
  for (const l of layers) for (const c of l) if (!c.real) dummy.add(c.id);
  for (let r = 0; r + 1 < layers.length; r++) {
    const upper = layers[r];
    const lower = layers[r + 1];
    if (!upper.length || !lower.length) continue;
    const posU = new Map(upper.map((c, i) => [c.id, i]));
    const ups = new Map<string, string[]>();
    for (const [a, b] of between[r] ?? []) {
      if (!posU.has(a)) continue;
      const list = ups.get(b);
      if (list) list.push(a); else ups.set(b, [a]);
    }
    const innerUpper = (v: string): string | undefined =>
      dummy.has(v) ? (ups.get(v) ?? []).find((u) => dummy.has(u)) : undefined;
    let k0 = 0;
    let l = 0;
    for (let l1 = 0; l1 < lower.length; l1++) {
      const inner = innerUpper(lower[l1].id);
      if (l1 !== lower.length - 1 && inner === undefined) continue;
      const k1 = inner !== undefined ? posU.get(inner)! : upper.length - 1;
      for (; l <= l1; l++) {
        const v = lower[l].id;
        for (const u of ups.get(v) ?? []) {
          if (dummy.has(u) && dummy.has(v)) continue;     // inner against inner is type 2
          const k = posU.get(u)!;
          if (k < k0 || k > k1) marked.add(PAIR(u, v));
        }
      }
      k0 = k1;
    }
  }
  return marked;
}

interface Oriented { x: Map<string, number>; lo: number; hi: number }

/**
 * One of the four drawings. `down` aligns each cell with its upper
 * neighbours (layers top to bottom), `up` with its lower ones; `left` packs
 * toward the start of each layer, `right` toward its end (done by mirroring
 * the layers and negating the result).
 */
function oneDrawing(
  layers: BKCell[][],
  preds: Map<string, string[]>,
  succs: Map<string, string[]>,
  marked: Set<string>,
  gap: number,
  vert: 'down' | 'up',
  horiz: 'left' | 'right',
  forcedUp: Map<string, string> = new Map(),
  forcedDown: Map<string, string> = new Map(),
  pairGap?: Map<string, number>,
): Oriented | null {
  const L0 = vert === 'down' ? layers : [...layers].reverse();
  const L = horiz === 'left' ? L0 : L0.map((l) => [...l].reverse());
  const pos = new Map<string, number>();
  const layerOf = new Map<string, number>();
  const size = new Map<string, number>();
  L.forEach((layer, i) => layer.forEach((c, k) => { pos.set(c.id, k); layerOf.set(c.id, i); size.set(c.id, c.along); }));
  const isMarked = (u: string, v: string): boolean => marked.has(PAIR(u, v)) || marked.has(PAIR(v, u));
  const before = vert === 'down' ? preds : succs;
  const forcedBefore = vert === 'down' ? forcedUp : forcedDown;

  // vertical alignment (Alg. 2)
  const root = new Map<string, string>();
  const align = new Map<string, string>();
  for (const layer of L) for (const c of layer) { root.set(c.id, c.id); align.set(c.id, c.id); }
  for (let i = 1; i < L.length; i++) {
    let r = -1;
    for (const c of L[i]) {
      const v = c.id;
      const f = forcedBefore.get(v);
      const ns = f !== undefined && pos.has(f) ? [f]
        : (before.get(v) ?? []).filter((u) => pos.has(u)).sort((a, b) => pos.get(a)! - pos.get(b)!);
      const d = ns.length;
      if (!d) continue;
      const ms = [Math.floor((d - 1) / 2), Math.ceil((d - 1) / 2)];
      for (const m of ms[0] === ms[1] ? [ms[0]] : ms) {
        if (align.get(v) !== v) break;
        const u = ns[m];
        const pu = pos.get(u)!;
        if (!isMarked(u, v) && r < pu) {
          align.set(u, v);
          root.set(v, root.get(u)!);
          align.set(v, root.get(v)!);
          r = pu;
        }
      }
    }
  }

  // horizontal compaction (Alg. 3): blocks within a class
  const delta = (a: string, b: string): number => (size.get(a)! + size.get(b)!) / 2 + gap
    + (pairGap?.get(pairKey(a, b)) ?? pairGap?.get(pairKey(b, a)) ?? 0);
  const sink = new Map<string, string>();
  for (const [k] of root) sink.set(k, k);
  const x = new Map<string, number>();
  const placeBlock = (v: string): void => {
    if (x.has(v)) return;
    x.set(v, 0);
    let w = v;
    let guard = 0;
    do {
      const p = pos.get(w)!;
      if (p > 0) {
        const left = L[layerOf.get(w)!][p - 1].id;
        const u = root.get(left)!;
        placeBlock(u);
        if (sink.get(v) === v) sink.set(v, sink.get(u)!);
        if (sink.get(v) === sink.get(u)) x.set(v, Math.max(x.get(v)!, x.get(u)! + delta(left, w)));
      }
      w = align.get(w)!;
      if (++guard > pos.size) return;     // a malformed block; the caller falls back
    } while (w !== v);
  };
  for (const layer of L) for (const c of layer) if (root.get(c.id) === c.id) placeBlock(c.id);

  // class shifts: a longest-path pass over the classes, so every pair of
  // neighbouring cells in different classes keeps its separation (erratum)
  const need = new Map<string, Map<string, number>>();   // from class -> to class -> min shift difference
  const indeg = new Map<string, number>();
  const classes = new Set<string>();
  for (const [v, r] of root) if (v === r) classes.add(sink.get(v)!);
  for (const c of classes) indeg.set(c, 0);
  for (const layer of L) {
    for (let k = 1; k < layer.length; k++) {
      const a = layer[k - 1].id;
      const b = layer[k].id;
      const ra = root.get(a)!;
      const rb = root.get(b)!;
      const ca = sink.get(ra)!;
      const cb = sink.get(rb)!;
      if (ca === cb) continue;
      const want = x.get(ra)! + delta(a, b) - x.get(rb)!;
      let m = need.get(ca);
      if (!m) { m = new Map(); need.set(ca, m); }
      const had = m.get(cb);
      if (had === undefined) indeg.set(cb, indeg.get(cb)! + 1);
      if (had === undefined || want > had) m.set(cb, want);
    }
  }
  const shift = new Map<string, number>([...classes].map((c) => [c, 0]));
  const queue = [...classes].filter((c) => indeg.get(c) === 0);
  let seen = 0;
  while (queue.length) {
    const c = queue.shift()!;
    seen++;
    for (const [d, w] of need.get(c) ?? []) {
      shift.set(d, Math.max(shift.get(d)!, shift.get(c)! + w));
      indeg.set(d, indeg.get(d)! - 1);
      if (indeg.get(d) === 0) queue.push(d);
    }
  }
  if (seen !== classes.size) return null;   // a cycle among classes: not a drawing we trust

  const out = new Map<string, number>();
  let lo = Infinity;
  let hi = -Infinity;
  for (const layer of L) {
    for (const c of layer) {
      const r = root.get(c.id)!;
      const v0 = x.get(r)! + shift.get(sink.get(r)!)!;
      const v = horiz === 'left' ? v0 : -v0;
      out.set(c.id, v);
      lo = Math.min(lo, v - c.along / 2);
      hi = Math.max(hi, v + c.along / 2);
    }
  }
  return { x: out, lo, hi };
}

/**
 * Centres along each layer, by Brandes & Köpf. `null` when a drawing could
 * not be built (the caller keeps its own coordinates).
 */
export function balancedCoordinates(
  layers: BKCell[][],
  between: [string, string][][],
  gap: number,
  balance: BKBalance = 'median',
  opts: BKOptions = {},
): Map<string, number> | null {
  const cells = layers.flat();
  if (!cells.length) return new Map();
  const preds = new Map<string, string[]>();
  const succs = new Map<string, string[]>();
  for (const links of between) {
    for (const [a, b] of links) {
      const s = succs.get(a); if (s) s.push(b); else succs.set(a, [b]);
      const p = preds.get(b); if (p) p.push(a); else preds.set(b, [a]);
    }
  }
  const marked = markType1Conflicts(layers, between);
  const forcedUp = new Map<string, string>();
  const forcedDown = new Map<string, string>();
  if (opts.forced?.length) {
    const layerOf = new Map<string, number>();
    const posOf = new Map<string, number>();
    layers.forEach((l, i) => l.forEach((c, k) => { layerOf.set(c.id, i); posOf.set(c.id, k); }));
    for (const [u, v] of opts.forced) {
      const r = layerOf.get(u);
      if (r === undefined || layerOf.get(v) !== r + 1) continue;
      if (forcedDown.has(u) || forcedUp.has(v)) continue;
      const pu = posOf.get(u)!, pv = posOf.get(v)!;
      // the pair must not cross one already forced
      let crosses = false;
      for (const [a, b] of between[r] ?? []) {
        if (forcedDown.get(a) !== b) continue;
        const pa = posOf.get(a)!, pb = posOf.get(b)!;
        if ((pa - pu) * (pb - pv) < 0) { crosses = true; break; }
      }
      if (crosses) continue;
      forcedDown.set(u, v);
      forcedUp.set(v, u);
    }
    for (const [u, v] of forcedDown) {
      const r = layerOf.get(u)!;
      const pu = posOf.get(u)!, pv = posOf.get(v)!;
      marked.delete(PAIR(u, v));
      for (const [a, b] of between[r] ?? []) {
        if (a === u && b === v) continue;
        const pa = posOf.get(a), pb = posOf.get(b);
        if (pa === undefined || pb === undefined) continue;
        // a segment at either end of the pair, or one crossing it, gives way
        if (a === u || b === v || (pa - pu) * (pb - pv) < 0) {
          if (forcedDown.get(a) !== b) marked.add(PAIR(a, b));
        }
      }
    }
  }
  const drawings: { d: Oriented; horiz: 'left' | 'right' }[] = [];
  for (const vert of ['down', 'up'] as const) {
    for (const horiz of ['left', 'right'] as const) {
      const d = oneDrawing(layers, preds, succs, marked, gap, vert, horiz, forcedUp, forcedDown, opts.pairGap);
      if (!d) return null;
      drawings.push({ d, horiz });
    }
  }
  // align to the narrowest: leftmost drawings by their left edge, rightmost by their right
  let narrow = drawings[0].d;
  for (const { d } of drawings) if (d.hi - d.lo < narrow.hi - narrow.lo) narrow = d;
  const aligned = drawings.map(({ d, horiz }) => {
    const off = horiz === 'left' ? narrow.lo - d.lo : narrow.hi - d.hi;
    return new Map([...d.x].map(([k, v]) => [k, v + off]));
  });
  if (balance === 'narrowest') return aligned[drawings.findIndex(({ d }) => d === narrow)];
  const out = new Map<string, number>();
  for (const c of cells) {
    const vs = aligned.map((m) => m.get(c.id)!).sort((a, b) => a - b);
    out.set(c.id, (vs[1] + vs[2]) / 2);
  }
  return out;
}
