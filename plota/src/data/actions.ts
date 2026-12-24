/**
 * Every document write these features make goes through here, and every one of
 * them is a single `store.mutate` — so tables, shape data, imports and
 * conditional formatting are all one undo step each.
 */
import type { DNode, Doc, ID, ShapeKind, Vec } from '../engine/types.ts';
import { useEditor } from '../engine/store.ts';
import { defaultSize } from '../engine/shapes.ts';
import { stencilDefaultStyle, stencilDefaultText } from '../stencils/catalog.ts';
import {
  defaultTable, readTable, withCell, withCol, withColBoundary, withRow, withoutCol, withoutRow,
  tableSize, type TableModel,
} from '../stencils/table.ts';
import { badgeText, readData, toMeta, type ShapeData } from './props.ts';
import { applyRules, readRules, RULES_META, type FormatRule } from './rules.ts';
import { adoptImport, type ImportResult } from './importModel.ts';
import { viewCentre } from '../assets/images.ts';

const ed = () => useEditor.getState();

export const selectedNode = (): DNode | undefined => {
  const s = ed();
  const id = s.sel.nodes[0];
  return id ? s.doc.nodes[id] : undefined;
};

export const selectedTable = (): DNode | undefined => {
  const n = selectedNode();
  return n?.kind === 'table' ? n : undefined;
};

/** Drop a stencil node, carrying its library default style. */
export function insertStencil(kind: ShapeKind, at?: Vec, patch: Partial<DNode> = {}): ID {
  const style = stencilDefaultStyle(kind);
  const text = stencilDefaultText(kind);
  ed().armNodeInit({ ...(style ? { style } : {}), ...(text ? { text } : {}), ...patch, silent: true });
  const id = ed().addNode(kind, at ?? viewCentre());
  ed().select({ nodes: [id], edges: [] });
  return id;
}

/** Arm a drag so the dropped node gets the stencil's default style. */
export function armStencilDrag(kind: ShapeKind, patch: Partial<DNode> = {}): void {
  const style = stencilDefaultStyle(kind);
  const text = stencilDefaultText(kind);
  ed().armNodeInit({ ...(style ? { style } : {}), ...(text ? { text } : {}), ...patch, silent: true });
}

// ───────────────────────────────────────────────── tables
export function insertTable(cols = 3, rows = 3, at?: Vec): ID {
  const model = defaultTable(cols, rows);
  const [w, h] = tableSize(model);
  return insertStencil('table', at, { w, h, meta: { table: model }, text: '' });
}

function editTable(id: ID, label: string, fn: (m: TableModel) => TableModel): void {
  ed().mutate(label, (d) => {
    const n = d.nodes[id];
    if (!n || n.kind !== 'table') return;
    const next = fn(readTable(n));
    n.meta = { ...(n.meta ?? {}), table: next };
    // keep the row height sane as rows come and go
    const rowH = Math.max(22, Math.min(48, n.h / Math.max(1, readTable(n).rows)));
    n.h = Math.max(28, Math.round(rowH * next.rows));
  });
}

export const addTableRow = (id: ID, at?: number): void => editTable(id, 'Add table row', (m) => withRow(m, at));
export const removeTableRow = (id: ID, at?: number): void => editTable(id, 'Remove table row', (m) => withoutRow(m, at));
export const addTableColumn = (id: ID, at?: number): void => editTable(id, 'Add table column', (m) => withCol(m, at));
export const removeTableColumn = (id: ID, at?: number): void => editTable(id, 'Remove table column', (m) => withoutCol(m, at));
export const setTableCell = (id: ID, row: number, col: number, value: string): void =>
  editTable(id, 'Edit cell', (m) => withCell(m, row, col, value));
export const setTableHeader = (id: ID, header: boolean): void =>
  editTable(id, header ? 'Header row on' : 'Header row off', (m) => ({ ...m, header }));

/** Live column resize: quiet while dragging, sealed with `commitColumns()`. */
export function dragTableColumn(id: ID, boundary: number, fraction: number): void {
  ed().mutateQuiet((d) => {
    const n = d.nodes[id];
    if (!n || n.kind !== 'table') return;
    n.meta = { ...(n.meta ?? {}), table: withColBoundary(readTable(n), boundary, fraction) };
  });
}
export const commitColumns = (): void => ed().commit('Resize table column');

// ───────────────────────────────────────────────── shape data
/** Write the shape data of one node, refresh its badge, re-apply the rules. */
export function writeNodeData(id: ID, data: ShapeData, label = 'Shape data'): void {
  ed().mutate(label, (d) => {
    const n = d.nodes[id];
    if (!n) return;
    const meta = { ...(n.meta ?? {}) } as Record<string, unknown>;
    const payload = toMeta(data);
    if (payload) meta.data = payload; else delete meta.data;
    n.meta = Object.keys(meta).length ? meta : undefined;
    const badge = badgeText(data);
    if (badge) n.badge = badge; else if (n.badge !== undefined) delete n.badge;
    applyRules(d as Doc);
  });
}

export const nodeData = (n: DNode | undefined): ShapeData => readData(n);

// ───────────────────────────────────────────────── conditional formatting
export function writeRules(rules: FormatRule[], label = 'Formatting rules'): void {
  ed().mutate(label, (d) => {
    const meta = { ...(d.meta ?? {}) } as Record<string, unknown>;
    if (rules.length) meta[RULES_META] = rules; else delete meta[RULES_META];
    d.meta = Object.keys(meta).length ? meta : undefined;
    applyRules(d as Doc, rules);
  });
}

export function applyRulesNow(): number {
  let changed = 0;
  ed().mutate('Apply formatting rules', (d) => { changed = applyRules(d as Doc); });
  return changed;
}

export const currentRules = (): FormatRule[] => readRules(ed().doc);

// ───────────────────────────────────────────────── import
/** Insert a built import in one step and select what arrived. */
export function insertImport(result: ImportResult, label = 'Import data'): { nodes: ID[]; edges: ID[] } {
  const { nodes, edges } = adoptImport(ed().doc, result);
  ed().mutate(label, (d) => {
    for (const n of nodes) { d.nodes[n.id] = n; d.order.push(n.id); }
    for (const e of edges) d.edges[e.id] = e;
    applyRules(d as Doc);
  });
  const ids = { nodes: nodes.map((n) => n.id), edges: edges.map((e) => e.id) };
  ed().select(ids);
  return ids;
}

/** Grow the page so freshly imported content is not off-canvas. */
export function fitPageToContent(pad = 80): void {
  ed().mutate('Fit page', (d) => {
    let w = d.width, h = d.height;
    for (const n of Object.values(d.nodes)) {
      w = Math.max(w, Math.round(n.x + n.w + pad));
      h = Math.max(h, Math.round(n.y + n.h + pad));
    }
    d.width = w; d.height = h;
  });
}

export const defaultDropSize = (kind: ShapeKind): [number, number] => defaultSize(kind);
