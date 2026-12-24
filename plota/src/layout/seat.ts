/**
 * Seating by external affinity (principle P15) and near-miss alignment
 * (defect D13) — M16.
 *
 * A frame's inside is laid out before the frames are placed, from the
 * connectors inside it alone. Where its shapes' partners in *other* frames
 * end up is unknown at that point, so a shape whose only links run out of the
 * frame (a nightly job, a webhook handler) is ranked as a source and lands
 * in the middle of the main row, and the connector arriving from the frame
 * beside it has to hook round it. Once the frames are placed the partners
 * are known; this module re-seats each frame's shapes inside the frame's
 * existing box (so nothing outside moves) and proposes the result. The
 * caller judges every proposal on the routed drawing (P9) — the proxy here
 * only filters.
 *
 * The proxy is the one a person uses looking at a frame: **can each
 * connector leaving the frame get out?** For every shape and each partner
 * outside the frame, the connector leaves by the face pointing at the
 * partner; the straight run from that face to the frame's border must not
 * pass through a sibling. Ties go to the seat nearer the point where the
 * connector crosses the border (entries toward their feeders, exits toward
 * their consumers), then to shorter, uncrossed connectors inside the frame.
 *
 * Moves are deliberately small and keep the frame's own structure:
 * permutations inside a rank (the layered ordering's freedom), and shapes
 * with no connector inside the frame moved to any free cell of the frame's
 * grid (they have no rank of their own to keep — "off the main row, at the
 * side facing their partners").
 *
 * Alignment (`snapCentres`, `snapFrameEdges`): sibling shapes whose centres
 * are 0.5–10 px apart across a row or column, and sibling frames whose tops
 * (side by side) or lefts (stacked) are 0.5–40 px apart, are snapped to one
 * line where that overlaps nothing. A shape moves (≤ 10 px, so the
 * connectors it ends get straighter, not longer); a frame *grows* to the
 * shared edge rather than moving, so no connector to its contents moves.
 */
import type { Placement } from './types.ts';

type Box = { x: number; y: number; w: number; h: number };
type Side = 'n' | 's' | 'e' | 'w';

export interface SeatInput {
  /** absolute boxes of every shape and frame */
  placed: ReadonlyMap<string, Placement>;
  /** a shape's or frame's direct owner, when it has one */
  parent: (id: string) => string | undefined;
  isFrame: (id: string) => boolean;
  edges: readonly { from: string; to: string }[];
  /** the reading axis: `x` for LR/RL, `y` for TD/BT */
  axis: 'x' | 'y';
  /** a frame's padding and title band, as `placeLevel` laid it out */
  pad: number;
  head: number;
}

export interface SeatProposal {
  frame: string;
  /** the frame's shapes, re-seated (absolute), one per search mode that found something */
  variants: Placement[][];
  /** proxy cost saved */
  gain: number;
  /** blocked exits before and after */
  blocked: [number, number];
}

const centre = (b: Box): { x: number; y: number } => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });

/** The face a connector toward `t` leaves by — `bestSideOf`'s rule. */
const sideToward = (b: Box, t: { x: number; y: number }): Side => {
  const c = centre(b);
  const dx = t.x - c.x, dy = t.y - c.y;
  if (Math.abs(dx) * Math.max(1, b.h) > Math.abs(dy) * Math.max(1, b.w)) return dx > 0 ? 'e' : 'w';
  return dy > 0 ? 's' : 'n';
};

const meets = (a: Box, b: Box, gap = 0): boolean =>
  a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;

/** Straight segments a–b and c–d cross properly (not at an end). */
const segsCross = (a: { x: number; y: number }, b: { x: number; y: number }, c: { x: number; y: number }, d: { x: number; y: number }): boolean => {
  const t = (o: { x: number; y: number }, p: { x: number; y: number }, q: { x: number; y: number }) =>
    (p.x - o.x) * (q.y - o.y) - (p.y - o.y) * (q.x - o.x);
  const d1 = t(c, d, a), d2 = t(c, d, b), d3 = t(a, b, c), d4 = t(a, b, d);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
};

/** Does the segment a–b pass through the box's interior (shrunk by 2)? */
const segThrough = (a: { x: number; y: number }, b: { x: number; y: number }, r: Box): boolean => {
  const x0 = r.x + 2, y0 = r.y + 2, x1 = r.x + r.w - 2, y1 = r.y + r.h - 2;
  let t0 = 0, t1 = 1;
  const dx = b.x - a.x, dy = b.y - a.y;
  for (const [p, q] of [[-dx, a.x - x0], [dx, x1 - a.x], [-dy, a.y - y0], [dy, y1 - a.y]] as [number, number][]) {
    if (p === 0) { if (q < 0) return false; continue; }
    const s = q / p;
    if (p < 0) { if (s > t1) return false; if (s > t0) t0 = s; } else { if (s < t0) return false; if (s < t1) t1 = s; }
  }
  return t1 > t0;
};

function* permutations<T>(xs: T[]): Generator<T[]> {
  if (xs.length <= 1) { yield xs.slice(); return; }
  for (let i = 0; i < xs.length; i++) {
    const rest = xs.slice(0, i).concat(xs.slice(i + 1));
    for (const p of permutations(rest)) yield [xs[i], ...p];
  }
}

/** Half-width of the run checked from a face to the border: a connector and its clearance. */
const LANE = 8;
/** Weights of the proxy. A blocked exit or a crossing inside the frame outweighs any distance. */
const W_BLOCK = 1000, W_CROSS = 1000;

/**
 * Re-seat every frame's shapes by where their outside partners are, inside
 * the frame's box. Returns one proposal per frame whose seating the proxy
 * says is better: fewer exits blocked or, as many, nearer their partners,
 * never more crossings or shapes struck inside the frame.
 */
export function seatProposals(inp: SeatInput): SeatProposal[] {
  const { placed, parent, isFrame, axis, pad, head } = inp;
  const across = axis === 'x' ? 'y' : 'x';
  const alongSize = axis === 'x' ? 'w' : 'h';
  const acrossSize = axis === 'x' ? 'h' : 'w';
  const within = (id: string, g: string): boolean => {
    const guard = new Set<string>();
    for (let c = parent(id); c && !guard.has(c); c = parent(c)) { if (c === g) return true; guard.add(c); }
    return false;
  };
  const nbrs = new Map<string, Set<string>>();
  for (const e of inp.edges) {
    if (e.from === e.to || !placed.has(e.from) || !placed.has(e.to)) continue;
    (nbrs.get(e.from) ?? nbrs.set(e.from, new Set()).get(e.from)!).add(e.to);
    (nbrs.get(e.to) ?? nbrs.set(e.to, new Set()).get(e.to)!).add(e.from);
  }
  const children = new Map<string, Placement[]>();
  for (const p of placed.values()) {
    const g = parent(p.id);
    if (g && placed.has(g)) (children.get(g) ?? children.set(g, []).get(g)!).push(p);
  }

  const out: SeatProposal[] = [];
  for (const [g, all] of [...children].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const frame = placed.get(g)!;
    const kids = all.filter((p) => !isFrame(p.id));
    if (kids.length < 2) continue;
    const fixed = all.filter((p) => isFrame(p.id));
    const kidSet = new Set(kids.map((k) => k.id));
    // the outside partners of each shape, as boxes; and the links inside
    const outside = new Map<string, Box[]>();
    let anyOut = false;
    for (const k of kids) {
      const list = [...(nbrs.get(k.id) ?? [])].filter((n) => n !== g && !within(n, g))
        .sort().map((n) => placed.get(n)!).filter(Boolean);
      outside.set(k.id, list);
      if (list.length) anyOut = true;
    }
    if (!anyOut) continue;
    const links: [string, string][] = [];
    const linked = new Set<string>();
    const seenL = new Set<string>();
    for (const e of inp.edges) {
      // a link into a nested frame's contents pins the shape just as well
      const a = kidSet.has(e.from) ? e.from : null, b = kidSet.has(e.to) ? e.to : null;
      if (a && within(e.to, g)) linked.add(a);
      if (b && within(e.from, g)) linked.add(b);
      if (!a || !b || a === b) continue;
      const key = a < b ? `${a} ${b}` : `${b} ${a}`;
      if (seenL.has(key)) continue;
      seenL.add(key);
      links.push([a, b]);
    }
    // the frame's content box
    const lo = { x: frame.x + pad, y: frame.y + pad + head };
    const hi = { x: frame.x + frame.w - pad, y: frame.y + frame.h - pad };

    const cost = (pos: Map<string, Box>): { total: number; blocked: number; inner: number } => {
      let blocked = 0, dist = 0, inner = 0, len = 0;
      const boxes: [string, Box][] = [...pos, ...fixed.map((f) => [f.id, f] as [string, Box])];
      for (const k of kids) {
        const b = pos.get(k.id)!;
        const c = centre(b);
        for (const o of outside.get(k.id)!) {
          const t = centre(o);
          const side = sideToward(b, t);
          const run: Box = side === 'e' ? { x: b.x + b.w, y: c.y - LANE, w: frame.x + frame.w - b.x - b.w, h: 2 * LANE }
            : side === 'w' ? { x: frame.x, y: c.y - LANE, w: b.x - frame.x, h: 2 * LANE }
              : side === 's' ? { x: c.x - LANE, y: b.y + b.h, w: 2 * LANE, h: frame.y + frame.h - b.y - b.h }
                : { x: c.x - LANE, y: frame.y, w: 2 * LANE, h: b.y - frame.y };
          if (run.w > 0 && run.h > 0 && boxes.some(([id, q]) => id !== k.id && meets(run, q))) blocked++;
          // where the connector crosses the frame's border
          const px = Math.max(frame.x, Math.min(frame.x + frame.w, t.x));
          const py = Math.max(frame.y, Math.min(frame.y + frame.h, t.y));
          dist += Math.abs(px - c.x) + Math.abs(py - c.y);
        }
      }
      for (let i = 0; i < links.length; i++) {
        const a = centre(pos.get(links[i][0])!), b = centre(pos.get(links[i][1])!);
        len += Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
        for (const [id, q] of boxes) if (id !== links[i][0] && id !== links[i][1] && segThrough(a, b, q)) inner++;
        for (let j = i + 1; j < links.length; j++) {
          const [c0, d0] = links[j];
          if (c0 === links[i][0] || c0 === links[i][1] || d0 === links[i][0] || d0 === links[i][1]) continue;
          if (segsCross(a, b, centre(pos.get(c0)!), centre(pos.get(d0)!))) inner++;
        }
      }
      return { total: W_BLOCK * blocked + W_CROSS * inner + dist + len, blocked, inner };
    };

    const start = new Map<string, Box>(kids.map((k) => [k.id, { x: k.x, y: k.y, w: k.w, h: k.h }]));
    const c0 = cost(start);
    const ranksOf = (m: Map<string, Box>): string[][] => {
      const along = (b: Box) => (b[axis] as number) + (b[alongSize] as number) / 2;
      const ids = [...m.keys()].sort((a, b) => along(m.get(a)!) - along(m.get(b)!) || (a < b ? -1 : 1));
      const rs: string[][] = [];
      for (const id of ids) {
        const last = rs[rs.length - 1];
        const r = last ? m.get(last[0])! : null;
        const p = m.get(id)!;
        if (r && Math.abs(along(p) - along(r)) < Math.min(p[alongSize] as number, r[alongSize] as number) / 2) last.push(id);
        else rs.push([id]);
      }
      return rs;
    };
    const free = (m: Map<string, Box>, self: string, b: Box): boolean => {
      if (b.x < lo.x - 0.5 || b.y < lo.y - 0.5 || b.x + b.w > hi.x + 0.5 || b.y + b.h > hi.y + 0.5) return false;
      for (const [id, q] of m) if (id !== self && meets(b, q, 16)) return false;
      for (const f of fixed) if (meets(b, f, 16)) return false;
      return true;
    };
    const alongC = (b: Box): number => (b[axis] as number) + (b[alongSize] as number) / 2;
    /**
     * Coordinate descent, in three widening modes, each a variant for the
     * routed judge: 0 keeps every shape on its rank and in its order's span
     * (orders only); 1 also lets a shape with no link inside the frame take a
     * free cell — along the flow only toward its partners, and only when they
     * are all on one side of it: one fed from above and feeding below (Auth
     * service between the gateway and its database) already sits where the
     * flow puts it, and moving it staggered a row of services; 2 also slides
     * any shape with an outside partner across its own rank to a free place
     * (a column of the grid, a side of the frame, level with the partner).
     */
    const search = (mode: 0 | 1 | 2): { pos: Map<string, Box>; c: ReturnType<typeof cost> } => {
      let pos = new Map(start);
      let best = c0;
      for (let round = 0; round < 3; round++) {
        let improved = false;
        // 1. orders inside each rank, restacked in the rank's own span and gaps
        for (const rank of ranksOf(pos)) {
          if (rank.length < 2 || rank.length > 6) continue;
          const byPos = [...rank].sort((a, b) => (pos.get(a)![across] as number) - (pos.get(b)![across] as number));
          const first = pos.get(byPos[0])!, last = pos.get(byPos[byPos.length - 1])!;
          const s0 = first[across] as number;
          const span = (last[across] as number) + (last[acrossSize] as number) - s0;
          const used = rank.reduce((t, id) => t + (pos.get(id)![acrossSize] as number), 0);
          const gap = Math.max(0, (span - used) / (rank.length - 1));
          for (const perm of permutations(byPos)) {
            if (perm.every((id, i) => id === byPos[i])) continue;
            const trial = new Map(pos);
            let at = s0;
            for (const id of perm) {
              const b = { ...pos.get(id)! };
              b[across] = Math.round(at);
              trial.set(id, b);
              at += (b[acrossSize] as number) + gap;
            }
            const c = cost(trial);
            if (c.total < best.total - 1e-6 && c.inner <= c0.inner) { best = c; pos = trial; improved = true; }
          }
        }
        if (mode === 0) { if (!improved) break; continue; }
        // 2. a shape with no link inside the frame, to a free cell of the grid;
        //    any shape with an outside partner, to a free place on its rank
        const cols = [...new Set([...pos.values()].map((b) => Math.round(b[across] as number)))];
        const rows = ranksOf(pos).map((r) => {
          const bs = r.map((id) => pos.get(id)!);
          return Math.round(bs.reduce((t, b) => t + alongC(b), 0) / bs.length);
        });
        for (const k of kids) {
          if (!outside.get(k.id)!.length || (mode === 1 && linked.has(k.id))) continue;
          const cur = pos.get(k.id)!;
          const here = alongC(cur);
          const theirs = outside.get(k.id)!.map(alongC);
          const after = theirs.every((t) => t > here + 1), before = theirs.every((t) => t < here - 1);
          const acrossLo = across === 'x' ? lo.x : lo.y, acrossHi = (across === 'x' ? hi.x : hi.y) - (cur[acrossSize] as number);
          // a shape linked inside the frame keeps its rank and may only slide across it
          const alongs = linked.has(k.id) ? [here] : [...rows, axis === 'x' ? lo.x + cur.w / 2 : lo.y + cur.h / 2,
            (axis === 'x' ? hi.x - cur.w / 2 : hi.y - cur.h / 2)]
            .filter((r) => (after ? r >= here - 1 : before ? r <= here + 1 : Math.abs(r - here) < 1));
          if (!alongs.length) alongs.push(here);
          // the grid's columns, the frame's two sides, and level with each outside partner
          const acrosses = [...cols, acrossLo, acrossHi,
            ...outside.get(k.id)!.map((o) => (o[across] as number) + (o[acrossSize] as number) / 2 - (cur[acrossSize] as number) / 2)];
          for (const r of alongs) {
            for (const a of acrosses) {
              const b = { ...cur };
              b[axis] = Math.round(r - (cur[alongSize] as number) / 2);
              b[across] = Math.round(a);
              if ((b.x === cur.x && b.y === cur.y) || !free(pos, k.id, b)) continue;
              const trial = new Map(pos);
              trial.set(k.id, b);
              const c = cost(trial);
              if (c.total < best.total - 1e-6 && c.inner <= c0.inner) { best = c; pos = trial; improved = true; }
            }
          }
        }
        if (!improved) break;
      }
      return { pos, c: best };
    };
    const variants: Placement[][] = [];
    let gain = 0, blockedAfter = c0.blocked;
    const same = (a: Map<string, Box>, b: Map<string, Box>) => [...a].every(([id, p]) => { const q = b.get(id)!; return q.x === p.x && q.y === p.y; });
    const found: Map<string, Box>[] = [];
    for (const mode of [0, 1, 2] as const) {
      const { pos, c } = search(mode);
      if (c.total >= c0.total - 1 || c.blocked > c0.blocked) continue;
      if (found.some((f) => same(f, pos))) continue;
      found.push(pos);
      variants.push(kids.map((k) => ({ ...k, ...pos.get(k.id)! })));
      if (c0.total - c.total > gain) { gain = c0.total - c.total; blockedAfter = c.blocked; }
    }
    if (!variants.length) continue;
    out.push({ frame: g, variants, gain, blocked: [c0.blocked, blockedAfter] });
  }
  return out.sort((a, b) => b.gain - a.gain || (a.frame < b.frame ? -1 : 1));
}

export interface SnapInput {
  placed: ReadonlyMap<string, Placement>;
  parent: (id: string) => string | undefined;
  isFrame: (id: string) => boolean;
  pad: number;
  head: number;
  /** boxes that never move (an author's pin); they still vote for the line */
  fixed?: (id: string) => boolean;
}

/** Ancestors of `id`, nearest first. */
const ancestors = (id: string, parent: (id: string) => string | undefined): string[] => {
  const out: string[] = [];
  const guard = new Set<string>();
  for (let c = parent(id); c && !guard.has(c); c = parent(c)) { out.push(c); guard.add(c); }
  return out;
};

/**
 * Sibling shapes whose centres are 0.5–10 px apart across a row or a column
 * (and more than 20 px apart along it) are put on one line: each cluster of
 * near-misses takes the centre most of its members already have (ties: the
 * lowest), and a member moves only if its new box stays inside its frame's
 * content and at least 8 px from every other box that is not its ancestor.
 */
export function snapCentres(inp: SnapInput, tol = 10): Map<string, Placement> {
  const { parent, isFrame, pad, head } = inp;
  const next = new Map([...inp.placed].map(([k, v]) => [k, { ...v }]));
  const byParent = new Map<string, Placement[]>();
  for (const p of next.values()) {
    if (isFrame(p.id)) continue;
    const g = parent(p.id) ?? '';
    (byParent.get(g) ?? byParent.set(g, []).get(g)!).push(p);
  }
  const clear = (p: Placement, b: Box): boolean => {
    const g = parent(p.id);
    const f = g ? next.get(g) : undefined;
    if (f && (b.x < f.x + pad - 0.5 || b.y < f.y + pad + head - 0.5 || b.x + b.w > f.x + f.w - pad + 0.5 || b.y + b.h > f.y + f.h - pad + 0.5)) return false;
    const up = new Set(ancestors(p.id, parent));
    for (const q of next.values()) {
      if (q.id === p.id || up.has(q.id)) continue;
      if (meets(b, q, 8)) return false;
    }
    return true;
  };
  for (const k of ['y', 'x'] as const) {
    const other = k === 'y' ? 'x' : 'y';
    const size = k === 'y' ? 'h' : 'w';
    const osize = k === 'y' ? 'w' : 'h';
    for (const sibs of [...byParent.values()]) {
      if (sibs.length < 2) continue;
      const c = (p: Placement) => p[k] + p[size] / 2;
      const oc = (p: Placement) => p[other] + p[osize] / 2;
      // union-find over near-miss pairs
      const root = new Map(sibs.map((p) => [p.id, p.id]));
      const find = (a: string): string => { while (root.get(a) !== a) a = root.get(a)!; return a; };
      for (let i = 0; i < sibs.length; i++) for (let j = i + 1; j < sibs.length; j++) {
        const d = Math.abs(c(sibs[i]) - c(sibs[j]));
        if (d <= tol && Math.abs(oc(sibs[i]) - oc(sibs[j])) > 20) {
          const a = find(sibs[i].id), b = find(sibs[j].id);
          if (a !== b) root.set(a < b ? b : a, a < b ? a : b);
        }
      }
      const groups = new Map<string, Placement[]>();
      for (const p of sibs) (groups.get(find(p.id)) ?? groups.set(find(p.id), []).get(find(p.id))!).push(p);
      for (const members of groups.values()) {
        if (members.length < 2) continue;
        const votes = new Map<number, number>();
        for (const p of members) { const v = Math.round(c(p) * 2) / 2; votes.set(v, (votes.get(v) ?? 0) + 1); }
        if (votes.size < 2) continue;
        const target = [...votes].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
        for (const p of members) {
          const at = Math.round(target - p[size] / 2);
          if (Math.abs(c(p) - target) <= 0.5 || at === p[k] || inp.fixed?.(p.id)) continue;
          const b = { ...p, [k]: at };
          if (clear(p, b)) next.set(p.id, b);
        }
      }
      // keep the live boxes in `sibs` for the second axis
      for (let i = 0; i < sibs.length; i++) sibs[i] = next.get(sibs[i].id)!;
    }
  }
  return next;
}

/**
 * Shapes side by side in different frames (or one in a frame, one outside)
 * whose centres are 0.5–`tol` px apart across a row or a column read as one
 * row that missed — a state diagram's final state inside its composite state
 * 11 px off the `Crash` state beside the frame. `snapCentres` only compares
 * siblings, so they stayed. Each such cluster (shapes already exactly on its
 * line join it and move with it) takes one of its own centres — the one most
 * members have first, then the others — where every member that moves stays
 * inside its frame's content and 8 px from every box it is not inside;
 * otherwise it is left as it is. Siblings alone are `snapCentres`' business.
 */
export function snapAcross(inp: SnapInput, tol = 24): Map<string, Placement> {
  const { parent, isFrame, pad, head } = inp;
  const next = new Map([...inp.placed].map(([k, v]) => [k, { ...v }]));
  const owner = (id: string) => parent(id) ?? '';
  const fits = (id: string, b: Box, moved: ReadonlyMap<string, Placement>): boolean => {
    const g = parent(id);
    const f = g ? moved.get(g) : undefined;
    if (f && (b.x < f.x + pad - 0.5 || b.y < f.y + pad + head - 0.5 || b.x + b.w > f.x + f.w - pad + 0.5 || b.y + b.h > f.y + f.h - pad + 0.5)) return false;
    const up = new Set(ancestors(id, parent));
    for (const q of moved.values()) {
      if (q.id === id || up.has(q.id)) continue;
      if (meets(b, q, 8)) return false;
    }
    return true;
  };
  for (const k of ['y', 'x'] as const) {
    const other = k === 'y' ? 'x' : 'y';
    const size = k === 'y' ? 'h' : 'w';
    const osize = k === 'y' ? 'w' : 'h';
    const shapes = [...next.values()].filter((p) => !isFrame(p.id));
    const c = (p: Placement) => p[k] + p[size] / 2;
    const apart = (a: Placement, b: Placement) =>
      (a[other] + a[osize] <= b[other] || b[other] + b[osize] <= a[other])
      && Math.abs(a[other] + a[osize] / 2 - (b[other] + b[osize] / 2)) > 20;
    const root = new Map(shapes.map((p) => [p.id, p.id]));
    const find = (a: string): string => { while (root.get(a) !== a) a = root.get(a)!; return a; };
    let across = false;
    for (let i = 0; i < shapes.length; i++) for (let j = i + 1; j < shapes.length; j++) {
      const a = shapes[i], b = shapes[j];
      const d = Math.abs(c(a) - c(b));
      const cross = owner(a.id) !== owner(b.id);
      if (!apart(a, b) || d > tol || (!cross && d > 0.5)) continue;
      if (cross && d > 0.5) across = true;
      const ra = find(a.id), rb = find(b.id);
      if (ra !== rb) root.set(ra < rb ? rb : ra, ra < rb ? ra : rb);
    }
    if (!across) continue;
    const groups = new Map<string, Placement[]>();
    for (const p of shapes) (groups.get(find(p.id)) ?? groups.set(find(p.id), []).get(find(p.id))!).push(p);
    for (const members of groups.values()) {
      if (members.length < 2 || new Set(members.map((p) => owner(p.id))).size < 2) continue;
      const vals = members.map(c);
      const spread = Math.max(...vals) - Math.min(...vals);
      if (spread <= 0.5 || spread > tol) continue;
      const votes = new Map<number, number>();
      for (const v of vals) { const r = Math.round(v * 2) / 2; votes.set(r, (votes.get(r) ?? 0) + 1); }
      const targets = [...votes].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([v]) => v);
      for (const target of targets) {
        const trial = new Map(next);
        const movers: Placement[] = [];
        for (const p of members) {
          if (Math.abs(c(p) - target) <= 0.5) continue;
          movers.push({ ...p, [k]: Math.round(target - p[size] / 2) });
        }
        if (movers.some((p) => inp.fixed?.(p.id))) continue;
        for (const p of movers) trial.set(p.id, p);
        if (movers.every((p) => fits(p.id, p, trial))) {
          for (const p of movers) next.set(p.id, p);
          break;
        }
      }
    }
  }
  return next;
}

/**
 * Two shapes joined by a connector whose centres are 0.5–10 px apart across
 * it — stacked but not quite on one vertical, or side by side but not quite
 * level — draw that connector with a jog the reader sees as a wobble (D4).
 * They need not be siblings: a gateway in one frame and the service it feeds
 * in the next. One end moves onto the other's line: the one with fewer links
 * first, never one that would leave another link it already draws straight,
 * and only where it stays inside its frame's content and 8 px from every box
 * it is not inside.
 */
export function snapLinks(inp: SnapInput, edges: readonly { from: string; to: string }[], tol = 10): Map<string, Placement> {
  const { parent, isFrame, pad, head } = inp;
  const next = new Map([...inp.placed].map(([k, v]) => [k, { ...v }]));
  const links = edges.filter((e) => e.from !== e.to && next.has(e.from) && next.has(e.to) && !isFrame(e.from) && !isFrame(e.to));
  const partners = new Map<string, string[]>();
  for (const e of links) {
    (partners.get(e.from) ?? partners.set(e.from, []).get(e.from)!).push(e.to);
    (partners.get(e.to) ?? partners.set(e.to, []).get(e.to)!).push(e.from);
  }
  const clear = (p: Placement, b: Box): boolean => {
    const g = parent(p.id);
    const f = g ? next.get(g) : undefined;
    if (f && (b.x < f.x + pad - 0.5 || b.y < f.y + pad + head - 0.5 || b.x + b.w > f.x + f.w - pad + 0.5 || b.y + b.h > f.y + f.h - pad + 0.5)) return false;
    const up = new Set(ancestors(p.id, parent));
    for (const q of next.values()) {
      if (q.id === p.id || up.has(q.id)) continue;
      if (meets(b, q, 8)) return false;
    }
    return true;
  };
  for (let pass = 0; pass < 2; pass++) {
    let changed = false;
    for (const e of links) {
      const a = next.get(e.from)!, b = next.get(e.to)!;
      const ca = centre(a), cb = centre(b);
      for (const k of ['x', 'y'] as const) {
        const o = k === 'x' ? 'y' : 'x';
        const size = k === 'x' ? 'w' : 'h', osize = k === 'x' ? 'h' : 'w';
        const d = cb[k] - ca[k];
        // apart along the other axis, near-missing on this one
        if (Math.abs(d) <= 0.5 || Math.abs(d) > tol || Math.abs(cb[o] - ca[o]) <= (a[osize] + b[osize]) / 2) continue;
        const movers = [[b, a, -d], [a, b, d]] as [Placement, Placement, number][];
        movers.sort((x, y) => (partners.get(x[0].id)?.length ?? 0) - (partners.get(y[0].id)?.length ?? 0));
        for (const [m, other, by] of movers) {
          if (inp.fixed?.(m.id)) continue;
          const cm = centre(m)[k];
          // a link of the mover's that is straight now stays straight
          const keeps = (partners.get(m.id) ?? []).every((n) => {
            if (n === other.id) return true;
            const q = next.get(n)!;
            return Math.abs(centre(q)[k] - cm) > 0.5;
          });
          if (!keeps) continue;
          const box = { ...m, [k]: Math.round(m[k] + by) } as Placement;
          if (Math.abs(centre(box)[k] - centre(other)[k]) > 0.5 || !clear(m, box)) continue;
          next.set(m.id, box);
          changed = true;
          break;
        }
        void size;
      }
    }
    if (!changed) break;
  }
  return next;
}

/**
 * Sibling frames side by side whose tops are 0.5–40 px apart, or stacked
 * whose lefts are, share the edge: the frame that starts later grows to the
 * earlier edge (its contents stay where they are, so no connector moves),
 * if the grown frame overlaps nothing it does not contain and stays inside
 * its own parent. With `shift`, a frame that cannot grow there has its
 * partner moved onto its edge instead, contents and all — that moves
 * connectors, so the caller judges it routed.
 */
export function snapFrameEdges(inp: SnapInput, tol = 40, shift = false): Map<string, Placement> {
  const { parent, isFrame, pad, head } = inp;
  const next = new Map([...inp.placed].map(([k, v]) => [k, { ...v }]));
  const frames = () => [...next.values()].filter((p) => isFrame(p.id)).sort((a, b) => (a.id < b.id ? -1 : 1));
  const contains = (g: string, id: string): boolean => ancestors(id, parent).includes(g);
  const ok = (f: Placement, b: Box): boolean => {
    const g = parent(f.id);
    const outer = g ? next.get(g) : undefined;
    if (outer && (b.x < outer.x + pad - 0.5 || b.y < outer.y + pad + head - 0.5
      || b.x + b.w > outer.x + outer.w - pad + 0.5 || b.y + b.h > outer.y + outer.h - pad + 0.5)) return false;
    if (b.x < 0 || b.y < 0) return false;
    const up = new Set(ancestors(f.id, parent));
    for (const q of next.values()) {
      if (q.id === f.id || up.has(q.id) || contains(f.id, q.id)) continue;
      if (meets(b, q, 8)) return false;
    }
    return true;
  };
  const move = (f: Placement, dx: number, dy: number): boolean => {
    if (inp.fixed?.(f.id) || !ok(f, { ...f, x: f.x + dx, y: f.y + dy })) return false;
    for (const q of [...next.values()]) {
      if (q.id === f.id || contains(f.id, q.id)) next.set(q.id, { ...q, x: q.x + dx, y: q.y + dy });
    }
    return true;
  };
  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    const fs = frames();
    for (let i = 0; i < fs.length; i++) for (let j = 0; j < fs.length; j++) {
      if (i === j) continue;
      const a = next.get(fs[i].id)!, b = next.get(fs[j].id)!;
      if (parent(a.id) !== parent(b.id)) continue;
      const sideBySide = a.x + a.w <= b.x || b.x + b.w <= a.x;
      const stacked = a.y + a.h <= b.y || b.y + b.h <= a.y;
      const vOverlap = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      const hOverlap = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      // `b` starts later than `a` by a near miss: grow `b` back to `a`'s edge;
      // failing that (and only when asked: it moves connectors), move `a`
      // and everything in it on to `b`'s
      if (inp.fixed?.(b.id)) continue;
      if (sideBySide && vOverlap > 0 && b.y - a.y > 0.5 && b.y - a.y <= tol) {
        const g = { ...b, y: a.y, h: b.h + (b.y - a.y) };
        if (ok(b, g)) { next.set(b.id, g); changed = true; } else if (shift && move(a, 0, b.y - a.y)) changed = true;
      }
      if (stacked && hOverlap > 0 && b.x - a.x > 0.5 && b.x - a.x <= tol) {
        const g = { ...b, x: a.x, w: b.w + (b.x - a.x) };
        if (ok(b, g)) { next.set(b.id, g); changed = true; } else if (shift && move(a, b.x - a.x, 0)) changed = true;
      }
    }
    if (!changed) break;
  }
  return next;
}

/**
 * Near-miss alignments left in an arrangement, counted the way the audit's
 * D13 detectors count them: sibling frames side by side whose tops are
 * 0.5–40 px apart, or stacked whose lefts are; sibling shapes whose centres
 * are 0.5–10 px apart across a row or column, more than 20 px apart along it;
 * and, given the connectors, linked shapes whose centres near-miss.
 */
export function nearMisses(inp: Omit<SnapInput, 'pad' | 'head'>, edges: readonly { from: string; to: string }[] = []): number {
  const { placed, parent, isFrame } = inp;
  const byParent = new Map<string, { frames: Placement[]; shapes: Placement[] }>();
  for (const p of placed.values()) {
    const g = parent(p.id) ?? '';
    const e = byParent.get(g) ?? byParent.set(g, { frames: [], shapes: [] }).get(g)!;
    (isFrame(p.id) ? e.frames : e.shapes).push(p);
  }
  let n = 0;
  for (const { frames, shapes } of byParent.values()) {
    for (let i = 0; i < frames.length; i++) for (let j = i + 1; j < frames.length; j++) {
      const a = frames[i], b = frames[j];
      const sideBySide = a.x + a.w <= b.x || b.x + b.w <= a.x, stacked = a.y + a.h <= b.y || b.y + b.h <= a.y;
      const vOverlap = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y), hOverlap = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      if (sideBySide && vOverlap > 0) { const d = Math.abs(a.y - b.y); if (d > 0.5 && d <= 40) n++; }
      if (stacked && hOverlap > 0) { const d = Math.abs(a.x - b.x); if (d > 0.5 && d <= 40) n++; }
    }
    for (let i = 0; i < shapes.length; i++) for (let j = i + 1; j < shapes.length; j++) {
      const ca = centre(shapes[i]), cb = centre(shapes[j]);
      const dy = Math.abs(ca.y - cb.y), dx = Math.abs(ca.x - cb.x);
      if (dy > 0.5 && dy <= 10 && dx > 20) n++;
      if (dx > 0.5 && dx <= 10 && dy > 20) n++;
    }
  }
  // and connectors whose two ends near-miss a shared line (`snapLinks`)
  for (const e of edges) {
    const a = placed.get(e.from), b = placed.get(e.to);
    if (!a || !b || e.from === e.to || isFrame(a.id) || isFrame(b.id)) continue;
    const ca = centre(a), cb = centre(b);
    const dx = Math.abs(ca.x - cb.x), dy = Math.abs(ca.y - cb.y);
    if (dx > 0.5 && dx <= 10 && dy > (a.h + b.h) / 2) n++;
    if (dy > 0.5 && dy <= 10 && dx > (a.w + b.w) / 2) n++;
  }
  return n;
}
