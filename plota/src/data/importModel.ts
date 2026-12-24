/**
 * Data → diagram. Pure: it turns a list of records (from CSV or JSON) plus a
 * column mapping into nodes and edges, laid out by one of three strategies.
 * The panel previews exactly what this returns and then inserts it in a single
 * `store.mutate`, so an import is one undo step.
 */
import type { DEdge, DNode, Doc, ShapeKind } from '../engine/types.ts';
import { adoptElements, idMinter, type IdMinter, type IdScope } from '../engine/ids.ts';
import { SHAPES, defaultSize } from '../engine/shapes.ts';
import { stencilDefaultStyle, stencilDefaultText } from '../stencils/catalog.ts';
import { coerce, guessType, readData, formatValue, type DataValue } from './props.ts';
import { toCsv } from './csv.ts';

export type LayoutKind = 'grid' | 'tree' | 'rows';
export type ImportMode = 'nodes' | 'edges';

export interface ColumnMapping {
  id?: string;
  text?: string;
  body?: string;
  kind?: string;
  style?: string;
  parent?: string;
}

export interface EdgeMapping { from?: string; to?: string; label?: string }

export interface ImportSpec {
  mode: ImportMode;
  mapping: ColumnMapping;
  edge: EdgeMapping;
  layout: LayoutKind;
  defaultKind: ShapeKind;
  origin: { x: number; y: number };
  gridCols: number;
  gapX: number;
  gapY: number;
  nodeW: number;
  nodeH: number;
  /** columns kept as shape data; empty means "every unmapped column" */
  dataColumns: string[];
  /** treat the tree/parent column as pointing at the id column */
  parentIsId: boolean;
}

export const defaultSpec = (kind: ShapeKind = 'process'): ImportSpec => {
  const [w, h] = defaultSize(kind);
  return {
    mode: 'nodes', mapping: {}, edge: {}, layout: 'grid', defaultKind: kind,
    origin: { x: 120, y: 140 }, gridCols: 4, gapX: 48, gapY: 44,
    nodeW: w, nodeH: h, dataColumns: [], parentIsId: true,
  };
};

export interface ImportResult {
  nodes: DNode[];
  edges: DEdge[];
  warnings: string[];
}

const KIND_BY_NAME = new Map<string, ShapeKind>();
for (const [k, def] of Object.entries(SHAPES)) {
  KIND_BY_NAME.set(k.toLowerCase(), k as ShapeKind);
  KIND_BY_NAME.set(def.label.toLowerCase(), k as ShapeKind);
}

export const resolveKind = (raw: string | undefined, fallback: ShapeKind): ShapeKind =>
  KIND_BY_NAME.get(String(raw ?? '').trim().toLowerCase()) ?? fallback;

const isColour = (s: string): boolean =>
  /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(s.trim()) || /^(rgb|hsl)a?\(/i.test(s.trim());

/** columns that end up as shape data for a record */
function dataFor(rec: Record<string, string>, spec: ImportSpec): Record<string, DataValue> {
  const mapped = new Set(
    [spec.mapping.id, spec.mapping.text, spec.mapping.body, spec.mapping.kind,
     spec.mapping.style, spec.mapping.parent].filter(Boolean) as string[],
  );
  const wanted = spec.dataColumns.length
    ? spec.dataColumns
    : Object.keys(rec).filter((c) => !mapped.has(c));
  const out: Record<string, DataValue> = {};
  for (const c of wanted) {
    const raw = rec[c];
    if (raw === undefined || raw === '') continue;
    out[c] = coerce(guessType(raw), raw);
  }
  return out;
}

function makeNode(rec: Record<string, string>, spec: ImportSpec, warn: (s: string) => void, mint: IdMinter): DNode {
  const kindRaw = spec.mapping.kind ? rec[spec.mapping.kind] : '';
  const kind = resolveKind(kindRaw, spec.defaultKind);
  if (kindRaw && kind === spec.defaultKind && !KIND_BY_NAME.has(kindRaw.trim().toLowerCase())) {
    warn(`unknown shape “${kindRaw}” — used ${spec.defaultKind}`);
  }
  const style = { ...(stencilDefaultStyle(kind) ?? {}) };
  const styleRaw = spec.mapping.style ? (rec[spec.mapping.style] ?? '') : '';
  let styleKey: string | undefined;
  if (styleRaw) {
    if (isColour(styleRaw)) style.fill = styleRaw.trim();
    else styleKey = styleRaw.trim();
  }
  const props = dataFor(rec, spec);
  // a mapped kind brings its own natural proportions; without one every node
  // gets the size configured on the spec
  const [dw, dh] = defaultSize(kind);
  const sized = kind !== spec.defaultKind;
  const node: DNode = {
    id: mint('n'), kind,
    x: 0, y: 0, w: sized ? dw : spec.nodeW, h: sized ? dh : spec.nodeH,
    text: spec.mapping.text ? (rec[spec.mapping.text] ?? '') : (stencilDefaultText(kind) ?? ''),
    body: spec.mapping.body ? (rec[spec.mapping.body] ?? '') : undefined,
    styleKey: styleKey ?? kind,
    layer: 'base',
  };
  if (Object.keys(style).length) node.style = style;
  if (Object.keys(props).length) node.meta = { data: { props } };
  return node;
}

// ───────────────────────────────────────────── layouts
/** the cell the layouts step by — the biggest node actually produced, so a
 *  mapped `kind` column with taller shapes never overlaps */
const cell = (nodes: DNode[], spec: ImportSpec): { w: number; h: number } => ({
  w: Math.max(spec.nodeW, ...nodes.map((n) => n.w)) + spec.gapX,
  h: Math.max(spec.nodeH, ...nodes.map((n) => n.h)) + spec.gapY,
});

function layoutGrid(nodes: DNode[], spec: ImportSpec): void {
  const cols = Math.max(1, Math.round(spec.gridCols));
  const c = cell(nodes, spec);
  nodes.forEach((n, i) => {
    n.x = spec.origin.x + (i % cols) * c.w;
    n.y = spec.origin.y + Math.floor(i / cols) * c.h;
  });
}

function layoutRows(nodes: DNode[], spec: ImportSpec): void {
  const c = cell(nodes, spec);
  nodes.forEach((n, i) => {
    n.x = spec.origin.x;
    n.y = spec.origin.y + i * c.h;
  });
}

/**
 * Tree layout from a parent-id column: depth gives the row, a left-to-right
 * walk gives the column, and every parent is centred over its children.
 * Cycles and dangling parents degrade to roots (with a warning).
 */
export function layoutTree(
  nodes: DNode[], parentOf: Map<string, string | undefined>, keyOf: Map<string, string>, spec: ImportSpec,
  warn: (s: string) => void,
): void {
  const byKey = new Map<string, DNode>();
  nodes.forEach((n) => { const k = keyOf.get(n.id); if (k !== undefined && !byKey.has(k)) byKey.set(k, n); });
  const children = new Map<string, DNode[]>();
  const roots: DNode[] = [];
  for (const n of nodes) {
    const p = parentOf.get(n.id);
    const parent = p ? byKey.get(p) : undefined;
    if (p && !parent) warn(`row “${n.text || n.id}” points at unknown parent “${p}”`);
    if (!parent || parent === n) { roots.push(n); continue; }
    // reject cycles: walk up from the parent
    let cur: DNode | undefined = parent, guard = 0;
    let cyclic = false;
    while (cur && guard++ < nodes.length + 2) {
      if (cur === n) { cyclic = true; break; }
      const pk = parentOf.get(cur.id);
      cur = pk ? byKey.get(pk) : undefined;
    }
    if (cyclic) { warn(`cycle at “${n.text || n.id}” — treated as a root`); roots.push(n); continue; }
    const list = children.get(parent.id) ?? [];
    list.push(n);
    children.set(parent.id, list);
  }
  let cursor = 0;
  const c = cell(nodes, spec);
  const stepX = c.w;
  const stepY = c.h;
  const place = (n: DNode, depth: number): number => {
    const kids = children.get(n.id) ?? [];
    n.y = spec.origin.y + depth * stepY;
    if (!kids.length) {
      n.x = spec.origin.x + cursor * stepX;
      cursor++;
      return n.x;
    }
    const xs = kids.map((k) => place(k, depth + 1));
    n.x = Math.round((Math.min(...xs) + Math.max(...xs)) / 2);
    return n.x;
  };
  roots.forEach((r) => place(r, 0));
}

// ───────────────────────────────────────────── the importer
/**
 * The same import with every id renamed into `doc`: a built import numbers
 * its own shapes from `n_1`, which a document that already has `n_1` would
 * otherwise see overwritten. Parent and endpoint references follow.
 */
export function adoptImport(doc: IdScope, result: ImportResult): ImportResult {
  const { nodes, edges } = adoptElements(doc, result.nodes, result.edges);
  return { ...result, nodes, edges };
}

export function buildImport(records: Array<Record<string, string>>, spec: ImportSpec): ImportResult {
  const warnings: string[] = [];
  const warn = (s: string) => { if (warnings.length < 12 && !warnings.includes(s)) warnings.push(s); };
  const rows = records.filter((r) => Object.values(r).some((v) => String(v).trim() !== ''));
  if (!rows.length) return { nodes: [], edges: [], warnings: ['no rows to import'] };

  // ids local to the result (n_1, n_2, …); `adoptImport` renames them into
  // the document they land in
  const mint = idMinter();
  if (spec.mode === 'edges') return buildEdgeList(rows, spec, warn, warnings, mint);

  const nodes = rows.map((r) => makeNode(r, spec, warn, mint));
  const keyOf = new Map<string, string>();
  const parentOf = new Map<string, string | undefined>();
  rows.forEach((r, i) => {
    const n = nodes[i];
    const key = spec.mapping.id ? (r[spec.mapping.id] ?? '') : (n.text ?? '');
    keyOf.set(n.id, key);
    if (spec.mapping.parent) parentOf.set(n.id, (r[spec.mapping.parent] ?? '').trim() || undefined);
  });

  if (spec.layout === 'tree') {
    if (!spec.mapping.parent) { warn('tree layout needs a parent column — used a grid'); layoutGrid(nodes, spec); }
    else layoutTree(nodes, parentOf, keyOf, spec, warn);
  } else if (spec.layout === 'rows') layoutRows(nodes, spec);
  else layoutGrid(nodes, spec);

  // a parent column also builds real edges when the layout is a tree
  const edges: DEdge[] = [];
  if (spec.mapping.parent && spec.layout === 'tree') {
    const byKey = new Map<string, DNode>();
    nodes.forEach((n) => { const k = keyOf.get(n.id); if (k && !byKey.has(k)) byKey.set(k, n); });
    for (const n of nodes) {
      const p = parentOf.get(n.id);
      const parent = p ? byKey.get(p) : undefined;
      if (!parent || parent === n) continue;
      edges.push({ id: mint('e'), from: { node: parent.id }, to: { node: n.id }, routing: 'orthogonal', styleKey: 'default', layer: 'base' });
    }
  }
  return { nodes, edges, warnings };
}

function buildEdgeList(
  rows: Array<Record<string, string>>, spec: ImportSpec,
  warn: (s: string) => void, warnings: string[], mint: IdMinter,
): ImportResult {
  const from = spec.edge.from, to = spec.edge.to;
  if (!from || !to) return { nodes: [], edges: [], warnings: ['an edge list needs a from and a to column'] };
  const nodes: DNode[] = [];
  const byKey = new Map<string, DNode>();
  const ensure = (label: string): DNode => {
    const key = label.trim();
    const found = byKey.get(key.toLowerCase());
    if (found) return found;
    const n = makeNode({ [spec.mapping.text ?? '__label']: key }, { ...spec, mapping: { ...spec.mapping, text: spec.mapping.text ?? '__label' } }, warn, mint);
    n.text = key;
    byKey.set(key.toLowerCase(), n);
    nodes.push(n);
    return n;
  };
  const edges: DEdge[] = [];
  for (const r of rows) {
    const a = (r[from] ?? '').trim();
    const b = (r[to] ?? '').trim();
    if (!a || !b) { warn('skipped a row with an empty endpoint'); continue; }
    const na = ensure(a), nb = ensure(b);
    edges.push({
      id: mint('e'), from: { node: na.id }, to: { node: nb.id }, routing: 'orthogonal',
      label: spec.edge.label ? (r[spec.edge.label] ?? '') || undefined : undefined,
      styleKey: 'default', layer: 'base',
    });
  }
  if (spec.layout === 'rows') layoutRows(nodes, spec); else layoutGrid(nodes, spec);
  return { nodes, edges, warnings };
}

// ───────────────────────────────────────────── round trip
/** Every node in the document as CSV: geometry, text and shape data. */
export function docToCsv(doc: Pick<Doc, 'nodes' | 'order'>): string {
  const ids = (doc.order?.length ? doc.order : Object.keys(doc.nodes ?? {})).filter((id) => doc.nodes?.[id]);
  const nodes = ids.map((id) => doc.nodes[id]);
  const dataKeys: string[] = [];
  nodes.forEach((n) => Object.keys(readData(n).props).forEach((k) => { if (!dataKeys.includes(k)) dataKeys.push(k); }));
  dataKeys.sort((a, b) => a.localeCompare(b));
  const header = ['id', 'kind', 'text', 'body', 'x', 'y', 'w', 'h', 'parent', ...dataKeys];
  const rows: Array<Array<string | number>> = [header];
  for (const n of nodes) {
    const d = readData(n);
    rows.push([
      n.id, n.kind, n.text ?? '', n.body ?? '', Math.round(n.x), Math.round(n.y),
      Math.round(n.w), Math.round(n.h), n.parent ?? '',
      ...dataKeys.map((k) => formatValue(d.props[k])),
    ]);
  }
  return toCsv(rows);
}
