/**
 * Edge bundling.
 *
 * The graph router already pushes two connectors off one another when they
 * would be drawn on the same line, but it does it pair by pair: five routes
 * sharing a corridor come out at whatever spacings the pairwise shove
 * happened to produce. A bundle is the corridor treated as one object — every
 * run in it re-seated on an evenly spaced lane, in a stable order, so the
 * group reads as a ribbon instead of as five near-misses.
 *
 * Nothing here can break the no-penetration guarantee: a lane move is applied
 * to a copy and rolled back unless the copy is still clear of every shape.
 */
import { LANE_PITCH } from './overlap.ts';
import type { Vec, Rect } from '../engine/types';
import { pathIsClear, inflateRect } from '../engine/router.ts';

/** Lane separation inside a bundle: the router's own `LANE_PITCH`. */
export const BUNDLE_PITCH = LANE_PITCH;
/** How far apart two runs can be and still count as sharing a corridor. */
const CORRIDOR_W = 30;
/** A run shorter than this is a jog, not a lane. */
const MIN_RUN = 26;
/** Two runs must share at least this much span to be in the same bundle. */
const MIN_OVERLAP = 20;
/** A move that would shrink a neighbouring run below this is refused. */
const MIN_NEIGHBOUR = 3;

export interface Run {
  id: string;
  /** segment between points[index] and points[index+1] */
  index: number;
  axis: 'h' | 'v';
  /** the constant coordinate — y for a horizontal run, x for a vertical one */
  c: number;
  lo: number; hi: number;
}

/**
 * Interior runs only. The first and last segments of a route are welded to a
 * port: shifting one tears the connector off the shape it is attached to.
 */
export function interiorRuns(id: string, pts: Vec[], minRun = MIN_RUN): Run[] {
  const out: Run[] = [];
  for (let i = 1; i + 2 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1];
    const dx = Math.abs(b.x - a.x), dy = Math.abs(b.y - a.y);
    if (Math.max(dx, dy) < minRun) continue;
    if (Math.min(dx, dy) > 0.6) continue;              // not axis-aligned
    out.push(dx >= dy
      ? { id, index: i, axis: 'h', c: a.y, lo: Math.min(a.x, b.x), hi: Math.max(a.x, b.x) }
      : { id, index: i, axis: 'v', c: a.x, lo: Math.min(a.y, b.y), hi: Math.max(a.y, b.y) });
  }
  return out;
}

const overlaps = (a: Run, b: Run) => Math.min(a.hi, b.hi) - Math.max(a.lo, b.lo) > MIN_OVERLAP;

/**
 * Group runs into corridors by transitive "same axis, within CORRIDOR_W, and
 * genuinely overlapping". Transitive closure rather than a fixed quantisation
 * grid: bucketing by `round(c / pitch)` splits a bundle in half whenever it
 * straddles a bucket boundary, which is exactly where the ugliest overlaps sat.
 */
export function corridorsOf(runs: Run[]): Run[][] {
  const sorted = [...runs].sort((p, q) =>
    (p.axis < q.axis ? -1 : p.axis > q.axis ? 1 : 0) || (p.c - q.c) ||
    (p.id < q.id ? -1 : p.id > q.id ? 1 : 0) || (p.index - q.index));
  const parent = sorted.map((_, i) => i);
  const find = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      const a = sorted[i], b = sorted[j];
      if (a.axis !== b.axis) break;
      if (b.c - a.c > CORRIDOR_W) break;               // sorted by c: nothing further can match
      if (a.id === b.id || !overlaps(a, b)) continue;
      parent[find(i)] = find(j);
    }
  }
  const byRoot = new Map<number, Run[]>();
  for (let i = 0; i < sorted.length; i++) {
    const r = find(i);
    (byRoot.get(r) ?? byRoot.set(r, []).get(r)!).push(sorted[i]);
  }
  return [...byRoot.values()].filter((g) => new Set(g.map((r) => r.id)).size > 1)
    .sort((a, b) => (a[0].axis < b[0].axis ? -1 : a[0].axis > b[0].axis ? 1 : 0) || (a[0].c - b[0].c));
}

/**
 * Which way a run's end turns: -1 toward lower c (left / up), +1 toward
 * higher, 0 when it does not (the route ends there).
 */
function endTurns(r: Run, pts: Vec[]): { t: number; turn: number }[] {
  const k = r.axis === 'v' ? 'x' : 'y', along = r.axis === 'v' ? 'y' : 'x';
  const out: { t: number; turn: number }[] = [];
  for (const [end, nb] of [[r.index, r.index - 1], [r.index + 1, r.index + 2]] as const) {
    const q = pts[nb];
    if (!q) continue;
    const d = q[k] - pts[end][k];
    out.push({ t: pts[end][along], turn: Math.abs(d) < 0.5 ? 0 : Math.sign(d) });
  }
  return out;
}

/**
 * Crossings between two lanes of one corridor when `a` takes the lower lane:
 * an end of `a` inside `b`'s span that turns toward `b` crosses it, and so
 * does an end of `b` inside `a`'s span that turns toward `a`.
 */
function laneCost(a: Run, ea: { t: number; turn: number }[], b: Run, eb: { t: number; turn: number }[]): number {
  let c = 0;
  for (const e of ea) if (e.turn > 0 && e.t > b.lo + 0.5 && e.t < b.hi - 0.5) c++;
  for (const e of eb) if (e.turn < 0 && e.t > a.lo + 0.5 && e.t < a.hi - 0.5) c++;
  return c;
}

/**
 * The lanes of a corridor in the order that crosses least (P14): a run whose
 * route turns off toward the far side of the corridor takes the lane on that
 * side, so its turn does not cut the others. Adjacent swaps from the order
 * the lanes already have, kept only when they remove a crossing, so a
 * corridor with nothing to gain keeps its order exactly.
 */
function crossingOrder(lanes: Run[], routes: Record<string, Vec[]>): Run[] {
  const ends = new Map(lanes.map((r) => [r, endTurns(r, routes[r.id])]));
  const order = [...lanes];
  for (let pass = 0; pass < order.length * order.length; pass++) {
    let swapped = false;
    for (let i = 0; i + 1 < order.length; i++) {
      const a = order[i], b = order[i + 1];
      const keep = laneCost(a, ends.get(a)!, b, ends.get(b)!);
      const flip = laneCost(b, ends.get(b)!, a, ends.get(a)!);
      if (flip < keep) { order[i] = b; order[i + 1] = a; swapped = true; }
    }
    if (!swapped) break;
  }
  return order;
}

export interface BundleReport {
  corridors: number;
  /** runs that were re-seated onto a lane */
  bundled: number;
  /** moves refused because they would have driven a route into a shape */
  refused: number;
  /** RMS error of adjacent lane gaps against the pitch, over every corridor */
  spacingRms: number;
}

/** Adjacent-gap RMS error against `pitch` — the "evenly spaced" claim, as a number. */
export function spacingRms(routes: Record<string, Vec[]>, pitch = BUNDLE_PITCH): number {
  const runs: Run[] = [];
  for (const id of Object.keys(routes).sort()) runs.push(...interiorRuns(id, routes[id]));
  let sum = 0, n = 0;
  for (const group of corridorsOf(runs)) {
    const cs = [...new Set(group.map((r) => r.c))].sort((a, b) => a - b);
    for (let i = 1; i < cs.length; i++) { const e = cs[i] - cs[i - 1] - pitch; sum += e * e; n++; }
  }
  return n ? Math.sqrt(sum / n) : 0;
}

/**
 * Re-seat every corridor's runs on evenly spaced lanes, centred on where the
 * corridor already is so the bundle does not migrate across the page.
 *
 * `verify` supplies, per edge, the shapes that route must not touch (its own
 * two endpoint shapes are excluded by the caller — a finished route has to
 * reach them). `frozen` names edges whose geometry is deliberately shared,
 * i.e. the members of a bus trunk, which must NOT be pushed apart.
 */
export function bundleRoutes(
  routes: Record<string, Vec[]>,
  verify: (id: string) => Rect[],
  opts: { pitch?: number; frozen?: ReadonlySet<string> } = {},
): BundleReport {
  const pitch = opts.pitch ?? BUNDLE_PITCH;
  const frozen = opts.frozen ?? new Set<string>();
  const runs: Run[] = [];
  for (const id of Object.keys(routes).sort()) {
    if (frozen.has(id)) continue;
    runs.push(...interiorRuns(id, routes[id]));
  }
  const groups = corridorsOf(runs);
  let bundled = 0, refused = 0;

  for (const group of groups) {
    // one lane per edge: an edge with two runs in the same corridor keeps its
    // longest, otherwise it would be handed two different lanes and zig-zag
    const byEdge = new Map<string, Run>();
    for (const r of group) {
      const prev = byEdge.get(r.id);
      if (!prev || r.hi - r.lo > prev.hi - prev.lo) byEdge.set(r.id, r);
    }
    let lanes = [...byEdge.values()].sort((a, b) => (a.c - b.c) || (a.id < b.id ? -1 : 1));
    if (lanes.length < 2) continue;
    lanes = crossingOrder(lanes, routes);
    const mid = lanes.reduce((s, r) => s + r.c, 0) / lanes.length;
    for (let i = 0; i < lanes.length; i++) {
      const r = lanes[i];
      const target = mid + (i - (lanes.length - 1) / 2) * pitch;
      const d = target - r.c;
      if (Math.abs(d) < 0.01) continue;
      const pts = routes[r.id];
      const moved = pts.map((p) => ({ ...p }));
      if (r.axis === 'h') { moved[r.index].y += d; moved[r.index + 1].y += d; }
      else { moved[r.index].x += d; moved[r.index + 1].x += d; }
      // A lane move lengthens one neighbour and shortens the other; if the
      // short one collapses the route gains a hairline kink instead of a bend.
      const nb = (i0: number, i1: number) =>
        Math.hypot(moved[i1].x - moved[i0].x, moved[i1].y - moved[i0].y);
      if (nb(r.index - 1, r.index) < MIN_NEIGHBOUR || nb(r.index + 1, r.index + 2) < MIN_NEIGHBOUR) {
        refused++; continue;
      }
      if (!pathIsClear(moved, verify(r.id).map((o) => inflateRect(o, 1)), 1)) { refused++; continue; }
      routes[r.id] = moved;
      bundled++;
    }
  }
  return { corridors: groups.length, bundled, refused, spacingRms: spacingRms(routes, pitch) };
}
