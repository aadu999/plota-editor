/**
 * Incremental label metrics (A0 PR 3.4): connector label chips as geometry in
 * a uniform grid, beside the shapes they may land on and the routed segments
 * that may run through them — so a moved chip, a re-routed connector or a
 * moved shape costs its own cells, not `measureRouted`'s all-pairs recount.
 *
 * Kept, with `measureRouted`'s own definitions (`layout/routedMetrics.ts`,
 * `hit` and `segThroughRect` shared):
 *  - `labelNodeHits` — chips landing on a shape that is neither of their ends
 *    (frames, hidden shapes excluded: the caller registers only solid shapes);
 *  - `labelEdgeHits` — chips another connector runs through (the chip shrunk
 *    by 1 px);
 *  - `labelLabelHits` — pairs of chips that overlap;
 *  - `lifted` — chips the planner pushed off their line.
 *
 * Each chip keeps the sets of shapes, connectors and chips it meets, and each
 * shape and connector the chips it meets, so an update removes exactly its
 * own pairs. Grid: Franklin et al., CGI 1988, as the crossing index.
 * Placing labels is not incremental here — `planLabels` stays global (Phase
 * 8); this measures where the chips are.
 */
import type { Vec } from '../../../engine/types.ts';
import { hit, segThroughRect } from '../../routedMetrics.ts';

type Rect = { x: number; y: number; w: number; h: number };

interface Cells { cells: number[] }
interface ChipRec extends Cells {
  id: string; rect: Rect; shrunk: Rect; from?: string; to?: string; lifted: boolean;
  nodes: Set<string>; edges: Set<string>; chips: Set<string>;
}
interface NodeRec extends Cells { id: string; rect: Rect; chips: Set<string> }
interface SegRec extends Cells { edge: string; a: Vec; b: Vec }
interface EdgeRec { id: string; segs: SegRec[]; chips: Set<string> }

const OFF = 1 << 20;
const key = (cx: number, cy: number): number => (cx + OFF) * 2097152 + (cy + OFF);

export interface ChipEnds { from?: string; to?: string; lifted?: boolean }

export class LabelIndex {
  private readonly cell: number;
  private readonly chipGrid = new Map<number, Set<ChipRec>>();
  private readonly nodeGrid = new Map<number, Set<NodeRec>>();
  private readonly segGrid = new Map<number, Set<SegRec>>();
  private readonly chipsById = new Map<string, ChipRec>();
  private readonly nodesById = new Map<string, NodeRec>();
  private readonly edgesById = new Map<string, EdgeRec>();

  constructor(options: { cell?: number } = {}) {
    this.cell = options.cell ?? 96;
  }

  /** Cells a box covers (closed: a box touching a cell line is in both). */
  private cellsOf(minx: number, miny: number, maxx: number, maxy: number): number[] {
    const c = this.cell, out: number[] = [];
    for (let cx = Math.floor(minx / c); cx <= Math.floor(maxx / c); cx++) {
      for (let cy = Math.floor(miny / c); cy <= Math.floor(maxy / c); cy++) out.push(key(cx, cy));
    }
    return out;
  }
  private static add<T>(grid: Map<number, Set<T>>, k: number, v: T): void {
    (grid.get(k) ?? grid.set(k, new Set()).get(k)!).add(v);
  }
  private static drop<T>(grid: Map<number, Set<T>>, k: number, v: T): void {
    const b = grid.get(k);
    if (!b) return;
    b.delete(v);
    if (!b.size) grid.delete(k);
  }
  private static near<T>(grid: Map<number, Set<T>>, cells: readonly number[]): Set<T> {
    const out = new Set<T>();
    for (const k of cells) for (const v of grid.get(k) ?? []) out.add(v);
    return out;
  }

  // ── chips

  /** Place, move or (with `rect` null) remove the label chip of connector `id`. */
  setChip(id: string, rect: Rect | null, ends: ChipEnds = {}): void {
    const old = this.chipsById.get(id);
    if (old) this.unplaceChip(old);
    if (!rect) return;
    const rec: ChipRec = {
      id, rect: { ...rect }, shrunk: { x: rect.x + 1, y: rect.y + 1, w: rect.w - 2, h: rect.h - 2 },
      from: ends.from ?? old?.from, to: ends.to ?? old?.to, lifted: ends.lifted ?? old?.lifted ?? false,
      nodes: new Set(), edges: new Set(), chips: new Set(), cells: [],
    };
    rec.cells = this.cellsOf(rect.x, rect.y, rect.x + rect.w, rect.y + rect.h);
    this.chipsById.set(id, rec);
    for (const n of LabelIndex.near(this.nodeGrid, rec.cells)) this.pairNode(rec, n);
    for (const s of LabelIndex.near(this.segGrid, rec.cells)) this.pairSeg(rec, s);
    for (const o of LabelIndex.near(this.chipGrid, rec.cells)) {
      if (o !== rec && hit(rec.rect, o.rect)) { rec.chips.add(o.id); o.chips.add(id); }
    }
    for (const k of rec.cells) LabelIndex.add(this.chipGrid, k, rec);
  }

  private unplaceChip(rec: ChipRec): void {
    for (const k of rec.cells) LabelIndex.drop(this.chipGrid, k, rec);
    for (const n of rec.nodes) this.nodesById.get(n)?.chips.delete(rec.id);
    for (const e of rec.edges) this.edgesById.get(e)?.chips.delete(rec.id);
    for (const o of rec.chips) this.chipsById.get(o)?.chips.delete(rec.id);
    this.chipsById.delete(rec.id);
  }

  private pairNode(c: ChipRec, n: NodeRec): void {
    if (n.id === c.from || n.id === c.to || !hit(c.rect, n.rect)) return;
    c.nodes.add(n.id); n.chips.add(c.id);
  }
  private pairSeg(c: ChipRec, s: SegRec): void {
    if (s.edge === c.id || c.edges.has(s.edge) || !segThroughRect([s.a, s.b], c.shrunk, 0)) return;
    c.edges.add(s.edge); this.edgesById.get(s.edge)!.chips.add(c.id);
  }

  // ── shapes

  /** Register, move or (with `rect` null) remove a shape chips may land on. Register only solid shapes. */
  setNode(id: string, rect: Rect | null): void {
    const old = this.nodesById.get(id);
    if (old) {
      for (const k of old.cells) LabelIndex.drop(this.nodeGrid, k, old);
      for (const c of old.chips) this.chipsById.get(c)?.nodes.delete(id);
      this.nodesById.delete(id);
    }
    if (!rect) return;
    const rec: NodeRec = { id, rect: { ...rect }, chips: new Set(), cells: this.cellsOf(rect.x, rect.y, rect.x + rect.w, rect.y + rect.h) };
    this.nodesById.set(id, rec);
    for (const c of LabelIndex.near(this.chipGrid, rec.cells)) this.pairNode(c, rec);
    for (const k of rec.cells) LabelIndex.add(this.nodeGrid, k, rec);
  }

  // ── routes

  /** Set (or with an empty route, clear) a connector's routed segments. */
  setRoute(edgeId: string, points: readonly Vec[]): void {
    let rec = this.edgesById.get(edgeId);
    if (rec) {
      for (const s of rec.segs) for (const k of s.cells) LabelIndex.drop(this.segGrid, k, s);
      for (const c of rec.chips) this.chipsById.get(c)?.edges.delete(edgeId);
      rec.chips.clear();
      rec.segs = [];
    } else {
      rec = { id: edgeId, segs: [], chips: new Set() };
      this.edgesById.set(edgeId, rec);
    }
    for (let i = 0; i + 1 < points.length; i++) {
      const a = points[i], b = points[i + 1];
      const s: SegRec = { edge: edgeId, a, b, cells: this.cellsOf(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y)) };
      rec.segs.push(s);
      for (const c of LabelIndex.near(this.chipGrid, s.cells)) this.pairSeg(c, s);
      for (const k of s.cells) LabelIndex.add(this.segGrid, k, s);
    }
  }

  // ── the counts (sums over the chips' own sets: no geometry on read)

  labelNodeHits(): number { let n = 0; for (const c of this.chipsById.values()) if (c.nodes.size) n++; return n; }
  labelEdgeHits(): number { let n = 0; for (const c of this.chipsById.values()) if (c.edges.size) n++; return n; }
  labelLabelHits(): number { let n = 0; for (const c of this.chipsById.values()) n += c.chips.size; return n / 2; }
  lifted(): number { let n = 0; for (const c of this.chipsById.values()) if (c.lifted) n++; return n; }
  get chips(): number { return this.chipsById.size; }

  /** The same four counts by brute force over what the index holds — its own from-scratch check. */
  recount(): { labelNodeHits: number; labelEdgeHits: number; labelLabelHits: number; lifted: number } {
    const chips = [...this.chipsById.values()], nodes = [...this.nodesById.values()], edges = [...this.edgesById.values()];
    let labelNodeHits = 0, labelEdgeHits = 0, labelLabelHits = 0, lifted = 0;
    for (const c of chips) {
      if (c.lifted) lifted++;
      if (nodes.some((n) => n.id !== c.from && n.id !== c.to && hit(c.rect, n.rect))) labelNodeHits++;
      if (edges.some((e) => e.id !== c.id && e.segs.some((s) => segThroughRect([s.a, s.b], c.shrunk, 0)))) labelEdgeHits++;
    }
    for (let i = 0; i < chips.length; i++) for (let j = i + 1; j < chips.length; j++) if (hit(chips[i].rect, chips[j].rect)) labelLabelHits++;
    return { labelNodeHits, labelEdgeHits, labelLabelHits, lifted };
  }
}
