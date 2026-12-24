/**
 * State for the code pane, and the two-way bridge between source and canvas.
 *
 * Source → canvas is a debounced compile. Canvas → source is a debounced
 * `regenerate` over whatever the user has already written, so their comments,
 * ordering and formatting survive a shape being dragged or renamed.
 *
 * The two directions are kept from chasing each other by a suppression counter
 * plus the identity of the last document this store itself produced.
 */
import { clearOfBanner, ensureNoteRoom, fitPageToExtent } from '../io/pageFit';
import { zoomFitViewport } from '../ui/util';
import { BANNER_H } from '../branding/model';
import { routedExtent } from '../layout/routedMetrics';
import { create } from 'zustand';
import type { Doc } from '../engine/types';
import { useEditor } from '../engine/store';
import { adoptEdgesInFront } from '../view/edgeLayers';
import { invalidateCanvasRect } from '../view/useCanvasRect';
import type { Diagnostic } from './ast.ts';
import { codeToDoc } from './index.ts';
import { docToCode, regenerate } from './generate.ts';
import type { DslMode } from './vocab.ts';
import { TEMPLATES } from './templates.ts';
import { carryForwardArtwork } from './artworkMerge.ts';

export interface DslState {
  open: boolean;
  /** pane width in px */
  width: number;
  code: string;
  mode: DslMode;
  diagnostics: Diagnostic[];
  /** the last render that actually reached the canvas */
  lastGood: string;
  /** true while the source has an error and the canvas is showing older work */
  stale: boolean;
  /** how the current code got here */
  origin: string;
  notes: string[];

  setOpen(v: boolean): void;
  toggle(): void;
  setWidth(px: number): void;
  /** the user typed */
  setCode(next: string, origin?: string): void;
  /** compile now, no debounce; `wholesale` re-pages for a replaced source */
  applyNow(wholesale?: boolean): void;
  /** canonical re-print of the current source */
  format(): void;
  loadTemplate(id: string): void;
  /** replace the source wholesale (templates, prompt results, code import) */
  load(code: string, origin: string, notes?: string[]): void;
  /** rebuild the source from whatever is on the canvas right now */
  pullFromCanvas(): void;
}

const LS_KEY = 'plota.dsl.pane';

const readPrefs = (): { open: boolean; width: number } => {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(LS_KEY) : null;
    if (!raw) return { open: false, width: 430 };
    const p = JSON.parse(raw) as { open?: boolean; width?: number };
    return { open: !!p.open, width: Math.min(900, Math.max(280, Number(p.width) || 430)) };
  } catch { return { open: false, width: 430 }; }
};

const writePrefs = (open: boolean, width: number): void => {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(LS_KEY, JSON.stringify({ open, width }));
  } catch { /* private mode */ }
};

/** Non-zero while this store is the one changing the document. */
let suppress = 0;
/** The document object this store last wrote or last read. */
let syncedDoc: Doc | null = null;
let applyTimer: ReturnType<typeof setTimeout> | null = null;
let pullTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Copy a freshly compiled document's content into the live one, in one undo step.
 *
 * `wholesale` distinguishes the two ways this is reached, because the page has
 * to behave differently in each:
 *
 * - **Editing the source** (the default). The page may only grow. A page that
 *   shrank on every keystroke would twitch while a shape is being renamed, and
 *   would throw away room the author is deliberately holding open.
 * - **Replacing the source** — a template, a prompt result, a code import.
 *   That is a different diagram, so it gets its own page. Growing-only here
 *   ratcheted: loading the tall Incident-response template and then the small
 *   E-commerce one left the six-table diagram on a 2048-high sheet, 62% of
 *   which the exporter then wrote out as blank paper.
 */
function applyDoc(next: Doc, wholesale = false): void {
  const ed = useEditor.getState();
  // The first diagram typed onto an empty page is that page's drawing: the
  // page fits it, as a paste onto an empty page does, and the view follows.
  // Growing-only from the blank 1400×900 sheet left a small chart in a corner
  // of a mostly empty export.
  const first = !wholesale && !Object.keys(ed.doc.nodes).length && Object.keys(next.nodes).length > 0;
  // Editing the source is editing *this* diagram — a node the text still
  // describes (same stable DSL id) that lost its picture only because the
  // printer had no attribute for it must keep that picture. A wholesale load
  // (template, prompt, import) is a different diagram; nothing carries over.
  const nodes = wholesale ? next.nodes : carryForwardArtwork(ed.doc, next.nodes);
  suppress++;
  try {
    ed.mutate('Diagram code', (d) => {
      d.nodes = structuredClone(nodes);
      d.edges = structuredClone(next.edges);
      d.order = [...next.order];
      d.title = next.title;
      d.width = wholesale ? next.width : Math.max(d.width, next.width);
      d.height = wholesale ? next.height : Math.max(d.height, next.height);
      // a new diagram brings its own setting; an edit may only fill a gap
      if (wholesale) d.edgesOnTop = next.edgesOnTop;
      else adoptEdgesInFront(d, next);
      d.meta = {
        ...(d.meta ?? {}), source: 'dsl', dslMode: next.meta?.dslMode, dslDirection: next.meta?.dslDirection,
        dslLayout: next.meta?.dslLayout,
      };
      // below the banner (title, kicker), with room for the note under it
      clearOfBanner(d, BANNER_H);
      if (first) fitPageToExtent(d, routedExtent);
      ensureNoteRoom(d, routedExtent);
    });
  } finally {
    suppress--;
  }
  syncedDoc = useEditor.getState().doc;
  if (first) fitView();
}

/** Zoom the canvas to the new diagram — after a wholesale load, or a first build onto an empty page. */
function fitView(): void {
  if (typeof document === 'undefined') return;
  const el = document.querySelector('.dg-canvas');
  if (!el) return;
  const r = el.getBoundingClientRect();
  if (r.width < 40 || r.height < 40) return;
  setTimeout(zoomFitViewport, 30);
}

const prefs = readPrefs();

export const useDsl = create<DslState>((set, get) => ({
  open: false,
  width: prefs.width,
  code: '',
  mode: 'flowchart',
  diagnostics: [],
  lastGood: '',
  stale: false,
  origin: '',
  notes: [],

  setOpen(v) {
    set({ open: v });
    writePrefs(v, get().width);
    if (v && !get().code.trim()) get().pullFromCanvas();
    if (typeof document !== 'undefined') {
      document.body.classList.toggle('dg-dsl-open', v);
      document.body.style.setProperty('--dg-dsl-w', `${get().width}px`);
      // the code pane narrows `.dg-canvas` from the right without it ever
      // emitting a resize for an observer watching a different element
      invalidateCanvasRect();
    }
  },
  toggle() { get().setOpen(!get().open); },

  setWidth(px) {
    const width = Math.min(900, Math.max(280, Math.round(px)));
    set({ width });
    writePrefs(get().open, width);
    if (typeof document !== 'undefined') document.body.style.setProperty('--dg-dsl-w', `${width}px`);
  },

  setCode(next, origin = 'you') {
    set({ code: next, origin });
    if (applyTimer) clearTimeout(applyTimer);
    applyTimer = setTimeout(() => get().applyNow(), 220);
  },

  applyNow(wholesale = false) {
    const src = get().code;
    const r = codeToDoc(src);
    const errors = r.diagnostics.filter((d) => d.severity === 'error');
    set({ diagnostics: r.diagnostics, mode: r.program.mode });
    if (errors.length) {
      // keep the last good render on screen — never blank the canvas
      set({ stale: true });
      return;
    }
    applyDoc(r.doc, wholesale);
    set({ stale: false, lastGood: src });
  },

  format() {
    const r = codeToDoc(get().code);
    if (r.diagnostics.some((d) => d.severity === 'error')) return;
    const out = docToCode(r.doc);
    set({ code: out, diagnostics: [], stale: false, lastGood: out });
    applyDoc(codeToDoc(out).doc);
  },

  load(code, origin, notes = []) {
    set({ code, origin, notes });
    get().applyNow(true);
    fitView();
  },

  loadTemplate(id) {
    const t = TEMPLATES.find((x) => x.id === id);
    if (!t) return;
    get().load(t.code, `template: ${t.name}`, [t.blurb]);
    get().setOpen(true);
  },

  pullFromCanvas() {
    const doc = useEditor.getState().doc;
    const prev = get().code;
    const next = prev.trim() ? regenerate(doc, prev) : docToCode(doc);
    syncedDoc = doc;
    set({ code: next, diagnostics: [], stale: false, lastGood: next, origin: 'canvas' });
  },
}));

/**
 * Canvas → source. Fires only when the document object actually changed and
 * this store did not cause it.
 */
useEditor.subscribe((state, prev) => {
  if (suppress > 0) return;
  if (state.doc === prev.doc) return;
  const st = useDsl.getState();
  if (!st.open || !st.code.trim()) return;
  if (state.doc === syncedDoc) return;
  if (pullTimer) clearTimeout(pullTimer);
  pullTimer = setTimeout(() => {
    const doc = useEditor.getState().doc;
    if (suppress > 0) return;
    const cur = useDsl.getState();
    if (!cur.open) return;
    try {
      const next = regenerate(doc, cur.code);
      syncedDoc = doc;
      if (next !== cur.code) useDsl.setState({ code: next, origin: 'canvas', diagnostics: [], stale: false, lastGood: next });
    } catch { /* a document the generator cannot describe leaves the source alone */ }
  }, 260);
});

/** Line/column of the first error, for the editor's marker. */
export const firstError = (ds: Diagnostic[]): Diagnostic | undefined =>
  ds.find((d) => d.severity === 'error');
