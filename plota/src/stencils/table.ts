/**
 * The `table` shape's data model and geometry.
 *
 * Rows, columns and cell text live in `DNode.meta.table`; column widths are
 * stored as fractions of the node width so a table keeps its proportions when
 * the node is resized. Everything in this module is pure — the canvas overlay,
 * the stencil's `decor()` and the commands all drive the same helpers.
 */
import type { DNode, Rect } from '../engine/types.ts';
import { clamp, decorPath, decorText, fitLabel, linePath, n2, safeH, safeW } from './geom.ts';

export interface TableModel {
  cols: number;
  rows: number;
  /** column widths as fractions of the table width, summing to 1 */
  colW: number[];
  /** style the first row as a header */
  header: boolean;
  /** cells[row][col]; ragged input is normalised on read */
  cells: string[][];
}

export const TABLE_META = 'table';

export function defaultTable(cols = 3, rows = 3): TableModel {
  const cells: string[][] = [];
  for (let r = 0; r < rows; r++) {
    cells.push(Array.from({ length: cols }, (_, c) => (r === 0 ? `Column ${c + 1}` : '')));
  }
  return { cols, rows, colW: Array.from({ length: cols }, () => 1 / cols), header: true, cells };
}

const normWidths = (w: unknown, cols: number): number[] => {
  const raw = Array.isArray(w) ? w.map((v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0)) : [];
  const out = Array.from({ length: cols }, (_, i) => raw[i] ?? 0);
  const sum = out.reduce((a, b) => a + b, 0);
  if (sum <= 0) return Array.from({ length: cols }, () => 1 / cols);
  return out.map((v) => (v > 0 ? v / sum : 0.0001)).map((v, _i, arr) => v / arr.reduce((a, b) => a + b, 0));
};

/** Read (and repair) the table model on a node. Never throws. */
export function readTable(node: Pick<DNode, 'meta'> | null | undefined): TableModel {
  const raw = (node?.meta as Record<string, unknown> | undefined)?.[TABLE_META] as Partial<TableModel> | undefined;
  if (!raw || typeof raw !== 'object') return defaultTable();
  const cols = clamp(Math.round(Number(raw.cols) || 0) || 3, 1, 24);
  const rows = clamp(Math.round(Number(raw.rows) || 0) || 3, 1, 200);
  const src = Array.isArray(raw.cells) ? raw.cells : [];
  const cells: string[][] = [];
  for (let r = 0; r < rows; r++) {
    const row = Array.isArray(src[r]) ? (src[r] as unknown[]) : [];
    cells.push(Array.from({ length: cols }, (_, c) => (row[c] === undefined || row[c] === null ? '' : String(row[c]))));
  }
  return { cols, rows, colW: normWidths(raw.colW, cols), header: raw.header !== false, cells };
}

export const isTableNode = (n: Pick<DNode, 'kind'> | null | undefined): boolean => n?.kind === 'table';

/** Natural size for a table of this shape. */
export const tableSize = (m: TableModel): [number, number] =>
  [Math.max(160, Math.min(1200, m.cols * 130)), Math.max(60, Math.min(900, m.rows * 34))];

export interface TableGeometry {
  /** x of every vertical grid line, left edge first, right edge last */
  xs: number[];
  /** y of every horizontal grid line, top edge first, bottom edge last */
  ys: number[];
  rowH: number;
  cell(row: number, col: number): Rect;
}

export function tableGeometry(r: Rect, m: TableModel): TableGeometry {
  const w = safeW(r), h = safeH(r);
  const xs: number[] = [r.x];
  let acc = 0;
  for (let c = 0; c < m.cols; c++) { acc += m.colW[c] ?? 1 / m.cols; xs.push(r.x + w * Math.min(1, acc)); }
  xs[xs.length - 1] = r.x + w;
  const rowH = h / m.rows;
  const ys = Array.from({ length: m.rows + 1 }, (_, i) => r.y + rowH * i);
  return {
    xs, ys, rowH,
    cell: (row, col) => ({
      x: xs[Math.min(col, m.cols - 1)],
      y: ys[Math.min(row, m.rows - 1)],
      w: Math.max(1, xs[Math.min(col + 1, m.cols)] - xs[Math.min(col, m.cols - 1)]),
      h: Math.max(1, rowH),
    }),
  };
}

/**
 * Grid lines, header band and cell text, as a `decor()` fragment. The decor
 * group inherits the outline colour, which is too pale for text, so the ink is
 * passed in explicitly (the node's own text colour when it is known).
 */
export function tableDecor(r: Rect, m: TableModel, ink = '#0B1F3A'): string {
  const g = tableGeometry(r, m);
  const w = safeW(r), h = safeH(r);
  const out: string[] = [];

  if (m.header && m.rows > 0) {
    out.push(`<rect x="${n2(r.x)}" y="${n2(r.y)}" width="${n2(w)}" height="${n2(g.rowH)}" ` +
      `fill="currentColor" opacity="0.1" stroke="none"/>`);
  }
  const lines: string[] = [];
  for (let i = 1; i < g.xs.length - 1; i++) lines.push(linePath(g.xs[i], r.y, g.xs[i], r.y + h));
  for (let i = 1; i < g.ys.length - 1; i++) lines.push(linePath(r.x, g.ys[i], r.x + w, g.ys[i]));
  if (lines.length) out.push(decorPath(lines.join(' '), { width: 1 }));

  const size = clamp(g.rowH * 0.42, 6, 13);
  const padX = clamp(w * 0.012, 3, 8);
  for (let row = 0; row < m.rows; row++) {
    for (let col = 0; col < m.cols; col++) {
      const text = m.cells[row]?.[col];
      if (!text) continue;
      const c = g.cell(row, col);
      if (c.w < 8 || c.h < 7) continue;
      out.push(decorText(
        c.x + padX, c.y + c.h / 2 + size * 0.35,
        fitLabel(text, c.w - padX * 2, size, m.header && row === 0 ? 700 : 400),
        { size, weight: m.header && row === 0 ? 700 : 400, fill: ink },
      ));
    }
  }
  return out.join('');
}

// ───────────────────────────────────────────── mutations (pure)
const cloneCells = (m: TableModel): string[][] => m.cells.map((r) => r.slice());

export function withRow(m: TableModel, at = m.rows): TableModel {
  const cells = cloneCells(m);
  cells.splice(clamp(at, 0, m.rows), 0, Array.from({ length: m.cols }, () => ''));
  return { ...m, rows: m.rows + 1, cells };
}
export function withoutRow(m: TableModel, at = m.rows - 1): TableModel {
  if (m.rows <= 1) return m;
  const cells = cloneCells(m);
  cells.splice(clamp(at, 0, m.rows - 1), 1);
  return { ...m, rows: m.rows - 1, cells };
}
export function withCol(m: TableModel, at = m.cols): TableModel {
  const i = clamp(at, 0, m.cols);
  const cells = cloneCells(m).map((row) => { row.splice(i, 0, ''); return row; });
  const share = 1 / (m.cols + 1);
  const colW = m.colW.map((v) => v * (1 - share));
  colW.splice(i, 0, share);
  return { ...m, cols: m.cols + 1, cells, colW };
}
export function withoutCol(m: TableModel, at = m.cols - 1): TableModel {
  if (m.cols <= 1) return m;
  const i = clamp(at, 0, m.cols - 1);
  const cells = cloneCells(m).map((row) => { row.splice(i, 1); return row; });
  const colW = m.colW.slice();
  const [gone] = colW.splice(i, 1);
  const share = gone / colW.length;
  return { ...m, cols: m.cols - 1, cells, colW: colW.map((v) => v + share) };
}
export function withCell(m: TableModel, row: number, col: number, value: string): TableModel {
  if (row < 0 || row >= m.rows || col < 0 || col >= m.cols) return m;
  const cells = cloneCells(m);
  cells[row][col] = value;
  return { ...m, cells };
}
/** Move the boundary right of column `i` to fraction `f` of the table width. */
export function withColBoundary(m: TableModel, i: number, f: number): TableModel {
  if (i < 0 || i >= m.cols - 1) return m;
  const left = m.colW.slice(0, i).reduce((a, b) => a + b, 0);
  const pair = m.colW[i] + m.colW[i + 1];
  const min = 0.03;
  const want = clamp(f - left, min, Math.max(min, pair - min));
  const colW = m.colW.slice();
  colW[i] = want;
  colW[i + 1] = pair - want;
  return { ...m, colW };
}

/** Table → rows of plain strings (used by the CSV round-trip). */
export const tableToRows = (m: TableModel): string[][] => m.cells.map((r) => r.slice());

export function tableFromRows(rows: string[][], header = true): TableModel {
  const cols = Math.max(1, ...rows.map((r) => r.length));
  const cells = rows.length ? rows.map((r) => Array.from({ length: cols }, (_, c) => r[c] ?? '')) : [['']];
  return { cols, rows: cells.length, colW: Array.from({ length: cols }, () => 1 / cols), header, cells };
}
