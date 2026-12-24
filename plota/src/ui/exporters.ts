/**
 * Thin chrome-side wrapper over `src/io` — the toolbar, the command palette and
 * the two dialogs only need "do it and tell the user what happened".
 *
 * Export: every path resolves the options the same way. `currentExportOptions()`
 * is the single answer to "what is this document asking for?", and both the
 * quick Export menu and the Export dialog hand exactly that to `exportAs`, so
 * the two can never drift apart.
 *
 * Import: everything (button, dialog, drag-and-drop) funnels into
 * `importFilesUI`, which reuses the paste readers via `src/io/importFile`.
 */
import { useEditor } from '../engine/store';
import type { Doc, ExportOptions, ID, Vec } from '../engine/types';
import { getWatermarkPref } from '../branding/watermark';
import {
  EXPORT_FORMATS, exportAs, fileToPptx, importAny, jsonToDiagramFile, diagramFileToJson, pickFile,
  download, resolveExportOptions,
} from '../io';
import { formatSize, refreshLibrary, saveToLibraryStore } from '../io/savedLibrary';
import { setExportEdgeJumps } from '../io/exportSvg';
import { zipBlob } from '../io/zip';
import type { ZipEntry } from '../io/zip';
import type { ExportFormat } from '../io';
import { useUI } from './uiState';
import { reportFailure } from './failures';
import { mergeDiagramContent } from '../io/mergeDiagramContent';
import { importedToDoc } from '../io/importedDiagram';
import { offerSplit } from '../layout/splitViews';
import { IMPORT_ACCEPT, importDiagramFile, isImageImportFile } from '../io/importFile';
import type { FileImportOk } from '../io/importFile';
import { importBlob, placeImageNode, viewCentre } from '../assets/images';
import type { AssetTable } from '../assets/images';
import { DEFAULT_VISION_PRECISION, type VisionModelPrecision } from '../io/visionAssets';
import { growPageForNodes, placeArrival } from '../io/pageFit';
import { routedExtent } from '../layout/routedMetrics';
import { zoomFitDocument } from '../view/zoomActions';
import { BANNER_H } from '../branding/model';

/**
 * A document that has just been opened or imported whole is shown whole,
 * once the canvas has rendered it, instead of at 100 % from the top-left.
 */
const fitViewSoon = (): void => {
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => requestAnimationFrame(zoomFitDocument));
  }
  if (typeof setTimeout === 'function') {
    setTimeout(zoomFitDocument, 30);
    setTimeout(zoomFitDocument, 140);
  }
};

export { EXPORT_FORMATS, IMPORT_ACCEPT };
export type { ExportFormat };

/**
 * Registered by `src/workspace` so the one Save the user knows about writes to
 * the folder they picked when there is one. Kept as a hook rather than a direct
 * import so this module has no idea the workspace exists when it is not used.
 */
let folderSaver: (() => boolean) | null = null;
export function setFolderSaver(fn: (() => boolean) | null): void { folderSaver = fn; }

export function saveToLibrary(): boolean {
  if (folderSaver) { const handled = folderSaver(); if (handled) return true; }
  void saveToBrowserLibrary(' to Figures › My diagrams');
  return true;
}

/**
 * Write the open document to the browser library (IndexedDB, falling back to
 * `localStorage`) and say what happened. The document is only marked saved
 * once the write is durable, and only if nothing was edited meanwhile, so a
 * failed or overtaken save never hides unsaved work. Shared with the
 * workspace's browser fallback.
 */
export async function saveToBrowserLibrary(where = ' to this browser’s library'): Promise<boolean> {
  const ui = useUI.getState();
  const before = useEditor.getState();
  const file = before.diagramFile();
  const big = file.pages.length > 20;
  if (big) ui.setProgress({ label: `Saving “${file.title}”`, done: 0, total: 1 });
  try {
    const r = await saveToLibraryStore(file);
    const after = useEditor.getState();
    // an edit made while the write was in flight is not in what was saved
    if (after.pages === before.pages && after.doc === before.doc) useEditor.setState({ dirty: false });
    void refreshLibrary();
    ui.notify(`Saved “${file.title}”${where}`
      + (r.where === 'localstorage' ? ' (local storage fallback)' : '')
      + (big ? ` · ${file.pages.length} pages, ${formatSize(r.size)}` : ''));
    return true;
  } catch (err) {
    ui.notifyAction(`Save failed: ${err instanceof Error ? err.message : String(err)}`,
      'Download JSON', () => { void exportDoc('json'); }, 20000);
    return false;
  } finally {
    if (big) ui.setProgress(null);
  }
}

// ───────────────────────────────────────────────── export
/**
 * Whether an export should route around shapes: the document's own choice
 * (the Export dialog's "Route connectors around shapes" checkbox) when it has
 * made one, otherwise the canvas's live Smart Route toggle.
 *
 * `ExportOptions.smartRoute` used to default to hard-coded `true` whenever the
 * document had not set it, regardless of what the canvas was actually
 * drawing — a diagram edited with obstacle avoidance switched off on screen
 * exported with connectors re-routed around shapes it was drawn to pass
 * through, the exact "export redraws it" bug `docToSvg`'s own doc comment
 * says is "not a feature". `edgeJumps` already had this mirroring
 * (`exportDoc` calls `setExportEdgeJumps` from the live toggle); `smartRoute`
 * is the same editor-only setting and needs the same treatment.
 */
export function effectiveSmartRoute(doc: Doc): boolean {
  const own = doc.exportOptions?.smartRoute;
  return typeof own === 'boolean' ? own : useEditor.getState().avoidObstacles;
}

/**
 * What the current document asks for, fully resolved (defaults filled in),
 * plus the browser-local "Plota watermark" preference — never part of the
 * document, read fresh at export time through `branding/watermark.ts` so the
 * quick Export menu and the Export dialog always agree with the checkbox.
 */
export function currentExportOptions(): ExportOptions & { watermark?: boolean } {
  const doc = useEditor.getState().doc;
  return {
    ...resolveExportOptions(doc, { smartRoute: effectiveSmartRoute(doc) }),
    watermark: getWatermarkPref(),
  };
}

export type ExportScope = 'page' | 'all';

export interface ExportRunOptions {
  /** 'all' writes every page: one file each, or one multi-page PDF. */
  scope?: ExportScope;
}

const slug = (s: string): string =>
  (s || 'diagram').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'diagram';

/** '' when the name has nothing usable in it, unlike `slug`. */
const slugPart = (s: string): string =>
  (s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);

/**
 * Formats that pack every page into one file. The rest write one file per
 * page, delivered together as one .zip — see `exportDoc` — which is the
 * difference the UI has to state out loud before the user commits to
 * "all pages".
 */
export const SINGLE_FILE_FORMATS: ExportFormat[] = ['pdf', 'pptx', 'json'];
export const isSingleFileFormat = (f: ExportFormat): boolean => SINGLE_FILE_FORMATS.includes(f);

/**
 * What "all pages" means for one format, in words a user can act on.
 * `null` when the format is not chosen yet (the dialog picks it afterwards).
 */
export function scopeLabel(scope: ExportScope, format: ExportFormat | null, pages: number): string {
  if (scope === 'page') return 'This page';
  if (format === null) return `All ${pages} pages`;
  return isSingleFileFormat(format)
    ? `All ${pages} pages — one file`
    : `All ${pages} pages — one file per page, in a .zip`;
}

/**
 * The scope choices to offer. Empty on a single-page document: there is no
 * choice to make, so the UI shows nothing rather than a pointless
 * "All pages (1)".
 */
export function scopeChoices(
  format: ExportFormat | null, pages: number,
): { value: ExportScope; label: string }[] {
  if (pages < 2) return [];
  return (['page', 'all'] as ExportScope[]).map((value) => ({ value, label: scopeLabel(value, format, pages) }));
}

/**
 * One distinct download name per page, derived from the document title and the
 * page names.
 *
 * Distinctness is the whole point: two pages both called "Page 1" (which the
 * page strip allows) used to write the same filename twice, so the second
 * silently replaced the first in the browser's download folder — or, worse,
 * arrived as `name (1).svg`. Pages with no usable name fall back to their
 * position.
 */
export function exportFileStems(title: string, pageNames: string[]): string[] {
  const stem = slug(title);
  const used = new Set<string>();
  return pageNames.map((name, i) => {
    const part = slugPart(name);
    const root = part ? `${stem}-${part}` : `${stem}-page-${i + 1}`;
    let candidate = root;
    if (used.has(candidate)) candidate = `${root}-${i + 1}`;
    for (let n = 2; used.has(candidate); n += 1) candidate = `${root}-${i + 1}-${n}`;
    used.add(candidate);
    return candidate;
  });
}

/** The pages an export covers, in document order. */
export function exportPages(scope: ExportScope): { name: string; doc: Doc }[] {
  const st = useEditor.getState();
  if (scope !== 'all' || st.pages.length < 2) {
    const active = st.pages.find((p) => p.id === st.activePageId);
    return [{ name: active?.name ?? st.doc.title ?? 'Page 1', doc: st.doc }];
  }
  // the active page's live doc is the edited one; the rest come from the file
  return st.pages.map((p) => ({ name: p.name, doc: p.id === st.activePageId ? st.doc : p.doc }));
}

const FORMAT_LABEL: Partial<Record<ExportFormat, string>> = {
  svg: 'SVG', png: 'PNG', pdf: 'PDF', pptx: 'PowerPoint', html: 'interactive HTML', drawio: 'draw.io', mermaid: 'Mermaid', json: 'JSON',
};
const formatLabel = (f: ExportFormat): string => FORMAT_LABEL[f] ?? f.toUpperCase();

/** Let the status bar paint the progress, and input through, between pages. */
const yieldToUi = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

const bytesLabel = (n: number): string =>
  n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`;

/** An export is running; a second click would interleave two of them. */
let exporting = false;

export async function exportDoc(format: ExportFormat, run: ExportRunOptions = {}): Promise<void> {
  const ui = useUI.getState();
  const notify = ui.notify;
  if (format !== 'dialog' && exporting) {
    notify('An export is already running — it will finish first.');
    return;
  }
  // What the editor draws is what the file should contain: the connector-hop
  // toggle is editor state, not document state, so the exporter has to be told
  // where it stands. A document that states its own preference still wins —
  // `docToSvg` applies `doc.exportOptions.edgeJumps` after this.
  setExportEdgeJumps(useEditor.getState().edgeJumps);
  const scope: ExportScope = run.scope ?? 'page';
  try {
    if (format === 'dialog') { await exportAs(useEditor.getState().doc, 'dialog'); return; }
    exporting = true;

    // JSON is the whole multi-page document by definition
    if (format === 'json') {
      const file = useEditor.getState().diagramFile();
      const text = diagramFileToJson(file);
      download(`${slug(file.title || 'diagram')}.json`, text, 'application/json;charset=utf-8');
      notify(`Exported document · ${file.pages.length} page${file.pages.length === 1 ? '' : 's'}`);
      return;
    }

    const opts = currentExportOptions();
    const pages = exportPages(scope);
    const label = formatLabel(format);

    // PowerPoint: one slide per page, in one file; the document's meta goes along (a deck
    // built on an imported template re-uses that template's masters and layouts)
    if (format === 'pptx') {
      const file = useEditor.getState().diagramFile();
      const ids = new Set(pages.map((p) => p.doc.id));
      const live = useEditor.getState().doc;
      const chosen = file.pages.map((p) => (p.doc.id === live.id ? { ...p, doc: live } : p)).filter((p) => scope === 'all' || ids.has(p.doc.id));
      const blob = await fileToPptx({ ...file, pages: chosen.length ? chosen : [{ id: live.id, name: live.title ?? 'Page 1', doc: live }] });
      const name = `${slug(file.title || live.title || 'presentation')}.pptx`;
      download(name, blob, blob.type);
      notify(`Exported ${name} · ${Math.max(1, chosen.length)} slide${chosen.length === 1 ? '' : 's'}, ${bytesLabel(blob.size)}`);
      return;
    }

    // PDF puts every page in one file, in document order
    if (format === 'pdf') {
      const [first, ...rest] = pages;
      // a whole-document PDF is named after the document, not after whichever
      // page happens to be first
      const stem = rest.length
        ? slug(useEditor.getState().diagramFile().title || first.doc.title || 'diagram')
        : slug(first.doc.title ?? 'diagram');
      const onProgress = pages.length > 1
        ? (done: number, total: number) => ui.setProgress({ label: `Exporting ${label}`, done, total })
        : undefined;
      onProgress?.(0, pages.length);
      const r = await exportAs(first.doc, 'pdf', { ...opts, pages: rest.map((p) => p.doc), filename: stem, onProgress } as ExportOptions);
      notify(`Exported ${r.filename} · ${pages.length} page${pages.length === 1 ? '' : 's'} in one file`
        + (r.blob && pages.length > 1 ? `, ${bytesLabel(r.blob.size)}` : ''));
      return;
    }

    if (pages.length === 1) {
      const r = await exportAs(pages[0].doc, format, opts);
      notify(`Exported ${r.filename}`);
      return;
    }

    // One file per page, delivered as ONE .zip. Firing a download per page
    // does not survive a large document: Chromium throttles a burst of
    // downloads and silently dropped all but the first 18-19 files of a
    // 21- or 91-page export, while this toast claimed every one was written.
    const title = useEditor.getState().diagramFile().title || 'diagram';
    const stems = exportFileStems(title, pages.map((p) => p.name));
    const entries: ZipEntry[] = [];
    let bytes = 0;
    for (const [i, p] of pages.entries()) {
      ui.setProgress({ label: `Exporting ${label}`, done: i, total: pages.length });
      await yieldToUi();
      try {
        const r = await exportAs(p.doc, format, { ...opts, filename: stems[i], save: false });
        const data = r.blob ? new Uint8Array(await r.blob.arrayBuffer()) : (r.text ?? '');
        bytes += typeof data === 'string' ? data.length : data.length;
        entries.push({ name: r.filename, data });
      } catch (err) {
        throw new Error(`page ${i + 1} of ${pages.length} (“${p.name}”): ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    ui.setProgress({ label: `Packing ${pages.length} ${label} files`, done: pages.length, total: pages.length });
    await yieldToUi();
    const zipName = `${slug(title)}-${format}.zip`;
    download(zipName, zipBlob(entries), 'application/zip');
    notify(`Exported ${pages.length} ${label} files in ${zipName} (${bytesLabel(bytes)})`);
  } catch (err) {
    ui.notifyAction(`Export failed: ${err instanceof Error ? err.message : String(err)}`,
      'Dismiss', () => undefined, 15000);
  } finally {
    if (format !== 'dialog') {
      exporting = false;
      ui.setProgress(null);
    }
  }
}

// ───────────────────────────────────────────────── import
/** Load a document from text (JSON, round-trip SVG or Mermaid). Legacy path. */
export function loadFromText(text: string, filename = ''): boolean {
  const notify = useUI.getState().notify;
  if (filename.toLowerCase().endsWith('.json') || text.trimStart().startsWith('{')) {
    const file = jsonToDiagramFile(text);
    if (file.ok) {
      useEditor.getState().loadFile(file.file);
      fitViewSoon();
      notify(`Imported document with ${file.file.pages.length} page${file.file.pages.length === 1 ? '' : 's'}`);
      return true;
    }
  }
  const r = importAny(text, filename);
  if (!r.ok) { notify(`Import failed: ${r.error}`); return false; }
  useEditor.getState().loadDoc(r.doc);
  fitViewSoon();
  notify(
    `${r.doc.title || 'Diagram'} loaded (${r.from})` +
    (r.warnings.length ? ` — ${r.warnings.length} warning${r.warnings.length === 1 ? '' : 's'}` : ''),
  );
  return true;
}

export function loadFromClipboard(text: string, html = ''): boolean {
  const svg = html.match(/<svg[\s\S]*?<\/svg>/i)?.[0];
  const payload = svg ?? text;
  return loadFromText(payload, svg ? 'clipboard.svg' : 'clipboard.txt');
}

export function pasteMermaidIntoCanvas(text: string): boolean {
  try {
    return pasteMermaidUnguarded(text);
  } catch (err) {
    reportFailure('Mermaid paste', err);
    return false;
  }
}

function pasteMermaidUnguarded(text: string): boolean {
  const result = importAny(text, 'clipboard.mmd');
  if (!result.ok || result.from !== 'mermaid') {
    useUI.getState().notify(`Mermaid paste failed: ${result.ok ? 'unsupported clipboard content' : result.error}`);
    return false;
  }
  const editor = useEditor.getState();
  if (!editor.pages.length || !editor.activePageId) {
    editor.loadDoc(result.doc);
    fitViewSoon();
    useUI.getState().notify(`${result.doc.title} created from Mermaid`);
    return true;
  }
  let added = { nodes: [] as string[], edges: [] as string[] };
  let seated: ReturnType<typeof placeArrival> = null;
  editor.mutate('Paste Mermaid', (doc) => {
    added = mergeDiagramContent(doc, result.doc, viewCentre());
    // after the banner on an empty page, below the drawing otherwise; the
    // page fits it (`placeArrival`)
    seated = placeArrival(doc, added, BANNER_H, { extent: routedExtent });
    growPageForNodes(doc, added.nodes);
  });
  editor.select(added);
  // the view follows a seated arrival — a fitted page, or content placed
  // below the drawing, which is usually off screen — after the canvas re-renders
  if (seated === 'fitted' || seated === 'below') fitViewSoon();
  useUI.getState().notify(`Pasted Mermaid: ${added.nodes.length} nodes · ${added.edges.length} edges`);
  return true;
}

export type ImportMode = 'merge' | 'document';

/** What the Import dialog is currently asking the user about. */
export interface PendingImport {
  name: string;
  result: FileImportOk;
  /** where a merge should land — the drop point, or the viewport centre */
  at?: Vec;
}

/**
 * What the import overlay shows while files are read and parsed. A large
 * diagram can take a noticeable moment, and without this the app just froze.
 * `ready` clears the overlay; it is always reported, even when a read throws.
 */
export type ImportProgressPhase = 'reading' | 'structuring' | 'creating' | 'ready';
/** Finer progress for long steps (image import: model download, then recognition). */
export interface ImportProgressDetail {
  label: string;
  loaded?: number;
  total?: number;
}
let importProgress: ((phase: ImportProgressPhase, detail?: ImportProgressDetail) => void) | null = null;

export function setImportProgressReporter(
  fn: ((phase: ImportProgressPhase, detail?: ImportProgressDetail) => void) | null,
): void {
  importProgress = fn;
}

/** Show (or, with 'ready', clear) the progress overlay — paste uses it while a diagram is created. */
export function reportImportProgress(phase: ImportProgressPhase): void {
  importProgress?.(phase);
}

/** Let the browser paint the overlay before the synchronous parse starts. */
const yieldToBrowser = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** Derive a clean display title from an imported filename when it isn't generic. */
function titleFromFileName(name?: string): string | undefined {
  if (!name) return undefined;
  const stem = name.replace(/^.*[\\/]/, '').replace(/\.[a-z0-9]+$/i, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (stem.length < 3) return undefined;
  if (/^(?:image|img|photo|picture|screenshot|screen\s*shot|capture|snip|clipboard|paste|pasted|download|untitled|diagram|uploaded[\s_]*media)\b/i.test(stem)) return undefined;
  if (/^\d+$/.test(stem)) return undefined;
  return /^[a-z]/.test(stem) ? stem[0].toUpperCase() + stem.slice(1) : stem;
}

const isGenericDocTitle = (t?: string): boolean => !t || !t.trim() || /^(?:imported\b|untitled\b)/i.test(t.trim());

/** Merge one parsed import into the current page, as a single undo step. */
export function applyImportMerge(pending: PendingImport): boolean {
  try {
    return mergeImportUnguarded(pending);
  } catch (err) {
    reportFailure('Import', err);
    return false;
  }
}

function mergeImportUnguarded(pending: PendingImport): boolean {
  const notify = useUI.getState().notify;
  const editor = useEditor.getState();
  const source = importedToDoc(pending.result.diagram);
  let added: { nodes: ID[]; edges: ID[] } = { nodes: [], edges: [] };
  let seatedImport: ReturnType<typeof placeArrival> = null;
  editor.mutate(`Import from ${pending.result.label}`, (doc) => {
    const wasEmptyUntitled = Object.keys(doc.nodes).length === 0 && isGenericDocTitle(doc.title);
    added = mergeDiagramContent(doc, source, pending.at ?? viewCentre());
    // a drop at the pointer is where the user put it; an import is seated
    // after the banner or below the drawing, and the page fits it
    seatedImport = placeArrival(doc, added, BANNER_H, { dropped: !!pending.at, extent: routedExtent });
    growPageForNodes(doc, added.nodes);
    if (wasEmptyUntitled) {
      const nextTitle = (!isGenericDocTitle(source.title) ? source.title : undefined) ?? titleFromFileName(pending.name) ?? source.title;
      if (nextTitle && !isGenericDocTitle(nextTitle)) doc.title = nextTitle;
      if (!doc.kicker && source.kicker) doc.kicker = source.kicker;
    }
  });
  useEditor.getState().select(added);
  if (seatedImport === 'fitted' || seatedImport === 'below') fitViewSoon();
  if (!added.nodes.length && !added.edges.length) {
    notify(`Nothing to import from ${pending.result.label}`);
    return false;
  }
  const warn = pending.result.warnings.length ? ` — ${pending.result.warnings[0]}` : '';
  notify(`Imported from ${pending.result.label}: ${added.nodes.length} shape${added.nodes.length === 1 ? '' : 's'} · ${added.edges.length} connector${added.edges.length === 1 ? '' : 's'}${warn}`);
  if (pending.result.viewsOffer) offerSplit(pending.result.viewsOffer.why);
  return true;
}

/** Replace the whole document with one parsed import. */
export async function applyImportAsDocument(pending: PendingImport): Promise<boolean> {
  try {
    return await openImportUnguarded(pending);
  } catch (err) {
    reportFailure('Open', err);
    return false;
  }
}

async function openImportUnguarded(pending: PendingImport): Promise<boolean> {
  const notify = useUI.getState().notify;
  const st = useEditor.getState();
  if (st.dirty && !(await useUI.getState().confirm(
    'Replace document',
    `Discard unsaved changes in “${st.doc.title}” and open “${pending.name}” as a new document?`,
    'Discard and open',
  ))) return false;

  const editor = useEditor.getState();
  if (pending.result.file) {
    editor.loadFile(pending.result.file);
    fitViewSoon();
    notify(`Opened “${pending.result.file.title}” · ${pending.result.file.pages.length} page${pending.result.file.pages.length === 1 ? '' : 's'}`);
    return true;
  }
  const doc = pending.result.doc ?? importedToDoc(pending.result.diagram);
  editor.loadDoc(doc);
  fitViewSoon();
  notify(`Opened “${doc.title}” from ${pending.result.label}`);
  if (pending.result.viewsOffer) offerSplit(pending.result.viewsOffer.why);
  return true;
}

/** Registered by `ImportDialog` so any entry point can raise the choice. */
let importAsker: ((p: PendingImport) => void) | null = null;
export function setImportAsker(fn: ((p: PendingImport) => void) | null): void { importAsker = fn; }

/**
 * Convert a picture of a diagram (PNG/JPEG/WebP) into a document, entirely in
 * the browser. The image never leaves the machine; the models are downloaded
 * on first use and kept for offline use (see `importVisionBrowser.ts`).
 * Throws with a message meant for the user.
 */
export async function convertImageToDiagram(
  file: File,
  precision: VisionModelPrecision = DEFAULT_VISION_PRECISION,
): Promise<Doc> {
  const { importImageInBrowser } = await import('../io/importVisionBrowser.ts');
  // measurement runs (docs/internal/visual/vision-import/run.mjs) compare detectors through the real menu
  const forced = (globalThis as { __PLOTA_VISION_PRECISION__?: unknown }).__PLOTA_VISION_PRECISION__;
  if (forced === 'int8' || forced === 'fp32' || forced === 'dfine-int8' || forced === 'dfine-fp32') precision = forced;
  return importImageInBrowser(file, {
    precision,
    fileName: file.name,
    onProgress: (p) => importProgress?.('structuring', { label: p.label, loaded: p.loaded, total: p.total }),
  });
}

/** Open the file chooser for a picture and turn it into an editable diagram. */
export async function pickAndImportVision(precision: VisionModelPrecision = DEFAULT_VISION_PRECISION): Promise<void> {
  const notify = useUI.getState().notify;
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/png,image/jpeg,image/webp';
  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file) return;
    importProgress?.('reading');
    try {
      const doc = await convertImageToDiagram(file, precision);
      const shapes = Object.keys(doc.nodes).length;
      if (!shapes) {
        notify('Image import found no shapes or text in that picture. Try a sharper or larger image.');
        return;
      }
      const pending: PendingImport = {
        name: file.name,
        result: {
          ok: true,
          source: 'image',
          label: 'Image to diagram (preview: check shapes, labels and connectors)',
          diagram: {
            title: doc.title,
            ...(doc.kicker ? { kicker: doc.kicker } : {}),
            width: doc.width,
            height: doc.height,
            nodes: doc.nodes,
            edges: doc.edges,
            order: doc.order,
            assets: doc.meta?.assets as AssetTable | undefined,
            warnings: [],
          },
          doc,
          warnings: [],
        },
      };
      if (importAsker) {
        importAsker(pending);
      } else {
        useEditor.getState().loadDoc(doc);
        notify(`Imported “${doc.title}” from image`);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      notify(`Image import failed: ${msg}`);
    } finally {
      importProgress?.('ready');
    }
  };
  input.click();
}

/**
 * Import a set of dropped or chosen files.
 *
 * Bitmaps become image nodes. Diagram files are parsed with the paste readers;
 * a single file raises the merge-or-replace dialog (merge if no dialog is
 * mounted), several are merged straight away. Every failure is reported.
 */
export async function importFilesUI(files: File[], at?: Vec): Promise<boolean> {
  const notify = useUI.getState().notify;
  if (!files.length) { notify('Import failed: no file chosen'); return false; }

  const images = files.filter((f) => isImageImportFile(f.name, f.type));
  const docs = files.filter((f) => !isImageImportFile(f.name, f.type));
  const failures: string[] = [];
  let placed = 0;
  const parsed: PendingImport[] = [];

  importProgress?.('reading');
  try {
    await yieldToBrowser();
    const placedIds: ID[] = [];
    for (const [i, f] of images.entries()) {
      try {
        placedIds.push(placeImageNode(await importBlob(f, f.name || 'image'), { at, index: i }));
        placed += 1;
      } catch (err) {
        failures.push(`“${f.name}”: ${(err as Error).message}`);
      }
    }
    if (placedIds.length) useEditor.getState().select({ nodes: placedIds, edges: [] });

    if (docs.length) {
      importProgress?.('structuring');
      await yieldToBrowser();
    }
    for (const f of docs) {
      const r = await importDiagramFile(f);
      if (r.ok) parsed.push({ name: f.name, result: r, at });
      else failures.push(r.error);
    }
  } finally {
    // the overlay must never outlive the read, whatever the read did
    importProgress?.('ready');
  }

  if (parsed.length === 1 && importAsker) {
    importAsker(parsed[0]);
    if (failures.length) notify(`Import: ${failures[0]}`);
    return true;
  }
  let merged = 0;
  for (const p of parsed) if (applyImportMerge(p)) merged += 1;

  if (failures.length) {
    notify(`Import failed — ${failures.join(' · ')}`);
    return merged > 0 || placed > 0;
  }
  if (placed && !parsed.length) notify(placed === 1 ? 'Image added.' : `${placed} images added.`);
  return true;
}

/** The persistent hidden `<input type=file>` the toolbar mounts, if it has. */
let fileInput: HTMLInputElement | null = null;
export function setImportInput(el: HTMLInputElement | null): void { fileInput = el; }

/**
 * Open the file chooser. Uses the input the toolbar keeps in the DOM when there
 * is one (so the click is unambiguously a user gesture and e2e tests can drive
 * it), and falls back to a throwaway input otherwise.
 */
export async function pickAndImport(): Promise<void> {
  if (fileInput) { fileInput.value = ''; fileInput.click(); return; }
  try {
    const text = await pickFile(IMPORT_ACCEPT);
    await importFilesUI([new File([text], 'import.txt', { type: 'text/plain' })]);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg !== 'cancelled' && msg !== 'no file chosen') useUI.getState().notify(`Import failed: ${msg}`);
  }
}
