/**
 * Snaking a long flow through a grid, instead of folding it.
 *
 * `ribbon.ts` was the first answer to a strip and it is the wrong shape of
 * answer. A ribbon cuts the ranks into bands of `k` and stacks the bands, so
 * band two *begins again* at the left margin: the edge from the last rank of
 * one band to the first rank of the next has to fly the full width of the band
 * backwards. On the eight-rank authentication flow that is a 1200 px connector
 * crossing every column it passes, and it is exactly what the reported
 * screenshot shows — the aspect ratio was fixed and the drawing still read
 * badly, because the fold traded one long shape for three long edges.
 *
 * A serpentine makes the opposite cut. Where a ribbon groups `k` consecutive
 * ranks *along* the reading axis, this groups them *across* it: `k` consecutive
 * ranks become one column, stacked. A column is one rank wide and `k` ranks
 * tall, so `n` ranks make `ceil(n / k)` columns instead of `k` columns and
 * `n / k` bands — the drawing turns the other way round, and, the point, the
 * wrap never travels. Rank `k-1` sits at the bottom of column 0 and rank `k`
 * sits at the bottom of column 1, side by side, so the connector between them
 * is a short straight hop. The snake then climbs that column and the next
 * transition happens at the top.
 *
 * Measured against the renderer we were compared with, on the flow
 *
 *     User → Login → Creds → MFA → Code → Verify → Session → Dashboard
 *
 * (eight ranks, two back edges) their drawing is five columns by two rows:
 *
 *     col:      0        1              2               3              4
 *     row 0:           Login        Enter MFA Code   Code Valid?
 *     row 1:  User     Valid Creds?  MFA Enabled?    Create Session  Dashboard
 *
 * Note what that is. Ranks 1 and 2 share column 1; ranks 3 and 4 share column
 * 2; ranks 5 and 6 share column 3. The chain goes right, down, right, up,
 * right, down, right — a boustrophedon with two rows and a first column of
 * one. Reproducing it needs no scoring heuristic and no search over
 * arrangements, only the rule in `snakeRows` below: **a column continues from
 * the row the column before it ended on.** That rule, applied to the chunking
 * (1, 2, 2, 2, 1), reproduces their drawing node for node, including
 * Dashboard sitting on the lower row rather than the upper one.
 *
 * What this does not do, deliberately: re-rank, re-order within a rank, or
 * re-route. It is a post-pass over a finished placement, cheap enough to try at
 * every row count and every offset and keep whichever the caller scores best.
 *
 * ── where this sits in the literature ──
 *
 * The operation has a name: **wrapping**. Rüegg & von Hanxleden, "Wrapping
 * Layered Graphs", Diagrams 2018 (doi:10.1007/978-3-319-91376-6_72) states the
 * Wrapping Layered Graphs Problem as finding "cut indices that split a given
 * layering into chunks that are drawn side-by-side with a preferably small
 * number of edges wrapping backwards", for "an improved presentation of narrow
 * graphs". "Rank compaction" and "layer coalescing", which is what this looked
 * like from the outside, are not terms of art.
 *
 * ELK implements WLGP, in this same pipeline slot — a post-layering
 * intermediate processor — which is worth knowing, because it means the
 * post-pass placement is the established one and not a shortcut. What ELK
 * cannot do is this fold. Its wrapping is **row-major**: chunk `n+1` moves into
 * layer 1, so the drawing carriage-returns and the WLGP objective, minimising
 * backward-wrapping edges, is a genuine cost to be traded against. Folding
 * column-major drives that term to **zero by construction** — there is no
 * carriage return to wrap backwards — which is the argument for this in one
 * line. Measured on an eight-node chain, elkjs `wrapping=MULTI_EDGE` gives
 * `[n0..n3][n4..n7]`, a row-major 4 × 2 with a return edge; its cuts are always
 * balanced, so 5-then-3 is unreachable without the manual cut list, which its
 * JS binding cannot pass at all.
 *
 * Neither is Coffman–Graham the answer, which was the first guess: it bounds
 * nodes per layer and cannot shorten a chain, and elkjs confirms it — with
 * `COFFMAN_GRAHAM` and `layerBound=4` the eight-chain still comes out one row.
 * Nor is it `ratio=compress` in Graphviz, which constrains the x-coordinate
 * simplex long after the ranks are fixed, nor anything in dagre, which has no
 * aspect or wrapping option at all.
 *
 * AntV G6 ships a "Snake Layout" with the same shape of API (`cols`, `colGap`,
 * `rowGap`, `clockwise`) and a default `cols` of 5 — which, given that the
 * drawing reproduced above is five columns wide, is suggestive about what the
 * renderer we were measured against is running. G6's snake is row-major too.
 *
 * On choosing the row count, ELK's `ARDCutIndexHeuristic` solves
 * `rows = round(sqrt(sumWidth / (dar * maxHeight)))` with `dar` defaulting to
 * 1.6. `rowCounts` below offers a small range and lets the caller score them
 * instead, which subsumes that formula and also searches the phase — and the
 * phase is not optional: on the measured chart, phase 1 gives zero edges
 * spanning two columns and phase 0 gives one, which is the difference between
 * zero crossings and two.
 */
import type { Placement } from './types.ts';
import { ranksOf } from './ranks.ts';

export interface SerpentineInput {
  /** a finished placement, one entry per node */
  items: Placement[];
  /** the axis the ranks advance along: 'x' for LR/RL, 'y' for TB/BT */
  axis: 'x' | 'y';
  /** gap between one column and the next, along the ranks' axis */
  gapAlong: number;
  /** gap between one row and the next, across it */
  gapAcross: number;
  /**
   * Lay a rank's members side by side *along* the column instead of stacking
   * them across it. See `snake`.
   */
  spread?: boolean;
  /**
   * A0 PR 5.4, structural folding: shapes whose rank is a decision row (a
   * decision with an outcome beside it on its own rank, M23). Such a rank is
   * always laid side by side along the column — across the column's own
   * flow — so the row stays a row once folded; stacked, it would run along
   * the flow and stop being one.
   */
  rows?: ReadonlySet<string>;
}

/**
 * Structural folding (A0 PR 5.4), on: in a decision-row build the import
 * passes its rows to the snake (`SerpentineInput.rows`), and a row variant
 * whose fold turned its rows is judged by the compiler's objective. A tool
 * may turn it off to measure without it (`tools/compiler/experiments.mjs`).
 */
let keepRows = true;
export function setStructuralFold(on: boolean): boolean { const prev = keepRows; keepRows = on; return prev; }
export const structuralFold = (): boolean => keepRows;

export interface Snake {
  items: Placement[];
  /** which row each node ended up in — exact, not re-derived from geometry */
  rowOf: Map<string, number>;
  /** which column each node ended up in */
  colOf: Map<string, number>;
  /** the rank each node came from — the snake's own visit order */
  rankOf: Map<string, number>;
  rows: number;
  cols: number;
}

/** How many ranks go in each column, left to right. */
export function chunkRanks(rankCount: number, rows: number, first: number): number[] {
  if (rows < 1 || rankCount < 1) return [rankCount];
  const head = Math.max(1, Math.min(rows, first, rankCount));
  const out = [head];
  for (let left = rankCount - head; left > 0; left -= rows) out.push(Math.min(rows, left));
  return out;
}

/**
 * The row each rank lands on, given the column sizes and a row count.
 *
 * The whole of the snake is here, and the rule is: **a column enters as close
 * as it can to the row the column before it left from.** For a chart whose
 * columns are all the same height that is exactly a boustrophedon — down,
 * across, up, across, down — and the transition between two columns is a
 * straight sideways hop, which is the entire reason to prefer this to wrapping
 * the ranks into bands.
 *
 * It is stated as a choice over runs rather than as a direction that flips,
 * because a flipping direction is wrong the moment the columns are not all the
 * same height. Columns (2,3,3) in a three-row grid: the first column ends on
 * row 1, the second needs all three rows, and there is no contiguous run of
 * three that starts at row 1. A direction-flipping walk bounces off the
 * boundary mid-column and visits row 1 twice — which silently drops a rank,
 * because two ranks then claim the same cell. Enumerating the valid runs and
 * picking the nearest entry cannot do that: every run is contiguous, in range,
 * and exactly `size` cells long, by construction.
 *
 * Returns one array of row indices per column.
 */
export function snakeRows(columns: number[], rows: number): number[][] {
  const out: number[][] = [];
  let prevExit = 0;
  let prevDown = false;
  for (const size of columns) {
    const m = Math.max(1, Math.min(size, rows));
    let best: { rows: number[]; exit: number; down: boolean } | null = null;
    let bestKey: [number, number, number] = [Infinity, Infinity, Infinity];
    for (const down of [true, false]) {
      for (let start = 0; start + m <= rows; start++) {
        const entry = down ? start : start + m - 1;
        const exit = down ? start + m - 1 : start;
        const run = down
          ? Array.from({ length: m }, (_, i) => start + i)
          : Array.from({ length: m }, (_, i) => start + m - 1 - i);
        const key: [number, number, number] = [
          Math.abs(entry - prevExit),     // keep the inter-column hop straight
          down === prevDown ? 1 : 0,      // then alternate, which is the snake
          -(m - 1),                       // then prefer a full traversal
        ];
        if (key[0] < bestKey[0]
          || (key[0] === bestKey[0] && key[1] < bestKey[1])
          || (key[0] === bestKey[0] && key[1] === bestKey[1] && key[2] < bestKey[2])) {
          bestKey = key;
          best = { rows: run, exit, down };
        }
      }
    }
    // `m >= 1` and `m <= rows` make at least one run valid, always
    out.push(best!.rows);
    prevExit = best!.exit;
    prevDown = best!.down;
  }
  return out;
}

/** Row counts worth trying, nearest-square first. `[]` when folding is moot. */
export function rowCounts(rankCount: number): number[] {
  if (rankCount < 4) return [];
  const out: number[] = [];
  for (let r = 2; r <= Math.min(rankCount - 1, 6); r++) out.push(r);
  return out.sort((a, b) =>
    Math.abs(a - rankCount / a) - Math.abs(b - rankCount / b) || a - b);
}

/**
 * Lay the ranks of `items` into `rows` rows, snaking.
 *
 * `first` is how many ranks the leftmost column takes, which is the only free
 * parameter besides the row count: offsetting the chunking by one is what turns
 * (2,2,2,2) into (1,2,2,2,1), and on the measured chart the offset one is the
 * arrangement that reads correctly. The caller scores both.
 */
export function snake(input: SerpentineInput, rows: number, first = rows): Snake {
  const { items, axis, gapAlong, gapAcross } = input;
  const flat = (): Snake => ({
    items: items.map((p) => ({ ...p })),
    rowOf: new Map(items.map((p) => [p.id, 0])),
    colOf: new Map(items.map((p) => [p.id, 0])),
    rankOf: ranksOf(items, input.axis),
    rows: 1,
    cols: 1,
  });
  if (rows < 1 || items.length === 0) return flat();

  const along = axis;                              // ranks advance along this
  const across = axis === 'x' ? 'y' : 'x';         // rows stack along this
  const alongSize = axis === 'x' ? 'w' : 'h';
  const acrossSize = axis === 'x' ? 'h' : 'w';

  const rank = ranksOf(items, axis);
  const rankCount = new Set(rank.values()).size;
  if (rankCount < 2) return flat();

  const members = new Map<number, Placement[]>();
  for (const p of items) {
    const r = rank.get(p.id)!;
    const list = members.get(r);
    if (list) list.push(p); else members.set(r, [p]);
  }

  const columns = chunkRanks(rankCount, rows, first);
  if (columns.length < 2) return flat();
  const rowsOf = snakeRows(columns, rows);

  /** extent of a set of boxes on one axis */
  const extent = (list: Placement[], key: 'x' | 'y', size: 'w' | 'h'): [number, number] => {
    let lo = Infinity, hi = -Infinity;
    for (const p of list) {
      const v = p[key] as number;
      if (v < lo) lo = v;
      if (v + (p[size] as number) > hi) hi = v + (p[size] as number);
    }
    return [lo, hi];
  };

  // Which ranks land in which (column, row) cell.
  const cell = new Map<string, number>();          // `col,row` -> rank
  let next = 0;
  columns.forEach((size, col) => {
    for (let i = 0; i < size; i++) cell.set(`${col},${rowsOf[col][i]}`, next++);
  });

  // Row heights are global, so a node on row 1 of one column lines up with a
  // node on row 1 of the next. Packing each column independently would save a
  // few pixels and cost the alignment that makes a snake readable.
  const rowSpan: number[] = Array.from({ length: rows }, () => 0);
  const colSpan: number[] = columns.map(() => 0);
  /**
   * `spread`: a rank's members sit side by side along the column, in the order
   * the ranking already gave them across it.
   *
   * Stacked, two consecutive two-member ranks in one column read top to
   * bottom as a, b, a', b' — so the chains a → a' and b → b' each have to jump
   * the other's node. Reported on the incident runbook (Fix in business hours,
   * Declare an incident, No incident, Assign incident commander) and the cause
   * of `delivery`'s two routed crossings. Spread, they are two lanes.
   * `layered` has already ordered each rank to minimise crossings with its
   * neighbours, so keeping that order keeps the lanes consistent.
   */
  // Only ranks in a run of parallel chains spread: a rank with several
  // members whose neighbour in the same column also has several. A lone
  // two-member rank stacks fine, and spreading it anyway only widened the
  // column — measured on `dense` and `parcel`, where it added routed crossings.
  const colOfRank = new Map<number, number>();
  for (const [key, r] of cell) colOfRank.set(r, Number(key.split(',')[0]));
  const multi = (r: number): boolean => (members.get(r)?.length ?? 0) > 1;
  const isRow = (r: number): boolean => !!input.rows?.size && multi(r) && members.get(r)!.some((p) => input.rows!.has(p.id));
  const spreads = (r: number): boolean => isRow(r) || (!!input.spread && multi(r)
    && [r - 1, r + 1].some((q) => multi(q) && colOfRank.get(q) === colOfRank.get(r)));
  const inOrder = (list: Placement[]): Placement[] =>
    [...list].sort((a, b) => (a[across] as number) - (b[across] as number));
  const lengthAlong = (list: Placement[]): number =>
    list.reduce((t, p) => t + (p[alongSize] as number), 0) + gapAcross * (list.length - 1);
  for (let col = 0; col < columns.length; col++) {
    for (let row = 0; row < rows; row++) {
      const r = cell.get(`${col},${row}`);
      if (r === undefined) continue;
      const list = members.get(r)!;
      if (spreads(r)) {
        rowSpan[row] = Math.max(rowSpan[row], ...list.map((p) => p[acrossSize] as number));
        colSpan[col] = Math.max(colSpan[col], lengthAlong(list));
        continue;
      }
      const [a0, a1] = extent(list, across, acrossSize);
      const [b0, b1] = extent(list, along, alongSize);
      rowSpan[row] = Math.max(rowSpan[row], a1 - a0);
      colSpan[col] = Math.max(colSpan[col], b1 - b0);
    }
  }

  const rowAt: number[] = [];
  let acc = 0;
  for (let row = 0; row < rows; row++) { rowAt[row] = acc; acc += rowSpan[row] + gapAcross; }
  const colAt: number[] = [];
  acc = 0;
  for (let col = 0; col < columns.length; col++) { colAt[col] = acc; acc += colSpan[col] + gapAlong; }

  const out: Placement[] = [];
  const rowOf = new Map<string, number>();
  const colOf = new Map<string, number>();
  const rankOf = new Map<string, number>();
  for (let col = 0; col < columns.length; col++) {
    for (let row = 0; row < rows; row++) {
      const r = cell.get(`${col},${row}`);
      if (r === undefined) continue;
      const list = members.get(r)!;
      if (spreads(r)) {
        // side by side along the column, centred in it; each node centred in
        // the row band
        let at = colAt[col] + (colSpan[col] - lengthAlong(list)) / 2;
        for (const p of inOrder(list)) {
          rowOf.set(p.id, row);
          colOf.set(p.id, col);
          rankOf.set(p.id, r);
          out.push({
            ...p,
            [along]: at,
            [across]: rowAt[row] + (rowSpan[row] - (p[acrossSize] as number)) / 2,
          } as Placement);
          at += (p[alongSize] as number) + gapAcross;
        }
        continue;
      }
      const [a0, a1] = extent(list, across, acrossSize);
      // centre the rank in its row band, and each node in its column — the
      // ranks in one column are different widths and a left edge in common
      // reads as an accident
      const acrossPad = (rowSpan[row] - (a1 - a0)) / 2;
      for (const p of list) {
        rowOf.set(p.id, row);
        colOf.set(p.id, col);
        rankOf.set(p.id, r);
        const alongPad = (colSpan[col] - (p[alongSize] as number)) / 2;
        out.push({
          ...p,
          [along]: colAt[col] + alongPad,
          [across]: rowAt[row] + acrossPad + ((p[across] as number) - a0),
        } as Placement);
      }
    }
  }
  // A snake that dropped a node is not a worse layout, it is a broken
  // document — every caller downstream looks nodes up by id. Bail to the input
  // rather than emit one.
  if (out.length !== items.length) return flat();
  return { items: out, rowOf, colOf, rankOf, rows, cols: columns.length };
}

/**
 * The fraction of edges that advance the way a reader moves, on a snake.
 *
 * Reading order, not raw direction. On a boustrophedon the axis test is
 * meaningless on its own: half the columns are entered from the bottom and
 * half from the top, and a connector that climbs a column is neither forward
 * nor backward along the reading axis — it is the turn at the end of a line.
 * So an edge counts as forward when it reaches a later column, or stays in its
 * column and moves to a row the snake visits later. Anything else counts
 * against.
 *
 * `visitOrder` is the snake's own sequence, so this cannot be fooled by a
 * candidate that redefines which way is forward.
 */
export function snakeReading(
  s: Snake,
  edges: { from: string; to: string }[],
): number {
  let forward = 0;
  let counted = 0;
  for (const e of edges) {
    const a = s.colOf.get(e.from);
    const b = s.colOf.get(e.to);
    if (a === undefined || b === undefined) continue;
    if (b !== a) { counted++; if (b > a) forward++; continue; }
    const ra = s.rowOf.get(e.from)!;
    const rb = s.rowOf.get(e.to)!;
    if (ra === rb) continue;                       // same cell: neither way
    counted++;
    // inside one column the snake runs in whichever direction it entered, so
    // "later" is the rank order, not the row index
    if ((s.rankOf.get(e.to) ?? 0) > (s.rankOf.get(e.from) ?? 0)) forward++;
  }
  return counted === 0 ? 1 : forward / counted;
}
