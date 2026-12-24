/**
 * Crossing measurement and crossing reduction.
 *
 * Two separate jobs live here because they share one definition of "these two
 * connectors cross":
 *  - `countCrossings` is the *metric*. Nothing in the renderer uses it; the
 *    harnesses and tests do, so "minimise crossings" is a claim with a number
 *    behind it rather than an adjective.
 *  - `reduceCrossings` is the pass. It never touches geometry — it only
 *    permutes which connector gets which attachment slot on a face, so the
 *    optimality guarantee of the path search downstream is untouched.
 */
import type { Vec } from '../engine/types';

export interface XSeg { a: Vec; b: Vec }

/** Straight runs of a polyline, degenerate ones dropped. */
export function polylineSegments(pts: Vec[]): XSeg[] {
  const out: XSeg[] = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1];
    if (Math.abs(b.x - a.x) < 0.5 && Math.abs(b.y - a.y) < 0.5) continue;
    out.push({ a, b });
  }
  return out;
}

const cross = (ox: number, oy: number, ax: number, ay: number, bx: number, by: number) =>
  (ax - ox) * (by - oy) - (ay - oy) * (bx - ox);

/**
 * A *proper* crossing: the two runs pass through one another's interiors.
 * Shared endpoints and T-junctions are excluded deliberately — two connectors
 * that meet at the same port are not a crossing, and drawing a hop there would
 * be noise. Collinear overlap is not a crossing either; that is the bundler's
 * problem, not this one's.
 */
export function segmentsCross(p: XSeg, q: XSeg, eps = 0.5): boolean {
  const d1 = cross(p.a.x, p.a.y, p.b.x, p.b.y, q.a.x, q.a.y);
  const d2 = cross(p.a.x, p.a.y, p.b.x, p.b.y, q.b.x, q.b.y);
  const d3 = cross(q.a.x, q.a.y, q.b.x, q.b.y, p.a.x, p.a.y);
  const d4 = cross(q.a.x, q.a.y, q.b.x, q.b.y, p.b.x, p.b.y);
  // scale the tolerance by the run lengths so `eps` stays a distance, not an area
  const lp = Math.hypot(p.b.x - p.a.x, p.b.y - p.a.y) || 1;
  const lq = Math.hypot(q.b.x - q.a.x, q.b.y - q.a.y) || 1;
  const tp = eps * lp, tq = eps * lq;
  return ((d1 > tp && d2 < -tp) || (d1 < -tp && d2 > tp)) &&
         ((d3 > tq && d4 < -tq) || (d3 < -tq && d4 > tq));
}

/** How many times the runs of one polyline cross the runs of another. */
export function crossingsBetween(a: Vec[], b: Vec[]): number {
  const sa = polylineSegments(a), sb = polylineSegments(b);
  let n = 0;
  for (const p of sa) for (const q of sb) if (segmentsCross(p, q)) n++;
  return n;
}

/**
 * Total crossings across a whole routed document. Iteration order is fixed by
 * sorting the ids, so the number is reproducible run to run.
 */
export function countCrossings(routes: Record<string, Vec[]>): number {
  const ids = Object.keys(routes).sort();
  let n = 0;
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) n += crossingsBetween(routes[ids[i]], routes[ids[j]]);
  }
  return n;
}

/** One connector, reduced to the straight chord the reduction pass reasons on. */
export interface ChordEnd {
  /** face bucket this end is slotted into — ends in different buckets never swap */
  group: string;
  /** rank inside the bucket; the permutation this pass searches over */
  rank: number;
  /** the attachment point implied by `rank`, supplied by the caller */
  point: (rank: number) => Vec;
}
export interface Chord { id: string; from: ChordEnd; to: ChordEnd }

const chordSegs = (chords: Chord[]): XSeg[] =>
  chords.map((c) => ({ a: c.from.point(c.from.rank), b: c.to.point(c.to.rank) }));

/** Crossings of the straight-chord proxy — the objective `reduceCrossings` minimises. */
export function chordCrossings(chords: Chord[]): number {
  const segs = chordSegs(chords);
  let n = 0;
  for (let i = 0; i < segs.length; i++) {
    for (let j = i + 1; j < segs.length; j++) if (segmentsCross(segs[i], segs[j])) n++;
  }
  return n;
}

/** Result of a reduction pass — the numbers are what the tests assert on. */
export interface ReduceResult { before: number; after: number; swaps: number }

/**
 * Local search over slot permutations: repeatedly swap two ends that share a
 * face and keep the swap when the chord-crossing count strictly drops.
 *
 * Why chords and not the real routes: re-running the lattice search inside the
 * inner loop would cost more than the whole render, and the chord is what
 * actually decides the crossing — an orthogonal route between two points
 * crosses another one almost exactly when their chords do. Strict improvement
 * plus a fixed visiting order makes the outcome deterministic, and because the
 * pass only permutes ranks it can never produce a path that enters a shape.
 */
export function reduceCrossings(chords: Chord[], maxRounds = 4): ReduceResult {
  const before = chordCrossings(chords);
  if (!before || chords.length < 2) return { before, after: before, swaps: 0 };

  // ends grouped by face, in a fixed order
  const buckets = new Map<string, { end: ChordEnd }[]>();
  for (const c of [...chords].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    for (const end of [c.from, c.to]) {
      const list = buckets.get(end.group) ?? [];
      list.push({ end });
      buckets.set(end.group, list);
    }
  }
  const keys = [...buckets.keys()].sort();

  let cur = before, swaps = 0;
  for (let round = 0; round < maxRounds; round++) {
    let improved = false;
    for (const k of keys) {
      const list = buckets.get(k)!;
      if (list.length < 2) continue;
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          const a = list[i].end, b = list[j].end;
          if (a.rank === b.rank) continue;
          const ar = a.rank, br = b.rank;
          a.rank = br; b.rank = ar;
          const now = chordCrossings(chords);
          if (now < cur) { cur = now; swaps++; improved = true; }
          else { a.rank = ar; b.rank = br; }
        }
      }
    }
    if (!improved) break;
  }
  return { before, after: cur, swaps };
}
