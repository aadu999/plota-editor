/**
 * Executors for the context-menu model.
 *
 * `MENU_ACTIONS` is typed as a *total* record over `MenuActionId`, so a new
 * entry in `menuModel.ts` cannot compile until a handler exists here. Almost
 * everything delegates to something that already exists — the editor store,
 * `arrange.ts`, the format painter, the named-style library, the exporters and
 * the command registry — rather than reimplementing behaviour.
 */
import { type AssetEntry, mergeAssetTables, remapImage } from '../io/assetStore';
import { ensureChartsReady } from '../chart/render';
import type { ArrowHead, DEdge, DNode, Doc, EdgeRouting, ID, LineStyle, ShapeKind, Vec } from '../engine/types';
import { idMinter } from '../engine/ids';
import { useEditor } from '../engine/store';
import { defaultSize } from '../engine/shapes';
import * as TF from '../engine/transform';
import { docToPng, docToSvg, download } from '../io';
import { copyStyle, pasteStyle, clearStyleClip } from '../style/formatPainter';
import { applyNamedStyle, createNamedStyle } from '../style/namedStyles';
import { alignNodes, distributeNodes } from './arrange';
import { listCommands } from './commandRegistry';
import { useUI } from './uiState';
import { useExportDialog } from './ExportDialog';
import { zoomFitViewport } from './util';
import type { MenuActionId } from './menuModel';
import { rememberColour } from './recentColours';
import { growPageForNodes } from '../io/pageFit';
import { addNoteAndEdit, anchorForSelection, openNotesPanel } from '../notes/notesUi';

const ed = () => useEditor.getState();
const ui = () => useUI.getState();
const notify = (m: string): void => ui().notify(m);

export interface ActionCtx {
  nodes: ID[];
  edges: ID[];
  at?: Vec;
  arg?: string;
  pageId?: ID;
}

// ───────────────────────────────────────────────── in-app clipboard
export interface Clip {
  nodes: DNode[];
  edges: DEdge[];
  origin: Vec;
  assets?: Record<string, { src: string; w?: number; h?: number; name?: string; mime?: string }>;
}
let clipboard: Clip | null = null;
const clipListeners = new Set<() => void>();
const pingClip = (): void => clipListeners.forEach((l) => l());

export const hasClipboard = (): boolean => !!clipboard && clipboard.nodes.length + clipboard.edges.length > 0;

/**
 * Which clipboard is newer — ours or the system's? A paste takes whatever was
 * copied last, so shapes copied here never shadow a Mermaid chart copied in
 * another app afterwards, and that chart never shadows shapes copied here
 * since. A copy here also writes a marker to the system clipboard; while the
 * system clipboard still holds that marker, ours is the newer. When the
 * browser refuses the write, ours counts as newer until the window loses
 * focus (the only way something else can have been copied).
 */
let marker: string | null = null;
let markerFailed = false;
let leftSinceCopy = false;
if (typeof window !== 'undefined') window.addEventListener('blur', () => { leftSinceCopy = true; });
function markSystemClipboard(text: string): void {
  marker = text;
  markerFailed = false;
  leftSinceCopy = false;
  try {
    void navigator.clipboard?.writeText(text).catch(() => { markerFailed = true; });
    if (!navigator.clipboard?.writeText) markerFailed = true;
  } catch { markerFailed = true; }
}
/** True when the in-app clipboard is what the user copied last, given the system clipboard's text. */
export function inAppClipboardIsNewer(systemText: string): boolean {
  if (!hasClipboard()) return false;
  if (marker !== null && systemText === marker) return true;
  return markerFailed && !leftSinceCopy;
}
export function subscribeClipboard(fn: () => void): () => void {
  clipListeners.add(fn);
  return () => { clipListeners.delete(fn); };
}

/** Copy the given objects (defaults to the selection) into the in-app clipboard. */
export function copySelection(ids?: { nodes: ID[]; edges: ID[] }): void {
  const { doc, sel } = ed();
  const want = ids ?? sel;
  const nodeIds = TF.expandSelection(doc.nodes, want.nodes);
  const nodes = nodeIds.map((id) => doc.nodes[id]).filter(Boolean) as DNode[];
  const ns = new Set(nodeIds);
  const edges = Object.values(doc.edges).filter(
    (e) => want.edges.includes(e.id) || ((e.from.node && ns.has(e.from.node)) && (e.to.node && ns.has(e.to.node))),
  );
  if (!nodes.length && !edges.length) return;
  const docAssets = (doc.meta?.assets ?? {}) as Record<string, { src: string; w?: number; h?: number; name?: string; mime?: string }>;
  const assets: Record<string, { src: string; w?: number; h?: number; name?: string; mime?: string }> = {};
  for (const n of nodes) {
    const ref = n.image?.assetId ?? (n.image?.src?.startsWith('asset:') ? n.image.src.slice(6) : undefined);
    if (ref && docAssets[ref]) assets[ref] = { ...docAssets[ref] };
  }
  clipboard = {
    nodes: nodes.map((n) => ({ ...n })),
    edges: edges.map((e) => ({ ...e })),
    origin: {
      x: nodes.length ? Math.min(...nodes.map((n) => n.x)) : 0,
      y: nodes.length ? Math.min(...nodes.map((n) => n.y)) : 0,
    },
    ...(Object.keys(assets).length ? { assets } : {}),
  };
  pingClip();
  markSystemClipboard(`Plota: ${nodes.length} shape(s), ${edges.length} connector(s) · ${Date.now()}`);
  const parts: string[] = [];
  if (nodes.length) parts.push(`${nodes.length} shape${nodes.length === 1 ? '' : 's'}`);
  if (edges.length) parts.push(`${edges.length} connector${edges.length === 1 ? '' : 's'}`);
  notify(`Copied ${parts.join(' · ')}`);
}

export function cutSelection(): void {
  copySelection();
  ed().deleteSelection();
}

/** Paste from the system clipboard (set by the shell, which owns the diagram paste path). */
let systemPaste: ((at?: Vec) => Promise<boolean>) | null = null;
export function setSystemPaste(fn: ((at?: Vec) => Promise<boolean>) | null): void { systemPaste = fn; }

/**
 * Paste the clipboard. `at` drops the top-left of the copied block at that
 * document point; with no `at` the block lands 24px off its origin
 * (`inPlace` puts it back exactly where it was copied from).
 */
export function pasteClipboard(at?: Vec, inPlace = false): void {
  const cb = clipboard;
  if (!cb) return;
  const dx = inPlace ? 0 : at ? Math.round(at.x - cb.origin.x) : 24;
  const dy = inPlace ? 0 : at ? Math.round(at.y - cb.origin.y) : 24;
  const map = new Map<ID, ID>();
  const ids: ID[] = [];
  const eids: ID[] = [];
  ed().mutate(inPlace ? 'Paste in place' : 'Paste', (d) => {
    const mint = idMinter(d);
    // pictures merge by content (io/assetStore.ts): pasting onto another page
    // reuses a picture it already holds and never lets two pictures share an id
    let remap = new Map<string, string>();
    if (cb.assets && Object.keys(cb.assets).length) {
      const table = { ...((d.meta?.assets as Record<string, AssetEntry> | undefined) ?? {}) };
      remap = mergeAssetTables(table, cb.assets);
      d.meta = { ...(d.meta ?? {}), assets: table };
    }
    for (const n of cb.nodes) {
      const nid = mint('n');
      map.set(n.id, nid);
      ids.push(nid);
      d.nodes[nid] = { ...n, id: nid, x: n.x + dx, y: n.y + dy, parent: undefined };
      if (n.image && remap.size) d.nodes[nid].image = remapImage(n.image, remap);
      d.order.push(nid);
    }
    // re-parent inside the pasted block so groups survive the round trip
    for (const n of cb.nodes) {
      const nid = map.get(n.id);
      const parent = n.parent ? map.get(n.parent) : undefined;
      if (nid && parent) d.nodes[nid].parent = parent;
    }
    for (const e of cb.edges) {
      const a = e.from.node ? map.get(e.from.node) : undefined;
      const b = e.to.node ? map.get(e.to.node) : undefined;
      if (!a || !b) continue;
      const eid = mint('e');
      eids.push(eid);
      d.edges[eid] = {
        ...e,
        id: eid,
        from: { ...e.from, node: a },
        to: { ...e.to, node: b },
        ...(e.waypoints?.length ? { waypoints: e.waypoints.map((pt) => ({ x: pt.x + dx, y: pt.y + dy })) } : {}),
      };
    }
    // same rule as a foreign-diagram paste (io/pageFit.pageGrowthFor): content
    // the user just pasted makes the sheet grow rather than being clipped
    growPageForNodes(d, ids);
  });
  ed().select({ nodes: ids, edges: eids });
  notify(`Pasted ${ids.length} shape${ids.length === 1 ? '' : 's'}`);
}

/** Create a node to the right of `id` and wire it up. */
export function addConnectedNode(id: ID): void {
  const st = ed();
  const src = st.doc.nodes[id];
  if (!src) return;
  const [w, h] = defaultSize(src.kind);
  const at: Vec = { x: src.x + src.w + 80 + w / 2, y: src.y + src.h / 2 };
  const nid = st.addNode(src.kind, at);
  st.updateNode(nid, { w, h, styleKey: src.styleKey }, 'Add connected node');
  st.addEdge({ node: id, port: 'e' }, { node: nid, port: 'w' });
  st.select({ nodes: [nid], edges: [] });
}

// ───────────────────────────────────────────────── small helpers
function patchNodeStyle(ids: ID[], label: string, patch: Record<string, unknown>): void {
  if (!ids.length) return;
  ed().mutate(label, (d) => {
    ids.forEach((id) => {
      const n = d.nodes[id];
      if (!n) return;
      n.style = { ...(n.style ?? {}), ...patch };
    });
  });
}

function patchEdgeStyle(ids: ID[], label: string, patch: Record<string, unknown>): void {
  if (!ids.length) return;
  ed().mutate(label, (d) => {
    ids.forEach((id) => {
      const e = d.edges[id];
      if (!e) return;
      e.style = { ...(e.style ?? {}), ...patch };
    });
  });
}

/** One step forward/back in `doc.order`, keeping relative order in the group. */
function shiftOrder(ids: ID[], dir: 1 | -1): void {
  if (!ids.length) return;
  ed().mutate(dir > 0 ? 'Bring forward' : 'Send backward', (d) => {
    const set = new Set(ids);
    const order = d.order;
    const idx = order.map((id, i) => ({ id, i })).filter((r) => set.has(r.id));
    const run = dir > 0 ? [...idx].reverse() : idx;
    for (const r of run) {
      const j = order.indexOf(r.id);
      const k = j + dir;
      if (k < 0 || k >= order.length || set.has(order[k])) continue;
      order.splice(j, 1);
      order.splice(k, 0, r.id);
    }
  });
}

/** A throwaway document holding just the selection, for selection exports. */
export function selectionDoc(nodes: ID[], edges: ID[]): Doc {
  const doc = ed().doc;
  const ids = TF.expandSelection(doc.nodes, nodes);
  const ns = new Set(ids);
  const pickedNodes: Record<ID, DNode> = {};
  ids.forEach((id) => { if (doc.nodes[id]) pickedNodes[id] = { ...doc.nodes[id], parent: doc.nodes[id].parent && ns.has(doc.nodes[id].parent as ID) ? doc.nodes[id].parent : undefined }; });
  const pickedEdges: Record<ID, DEdge> = {};
  Object.values(doc.edges).forEach((e) => {
    const inside = (e.from.node && ns.has(e.from.node)) && (e.to.node && ns.has(e.to.node));
    if (inside || edges.includes(e.id)) pickedEdges[e.id] = { ...e };
  });
  return {
    ...doc,
    banner: false,
    nodes: pickedNodes,
    edges: pickedEdges,
    order: doc.order.filter((id) => ns.has(id)),
  };
}

const slug = (s: string): string =>
  (s || 'selection').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'selection';

async function exportSelectionAs(format: string, nodes: ID[], edges: ID[]): Promise<void> {
  const doc = nodes.length || edges.length ? selectionDoc(nodes, edges) : ed().doc;
  const name = slug(`${ed().doc.title}-selection`);
  try {
    await ensureChartsReady(doc);
    if (format === 'png') {
      const blob = await docToPng(doc, 3, { padding: 24, includeHeader: false, includeFooter: false });
      download(`${name}.png`, blob, 'image/png');
    } else {
      const svg = docToSvg(doc, { padding: 24, includeHeader: false, includeFooter: false, embedFonts: true });
      download(`${name}.svg`, svg, 'image/svg+xml;charset=utf-8');
    }
    notify(`Exported ${name}.${format}`);
  } catch (err) {
    notify(`Export failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function copySelectionAsImage(nodes: ID[], edges: ID[]): Promise<void> {
  try {
    const doc = nodes.length || edges.length ? selectionDoc(nodes, edges) : ed().doc;
    const blob = await docToPng(doc, 2, { padding: 24, includeHeader: false, includeFooter: false });
    const clip = (navigator as unknown as { clipboard?: { write?: (i: unknown[]) => Promise<void> } }).clipboard;
    const Item = (globalThis as unknown as { ClipboardItem?: new (d: Record<string, Blob>) => unknown }).ClipboardItem;
    if (!clip?.write || !Item) throw new Error('the browser will not give this page image clipboard access');
    await clip.write([new Item({ 'image/png': blob })]);
    notify('Copied the selection to the clipboard as a PNG');
  } catch (err) {
    notify(`Copy as image failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function runRegistryCommand(id?: string): void {
  const c = listCommands().find((x) => x.id === id);
  if (!c) { notify(`Command “${id}” is not available`); return; }
  c.run();
}

const askLink = async (ids: ID[]): Promise<void> => {
  const current = String((ed().doc.nodes[ids[0]]?.meta?.link as string) ?? '');
  const value = await ui().prompt('Link', 'Address this shape points at. Stored on the shape and written into SVG and draw.io exports.', current, 'https://');
  if (value === null) return;
  ed().mutate('Set link', (d) => {
    ids.forEach((id) => {
      const n = d.nodes[id];
      if (!n) return;
      n.meta = { ...(n.meta ?? {}), link: value.trim() };
      if (!value.trim()) delete (n.meta as Record<string, unknown>).link;
    });
  });
  notify(value.trim() ? `Link set to ${value.trim()}` : 'Link removed');
};

// ───────────────────────────────────────────────── the table
export type MenuActionFn = (c: ActionCtx) => void;

export const MENU_ACTIONS: Record<MenuActionId, MenuActionFn> = {
  // clipboard ────────────────────────────────────
  cut: () => cutSelection(),
  copy: (c) => copySelection({ nodes: c.nodes, edges: c.edges }),
  // whichever was copied last, ours or the system's (`inAppClipboardIsNewer`)
  paste: (c) => (systemPaste ? void systemPaste(c.at) : pasteClipboard(c.at)),
  pasteInPlace: () => pasteClipboard(undefined, true),
  duplicate: () => ed().duplicateSelection(),
  delete: () => ed().deleteSelection(),
  deleteSmart: (c) => { c.nodes.forEach((id) => ed().deleteContainerNode(id, 'promote')); },

  // style clipboard ──────────────────────────────
  copyStyle: () => { const c = copyStyle(); notify(c ? `Style copied from ${c.from}` : 'Select a shape or connector first'); },
  pasteStyle: (c) => { const n = pasteStyle({ nodes: c.nodes, edges: c.edges }); notify(n ? `Style pasted onto ${n} object${n === 1 ? '' : 's'}` : 'Nothing to paste onto'); },
  clearStyleClip: () => { clearStyleClip(); notify('Style clipboard cleared'); },
  saveNamedStyle: () => {
    void (async () => {
      const name = await ui().prompt('Save named style', 'A named style lives on the document and can be applied to any shape.', 'My style');
      if (!name?.trim()) return;
      const key = createNamedStyle(name.trim());
      notify(key ? `Named style “${name.trim()}” saved` : 'Select a shape or connector first');
    })();
  },
  applyNamedStyle: (c) => { const n = applyNamedStyle(c.arg ?? ''); notify(n ? `Style applied to ${n} object${n === 1 ? '' : 's'}` : 'Nothing to apply it to'); },

  // z-order ──────────────────────────────────────
  bringToFront: (c) => ed().bringToFront([...c.nodes, ...c.edges]),
  sendToBack: (c) => ed().sendToBack([...c.nodes, ...c.edges]),
  bringForward: (c) => shiftOrder(c.nodes, 1),
  sendBackward: (c) => shiftOrder(c.nodes, -1),

  // structure ────────────────────────────────────
  group: () => { const id = ed().groupSelection(); notify(id ? 'Grouped' : 'Select two or more shapes to group'); },
  ungroup: () => ed().ungroupSelection(),
  fitToContents: (c) => ed().fitContainerToContents(c.nodes),
  releaseFromParent: (c) => ed().setParent(c.nodes, null, 'Release from container'),
  releaseChildren: (c) => {
    const doc = ed().doc;
    let released = 0;
    for (const cid of c.nodes) {
      const kids = TF.childIdsOf(doc.nodes, cid);
      if (!kids.length) continue;
      released += kids.length;
      ed().setParent(kids, doc.nodes[cid]?.parent ?? null, 'Release contents');
    }
    if (!released) notify('This container is empty');
  },
  selectChildren: (c) => {
    const doc = ed().doc;
    const kids = c.nodes.flatMap((id) => TF.collectSubtree(doc.nodes, id));
    if (kids.length) ed().select({ nodes: kids, edges: [] });
    else notify('This container is empty');
  },

  // state ────────────────────────────────────────
  toggleLock: (c) => {
    const doc = ed().doc;
    const locked = c.nodes.every((id) => doc.nodes[id]?.locked);
    ed().setNodesLocked(c.nodes, !locked);
  },
  toggleHide: (c) => {
    const doc = ed().doc;
    const hidden = c.nodes.every((id) => doc.nodes[id]?.hidden);
    ed().setNodesHidden(c.nodes, !hidden);
  },

  // geometry ─────────────────────────────────────
  align: (c) => alignNodes(c.nodes, (c.arg ?? 'left') as 'left'),
  distribute: (c) => distributeNodes(c.nodes, c.arg === 'v' ? 'v' : 'h'),
  matchSize: (c) => ed().matchSizeSelection((c.arg ?? 'both') as TF.MatchMode),
  autoSize: () => ed().autoSizeSelection(),
  rotate: (c) => ed().rotateNodes(c.nodes, Number(c.arg ?? 90)),
  resetRotation: (c) => ed().rotateNodes(c.nodes, 0, { absolute: true, label: 'Reset rotation' }),

  // shape ────────────────────────────────────────
  morph: (c) => {
    const kind = (c.arg ?? 'process') as ShapeKind;
    ed().mutate('Change shape', (d) => {
      c.nodes.forEach((id) => {
        const n = d.nodes[id];
        if (!n) return;
        n.kind = kind;
        if (!n.style || Object.keys(n.style).length === 0) n.styleKey = kind;
      });
    });
  },
  addShape: (c) => {
    const kind = (c.arg ?? 'process') as ShapeKind;
    const id = ed().addNode(kind, c.at ?? { x: 200, y: 200 });
    ed().select({ nodes: [id], edges: [] });
  },
  addStencil: (c) => {
    const kind = (c.arg ?? 'process') as ShapeKind;
    const id = ed().addNode(kind, c.at ?? { x: 200, y: 200 });
    ed().select({ nodes: [id], edges: [] });
  },
  addConnected: (c) => { if (c.nodes[0]) addConnectedNode(c.nodes[0]); },
  editText: (c) => { if (c.nodes[0]) ed().setEditingText(c.nodes[0]); },
  // notes ────────────────────────────────────────
  addNote: (c) => { addNoteAndEdit(anchorForSelection({ nodes: c.nodes, edges: c.edges })); },
  showNotes: () => openNotesPanel(),
  setLink: (c) => { if (c.nodes.length) void askLink(c.nodes); },
  clearLink: (c) => {
    ed().mutate('Remove link', (d) => {
      c.nodes.forEach((id) => {
        const n = d.nodes[id];
        if (n?.meta) delete (n.meta as Record<string, unknown>).link;
      });
    });
  },

  // paint ────────────────────────────────────────
  // every applied colour joins the recently-used row, which is what makes the
  // strip get *more* useful the longer a diagram is worked on
  fill: (c) => {
    patchNodeStyle(c.nodes, 'Change fill', { fill: c.arg });
    if (c.arg) rememberColour(c.arg);
  },
  stroke: (c) => {
    patchNodeStyle(c.nodes, 'Change border colour', { stroke: c.arg, strokeWidth: 1.6 });
    patchEdgeStyle(c.edges, 'Change line colour', { stroke: c.arg });
    if (c.arg) rememberColour(c.arg);
  },
  lineStyle: (c) => {
    const v = (c.arg ?? 'solid') as LineStyle;
    patchNodeStyle(c.nodes, 'Change border style', { strokeStyle: v });
    patchEdgeStyle(c.edges, 'Change line style', { strokeStyle: v });
  },
  transparentFill: (c) => patchNodeStyle(c.nodes, 'Transparent fill', { fill: 'none' }),
  noBorder: (c) => patchNodeStyle(c.nodes, 'Remove border', { stroke: 'none', strokeWidth: 0 }),
  strokeWidth: (c) => {
    const w = Math.max(0, Number(c.arg ?? 1.6));
    patchNodeStyle(c.nodes, 'Change border width', { strokeWidth: w });
    patchEdgeStyle(c.edges, 'Change line width', { strokeWidth: w });
  },
  opacity: (c) => {
    const o = Math.max(0, Math.min(1, Number(c.arg ?? 1)));
    patchNodeStyle(c.nodes, 'Change opacity', { opacity: o });
    patchEdgeStyle(c.edges, 'Change opacity', { opacity: o });
  },

  // connector ────────────────────────────────────
  routing: (c) => ed().setRouting(c.edges, (c.arg ?? 'orthogonal') as EdgeRouting),
  arrowStart: (c) => patchEdgeStyle(c.edges, 'Connector start', { start: (c.arg ?? 'none') as ArrowHead }),
  arrowEnd: (c) => patchEdgeStyle(c.edges, 'Connector end', { end: (c.arg ?? 'arrow') as ArrowHead }),
  swapEnds: (c) => {
    ed().mutate('Swap connector ends', (d) => {
      c.edges.forEach((id) => {
        const e = d.edges[id];
        if (!e) return;
        const from = e.from;
        e.from = e.to as typeof e.from;
        e.to = from;
        if (e.waypoints?.length) e.waypoints = [...e.waypoints].reverse();
      });
    });
  },
  addWaypoint: (c) => { if (c.edges[0] && c.at) ed().addWaypoint(c.edges[0], c.at); },
  clearWaypoints: (c) => c.edges.forEach((id) => ed().clearWaypoints(id)),
  editEdgeLabel: (c) => {
    const id = c.edges[0];
    if (!id) return;
    void (async () => {
      const current = ed().doc.edges[id]?.label ?? '';
      const value = await ui().prompt('Connector label', 'Text drawn along the connector.', current);
      if (value === null) return;
      ed().updateEdge(id, { label: value }, 'Edit connector label');
    })();
  },

  // image / icon ─────────────────────────────────
  imageFit: (c) => {
    const fit = (c.arg ?? 'contain') as 'contain' | 'cover' | 'fill';
    ed().mutate('Picture fit', (d) => {
      c.nodes.forEach((id) => {
        const n = d.nodes[id];
        if (n?.image) n.image = { ...n.image, fit };
      });
    });
  },
  replaceImage: () => { ui().setLeftTab('images'); notify('Pick a replacement in the Images panel'); },
  /**
   * Open the icon library with the selection intact. The panel sees that the
   * selection carries pictures and arms replace mode itself, so the next tile
   * clicked repaints these nodes instead of adding one (`ui/IconBrowser.tsx`).
   */
  replaceIcon: (c) => {
    const d = ed().doc;
    const targets = c.nodes.filter((id) => d.nodes[id]?.image?.src);
    if (!targets.length) { notify('Select a shape that has an icon first'); return; }
    ed().select({ nodes: targets, edges: [] });
    ui().setLeftTab('icons');
    notify(targets.length === 1
      ? 'Search the Icons panel — the next icon you click replaces this one'
      : `Search the Icons panel — the next icon you click replaces all ${targets.length}`);
  },
  openImages: () => { ui().setLeftTab('images'); },

  // layers ───────────────────────────────────────
  // the store's assignLayer understands both nodes and edges
  assignLayer: (c) => { if (c.arg) ed().assignLayer([...c.nodes, ...c.edges], c.arg); },

  // selection ────────────────────────────────────
  selectAll: () => ed().selectAll(),
  selectAllEdges: () => ed().select({ nodes: [], edges: Object.keys(ed().doc.edges) }),
  selectSameKind: (c) => {
    const doc = ed().doc;
    const kind = c.arg ?? doc.nodes[c.nodes[0]]?.kind;
    const ids = Object.values(doc.nodes).filter((n) => n.kind === kind).map((n) => n.id);
    ed().select({ nodes: ids, edges: [] });
    notify(`Selected ${ids.length} shape${ids.length === 1 ? '' : 's'}`);
  },
  selectNone: () => ed().clearSel(),
  invertSelection: (c) => {
    const doc = ed().doc;
    const ns = new Set(c.nodes);
    const es = new Set(c.edges);
    ed().select({
      nodes: Object.keys(doc.nodes).filter((id) => !ns.has(id)),
      edges: Object.keys(doc.edges).filter((id) => !es.has(id)),
    });
  },

  // view ─────────────────────────────────────────
  toggleGrid: () => ed().toggle('showGrid'),
  toggleSnap: () => ed().toggle('snap'),
  toggleDarkCanvas: () => ui().toggleDarkCanvas(),
  undo: () => ed().undo(),
  redo: () => ed().redo(),
  zoomFit: () => zoomFitViewport(),
  zoomSelection: () => zoomFitViewport(),

  // export ───────────────────────────────────────
  exportSelection: (c) => { void exportSelectionAs(c.arg ?? 'svg', c.nodes, c.edges); },
  copyAsImage: (c) => { void copySelectionAsImage(c.nodes, c.edges); },
  exportDialog: () => useExportDialog.getState().setOpen(true),

  // pages ────────────────────────────────────────
  pageAdd: () => { ed().addPage(); notify('New page added'); },
  slideAdd: (c) => {
    if (c.pageId && c.pageId !== ed().activePageId) ed().switchPage(c.pageId);
    void import('../present/slideLayoutActions').then((m) => m.openLayoutPicker('add'));
  },
  slideLayout: (c) => {
    if (c.pageId && c.pageId !== ed().activePageId) ed().switchPage(c.pageId);
    void import('../present/slideLayoutActions').then((m) => m.openLayoutPicker('change'));
  },
  pageDuplicate: () => { ed().duplicatePage(); notify('Page duplicated'); },
  pageRename: (c) => {
    void (async () => {
      const st = ed();
      const target = c.pageId ?? st.activePageId;
      const current = st.pages.find((p) => p.id === target)?.name ?? 'Page';
      if (target !== st.activePageId) st.switchPage(target);
      const name = await ui().prompt('Rename page', 'Choose a name for this page.', current);
      if (name?.trim()) ed().renamePage(name.trim());
    })();
  },
  pageDelete: (c) => {
    const st = ed();
    if (st.pages.length <= 1) { notify('A document needs at least one page'); return; }
    if (c.pageId && c.pageId !== st.activePageId) st.switchPage(c.pageId);
    ed().deletePage();
    notify('Page deleted');
  },
  pageSwitch: (c) => { if (c.arg) ed().switchPage(c.arg); },

  // registry passthrough ─────────────────────────
  command: (c) => runRegistryCommand(c.arg),
};

/** Run one action id. Unknown ids are a no-op rather than a crash. */
export function runMenuAction(action: MenuActionId, ctx: ActionCtx): void {
  MENU_ACTIONS[action]?.(ctx);
}

/** Ids the model is allowed to reference — used by the tests. */
export const menuActionIds = (): string[] => Object.keys(MENU_ACTIONS);
