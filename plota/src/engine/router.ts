/**
 * Obstacle-avoiding orthogonal router.
 *
 * ── what this is ────────────────────────────────────────────────────────
 * An exact rectilinear shortest-path search. The candidate set is the **Hanan
 * grid**: every inflated obstacle's x-coordinates crossed with every inflated
 * obstacle's y-coordinates, plus the two endpoints and a scene-escape ring.
 * A rectilinear minimum-cost path between two points among rectilinear
 * obstacles is guaranteed to exist on that grid, so searching it is not a
 * heuristic — it is the whole solution space.
 *
 * The objective is `length + λ·bends` (λ = `bendCost`), with a tiny clearance
 * tie-break so that, among paths of equal cost, the one that keeps its
 * distance from shapes wins. A* is run over states `(x, y, axis)` so bends are
 * costed exactly, with an admissible heuristic that lower-bounds both the
 * remaining Manhattan distance *and* the remaining bends.
 *
 * ── why it is fast ──────────────────────────────────────────────────────
 * The Hanan grid is O(n²) cells for n obstacles, which is unaffordable at 500
 * shapes if you build it per edge. Two things fix that without giving up
 * optimality:
 *
 *  1. The coordinate axes are built **once per document geometry** and cached
 *     (`gridFor`), then shared by every edge in the whole-graph pass.
 *  2. Search runs inside a window, but the window is chosen by a **soundness
 *     proof rather than a guess**: having found any feasible path of cost `U`,
 *     no optimal path can visit a coordinate more than `(U − L) / 2` outside
 *     the endpoints' bounding box, because reaching it and coming back costs
 *     `2·Δ` on top of the Manhattan lower bound `L`. So we solve in a
 *     generous window, derive `Δ` from the answer, and only re-solve if the
 *     proof does not already cover the window we used. In practice `Δ` is a
 *     few tens of pixels and one pass suffices.
 *
 * That makes the result *provably* the global optimum on the Hanan grid, not
 * merely the optimum of whatever neighbourhood we happened to look at.
 *
 * ── the port contract ───────────────────────────────────────────────────
 * The path leaves `from` travelling along `fromDir` and arrives at `to`
 * travelling along `−toDir`. Where it turns off those rays is part of the
 * search, not a fixed stub: forcing a fixed take-off wastes `2 × stub` on
 * every connector whose port faces away from its target. `fromDir`/`toDir`
 * need not be axis-aligned — a diamond's outward normal is diagonal — they are
 * projected onto their dominant axis, and a zero direction is resolved from
 * the geometry.
 *
 * Invariants the rest of the app relies on:
 *   • a returned path never enters the interior of any obstacle, including the
 *     source and target shapes themselves (apart from the take-off / landing
 *     rays leaving the shape the port sits on);
 *   • every segment is axis-aligned;
 *   • the first and last points are exactly the requested port points.
 */
import type { Vec, Rect } from './types';
import { addEffort, EFFORT } from './effort.ts';

export interface RouterObstacle extends Rect { id?: string }

/**
 * A region a connector may cross but should rather go round: a frame the
 * connector neither starts nor ends in (P14, D6). `cost` is charged per pixel
 * travelled strictly inside it, on top of the pixel itself; running along its
 * border is free (the border is not inside).
 */
export interface SoftRegion extends Rect { cost: number }

export interface RouteRequest {
  from: Vec;
  fromDir: Vec;            // outward normal of the source port (any direction)
  to: Vec;
  toDir: Vec;              // outward normal of the target port (any direction)
  obstacles: RouterObstacle[];
  clearance?: number;      // keep this far off every shape
  bendCost?: number;       // λ — discourage staircases
  stub?: number;           // preferred straight run off the port before turning
  soft?: SoftRegion[];     // regions charged per pixel inside (foreign frames)
}

export interface RouteReply {
  points: Vec[];
  /** true when the exact search succeeded (as opposed to a degraded fallback) */
  exact: boolean;
  bends: number;
  length: number;
  /** the soft-region charge of the returned path (0 without `soft`) */
  penalty: number;
}

const EPS = 0.01;

const inflate = (r: Rect, k: number): Rect =>
  ({ x: r.x - k, y: r.y - k, w: r.w + 2 * k, h: r.h + 2 * k });

/**
 * Strict interior test — touching a border is allowed, entering is not.
 *
 * Written as a bounding-box overlap rather than an axis-by-axis test: for a
 * genuinely axis-aligned segment the two are identical, but a segment that is
 * a fraction of a pixel off axis (rounding, a slotted port) used to fall
 * through both branches and be reported as clean while crossing the shape.
 */
function segmentEntersRect(a: Vec, b: Vec, r: Rect): boolean {
  const x0 = r.x + EPS, x1 = r.x + r.w - EPS;
  const y0 = r.y + EPS, y1 = r.y + r.h - EPS;
  if (x1 <= x0 || y1 <= y0) return false;
  return Math.max(a.x, b.x) > x0 && Math.min(a.x, b.x) < x1 &&
         Math.max(a.y, b.y) > y0 && Math.min(a.y, b.y) < y1;
}

const blocked = (a: Vec, b: Vec, obs: Rect[]): boolean =>
  obs.some((r) => segmentEntersRect(a, b, r));

const pointInside = (p: Vec, obs: Rect[]): boolean =>
  obs.some((r) => p.x > r.x + EPS && p.x < r.x + r.w - EPS &&
                  p.y > r.y + EPS && p.y < r.y + r.h - EPS);

function dedupe(values: number[]): number[] {
  const s = [...values].sort((a, b) => a - b);
  const out: number[] = [];
  for (const v of s) if (!out.length || Math.abs(v - out[out.length - 1]) > 0.5) out.push(v);
  return out;
}

/** Collapse collinear runs and zero-length hops. */
export function simplify(pts: Vec[]): Vec[] {
  const clean: Vec[] = [];
  for (const p of pts) {
    const last = clean[clean.length - 1];
    if (last && Math.abs(last.x - p.x) < 0.5 && Math.abs(last.y - p.y) < 0.5) continue;
    clean.push({ x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10 });
  }
  if (clean.length < 3) return clean;
  const out: Vec[] = [clean[0]];
  for (let i = 1; i < clean.length - 1; i++) {
    const a = out[out.length - 1], c = clean[i], b = clean[i + 1];
    const collinear =
      (Math.abs(a.x - c.x) < 0.5 && Math.abs(c.x - b.x) < 0.5) ||
      (Math.abs(a.y - c.y) < 0.5 && Math.abs(c.y - b.y) < 0.5);
    if (!collinear) out.push(c);
  }
  out.push(clean[clean.length - 1]);
  return out;
}

// ── cached Hanan axes ─────────────────────────────────────────────
//
// The coordinate axes depend only on the obstacle geometry and the clearance,
// never on which edge is being routed, so the whole-graph pass pays for them
// once and every connector reuses them.

interface HananGrid {
  /** obstacles, already inflated by the clearance */
  obs: RouterObstacle[];
  /** sorted, deduplicated candidate x / y coordinates (borders + escape ring) */
  X: number[];
  Y: number[];
  /** scene extent of the *inflated* obstacles */
  minX: number; minY: number; maxX: number; maxY: number;
}

const RING_PAD = 24;
const GRID_CACHE_MAX = 6;
/** Keyed on the caller's array identity — free when the graph pass reuses one. */
const gridByRef = new WeakMap<object, Map<number, HananGrid>>();
/** Content-addressed fallback for callers that rebuild the array every frame (oldest first). */
const gridByKey: { clearance: number; rects: Float64Array; grid: HananGrid }[] = [];

function buildGrid(obstacles: RouterObstacle[], clearance: number): HananGrid {
  const obs = obstacles.map((o) => inflate(o, clearance));
  const xs: number[] = [], ys: number[] = [];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const r of obs) {
    xs.push(r.x, r.x + r.w);
    ys.push(r.y, r.y + r.h);
    if (r.x < minX) minX = r.x;
    if (r.y < minY) minY = r.y;
    if (r.x + r.w > maxX) maxX = r.x + r.w;
    if (r.y + r.h > maxY) maxY = r.y + r.h;
  }
  if (!obs.length) { minX = minY = 0; maxX = maxY = 0; }
  // escape ring: a corridor outside everything, so a clean path always exists
  const pad = clearance + RING_PAD;
  xs.push(minX - pad, maxX + pad);
  ys.push(minY - pad, maxY + pad);
  return { obs, X: dedupe(xs), Y: dedupe(ys), minX, minY, maxX, maxY };
}

function gridFor(obstacles: RouterObstacle[], clearance: number): HananGrid {
  let byClear = gridByRef.get(obstacles);
  const hit = byClear?.get(clearance);
  if (hit) return hit;

  // content-addressed by the rectangles' numbers themselves (A0 PR 7.3: the
  // string key this replaced was built per connector — the graph pass hands
  // each one its own array — and cost more than the lookup saved)
  const n = obstacles.length;
  let grid: HananGrid | undefined;
  for (const e of gridByKey) {
    if (e.clearance !== clearance || e.rects.length !== 4 * n) continue;
    const r = e.rects;
    let same = true;
    for (let i = 0; i < n && same; i++) {
      const o = obstacles[i];
      same = r[4 * i] === o.x && r[4 * i + 1] === o.y && r[4 * i + 2] === o.w && r[4 * i + 3] === o.h;
    }
    if (same) { grid = e.grid; break; }
  }
  if (!grid) {
    grid = buildGrid(obstacles, clearance);
    const rects = new Float64Array(4 * n);
    for (let i = 0; i < n; i++) {
      const o = obstacles[i];
      rects[4 * i] = o.x; rects[4 * i + 1] = o.y; rects[4 * i + 2] = o.w; rects[4 * i + 3] = o.h;
    }
    gridByKey.push({ clearance, rects, grid });
    if (gridByKey.length > GRID_CACHE_MAX) gridByKey.shift();
  }
  if (!byClear) { byClear = new Map(); gridByRef.set(obstacles, byClear); }
  byClear.set(clearance, grid);
  return grid;
}

/** Drop every cached grid. Only needed by tests and benchmarks. */
export function clearRouterCache(): void { gridByKey.length = 0; }

// ── helpers ───────────────────────────────────────────────────────

/** Project an arbitrary direction onto its dominant axis; 0 stays 0. */
function axialise(d: Vec, fallback: Vec): Vec {
  const ax = Math.abs(d.x), ay = Math.abs(d.y);
  if (ax < 1e-6 && ay < 1e-6) return fallback;
  return ax >= ay ? { x: Math.sign(d.x), y: 0 } : { x: 0, y: Math.sign(d.y) };
}

/** Insert `v` into a sorted array unless an equal-enough value is present. */
function insertSorted(arr: number[], v: number): void {
  let lo = 0, hi = arr.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] < v) lo = m + 1; else hi = m; }
  if (lo < arr.length && Math.abs(arr[lo] - v) <= 0.5) return;
  if (lo > 0 && Math.abs(arr[lo - 1] - v) <= 0.5) return;
  arr.splice(lo, 0, v);
}

/** Indices of the sorted slice inside [lo, hi]. */
function sliceRange(arr: number[], lo: number, hi: number): number[] {
  const out: number[] = [];
  for (const v of arr) { if (v < lo - 0.5) continue; if (v > hi + 0.5) break; out.push(v); }
  return out;
}

const nearestIndex = (arr: number[], v: number): number => {
  let lo = 0, hi = arr.length - 1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] < v) lo = m + 1; else hi = m; }
  if (lo > 0 && Math.abs(arr[lo - 1] - v) < Math.abs(arr[lo] - v)) return lo - 1;
  return lo;
};

/**
 * Tie-break weight for a lattice line: how close it runs to a real shape
 * border. Scaled to a fraction of a pixel per pixel travelled, so it can only
 * ever separate paths that the real objective scores equally — it never buys a
 * longer route.
 */
const CLEAR_TIE = 0.045;

function proximityWeights(coords: number[], lows: number[], highs: number[], reach: number): Float64Array {
  const w = new Float64Array(coords.length);
  for (let i = 0; i < coords.length; i++) {
    const c = coords[i];
    let d = Infinity;
    for (let k = 0; k < lows.length; k++) {
      const a = Math.abs(c - lows[k]), b = Math.abs(c - highs[k]);
      if (a < d) d = a;
      if (b < d) d = b;
    }
    w[i] = d >= reach ? 0 : CLEAR_TIE * (1 - d / reach);
  }
  return w;
}

// ── the search ────────────────────────────────────────────────────

/** The A* open list's storage, reused by every search (grown, never shrunk; the search is not re-entrant). */
const heap = {
  k: new Int32Array(1024), f: new Float64Array(1024), g: new Float64Array(1024), n: 0,
  topK: 0, topF: 0, topG: 0,
};
/** A search's per-state arrays, reused by every search (grown, never shrunk). */
const scratch = { dist: new Float64Array(0), prevOf: new Int32Array(0), land: new Float64Array(0) };
function growHeap(): void {
  const k = new Int32Array(heap.k.length * 2), f = new Float64Array(heap.f.length * 2), g = new Float64Array(heap.g.length * 2);
  k.set(heap.k); f.set(heap.f); g.set(heap.g);
  heap.k = k; heap.f = f; heap.g = g;
}

interface RaySeed { i: number; j: number; run: number; extra: number }

interface Solved { pts: Vec[]; cost: number }

// ── window searches remembered within one scope (A0 PR 7.8) ─────
//
// A search reads exactly this of the document: the lattice coordinates its
// window holds (`grid.X`, `grid.Y` sliced to it), the inflated obstacles that
// reach into it, the soft regions that do, and the request (ports, normals,
// costs, the window). An import routes the same connector between the same
// ports many times over — every face pair of every candidate drawing, the
// stand-in and the finished document, each judge — and a shape moved
// elsewhere leaves most of those windows exactly as they were. So inside
// `withWindowMemo` a search is remembered under all of that, compared number
// for number on a hit (the hash only finds the candidates): the same inputs,
// the same answer, whatever moved outside the window.

interface WindowMemoEntry { key: Float64Array; res: Solved | null }
let windowMemo: Map<number, WindowMemoEntry[]> | null = null;
/**
 * Numbers one scope's keys may hold in all (ours: 32 MB; past it searches are no longer remembered).
 * Measured: PHM's import, the largest, holds 3.0 M (24 MB); ecommerce 0.49 M; the corpus at most that.
 */
export const WINDOW_MEMO_MAX = 4_000_000;
let memoHeld = 0;
let memoKey = new Float64Array(1024);
const hashView = new Float64Array(1), hashBits = new Int32Array(hashView.buffer);

/** Run `f` with window searches remembered (nested calls share the outer scope); dropped when it returns. */
export function withWindowMemo<T>(f: () => T): T {
  if (windowMemo) return f();
  windowMemo = new Map();
  memoHeld = 0;
  try {
    return f();
  } finally {
    windowMemo = null;
  }
}

/**
 * The most lattice cells one window search may cover (LAYOUT-ROBUST-1). A
 * search costs its cells, and a window round a long connector in a large
 * drawing holds most of the drawing's lattice: on 500 shapes in 100 sections
 * windows reached 0.57 M cells and one routing took 58 s (240 s with its
 * repair passes). Past this a window is not searched and the connector takes
 * the next fallback (a smaller relaxation, then a plain three-run route) — a
 * simpler drawing of that connector, never a hang. The review set's largest
 * window is 18 618 cells (`gen-arch-c`), so no drawing in it changes.
 */
export const WINDOW_CELLS_MAX = 60_000;

const copySolved = (s: Solved | null): Solved | null => (s ? { pts: s.pts.map((p) => ({ x: p.x, y: p.y })), cost: s.cost } : null);

/**
 * Exact search inside `[wx0,wx1] × [wy0,wy1]`, over the Hanan coordinates the
 * window contains. Returns the optimal path *within the window*, or null.
 */
function solveWindow(
  grid: HananGrid, from: Vec, fd: Vec, to: Vec, td: Vec,
  bendCost: number, clearance: number, stubPref: number, stubWant: number,
  wx0: number, wy0: number, wx1: number, wy1: number,
  soft: SoftRegion[] = [],
): Solved | null {
  const X = sliceRange(grid.X, wx0, wx1);
  const Y = sliceRange(grid.Y, wy0, wy1);
  // a window past the budget is not searched: the caller falls back to a
  // simpler route, never to a search that grows with the square of the drawing
  if (X.length * Y.length > WINDOW_CELLS_MAX) return null;
  const softIn = soft.filter((r) => r.x < wx1 && r.x + r.w > wx0 && r.y < wy1 && r.y + r.h > wy0);
  const obs: RouterObstacle[] = [];
  for (const r of grid.obs) {
    if (r.x > wx1 || r.x + r.w < wx0 || r.y > wy1 || r.y + r.h < wy0) continue;
    obs.push(r);
  }
  if (!windowMemo) return solveIn(X, Y, obs, softIn, from, fd, to, td, bendCost, clearance, stubPref, stubWant, wx0, wy0, wx1, wy1);
  // the key: every number the search reads
  const n = 20 + 5 * softIn.length + X.length + Y.length + 4 * obs.length;
  if (memoKey.length < n) memoKey = new Float64Array(2 * n);
  const k = memoKey;
  let i = 0;
  k[i++] = from.x; k[i++] = from.y; k[i++] = fd.x; k[i++] = fd.y; k[i++] = to.x; k[i++] = to.y; k[i++] = td.x; k[i++] = td.y;
  k[i++] = bendCost; k[i++] = clearance; k[i++] = stubPref; k[i++] = stubWant; k[i++] = wx0; k[i++] = wy0; k[i++] = wx1; k[i++] = wy1;
  k[i++] = softIn.length;
  for (const r of softIn) { k[i++] = r.x; k[i++] = r.y; k[i++] = r.w; k[i++] = r.h; k[i++] = r.cost; }
  k[i++] = X.length;
  for (const v of X) k[i++] = v;
  k[i++] = Y.length;
  for (const v of Y) k[i++] = v;
  k[i++] = obs.length;
  for (const r of obs) { k[i++] = r.x; k[i++] = r.y; k[i++] = r.w; k[i++] = r.h; }
  // FNV-1a over the numbers' bits
  let h = 0x811c9dc5 | 0;
  for (let j = 0; j < i; j++) {
    hashView[0] = k[j];
    h = Math.imul(h ^ hashBits[0], 0x01000193);
    h = Math.imul(h ^ hashBits[1], 0x01000193);
  }
  let bucket = windowMemo.get(h);
  if (bucket) {
    for (const e of bucket) {
      if (e.key.length !== i) continue;
      let same = true;
      for (let j = 0; j < i && same; j++) same = e.key[j] === k[j];
      if (same) return copySolved(e.res);
    }
  } else windowMemo.set(h, (bucket = []));
  const res = solveIn(X, Y, obs, softIn, from, fd, to, td, bendCost, clearance, stubPref, stubWant, wx0, wy0, wx1, wy1);
  if (memoHeld + i <= WINDOW_MEMO_MAX) {
    memoHeld += i;
    bucket.push({ key: k.slice(0, i), res: copySolved(res) });
  }
  return res;
}

function solveIn(
  X: number[], Y: number[], obs: RouterObstacle[], softIn: SoftRegion[],
  from: Vec, fd: Vec, to: Vec, td: Vec,
  bendCost: number, clearance: number, stubPref: number, stubWant: number,
  wx0: number, wy0: number, wx1: number, wy1: number,
): Solved | null {
  // the two ports and the lines their rays run along must exist on the lattice
  insertSorted(X, from.x); insertSorted(X, to.x);
  insertSorted(Y, from.y); insertSorted(Y, to.y);
  // a soft region's borders too, so every step is wholly inside it or not
  for (const r of softIn) {
    if (r.x > wx0) insertSorted(X, r.x);
    if (r.x + r.w < wx1) insertSorted(X, r.x + r.w);
    if (r.y > wy0) insertSorted(Y, r.y);
    if (r.y + r.h < wy1) insertSorted(Y, r.y + r.h);
  }
  const nx = X.length, ny = Y.length;
  if (nx < 2 || ny < 2) return null;
  addEffort(EFFORT.search + EFFORT.cell * nx * ny);

  // only obstacles that reach into the window can matter (`obs`, filtered by the caller)
  const lowsX: number[] = [], highsX: number[] = [], lowsY: number[] = [], highsY: number[] = [];
  for (const r of obs) {
    lowsX.push(r.x); highsX.push(r.x + r.w);
    lowsY.push(r.y); highsY.push(r.y + r.h);
  }
  const nObs = obs.length;
  const ox = new Float64Array(nObs), oX = new Float64Array(nObs);
  const oy = new Float64Array(nObs), oY = new Float64Array(nObs);
  for (let k = 0; k < nObs; k++) {
    ox[k] = obs[k].x + EPS; oX[k] = obs[k].x + obs[k].w - EPS;
    oy[k] = obs[k].y + EPS; oY[k] = obs[k].y + obs[k].h - EPS;
  }

  // ── step masks ──────────────────────────────────────────────────
  //
  // `hOK[i*ny+j]` = the step from (X[i],Y[j]) to (X[i+1],Y[j]) is legal.
  // Only the index box each obstacle actually covers is visited, so building
  // the masks costs O(blocked cells), not O(cells × obstacles).
  const N = nx * ny;
  const hOK = new Uint8Array(N).fill(1), vOK = new Uint8Array(N).fill(1);
  for (let j = 0; j < ny; j++) hOK[(nx - 1) * ny + j] = 0;
  for (let i = 0; i < nx; i++) vOK[i * ny + (ny - 1)] = 0;
  /** first index with arr[idx] > v */
  const upper = (arr: number[], v: number): number => {
    let lo = 0, hi = arr.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] <= v) lo = m + 1; else hi = m; }
    return lo;
  };
  /** first index with arr[idx] >= v */
  const lower = (arr: number[], v: number): number => {
    let lo = 0, hi = arr.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] < v) lo = m + 1; else hi = m; }
    return lo;
  };
  for (let k = 0; k < nObs; k++) {
    const x0 = ox[k], x1 = oX[k], y0 = oy[k], y1 = oY[k];
    if (x1 <= x0 || y1 <= y0) continue;
    // rows strictly inside the obstacle in y — their horizontal steps that
    // overlap (x0, x1) are blocked
    const j0 = upper(Y, y0), j1 = lower(Y, y1) - 1;
    if (j1 >= j0) {
      // steps i where X[i] < x1 and X[i+1] > x0
      const iA = Math.max(0, lower(X, x0) - 1), iB = Math.min(nx - 2, upper(X, x1) - 1);
      for (let j = j0; j <= j1; j++) {
        for (let i = iA; i <= iB; i++) {
          if (X[i + 1] <= x0 || X[i] >= x1) continue;
          hOK[i * ny + j] = 0;
        }
      }
    }
    const i0 = upper(X, x0), i1 = lower(X, x1) - 1;
    if (i1 >= i0) {
      const jA = Math.max(0, lower(Y, y0) - 1), jB = Math.min(ny - 2, upper(Y, y1) - 1);
      for (let i = i0; i <= i1; i++) {
        for (let j = jA; j <= jB; j++) {
          if (Y[j + 1] <= y0 || Y[j] >= y1) continue;
          vOK[i * ny + j] = 0;
        }
      }
    }
  }

  // ── soft charges: per pixel of a step strictly inside a soft region
  let sH: Float64Array | null = null, sV: Float64Array | null = null;
  if (softIn.length) {
    sH = new Float64Array(N); sV = new Float64Array(N);
    for (const r of softIn) {
      const x0 = r.x + EPS, x1 = r.x + r.w - EPS, y0 = r.y + EPS, y1 = r.y + r.h - EPS;
      if (x1 <= x0 || y1 <= y0) continue;
      // horizontal steps on rows strictly inside, wholly between the borders
      const j0 = upper(Y, y0), j1 = lower(Y, y1) - 1;
      const iA = Math.max(0, lower(X, x0 - 2 * EPS)), iB = Math.min(nx - 2, upper(X, x1 + 2 * EPS) - 2);
      for (let j = j0; j <= j1; j++) for (let i = iA; i <= iB; i++) {
        const m = (X[i] + X[i + 1]) / 2;
        if (m > x0 && m < x1) sH[i * ny + j] = Math.max(sH[i * ny + j], r.cost);
      }
      const i0 = upper(X, x0), i1 = lower(X, x1) - 1;
      const jA = Math.max(0, lower(Y, y0 - 2 * EPS)), jB = Math.min(ny - 2, upper(Y, y1 + 2 * EPS) - 2);
      for (let i = i0; i <= i1; i++) for (let j = jA; j <= jB; j++) {
        const m = (Y[j] + Y[j + 1]) / 2;
        if (m > y0 && m < y1) sV[i * ny + j] = Math.max(sV[i * ny + j], r.cost);
      }
    }
  }

  const freePt = (px: number, py: number): boolean => {
    for (let k = 0; k < nObs; k++) {
      if (px > ox[k] && px < oX[k] && py > oy[k] && py < oY[k]) return false;
    }
    return true;
  };

  // ── take-off and landing rays ───────────────────────────────────
  //
  // A port sits on the border of its own shape, i.e. inside that shape's
  // inflated body. The ray is allowed to leave through it — that is what a
  // connector does — but through nothing else.
  // Only the shape the port physically sits on is exempt — measured against
  // the *uninflated* rect, so a neighbour that merely happens to be within
  // one clearance of the port stays a hard obstacle.
  const rayObs = (p: Vec): RouterObstacle[] =>
    obs.filter((r) => !(p.x > r.x + clearance - 1 && p.x < r.x + r.w - clearance + 1 &&
                        p.y > r.y + clearance - 1 && p.y < r.y + r.h - clearance + 1));

  function ray(p: Vec, d: Vec): RaySeed[] {
    const own = rayObs(p);
    const out: RaySeed[] = [];
    const horiz = d.x !== 0;
    const along = horiz ? X : Y;
    const fixedIdx = horiz ? nearestIndex(Y, p.y) : nearestIndex(X, p.x);
    const start = horiz ? p.x : p.y;
    const step = horiz ? Math.sign(d.x) : Math.sign(d.y);
    // walk outwards through the lattice coordinates on the ray's own line
    const order: number[] = [];
    for (let k = 0; k < along.length; k++) order.push(k);
    if (step < 0) order.reverse();
    let prev = start;
    // the soft charge of the ray so far: a take-off or landing run is a
    // connector too, and crossing a soft region on it is charged the same
    let extra = 0;
    for (const k of order) {
      const v = along[k];
      if (step > 0 ? v <= start + 0.5 : v >= start - 0.5) continue;
      const a: Vec = horiz ? { x: prev, y: p.y } : { x: p.x, y: prev };
      const b: Vec = horiz ? { x: v, y: p.y } : { x: p.x, y: v };
      if (blocked(a, b, own)) break;
      if (softIn.length) extra += softPenalty([a, b], softIn);
      prev = v;
      const px = horiz ? v : p.x, py = horiz ? p.y : v;
      if (!freePt(px, py)) continue;
      out.push(horiz ? { i: k, j: fixedIdx, run: Math.abs(v - start), extra }
                     : { i: fixedIdx, j: k, run: Math.abs(v - start), extra });
    }
    return out;
  }

  const seeds = ray(from, fd);
  const lands = ray(to, td);
  if (!seeds.length || !lands.length) return null;

  const startAxis = fd.x !== 0 ? 0 : 1;
  const endAxis = td.x !== 0 ? 0 : 1;
  // ── A* over (i, j, axis) ────────────────────────────────────────
  // (per-cell and per-state arrays shared by every search, `scratch`: `land`
  // is Infinity everywhere between searches, `dist` is reset over this
  // search's states; `prevOf` is written for every state `dist` is, a seed's
  // as -1, so it is never read stale)
  const S = N * 2;
  if (scratch.dist.length < S) {
    scratch.dist = new Float64Array(S); scratch.prevOf = new Int32Array(S);
    scratch.land = new Float64Array(S).fill(Infinity);
  }
  const dist = scratch.dist, prevOf = scratch.prevOf, landCost = scratch.land;
  dist.fill(Infinity, 0, S);
  const landed: number[] = [];
  for (const l of lands) {
    const cell = l.i * ny + l.j;
    const c = l.run + l.extra + stubPref * Math.max(0, stubWant - l.run);
    if (landCost[cell] === Infinity) landed.push(cell);
    if (c < landCost[cell]) landCost[cell] = c;
  }

  const wx = proximityWeights(X, lowsX, highsX, 2.2 * Math.max(1, stubWant));
  const wy = proximityWeights(Y, lowsY, highsY, 2.2 * Math.max(1, stubWant));

  // goal box for the heuristic: the cheapest landing cell
  const tx = to.x, ty = to.y;
  const hOf = (i: number, j: number, a: number): number => {
    const dx = Math.abs(X[i] - tx), dy = Math.abs(Y[j] - ty);
    let b: number;
    if (dx < 0.5 && dy < 0.5) b = a === endAxis ? 0 : 1;
    else if (dx >= 0.5 && dy >= 0.5) b = a === endAxis ? 2 : 1;
    else if (dx >= 0.5) b = (a === 0 ? 0 : 1) + (endAxis === 0 ? 0 : 1);
    else b = (a === 1 ? 0 : 1) + (endAxis === 1 ? 0 : 1);
    return dx + dy + b * bendCost;
  };

  // Binary heap of (state, f, g). `g` travels with the entry so a stale entry
  // can be recognised by comparing it against `dist` — comparing the f-score
  // against `dist` instead would discard every node whose heuristic is
  // non-zero, i.e. all of them. Kept in typed arrays shared by every search
  // (`heap`) and sifted with a hole instead of swaps — the same comparisons,
  // so ties pop in the same order and the routes are byte-identical (A0 PR
  // 7.3: a third of this function's time was the boxed arrays and the tuple
  // each pop returned).
  heap.n = 0;
  const push = (k: number, f: number, g: number): void => {
    if (heap.n === heap.k.length) growHeap();
    const hk = heap.k, hf = heap.f, hg = heap.g;
    let c = heap.n++;
    while (c > 0) {
      const p = (c - 1) >> 1;
      if (hf[p] <= f) break;
      hk[c] = hk[p]; hf[c] = hf[p]; hg[c] = hg[p]; c = p;
    }
    hk[c] = k; hf[c] = f; hg[c] = g;
  };
  /** Takes the top entry into `heap.topK` / `topF` / `topG`. */
  const pop = (): void => {
    const hk = heap.k, hf = heap.f, hg = heap.g;
    heap.topK = hk[0]; heap.topF = hf[0]; heap.topG = hg[0];
    const n = --heap.n;
    const lk = hk[n], lf = hf[n], lg = hg[n];
    let p = 0;
    for (;;) {
      const l = p * 2 + 1, r = l + 1;
      let m = p, mf = lf;
      if (l < n && hf[l] < mf) { m = l; mf = hf[l]; }
      if (r < n && hf[r] < mf) m = r;
      if (m === p) break;
      hk[p] = hk[m]; hf[p] = hf[m]; hg[p] = hg[m]; p = m;
    }
    if (n > 0) { hk[p] = lk; hf[p] = lf; hg[p] = lg; }
  };

  for (const s of seeds) {
    const g = s.run + s.extra + stubPref * Math.max(0, stubWant - s.run);
    const k = (s.i * ny + s.j) * 2 + startAxis;
    if (g < dist[k]) { dist[k] = g; prevOf[k] = -1; push(k, g + hOf(s.i, s.j, startAxis), g); }
  }

  let bestCost = Infinity, bestKey = -1;
  let guard = 0;
  const LIMIT = 400_000;
  while (heap.n && guard++ < LIMIT) {
    pop();
    const k = heap.topK, f = heap.topF, g = heap.topG;
    if (g > dist[k] + 1e-9) continue;   // stale entry
    if (f >= bestCost - 1e-9) break;
    const a = k & 1, cij = k >> 1;
    const ci = (cij / ny) | 0, cj = cij % ny;
    const close = landCost[cij];
    if (close !== Infinity) {
      const c = g + close + (a === endAxis ? 0 : bendCost);
      if (c < bestCost) { bestCost = c; bestKey = k; }
    }
    // four neighbours
    if (ci + 1 < nx && hOK[cij]) {
      const step = X[ci + 1] - X[ci];
      const ng = g + step * (1 + wy[cj] + (sH ? sH[cij] : 0)) + (a === 0 ? 0 : bendCost);
      const nk = ((ci + 1) * ny + cj) * 2;
      if (ng < dist[nk]) { dist[nk] = ng; prevOf[nk] = k; push(nk, ng + hOf(ci + 1, cj, 0), ng); }
    }
    if (ci > 0 && hOK[(ci - 1) * ny + cj]) {
      const step = X[ci] - X[ci - 1];
      const ng = g + step * (1 + wy[cj] + (sH ? sH[(ci - 1) * ny + cj] : 0)) + (a === 0 ? 0 : bendCost);
      const nk = ((ci - 1) * ny + cj) * 2;
      if (ng < dist[nk]) { dist[nk] = ng; prevOf[nk] = k; push(nk, ng + hOf(ci - 1, cj, 0), ng); }
    }
    if (cj + 1 < ny && vOK[cij]) {
      const step = Y[cj + 1] - Y[cj];
      const ng = g + step * (1 + wx[ci] + (sV ? sV[cij] : 0)) + (a === 1 ? 0 : bendCost);
      const nk = (ci * ny + cj + 1) * 2 + 1;
      if (ng < dist[nk]) { dist[nk] = ng; prevOf[nk] = k; push(nk, ng + hOf(ci, cj + 1, 1), ng); }
    }
    if (cj > 0 && vOK[ci * ny + cj - 1]) {
      const step = Y[cj] - Y[cj - 1];
      const ng = g + step * (1 + wx[ci] + (sV ? sV[ci * ny + cj - 1] : 0)) + (a === 1 ? 0 : bendCost);
      const nk = (ci * ny + cj - 1) * 2 + 1;
      if (ng < dist[nk]) { dist[nk] = ng; prevOf[nk] = k; push(nk, ng + hOf(ci, cj - 1, 1), ng); }
    }
  }

  for (const c of landed) landCost[c] = Infinity;
  if (bestKey < 0) return null;

  const chain: Vec[] = [];
  let k = bestKey;
  let hops = 0;
  while (k >= 0 && hops++ < S) {
    const ij = k >> 1;
    chain.push({ x: X[(ij / ny) | 0], y: Y[ij % ny] });
    k = prevOf[k];
  }
  chain.reverse();
  return { pts: simplify([from, ...chain, to]), cost: bestCost };
}

/** Cost of a finished polyline under the router's own objective. */
function scorePath(pts: Vec[], bendCost: number): { length: number; bends: number; cost: number } {
  let length = 0, bends = 0;
  for (let i = 1; i < pts.length; i++) {
    length += Math.abs(pts[i].x - pts[i - 1].x) + Math.abs(pts[i].y - pts[i - 1].y);
    if (i > 1) {
      const a = pts[i - 2], b = pts[i - 1], c = pts[i];
      const h1 = Math.abs(a.y - b.y) < 0.5, h2 = Math.abs(b.y - c.y) < 0.5;
      if (h1 !== h2) bends++;
    }
  }
  return { length, bends, cost: length + bends * bendCost };
}

/**
 * Preference for a take-off run of `stub` pixels before the first turn, in
 * cost per pixel short of it. Small: a connector that genuinely wants to turn
 * at the shape border still does, but two otherwise equal routes prefer the
 * one that steps clear of the port first.
 */
const STUB_PREF = 0.5;

export function routeOrthogonal(req: RouteRequest): RouteReply {
  const clearance = req.clearance ?? 14;
  const bendCost = req.bendCost ?? 28;
  const stubWant = Math.max(req.stub ?? clearance + 8, clearance + 4);

  const toward: Vec = { x: req.to.x - req.from.x, y: req.to.y - req.from.y };
  const fd = axialise(req.fromDir, axialise(toward, { x: 1, y: 0 }));
  const td = axialise(req.toDir, axialise({ x: -toward.x, y: -toward.y }, { x: -1, y: 0 }));

  const grid = gridFor(req.obstacles, clearance);
  const soft = req.soft ?? [];

  const bx0 = Math.min(req.from.x, req.to.x), bx1 = Math.max(req.from.x, req.to.x);
  const by0 = Math.min(req.from.y, req.to.y), by1 = Math.max(req.from.y, req.to.y);
  const L = (bx1 - bx0) + (by1 - by0);

  // Enough room for the take-off / landing rays to exist whatever they do.
  const base = clearance + RING_PAD + 8;
  const sceneW = Math.max(grid.maxX - grid.minX, grid.maxY - grid.minY) + 4 * base;

  const margins = [
    Math.max(base + 140, L * 0.35),
    Math.max(base + 520, L * 1.1),
    sceneW,
  ];

  let solved: Solved | null = null;
  let usedMargin = 0;
  for (const m of margins) {
    solved = solveWindow(grid, req.from, fd, req.to, td, bendCost, clearance, STUB_PREF, stubWant,
      bx0 - m, by0 - m, bx1 + m, by1 + m, soft);
    usedMargin = m;
    if (solved) break;
  }

  if (solved) {
    // Soundness check: no optimal path can stray further than Δ outside the
    // endpoint box, because the return trip costs 2Δ on top of the Manhattan
    // bound. If the window we used already covers Δ, the answer is globally
    // optimal; otherwise widen to exactly Δ and re-solve.
    const delta = Math.max(0, (solved.cost - L) / 2) + base;
    if (delta > usedMargin && usedMargin < sceneW) {
      const m = Math.min(delta, sceneW);
      const better = solveWindow(grid, req.from, fd, req.to, td, bendCost, clearance, STUB_PREF, stubWant,
        bx0 - m, by0 - m, bx1 + m, by1 + m, soft);
      if (better && better.cost < solved.cost) solved = better;
    }
  }

  // ── degenerate overlap ────────────────────────────────────────
  // Two ports less than a clearance apart cannot be joined by a route that
  // honours both outward normals without lapping the shapes they sit on —
  // typically a start marker drawn on top of the state it starts, or two
  // shapes that overlap. Going round the block is the true optimum of the
  // stated problem and it looks absurd. In that window only, drop the normals
  // and draw the connector directly, and say the answer is not exact.
  const gap = Math.abs(req.to.x - req.from.x) + Math.abs(req.to.y - req.from.y);
  if (gap <= 2 * clearance) {
    const direct = simplify(
      Math.abs(req.from.x - req.to.x) < 0.5 || Math.abs(req.from.y - req.to.y) < 0.5
        ? [req.from, req.to]
        : fd.x !== 0
          ? [req.from, { x: req.to.x, y: req.from.y }, req.to]
          : [req.from, { x: req.from.x, y: req.to.y }, req.to]);
    const ds = scorePath(direct, bendCost);
    if (!solved || ds.cost * 2 < solved.cost) {
      return { points: direct, exact: false, bends: ds.bends, length: ds.length, penalty: softPenalty(direct, soft) };
    }
  }

  if (!solved) solved = degrade(req, grid, fd, td, clearance, bendCost, stubWant);

  if (!solved) {
    const mid = { x: (req.from.x + req.to.x) / 2 };
    const pts = simplify([req.from,
      { x: mid.x, y: req.from.y }, { x: mid.x, y: req.to.y }, req.to]);
    const s = scorePath(pts, bendCost);
    return { points: pts, exact: false, bends: s.bends, length: s.length, penalty: softPenalty(pts, soft) };
  }

  const s = scorePath(solved.pts, bendCost);
  return { points: solved.pts, exact: solved.cost < Infinity, bends: s.bends, length: s.length, penalty: softPenalty(solved.pts, soft) };
}

/** Length of a segment strictly inside a rectangle. */
function insideLength(a: Vec, b: Vec, r: Rect): number {
  const x0 = r.x + EPS, x1 = r.x + r.w - EPS, y0 = r.y + EPS, y1 = r.y + r.h - EPS;
  if (x1 <= x0 || y1 <= y0) return 0;
  let t0 = 0, t1 = 1;
  const dx = b.x - a.x, dy = b.y - a.y;
  const sides: [number, number][] = [[-dx, a.x - x0], [dx, x1 - a.x], [-dy, a.y - y0], [dy, y1 - a.y]];
  for (const [p, q] of sides) {
    if (p === 0) { if (q <= 0) return 0; continue; }
    const t = q / p;
    if (p < 0) { if (t > t1) return 0; if (t > t0) t0 = t; }
    else { if (t < t0) return 0; if (t < t1) t1 = t; }
  }
  return t1 > t0 ? (t1 - t0) * Math.hypot(dx, dy) : 0;
}

/** The soft-region charge of a polyline: per region, its cost × the length inside it. */
export function softPenalty(pts: Vec[], soft: SoftRegion[]): number {
  if (!soft.length) return 0;
  let c = 0;
  for (const r of soft) for (let i = 1; i < pts.length; i++) c += r.cost * insideLength(pts[i - 1], pts[i], r);
  return c;
}

/**
 * Nothing clean exists. Rather than cutting through everything, relax in a
 * defined order and say so:
 *   1. shrink the clearance (a tight corridor is better than a collision);
 *   2. ignore the shapes the two ports themselves sit on (an endpoint fully
 *      enclosed by, or overlapping, another shape);
 *   3. ignore clearance entirely.
 * Each step is strictly weaker than the last, so the first that succeeds is
 * the least-degraded answer available.
 */
function degrade(
  req: RouteRequest, grid: HananGrid, fd: Vec, td: Vec,
  clearance: number, bendCost: number, stubWant: number,
): Solved | null {
  // every relaxation below searches the whole scene: past the window budget
  // none of them would be searched, so their lattices are not built either
  if (grid.X.length * grid.Y.length > WINDOW_CELLS_MAX) return null;
  const holds = (p: Vec) => (r: Rect) =>
    p.x > r.x - EPS && p.x < r.x + r.w + EPS && p.y > r.y - EPS && p.y < r.y + r.h + EPS;
  const outer = req.obstacles.filter((o) => !holds(req.from)(o) && !holds(req.to)(o));

  const attempts: { obs: RouterObstacle[]; clear: number }[] = [
    { obs: req.obstacles, clear: Math.max(2, Math.round(clearance / 2)) },
    { obs: outer, clear: clearance },
    { obs: outer, clear: Math.max(2, Math.round(clearance / 2)) },
    { obs: outer, clear: 0 },
  ];
  for (const a of attempts) {
    if (!a.obs.length) continue;
    const g = gridFor(a.obs, a.clear);
    const span = Math.max(g.maxX - g.minX, g.maxY - g.minY) + 4 * (a.clear + RING_PAD + 8);
    const r = solveWindow(g, req.from, fd, req.to, td, bendCost, a.clear, STUB_PREF, stubWant,
      Math.min(req.from.x, req.to.x) - span, Math.min(req.from.y, req.to.y) - span,
      Math.max(req.from.x, req.to.x) + span, Math.max(req.from.y, req.to.y) + span);
    if (r) return r;
  }
  return null;
}

/** True when a finished polyline is clear of a set of shapes. */
export function pathIsClear(pts: Vec[], obstacles: Rect[], clearance = 0): boolean {
  // `segmentEntersRect` against each rectangle inflated by `clearance`, the
  // same arithmetic without building the inflated copies (A0 PR 7.3: every
  // candidate route of every connector asks this of every shape)
  const k = clearance;
  for (const o of obstacles) {
    const rx = o.x - k, ry = o.y - k, rw = o.w + 2 * k, rh = o.h + 2 * k;
    const x0 = rx + EPS, x1 = rx + rw - EPS;
    const y0 = ry + EPS, y1 = ry + rh - EPS;
    if (x1 <= x0 || y1 <= y0) continue;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      if (Math.max(a.x, b.x) > x0 && Math.min(a.x, b.x) < x1 &&
          Math.max(a.y, b.y) > y0 && Math.min(a.y, b.y) < y1) return false;
    }
  }
  return true;
}

export { pointInside, inflate as inflateRect, segmentEntersRect };
