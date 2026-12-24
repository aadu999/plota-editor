/**
 * Store operations for ERD work: attribute editing, auto-sizing, cardinality
 * presets, and the "drag off an entity into space" convenience that turns the
 * generic connected node the canvas creates into a related entity.
 *
 * Everything goes through the public store API, so nothing here needs the
 * canvas or the inspector to change.
 */
import type { DEdge, DNode, ID } from '../engine/types.ts';
import { useEditor } from '../engine/store.ts';
import { stencilDefaultStyle } from './catalog.ts';
import {
  erdEntitySize, erdEntityStyle, formatAttribute, isErdEntityKind, parseAttributes, toggleMarker,
  type ErdMarker,
} from './erd.ts';
import { cardinalityPatch, type Cardinality } from './erdRelations.ts';

const ed = () => useEditor.getState();

export const selectedEntities = (): DNode[] =>
  ed().sel.nodes.map((id) => ed().doc.nodes[id]).filter((n): n is DNode => isErdEntityKind(n?.kind));

export const selectedErdEdges = (): DEdge[] =>
  ed().sel.edges.map((id) => ed().doc.edges[id]).filter(Boolean);

/** Attribute list of a node, as text lines. */
export const entityAttributes = (n: DNode | undefined): string[] =>
  parseAttributes(n?.body).map((a) => formatAttribute(a));

function writeBody(id: ID, body: string, label: string, resize = true): void {
  ed().mutate(label, (d) => {
    const n = d.nodes[id];
    if (!n) return;
    n.body = body;
    n.style = erdEntityStyle(n.style ?? stencilDefaultStyle(n.kind));
    if (resize) {
      const [w, h] = erdEntitySize(n, n.kind === 'erdWeakEntity');
      n.w = Math.max(n.w, w);
      n.h = h;
    }
  });
}

/** Replace the whole attribute list. */
export const setEntityBody = (id: ID, body: string, resize = true): void =>
  writeBody(id, body, 'ERD attributes', resize);

export function addAttribute(id: ID, line = 'attribute: text'): void {
  const n = ed().doc.nodes[id];
  if (!n) return;
  const lines = entityAttributes(n);
  lines.push(line);
  writeBody(id, lines.join('\n'), 'Add attribute');
}

export function removeAttribute(id: ID, index: number): void {
  const n = ed().doc.nodes[id];
  if (!n) return;
  const lines = entityAttributes(n);
  if (index < 0 || index >= lines.length) return;
  lines.splice(index, 1);
  writeBody(id, lines.join('\n'), 'Remove attribute');
}

export function setAttribute(id: ID, index: number, line: string): void {
  const n = ed().doc.nodes[id];
  if (!n) return;
  const lines = entityAttributes(n);
  if (index < 0 || index >= lines.length) return;
  lines[index] = line;
  writeBody(id, lines.join('\n'), 'Edit attribute', false);
}

export function moveAttribute(id: ID, index: number, delta: number): void {
  const n = ed().doc.nodes[id];
  if (!n) return;
  const lines = entityAttributes(n);
  const to = index + delta;
  if (index < 0 || index >= lines.length || to < 0 || to >= lines.length) return;
  const [line] = lines.splice(index, 1);
  lines.splice(to, 0, line);
  writeBody(id, lines.join('\n'), 'Reorder attribute', false);
}

export function toggleAttributeMarker(id: ID, index: number, marker: ErdMarker): void {
  const n = ed().doc.nodes[id];
  if (!n) return;
  writeBody(id, toggleMarker(n.body, index, marker), `Attribute ${marker}`, false);
}

/** Size an entity to its attribute list, and repair a legacy node's style. */
export function autoSizeEntities(ids: ID[] = ed().sel.nodes): number {
  let n = 0;
  ed().mutate('Fit entity', (d) => {
    for (const id of ids) {
      const node = d.nodes[id];
      if (!node || !isErdEntityKind(node.kind)) continue;
      const [w, h] = erdEntitySize(node, node.kind === 'erdWeakEntity');
      node.w = w; node.h = h;
      node.style = erdEntityStyle(node.style ?? stencilDefaultStyle(node.kind));
      n++;
    }
  });
  return n;
}

/** Hand the attribute list to the stencil on every ERD entity in the page. */
export function normaliseEntities(): number {
  let n = 0;
  ed().mutate('Repair ERD entities', (d) => {
    for (const node of Object.values(d.nodes)) {
      if (!isErdEntityKind(node.kind)) continue;
      if ((node.style?.bodyColor ?? '') === 'none') continue;
      node.style = erdEntityStyle(node.style ?? stencilDefaultStyle(node.kind));
      n++;
    }
  });
  return n;
}

/** Set both ends of every given connector from one preset. */
export function applyCardinality(ids: ID[], c: Cardinality, swap = false): number {
  let n = 0;
  ed().mutate(`Cardinality ${c.label}`, (d) => {
    for (const id of ids) {
      const e = d.edges[id];
      if (!e) continue;
      e.style = cardinalityPatch(e.style, c, swap);
      n++;
    }
  });
  return n;
}

/** Swap the two ends of every given connector. */
export function swapEnds(ids: ID[]): void {
  ed().mutate('Swap connector ends', (d) => {
    for (const id of ids) {
      const e = d.edges[id];
      if (!e) continue;
      e.style = { ...(e.style ?? {}), start: e.style?.end, end: e.style?.start };
    }
  });
}

/**
 * Imported and older documents carry ERD entities whose body is still owned by
 * the shared label renderer, which would draw the attribute list a second time
 * on top of the rows. Repair them as the document arrives — silently, without
 * a history entry and without marking the file dirty, because the user did not
 * ask for an edit.
 */
export function normaliseLoadedDoc(): void {
  const s = useEditor.getState();
  const stale = Object.values(s.doc.nodes)
    .filter((n) => isErdEntityKind(n.kind) && (n.style?.bodyColor ?? '') !== 'none');
  if (!stale.length) return;
  const nodes = { ...s.doc.nodes };
  for (const n of stale) nodes[n.id] = { ...n, style: erdEntityStyle(n.style ?? stencilDefaultStyle(n.kind)) };
  const doc = { ...s.doc, nodes };
  useEditor.setState({
    doc,
    pages: s.pages.map((p) => (p.id === s.activePageId ? { ...p, doc } : p)),
  });
}

/** Repair ERD entities whenever a different document becomes current. */
export function watchDocumentLoad(): () => void {
  let last = useEditor.getState().doc.id;
  normaliseLoadedDoc();
  return useEditor.subscribe((s) => {
    if (s.doc.id === last) return;
    last = s.doc.id;
    normaliseLoadedDoc();
  });
}

// ───────────────────────────────────────── connect-to-empty upgrade

/**
 * The canvas creates a bare `process` node when a connector is dragged off a
 * node into empty space (`suggestKindFor`, Canvas.tsx). It has no hook for
 * per-kind suggestions, so this watches for that one mutation and, when the
 * source was an ERD entity, rewrites the new node into a related entity with a
 * one-to-many relationship.
 *
 * The rewrite is folded into the canvas' own history entry, so a single undo
 * removes the whole thing.
 */
export function watchConnectToEmpty(): () => void {
  return useEditor.subscribe((s, prev) => {
    if (s.past.length !== prev.past.length + 1) return;
    const entry = s.past[s.past.length - 1];
    if (entry.label !== 'Add connected node') return;
    const edge = Object.values(s.doc.edges).find((e) => {
      const to = e.to.node ? s.doc.nodes[e.to.node] : undefined;
      return to && to.kind === 'process' && !to.text && isErdEntityKind(s.doc.nodes[e.from.node ?? '']?.kind);
    });
    if (!edge?.to.node) return;
    const from = s.doc.nodes[edge.from.node ?? ''];
    const nid = edge.to.node;
    const kind = from.kind === 'erdWeakEntity' ? 'erdWeakEntity' : 'erdEntity';
    const before = useEditor.getState().past.length;
    ed().mutate('Add related entity', (d) => {
      const n = d.nodes[nid];
      if (!n) return;
      n.kind = kind;
      n.styleKey = kind;
      n.style = erdEntityStyle(stencilDefaultStyle(kind));
      n.body = 'PK id: uuid';
      const [w, h] = erdEntitySize(n, kind === 'erdWeakEntity');
      n.x = Math.round(n.x + n.w / 2 - w / 2);
      n.y = Math.round(n.y + n.h / 2 - h / 2);
      n.w = w; n.h = h;
      const e = d.edges[edge.id];
      if (e) e.style = { ...(e.style ?? {}), start: 'crowOne', end: 'crowMany' };
    });
    // fold the two entries into one so undo is a single step
    const st = useEditor.getState();
    if (st.past.length === before + 1) {
      const a = st.past[st.past.length - 2], b = st.past[st.past.length - 1];
      useEditor.setState({
        past: [...st.past.slice(0, -2), {
          label: 'Add related entity',
          redo: [...a.redo, ...b.redo],
          undo: [...b.undo, ...a.undo],
        }],
      });
    }
  });
}
