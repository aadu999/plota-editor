/**
 * Rect → node lookup for content-driven stencils.
 *
 * `ShapeDef.decor(rect)` is the only hook the canvas and the SVG exporter both
 * call, and it receives geometry, not the node. Shapes whose drawing depends on
 * the node's content (a table's cells, a UML class' compartments, an ERD
 * entity's attribute rows) therefore look the node up here by its rectangle.
 *
 * The index is refreshed from the editor store on every document change (and
 * can be primed explicitly by an exporter). Two nodes with byte-identical
 * geometry are indistinguishable — they are drawn on top of each other anyway,
 * so the first one wins. When no node is found the stencil falls back to a
 * sensible generic drawing, which is what keeps previews of foreign documents
 * (figure thumbnails, imported files) rendering.
 */
import type { DNode, Doc, NodeStyle, Rect, Theme } from '../engine/types.ts';

const key = (r: { x: number; y: number; w: number; h: number }): string =>
  `${Math.round(r.x * 10)}:${Math.round(r.y * 10)}:${Math.round(r.w * 10)}:${Math.round(r.h * 10)}`;

let index = new Map<string, DNode>();
let theme: Theme | undefined;

/** Re-index a document. Cheap: one pass over the node table. */
export function indexDoc(doc: Doc | null | undefined): void {
  const next = new Map<string, DNode>();
  for (const n of Object.values(doc?.nodes ?? {})) {
    const k = key(n);
    if (!next.has(k)) next.set(k, n);
  }
  index = next;
  theme = doc?.theme;
}

/**
 * The theme style a node is drawn with, before and after its own overrides —
 * resolved the way both renderers resolve it (key, kind, then the document's
 * `process`). Content-driven stencils draw their own text, and need the
 * document's ink to do it: a hard-coded navy vanished on a dark palette
 * (VISUAL-1). Empty objects when no document is indexed.
 */
export function nodeInks(n: DNode | undefined): { base: NodeStyle; full: NodeStyle } {
  const t = theme?.node;
  const base: NodeStyle = (n && t && (t[n.styleKey ?? n.kind] ?? t[n.kind] ?? t.process)) || {};
  return { base, full: { ...base, ...(n?.style ?? {}) } };
}

/** The node currently drawn at `r`, if the index knows about it. */
export function nodeAt(r: Rect): DNode | undefined {
  return index.get(key(r));
}

export function clearNodeIndex(): void { index = new Map(); }
