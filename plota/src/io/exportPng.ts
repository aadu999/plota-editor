/**
 * PNG export. Rasterises the SVG produced by `docToSvg` through an <img> and a
 * <canvas>. The only subtlety is the font race: an SVG loaded via a data URL
 * gets its own document, so we wait for `document.fonts.ready` (and force the
 * two Inter faces we actually use to load) before drawing — otherwise the text
 * lands in a fallback face and the metrics drift.
 */
import { ensureChartsReady } from '../chart/render.ts';
import type { Doc } from '../engine/types';
import { embedDocInPngBytes } from './embeddedPayload';
import { docToSvg, pageBox, resolveExportOptions } from './exportSvg';
import type { SvgOptions } from './exportSvg';

export interface PngOptions extends SvgOptions {
  /** device-pixel multiplier. Defaults to the document's `exportOptions.scale`. */
  scale?: number;
  /** PNG is lossless; kept for parity with toBlob(). */
  quality?: number;
  /** Embed the editable diagram JSON in a PNG `iTXt` chunk (default true). */
  embedDiagram?: boolean;
}

/** UTF-8 safe data URL — btoa() alone dies on “—”, “⚠”, … */
export function svgToDataUrl(svg: string): string {
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

async function fontsReady(): Promise<void> {
  if (typeof document === 'undefined' || !('fonts' in document)) return;
  const fonts = document.fonts as FontFaceSet;
  try {
    await Promise.all([
      fonts.load('400 12.6px Inter'),
      fonts.load('700 15.5px Inter'),
      fonts.load("700 27px 'Inter Display'"),
    ].map((p) => p.catch(() => undefined)));
  } catch { /* font not installed — fall through to the stack */ }
  await fonts.ready;
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('could not rasterise the SVG'));
    img.src = url;
  });
}

/**
 * Render `doc` to a PNG blob. The scale factor is, in priority order,
 * `opts.scale` → the `scale` argument → `doc.exportOptions.scale` → 3.
 */
/**
 * Draw `svg` into `ctx` at `w × h` pixels, in tiles.
 *
 * Reported: an exported PNG of the 15-frame aircraft chart was 16 260 × 5 460
 * px and **every pixel transparent**. One `drawImage` of the whole SVG at 3×
 * asks the browser to rasterise an 89-megapixel image; past the GPU's texture
 * limit it draws nothing and says nothing, and the canvas encodes as an empty
 * file. (Headless Chromium rasterises in software and managed — which is why
 * no test saw it.) Each tile is the same SVG with its viewBox cropped, so no
 * single rasterisation exceeds `TILE` on a side. PNG and PDF export both draw
 * through this.
 */
export async function drawSvgTiled(
  ctx: CanvasRenderingContext2D, svg: string, w: number, h: number,
  box: { x: number; y: number; w: number; h: number },
): Promise<void> {
  const view = /viewBox="([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+)"/.exec(svg);
  const [vx, vy, vw, vh] = view ? view.slice(1).map(Number) : [box.x, box.y, box.w, box.h];
  const sx = vw / w, sy = vh / h;           // viewBox units per output pixel
  for (let ty = 0; ty < h; ty += TILE) {
    for (let tx = 0; tx < w; tx += TILE) {
      const tw = Math.min(TILE, w - tx), th = Math.min(TILE, h - ty);
      const tile = svg.replace(/<svg\b[^>]*>/, (root) => root
        .replace(/viewBox="[^"]*"/, `viewBox="${vx + tx * sx} ${vy + ty * sy} ${tw * sx} ${th * sy}"`)
        .replace(/\swidth="[^"]*"/, ` width="${tw}"`)
        .replace(/\sheight="[^"]*"/, ` height="${th}"`)
        // the page colour is filled by the caller; a per-tile background
        // would paint over a transparent export
        .replace(/\sstyle="background:[^"]*"/, ''));
      const img = await loadImage(svgToDataUrl(tile));
      if (typeof img.decode === 'function') { try { await img.decode(); } catch { /* Safari */ } }
      ctx.drawImage(img, tx, ty, tw, th);
    }
  }
}

/** The most pixels a PNG export asks a browser for, and the longest side. */
const MAX_PIXELS = 100_000_000;
const MAX_SIDE = 32_000;

/** Largest side of one rasterised tile — well inside every GPU's texture limit. */
const TILE = 2048;

/**
 * Does the canvas hold nothing but its background? The whole image is scanned
 * at thumbnail size — sampling points would call a sparse chart (shapes on 5 %
 * of the page) blank.
 */
export function canvasIsBlank(source: HTMLCanvasElement): boolean {
  const tw = Math.max(1, Math.min(640, source.width));
  const th = Math.max(1, Math.round((tw * source.height) / source.width));
  const thumb = document.createElement('canvas');
  thumb.width = tw;
  thumb.height = th;
  const t = thumb.getContext('2d');
  if (!t) return false;
  t.drawImage(source, 0, 0, tw, th);
  const d = t.getImageData(0, 0, tw, th).data;
  for (let i = 4; i < d.length; i += 4) {
    if (d[i] !== d[0] || d[i + 1] !== d[1] || d[i + 2] !== d[2] || d[i + 3] !== d[3]) return false;
  }
  return true;
}

export async function docToPng(doc: Doc, scale?: number, opts: PngOptions = {}): Promise<Blob> {
  if (typeof document === 'undefined') throw new Error('docToPng() needs a browser');
  await ensureChartsReady(doc);
  const resolved = resolveExportOptions(doc, opts);
  // the faces travel inside the SVG: an <img> never loads anything else
  const svg = docToSvg(doc, { ...opts, embedFonts: opts.embedFonts ?? true, animateFlow: false });
  const box = pageBox(doc, opts);
  // Past ~100 MP, or 32 000 px a side, browsers refuse the canvas or its
  // encoding; a 3× export of a 7 750 px chart is 141 MP. Scale down to fit
  // rather than fail — the SVG export is there for full resolution.
  const asked = Math.max(0.1, opts.scale ?? scale ?? resolved.scale ?? 3);
  const k = Math.min(asked, Math.sqrt(MAX_PIXELS / Math.max(1, box.w * box.h)), MAX_SIDE / Math.max(box.w, box.h));
  const w = Math.max(1, Math.round(box.w * k));
  const h = Math.max(1, Math.round(box.h * k));

  await fontsReady();

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas unavailable');
  const bg = opts.background ?? (resolved.transparent ? 'none' : doc.theme?.canvasBg);
  if (bg && bg !== 'none') { ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h); }

  await drawSvgTiled(ctx, svg, w, h, box);

  // A blank file is worse than an error: the user saves it and finds out later.
  if (Object.keys(doc.nodes ?? {}).length && canvasIsBlank(canvas)) {
    throw new Error(`the browser could not draw a ${w}×${h} image — try a smaller export scale`);
  }

  const rawBlob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('canvas.toBlob() returned null'))),
      'image/png',
      opts.quality,
    );
  });
  if (opts.embedDiagram === false) return rawBlob;
  try {
    const withMeta = embedDocInPngBytes(new Uint8Array(await rawBlob.arrayBuffer()), doc);
    return new Blob([withMeta.buffer as ArrayBuffer], { type: 'image/png' });
  } catch {
    return rawBlob;
  }
}

/** Same rasterisation, returned as a data URL (handy for previews). */
export async function docToPngDataUrl(doc: Doc, scale?: number, opts: PngOptions = {}): Promise<string> {
  const blob = await docToPng(doc, scale, opts);
  return await new Promise<string>((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result));
    fr.onerror = () => reject(new Error('could not read the PNG blob'));
    fr.readAsDataURL(blob);
  });
}

export default docToPng;
