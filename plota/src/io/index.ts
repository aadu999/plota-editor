/**
 * Public I/O surface.
 *
 *   import { exportAs, jsonToDoc } from './io';
 *
 * Everything except `exportAs`, `docToPng`, `download` and `pickFile` is a pure
 * function — the browser only gets touched when a file actually has to leave
 * the app.
 */
import { ensureChartsReady } from '../chart/render.ts';
import type { DiagramFile, Doc } from '../engine/types';
import { PRODUCT } from '../product';

import { docToSvg } from './exportSvg';
import type { SvgOptions } from './exportSvg';
import { docToPng } from './exportPng';
import { docToDrawio } from './exportDrawio';
import { docToMermaid, mermaidToDoc } from './mermaid';
import { docToJson, jsonToDoc, download } from './serialize';
import { svgToDoc } from './importSvg';
import { docToPdf } from './exportPdf';
import { docToHtml } from './htmlViewer';
import { encodeShareHash, MAX_SHARE_URL_LENGTH } from './shareLink';
import type { PdfOptions } from './exportPdf';
// side effect: registers the Stencils and Data panels, their commands and the
// table overlay (owned by src/stencils + src/data)
import { initStencilFeatures, initDataFeatures } from '../data/features';

// ───────────────────────────────────────────────── re-exports
export {
  docToSvg, edgeGeometry, nodeStyleKey, edgeStyleKey, pageBox, resolveExportOptions,
} from './exportSvg';
export type { SvgOptions } from './exportSvg';

export { docToPng, docToPngDataUrl, svgToDataUrl } from './exportPng';
export type { PngOptions } from './exportPng';

export { docToDrawio } from './exportDrawio';
export type { DrawioOptions } from './exportDrawio';

export { docToPdf, docToPdfBlob } from './exportPdf';
export type { PdfOptions } from './exportPdf';

export { initStencilFeatures, initDataFeatures };

export { docToMermaid, mermaidToDoc } from './mermaid';
export type { ParseResult, ParseOk, ParseErr } from './mermaid';

export {
  docToJson, jsonToDoc, jsonToDiagramFile, diagramFileFromValue, diagramFileToJson, normalizeDoc, cleanExportOptions, download, pickFile, openDoc,
  SCHEMA_VERSION,
} from './serialize';
export type { LoadResult, LoadOk, LoadErr, DiagramFileLoadResult, DiagramFileLoadOk, DiagramFileLoadErr } from './serialize';
export { resolveFileAssets, stringifyWithAssets, mergeAssetTables, remapImage, contentKey } from './assetStore';

export { svgToDoc, isRoundTripSvg } from './importSvg';
export type { SvgImportResult, SvgImportOk, SvgImportErr } from './importSvg';

export {
  estimateTextWidth, wrapText, wrapChars, fitChars, titleLineHeight, bodyLineHeight,
} from './text';

// ───────────────────────────────────────────────── PowerPoint
const PPTX_MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

/** SVG → PNG on a canvas (the PNG fallback of SVG pictures in a .pptx). */
async function canvasRasterize(svg: string, w: number, h: number): Promise<Uint8Array | undefined> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') return undefined;
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    await new Promise<void>((ok, bad) => { img.onload = () => ok(); img.onerror = () => bad(new Error('svg')); img.src = url; });
    const c = document.createElement('canvas');
    c.width = Math.max(1, w); c.height = Math.max(1, h);
    c.getContext('2d')?.drawImage(img, 0, 0, c.width, c.height);
    const blob = await new Promise<Blob | null>((ok) => c.toBlob(ok, 'image/png'));
    return blob ? new Uint8Array(await blob.arrayBuffer()) : undefined;
  } catch {
    return undefined;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * A whole document as an editable PowerPoint file (one slide per page). The
 * writer loads on first use, so the editor's first chunk does not carry it.
 */
export async function fileToPptx(file: DiagramFile, o: { potx?: boolean } = {}): Promise<Blob> {
  await ensureChartsReady(file);
  const { exportPptx } = await import('../present/pptx/write/index.ts');
  const { bytes } = await exportPptx(file, { rasterize: canvasRasterize, ...(o.potx ? { potx: true } : {}) });
  return new Blob([bytes as BlobPart], { type: PPTX_MIME });
}

// ───────────────────────────────────────────────── dispatch
/**
 * `dialog` is not a file format: it is the "Export…" entry that opens the
 * export dialog (metadata, toggles, preview). Keeping it in this list is what
 * lets the toolbar menu and the command palette offer it without either of
 * them knowing the dialog exists.
 */
export type ExportFormat = 'svg' | 'png' | 'html' | 'pdf' | 'pptx' | 'drawio' | 'mermaid' | 'json' | 'dialog';

export const EXPORT_FORMATS: { id: ExportFormat; label: string; ext: string; mime: string }[] = [
  { id: 'dialog', label: 'Export…', ext: '', mime: '' },
  { id: 'svg', label: 'SVG (vector)', ext: 'svg', mime: 'image/svg+xml' },
  { id: 'png', label: 'PNG (3×)', ext: 'png', mime: 'image/png' },
  { id: 'html', label: 'Interactive HTML', ext: 'html', mime: 'text/html' },
  { id: 'pdf', label: 'PDF', ext: 'pdf', mime: 'application/pdf' },
  { id: 'pptx', label: 'PowerPoint (.pptx)', ext: 'pptx', mime: PPTX_MIME },
  { id: 'drawio', label: 'draw.io', ext: 'drawio', mime: 'application/xml' },
  { id: 'mermaid', label: 'Mermaid', ext: 'mmd', mime: 'text/plain' },
  { id: 'json', label: PRODUCT.jsonLabel, ext: 'json', mime: 'application/json' },
];

export interface ExportOptions extends SvgOptions, Pick<PdfOptions, 'pages' | 'tile' | 'pageSize' | 'orientation' | 'dpi'> {
  /** PNG only */
  scale?: number;
  /** override the download name (without extension) */
  filename?: string;
  /** set false to get the payload back without triggering a download */
  save?: boolean;
}

export interface ExportResult {
  format: ExportFormat;
  filename: string;
  mime: string;
  /** text payload for every format except PNG */
  text?: string;
  blob?: Blob;
}

/** Set by the UI (`ExportDialog`) so `exportAs(doc, 'dialog')` can open it. */
let dialogOpener: (() => void) | null = null;

/** Register the export-dialog opener. Pass `null` to unregister. */
export function setExportDialogOpener(fn: (() => void) | null): void {
  dialogOpener = fn;
}

/** Open the export dialog if the UI registered one. */
export function openExportDialog(): boolean {
  if (!dialogOpener) return false;
  dialogOpener();
  return true;
}

const slugify = (s: string): string =>
  (s || 'diagram').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60)
  || 'diagram';

/**
 * One offline page: animated flow, tour, focus, minimap (`io/htmlViewer.ts`).
 * The viewer owns the animation, so the SVG is drawn without its own overlays.
 * The "Edit" link carries the document only when it fits in a URL.
 */
export async function docToInteractiveHtml(doc: Doc, opts: SvgOptions & { embed?: 'present' | 'stage' | 'tour' } = {}): Promise<string> {
  await ensureChartsReady(doc);
  const svg = docToSvg(doc, { ...opts, embedFonts: true, animateFlow: false, animateCharts: true });
  let shareHash: string | undefined;
  try {
    const h = await encodeShareHash(doc);
    if (h.length < MAX_SHARE_URL_LENGTH) shareHash = h;
  } catch { /* no CompressionStream: the page simply has no Edit link */ }
  return docToHtml(doc, svg, { title: doc.title, shareHash, embed: opts.embed });
}

/** Produce `format` from `doc` and (unless `save:false`) download it. */
export async function exportAs(
  doc: Doc, format: ExportFormat, opts: ExportOptions = {},
): Promise<ExportResult> {
  const spec = EXPORT_FORMATS.find((f) => f.id === format);
  if (!spec) throw new Error(`unknown export format: ${format}`);

  // not a format — hand over to the dialog, which drives the real export
  if (format === 'dialog') {
    openExportDialog();
    return { format, filename: '', mime: '' };
  }

  const filename = `${opts.filename ?? slugify(doc.title ?? doc.id)}.${spec.ext}`;
  const save = opts.save !== false;
  // charts draw synchronously once ECharts is in; a chart-free document skips this
  await ensureChartsReady(doc);

  if (format === 'pdf') {
    const blob = await docToPdf(doc, opts);
    if (save) download(filename, blob, spec.mime);
    return { format, filename, mime: spec.mime, blob };
  }

  if (format === 'pptx') {
    const docs = [doc, ...(opts.pages ?? [])];
    const blob = await fileToPptx({ id: doc.id, version: 2, title: doc.title ?? 'Presentation', pages: docs.map((d, i) => ({ id: d.id ?? `p${i + 1}`, name: d.title ?? `Page ${i + 1}`, doc: d })) });
    if (save) download(filename, blob, spec.mime);
    return { format, filename, mime: spec.mime, blob };
  }

  if (format === 'png') {
    const blob = await docToPng(doc, opts.scale, opts);
    if (save) download(filename, blob, spec.mime);
    return { format, filename, mime: spec.mime, blob };
  }

  if (format === 'html') {
    const text = await docToInteractiveHtml(doc, opts);
    if (save) download(filename, text, spec.mime + ';charset=utf-8');
    return { format, filename, mime: spec.mime, text };
  }

  const text =
    format === 'svg' ? docToSvg(doc, { ...opts, embedFonts: opts.embedFonts ?? true }) :
    format === 'drawio' ? docToDrawio(doc, opts) :
    format === 'mermaid' ? docToMermaid(doc) :
    docToJson(doc);

  if (save) download(filename, text, spec.mime + ';charset=utf-8');
  return { format, filename, mime: spec.mime, text };
}

// ───────────────────────────────────────────────── import dispatch
export type ImportResult =
  | { ok: true; doc: Doc; from: 'json' | 'svg' | 'mermaid'; warnings: string[] }
  | { ok: false; error: string };

/** Sniff the payload and turn it into a Doc. Never throws. */
export function importAny(text: string, filename = ''): ImportResult {
  const head = text.trimStart().slice(0, 400);
  const ext = filename.toLowerCase().split('.').pop() ?? '';

  if (ext === 'svg' || /^<(\?xml|svg)/i.test(head)) {
    const r = svgToDoc(text);
    return r.ok ? { ok: true, doc: r.doc, from: 'svg', warnings: r.warnings } : r;
  }
  if (ext === 'json' || head.startsWith('{')) {
    const r = jsonToDoc(text);
    return r.ok ? { ok: true, doc: r.doc, from: 'json', warnings: r.warnings } : r;
  }
  // pasted and imported flowcharts lay out horizontally by default
  const r = mermaidToDoc(text, { direction: 'LR' });
  return r.ok ? { ok: true, doc: r.doc, from: 'mermaid', warnings: r.warnings } : r;
}

export {
  specToImportedDiagram,
} from './importVision';
export type { VisionImportOptions, RawVisionSpec } from './importVision';

