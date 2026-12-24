/**
 * Format painter — copy the resolved look of one object onto others.
 *
 * "Resolved" means theme style plus per-object overrides flattened into one
 * patch, so pasting reproduces the source exactly even when the two objects
 * inherit different theme keys. Geometry, text and identity never travel.
 */
import type { DEdge, DNode, EdgeStyle, ID, NodeStyle, Theme } from '../engine/types';
import { useEditor } from '../engine/store';

export interface StyleClip {
  target: 'node' | 'edge';
  styleKey?: string;
  style: NodeStyle & EdgeStyle;
  /** what was copied, for the button tooltip */
  from: string;
}

let clip: StyleClip | null = null;
const listeners = new Set<() => void>();

export const styleClip = (): StyleClip | null => clip;
export function subscribeStyleClip(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
const ping = () => listeners.forEach((l) => l());

export function resolvedNodeStyle(theme: Theme, n: DNode): NodeStyle {
  return { ...(theme.node[n.styleKey ?? n.kind] ?? theme.node.process ?? {}), ...(n.style ?? {}) };
}
export function resolvedEdgeStyle(theme: Theme, e: DEdge): EdgeStyle {
  return { ...(theme.edge[e.styleKey ?? 'default'] ?? {}), ...(e.style ?? {}) };
}

/** Copy from the first selected node, else the first selected edge. */
export function copyStyle(): StyleClip | null {
  const { doc, sel } = useEditor.getState();
  const node = sel.nodes.map((i) => doc.nodes[i]).find(Boolean);
  if (node) {
    clip = {
      target: 'node',
      styleKey: node.styleKey ?? node.kind,
      style: resolvedNodeStyle(doc.theme, node),
      from: node.text?.slice(0, 24) || node.kind,
    };
    ping();
    return clip;
  }
  const edge = sel.edges.map((i) => doc.edges[i]).find(Boolean);
  if (edge) {
    clip = {
      target: 'edge',
      styleKey: edge.styleKey ?? 'default',
      style: resolvedEdgeStyle(doc.theme, edge),
      from: edge.label?.slice(0, 24) || 'connector',
    };
    ping();
    return clip;
  }
  return null;
}

/** Paint the clipboard style onto every selected object of the same target. */
export function pasteStyle(ids?: { nodes: ID[]; edges: ID[] }): number {
  if (!clip) return 0;
  const st = useEditor.getState();
  const sel = ids ?? st.sel;
  const c = clip;
  const targets = c.target === 'node' ? sel.nodes : sel.edges;
  if (!targets.length) return 0;
  let n = 0;
  st.mutate('Paste style', (d) => {
    for (const id of targets) {
      const o = c.target === 'node' ? d.nodes[id] : d.edges[id];
      if (!o) continue;
      o.styleKey = c.styleKey;
      o.style = { ...c.style };
      n++;
    }
  });
  return n;
}

export function canPasteStyle(): boolean {
  if (!clip) return false;
  const { sel } = useEditor.getState();
  return clip.target === 'node' ? sel.nodes.length > 0 : sel.edges.length > 0;
}

export function clearStyleClip(): void { clip = null; ping(); }
