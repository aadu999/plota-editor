/**
 * Grid occupancy (A0 PR 5.1) and dynamic expansion (PR 5.3): the placement
 * of a solve state as a grid of variable-width columns and variable-height
 * rows, every shape centred on one column line and one row line.
 *
 * A *line* is a centre line on one axis (`x` columns, `y` rows) with the
 * extent of its widest occupant across it. Lines are read off the placement:
 * along the flow, rank by rank (a rank whose shapes share a centre line is
 * one line — every frameless Mermaid flow; one that does not is split into
 * as many lines as it has centres); across it, by the distinct centres of
 * the shapes in order (Brandes & Köpf aligns a chain on one centre, so a
 * column is an aligned block). Two centres within `tolerance` (0.5 px) are
 * one line. Emitting the grid with no edit gives back every shape's box
 * within the tolerance.
 *
 * Corridors are the gaps between consecutive lines' bands: `h` between two
 * rows, `v` between two columns. Their width can be negative where the
 * bands overlap (a wide shape in one rank, a narrow one beside it in another:
 * B&K columns are not straight channels); their traffic is what PR 5.2
 * estimates from the IR before routing.
 *
 * *Dynamic expansion* edits lines, never pixels: `expand` widens one
 * corridor by shifting every line after it, `insertLine` adds an empty line
 * and renumbers the occupancy beyond it. Shapes move with their lines; a
 * container's edges move with the last original line at or before them, so
 * the shift along an axis is monotone in the coordinate — which is why no
 * edit can make two shapes overlap or put a shape outside its container
 * (two boxes apart on an axis keep their order on it; a container edge never
 * passes a child's centre). Both return an `Undo` that restores the grid bit
 * for bit (A0 §3.4).
 *
 * Orthogonal grid representations: Tamassia, SIAM J. Computing 1987
 * (shape before metrics; compaction sizes the gaps); variable-width grid
 * lines as alignment: Kieffer, Dwyer, Marriott, Wybrow, HOLA, IEEE TVCG 2016.
 * The tolerance, the split rule and the container rule are ours.
 */
import type { NodeIx, PlacementState, SolveState, Undo } from '../state/types.ts';
import type { GridOccupancy } from '../state/types.ts';
import { flowAxis } from '../state/build.ts';
import { LANE_PITCH } from '../../../routing/overlap.ts';

export type GridAxis = 'x' | 'y';

/** One centre line. `origin` is its position when the grid was built (NaN for an inserted line). */
export interface GridLine { at: number; size: number; origin: number }

export const GRID_TOLERANCE = 0.5;

const MAX_LINES = 0x10000;
const pack = (col: number, row: number): number => col * MAX_LINES + row;

interface ContainerBox { v: NodeIx; x0: number; y0: number; x1: number; y1: number }

export class Grid implements GridOccupancy {
  /** px per lane: the unit corridor traffic is converted to px in (`LANE_PITCH`) */
  readonly pitch: number = LANE_PITCH;
  /** column lines (x) and row lines (y), ascending */
  lines: Record<GridAxis, GridLine[]>;
  /** per NodeIx: column and row line index; -1 for a container */
  col: Int32Array; row: Int32Array;
  /** per corridor (between line i and i + 1): traffic, connectors (PR 5.2); 0 until estimated */
  traffic: Record<GridAxis, number[]>;
  /** rank of each line along the flow axis (-1 for an inserted line) */
  rankOfLine: number[];
  readonly flow: GridAxis;
  readonly containers: ContainerBox[];
  private cells = new Map<number, NodeIx>();

  constructor(flow: GridAxis, lines: Record<GridAxis, GridLine[]>, col: Int32Array, row: Int32Array, rankOfLine: number[], containers: ContainerBox[]) {
    this.flow = flow; this.lines = lines; this.col = col; this.row = row; this.rankOfLine = rankOfLine; this.containers = containers;
    this.traffic = { x: new Array(Math.max(0, lines.x.length - 1)).fill(0), y: new Array(Math.max(0, lines.y.length - 1)).fill(0) };
    this.reindex();
  }

  private reindex(): void {
    this.cells.clear();
    for (let v = 0; v < this.col.length; v++) if (this.col[v] >= 0) this.cells.set(pack(this.col[v], this.row[v]), v);
  }

  get cols(): Float64Array { return Float64Array.from(this.lines.x, (l) => l.size); }
  get rows(): Float64Array { return Float64Array.from(this.lines.y, (l) => l.size); }
  get cellOf(): Int32Array {
    return Int32Array.from(this.col, (c, v) => (c < 0 ? -1 : pack(c, this.row[v])));
  }

  occupant(col: number, row: number): NodeIx | -1 { return this.cells.get(pack(col, row)) ?? -1; }

  /** Free px between the bands of line `i` and `i + 1` on `axis` (negative: they overlap). */
  gap(axis: GridAxis, i: number): number {
    const a = this.lines[axis][i], b = this.lines[axis][i + 1];
    return b.at - b.size / 2 - (a.at + a.size / 2);
  }

  /** `h`: the corridor between rows `index` and `index + 1`; `v`: between columns. */
  corridor(axis: 'h' | 'v', index: number): { width: number; traffic: number } {
    const k: GridAxis = axis === 'h' ? 'y' : 'x';
    return { width: this.gap(k, index), traffic: this.traffic[k][index] ?? 0 };
  }

  /** How far a point at coordinate `c` (on the built drawing) has moved along `axis`: the shift of the last original line at or before it. */
  shiftAt(axis: GridAxis, c: number): number {
    let s = 0;
    for (const l of this.lines[axis]) {
      if (Number.isNaN(l.origin)) continue;
      if (l.origin > c + GRID_TOLERANCE) break;
      s = l.at - l.origin;
    }
    return s;
  }

  private snapshot(): () => void {
    const lines = Object.fromEntries(Object.entries(this.lines).map(([k, ls]) => [k, ls.map((l) => ({ ...l }))])) as Record<GridAxis, GridLine[]>;
    const col = this.col.slice(), row = this.row.slice();
    const traffic = { x: [...this.traffic.x], y: [...this.traffic.y] };
    const rankOfLine = [...this.rankOfLine];
    return () => {
      this.lines = lines; this.col = col; this.row = row; this.traffic = traffic; this.rankOfLine = rankOfLine;
      this.reindex();
    };
  }

  /** Widen the corridor after line `after` on `axis` by `px` ≥ 0: every later line moves by `px`. */
  expand(axis: GridAxis, after: number, px: number): Undo {
    if (!(px >= 0)) throw new Error(`grid: expand by ${px}`);
    const undo = this.snapshot();
    const ls = this.lines[axis];
    for (let i = after + 1; i < ls.length; i++) ls[i].at += px;
    return undo;
  }

  /**
   * Insert an empty line of extent `size` before line `at` on `axis`, `gap` px
   * clear of it: lines from `at` on move by `size + gap`, occupancy beyond
   * the new line is renumbered. The new line's corridors carry no traffic.
   */
  insertLine(axis: GridAxis, at: number, size: number, gap: number): Undo {
    if (!(size >= 0 && gap >= 0)) throw new Error(`grid: insert ${size} / ${gap}`);
    if (this.lines[axis].length + 1 >= MAX_LINES) throw new Error('grid: too many lines');
    const undo = this.snapshot();
    const ls = this.lines[axis];
    const next = ls[at];
    const start = next ? next.at - next.size / 2 : (ls.length ? ls[ls.length - 1].at + ls[ls.length - 1].size / 2 + gap : 0);
    for (let i = at; i < ls.length; i++) ls[i].at += size + gap;
    ls.splice(at, 0, { at: start + size / 2, size, origin: NaN });
    const idx = axis === 'x' ? this.col : this.row;
    for (let v = 0; v < idx.length; v++) if (idx[v] >= at) idx[v]++;
    const tr = this.traffic[axis];
    tr.splice(Math.min(at, tr.length), 0, 0);
    if (axis === this.flow) this.rankOfLine.splice(at, 0, -1);
    this.reindex();
    return undo;
  }

  /**
   * Write the grid's geometry onto `p` (a copy of the state's placement):
   * every shape centred on its lines, every container's edges moved with the
   * original lines at or before them. Sizes are not touched.
   */
  emit(p: PlacementState): void {
    for (let v = 0; v < this.col.length; v++) {
      if (this.col[v] < 0) continue;
      p.x[v] = this.lines.x[this.col[v]].at - p.w[v] / 2;
      p.y[v] = this.lines.y[this.row[v]].at - p.h[v] / 2;
    }
    for (const c of this.containers) {
      const x0 = c.x0 + this.shiftAt('x', c.x0), x1 = c.x1 + this.shiftAt('x', c.x1);
      const y0 = c.y0 + this.shiftAt('y', c.y0), y1 = c.y1 + this.shiftAt('y', c.y1);
      p.x[c.v] = x0; p.y[c.v] = y0; p.w[c.v] = x1 - x0; p.h[c.v] = y1 - y0;
    }
  }
}

/** Distinct values within `tol` of a cluster's first member, ascending; returns the clusters' first values and each value's cluster. */
function clusters(values: { v: NodeIx; c: number }[], tol: number): { at: number[]; of: Map<NodeIx, number> } {
  const sorted = [...values].sort((a, b) => a.c - b.c || a.v - b.v);
  const at: number[] = [], of = new Map<NodeIx, number>();
  for (const { v, c } of sorted) {
    if (!at.length || c - at[at.length - 1] > tol) at.push(c);
    of.set(v, at.length - 1);
  }
  return { at, of };
}

/** The grid of a solve state's placement, from its ranks and the order within them. */
export function buildGrid(s: SolveState, tolerance = GRID_TOLERANCE): Grid {
  const g = s.graph, p = s.placement;
  const flow: GridAxis = flowAxis(g), across: GridAxis = flow === 'x' ? 'y' : 'x';
  const centre = (v: NodeIx, k: GridAxis): number => (k === 'x' ? p.x[v] + p.w[v] / 2 : p.y[v] + p.h[v] / 2);
  const extent = (v: NodeIx, k: GridAxis): number => (k === 'x' ? p.w[v] : p.h[v]);
  const n = g.nodes.length;
  const col = new Int32Array(n).fill(-1), row = new Int32Array(n).fill(-1);
  const along = flow === 'x' ? col : row, acrossIx = flow === 'x' ? row : col;

  // along the flow: rank by rank, ranks in the order they lie on the axis
  const ranks = s.structure.layers
    .map((l, r) => ({ r, l, c: l.length ? Math.min(...l.map((v) => centre(v, flow))) : 0 }))
    .filter((x) => x.l.length)
    .sort((a, b) => a.c - b.c || a.r - b.r);
  const flowLines: GridLine[] = [];
  const rankOfLine: number[] = [];
  for (const { r, l } of ranks) {
    const { at, of } = clusters(l.map((v) => ({ v, c: centre(v, flow) })), tolerance);
    const base = flowLines.length;
    for (const a of at) { flowLines.push({ at: a, size: 0, origin: a }); rankOfLine.push(r); }
    for (const v of l) along[v] = base + of.get(v)!;
  }
  // a rank split into lines may interleave with the next: keep the lines ascending
  const order = flowLines.map((_, i) => i).sort((a, b) => flowLines[a].at - flowLines[b].at || a - b);
  const renum = new Int32Array(order.length);
  order.forEach((old, i) => { renum[old] = i; });
  const flowSorted = order.map((i) => flowLines[i]);
  const rankSorted = order.map((i) => rankOfLine[i]);
  for (let v = 0; v < n; v++) if (along[v] >= 0) along[v] = renum[along[v]];

  // across the flow: distinct centres of the ranked shapes
  const leaves: NodeIx[] = [];
  for (const l of s.structure.layers) leaves.push(...l);
  const { at, of } = clusters(leaves.map((v) => ({ v, c: centre(v, across) })), tolerance);
  const acrossLines: GridLine[] = at.map((a) => ({ at: a, size: 0, origin: a }));
  for (const v of leaves) acrossIx[v] = of.get(v)!;

  const lines = { [flow]: flowSorted, [across]: acrossLines } as Record<GridAxis, GridLine[]>;
  for (const v of leaves) {
    lines.x[col[v]].size = Math.max(lines.x[col[v]].size, extent(v, 'x'));
    lines.y[row[v]].size = Math.max(lines.y[row[v]].size, extent(v, 'y'));
  }
  const containers: ContainerBox[] = g.nodes.filter((v) => v.container)
    .map((v) => ({ v: v.index, x0: p.x[v.index], y0: p.y[v.index], x1: p.x[v.index] + p.w[v.index], y1: p.y[v.index] + p.h[v.index] }));
  return new Grid(flow, lines, col, row, rankSorted, containers);
}

/** A copy of a placement (for emitting a grid without touching the state's). */
export function copyPlacement(p: PlacementState): PlacementState {
  return { x: p.x.slice(), y: p.y.slice(), w: p.w.slice(), h: p.h.slice(), grid: p.grid };
}
