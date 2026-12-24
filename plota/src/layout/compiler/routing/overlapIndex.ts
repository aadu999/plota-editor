/**
 * Incremental overlap index (A0 PR 3.2): the routed connectors' axis-aligned
 * runs in a uniform grid — the same scheme as `crossingIndex.ts` — and every
 * pair-wise run measure the objective weighs, kept as routes are inserted,
 * removed and updated:
 *
 *  - `overlaps` / `overlapLength` — pairs drawn on one track that are not a
 *    bus (`geometryOfRoutes().overlaps`, P2);
 *  - `sharedTrack` — pairs on one track that fan out of one source or into
 *    one target (`geometryOfRoutes().sharedTrack`);
 *  - `meaningsShared` — any pair on one track that is not a bus of one
 *    meaning (D10, not `sharesTrunk`, as `routedMetrics.meaningsShared`);
 *  - `doubled` — pairs with runs 3–9 px apart for > 20 px (D1, `doubledRuns`);
 *  - `rides` — runs along a frame's side (D6b, `ridesOf`), per connector
 *    against the frames given (`setFrames`).
 *
 * Every definition is the engine's own (`routing/overlap.ts`, `routing/bus.ts`,
 * `objective/evaluate.ts`), so the index equals a from-scratch count (pinned by
 * `tests/compilerOverlapIndex.test.mjs`). `crowd` — the most connectors in one
 * channel — is a maximum, not a sum, and stays with the from-scratch verifier.
 *
 * The grid: W. R. Franklin et al., CGI 1988, as for crossings. A run is
 * registered in every cell its box, grown by `REACH` across its axis, covers;
 * a pair is tested in the one cell holding the lower-left corner of the two
 * grown boxes' intersection, so it is seen once.
 */
import type { Vec } from '../../../engine/types.ts';
import { sharesTrunk } from '../../../routing/bus.ts';
import { isBus, runOverlap, runsOf, type Run } from '../../../routing/overlap.ts';
import { doubledRuns, ridesOf } from '../objective/evaluate.ts';

/** Half the widest gap a pair measure looks across (a doubled line, 9 px), rounded up: boxes grown by it meet. */
const REACH = 5;

export interface OverlapMeta {
  from?: string; to?: string; label?: string | null; styleKey?: string | null; strokeStyle?: string | null;
}

interface RunRec {
  owner: EdgeRec; run: Run;
  minx: number; miny: number; maxx: number; maxy: number;
  cells: number[];
}

interface PairStat { shared: number; doubled: number }

interface EdgeRec {
  id: string;
  /** shaped as `isBus` / `sharesTrunk` read a connector */
  ends: { from: { node?: string }; to: { node?: string }; label?: string; styleKey?: string; style?: { strokeStyle?: 'solid' | 'dashed' | 'dotted' } };
  runs: RunRec[];
  rides: number;
  partners: Map<string, PairStat>;
}

const OFF = 1 << 20;
const key = (cx: number, cy: number): number => (cx + OFF) * 2097152 + (cy + OFF);

type Box = { x: number; y: number; w: number; h: number };

export class OverlapIndex {
  private readonly cell: number;
  private readonly grid = new Map<number, Set<RunRec>>();
  private readonly edges = new Map<string, EdgeRec>();
  private frames: Box[] = [];
  private nOverlaps = 0;
  private nShared = 0;
  private nMeanings = 0;
  private nDoubled = 0;
  private nRides = 0;

  constructor(options: { cell?: number; frames?: readonly Box[] } = {}) {
    this.cell = options.cell ?? 96;
    this.frames = [...(options.frames ?? [])];
  }

  insert(edgeId: string, points: readonly Vec[], meta: OverlapMeta = {}): void {
    if (this.edges.has(edgeId)) throw new Error(`overlap index: ${edgeId} already present`);
    const rec: EdgeRec = {
      id: edgeId,
      ends: {
        from: { node: meta.from }, to: { node: meta.to },
        label: meta.label ?? undefined, styleKey: meta.styleKey ?? undefined,
        style: meta.strokeStyle ? { strokeStyle: meta.strokeStyle as 'solid' | 'dashed' | 'dotted' } : undefined,
      },
      runs: [], rides: 0, partners: new Map(),
    };
    this.edges.set(edgeId, rec);
    this.place(rec, points);
  }

  remove(edgeId: string): void {
    const rec = this.edges.get(edgeId);
    if (!rec) return;
    this.unplace(rec);
    this.edges.delete(edgeId);
  }

  update(edgeId: string, points: readonly Vec[]): void {
    const rec = this.edges.get(edgeId);
    if (!rec) throw new Error(`overlap index: ${edgeId} not present`);
    this.unplace(rec);
    this.place(rec, points);
  }

  /** Replace the frames rides are measured against; every connector's rides are recounted. */
  setFrames(frames: readonly Box[]): void {
    this.frames = [...frames];
    this.nRides = 0;
    for (const rec of this.edges.values()) {
      rec.rides = ridesOf(rec.runs.map((r) => r.run), this.frames);
      this.nRides += rec.rides;
    }
  }

  has(edgeId: string): boolean { return this.edges.has(edgeId); }
  get size(): number { return this.edges.size; }

  overlaps(): number { return this.nOverlaps; }
  /** total length of the overlapping (non-bus) pairs' shared runs, rounded as `geometryOfRoutes` rounds it */
  overlapLength(): number {
    let s = 0;
    for (const rec of this.edges.values()) for (const [id, p] of rec.partners) {
      if (rec.id < id && p.shared > 0 && !isBus(rec.ends, this.edges.get(id)!.ends)) s += p.shared;
    }
    return Math.round(s);
  }
  sharedTrack(): number { return this.nShared; }
  meaningsShared(): number { return this.nMeanings; }
  doubled(): number { return this.nDoubled; }
  rides(): number { return this.nRides; }

  /** Connectors this one shares a track with, bus or not. */
  sharedWith(edgeId: string): string[] {
    const rec = this.edges.get(edgeId);
    if (!rec) return [];
    return [...rec.partners].filter(([, p]) => p.shared > 0).map(([id]) => id).sort();
  }

  /** Connectors this one shares a track with or runs doubled beside. */
  conflictsOf(edgeId: string): number {
    const rec = this.edges.get(edgeId);
    if (!rec) return 0;
    let n = 0;
    for (const p of rec.partners.values()) if (p.shared > 0 || p.doubled > 0) n++;
    return n;
  }

  /** The pair's contribution to each count: +1 to add it, -1 to take it away. */
  private tally(a: EdgeRec, b: EdgeRec, p: PairStat, sign: 1 | -1): void {
    if (p.doubled > 0) this.nDoubled += sign;
    if (!(p.shared > 0)) return;
    // D10 as `meaningsShared` counts it (M24): any pair on one track that is
    // not a deliberate bus of one meaning
    if (!sharesTrunk(a.ends, b.ends)) this.nMeanings += sign;
    if (isBus(a.ends, b.ends)) this.nShared += sign;
    else this.nOverlaps += sign;
  }

  private place(rec: EdgeRec, points: readonly Vec[]): void {
    const c = this.cell;
    const found = new Map<EdgeRec, PairStat>();
    for (const run of runsOf(points as Vec[])) {
      const r: RunRec = run.axis === 'h'
        ? { owner: rec, run, minx: run.lo, maxx: run.hi, miny: run.c - REACH, maxy: run.c + REACH, cells: [] }
        : { owner: rec, run, minx: run.c - REACH, maxx: run.c + REACH, miny: run.lo, maxy: run.hi, cells: [] };
      const cx0 = Math.floor(r.minx / c), cx1 = Math.floor(r.maxx / c), cy0 = Math.floor(r.miny / c), cy1 = Math.floor(r.maxy / c);
      for (let cx = cx0; cx <= cx1; cx++) {
        for (let cy = cy0; cy <= cy1; cy++) {
          const k = key(cx, cy);
          let bucket = this.grid.get(k);
          if (bucket) {
            for (const t of bucket) {
              if (t.owner === rec || t.run.axis !== run.axis) continue;
              const rx = Math.max(r.minx, t.minx), ry = Math.max(r.miny, t.miny);
              if (rx > Math.min(r.maxx, t.maxx) || ry > Math.min(r.maxy, t.maxy)) continue;
              if (Math.floor(rx / c) !== cx || Math.floor(ry / c) !== cy) continue;
              const shared = runOverlap(run, t.run), dbl = doubledRuns(run, t.run);
              if (!shared && !dbl) continue;
              let p = found.get(t.owner);
              if (!p) { p = { shared: 0, doubled: 0 }; found.set(t.owner, p); }
              p.shared += shared;
              if (dbl) p.doubled++;
            }
          } else {
            bucket = new Set();
            this.grid.set(k, bucket);
          }
          bucket.add(r);
          r.cells.push(k);
        }
      }
      rec.runs.push(r);
    }
    rec.rides = ridesOf(rec.runs.map((r) => r.run), this.frames);
    this.nRides += rec.rides;
    for (const [other, p] of found) {
      rec.partners.set(other.id, p);
      other.partners.set(rec.id, p);
      this.tally(rec, other, p, 1);
    }
  }

  private unplace(rec: EdgeRec): void {
    for (const r of rec.runs) {
      for (const k of r.cells) {
        const bucket = this.grid.get(k)!;
        bucket.delete(r);
        if (!bucket.size) this.grid.delete(k);
      }
    }
    rec.runs = [];
    this.nRides -= rec.rides;
    rec.rides = 0;
    for (const [id, p] of rec.partners) {
      const other = this.edges.get(id)!;
      other.partners.delete(rec.id);
      this.tally(rec, other, p, -1);
    }
    rec.partners.clear();
  }
}
