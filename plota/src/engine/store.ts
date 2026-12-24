/** Editor store: document + selection + viewport + history. */
import { SAMPLE_CHART } from '../chart/data.ts';
import { clearOfBanner, ensureNoteRoom } from '../io/pageFit';
import { BANNER_H } from '../branding/model';
import { create } from 'zustand';
import { produce, enablePatches, applyPatches, current, isDraft, type Patch } from 'immer';
import {
  addNote as addNoteTo, migrateLegacyNotes, pruneOrphanNotes, removeNote as removeNoteFrom,
  renumberNotes as renumberNotesIn, updateNote as updateNoteIn, type NoteInput,
} from '../notes/model';
import { notesRoomTarget } from '../notes/room';
import type {
  Doc, DiagramFile, DNode, DEdge, ID, Tool, Selection, Viewport, Vec, ShapeKind, PageEntry,
  PortSide, ConnectDraft, Guide, EdgeRouting, EdgeFlow, ExportOptions, EndpointDraft,
  Rect, DeleteContainerMode,
} from './types';
import * as TF from './transform';
import { applyWaypoints, offsetCopy, snapshotWaypoints } from './edgeGeometry';
import { DEFAULT_EXPORT } from './types';
import { autoSizeNode } from './autosize';
import { uid } from './types';
import { idMinter } from './ids';
import { defaultSize } from './shapes';
import { DEFAULT_THEME } from './themeTechnical';
import { DEFAULT_CANVAS_BACKGROUND, type CanvasBackground } from '../view/canvasBackground';
import { edgesOnTop } from '../view/edgeLayers';
import { fitView, initialView } from '../view/zoom';
import { clearImportedTitle } from '../workspace/names';
import { autoPageTarget } from '../io/pageFit';
import { rehydrateAwsIconsInDoc } from '../assets/icons/awsArtUpgrade';
import { PRODUCT } from '../product';
import { docNeedsScrub, scrubDocInPlace, scrubbedDoc } from '../io/markupSafe';
import { rebaseFile, reconcile, same, type FileState } from './merge';

enablePatches();

export const emptyDoc = (title = 'Untitled diagram'): Doc => ({
  id: uid('doc'), version: 1, title, banner: true,
  // house strings, and only in the edition that has a house: see src/product.ts
  kicker: PRODUCT.defaultKicker || undefined,
  badge: PRODUCT.defaultBadge || undefined,
  width: 1400, height: 900,
  // a brand-new diagram sizes itself to what is drawn on it; documents that
  // arrive any other way (figure library, file, import) keep their declared
  // page — see the rule in `io/pageFit.ts`
  autoPage: { on: true, baseW: 1400, baseH: 900 },
  nodes: {}, edges: {}, order: [],
  layers: [{ id: 'base', name: 'Base', visible: true, locked: false }],
  // a new diagram starts in the calm Technical style (M15); a document that
  // arrives with a theme keeps its own
  theme: DEFAULT_THEME,
  // `smartRoute` is left unset rather than copied from `DEFAULT_EXPORT`: it
  // mirrors the canvas's own Smart Route toggle (`avoidObstacles`) until the
  // Export dialog states an explicit preference (`ui/exporters.ts
  // effectiveSmartRoute`). Baking in `DEFAULT_EXPORT`'s `true` here made every
  // brand-new document look as if the user had already chosen "smart routes",
  // so turning Smart Route off on the canvas and exporting straight away
  // still drew connectors re-routed around shapes the screen did not.
  exportOptions: { ...DEFAULT_EXPORT, smartRoute: undefined },
  canvasBackground: DEFAULT_CANVAS_BACKGROUND,
});

/** One page's undo stack, kept while another page is open. */
interface PageSession { past: HistEntry[]; future: HistEntry[]; view: Viewport }
/** The file on one side of a whole-file step, with the other pages' undo stacks as they were. */
interface FileSide extends FileState { sessions: Map<ID, PageSession> }
/**
 * One step. Most are patches to the open page; `file` is a step over the whole
 * file (pages added or replaced, several pages changed at once: `applyFile`).
 */
interface HistEntry { undo: Patch[]; redo: Patch[]; label: string; file?: { before: FileSide; after: FileSide }; /** the agent's call it belongs to */ call?: string }

export interface EditorState {
  doc: Doc;
  fileId: ID;
  /**
   * The open file's own `meta` (a presentation template's layout map, a
   * deck's spec and brand, the PowerPoint masters a deck exports on), kept
   * so saving, exporting and "Save as template" write it back.
   */
  fileMeta?: Record<string, unknown>;
  pages: PageEntry[];
  activePageId: ID;
  sel: Selection;
  view: Viewport;
  tool: Tool;
  pendingShape: ShapeKind;
  hoverNode: ID | null;
  hoverEdge: ID | null;
  connect: ConnectDraft | null;
  endpoint: EndpointDraft | null;
  guides: Guide[];
  editingText: ID | null;
  snap: boolean;
  gridSize: number;
  showGrid: boolean;
  /** intelligent routing: route around shapes instead of through them */
  avoidObstacles: boolean;
  /** draw a small hop where a connector crosses another connector */
  edgeJumps: boolean;
  past: HistEntry[];
  future: HistEntry[];
  dirty: boolean;

  // ── document mutation (all history-tracked) ────────────────────
  mutate(label: string, fn: (d: Doc) => void): void;
  mutateQuiet(fn: (d: Doc) => void, opts?: { skipAutoPage?: boolean }): void;   // no history (drag preview)
  commit(label: string): void;               // seal a quiet run
  undo(): void;
  redo(): void;

  loadDoc(d: Doc): void;
  loadFile(file: DiagramFile): void;
  /**
   * Replace the open file with `next` as ONE undo step, whatever it changes: the
   * open page, other pages, the page list, the file meta. Nothing changed, or
   * only which page is open: no step. Used by the live tools (`webmcp/liveTools.ts`).
   */
  applyFile(label: string, next: { pages: PageEntry[]; activePageId: ID; fileMeta?: Record<string, unknown> }, call?: string): void;

  // ── notes and badges (NOTES-BADGES-2) ──────────────────────────
  /** Add a note; returns its id (null when it carries nothing). */
  addNote(input: NoteInput): ID | null;
  /** Patch a note; a field given as '' is removed. */
  updateNote(id: ID, patch: NoteInput): void;
  removeNote(id: ID): void;
  /** Number every note 1…n in reading order of its anchor. */
  renumberNotes(): void;
  diagramFile(): DiagramFile;
  newDocument(title?: string): void;
  addPage(name?: string): void;
  /** Append finished pages (e.g. an overview and its detail pages) and open the first of them; `at` inserts them there instead. */
  addPages(pages: PageEntry[], at?: number): void;
  duplicatePage(): void;
  renamePage(name: string): void;
  deletePage(): void;
  switchPage(id: ID): void;
  setTitle(t: string): void;

  addNode(kind: ShapeKind, at: Vec, text?: string): ID;
  /**
   * Canvas hook for palettes that drop something richer than a bare shape.
   * The next `addNode` merges this patch into the node it creates and clears
   * it. `silent` also suppresses the one inline-edit the canvas opens on drop,
   * which is what icon and image drops want.
   * Panels arm this on `dragstart`; the canvas needs no knowledge of it.
   */
  armNodeInit(patch: (Partial<DNode> & { silent?: boolean }) | null): void;
  updateNode(id: ID, patch: Partial<DNode>, label?: string): void;
  updateNodes(ids: ID[], patch: Partial<DNode>, label?: string): void;
  morphNode(id: ID, kind: ShapeKind): void;
  deleteSelection(): void;
  duplicateSelection(): void;

  addEdge(from: { node: ID; port?: PortSide; soft?: boolean }, to: { node: ID; port?: PortSide; soft?: boolean } | { point: Vec }, label?: string): ID;
  updateEdge(id: ID, patch: Partial<DEdge>, label?: string): void;
  setRouting(ids: ID[], r: EdgeRouting): void;
  /** replace the interior points of a route (segment drag) */
  setWaypoints(id: ID, wp: Vec[], label?: string): void;
  /** explicit, user-invoked point insertion — never called from a drag */
  addWaypoint(id: ID, at: Vec, index?: number): void;
  clearWaypoints(id: ID): void;
  /** re-attach one end of an existing connector */
  setEdgeEnd(id: ID, end: 'from' | 'to', to: { node?: ID; port?: PortSide; point?: Vec }): void;
  setLabelPos(id: ID, t: number): void;

  // ── z-order & grouping ─────────────────────────────────────────
  bringToFront(ids: ID[]): void;
  sendToBack(ids: ID[]): void;

  // ── selection & view ───────────────────────────────────────────
  select(sel: Partial<Selection>, additive?: boolean): void;
  selectAll(): void;
  clearSel(): void;
  setTool(t: Tool): void;
  setPendingShape(k: ShapeKind): void;
  setView(v: Partial<Viewport>): void;
  zoomTo(z: number, center?: Vec): void;
  zoomFit(vw: number, vh: number): void;
  setHover(node: ID | null, edge?: ID | null): void;
  setConnect(c: ConnectDraft | null): void;
  setEndpoint(e: EndpointDraft | null): void;
  setGuides(g: Guide[]): void;
  setEditingText(id: ID | null): void;
  toggle(k: 'snap' | 'showGrid' | 'avoidObstacles' | 'edgeJumps'): void;
  /** Which ground the canvas paints. Stored on the document, undoable. */
  setCanvasBackground(b: CanvasBackground): void;
  /** Paint every connector above every shape (`Doc.edgesOnTop`). */
  setEdgesOnTop(v: boolean): void;
  /** Animate data/signal movement along connectors (`Doc.flow`). */
  setDocFlow(v?: Exclude<EdgeFlow, 'off'>, mode?: 'sequential' | 'simultaneous'): void;
  /** Switch between step-by-step causal flow and simultaneous flow. */
  setFlowMode(mode: 'sequential' | 'simultaneous'): void;
  setFlowPalette(palette: 'spectrum' | 'edge'): void;
  /** Filter which connectors animate offline ('all' | 'happy' | 'error'). */
  applyFlowScenario(scenario: 'all' | 'happy' | 'error'): void;
  /** Clear manual per-edge stage overrides so topological order applies. */
  resetFlowStages(): void;

  // ── document metadata & export ─────────────────────────────────
  setDocMeta(patch: { title?: string; kicker?: string; badge?: string; note?: string }): void;
  setExportOptions(patch: Partial<ExportOptions>): void;
  autoSizeSelection(): void;

  // ── grouping, transforms, lock/visibility, layers (additive) ───
  /** Wrap the selection in a `group` container. Returns the new id. */
  groupSelection(padding?: number): ID | null;
  /** Dissolve every selected container, promoting its children. */
  ungroupSelection(): void;
  /** Re-parent nodes (cycle-safe). `null` clears the parent. */
  setParent(ids: ID[], parent: ID | null, label?: string): void;
  /** Delete one container, either promoting or taking its subtree. */
  deleteContainerNode(id: ID, mode?: DeleteContainerMode): void;
  /** Delete the selection, applying `mode` to any container in it. */
  deleteSelectionSmart(mode?: DeleteContainerMode): void;
  /** Shrink/grow containers so they exactly wrap their subtree. */
  fitContainerToContents(ids?: ID[], padding?: number): void;
  /** Grow ancestors of `ids` so children that moved out fit again. */
  autoFitAncestors(ids: ID[], padding?: number): void;
  /** Rotate about the selection centre (or `centre`); `absolute` sets the angle. */
  rotateNodes(ids: ID[], deg: number, opts?: { absolute?: boolean; centre?: Vec; label?: string }): void;
  /** Proportionally map every node from box `from` into box `to`. */
  scaleNodes(ids: ID[], from: Rect, to: Rect, label?: string): void;
  setNodesLocked(ids: ID[], locked: boolean): void;
  setNodesHidden(ids: ID[], hidden: boolean): void;
  toggleLockSelection(): void;
  toggleHideSelection(): void;
  addLayer(name?: string): ID;
  renameLayer(id: ID, name: string): void;
  /** Remove a layer; its objects move to `moveTo`, or are deleted. */
  deleteLayer(id: ID, moveTo?: ID): void;
  moveLayer(id: ID, dir: -1 | 1): void;
  setLayerFlag(id: ID, patch: { visible?: boolean; locked?: boolean }): void;
  assignLayer(ids: ID[], layer: ID): void;
  matchSizeSelection(mode: TF.MatchMode): void;
  spaceEvenlySelection(axis: 'h' | 'v'): void;
}

/**
 * Notes follow the drawing inside every edit (NOTES-BADGES-2): a deleted shape
 * or connector takes its notes with it, and the page grows to hold the notes
 * panel. Both land in the edit's own patches, so one undo brings a deleted
 * shape back with its notes.
 */
function notesDraft(d: Doc): void {
  if (!d.notes?.length) return;
  pruneOrphanNotes(d);
  if (!d.notes?.length) return;
  // layout reads (and memoises on) plain objects, never a draft
  const t = notesRoomTarget(isDraft(d) ? current(d) : d);
  if (t) { d.width = t.w; d.height = t.h; }
}

/**
 * Keep the page around the drawing. See `io/pageFit.ts` for the whole rule;
 * this is only its two store-side clauses.
 *
 * `wasW`/`wasH` are the page as *this* edit found it. When the edit itself set
 * a page size — the Inspector's width field, a page-handle drag — that number
 * is the user's: it becomes the size the page returns to, and nothing is
 * auto-fitted on that pass. The size the page returns to lives on the document
 * (`autoPage.baseW/H`), never in the gesture, so a run of drag frames re-derives
 * the same answer each frame instead of ratcheting off its own last one.
 */
function autoPageDraft(d: Doc, wasW: number, wasH: number): void {
  const ap = d.autoPage;
  if (!ap?.on) return;
  if (d.width !== wasW || d.height !== wasH) {
    ap.baseW = Math.max(1, Math.round(d.width));
    ap.baseH = Math.max(1, Math.round(d.height));
    return;
  }
  const t = autoPageTarget(d, { w: ap.baseW, h: ap.baseH });
  if (t.w !== d.width) d.width = t.w;
  if (t.h !== d.height) d.height = t.h;
}

/** Armed by a palette on dragstart, consumed by the next addNode(). */
let nodeInit: (Partial<DNode> & { silent?: boolean }) | null = null;

/**
 * Read the armed init without consuming it.
 *
 * A palette drag arms the init on `dragstart` and `addNode` consumes it on
 * drop. Dropping an icon onto an existing node replaces that node's picture
 * instead of adding one, and needs the same payload — including for an Iconify
 * glyph, which is fetched for the drag and exists nowhere else. Peeking keeps
 * one source of truth for "what is being dragged" rather than a second channel
 * beside the DataTransfer.
 */
export const peekNodeInit = (): (Partial<DNode> & { silent?: boolean }) | null => nodeInit;
let suppressEdit = false;

let quietBase: Doc | null = null;
let quietPatches: Patch[] = [];
let quietInverse: Patch[] = [];
const pageSessions = new Map<ID, PageSession>();
const initialDoc = emptyDoc();

/** Called with every multi-page file the editor opens (e.g. to offer saving a presentation template). */
export const fileLoadHooks = new Set<(file: DiagramFile) => void>();

/** The open file as a whole-file step sees it. */
const fileSide = (s: EditorState): FileSide => ({
  pages: s.pages.map((p) => (p.id === s.activePageId ? { ...p, doc: s.doc } : p)),
  activePageId: s.activePageId, fileId: s.fileId, fileMeta: s.fileMeta, sessions: new Map(pageSessions),
});

/** Step over a whole-file entry, back or forward, keeping what was edited on other pages since. */
function stepFile(s: EditorState, e: HistEntry, back: boolean): Partial<EditorState> {
  const { before, after } = e.file!;
  const [from, to] = back ? [after, before] : [before, after];
  const cur = fileSide(s);
  const next = rebaseFile(from, cur, to);
  const docIn = (f: FileState, id: ID): Doc | undefined => f.pages.find((p) => p.id === id)?.doc;
  // a page keeps an undo stack only when its patches still fit the document it now has
  const sessions = new Map<ID, PageSession>();
  for (const p of next.pages) {
    const m = docIn(cur, p.id) === p.doc && p.id !== s.activePageId ? cur.sessions.get(p.id) : docIn(to, p.id) === p.doc ? to.sessions.get(p.id) : undefined;
    if (m) sessions.set(p.id, m);
  }
  const id = next.activePageId;
  const doc = docIn(next, id)!;
  const mem = sessions.get(id);
  // the entries below this one were made on `before`'s open page, those above it on `after`'s
  const intact = doc === docIn(to, id);
  const past = back ? (intact ? s.past.slice(0, -1) : mem?.past ?? []) : [...s.past, e];
  pageSessions.clear();
  for (const [k, v] of sessions) pageSessions.set(k, v);
  return {
    pages: next.pages, activePageId: id, doc, fileId: next.fileId, fileMeta: next.fileMeta, dirty: true,
    past, future: back ? [e, ...s.future].slice(0, 200) : s.future.slice(1),
    sel: { nodes: [], edges: [] }, editingText: null, connect: null, endpoint: null, guides: [],
    ...(id === s.activePageId ? {} : { view: mem?.view ?? initialView(doc) }),
  };
}

export const useEditor = create<EditorState>((set, get) => ({
  doc: initialDoc,
  fileId: `file_${initialDoc.id}`,
  pages: [{ id: initialDoc.id, name: 'Page 1', doc: initialDoc }],
  activePageId: initialDoc.id,
  sel: { nodes: [], edges: [] },
  view: initialView(initialDoc),
  tool: 'select',
  pendingShape: 'process',
  hoverNode: null,
  hoverEdge: null,
  connect: null,
  endpoint: null,
  guides: [],
  editingText: null,
  snap: true,
  gridSize: 10,
  showGrid: true,
  avoidObstacles: true,
  edgeJumps: true,
  past: [],
  future: [],
  dirty: false,

  mutate(label, fn) {
    const cur = get().doc;
    let redo: Patch[] = [], undo: Patch[] = [];
    // The page follows the drawing inside the *same* produce, so its patches
    // join this edit's history entry: growing the sheet is part of the move
    // that caused it, never a second thing to undo.
    let next = produce(cur, (d) => { fn(d); autoPageDraft(d, cur.width, cur.height); notesDraft(d); },
      (p, inv) => { redo = p; undo = inv; });
    if (!redo.length) return;
    // an edit (an AI tool, a pasted style) never leaves a colour or font that breaks out of markup
    if (docNeedsScrub(next)) next = produce(next, (d) => { scrubDocInPlace(d); }, (p, inv) => { redo = [...redo, ...p]; undo = [...inv, ...undo]; });
    set((s) => ({
      doc: next,
      pages: s.pages.map((p) => p.id === s.activePageId ? { ...p, doc: next } : p),
      past: [...s.past.slice(-199), { undo, redo, label }],
      future: [],
      dirty: true,
    }));
  },

  mutateQuiet(fn, opts) {
    const cur = get().doc;
    if (!quietBase) { quietBase = cur; quietPatches = []; quietInverse = []; }
    // Every frame of a drag re-derives the page, so the sheet grows under the
    // pointer and comes back the moment the shape is dragged home again — all
    // of it in the one entry `commit` seals.
    const next = produce(cur, (d) => { fn(d); if (!opts?.skipAutoPage) autoPageDraft(d, cur.width, cur.height); notesDraft(d); }, (p, inv) => {
      quietPatches.push(...p);
      quietInverse.unshift(...inv);
    });
    set((s) => ({
      doc: next,
      pages: s.pages.map((p) => p.id === s.activePageId ? { ...p, doc: next } : p),
      dirty: true,
    }));
  },

  commit(label) {
    if (!quietBase || !quietPatches.length) { quietBase = null; return; }
    const undo = quietInverse, redo = quietPatches;
    quietBase = null; quietPatches = []; quietInverse = [];
    set((s) => ({
      pages: s.pages.map((p) => p.id === s.activePageId ? { ...p, doc: s.doc } : p),
      past: [...s.past.slice(-199), { undo, redo, label }],
      future: [],
    }));
  },

  undo() {
    const { past, doc } = get();
    if (!past.length) return;
    const e = past[past.length - 1];
    if (e.file) { set((s) => stepFile(s, e, true)); return; }
    const next = applyPatches(doc, e.undo);
    set((s) => ({
      doc: next,
      pages: s.pages.map((p) => p.id === s.activePageId ? { ...p, doc: next } : p),
      past: past.slice(0, -1),
      future: [e, ...get().future].slice(0, 200),
      sel: { nodes: [], edges: [] },
    }));
  },

  redo() {
    const { future, doc } = get();
    if (!future.length) return;
    const e = future[0];
    if (e.file) { set((s) => stepFile(s, e, false)); return; }
    const next = applyPatches(doc, e.redo);
    set((s) => ({
      doc: next,
      pages: s.pages.map((p) => p.id === s.activePageId ? { ...p, doc: next } : p),
      future: future.slice(1),
      past: [...get().past, e],
      sel: {
        nodes: s.sel.nodes.filter((id) => !!next.nodes[id]),
        edges: s.sel.edges.filter((id) => !!next.edges[id]),
      },
    }));
  },

  loadDoc(d) {
      // a whole document arriving (a first paste, an opened file, a build):
      // its drawing below the banner, the note's room below the drawing
      pageSessions.clear();
      scrubDocInPlace(d);
      clearOfBanner(d, BANNER_H);
      ensureNoteRoom(d);
      // shape-data notes (the earlier model) become notes; the page holds their panel
      migrateLegacyNotes(d);
      notesDraft(d);
      rehydrateAwsIconsInDoc(d);
      const page = { id: d.id, name: d.title || 'Page 1', doc: d };
      set({ doc: d, fileId: `file_${d.id}`, fileMeta: undefined, pages: [page], activePageId: page.id, sel: { nodes: [], edges: [] }, past: [], future: [], dirty: false,
        editingText: null, connect: null, endpoint: null, guides: [], view: initialView(d) });
  },

  loadFile(file) {
    const page = file.pages.find((p) => p.id === file.activePageId) ?? file.pages[0];
    if (!page) return;
    pageSessions.clear();
    // every page's drawing below its banner, the note's room below the drawing
    for (const p of file.pages) { scrubDocInPlace(p.doc); clearOfBanner(p.doc, BANNER_H); ensureNoteRoom(p.doc); migrateLegacyNotes(p.doc); notesDraft(p.doc); rehydrateAwsIconsInDoc(p.doc); }
    set({ doc: page.doc, fileId: file.id, fileMeta: file.meta && Object.keys(file.meta).length ? file.meta : undefined, pages: file.pages, activePageId: page.id, sel: { nodes: [], edges: [] }, past: [], future: [], dirty: false,
      editingText: null, connect: null, endpoint: null, guides: [], view: initialView(page.doc) });
    for (const h of fileLoadHooks) { try { h(file); } catch { /* a hook never blocks opening */ } }
  },

  applyFile(label, next, call) {
    // a drag in progress becomes its own step first, so this one never lands inside it
    get().commit('Edit');
    const s = get();
    const open = fileSide(s);
    // a call shown as it goes stays one step: this part joins the one before it
    const last = call ? s.past.at(-1) : undefined;
    const joined = last?.file && last.call === call ? last.file : undefined;
    const past = joined ? s.past.slice(0, -1) : s.past;
    const before = joined?.before ?? open;
    const was = new Map(open.pages.map((p) => [p.id, p]));
    const changed = next.pages.filter((p) => !was.has(p.id) || !same(was.get(p.id)!.doc, p.doc));
    const sameFile = same(s.fileMeta, next.fileMeta) && next.pages.length === open.pages.length
      && next.pages.every((p, i) => open.pages[i].id === p.id && open.pages[i].name === p.name);
    if (sameFile && !changed.length && !(joined && next.activePageId !== s.activePageId)) { get().switchPage(next.activePageId); return; }
    if (!call && sameFile && next.activePageId === s.activePageId && changed.length === 1 && changed[0].id === s.activePageId) {
      get().mutate(label, (d) => reconcile(d as unknown as Record<string, unknown>, s.doc as unknown as Record<string, unknown>, changed[0].doc as unknown as Record<string, unknown>));
      set((x) => ({ sel: { nodes: x.sel.nodes.filter((id) => x.doc.nodes[id]), edges: x.sel.edges.filter((id) => x.doc.edges[id]) } }));
      return;
    }
    const touched = new Set(changed.map((p) => p.id));
    const pages = next.pages.map((p) => {
      const old = was.get(p.id);
      if (!touched.has(p.id)) return old!.name === p.name ? old! : { ...old!, name: p.name };
      let doc = old ? produce(old.doc, (d) => { reconcile(d as unknown as Record<string, unknown>, old.doc as unknown as Record<string, unknown>, p.doc as unknown as Record<string, unknown>); }) : structuredClone(p.doc);
      // the same care an opened file gets
      if (docNeedsScrub(doc)) doc = scrubbedDoc(doc);
      doc = produce(doc, (d) => { migrateLegacyNotes(d); notesDraft(d); });
      if (!old) { doc = structuredClone(doc); rehydrateAwsIconsInDoc(doc); }
      return { id: p.id, name: p.name, doc };
    });
    const page = pages.find((p) => p.id === next.activePageId) ?? pages[0];
    if (!page) return;
    if (page.id !== s.activePageId) pageSessions.set(s.activePageId, { past, future: s.future, view: s.view });
    // patches made on a page this step rewrites no longer fit it; undoing the step brings them back
    const first = new Map(before.pages.map((p) => [p.id, p.doc]));
    const rewritten = new Set(joined ? pages.filter((p) => !same(first.get(p.id), p.doc)).map((p) => p.id) : touched);
    for (const id of [...pageSessions.keys()]) if (rewritten.has(id) || !pages.some((p) => p.id === id)) pageSessions.delete(id);
    pageSessions.delete(page.id);
    // nothing of the old file is left: a new file, so saving it never overwrites the old one's
    const fileId = pages.some((p) => was.has(p.id)) ? s.fileId : `file_${pages[0].id}`;
    const after: FileSide = { pages, activePageId: page.id, fileId, fileMeta: next.fileMeta, sessions: new Map(pageSessions) };
    set({
      pages, activePageId: page.id, doc: page.doc, fileId, fileMeta: next.fileMeta, dirty: true,
      past: [...past.slice(-199), { undo: [], redo: [], label, file: { before, after }, ...(call ? { call } : {}) }], future: [],
      ...(page.id === s.activePageId
        ? { sel: { nodes: s.sel.nodes.filter((id) => page.doc.nodes[id]), edges: s.sel.edges.filter((id) => page.doc.edges[id]) } }
        : { sel: { nodes: [], edges: [] }, editingText: null, connect: null, endpoint: null, guides: [], view: initialView(page.doc) }),
    });
  },

  addNote(input) {
    let id: ID | null = null;
    get().mutate('Add note', (d) => { id = addNoteTo(d, input)?.id ?? null; });
    return id;
  },
  updateNote(id, patch) {
    get().mutate('Edit note', (d) => { updateNoteIn(d, id, patch); });
  },
  removeNote(id) {
    get().mutate('Delete note', (d) => { removeNoteFrom(d, id); });
  },
  renumberNotes() {
    get().mutate('Renumber notes', (d) => { renumberNotesIn(d); });
  },

  diagramFile() {
    const s = get();
    const root = s.pages[0]?.doc ?? s.doc;
    return { id: s.fileId, version: 2, title: root.title, pages: s.pages, activePageId: s.activePageId, ...(s.fileMeta ? { meta: s.fileMeta } : {}) };
  },

  newDocument(title = 'Untitled diagram') {
    get().loadDoc(emptyDoc(title));
  },

  addPage(name = `Page ${get().pages.length + 1}`) {
    const d = emptyDoc(name);
    const page = { id: d.id, name, doc: d };
    set((s) => {
      pageSessions.set(s.activePageId, { past: s.past, future: s.future, view: s.view });
      const synced = s.pages.map((p) => (p.id === s.activePageId ? { ...p, doc: s.doc } : p));
      return {
        doc: d, pages: [...synced, page], activePageId: page.id,
        sel: { nodes: [], edges: [] }, past: [], future: [], dirty: true,
        editingText: null, connect: null, endpoint: null, guides: [], view: initialView(d),
      };
    });
  },

  addPages(pages, at) {
    if (!pages.length) return;
    pages = pages.map((p) => (docNeedsScrub(p.doc) ? { ...p, doc: scrubbedDoc(p.doc) } : p));
    const first = pages[0];
    set((s) => {
      pageSessions.set(s.activePageId, { past: s.past, future: s.future, view: s.view });
      const synced = s.pages.map((p) => (p.id === s.activePageId ? { ...p, doc: s.doc } : p));
      const pos = at === undefined ? synced.length : Math.max(0, Math.min(synced.length, at));
      return {
        doc: first.doc, pages: [...synced.slice(0, pos), ...pages, ...synced.slice(pos)], activePageId: first.id,
        sel: { nodes: [], edges: [] }, past: [], future: [], dirty: true,
        editingText: null, connect: null, endpoint: null, guides: [], view: initialView(first.doc),
      };
    });
  },

  duplicatePage() {
    const s = get();
    const current = s.pages.find((p) => p.id === s.activePageId);
    if (!current) return;
    const d = structuredClone(s.doc);
    d.id = uid('doc');
    const page = { id: d.id, name: `${current.name} copy`, doc: d };
    set((state) => {
      pageSessions.set(state.activePageId, { past: state.past, future: state.future, view: state.view });
      const synced = state.pages.map((p) => (p.id === state.activePageId ? { ...p, doc: state.doc } : p));
      return {
        doc: d, pages: [...synced, page], activePageId: page.id,
        sel: { nodes: [], edges: [] }, past: [], future: [], dirty: true,
        editingText: null, connect: null, endpoint: null, guides: [], view: state.view,
      };
    });
  },

  renamePage(name) {
    const clean = name.trim();
    if (!clean) return;
    set((s) => ({ pages: s.pages.map((p) => p.id === s.activePageId ? { ...p, name: clean } : p), dirty: true }));
  },

  deletePage() {
    const s = get();
    if (s.pages.length <= 1) return;
    pageSessions.delete(s.activePageId);
    const index = s.pages.findIndex((p) => p.id === s.activePageId);
    const pages = s.pages.filter((p) => p.id !== s.activePageId);
    const next = pages[Math.max(0, index - 1)];
    const mem = pageSessions.get(next.id);
    set({
      pages, activePageId: next.id, doc: next.doc,
      sel: { nodes: [], edges: [] },
      past: mem?.past ?? [], future: mem?.future ?? [],
      dirty: true,
      editingText: null, connect: null, endpoint: null, guides: [],
      view: mem?.view ?? initialView(next.doc),
    });
  },

  switchPage(id) {
    const s = get();
    if (id === s.activePageId) return;
    const next = s.pages.find((p) => p.id === id);
    if (!next) return;
    pageSessions.set(s.activePageId, { past: s.past, future: s.future, view: s.view });
    const synced = s.pages.map((p) => (p.id === s.activePageId ? { ...p, doc: s.doc } : p));
    const mem = pageSessions.get(id);
    set({
      pages: synced, activePageId: id, doc: next.doc,
      sel: { nodes: [], edges: [] },
      past: mem?.past ?? [], future: mem?.future ?? [],
      editingText: null, connect: null, endpoint: null, guides: [],
      view: mem?.view ?? initialView(next.doc),
    });
  },

  // Naming it by hand makes it the user's name: a later paste must not
  // overwrite it. See `adoptDeclaredTitle`.
  setTitle(t) { get().mutate('Rename', (d) => { d.title = t; clearImportedTitle(d); }); },

  armNodeInit(patch) { nodeInit = patch; },

  addNode(kind, at, text) {
    const init = nodeInit;
    nodeInit = null;
    const { silent, ...patch } = init ?? {};
    if (silent) suppressEdit = true;
    const w = patch.w ?? defaultSize(kind)[0];
    const h = patch.h ?? defaultSize(kind)[1];
    const s0 = get();
    const bgKind = !s0.showGrid ? 'plain' : (s0.doc.canvasBackground ?? 'dots');
    const step = s0.snap && s0.gridSize > 0 ? (bgKind === 'dots' ? s0.gridSize * 2 : s0.gridSize) : 0;
    const nx = step > 0 ? Math.round((at.x - w / 2) / step) * step : Math.round(at.x - w / 2);
    const ny = step > 0 ? Math.round((at.y - h / 2) / step) * step : Math.round(at.y - h / 2);
    const id = uid('n', get().doc);
    get().mutate(init ? 'Add ' + (patch.kind ?? kind) : 'Add node', (d) => {
      d.nodes[id] = {
        ...patch,
        id, kind: patch.kind ?? kind,
        x: nx, y: ny, w, h,
        text: text ?? patch.text ?? '', styleKey: patch.styleKey ?? kind, layer: 'base',
        // a fresh chart starts as an editable sample rather than an empty frame
        ...((patch.kind ?? kind) === 'chart' && !patch.chart ? { chart: structuredClone(SAMPLE_CHART) } : {}),
      };
      d.order.push(id);
    });
    return id;
  },

  updateNode(id, patch, label = 'Edit node') {
    // The node may be gone by the time the patch lands: the inline text editor
    // flushes its draft from an unmount handler, and what unmounted it is very
    // often the node's own removal (a page switch, a wholesale document load, a
    // delete driven from another panel). Assigning onto `undefined` there threw
    // out of a React commit and took the whole canvas down with it.
    get().mutate(label, (d) => { if (d.nodes[id]) Object.assign(d.nodes[id], patch); });
  },

  updateNodes(ids, patch, label = 'Edit nodes') {
    get().mutate(label, (d) => { ids.forEach((i) => d.nodes[i] && Object.assign(d.nodes[i], patch)); });
  },

  morphNode(id, kind) {
    get().mutate('Change shape', (d) => {
      const n = d.nodes[id];
      if (!n) return;
      n.kind = kind;
      if (!n.style || Object.keys(n.style).length === 0) n.styleKey = kind;
    });
  },

  deleteSelection() {
    const { sel } = get();
    if (!sel.nodes.length && !sel.edges.length) return;
    get().mutate('Delete', (d) => {
      const ns = new Set(sel.nodes);
      sel.edges.forEach((e) => delete d.edges[e]);
      for (const [eid, e] of Object.entries(d.edges)) {
        if ((e.from.node && ns.has(e.from.node)) || (e.to.node && ns.has(e.to.node))) delete d.edges[eid];
      }
      sel.nodes.forEach((n) => delete d.nodes[n]);
      for (const n of Object.values(d.nodes)) {
        if (n.parent && ns.has(n.parent)) {
          let p: ID | undefined = n.parent;
          const seen = new Set<ID>();
          while (p && ns.has(p) && !seen.has(p)) {
            seen.add(p);
            p = get().doc.nodes[p]?.parent;
          }
          if (p && d.nodes[p]) n.parent = p;
          else delete n.parent;
        }
      }
      d.order = d.order.filter((i) => !ns.has(i));
    });
    set({ sel: { nodes: [], edges: [] } });
  },

  duplicateSelection() {
    const { sel, doc } = get();
    if (!sel.nodes.length) return;
    // Expand container subtrees so duplicating a group also duplicates its children.
    const toDup = new Set<ID>(sel.nodes.filter((id) => Boolean(doc.nodes[id])));
    let added = true;
    while (added) {
      added = false;
      for (const n of Object.values(doc.nodes)) {
        if (n.parent && toDup.has(n.parent) && !toDup.has(n.id)) {
          toDup.add(n.id);
          added = true;
        }
      }
    }
    const orderedIds = doc.order.filter((id) => toDup.has(id));
    for (const id of toDup) if (!orderedIds.includes(id)) orderedIds.push(id);
    const map = new Map<ID, ID>();
    const newIds: ID[] = [];
    const mint = idMinter(doc);
    get().mutate('Duplicate', (d) => {
      for (const id of orderedIds) {
        const src = doc.nodes[id];
        if (!src) continue;
        const nid = mint('n');
        map.set(id, nid);
        if (sel.nodes.includes(id)) newIds.push(nid);
        const mappedParent = src.parent ? (map.get(src.parent) ?? src.parent) : undefined;
        d.nodes[nid] = {
          ...src,
          id: nid,
          x: src.x + 24,
          y: src.y + 24,
          ...(mappedParent ? { parent: mappedParent } : {}),
        };
        d.order.push(nid);
      }
      // Second pass in case a child appeared before its parent in doc.order
      for (const id of orderedIds) {
        const nid = map.get(id);
        const src = doc.nodes[id];
        if (nid && src?.parent && map.has(src.parent)) {
          d.nodes[nid].parent = map.get(src.parent);
        }
      }
      Object.values(doc.edges).forEach((e) => {
        const a = e.from.node && map.get(e.from.node);
        const b = e.to.node && map.get(e.to.node);
        if (a && b) {
          const eid = mint('e');
          // `...e` would hand the copy the original's own waypoint array, so
          // reshaping one connector silently reshaped its twin. The copy gets
          // its own points, offset onto the copied shapes.
          d.edges[eid] = {
            ...e, id: eid,
            from: { ...e.from, node: a }, to: { ...e.to, node: b },
            waypoints: offsetCopy(e.waypoints, 24, 24),
          };
        }
      });
      const plan = TF.autoFitPlan(d.nodes, newIds, TF.GROUP_PADDING, d.layers);
      for (const [aid, r] of Object.entries(plan)) if (d.nodes[aid]) Object.assign(d.nodes[aid], r);
    });
    set({ sel: { nodes: newIds, edges: [] } });
  },

  addEdge(from, to, label) {
    const id = uid('e', get().doc);
    get().mutate('Connect', (d) => {
      d.edges[id] = {
        id, from, to, routing: 'orthogonal', label,
        styleKey: 'default', layer: 'base',
      } as DEdge;
    });
    return id;
  },

  updateEdge(id, patch, label = 'Edit edge') {
    get().mutate(label, (d) => { if (d.edges[id]) Object.assign(d.edges[id], patch); });
  },

  setRouting(ids, r) {
    get().mutate('Routing', (d) => {
      ids.forEach((i) => { if (d.edges[i]) { d.edges[i].routing = r; d.edges[i].waypoints = []; } });
    });
  },

  setWaypoints(id, wp, label = 'Reshape connector') {
    get().mutate(label, (d) => {
      const e = d.edges[id];
      if (!e) return;
      e.waypoints = wp.map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) }));
    });
  },

  addWaypoint(id, at, index) {
    get().mutate('Add waypoint', (d) => {
      const e = d.edges[id];
      if (!e) return;
      const wp = e.waypoints ? [...e.waypoints] : [];
      const p = { x: Math.round(at.x), y: Math.round(at.y) };
      if (index === undefined || index < 0 || index > wp.length) wp.push(p);
      else wp.splice(index, 0, p);
      e.waypoints = wp;
    });
  },

  clearWaypoints(id) {
    get().mutate('Clear waypoints', (d) => { if (d.edges[id]) d.edges[id].waypoints = []; });
  },

  setEdgeEnd(id, end, to) {
    get().mutate('Move connector end', (d) => {
      const e = d.edges[id];
      if (!e) return;
      e[end] = to.node ? { node: to.node, port: to.port } : { point: to.point ?? { x: 0, y: 0 } };
    });
  },

  setLabelPos(id, t) {
    get().mutate('Move label', (d) => {
      if (d.edges[id]) d.edges[id].labelPos = Math.max(0.02, Math.min(0.98, t));
    });
  },

  setDocMeta(patch) {
    get().mutate('Document details', (d) => {
      if (patch.title !== undefined) { d.title = patch.title; clearImportedTitle(d); }
      if (patch.kicker !== undefined) d.kicker = patch.kicker;
      if (patch.badge !== undefined) d.badge = patch.badge;
      if (patch.note !== undefined) d.note = patch.note;
    });
  },

  setExportOptions(patch) {
    get().mutate('Export options', (d) => {
      d.exportOptions = { ...DEFAULT_EXPORT, ...(d.exportOptions ?? {}), ...patch };
    });
  },

  autoSizeSelection() {
    const { sel, doc } = get();
    const ids = sel.nodes.filter((i) => doc.nodes[i] && !doc.nodes[i].locked);
    if (!ids.length) return;
    get().mutate('Auto size to content', (d) => {
      for (const i of ids) {
        const n = d.nodes[i];
        if (!n) continue;
        const size = autoSizeNode(n, d.theme);
        if (!size) continue;
        n.w = size.w;
        n.h = size.h;
      }
    });
  },

  // ── grouping, transforms, lock/visibility, layers (additive) ───

  groupSelection(padding = TF.GROUP_PADDING) {
    const { sel, doc } = get();
    const plan = TF.planGroup(doc.nodes, doc.order, sel.nodes, padding);
    if (!plan) return null;
    const gid = uid('g', doc);
    get().mutate('Group', (d) => {
      d.nodes[gid] = {
        id: gid, kind: 'group',
        x: plan.box.x, y: plan.box.y, w: plan.box.w, h: plan.box.h,
        text: '', styleKey: 'group',
        layer: d.nodes[plan.members[0]]?.layer ?? 'base',
        parent: d.nodes[plan.members[0]]?.parent,
      };
      for (const m of plan.members) if (d.nodes[m]) d.nodes[m].parent = gid;
      d.order = d.order.filter((i) => i !== gid);
      d.order.splice(plan.orderIndex, 0, gid);
    });
    set({ sel: { nodes: [gid], edges: [] } });
    return gid;
  },

  ungroupSelection() {
    const { sel, doc } = get();
    const containers = sel.nodes.filter((i) => TF.isContainer(doc.nodes[i]));
    if (!containers.length) return;
    const freed: ID[] = [];
    get().mutate('Ungroup', (d) => {
      for (const cid of containers) {
        const grandparent = d.nodes[cid]?.parent;
        for (const k of TF.childIdsOf(d.nodes, cid)) {
          d.nodes[k].parent = grandparent;
          freed.push(k);
        }
        delete d.nodes[cid];
        d.order = d.order.filter((i) => i !== cid);
        for (const [eid, e] of Object.entries(d.edges)) {
          if (e.from.node === cid || e.to.node === cid) delete d.edges[eid];
        }
      }
    });
    set({ sel: { nodes: freed, edges: [] } });
  },

  setParent(ids, parent, label = parent ? 'Add to container' : 'Remove from container') {
    const doc = get().doc;
    const safe = ids.filter((i) => doc.nodes[i] && !TF.wouldCycle(doc.nodes, i, parent));
    if (!safe.length) return;
    get().mutate(label, (d) => {
      for (const i of safe) {
        if (parent) d.nodes[i].parent = parent;
        else delete d.nodes[i].parent;
      }
    });
  },

  deleteContainerNode(id, mode = 'promote') {
    const doc = get().doc;
    if (!doc.nodes[id]) return;
    const victims = mode === 'subtree' ? TF.collectSubtree(doc.nodes, id, true) : [id];
    const grandparent = doc.nodes[id].parent;
    get().mutate(mode === 'subtree' ? 'Delete group and contents' : 'Delete group', (d) => {
      const dead = new Set(victims);
      if (mode !== 'subtree') {
        for (const k of TF.childIdsOf(d.nodes, id)) {
          if (grandparent) d.nodes[k].parent = grandparent; else delete d.nodes[k].parent;
        }
      }
      for (const v of victims) delete d.nodes[v];
      for (const [eid, e] of Object.entries(d.edges)) {
        if ((e.from.node && dead.has(e.from.node)) || (e.to.node && dead.has(e.to.node))) delete d.edges[eid];
      }
      d.order = d.order.filter((i) => !dead.has(i));
    });
    set((s) => ({ sel: { nodes: s.sel.nodes.filter((i) => !victims.includes(i)), edges: s.sel.edges } }));
  },

  deleteSelectionSmart(mode = 'promote') {
    const { sel, doc } = get();
    if (!sel.nodes.length && !sel.edges.length) return;
    const victims = new Set<ID>();
    for (const i of sel.nodes) {
      if (!doc.nodes[i]) continue;
      victims.add(i);
      if (mode === 'subtree' && TF.isContainer(doc.nodes[i])) {
        for (const k of TF.collectSubtree(doc.nodes, i)) victims.add(k);
      }
    }
    get().mutate('Delete', (d) => {
      for (const e of sel.edges) delete d.edges[e];
      for (const v of victims) {
        if (mode !== 'subtree') {
          const gp = d.nodes[v]?.parent;
          for (const k of TF.childIdsOf(d.nodes, v)) {
            if (victims.has(k)) continue;
            if (gp) d.nodes[k].parent = gp; else delete d.nodes[k].parent;
          }
        }
        delete d.nodes[v];
      }
      for (const [eid, e] of Object.entries(d.edges)) {
        if ((e.from.node && victims.has(e.from.node)) || (e.to.node && victims.has(e.to.node))) delete d.edges[eid];
      }
      d.order = d.order.filter((i) => !victims.has(i));
    });
    set({ sel: { nodes: [], edges: [] } });
  },

  fitContainerToContents(ids, padding = TF.GROUP_PADDING) {
    const { sel, doc } = get();
    const targets = (ids ?? sel.nodes).filter((i) => TF.isContainer(doc.nodes[i]));
    if (!targets.length) return;
    get().mutate('Fit to contents', (d) => {
      for (const id of targets) {
        const r = TF.fitRect(d.nodes, id, padding);
        if (r) Object.assign(d.nodes[id], r);
      }
    });
  },

  autoFitAncestors(ids, padding = TF.GROUP_PADDING) {
    const doc = get().doc;
    const plan = TF.autoFitPlan(doc.nodes, ids, padding, doc.layers);
    if (!Object.keys(plan).length) return;
    const apply = (d: Doc) => {
      for (const [id, r] of Object.entries(plan)) if (d.nodes[id]) Object.assign(d.nodes[id], r);
    };
    if (quietBase) get().mutateQuiet(apply);
    else get().mutate('Auto-fit', apply);
  },

  rotateNodes(ids, deg, opts = {}) {
    const doc = get().doc;
    const live = ids.filter((i) => doc.nodes[i] && !TF.isNodeLocked(doc.nodes[i], doc.layers));
    if (!live.length) return;
    get().mutate(opts.label ?? 'Rotate', (d) => {
      if (opts.absolute) {
        for (const i of live) d.nodes[i].rotation = TF.normalizeAngle(deg);
        return;
      }
      const box = TF.bboxOf(live.map((i) => TF.rotatedBounds(d.nodes[i])));
      const centre = opts.centre ?? (box ? TF.centreOfRect(box) : { x: 0, y: 0 });
      const snap = snapshotWaypoints(d.edges, live);
      const plan = TF.rotationPlan(d.nodes, live, centre, deg);
      for (const [i, patch] of Object.entries(plan)) Object.assign(d.nodes[i], patch);
      const rad = (deg * Math.PI) / 180;
      const cos = Math.cos(rad), sin = Math.sin(rad);
      applyWaypoints(d.edges, snap, (p) => {
        const dx = p.x - centre.x, dy = p.y - centre.y;
        return { x: centre.x + dx * cos - dy * sin, y: centre.y + dx * sin + dy * cos };
      });
    });
  },

  scaleNodes(ids, from, to, label = 'Scale') {
    const doc = get().doc;
    const live = ids.filter((i) => doc.nodes[i] && !TF.isNodeLocked(doc.nodes[i], doc.layers));
    if (!live.length) return;
    get().mutate(label, (d) => {
      const snap = snapshotWaypoints(d.edges, live);
      const plan = TF.scalePlan(d.nodes, live, from, to);
      for (const [i, r] of Object.entries(plan)) Object.assign(d.nodes[i], r);
      const sx = from.w > 0 ? to.w / from.w : 1;
      const sy = from.h > 0 ? to.h / from.h : 1;
      applyWaypoints(d.edges, snap, (p) => ({
        x: to.x + (p.x - from.x) * sx,
        y: to.y + (p.y - from.y) * sy,
      }));
    });
  },

  setNodesLocked(ids, locked) {
    if (!ids.length) return;
    get().mutate(locked ? 'Lock' : 'Unlock', (d) => {
      for (const i of ids) { if (!d.nodes[i]) continue; if (locked) d.nodes[i].locked = true; else delete d.nodes[i].locked; }
      for (const i of ids) { if (!d.edges[i]) continue; if (locked) d.edges[i].locked = true; else delete d.edges[i].locked; }
    });
  },

  setNodesHidden(ids, hidden) {
    if (!ids.length) return;
    get().mutate(hidden ? 'Hide' : 'Show', (d) => {
      for (const i of ids) { if (!d.nodes[i]) continue; if (hidden) d.nodes[i].hidden = true; else delete d.nodes[i].hidden; }
      for (const i of ids) { if (!d.edges[i]) continue; if (hidden) d.edges[i].hidden = true; else delete d.edges[i].hidden; }
    });
  },

  toggleLockSelection() {
    const { sel, doc } = get();
    const ids = [...sel.nodes, ...sel.edges];
    if (!ids.length) return;
    const anyUnlocked = sel.nodes.some((i) => doc.nodes[i] && !doc.nodes[i].locked)
      || sel.edges.some((i) => doc.edges[i] && !doc.edges[i].locked);
    get().setNodesLocked(ids, anyUnlocked);
  },

  toggleHideSelection() {
    const { sel, doc } = get();
    const ids = [...sel.nodes, ...sel.edges];
    if (!ids.length) return;
    const anyVisible = sel.nodes.some((i) => doc.nodes[i] && !doc.nodes[i].hidden)
      || sel.edges.some((i) => doc.edges[i] && !doc.edges[i].hidden);
    get().setNodesHidden(ids, anyVisible);
    if (anyVisible) set({ sel: { nodes: [], edges: [] } });
  },

  addLayer(name) {
    const id = uid('L', get().doc);
    get().mutate('Add layer', (d) => {
      d.layers.push({ id, name: name ?? `Layer ${d.layers.length + 1}`, visible: true, locked: false });
    });
    return id;
  },

  renameLayer(id, name) {
    const clean = name.trim();
    if (!clean) return;
    get().mutate('Rename layer', (d) => {
      const l = d.layers.find((x) => x.id === id);
      if (l) l.name = clean;
    });
  },

  deleteLayer(id, moveTo) {
    const doc = get().doc;
    if (doc.layers.length <= 1) return;
    const fallback = moveTo ?? undefined;
    get().mutate('Delete layer', (d) => {
      d.layers = d.layers.filter((l) => l.id !== id);
      const dead = new Set<ID>();
      for (const n of Object.values(d.nodes)) {
        if (n.layer !== id) continue;
        if (fallback) n.layer = fallback; else dead.add(n.id);
      }
      for (const e of Object.values(d.edges)) {
        if (e.layer !== id) continue;
        if (fallback) e.layer = fallback; else delete d.edges[e.id];
      }
      for (const v of dead) delete d.nodes[v];
      for (const [eid, e] of Object.entries(d.edges)) {
        if ((e.from.node && dead.has(e.from.node)) || (e.to.node && dead.has(e.to.node))) delete d.edges[eid];
      }
      d.order = d.order.filter((i) => !dead.has(i));
      for (const n of Object.values(d.nodes)) if (n.parent && dead.has(n.parent)) delete n.parent;
    });
  },

  moveLayer(id, dir) {
    get().mutate('Reorder layer', (d) => {
      const i = d.layers.findIndex((l) => l.id === id);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= d.layers.length) return;
      const [l] = d.layers.splice(i, 1);
      d.layers.splice(j, 0, l);
    });
  },

  setLayerFlag(id, patch) {
    get().mutate(patch.visible !== undefined ? 'Layer visibility' : 'Layer lock', (d) => {
      const l = d.layers.find((x) => x.id === id);
      if (!l) return;
      if (patch.visible !== undefined) l.visible = patch.visible;
      if (patch.locked !== undefined) l.locked = patch.locked;
    });
  },

  assignLayer(ids, layer) {
    if (!ids.length) return;
    get().mutate('Move to layer', (d) => {
      for (const i of ids) {
        if (d.nodes[i]) d.nodes[i].layer = layer;
        else if (d.edges[i]) d.edges[i].layer = layer;
      }
    });
  },

  matchSizeSelection(mode) {
    const { sel, doc } = get();
    const list = sel.nodes.map((i) => doc.nodes[i]).filter(Boolean);
    const plan = TF.matchSizePlan(list, mode, doc.layers);
    if (!Object.keys(plan).length) return;
    get().mutate('Match size', (d) => {
      for (const [i, patch] of Object.entries(plan)) if (d.nodes[i]) Object.assign(d.nodes[i], patch);
    });
  },

  spaceEvenlySelection(axis) {
    const { sel, doc } = get();
    const list = sel.nodes.map((i) => doc.nodes[i]).filter(Boolean);
    const plan = TF.spaceEvenlyPlan(list, axis, doc.layers);
    if (!Object.keys(plan).length) return;
    get().mutate('Space evenly', (d) => {
      for (const [i, patch] of Object.entries(plan)) if (d.nodes[i]) Object.assign(d.nodes[i], patch);
    });
  },

  bringToFront(ids) {
    get().mutate('Bring to front', (d) => {
      // `order` is the node paint list; a connector is not in it, so an edge
      // raises itself with `z` instead — that is what lifts it above the shapes.
      for (const i of ids) if (d.edges[i]) d.edges[i].z = 1;
      const nodeIds = ids.filter((i) => !!d.nodes[i]);
      if (nodeIds.length) d.order = [...d.order.filter((i) => !nodeIds.includes(i)), ...nodeIds];
    });
  },
  sendToBack(ids) {
    get().mutate('Send to back', (d) => {
      for (const i of ids) if (d.edges[i]) d.edges[i].z = 0;
      const nodeIds = ids.filter((i) => !!d.nodes[i]);
      if (nodeIds.length) d.order = [...nodeIds, ...d.order.filter((i) => !nodeIds.includes(i))];
    });
  },

  select(s, additive) {
    set((st) => {
      if (!additive) return { sel: { nodes: s.nodes ?? [], edges: s.edges ?? [] } };
      const nodes = new Set(st.sel.nodes);
      const edges = new Set(st.sel.edges);
      (s.nodes ?? []).forEach((i) => nodes.has(i) ? nodes.delete(i) : nodes.add(i));
      (s.edges ?? []).forEach((i) => edges.has(i) ? edges.delete(i) : edges.add(i));
      return { sel: { nodes: [...nodes], edges: [...edges] } };
    });
  },
  selectAll() {
    const d = get().doc;
    set({ sel: { nodes: Object.keys(d.nodes), edges: Object.keys(d.edges) } });
  },
  clearSel() { set({ sel: { nodes: [], edges: [] }, editingText: null }); },

  setTool(t) { set({ tool: t }); },
  setPendingShape(k) { set({ pendingShape: k, tool: 'shape' }); },
  setView(v) { set((s) => ({ view: { ...s.view, ...v } })); },

  zoomTo(z, center) {
    const { view } = get();
    const nz = Math.max(0.1, Math.min(6, z));
    if (!center) { set({ view: { ...view, zoom: nz } }); return; }
    const k = nz / view.zoom;
    set({ view: {
      zoom: nz,
      x: center.x - (center.x - view.x) * k,
      y: center.y - (center.y - view.y) * k,
    } });
  },

  zoomFit(vw, vh) {
    const d = get().doc;
    const ns = Object.values(d.nodes).filter((n) => !n.hidden);
    // Nothing to fit: centre the page itself rather than leaving it pinned
    // to the top-left corner.
    if (!ns.length) {
      set({ view: fitView({ x: 0, y: 0, w: Math.max(1, d.width), h: Math.max(1, d.height) }, vw, vh, { pad: 40, max: 1 }) });
      return;
    }
    const x0 = Math.min(...ns.map((n) => n.x)) - 40;
    const y0 = Math.min(...ns.map((n) => n.y)) - (d.banner ? 110 : 40);
    const x1 = Math.max(...ns.map((n) => n.x + n.w)) + 40;
    const y1 = Math.max(...ns.map((n) => n.y + n.h)) + 60;
    const z = Math.min(vw / (x1 - x0), vh / (y1 - y0), 2);
    set({ view: { zoom: z, x: (vw - (x1 - x0) * z) / 2 - x0 * z, y: (vh - (y1 - y0) * z) / 2 - y0 * z } });
  },

  setHover(node, edge = null) { set({ hoverNode: node, hoverEdge: edge }); },
  setConnect(c) { set({ connect: c }); },
  setEndpoint(e) { set({ endpoint: e }); },
  setGuides(g) { set({ guides: g }); },
  setEditingText(id) {
    if (id && suppressEdit) { suppressEdit = false; return; }
    suppressEdit = false;
    set({ editingText: id });
  },
  toggle(k) { set((s) => ({ [k]: !s[k] } as Partial<EditorState>)); },

  setCanvasBackground(b) {
    if ((get().doc.canvasBackground ?? DEFAULT_CANVAS_BACKGROUND) === b) return;
    get().mutate('Canvas background', (d) => { d.canvasBackground = b; });
  },

  setEdgesOnTop(v) {
    // stored undefined when off, never `false`: an untouched document has to
    // serialise byte-identically to what it did before the setting existed
    if (edgesOnTop(get().doc) === v) return;
    get().mutate('Connectors in front', (d) => { d.edgesOnTop = v ? undefined : false; });
  },

  setDocFlow(v, mode) {
    const cur = get().doc;
    if (cur.flow === v && (!mode || cur.flowMode === mode)) return;
    get().mutate('Flow animation', (d) => {
      if (v) {
        d.flow = v;
        if (mode) d.flowMode = mode;
        else if (!d.flowMode) d.flowMode = 'sequential';
      } else {
        delete d.flow;
      }
    });
  },

  setFlowMode(mode) {
    if (get().doc.flowMode === mode) return;
    get().mutate('Flow timing', (d) => { d.flowMode = mode; });
  },

  setFlowPalette(palette) {
    if ((get().doc.flowPalette ?? 'spectrum') === palette) return;
    get().mutate('Flow colours', (d) => { if (palette === 'spectrum') delete d.flowPalette; else d.flowPalette = palette; });
  },

  applyFlowScenario(scenario) {
    get().mutate('Flow scenario', (d) => {
      if (!d.flow) d.flow = 'comet';
      if (!d.flowMode) d.flowMode = 'sequential';
      for (const e of Object.values(d.edges)) {
        if (scenario === 'all') {
          if (e.style?.flow === 'off') {
            const next = { ...e.style };
            delete next.flow;
            if (Object.keys(next).length) e.style = next;
            else delete e.style;
          }
          continue;
        }
        const isErr = e.styleKey === 'fail' || e.styleKey === 'retry' || e.styleKey === 'return';
        const active = scenario === 'error' ? isErr : !isErr;
        if (active) {
          if (e.style?.flow === 'off') {
            const next = { ...e.style };
            delete next.flow;
            if (Object.keys(next).length) e.style = next;
            else delete e.style;
          }
        } else {
          e.style = { ...(e.style ?? {}), flow: 'off' };
        }
      }
    });
  },

  resetFlowStages() {
    get().mutate('Auto-sequence flow', (d) => {
      for (const e of Object.values(d.edges)) {
        if (e.style?.flowStage !== undefined) {
          const next = { ...e.style };
          delete next.flowStage;
          if (Object.keys(next).length) e.style = next;
          else delete e.style;
        }
      }
    });
  },
}));

/** Convenience selectors */
export const nodeList = (d: Doc): DNode[] =>
  d.order.map((id) => d.nodes[id]).filter(Boolean) as DNode[];
export const edgeList = (d: Doc): DEdge[] => Object.values(d.edges);


// expose for e2e smoke tests
if (typeof window !== 'undefined') (window as unknown as Record<string, unknown>).__editor = useEditor;
