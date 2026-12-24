/**
 * Named styles — a small library kept on the document.
 *
 * The style itself lives in `doc.theme.node` / `doc.theme.edge`, exactly where
 * the built-in keys live, so nodes reference it through the existing
 * `styleKey` mechanism and every renderer already understands it. All this
 * module adds is a registry of display names in `doc.meta.namedStyles`.
 */
import type { Doc, EdgeStyle, NamedStyleEntry, NodeStyle } from '../engine/types';
import { useEditor } from '../engine/store';
import { resolvedEdgeStyle, resolvedNodeStyle } from './formatPainter';

export const NAMED_PREFIX = 'named.';

export const slug = (name: string): string =>
  NAMED_PREFIX + (name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'style');

export function listNamedStyles(doc: Doc): NamedStyleEntry[] {
  const raw = (doc.meta?.namedStyles ?? []) as NamedStyleEntry[];
  return Array.isArray(raw)
    ? raw.filter((e) => e && typeof e.key === 'string'
        && (e.target === 'edge' ? !!doc.theme.edge[e.key] : !!doc.theme.node[e.key]))
    : [];
}

function uniqueKey(doc: Doc, name: string): string {
  const base = slug(name);
  let key = base;
  let i = 2;
  while (doc.theme.node[key] || doc.theme.edge[key]) key = `${base}-${i++}`;
  return key;
}

/** Capture the first selected object's resolved look as a new named style. */
export function createNamedStyle(name: string): string | null {
  const st = useEditor.getState();
  const { doc, sel } = st;
  const node = sel.nodes.map((i) => doc.nodes[i]).find(Boolean);
  const edge = node ? undefined : sel.edges.map((i) => doc.edges[i]).find(Boolean);
  if (!node && !edge) return null;
  const key = uniqueKey(doc, name);
  const target: NamedStyleEntry['target'] = node ? 'node' : 'edge';
  const style: NodeStyle | EdgeStyle = node
    ? resolvedNodeStyle(doc.theme, node)
    : resolvedEdgeStyle(doc.theme, edge!);

  st.mutate('Create style', (d) => {
    if (target === 'node') d.theme.node[key] = { ...(style as NodeStyle) };
    else d.theme.edge[key] = { ...(style as EdgeStyle) };
    const list = listNamedStyles(d).slice();
    list.push({ key, name: name.trim() || key, target });
    d.meta = { ...(d.meta ?? {}), namedStyles: list };
    // everything selected now follows the new style instead of local overrides
    const ids = target === 'node' ? sel.nodes : sel.edges;
    for (const id of ids) {
      const o = target === 'node' ? d.nodes[id] : d.edges[id];
      if (!o) continue;
      o.styleKey = key;
      o.style = undefined;
    }
  });
  return key;
}

/** Point the selection at a named style and drop its local overrides. */
export function applyNamedStyle(key: string): number {
  const st = useEditor.getState();
  const entry = listNamedStyles(st.doc).find((e) => e.key === key);
  if (!entry) return 0;
  const ids = entry.target === 'node' ? st.sel.nodes : st.sel.edges;
  if (!ids.length) return 0;
  st.mutate('Apply style', (d) => {
    for (const id of ids) {
      const o = entry.target === 'node' ? d.nodes[id] : d.edges[id];
      if (!o) continue;
      o.styleKey = key;
      o.style = undefined;
    }
  });
  return ids.length;
}

/** Redefine a named style from the selection — everything using it restyles. */
export function updateNamedStyle(key: string): boolean {
  const st = useEditor.getState();
  const { doc, sel } = st;
  const entry = listNamedStyles(doc).find((e) => e.key === key);
  if (!entry) return false;
  const src = entry.target === 'node'
    ? sel.nodes.map((i) => doc.nodes[i]).find(Boolean)
    : sel.edges.map((i) => doc.edges[i]).find(Boolean);
  if (!src) return false;
  const style = entry.target === 'node'
    ? resolvedNodeStyle(doc.theme, src as never)
    : resolvedEdgeStyle(doc.theme, src as never);
  st.mutate('Update style', (d) => {
    if (entry.target === 'node') d.theme.node[key] = { ...(style as NodeStyle) };
    else d.theme.edge[key] = { ...(style as EdgeStyle) };
    // members lose their local overrides so the redefinition is visible
    const members = entry.target === 'node' ? Object.values(d.nodes) : Object.values(d.edges);
    for (const o of members) if (o.styleKey === key) o.style = undefined;
  });
  return true;
}

export function renameNamedStyle(key: string, name: string): void {
  useEditor.getState().mutate('Rename style', (d) => {
    const list = listNamedStyles(d).map((e) => (e.key === key ? { ...e, name } : e));
    d.meta = { ...(d.meta ?? {}), namedStyles: list };
  });
}

/** Remove a named style; anything using it falls back to its shape default. */
export function deleteNamedStyle(key: string): void {
  useEditor.getState().mutate('Delete style', (d) => {
    const entry = listNamedStyles(d).find((e) => e.key === key);
    d.meta = { ...(d.meta ?? {}), namedStyles: listNamedStyles(d).filter((e) => e.key !== key) };
    if (!entry) return;
    if (entry.target === 'node') {
      delete d.theme.node[key];
      for (const n of Object.values(d.nodes)) if (n.styleKey === key) n.styleKey = n.kind;
    } else {
      delete d.theme.edge[key];
      for (const e of Object.values(d.edges)) if (e.styleKey === key) e.styleKey = 'default';
    }
  });
}

/** How many objects currently use a named style. */
export function usageCount(doc: Doc, entry: NamedStyleEntry): number {
  const pool = entry.target === 'node' ? Object.values(doc.nodes) : Object.values(doc.edges);
  return pool.filter((o) => o.styleKey === entry.key).length;
}
