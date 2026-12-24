/**
 * PDF export.
 *
 * Approach: the artwork is produced by `docToSvg` (so the PDF always matches
 * the SVG export exactly), rasterised through the browser's own SVG renderer at
 * a configurable DPI, and wrapped in a **minimal PDF written by hand** here —
 * no dependency, no native binary, no WASM. Each PDF page carries one JPEG
 * XObject (`/DCTDecode`, which needs no re-encoding: the browser's JPEG bytes
 * go straight in) drawn to fill the page's media box.
 *
 * Fidelity trade-off, stated plainly: the *page geometry* is vector-exact —
 * correct media box in points, correct multi-page splitting and correct tiling
 * — but the *artwork is a raster* at `dpi` (200 by default, ~2.8× the document
 * unit). Text is therefore not selectable or searchable and very deep zooms
 * eventually show pixels. Writing a real vector converter would mean
 * re-implementing the SVG renderer (CSS classes, text shaping, markers,
 * filters) in PDF operators; rasterising the exporter's own output is the only
 * way to guarantee the PDF and the SVG look identical.
 *
 * `dpi: 300` is a good print setting; `quality: 1` turns the JPEG almost
 * lossless at the cost of size.
 */
import { ensureChartsReady } from '../chart/render.ts';
import { PRODUCT } from '../product';
import type { Doc } from '../engine/types';
import { docToSvg, pageBox } from './exportSvg';
import type { SvgOptions } from './exportSvg';
import { canvasIsBlank, drawSvgTiled } from './exportPng';
import { injectStencilMarkers } from '../stencils/arrowheads';
import { indexDoc } from '../stencils/nodeContext';

export type PdfPageSize = 'auto' | 'a4' | 'letter' | 'a3';
export type PdfOrientation = 'auto' | 'portrait' | 'landscape';

export interface PdfOptions extends SvgOptions {
  /** extra documents rendered one per PDF page (the doc itself is page 1) */
  pages?: Doc[];
  /** raster resolution in dots per inch; 72 = 1 document unit per point */
  dpi?: number;
  /** JPEG quality, 0…1 */
  quality?: number;
  /** 'auto' makes the page exactly as big as the artwork */
  pageSize?: PdfPageSize;
  orientation?: PdfOrientation;
  /** split artwork bigger than the page across several pages */
  tile?: boolean;
  /** overlap between tiles, in points */
  tileOverlap?: number;
  title?: string;
  /** called after each document page is rendered: `done` of `total` */
  onProgress?: (done: number, total: number) => void;
}

const PAPER: Record<Exclude<PdfPageSize, 'auto'>, [number, number]> = {
  a4: [595.28, 841.89],
  a3: [841.89, 1190.55],
  letter: [612, 792],
};

// ───────────────────────────────────────────────── tiny PDF writer
const enc = (s: string): Uint8Array => {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
};

const pdfString = (s: string): string =>
  '(' + String(s).replace(/[\\()]/g, (c) => '\\' + c).replace(/[\r\n]/g, ' ') + ')';

interface PdfPage { w: number; h: number; jpeg: Uint8Array; pw: number; ph: number }

/** Assemble a valid, single-revision PDF 1.4 file. */
export function buildPdf(pages: PdfPage[], meta: { title?: string } = {}): Blob {
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;
  const push = (data: Uint8Array | string): void => {
    const bytes = typeof data === 'string' ? enc(data) : data;
    chunks.push(bytes);
    length += bytes.length;
  };
  const obj = (n: number, body: string, stream?: Uint8Array): void => {
    offsets[n] = length;
    push(`${n} 0 obj\n${body}\n`);
    if (stream) {
      push('stream\n');
      push(stream);
      push('\nendstream\n');
    }
    push('endobj\n');
  };

  const n = Math.max(1, pages.length);
  // 1 catalog, 2 pages tree, then 3 objects per page
  const pageObj = (i: number): number => 3 + i * 3;
  const contentObj = (i: number): number => 4 + i * 3;
  const imageObj = (i: number): number => 5 + i * 3;
  const infoObj = 3 + n * 3;

  push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, `<< /Type /Pages /Count ${n} /Kids [${pages.map((_, i) => `${pageObj(i)} 0 R`).join(' ')}] >>`);

  pages.forEach((p, i) => {
    const content = `q\n${p.w.toFixed(2)} 0 0 ${p.h.toFixed(2)} 0 0 cm\n/Im0 Do\nQ\n`;
    obj(pageObj(i),
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${p.w.toFixed(2)} ${p.h.toFixed(2)}] ` +
      `/Resources << /XObject << /Im0 ${imageObj(i)} 0 R >> /ProcSet [/PDF /ImageC] >> ` +
      `/Contents ${contentObj(i)} 0 R >>`);
    obj(contentObj(i), `<< /Length ${content.length} >>`, enc(content));
    obj(imageObj(i),
      `<< /Type /XObject /Subtype /Image /Width ${p.pw} /Height ${p.ph} ` +
      `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>`,
      p.jpeg);
  });

  obj(infoObj, `<< /Producer ${pdfString(PRODUCT.name)} /Creator ${pdfString(PRODUCT.name)} ` +
    `/Title ${pdfString(meta.title ?? 'Diagram')} >>`);

  const xrefAt = length;
  const count = infoObj + 1;
  let xref = `xref\n0 ${count}\n0000000000 65535 f \n`;
  for (let i = 1; i < count; i++) {
    xref += `${String(offsets[i] ?? 0).padStart(10, '0')} 00000 n \n`;
  }
  push(xref);
  push(`trailer\n<< /Size ${count} /Root 1 0 R /Info ${infoObj} 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`);

  return new Blob(chunks as BlobPart[], { type: 'application/pdf' });
}

// ───────────────────────────────────────────────── rasterising
/**
 * JPEG bytes of a canvas. `toBlob` encodes off the main thread; the old
 * `toDataURL` + `atob` path encoded synchronously and then copied the image
 * twice more through a base64 string, about 0.3 s of frozen UI per page of a
 * presentation deck.
 */
async function canvasJpeg(c: HTMLCanvasElement, quality: number): Promise<Uint8Array> {
  const blob = await new Promise<Blob | null>((resolve) => {
    if (typeof c.toBlob === 'function') c.toBlob(resolve, 'image/jpeg', quality);
    else resolve(null);
  });
  if (blob) return new Uint8Array(await blob.arrayBuffer());
  const url = c.toDataURL('image/jpeg', quality);
  const bin = atob(url.slice(url.indexOf(',') + 1));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** A canvas holds its pixels until collected; a zero-size one frees them now. */
const release = (c: HTMLCanvasElement): void => { c.width = 0; c.height = 0; };

/** Let the browser paint (progress) and handle input between pages. */
export const yieldToBrowser = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

async function fontsReady(): Promise<void> {
  if (typeof document === 'undefined' || !('fonts' in document)) return;
  try { await (document.fonts as FontFaceSet).ready; } catch { /* no font API */ }
}

/** page geometry for one document */
function pageGeometry(box: { w: number; h: number }, o: PdfOptions): { w: number; h: number } {
  const size = o.pageSize ?? 'auto';
  if (size === 'auto') return { w: Math.max(1, box.w), h: Math.max(1, box.h) };
  const [pw, ph] = PAPER[size];
  const orient = o.orientation ?? 'auto';
  const landscape = orient === 'landscape' || (orient === 'auto' && box.w > box.h);
  return landscape ? { w: ph, h: pw } : { w: pw, h: ph };
}

interface Tile { sx: number; sy: number; sw: number; sh: number; w: number; h: number }

/** How the artwork is split over pages of `page` size. */
export function planTiles(
  art: { w: number; h: number }, page: { w: number; h: number }, tile: boolean, overlap = 0,
): Tile[] {
  if (!tile || (art.w <= page.w + 0.5 && art.h <= page.h + 0.5)) {
    return [{ sx: 0, sy: 0, sw: art.w, sh: art.h, w: page.w, h: page.h }];
  }
  const stepX = Math.max(1, page.w - overlap);
  const stepY = Math.max(1, page.h - overlap);
  const cols = Math.max(1, Math.ceil((art.w - overlap) / stepX));
  const rows = Math.max(1, Math.ceil((art.h - overlap) / stepY));
  const out: Tile[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const sx = c * stepX;
      const sy = r * stepY;
      out.push({
        sx, sy,
        sw: Math.min(page.w, art.w - sx),
        sh: Math.min(page.h, art.h - sy),
        w: page.w, h: page.h,
      });
    }
  }
  return out;
}

async function renderDoc(doc: Doc, o: PdfOptions): Promise<PdfPage[]> {
  await ensureChartsReady(doc);
  // content-driven stencils (tables, UML compartments) resolve their node by
  // geometry — make sure the document being exported is the one indexed
  indexDoc(doc);
  const svg = injectStencilMarkers(docToSvg(doc, { ...o, embedFonts: o.embedFonts ?? true }), doc);
  const box = pageBox(doc, o);
  const dpi = Math.max(36, Math.min(600, o.dpi ?? 200));
  const k = dpi / 72;

  await fontsReady();

  const full = document.createElement('canvas');
  full.width = Math.max(1, Math.round(box.w * k));
  full.height = Math.max(1, Math.round(box.h * k));
  const fctx = full.getContext('2d');
  if (!fctx) throw new Error('2D canvas unavailable');
  fctx.fillStyle = o.background && o.background !== 'none' ? o.background : (doc.theme?.canvasBg ?? '#FFFFFF');
  fctx.fillRect(0, 0, full.width, full.height);
  // tiled, like PNG export: one whole-page rasterisation at 200 dpi of a large
  // chart is past the GPU's limit and silently draws nothing
  await drawSvgTiled(fctx, svg, full.width, full.height, box);
  if (Object.keys(doc.nodes ?? {}).length && canvasIsBlank(full)) {
    throw new Error(`the browser could not draw a ${full.width}×${full.height} page — try a lower DPI`);
  }

  const page = pageGeometry(box, o);
  const tiles = planTiles({ w: box.w, h: box.h }, page, o.tile === true, o.tileOverlap ?? 0);
  const quality = Math.max(0.4, Math.min(1, o.quality ?? 0.92));

  const out: PdfPage[] = [];
  try {
    for (const t of tiles) {
      const pw = Math.max(1, Math.round(t.w * k));
      const ph = Math.max(1, Math.round(t.h * k));
      const c = document.createElement('canvas');
      c.width = pw; c.height = ph;
      const ctx = c.getContext('2d');
      if (!ctx) throw new Error('2D canvas unavailable');
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, pw, ph);
      // when the page is bigger than the artwork, letterbox it top-left with the
      // artwork at 1:1; when it is a tile, copy exactly that slice
      const sw = Math.round(t.sw * k), sh = Math.round(t.sh * k);
      ctx.drawImage(full, Math.round(t.sx * k), Math.round(t.sy * k), sw, sh, 0, 0, sw, sh);
      out.push({ w: t.w, h: t.h, pw, ph, jpeg: await canvasJpeg(c, quality) });
      release(c);
    }
  } finally {
    release(full);
  }
  return out;
}

/**
 * Render `doc` (and any extra `opts.pages`) to a PDF blob.
 * Needs a browser: it uses the platform SVG rasteriser.
 */
export async function docToPdf(doc: Doc, opts: PdfOptions = {}): Promise<Blob> {
  if (typeof document === 'undefined') throw new Error('docToPdf() needs a browser');
  const docs = [doc, ...(opts.pages ?? [])];
  const pages: PdfPage[] = [];
  // one document page at a time, yielding between them: only the finished
  // JPEGs are kept, never more than one page's canvases
  for (const [i, d] of docs.entries()) {
    pages.push(...await renderDoc(d, opts));
    opts.onProgress?.(i + 1, docs.length);
    if (docs.length > 1) await yieldToBrowser();
  }
  if (!pages.length) throw new Error('nothing to export');
  return buildPdf(pages, { title: opts.title ?? doc.title });
}

/** Alias, for symmetry with `docToPngDataUrl` and friends. */
export const docToPdfBlob = docToPdf;

export default docToPdf;
