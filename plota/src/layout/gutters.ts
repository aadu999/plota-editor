/**
 * Gutters sized to their traffic (principle P14, roadmap M17, L3).
 *
 * Sections are packed at a fixed gap, whatever has to pass between them. On a
 * microservice chart ten connectors then squeeze through one 40 px gutter:
 * they cross each other, share tracks, and the router sends the rest straight
 * through the sections they do not belong to (defects D6, D1, D10). Orthogonal
 * compaction (Tamassia's topology–shape–metrics) sizes each gap by what must
 * pass through it; this does the same on a finished arrangement, without
 * re-running it.
 *
 * *Traffic* is read off the routed drawing (P9), not guessed: a gutter between
 * two neighbouring sections carries every connector with a run along it
 * between the two, and every connector that cuts through one of the two
 * sections alongside it (a foreign-frame transit, D6) — those are the ones a
 * wider gutter would take in.
 *
 * *Widening* only ever pushes sections apart, right and down, as rigid blocks
 * with everything inside them. A gutter that needs `k` px more pushes the
 * section on its far side, and everything in its band beyond it, by `k`. So
 * the arrangement keeps its topology — reading order, which section is beside
 * which (M13's lines), nothing new overlaps — and its alignment: sections
 * whose edges were snapped to one line (M16) move together, and so do two
 * sections joined by a straight connector.
 */
import type { Vec } from '../engine/types.ts';

export interface Box { id: string; x: number; y: number; w: number; h: number }

export interface GutterRoute {
  /** routed polyline */
  pts: Vec[];
  /** the top-level item (section or free shape) of each end */
  from: string | null;
  to: string | null;
}

export interface GutterInput {
  /** top-level items: sections and shapes in no section */
  items: Box[];
  /** which items are frames (a transit through one is a D6) */
  isFrame: (id: string) => boolean;
  routes: GutterRoute[];
  /** lane pitch, px (`LANE_PITCH`) */
  pitch: number;
  /** air beside the outermost lanes, both sides together, px */
  margin: number;
}

export interface Gutter {
  axis: 'x' | 'y';
  /** item before (left / above) and after the gutter */
  a: string;
  b: string;
  gap: number;
  traffic: number;
  /** extra px this gutter needs */
  need: number;
}

type Axis = 'x' | 'y';
const other = (k: Axis): Axis => (k === 'x' ? 'y' : 'x');
const len = (k: Axis): 'w' | 'h' => (k === 'x' ? 'w' : 'h');

/** Overlap of two intervals, px (negative when apart). */
const overlap = (a0: number, a1: number, b0: number, b1: number): number => Math.min(a1, b1) - Math.max(a0, b0);

interface Run { c: number; lo: number; hi: number; edge: number }

/** Runs of every route along one axis: axis 'x' gutters are vertical, so vertical runs. */
function runsAlong(routes: GutterRoute[], k: Axis): Run[] {
  const out: Run[] = [];
  routes.forEach((r, edge) => {
    const p = r.pts;
    for (let i = 1; i < p.length; i++) {
      const a = p[i - 1], b = p[i];
      // a gutter between two items side by side in x runs vertically
      const along = k === 'x' ? Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) >= 0.5
        : Math.abs(a.y - b.y) < 0.5 && Math.abs(a.x - b.x) >= 0.5;
      if (!along) continue;
      const c = k === 'x' ? a.x : a.y;
      const lo = k === 'x' ? Math.min(a.y, b.y) : Math.min(a.x, b.x);
      const hi = k === 'x' ? Math.max(a.y, b.y) : Math.max(a.x, b.x);
      out.push({ c, lo, hi, edge });
    }
  });
  return out;
}

/**
 * The gutters across axis `k` (k = 'x': gaps between items side by side) with
 * their traffic and what each needs.
 */
export function guttersOf(inp: GutterInput, k: Axis): Gutter[] {
  const o = other(k), L = len(k), Lo = len(o);
  const items = inp.items;
  const runs = runsAlong(inp.routes, k);
  const gutters: (Gutter & { lo: number; hi: number; c0: number; c1: number })[] = [];
  for (const A of items) {
    for (const B of items) {
      if (A === B) continue;
      const c0 = A[k] + A[L], c1 = B[k];
      if (c1 < c0 - 0.5) continue;
      const lo = Math.max(A[o], B[o]), hi = Math.min(A[o] + A[Lo], B[o] + B[Lo]);
      if (hi - lo < 1) continue;
      // nothing between them in the shared band: they are neighbours
      const blocked = items.some((C) => C !== A && C !== B
        && overlap(C[k], C[k] + C[L], c0, c1) > 0.5 && overlap(C[o], C[o] + C[Lo], lo, hi) > 0.5);
      if (blocked) continue;
      gutters.push({ axis: k, a: A.id, b: B.id, gap: c1 - c0, traffic: 0, need: 0, lo, hi, c0, c1 });
    }
  }
  const users = gutters.map(() => new Set<number>());
  // runs inside the gutter, along it
  for (const r of runs) {
    gutters.forEach((g, gi) => {
      if (r.c > g.c0 + 0.5 && r.c < g.c1 - 0.5 && overlap(r.lo, r.hi, g.lo, g.hi) > 0.5) users[gi].add(r.edge);
    });
  }
  // runs through a section the connector does not belong to, alongside a
  // gutter of that section: the gutter nearest the run takes it in
  const byId = new Map(items.map((b) => [b.id, b]));
  for (const r of runs) {
    if (r.hi - r.lo < 20) continue;
    const route = inp.routes[r.edge];
    for (const F of items) {
      if (!inp.isFrame(F.id) || F.id === route.from || F.id === route.to) continue;
      if (!(r.c > F[k] + 0.5 && r.c < F[k] + F[L] - 0.5)) continue;
      if (overlap(r.lo, r.hi, F[o], F[o] + F[Lo]) < 20) continue;
      let best = -1, bestD = Infinity;
      gutters.forEach((g, gi) => {
        if (g.a !== F.id && g.b !== F.id) return;
        if (overlap(r.lo, r.hi, g.lo, g.hi) <= 0.5) return;
        const d = Math.min(Math.abs(r.c - g.c0), Math.abs(r.c - g.c1));
        if (d < bestD) { bestD = d; best = gi; }
      });
      if (best >= 0 && byId.has(F.id)) users[best].add(r.edge);
    }
  }
  return gutters.map((g, gi) => {
    const traffic = users[gi].size;
    const want = traffic ? traffic * inp.pitch + inp.margin : 0;
    return { axis: g.axis, a: g.a, b: g.b, gap: g.gap, traffic, need: Math.max(0, Math.round(want - g.gap)) };
  });
}

/**
 * How far each item moves along `k` so that every gutter across `k` gets the
 * room its traffic needs. `ties` lists groups of items that must move by the
 * same amount (edges snapped to one line, straight connectors). Null when the
 * ties and the gutters contradict each other.
 */
export function shiftsAlong(inp: GutterInput, k: Axis, ties: string[][] = []): Map<string, number> | null {
  const o = other(k), L = len(k), Lo = len(o);
  const items = inp.items;
  const need = new Map<string, number>();
  for (const g of guttersOf(inp, k)) if (g.need > 0) need.set(`${g.a} ${g.b}`, g.need);
  const s = new Map(items.map((b) => [b.id, 0]));
  if (!need.size) return s;
  // every item in the band beyond another is pushed at least as far as it
  const cons: { a: string; b: string; k: number }[] = [];
  for (const A of items) for (const B of items) {
    if (A === B || B[k] < A[k] + A[L] - 0.5) continue;
    if (overlap(A[o], A[o] + A[Lo], B[o], B[o] + B[Lo]) < 1) continue;
    cons.push({ a: A.id, b: B.id, k: need.get(`${A.id} ${B.id}`) ?? 0 });
  }
  const group = new Map<string, string[]>();
  for (const t of ties) for (const id of t) group.set(id, t);
  for (let pass = 0; pass < 4 * items.length + 8; pass++) {
    let changed = false;
    for (const c of cons) {
      const v = s.get(c.a)! + c.k;
      if (v > s.get(c.b)! + 0.5) { s.set(c.b, v); changed = true; }
    }
    for (const t of ties) {
      const m = Math.max(...t.map((id) => s.get(id) ?? 0));
      for (const id of t) if ((s.get(id) ?? 0) < m - 0.5) { s.set(id, m); changed = true; }
    }
    if (!changed) return s;
  }
  return null;
}

/**
 * Items whose leading edge on `k` is on one line (within 1 px) move together,
 * so M16's snapped edges stay snapped (frames stacked in a column share a
 * left edge, frames side by side a top). Two items joined by a straight
 * connector across `k` (a run that is the whole route) move together, so it
 * stays straight. Trailing edges are not tied: a wide section under two
 * narrow ones shares its right edge with the second, and tying that too
 * chains the whole column to the first one, which cannot move.
 */
export function tiesAlong(inp: GutterInput, k: Axis, edges = true, links = true): string[][] {
  const parent = new Map(inp.items.map((b) => [b.id, b.id]));
  const find = (id: string): string => { let r = id; while (parent.get(r) !== r) r = parent.get(r)!; return r; };
  const join = (a: string, b: string): void => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(rb, ra); };
  const frames = inp.items.filter((b) => inp.isFrame(b.id));
  if (edges) for (let i = 0; i < frames.length; i++) for (let j = i + 1; j < frames.length; j++) {
    const a = frames[i], b = frames[j];
    if (Math.abs(a[k] - b[k]) < 1) join(a.id, b.id);
  }
  if (links) for (const r of inp.routes) {
    if (!r.from || !r.to || r.from === r.to || r.pts.length !== 2) continue;
    const [p, q] = r.pts;
    // straight across k: constant coordinate on k
    if (Math.abs(p[k] - q[k]) < 0.5) join(r.from, r.to);
  }
  const groups = new Map<string, string[]>();
  for (const b of inp.items) { const r = find(b.id); (groups.get(r) ?? groups.set(r, []).get(r)!).push(b.id); }
  return [...groups.values()].filter((g) => g.length > 1);
}

/** Total extra px the gutters across `k` need, and how many gutters need it. */
export function deficit(inp: GutterInput, k: Axis): { px: number; gutters: number } {
  const gs = guttersOf(inp, k).filter((g) => g.need > 0);
  return { px: gs.reduce((t, g) => t + g.need, 0), gutters: gs.length };
}
