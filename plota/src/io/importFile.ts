/**
 * File import — the Import button, the Import dialog and canvas drag-and-drop
 * all come through here.
 *
 * It owns *no parser*. The text is classified by the same sniffer the paste
 * handler uses (`sniffDiagram`) and handed to the same readers
 * (`importClipboardDiagram`), so a file and a paste of the identical bytes can
 * never produce different results. The only thing this module adds on top is
 *
 *   • multi-page `.json` documents (a whole `DiagramFile`, which the clipboard
 *     path has no reason to understand),
 *   • bitmap files, which become a single image node, and
 *   • failure messages that name the format that was recognised and say what
 *     went wrong inside it — "unreadable file" is never an acceptable answer.
 */
import { PRODUCT } from '../product';
import type { DiagramFile, Doc } from '../engine/types.ts';
import type { ImportedDiagram } from './importedDiagram.ts';
import { docToImported, importClipboardDiagram, SOURCE_LABEL } from './importClipboard.ts';
import type { ClipboardImportOk, ClipboardSource } from './importClipboard.ts';
import { jsonToDiagramFile } from './serialize.ts';
import { DRAWIO_RE, LUCID_RE, stripFence } from './sniffDiagram.ts';

/** Everything the file chooser offers. Detection is by content, not by this. */
export const IMPORT_ACCEPT = [
  '.json', '.diagram.json', '.svg', '.drawio', '.xml', '.mmd', '.mermaid',
  '.puml', '.plantuml', '.sql', '.ddl', '.tf', '.hcl', '.yml', '.yaml', '.txt', '.html', '.htm', '.md', '.markdown',
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif',
  'application/json', 'image/svg+xml', 'text/plain', 'text/html', 'application/xml',
  'text/xml', 'text/markdown', 'application/sql', 'image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif',
].join(',');

const IMAGE_EXT = /\.(png|jpe?g|webp|gif|avif|bmp)$/i;
const IMAGE_MIME = /^image\/(png|jpeg|jpg|webp|gif|avif|bmp)$/i;

/**
 * True for bitmaps, which are placed as an image node rather than parsed.
 * SVG is deliberately *not* an image here: our own SVG round-trips into real
 * shapes, and a foreign one still becomes an image further down the line.
 */
export function isImageImportFile(name: string, type = ''): boolean {
  return IMAGE_MIME.test(type) || IMAGE_EXT.test(name);
}

export type FileImportSource = ClipboardSource | 'diagram-file' | 'image';

export interface FileImportOk {
  ok: true;
  source: FileImportSource;
  /** human label used in toasts and the undo entry, e.g. "draw.io" */
  label: string;
  /** mergeable content — always present, even for whole documents */
  diagram: ImportedDiagram;
  /** present when the payload is a complete single-page document */
  doc?: Doc;
  /** present when the payload is a complete multi-page document */
  file?: DiagramFile;
  warnings: string[];
  /** see `ClipboardImportOk.viewsOffer` */
  viewsOffer?: ClipboardImportOk['viewsOffer'];
}
export type FileImportResult = FileImportOk | { ok: false; error: string };

const looksLikeXml = (s: string): boolean => /^\s*<\?xml|^\s*</.test(s);

/** Turn a reader failure into something that names the format it recognised. */
function explain(name: string, text: string, error: string): string {
  const where = name ? `“${name}”: ` : '';
  // the reader already named the format and what is wrong with it — wrapping
  // that in "not recognised as a diagram — tried …" only contradicts it
  if (/^Mermaid "/.test(error) || /^this is Markdown\b/.test(error)) return `${where}${error}`;
  if (DRAWIO_RE.test(text)) {
    return `${where}this looks like draw.io XML but no cells were found — ${error}`;
  }
  if (LUCID_RE.test(text) || /\.html?$/i.test(name)) {
    return `${where}this looks like a Lucidchart HTML export but no diagram payload was found in it — ${error}`;
  }
  if (/<svg[\s>]/i.test(text)) return `${where}this looks like SVG but it could not be read — ${error}`;
  if (/@startuml\b/i.test(text)) return `${where}this looks like PlantUML but nothing was recognised — ${error}`;
  if (text.trimStart().startsWith('{')) return `${where}this looks like JSON but it is not a ${PRODUCT.name} document — ${error}`;
  if (looksLikeXml(text)) {
    return `${where}this is XML, but not mxGraphModel / mxfile / mxlibrary — draw.io files must contain one of those elements`;
  }
  return `${where}not recognised as a diagram — tried draw.io, Lucidchart, SVG, Mermaid, Terraform, Docker Compose, SQL DDL, Markdown outlines, PlantUML and ${PRODUCT.jsonLabel} (${error})`;
}

/** Is this a Plota document JSON (multi-page `.diagram.json` or single-page `Doc`)? */
function isPlotaJson(text: string): boolean {
  if (!text.trimStart().startsWith('{')) return false;
  try {
    const raw: unknown = JSON.parse(text);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
    const r = raw as Record<string, unknown>;
    if (Array.isArray(r.pages)) return true;
    return typeof r.nodes === 'object' && r.nodes !== null
      && typeof r.edges === 'object' && r.edges !== null
      && Array.isArray(r.order);
  } catch { return false; }
}

/**
 * Read one file's text. Never throws — every failure comes back as
 * `{ ok:false, error }` with a message that says what the file looked like.
 */
export async function importDiagramFileText(name: string, raw: string): Promise<FileImportResult> {
  const text = stripFence(raw ?? '');
  if (!text.trim()) return { ok: false, error: `“${name || 'file'}” is empty` };

  // ── Plota document JSON (multi-page `.diagram.json` or single-page `Doc`):
  // preserves `title`, `notes`, `notesPanel`, `kicker`, `badge`, `titleBar`, and `meta`
  if (isPlotaJson(text)) {
    const r = jsonToDiagramFile(text);
    if (!r.ok) return { ok: false, error: `“${name}” is a ${PRODUCT.name} document but could not be read — ${r.error}` };
    const page = r.file.pages.find((p) => p.id === r.file.activePageId) ?? r.file.pages[0];
    return {
      ok: true, source: 'diagram-file', label: `${PRODUCT.name} document`,
      diagram: docToImported(page.doc, r.file.title || page.doc.title), doc: page.doc, file: r.file,
      warnings: r.warnings,
    };
  }

  // ── everything else goes through the paste readers, with the html flavour
  // filled in for markup files so the Lucid reader can see it
  const isMarkup = /\.html?$/i.test(name) || /^\s*<(?:!doctype\s+html|html\b)/i.test(text) || LUCID_RE.test(text);
  const result = await importClipboardDiagram(text, isMarkup ? text : '');
  if (!result.ok) return { ok: false, error: explain(name, text, result.error) };

  const empty = !result.diagram.order.length && !Object.keys(result.diagram.edges).length;
  if (empty) {
    return { ok: false, error: explain(name, text, `the ${SOURCE_LABEL[result.source]} payload held no shapes`) };
  }
  // the readers name themselves ("draw.io paste"); the file the user chose is a
  // better title for both the merge undo entry and a new document
  const stem = name.replace(/\.[^.]+$/, '').trim();
  const diagram = stem ? { ...result.diagram, title: stem } : result.diagram;
  return {
    ok: true, source: result.source, label: result.label,
    diagram, doc: result.doc, warnings: result.warnings,
    ...(result.viewsOffer ? { viewsOffer: result.viewsOffer } : {}),
  };
}

/** Convenience wrapper for a real `File`. Bitmaps are rejected here on purpose:
 *  they need the browser's image pipeline, which lives in `src/assets/images`. */
export async function importDiagramFile(file: File): Promise<FileImportResult> {
  if (isImageImportFile(file.name, file.type)) {
    return { ok: false, error: `“${file.name}” is a bitmap — place it with the image importer` };
  }
  let text = '';
  try { text = await file.text(); } catch (err) {
    return { ok: false, error: `could not read “${file.name}”: ${(err as Error).message}` };
  }
  return await importDiagramFileText(file.name, text);
}
