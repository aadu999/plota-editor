/**
 * A rival arrangement for charts of nested frames (a cloud region holding a VPC holding subnets).
 *
 * The layered construction ranks each frame's inside on its own and then ranks the frames, so a
 * shape two frames deep is placed without knowing where its partners outside the frame will be.
 * On a flat chart that costs little; on an AWS architecture of seventeen services it gave a column
 * three pages tall whose connectors ran the whole height and back. Here the whole nest is arranged
 * at once: every frame is lines of items (shapes and smaller frames) side by side, and a seeded
 * search moves items between lines, swaps them and turns frames, judged on where every shape ends
 * up on the page: connector length, straight-line crossings, connectors over shapes and through
 * frames that are not theirs, reading direction, page proportions and paper.
 *
 * The judgement in here is a proxy, on unrouted boxes. It proposes; it never decides: the caller
 * draws each proposal, routes it and ships it only when the review prefers it (P9).
 *
 * Deterministic: the search is seeded, counts its steps and never reads the clock, and items and
 * links are taken in id order, so neither the machine nor the order of the source changes the result.
 */

export interface NestLeaf { id: string; parent: string | null; w: number; h: number }
export interface NestFrame { id: string; parent: string | null; title: string }
export interface NestLink { from: string; to: string; label?: string }
export interface NestBox { id: string; x: number; y: number; w: number; h: number }

/** Air inside a frame, and the band its title sits in (the flowchart builder's own frame insets). */
const PAD = 26;
const HEAD = 54;
/** Between items of one line, and between lines, where the connectors run. */
const ITEM_GAP = 56;
const LINE_GAP = 84;
/** Page proportions no reader minds (width / height). */
const ASPECT: readonly [number, number] = [0.95, 1.9];

/**
 * The proxy's weights (ours, by measurement on the one-call corpus): a crossing is worth about
 * three shapes of extra connector, as in the review (4 points, P4 before P6).
 */
const W = { length: 1 / 280, bend: 0.15, cross: 3.4, over: 2.4, foreign: 1.9, back: 0.8, aspect: 16, paper: 0.35 } as const;

const STEPS_PER_ITEM = 90;
const MAX_STEPS = 1600;
/** Neighbours drawn for each step of the caller's own climb. */
const NEAR_DRAWS = 160;

type Item = number;
interface Lines { across: boolean; lines: Item[][] }

/** mulberry32, as `algorithms/force.ts`. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const byId = <T extends { id: string }>(a: T, b: T): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Is the chart one this arranges: frames in frames, or several of them, with enough shapes to tangle? */
export function isNested(leaves: readonly NestLeaf[], frames: readonly NestFrame[], links: readonly NestLink[]): boolean {
  if (leaves.length < 8 || leaves.length > 60 || frames.length < 2 || links.length < 6 || links.length > 90) return false;
  return true;
}

export interface NestProposal { boxes: Map<string, NestBox>; state: Lines[] }
export interface NestSearch {
  /** the runs' arrangements, best first by the proxy */
  proposals: NestProposal[];
  /** up to `count` arrangements one or two moves from this one, the proxy's best of a seeded draw */
  near: (from: NestProposal, count: number, seed: number) => NestProposal[];
  /** the same arrangement with its foot at the head: the same neighbours, crossings and lengths */
  flipped: (from: NestProposal) => NestProposal;
}
const NOTHING: NestSearch = { proposals: [], near: () => [], flipped: (p) => p };

/**
 * The search over a chart's arrangements, each a box per shape and frame: many short seeded runs
 * rather than a few long ones, because the proxy only half predicts the review (r = 0.5 over 417
 * routed proposals) — the caller's review of many different proposals finds what a deeper proxy
 * search does not. `dir` is the reading direction (`LR`, `TD`, …).
 */
export function nestedSearch(
  leavesIn: readonly NestLeaf[], framesIn: readonly NestFrame[], linksIn: readonly NestLink[], dir: string, runs = 20,
): NestSearch {
  const frames = [...framesIn].sort(byId);
  const leaves = [...leavesIn].sort(byId);
  const nF = frames.length, n = nF + leaves.length;
  const root = n;
  const idx = new Map<string, number>();
  frames.forEach((f, i) => idx.set(f.id, i));
  leaves.forEach((l, i) => idx.set(l.id, nF + i));
  const parent = new Int32Array(n + 1).fill(root);
  frames.forEach((f, i) => { parent[i] = f.parent !== null && idx.has(f.parent) ? idx.get(f.parent)! : root; });
  leaves.forEach((l, i) => { parent[nF + i] = l.parent !== null && idx.has(l.parent) ? idx.get(l.parent)! : root; });
  const kids: number[][] = Array.from({ length: n + 1 }, () => []);
  for (let i = 0; i < n; i++) kids[parent[i]].push(i);
  // deepest first, for the sizes
  const depth = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) { let d = 1, p = parent[i]; while (p !== root && d <= n) { d++; p = parent[p]; } if (d > n) return NOTHING; depth[i] = d; }
  const holders = [...frames.keys(), root].filter((i) => kids[i].length).sort((a, b) => depth[b] - depth[a] || a - b);
  const topDown = [...holders].reverse();
  const w = new Float64Array(n + 1), h = new Float64Array(n + 1), x = new Float64Array(n + 1), y = new Float64Array(n + 1);
  leaves.forEach((l, i) => { w[nF + i] = l.w; h[nF + i] = l.h; });
  const titleW = frames.map((f) => f.title.length * 8 + 2 * PAD);
  frames.forEach((_f, i) => { if (!kids[i].length) { w[i] = 180; h[i] = 96; } });

  const inside = (i: number, f: number): boolean => { for (let p = i; p !== root; p = parent[p]) if (p === f) return true; return false; };
  const links = linksIn.map((l) => ({ a: idx.get(l.from) ?? -1, b: idx.get(l.to) ?? -1, k: `${l.from} ${l.to} ${l.label ?? ''}` }))
    .filter((l) => l.a >= 0 && l.b >= 0 && l.a !== l.b && !inside(l.a, l.b) && !inside(l.b, l.a))
    .sort((p, q) => (p.k < q.k ? -1 : p.k > q.k ? 1 : 0));
  const E = links.length;
  if (!E) return NOTHING;
  /** frames a link has no business in */
  const foreign = links.map((l) => Int32Array.from(frames.map((_f, i) => i).filter((i) => kids[i].length && !inside(l.a, i) && !inside(l.b, i))));
  const la = Int32Array.from(links, (l) => l.a), lb = Int32Array.from(links, (l) => l.b);
  const across0 = !/^(TD|TB|BT)$/i.test(dir);
  const sign = /^(RL|BT)$/i.test(dir) ? -1 : 1;
  const leafArea = leaves.reduce((s, l) => s + (l.w + ITEM_GAP) * (l.h + ITEM_GAP), 0);

  const state: Lines[] = Array.from({ length: n + 1 }, () => ({ across: across0, lines: [] }));

  // ── where every box is, from the lines
  const place = (): void => {
    for (const f of holders) {
      const s = state[f];
      let along = 0, thick = 0;
      for (const line of s.lines) {
        let len = 0, t = 0;
        for (const i of line) { len += s.across ? h[i] : w[i]; t = Math.max(t, s.across ? w[i] : h[i]); }
        len += ITEM_GAP * (line.length - 1);
        along += t; thick = Math.max(thick, len);
      }
      along += LINE_GAP * (s.lines.length - 1);
      const iw = s.across ? along : thick, ih = s.across ? thick : along;
      if (f === root) { w[f] = iw; h[f] = ih; } else { w[f] = Math.max(iw + 2 * PAD, titleW[f]); h[f] = ih + PAD + HEAD; }
    }
    x[root] = 0; y[root] = 0;
    for (const f of topDown) {
      const s = state[f];
      const px = f === root ? 0 : PAD, py = f === root ? 0 : HEAD;
      const innerW = w[f] - 2 * px, innerH = h[f] - py - (f === root ? 0 : PAD);
      let at = s.across ? x[f] + px : y[f] + py;
      for (const line of s.lines) {
        let len = ITEM_GAP * (line.length - 1), t = 0;
        for (const i of line) { len += s.across ? h[i] : w[i]; t = Math.max(t, s.across ? w[i] : h[i]); }
        let c = s.across ? y[f] + py + (innerH - len) / 2 : x[f] + px + (innerW - len) / 2;
        for (const i of line) {
          if (s.across) { x[i] = at + (t - w[i]) / 2; y[i] = c; c += h[i] + ITEM_GAP; } else { y[i] = at + (t - h[i]) / 2; x[i] = c; c += w[i] + ITEM_GAP; }
        }
        at += t + LINE_GAP;
      }
    }
  };

  // ── the proxy
  const ax = new Float64Array(E), ay = new Float64Array(E), bx = new Float64Array(E), by = new Float64Array(E);
  const hitsBox = (e: number, i: number, m: number): boolean => {
    // Liang–Barsky of the centre line against the box, grown by m
    const x0 = ax[e], y0 = ay[e], dx = bx[e] - x0, dy = by[e] - y0;
    let t0 = 0, t1 = 1;
    const l = x[i] - m, r = x[i] + w[i] + m, t = y[i] - m, b = y[i] + h[i] + m;
    if ((x0 <= l && x0 + dx <= l) || (x0 >= r && x0 + dx >= r) || (y0 <= t && y0 + dy <= t) || (y0 >= b && y0 + dy >= b)) return false;
    if (dx === 0) { if (x0 <= l || x0 >= r) return false; } else {
      const p = (l - x0) / dx, q = (r - x0) / dx;
      t0 = Math.max(t0, Math.min(p, q)); t1 = Math.min(t1, Math.max(p, q));
    }
    if (dy === 0) { if (y0 <= t || y0 >= b) return false; } else {
      const p = (t - y0) / dy, q = (b - y0) / dy;
      t0 = Math.max(t0, Math.min(p, q)); t1 = Math.min(t1, Math.max(p, q));
    }
    return t1 - t0 > 1e-6;
  };
  /** The proxy's cost; past `limit` it stops counting (every term only adds). */
  const cost = (limit = Infinity): number => {
    const asp = w[root] / Math.max(1, h[root]);
    let c = W.paper * (w[root] * h[root]) / leafArea * Math.sqrt(E);
    if (asp < ASPECT[0]) c += W.aspect * Math.log(ASPECT[0] / asp);
    else if (asp > ASPECT[1]) c += W.aspect * Math.log(asp / ASPECT[1]);
    for (let e = 0; e < E; e++) {
      const { a, b } = links[e];
      ax[e] = x[a] + w[a] / 2; ay[e] = y[a] + h[a] / 2; bx[e] = x[b] + w[b] / 2; by[e] = y[b] + h[b] / 2;
      const gx = Math.max(0, x[b] - x[a] - w[a], x[a] - x[b] - w[b]);
      const gy = Math.max(0, y[b] - y[a] - h[a], y[a] - y[b] - h[b]);
      const ox = Math.min(x[a] + w[a], x[b] + w[b]) - Math.max(x[a], x[b]);
      const oy = Math.min(y[a] + h[a], y[b] + h[b]) - Math.max(y[a], y[b]);
      const straight = ox > 20 || oy > 20;
      c += (gx + gy + (straight ? 0 : 40)) * W.length + (straight ? 0 : W.bend);
      const fwd = (across0 ? bx[e] - ax[e] : by[e] - ay[e]) * sign;
      if (fwd < -20) c += W.back;
    }
    for (let e = 0; e < E; e++) {
      if (c > limit) return c;
      const a = la[e], b = lb[e], x0 = ax[e], y0 = ay[e], dx = bx[e] - x0, dy = by[e] - y0;
      const ex0 = Math.min(x0, x0 + dx), ex1 = Math.max(x0, x0 + dx), ey0 = Math.min(y0, y0 + dy), ey1 = Math.max(y0, y0 + dy);
      for (let f = e + 1; f < E; f++) {
        if (Math.max(ax[f], bx[f]) <= ex0 || Math.min(ax[f], bx[f]) >= ex1 || Math.max(ay[f], by[f]) <= ey0 || Math.min(ay[f], by[f]) >= ey1) continue;
        const p = la[f], q = lb[f];
        if (a === p || a === q || b === p || b === q) continue;
        const fx = bx[f] - ax[f], fy = by[f] - ay[f];
        const d1 = fx * (y0 - ay[f]) - fy * (x0 - ax[f]), d2 = fx * (by[e] - ay[f]) - fy * (bx[e] - ax[f]);
        if ((d1 > 0) === (d2 > 0)) continue;
        const d3 = dx * (ay[f] - y0) - dy * (ax[f] - x0), d4 = dx * (by[f] - y0) - dy * (bx[f] - x0);
        if ((d3 > 0) !== (d4 > 0)) c += W.cross;
      }
      for (let i = nF; i < n; i++) {
        if (i === a || i === b || x[i] - 6 >= ex1 || x[i] + w[i] + 6 <= ex0 || y[i] - 6 >= ey1 || y[i] + h[i] + 6 <= ey0) continue;
        if (hitsBox(e, i, 6)) c += W.over;
      }
      const fr = foreign[e];
      for (let k = 0; k < fr.length; k++) if (hitsBox(e, fr[k], 0)) c += W.foreign;
    }
    return c;
  };

  // ── where the search starts: each frame ranked along the flow by the links lifted onto its items
  const lift = (i: number, f: number): number => { let c = i; while (c !== root && parent[c] !== f) c = parent[c]; return c === root ? -1 : c; };
  const start = holders.map((f) => {
    const out = new Map<number, Set<number>>();
    for (const l of links) {
      const a = lift(l.a, f), b = lift(l.b, f);
      if (a < 0 || b < 0 || a === b) continue;
      if (!out.has(a)) out.set(a, new Set());
      out.get(a)!.add(b);
    }
    const rank = new Map<number, number>(kids[f].map((k) => [k, 0]));
    // longest path, bounded: a cycle stops at the item count
    for (let pass = 0; pass < kids[f].length; pass++) {
      let moved = false;
      for (const [a, bs] of out) for (const b of bs) {
        const r = rank.get(a)! + 1;
        if (r > rank.get(b)! && r < kids[f].length) { rank.set(b, r); moved = true; }
      }
      if (!moved) break;
    }
    const lines = new Map<number, number[]>();
    for (const k of kids[f]) { const r = rank.get(k)!; if (!lines.has(r)) lines.set(r, []); lines.get(r)!.push(k); }
    const ordered = [...lines].sort((a, b) => (a[0] - b[0]) * sign).map(([, v]) => v);
    return { f, lines: ordered };
  });

  const movable = holders.filter((f) => kids[f].length > 1);
  const bag = movable.flatMap((f) => kids[f].map(() => f));
  if (!bag.length) return NOTHING;
  const copy = (): Lines[] => state.map((s) => ({ across: s.across, lines: s.lines.map((l) => [...l]) }));
  const restore = (s: Lines[]): void => { s.forEach((v, i) => { state[i] = { across: v.across, lines: v.lines.map((l) => [...l]) }; }); };

  /** One move on frame `f`: an item to another line, two swapped, two lines swapped, the frame turned or reversed. */
  const moved = (was: Lines, rand: () => number): Lines => {
    const pick = (k: number): number => Math.floor(rand() * k);
    const lines = was.lines.map((l) => [...l]);
    let across = was.across;
    const kind = rand();
    if (kind < 0.45) {
      // an item to another line, or to a line of its own
      const li = pick(lines.length), it = lines[li].splice(pick(lines[li].length), 1)[0];
      if (!lines[li].length) lines.splice(li, 1);
      if (!lines.length || rand() < 0.3) lines.splice(pick(lines.length + 1), 0, [it]);
      else { const t = lines[pick(lines.length)]; t.splice(pick(t.length + 1), 0, it); }
    } else if (kind < 0.75) {
      const la = lines[pick(lines.length)], lb = lines[pick(lines.length)];
      const i = pick(la.length), j = pick(lb.length);
      const t = la[i]; la[i] = lb[j]; lb[j] = t;
    } else if (kind < 0.88) {
      const i = pick(lines.length), j = pick(lines.length);
      const t = lines[i]; lines[i] = lines[j]; lines[j] = t;
    } else if (kind < 0.95) across = !across;
    else lines.reverse();
    return { across, lines };
  };

  const found: { cost: number; state: Lines[]; key: string }[] = [];
  const steps = Math.min(MAX_STEPS, STEPS_PER_ITEM * n);
  for (let run = 0; run < runs; run++) {
    const rand = rng(0x9E37 + run * 7919);
    const pick = (k: number): number => Math.floor(rand() * k);
    for (const { f, lines } of start) state[f] = { across: across0, lines: lines.map((l) => [...l]) };
    // later runs start with the nest turned at every other level, so the starts differ in kind
    if (run % 2) for (const f of holders) if (depth[f] % 2) state[f].across = !across0;
    place();
    let cur = cost(), best = cur, bestState = copy();
    for (let s = 0; s < steps; s++) {
      const T = 5 * Math.pow(0.02, s / steps);
      const f = bag[pick(bag.length)];
      const was = state[f];
      state[f] = moved(was, rand);
      place();
      // the draw first, so a hopeless arrangement is not counted to the end
      const limit = cur - T * Math.log(rand() || 1e-12);
      const next = cost(limit);
      if (next <= limit) {
        cur = next;
        if (cur < best - 1e-9) { best = cur; bestState = copy(); }
      } else state[f] = was;
    }
    const key = JSON.stringify(bestState);
    if (!found.some((q) => q.key === key)) found.push({ cost: best, state: bestState, key });
  }

  // ── shapes slid along their line to face their partners, where the line has room
  const slide = (): void => {
    for (let sweep = 0; sweep < 3; sweep++) {
      for (const f of sweep % 2 ? holders : topDown) {
        const s = state[f];
        const lo = f === root ? 0 : s.across ? y[f] + HEAD : x[f] + PAD;
        const hi = f === root ? (s.across ? h[f] : w[f]) : s.across ? y[f] + h[f] - PAD : x[f] + w[f] - PAD;
        for (const line of s.lines) {
          const size = line.map((i) => (s.across ? h[i] : w[i])), pos = line.map((i) => (s.across ? y[i] : x[i]));
          const want = line.map((i, k) => {
            const off: number[] = [];
            for (const l of links) {
              const ai = inside(l.a, i), bi = inside(l.b, i);
              if (ai === bi) continue;
              const [me, it] = ai ? [l.a, l.b] : [l.b, l.a];
              off.push(s.across ? y[it] + h[it] / 2 - y[me] - h[me] / 2 : x[it] + w[it] / 2 - x[me] - w[me] / 2);
            }
            if (!off.length) return pos[k];
            // the partner nearest to straight already: one straight connector beats several nearly so
            off.sort((p, q) => Math.abs(p) - Math.abs(q));
            return pos[k] + off[0];
          });
          // least movement from the wish that keeps the order and the gaps
          const blocks: { at: number; len: number; m: number; ids: number[] }[] = [];
          line.forEach((_i, k) => {
            let b = { at: want[k], len: size[k], m: 1, ids: [k] };
            while (blocks.length && blocks[blocks.length - 1].at + blocks[blocks.length - 1].len + ITEM_GAP > b.at) {
              const p = blocks.pop()!;
              b = { at: (p.at * p.m + (b.at - p.len - ITEM_GAP) * b.m) / (p.m + b.m), len: p.len + ITEM_GAP + b.len, m: p.m + b.m, ids: [...p.ids, ...b.ids] };
            }
            blocks.push(b);
          });
          const total = size.reduce((p, q) => p + q, 0) + ITEM_GAP * (line.length - 1);
          if (total >= hi - lo - 1) continue;
          let min = lo, rest = total;
          const at: number[] = [];
          for (const b of blocks) {
            let c = Math.max(min, Math.min(b.at, hi - rest));
            for (const k of b.ids) { at[k] = c; c += size[k] + ITEM_GAP; rest -= size[k] + ITEM_GAP; }
            min = c;
          }
          line.forEach((i, k) => {
            const d = Math.round(at[k]) - pos[k];
            if (!d) return;
            for (let j = 0; j < n; j++) if (inside(j, i)) { if (s.across) y[j] += d; else x[j] += d; }
          });
        }
      }
    }
  };

  /** The state's boxes, its shapes slid where that costs nothing, and the proxy's cost. */
  const finished = (st: Lines[]): { cost: number; proposal: NestProposal } => {
    restore(st);
    place();
    const plain = cost();
    const snap = [Float64Array.from(x), Float64Array.from(y)];
    slide();
    let c = cost();
    if (c > plain) { x.set(snap[0]); y.set(snap[1]); c = plain; }
    const boxes = new Map<string, NestBox>();
    for (let i = 0; i < n; i++) {
      const id = i < nF ? frames[i].id : leaves[i - nF].id;
      boxes.set(id, { id, x: Math.round(x[i]) + 48, y: Math.round(y[i]) + 48, w: Math.round(w[i]), h: Math.round(h[i]) });
    }
    return { cost: c, proposal: { boxes, state: st } };
  };

  const near = (from: NestProposal, count: number, seed: number): NestProposal[] => {
    const rand = rng(seed);
    const tried = new Map<string, { cost: number; state: Lines[] }>([[JSON.stringify(from.state), { cost: Infinity, state: from.state }]]);
    for (let t = 0; t < NEAR_DRAWS; t++) {
      restore(from.state);
      for (let k = rand() < 0.5 ? 1 : 2; k > 0; k--) { const f = bag[Math.floor(rand() * bag.length)]; state[f] = moved(state[f], rand); }
      const key = JSON.stringify(state);
      if (tried.has(key)) continue;
      place();
      tried.set(key, { cost: cost(), state: copy() });
    }
    return [...tried.values()].filter((v) => v.cost < Infinity).sort((a, b) => a.cost - b.cost).slice(0, count).map((v) => finished(v.state).proposal);
  };

  const flipped = (from: NestProposal): NestProposal => finished(from.state.map(({ across, lines }) => (
    { across, lines: across ? lines.map((l) => [...l].reverse()) : lines.map((l) => [...l]).reverse() }))).proposal;

  const proposals = found.map((q) => finished(q.state)).sort((a, b) => a.cost - b.cost).map((o) => o.proposal);
  return { proposals, near, flipped };
}
