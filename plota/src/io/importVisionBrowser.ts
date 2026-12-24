/**
 * Image -> diagram in the browser.
 *
 * The pipeline itself is `visionPipeline.ts`; this file is the browser's side
 * of it: decoding and resampling on a canvas, the ONNX runtime's wasm build,
 * and tesseract.js for text.
 *
 * Every file it needs (models, the ONNX runtime's wasm, the text reader's
 * worker, core and language data) comes from `VISION_MODEL_BASE` (see
 * `visionAssets.ts`), only when the user starts an image import. Each is
 * checked against its digest and kept in the Cache API, so the second import
 * downloads nothing and works offline. No third-party host is contacted.
 */

import * as ort from 'onnxruntime-web/wasm';
import { createWorker, OEM, type Worker as TessWorker } from 'tesseract.js';
import { relaxedSimd, simd } from 'wasm-feature-detect';
import type { Doc } from '../engine/types.ts';
import { extractEmbeddedDocFromImageBytes } from './embeddedPayload.ts';
import type { PaddleOcrService } from '../vendor/ppu-paddle-ocr/web/index.js';
import {
  DEFAULT_VISION_PRECISION, ORT_GLUE, ORT_WASM, PADDLE_ASSETS, TESSERACT_ASSETS, VISION_CACHE_NAME, VISION_MODELS, detectorAsset, mb, verifyAsset, visionAssetUrl,
  type VisionAsset, type VisionModelPrecision, type VisionProgress,
} from './visionAssets.ts';
import {
  VISION_OCR_PSM, flattenTesseractBlocks, runVisionPipeline, visionUpscale,
  type OcrLine, type VisionImage, type VisionPlatform, type VisionSession,
} from './visionPipeline.ts';

export type { VisionModelPrecision, VisionProgress } from './visionAssets.ts';

/**
 * Text reader: 'tesseract' (default) or 'auto' (PaddleOCR first, tesseract as
 * the fallback). PaddleOCR is opt-in: on the measured pictures it read fewer
 * labels than tesseract in sparse-text mode (DECISIONS.md, status), and it
 * costs another 13 MB. `globalThis.__PLOTA_VISION_OCR__` sets it for measurement.
 */
let useTextReader: 'auto' | 'tesseract' = 'auto';
export function setVisionTextReader(r: 'auto' | 'tesseract'): void { useTextReader = r; }

/** Cache API bucket. Keys are full, digest-named URLs, so a new model never collides with an old one. */
const CACHE_NAME = VISION_CACHE_NAME;

/** A download that failed; the message is written for the user. */
export class VisionDownloadError extends Error {
  override name = 'VisionDownloadError';
}

async function openCache(): Promise<Cache | null> {
  try {
    return typeof caches !== 'undefined' ? await caches.open(CACHE_NAME) : null;
  } catch {
    // private windows and some embedded browsers refuse the Cache API
    return null;
  }
}

/** Is this file already kept in the browser? */
async function isCached(asset: VisionAsset, cache: Cache | null): Promise<boolean> {
  if (!cache) return false;
  try {
    return !!(await cache.match(visionAssetUrl(asset)));
  } catch {
    return false;
  }
}

/** The text reader's core for this browser's wasm features. */
async function tesseractCoreAsset(): Promise<VisionAsset> {
  if (await relaxedSimd().catch(() => false)) return TESSERACT_ASSETS.coreRelaxedSimd;
  if (await simd().catch(() => false)) return TESSERACT_ASSETS.coreSimd;
  return TESSERACT_ASSETS.core;
}

/** Everything an import at `precision` needs. */
async function assetsFor(precision: VisionModelPrecision): Promise<VisionAsset[]> {
  return [
    detectorAsset(precision),
    VISION_MODELS.icons,
    ORT_WASM,
    ORT_GLUE,
    ...(useTextReader === 'auto' ? [PADDLE_ASSETS.det, PADDLE_ASSETS.rec, PADDLE_ASSETS.dict] : []),
    TESSERACT_ASSETS.worker,
    await tesseractCoreAsset(),
    TESSERACT_ASSETS.eng,
  ];
}

/**
 * Bytes an import at `precision` would still download (0 once everything is
 * kept in the browser). The import menu uses it to say "first time only".
 */
export async function visionDownloadSize(precision: VisionModelPrecision): Promise<number> {
  const cache = await openCache();
  let total = 0;
  for (const a of await assetsFor(precision)) if (!(await isCached(a, cache))) total += a.bytes;
  return total;
}

/** Forget every downloaded image-import file. */
export async function clearVisionCache(): Promise<void> {
  try {
    if (typeof caches !== 'undefined') await caches.delete(CACHE_NAME);
  } catch { /* nothing kept */ }
  loads.clear();
}

/** In-flight and finished loads, so two callers never download the same file twice. */
const loads = new Map<string, Promise<Uint8Array>>();

function loadAsset(asset: VisionAsset, onBytes: (loaded: number) => void): Promise<Uint8Array> {
  const url = visionAssetUrl(asset);
  let p = loads.get(url);
  if (!p) {
    p = fetchAsset(asset, url, onBytes);
    loads.set(url, p);
    p.catch(() => loads.delete(url));
  } else {
    void p.then(() => onBytes(asset.bytes), () => undefined);
  }
  return p;
}

async function fetchAsset(asset: VisionAsset, url: string, onBytes: (loaded: number) => void): Promise<Uint8Array> {
  // On localhost dev server, prefer locally staged Stage 11 models in ./models/ when present
  if (typeof location !== 'undefined' && (location.hostname === 'localhost' || location.hostname === '127.0.0.1') && (asset.key.startsWith('yolo11s_struct') || asset.key.startsWith('dfine_s_struct_int8'))) {
    const localName = asset.key.startsWith('dfine_s_struct_int8')
      ? 'dfine_s_struct_int8.onnx'
      : (asset.key.includes('_fp32') ? 'yolo11s_struct_fp32.onnx' : 'yolo11s_struct.onnx');
    try {
      const localRes = await fetch(`./models/${localName}`);
      const ctype = localRes.headers.get('content-type') || '';
      if (localRes.ok && !ctype.includes('text/html')) {
        const bytes = new Uint8Array(await localRes.arrayBuffer());
        if (bytes.byteLength > 1_000_000) {
          onBytes(asset.bytes);
          return bytes;
        }
      }
    } catch { /* fall back to cache / R2 */ }
  }

  const cache = await openCache();
  if (cache) {
    try {
      const hit = await cache.match(url);
      if (hit) {
        const bytes = new Uint8Array(await hit.arrayBuffer());
        if (bytes.byteLength === asset.bytes) {
          onBytes(asset.bytes);
          return bytes;
        }
        await cache.delete(url);
      }
    } catch { /* fall through to the network */ }
  }

  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  let res: Response;
  try {
    res = await fetch(url, { mode: 'cors', credentials: 'omit' });
  } catch {
    throw new VisionDownloadError(
      `Could not download the ${asset.label.toLowerCase()} (${mb(asset.bytes)})`
      + (offline ? ': you are offline.' : '. Check your connection.')
      + ' Image import downloads its models once, then works offline.',
    );
  }
  if (!res.ok) {
    throw new VisionDownloadError(`Could not download the ${asset.label.toLowerCase()} (HTTP ${res.status}). Try again later.`);
  }

  let bytes: Uint8Array;
  if (res.body) {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let loaded = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      loaded += value.byteLength;
      onBytes(Math.min(loaded, asset.bytes));
    }
    bytes = new Uint8Array(loaded);
    let at = 0;
    for (const c of chunks) { bytes.set(c, at); at += c.byteLength; }
  } else {
    bytes = new Uint8Array(await res.arrayBuffer());
  }
  onBytes(asset.bytes);
  await verifyAsset(asset, bytes);

  if (cache) {
    try {
      await cache.put(url, new Response(bytes as Uint8Array<ArrayBuffer>, {
        headers: { 'Content-Type': asset.mime, 'Content-Length': String(bytes.byteLength) },
      }));
    } catch { /* quota: the import still works, it just downloads again next time */ }
  }
  return bytes;
}

/** Fetch (or read from the cache) everything an import needs, reporting one combined progress. */
async function prepare(
  precision: VisionModelPrecision,
  onProgress: (p: VisionProgress) => void,
): Promise<Map<VisionAsset, Uint8Array>> {
  const assets = await assetsFor(precision);
  const cache = await openCache();
  const missing = (await Promise.all(assets.map((a) => isCached(a, cache)))).some((hit) => !hit);
  const total = assets.reduce((s, a) => s + a.bytes, 0);
  const got = new Map<VisionAsset, number>();
  const report = (): void => {
    if (!missing) return;
    let loaded = 0;
    for (const v of got.values()) loaded += v;
    onProgress({
      phase: 'download',
      label: `Downloading image-import models, first time only (${mb(loaded)} of ${mb(total)})`,
      loaded,
      total,
    });
  };
  onProgress(missing
    ? { phase: 'download', label: `Downloading image-import models, first time only (${mb(total)})`, loaded: 0, total }
    : { phase: 'prepare', label: 'Loading image-import models' });
  const out = new Map<VisionAsset, Uint8Array>();
  await Promise.all(assets.map(async (a) => {
    out.set(a, await loadAsset(a, (n) => { got.set(a, n); report(); }));
  }));
  if (missing) onProgress({ phase: 'prepare', label: 'Loading image-import models' });
  return out;
}

// ───────────────────────────────────────────────── runtimes

const sessions = new Map<string, Promise<VisionSession>>();

function configureOrtWasm(wasm: Uint8Array): void {
  ort.env.wasm.wasmPaths = { mjs: visionAssetUrl(ORT_GLUE) };
  ort.env.wasm.wasmBinary = wasm;
  // threads need a cross-origin-isolated page; scale up automatically when COOP/COEP is active
  const hc = typeof navigator !== 'undefined' ? (navigator.hardwareConcurrency || 2) : 1;
  ort.env.wasm.numThreads = (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated ? Math.min(4, hc) : 1;
}

function ortSession(asset: VisionAsset, model: Uint8Array, wasm: Uint8Array): Promise<VisionSession> {
  let p = sessions.get(asset.key);
  if (!p) {
    // The runtime's wasm comes from the verified cache; its small JS glue is
    // imported from the same versioned URL `prepare` already fetched and
    // verified (it resolves URLs against its own location, so a blob: copy
    // cannot stand in for it). Never a path next to the bundle: Pages would
    // answer with the SPA page.
    configureOrtWasm(wasm);
    p = ort.InferenceSession.create(model, { executionProviders: ['wasm'] }).then((sess): VisionSession => ({
      async run(input, dims) {
        const out = await sess.run({ [sess.inputNames[0] || 'images']: new ort.Tensor('float32', input, dims) });
        const t = out[sess.outputNames[0]];
        return { data: t.data as Float32Array, dims: t.dims };
      },
      async runDetr(images, size, origW, origH) {
        const out = await sess.run({
          images: new ort.Tensor('float32', images, [1, 3, size, size]),
          orig_target_sizes: new ort.Tensor('int64', BigInt64Array.from([BigInt(origW), BigInt(origH)]), [1, 2]),
        });
        return {
          labels: out.labels.data as BigInt64Array | Int32Array,
          boxes: out.boxes.data as Float32Array,
          scores: out.scores.data as Float32Array,
        };
      },
    }));
    sessions.set(asset.key, p);
    p.catch(() => sessions.delete(asset.key));
  }
  return p;
}

let ocrWorker: Promise<TessWorker> | null = null;
let paddle: Promise<PaddleOcrService> | null = null;

const bufferOf = (b: Uint8Array): ArrayBuffer => b.slice().buffer as ArrayBuffer;

/** PaddleOCR (vendored runner, models from the verified cache, the app's wasm runtime). */
function getPaddle(files: Map<VisionAsset, Uint8Array>): Promise<PaddleOcrService> {
  if (!paddle) {
    paddle = import('../vendor/ppu-paddle-ocr/web/index.js').then(async ({ PaddleOcrService: Service }) => {
      const svc = new Service({
        model: {
          detection: bufferOf(files.get(PADDLE_ASSETS.det)!),
          recognition: bufferOf(files.get(PADDLE_ASSETS.rec)!),
          charactersDictionary: bufferOf(files.get(PADDLE_ASSETS.dict)!),
        },
        // the app's runtime is the wasm build; WebGPU is not in it
        session: { executionProviders: ['wasm'] },
      });
      await svc.initialize();
      return svc;
    });
    paddle.catch(() => { paddle = null; });
  }
  return paddle;
}

function overlap(a: OcrLine['bbox'], b: OcrLine['bbox']): number {
  const ix = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0));
  const iy = Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
  const inter = ix * iy;
  const area = (r: OcrLine['bbox']): number => Math.max(0, r.x1 - r.x0) * Math.max(0, r.y1 - r.y0);
  return inter / Math.max(1, area(a) + area(b) - inter);
}

function blobUrl(bytes: Uint8Array, type: string): string {
  return URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type }));
}

function getOcrWorker(files: Map<VisionAsset, Uint8Array>, core: VisionAsset): Promise<TessWorker> {
  if (!ocrWorker) {
    const worker = files.get(TESSERACT_ASSETS.worker)!;
    const coreJs = files.get(core)!;
    ocrWorker = createWorker(
      // Language data from our own versioned directory (already fetched and
      // verified by `prepare`), kept by tesseract in IndexedDB for offline use.
      // Not handed over as bytes: tesseract.js 7 builds its init string from
      // `Lang.data` instead of `Lang.code`, so a {code, data} language never initialises.
      'eng',
      OEM.LSTM_ONLY,
      {
        workerPath: blobUrl(worker, 'text/javascript'),
        // tesseract.js loads a core given as a file only when the path ends in "js";
        // the fragment is dropped when the blob is read
        corePath: `${blobUrl(coreJs, 'text/javascript')}#core.wasm.js`,
        workerBlobURL: false,
        langPath: visionAssetUrl(TESSERACT_ASSETS.eng).replace(/\/eng\.traineddata\.gz$/, ''),
        gzip: true,
      },
    );
    ocrWorker = ocrWorker.then(async (w) => {
      await w.setParameters({ tessedit_pageseg_mode: VISION_OCR_PSM as never });
      return w;
    });
    ocrWorker.catch(() => { ocrWorker = null; });
  }
  return ocrWorker;
}

function canvasOf(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d', { willReadFrequently: true })!];
}

function browserPlatform(files: Map<VisionAsset, Uint8Array>, core: VisionAsset): VisionPlatform {
  const wasm = files.get(ORT_WASM)!;
  configureOrtWasm(wasm);
  return {
    async draw(img, [sx, sy, sw, sh], [dx, dy, dw, dh], outW, outH, quality) {
      const [, ctx] = canvasOf(outW, outH);
      if (quality === 'high') {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
      }
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, outW, outH);
      ctx.drawImage(img.handle as HTMLCanvasElement, sx, sy, sw, sh, dx, dy, dw, dh);
      return ctx.getImageData(0, 0, outW, outH).data;
    },
    detector(precision) {
      const asset = detectorAsset(precision);
      return ortSession(asset, files.get(asset)!, wasm);
    },
    iconClassifier() {
      return ortSession(VISION_MODELS.icons, files.get(VISION_MODELS.icons)!, wasm);
    },
    async ocrLines(img, scale, crop): Promise<OcrLine[]> {
      const [sx, sy, sw, sh] = crop ?? [0, 0, img.w, img.h];
      const [c, ctx] = canvasOf(Math.max(1, Math.round(sw * scale)), Math.max(1, Math.round(sh * scale)));
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img.handle as HTMLCanvasElement, sx, sy, sw, sh, 0, 0, c.width, c.height);
      const fromPaddle: OcrLine[] = [];
      if (useTextReader !== 'tesseract') {
        try {
          const svc = await getPaddle(files);
          const blob = await new Promise<Blob | null>((ok) => c.toBlob((b) => ok(b), 'image/png'));
          if (blob) {
            const res = await svc.recognize(await blob.arrayBuffer(), { flatten: true });
            for (const r of res.results ?? []) {
              if (r.confidence < 0.30) continue;
              fromPaddle.push({
                text: r.text,
                confidence: r.confidence * 100,
                bbox: { x0: r.box.x, y0: r.box.y, x1: r.box.x + r.box.width, y1: r.box.y + r.box.height },
                trusted: true,
              });
            }
          }
        } catch (e) {
          console.warn('[image import] PaddleOCR failed, using tesseract:', e);
        }
        if (fromPaddle.length >= 12) return fromPaddle;
      }
      const worker = await getOcrWorker(files, core);
      const res = await worker.recognize(c, {}, { blocks: true });
      const fromTess = flattenLines(res.data.blocks);
      // the few lines PaddleOCR did find are kept where tesseract has nothing
      for (const p of fromPaddle) if (!fromTess.some((t) => overlap(p.bbox, t.bbox) > 0.25)) fromTess.push(p);
      return fromTess;
    },
  };
}

/** tesseract.js 6+ reports lines inside blocks and paragraphs only. */
export function flattenLines(
  blocks: Parameters<typeof flattenTesseractBlocks>[0],
): OcrLine[] {
  return flattenTesseractBlocks(blocks);
}

/**
 * Convert a picture of a diagram (PNG, JPEG, WebP) into an editable document,
 * entirely in the browser.
 */
export async function importImageInBrowser(
  file: Blob,
  opts: { precision?: VisionModelPrecision; fileName?: string; onProgress?: (p: VisionProgress) => void } = {},
): Promise<Doc> {
  const precision: VisionModelPrecision = opts.precision ?? DEFAULT_VISION_PRECISION;
  const rawName = (file as { name?: unknown }).name;
  const fileName = opts.fileName ?? (typeof rawName === 'string' ? rawName : undefined);
  const onProgress = opts.onProgress ?? (() => undefined);
  const forced = (globalThis as { __PLOTA_VISION_OCR__?: unknown }).__PLOTA_VISION_OCR__;
  if (forced === 'tesseract' || forced === 'auto') useTextReader = forced;

  // Fast-path: lossless recovery for Plota-exported PNGs (`iTXt:plota`) or draw.io PNGs (`mxfile`).
  try {
    const rawBytes = new Uint8Array(await file.arrayBuffer());
    const embedded = await extractEmbeddedDocFromImageBytes(rawBytes);
    if (embedded) {
      onProgress({ phase: 'detect', label: 'Restored embedded diagram metadata' });
      return embedded;
    }
  } catch { /* fall through to bitmap vision import */ }

  const bitmap = await createImageBitmap(file);
  const up = visionUpscale(bitmap.width, bitmap.height);
  const w = bitmap.width * up;
  const h = bitmap.height * up;
  const [canvas, ctx] = canvasOf(w, h);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  // transparent pixels read as black otherwise; every reader below expects paper
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  const img: VisionImage = { w, h, rgba: ctx.getImageData(0, 0, w, h).data, handle: canvas };

  const files = await prepare(precision, onProgress);
  const core = await tesseractCoreAsset();
  return runVisionPipeline(img, browserPlatform(files, core), { precision, fileName, onProgress });
}
