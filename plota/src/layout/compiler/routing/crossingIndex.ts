/**
 * Incremental crossing index (A0 PR 3): the routed connectors' segments in a
 * uniform grid, and the crossing pairs between connectors maintained as
 * routes are inserted, removed and updated — so a move that re-routes two
 * connectors costs those two connectors' neighbourhoods, not an O(E²)
 * recount of the drawing.
 *
 * Uniform grids for segment-intersection detection: W. R. Franklin,
 * N. Chandrasekhar, M. Kankanhalli, M. Seshan, V. Akman, "Efficiency of
 * uniform grids for intersection detection on serial and parallel machines",
 * Computer Graphics International 1988. A segment is registered in every cell
 * its bounding box covers; a pair of segments is tested in exactly one cell —
 * the one holding the lower-left corner of the intersection of their bounding
 * boxes (both boxes cover it), so no pair is counted twice and no visited set
 * is needed.
 *
 * Conventions — the ones the engine already counts by, so the index equals a
 * from-scratch count (pinned by `tests/compilerCrossingIndex.test.mjs`):
 *  - an end attached to no shape matches another such end (as the set
 *    lookup in `geometryOfRoutes` does);
 *  - a crossing is *proper*: the two segments' interiors meet at one point
 *    (strict orientation signs — `geometryOfRoutes` in `layout/routedMetrics.ts`,
 *    `polylinesCross` in `engine/routing.ts`). Touching, T-junctions and
 *    collinear runs are not crossings (collinear runs are overlaps,
 *    `routing/overlap.ts`); zero-length segments never cross;
 *  - two connectors *cross* when any of their segments do; a pair with a
 *    shape in common (an end node shared) is counted apart, as
 *    `adjacentCrossings` (M23) — two connectors meeting at a shape is not a
 *    crossing, but one cutting the other away from it is drawn with a hop;
 *  - `crossPoints` counts every proper segment crossing: the hops drawn.
 * Segments of one connector are never tested against each other.
 */
import type { Vec } from '../../../engine/types.ts';

interface Seg {
  owner: EdgeRec;
  ax: number; ay: number; bx: number; by: number;
  minx: number; miny: number; maxx: number; maxy: number;
  /** cell keys this segment is registered in */
  cells: number[];
}

interface EdgeRec {
  id: string;
  from: string | undefined;
  to: string | undefined;
  segs: Seg[];
  /** other connector id → proper segment crossings between the two */
  partners: Map<string, number>;
}

export interface CrossingIndexOptions {
  /** grid cell size, px (default 96 — a few lane pitches; see the micro-benchmark) */
  cell?: number;
}

export interface CrossingPair { a: string; b: string; points: number; adjacent: boolean }

const OFF = 1 << 20;
const key = (cx: number, cy: number): number => (cx + OFF) * 2097152 + (cy + OFF);

/** Orientation, the same arithmetic as `routedMetrics.ts` (so a float never decides differently). */
const turn = (ox: number, oy: number, ax: number, ay: number, bx: number, by: number): number =>
  (ax - ox) * (by - oy) - (ay - oy) * (bx - ox);

/** Proper crossing of p = (ax, ay)–(bx, by) and q: both strict sign changes. Symmetric in p and q. */
function properlyCross(p: Seg, q: Seg): boolean {
  const d1 = turn(q.ax, q.ay, q.bx, q.by, p.ax, p.ay), d2 = turn(q.ax, q.ay, q.bx, q.by, p.bx, p.by);
  if (!((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0))) return false;
  const d3 = turn(p.ax, p.ay, p.bx, p.by, q.ax, q.ay), d4 = turn(p.ax, p.ay, p.bx, p.by, q.bx, q.by);
  return (d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0);
}

/**
 * Do two connectors have an end in common? As `geometryOfRoutes` asks it (a
 * set of the one's end ids, probed with the other's), so an end attached to
 * no shape matches another such end: free-ended connectors (a sequence
 * diagram's messages) are never counted as crossing each other apart.
 */
const sharesEnd = (a: EdgeRec, b: EdgeRec): boolean =>
  a.from === b.from || a.from === b.to || a.to === b.from || a.to === b.to;

export class CrossingIndex {
  private readonly cell: number;
  private readonly grid = new Map<number, Set<Seg>>();
  private readonly edges = new Map<string, EdgeRec>();
  private pairsApart = 0;
  private pairsAdjacent = 0;
  private points = 0;

  constructor(options: CrossingIndexOptions = {}) {
    this.cell = options.cell ?? 96;
  }

  /** Add a connector's route. `ends` are its end shapes' ids (for the shared-end rule). */
  insert(edgeId: string, points: readonly Vec[], ends: { from?: string; to?: string } = {}): void {
    if (this.edges.has(edgeId)) throw new Error(`crossing index: ${edgeId} already present`);
    const rec: EdgeRec = { id: edgeId, from: ends.from, to: ends.to, segs: [], partners: new Map() };
    this.edges.set(edgeId, rec);
    this.place(rec, points);
  }

  /** Drop a connector and every crossing it took part in. */
  remove(edgeId: string): void {
    const rec = this.edges.get(edgeId);
    if (!rec) return;
    this.unplace(rec);
    this.edges.delete(edgeId);
  }

  /** Replace a connector's route, keeping its ends. */
  update(edgeId: string, points: readonly Vec[]): void {
    const rec = this.edges.get(edgeId);
    if (!rec) throw new Error(`crossing index: ${edgeId} not present`);
    this.unplace(rec);
    this.place(rec, points);
  }

  has(edgeId: string): boolean { return this.edges.has(edgeId); }
  get size(): number { return this.edges.size; }

  /** Pairs of connectors with no shape in common that properly cross (= `geometryOfRoutes().crossings`). */
  crossings(): number { return this.pairsApart; }
  /** Pairs with a shape in common that cross away from it (= `adjacentCrossings`). */
  adjacentCrossings(): number { return this.pairsAdjacent; }
  /** Proper segment crossings in all: the hops drawn. */
  crossPoints(): number { return this.points; }

  /** Connectors with no shape in common with this one that it crosses (the router's `crossesOf`). */
  crossingsOf(edgeId: string): number {
    const rec = this.edges.get(edgeId);
    if (!rec) return 0;
    let n = 0;
    for (const id of rec.partners.keys()) if (!sharesEnd(rec, this.edges.get(id)!)) n++;
    return n;
  }

  /** Connectors this one crosses, a shape in common or not (crossings and hops). */
  crossedBy(edgeId: string): number { return this.edges.get(edgeId)?.partners.size ?? 0; }

  /** Every crossing pair, sorted by ids (for verification and traces). */
  pairs(): CrossingPair[] {
    const out: CrossingPair[] = [];
    for (const rec of this.edges.values()) {
      for (const [id, n] of rec.partners) {
        if (rec.id < id) out.push({ a: rec.id, b: id, points: n, adjacent: sharesEnd(rec, this.edges.get(id)!) });
      }
    }
    return out.sort((x, y) => (x.a < y.a ? -1 : x.a > y.a ? 1 : x.b < y.b ? -1 : x.b > y.b ? 1 : 0));
  }

  private place(rec: EdgeRec, points: readonly Vec[]): void {
    const c = this.cell;
    const found = new Map<EdgeRec, number>();
    for (let i = 0; i + 1 < points.length; i++) {
      const a = points[i], b = points[i + 1];
      if (a.x === b.x && a.y === b.y) continue; // a zero-length segment never crosses
      const s: Seg = {
        owner: rec, ax: a.x, ay: a.y, bx: b.x, by: b.y,
        minx: Math.min(a.x, b.x), miny: Math.min(a.y, b.y), maxx: Math.max(a.x, b.x), maxy: Math.max(a.y, b.y), cells: [],
      };
      const cx0 = Math.floor(s.minx / c), cx1 = Math.floor(s.maxx / c), cy0 = Math.floor(s.miny / c), cy1 = Math.floor(s.maxy / c);
      for (let cx = cx0; cx <= cx1; cx++) {
        for (let cy = cy0; cy <= cy1; cy++) {
          const k = key(cx, cy);
          let bucket = this.grid.get(k);
          if (bucket) {
            for (const t of bucket) {
              if (t.owner === rec) continue;
              // tested in one cell only: the one holding the lower-left corner of the boxes' intersection
              const rx = Math.max(s.minx, t.minx), ry = Math.max(s.miny, t.miny);
              if (rx > Math.min(s.maxx, t.maxx) || ry > Math.min(s.maxy, t.maxy)) continue;
              if (Math.floor(rx / c) !== cx || Math.floor(ry / c) !== cy) continue;
              if (properlyCross(s, t)) found.set(t.owner, (found.get(t.owner) ?? 0) + 1);
            }
          } else {
            bucket = new Set();
            this.grid.set(k, bucket);
          }
          bucket.add(s);
          s.cells.push(k);
        }
      }
      rec.segs.push(s);
    }
    for (const [other, n] of found) {
      rec.partners.set(other.id, n);
      other.partners.set(rec.id, n);
      this.points += n;
      if (sharesEnd(rec, other)) this.pairsAdjacent++; else this.pairsApart++;
    }
  }

  private unplace(rec: EdgeRec): void {
    for (const s of rec.segs) {
      for (const k of s.cells) {
        const bucket = this.grid.get(k)!;
        bucket.delete(s);
        if (!bucket.size) this.grid.delete(k);
      }
    }
    rec.segs = [];
    for (const [id, n] of rec.partners) {
      const other = this.edges.get(id)!;
      other.partners.delete(rec.id);
      this.points -= n;
      if (sharesEnd(rec, other)) this.pairsAdjacent--; else this.pairsApart--;
    }
    rec.partners.clear();
  }
}
