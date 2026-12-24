/**
 * Image -> diagram for the CLI (`plota import-image`), on the same pipeline
 * as the browser (`visionPipeline.ts`).
 *
 * Node's side of the pipeline: `sharp` decodes and resamples, the ONNX models
 * run in `onnxruntime-node`, and tesseract.js reads text with the core it
 * ships with. The models and the English text data come from
 * `VISION_MODEL_BASE` (see `visionAssets.ts`) the first time, are checked
 * against their digests, and are kept in a cache directory:
 *
 *   PLOTA_VISION_CACHE, else $XDG_CACHE_HOME/plota/vision, else ~/.cache/plota/vision
 *
 * `PLOTA_VISION_MODEL_BASE` may also be a local directory with the same layout,
 * for machines that never reach the network.
 *
 * A second engine, `engine: 'python'`, runs an external Python script instead
 * (a research harness, not part of the product). It is never chosen by
 * default and takes its paths only from the environment or options:
 * `PLOTA_VISION_PYTHON` (interpreter, default `python3`) and
 * `PLOTA_VISION_SCRIPT` (required).
 */

import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import type { Doc } from '../engine/types.ts';
import { extractEmbeddedDocFromImageBytes } from './embeddedPayload.ts';
import type { ImportOutcome } from './importedDiagram.ts';
import { importedToDoc } from './importedDiagram.ts';
import { specToImportedDiagram } from './importVision.ts';
import { privateTmpDir } from '../cli/safePath.ts';
import type { RawVisionSpec, VisionImportOptions } from './importVision.ts';
import {
  DEFAULT_VISION_PRECISION, TESSERACT_ASSETS, VISION_MODELS, detectorAsset, mb, verifyAsset, visionAssetUrl, visionModelBase,
  type VisionAsset, type VisionModelPrecision, type VisionProgress,
} from './visionAssets.ts';
import {
  VISION_OCR_PSM, flattenTesseractBlocks, runVisionPipeline, visionUpscale,
  type OcrLine, type VisionImage, type VisionPlatform, type VisionSession,
} from './visionPipeline.ts';

export * from './importVision.ts';

export interface NodeVisionOptions extends VisionImportOptions {
  /** detector (default D-FINE-S int8; see VISION_PRECISIONS) */
  precision?: VisionModelPrecision;
  /** 'js' (default): the shared pipeline. 'python': an external script, opt-in. */
  engine?: 'js' | 'python';
  onProgress?: (p: VisionProgress) => void;
  /** Python engine only: give up after this long (default 180 s). */
  timeoutMs?: number;
}

// ───────────────────────────────────────────────── local cache

/** Where downloaded vision files are kept. */
export function visionCacheDir(): string {
  if (process.env.PLOTA_VISION_CACHE) return resolve(process.env.PLOTA_VISION_CACHE);
  const xdg = process.env.XDG_CACHE_HOME;
  return join(xdg && isAbsolute(xdg) ? xdg : join(homedir(), '.cache'), 'plota', 'vision');
}

const isUrl = (s: string): boolean => /^https?:\/\//i.test(s);

/** The bytes of `asset`: from the cache directory, a local base directory, or downloaded once. */
export async function loadVisionAssetNode(
  asset: VisionAsset,
  onBytes: (loaded: number) => void = () => undefined,
): Promise<Uint8Array> {
  const cached = join(visionCacheDir(), asset.key);
  if (existsSync(cached) && statSync(cached).size === asset.bytes) {
    // re-checked every time: a cached file is only as good as its digest
    const hit = new Uint8Array(readFileSync(cached));
    if (await verifyAsset(asset, hit).then(() => true, () => false)) {
      onBytes(asset.bytes);
      return hit;
    }
  }
  const base = visionModelBase();
  let bytes: Uint8Array;
  if (isUrl(base)) {
    let res: Response;
    try {
      res = await fetch(visionAssetUrl(asset, base));
    } catch (e) {
      throw new Error(`could not download the ${asset.label.toLowerCase()} (${mb(asset.bytes)}) from ${base}: ${(e as Error).message}. `
        + 'Set PLOTA_VISION_MODEL_BASE to a mirror or a local directory to work offline.');
    }
    if (!res.ok) throw new Error(`could not download ${visionAssetUrl(asset, base)}: HTTP ${res.status}`);
    bytes = new Uint8Array(await res.arrayBuffer());
  } else {
    const local = join(base.replace(/^file:\/\//, ''), asset.key);
    if (!existsSync(local)) throw new Error(`vision file not found: ${local} (PLOTA_VISION_MODEL_BASE=${base})`);
    bytes = new Uint8Array(readFileSync(local));
  }
  onBytes(asset.bytes);
  await verifyAsset(asset, bytes);
  try {
    mkdirSync(dirname(cached), { recursive: true });
    const tmp = `${cached}.${process.pid}.part`;
    writeFileSync(tmp, bytes);
    renameSync(tmp, cached);
  } catch { /* a read-only home still imports; it downloads again next time */ }
  return bytes;
}

/** Directory holding `asset` under its own file name (written there if the cache write failed earlier). */
async function ensureCachedDir(asset: VisionAsset, bytes: Uint8Array): Promise<string> {
  let file = join(visionCacheDir(), asset.key);
  if (!existsSync(file) || statSync(file).size !== asset.bytes) {
    file = join(privateTmpDir('plota-vision'), asset.key);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, bytes);
  }
  return dirname(file);
}

// ───────────────────────────────────────────────── runtimes (loaded on demand)

type Sharp = typeof import('sharp').default;
type OrtNode = typeof import('onnxruntime-node');

async function need<T>(name: string, load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (e) {
    throw new Error(`image import needs the optional "${name}" package (npm install ${name}): ${(e as Error).message}`);
  }
}

const loadSharp = (): Promise<Sharp> => need('sharp', async () => ((await import('sharp')) as unknown as { default: Sharp }).default);
const loadOrt = (): Promise<OrtNode> => need('onnxruntime-node', () => import('onnxruntime-node'));

/** Decode a picture, flatten it on white and upscale it the way the browser does. */
async function decodeImage(sharp: Sharp, input: string | Uint8Array): Promise<VisionImage> {
  const meta = await sharp(input).metadata();
  if (!meta.width || !meta.height) throw new Error('not a readable image');
  const up = visionUpscale(meta.width, meta.height);
  const w = meta.width * up;
  const h = meta.height * up;
  const { data } = await sharp(input)
    .flatten({ background: '#ffffff' })
    .resize(w, h, { fit: 'fill', kernel: 'lanczos3' })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { w, h, rgba: new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength) };
}

function nodePlatform(
  sharp: Sharp,
  ort: OrtNode,
  files: Map<VisionAsset, Uint8Array>,
  workers: Array<{ terminate(): Promise<unknown> }>,
): VisionPlatform {
  const sessions = new Map<VisionAsset, Promise<VisionSession>>();
  const session = (asset: VisionAsset): Promise<VisionSession> => {
    let p = sessions.get(asset);
    if (!p) {
      p = ort.InferenceSession.create(files.get(asset)!).then((sess): VisionSession => ({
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
      sessions.set(asset, p);
    }
    return p;
  };
  let ocr: Promise<import('tesseract.js').Worker> | null = null;

  return {
    async draw(img, [sx, sy, sw, sh], [dx, dy, dw, dh], outW, outH, quality) {
      const out = new Uint8ClampedArray(outW * outH * 4).fill(255);
      // clip the source to the picture, and the destination with it (what drawImage does)
      const x0 = Math.max(0, sx), y0 = Math.max(0, sy);
      const x1 = Math.min(img.w, sx + sw), y1 = Math.min(img.h, sy + sh);
      if (x1 <= x0 || y1 <= y0 || sw <= 0 || sh <= 0) return out;
      const kx = dw / sw, ky = dh / sh;
      const tx = Math.round(dx + (x0 - sx) * kx), ty = Math.round(dy + (y0 - sy) * ky);
      const tw = Math.max(1, Math.round((x1 - x0) * kx)), th = Math.max(1, Math.round((y1 - y0) * ky));
      const region = await sharp(img.rgba, { raw: { width: img.w, height: img.h, channels: 4 } })
        .extract({ left: Math.floor(x0), top: Math.floor(y0), width: Math.max(1, Math.round(x1 - x0)), height: Math.max(1, Math.round(y1 - y0)) })
        .resize(tw, th, { fit: 'fill', kernel: quality === 'high' ? 'lanczos3' : 'linear' })
        .raw()
        .toBuffer();
      for (let y = 0; y < th; y++) {
        const oy = ty + y;
        if (oy < 0 || oy >= outH) continue;
        for (let x = 0; x < tw; x++) {
          const ox = tx + x;
          if (ox < 0 || ox >= outW) continue;
          const s = (y * tw + x) * 4, d = (oy * outW + ox) * 4;
          out[d] = region[s]; out[d + 1] = region[s + 1]; out[d + 2] = region[s + 2]; out[d + 3] = 255;
        }
      }
      return out;
    },
    detector: (precision) => session(detectorAsset(precision)),
    iconClassifier: () => session(VISION_MODELS.icons),
    async ocrLines(img, scale, crop): Promise<OcrLine[]> {
      if (!ocr) {
        ocr = need('tesseract.js', async () => {
          const { createWorker, OEM } = await import('tesseract.js');
          // the Node worker loads its core from node_modules and the language
          // data from the verified copy in the cache directory (it does not
          // accept the bytes directly: they arrive stringified as a path)
          const langPath = await ensureCachedDir(TESSERACT_ASSETS.eng, files.get(TESSERACT_ASSETS.eng)!);
          const w = await createWorker('eng', OEM.LSTM_ONLY, { langPath, gzip: true, cacheMethod: 'none' });
          // a diagram is scattered labels, not a page of prose (see VISION_OCR_PSM)
          await w.setParameters({ tessedit_pageseg_mode: VISION_OCR_PSM as never });
          workers.push(w);
          return w;
        });
      }
      const [sx, sy, sw, sh] = crop ?? [0, 0, img.w, img.h];
      const left = Math.max(0, Math.floor(sx));
      const top = Math.max(0, Math.floor(sy));
      const width = Math.max(1, Math.min(img.w - left, Math.ceil(sw)));
      const height = Math.max(1, Math.min(img.h - top, Math.ceil(sh)));
      let pipeline = sharp(img.rgba, { raw: { width: img.w, height: img.h, channels: 4 } });
      if (crop) pipeline = pipeline.extract({ left, top, width, height });
      const png = await pipeline
        .resize(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)), { fit: 'fill', kernel: 'lanczos3' })
        .png()
        .toBuffer();
      const res = await (await ocr).recognize(png, {}, { blocks: true });
      return flattenTesseractBlocks(res.data.blocks as Parameters<typeof flattenTesseractBlocks>[0]);
    },
  };
}

/** Run the shared pipeline on an image file (or its bytes). */
export async function importImageToDocJs(input: string | Uint8Array, options: NodeVisionOptions = {}): Promise<Doc> {
  const precision = options.precision ?? DEFAULT_VISION_PRECISION;
  const onProgress = options.onProgress ?? (() => undefined);
  if (typeof input === 'string' && !existsSync(input)) throw new Error(`Diagram image not found: ${input}`);
  try {
    const rawBytes = typeof input === 'string' ? readFileSync(input) : input;
    const embedded = await extractEmbeddedDocFromImageBytes(rawBytes);
    if (embedded) {
      onProgress({ phase: 'detect', label: 'Restored embedded diagram metadata' });
      return embedded;
    }
  } catch { /* fall through to vision pipeline */ }
  const [sharp, ort] = await Promise.all([loadSharp(), loadOrt()]);
  const img = await decodeImage(sharp, input);

  const assets = [detectorAsset(precision), VISION_MODELS.icons, TESSERACT_ASSETS.eng];
  const total = assets.reduce((s, a) => s + a.bytes, 0);
  const cachedAll = assets.every((a) => {
    const f = join(visionCacheDir(), a.key);
    return existsSync(f) && statSync(f).size === a.bytes;
  });
  const got = new Map<VisionAsset, number>();
  const files = new Map<VisionAsset, Uint8Array>();
  await Promise.all(assets.map(async (a) => {
    files.set(a, await loadVisionAssetNode(a, (n) => {
      if (cachedAll) return;
      got.set(a, n);
      let loaded = 0;
      for (const v of got.values()) loaded += v;
      onProgress({ phase: 'download', label: `vision models ${mb(loaded)} of ${mb(total)}`, loaded, total });
    }));
  }));

  const workers: Array<{ terminate(): Promise<unknown> }> = [];
  try {
    return await runVisionPipeline(img, nodePlatform(sharp, ort, files, workers), { precision, onProgress });
  } finally {
    // a live tesseract worker would keep the CLI process from exiting
    await Promise.all(workers.map((w) => w.terminate().catch(() => undefined)));
  }
}

// ───────────────────────────────────────────────── opt-in Python engine

/** Run the external Python extractor named by `PLOTA_VISION_SCRIPT`. Asynchronous, with a timeout. */
export function extractVisionSpecPython(imagePath: string, options: NodeVisionOptions = {}): Promise<RawVisionSpec> {
  const pythonBin = options.pythonPath || process.env.PLOTA_VISION_PYTHON || 'python3';
  const script = process.env.PLOTA_VISION_SCRIPT;
  if (!script) {
    return Promise.reject(new Error('the python engine needs PLOTA_VISION_SCRIPT (path to the extractor script); PLOTA_VISION_PYTHON picks the interpreter'));
  }
  if (!existsSync(imagePath)) return Promise.reject(new Error(`Diagram image not found: ${imagePath}`));
  const args = [resolve(script), resolve(imagePath)];
  if (options.modelPath) args.push('--model', resolve(options.modelPath));
  return new Promise((ok, fail) => {
    execFile(pythonBin, args, {
      encoding: 'utf-8',
      maxBuffer: 50 * 1024 * 1024,
      timeout: options.timeoutMs ?? 180_000,
      env: { ...process.env, PYTHONUNBUFFERED: '1' },
    }, (err, stdout, stderr) => {
      if (err) {
        fail(new Error(`python vision engine failed: ${err.message}${stderr ? `\n${String(stderr).slice(-2000)}` : ''}`));
        return;
      }
      const jsonMatch = String(stdout).match(/\{[\s\S]*\}/);
      if (!jsonMatch) {
        fail(new Error('python vision engine produced no JSON'));
        return;
      }
      try {
        ok(JSON.parse(jsonMatch[0]) as RawVisionSpec);
      } catch (e) {
        fail(new Error(`python vision engine produced invalid JSON: ${(e as Error).message}`));
      }
    });
  });
}

// ───────────────────────────────────────────────── entry points

/** Parse an image into an ImportedDiagram outcome. */
export async function importDiagramFromImage(imagePath: string, options: NodeVisionOptions = {}): Promise<ImportOutcome> {
  try {
    if (options.engine === 'python') {
      return { ok: true, diagram: specToImportedDiagram(await extractVisionSpecPython(imagePath, options)) };
    }
    const doc = await importImageToDocJs(imagePath, options);
    return {
      ok: true,
      diagram: {
        title: doc.title,
        width: doc.width,
        height: doc.height,
        nodes: doc.nodes,
        edges: doc.edges,
        order: doc.order,
        assets: doc.meta?.assets as never,
        warnings: [],
      },
    };
  } catch (err: unknown) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Parse an image directly into a standalone Plota Doc. */
export async function importImageToDoc(imagePath: string, options: NodeVisionOptions = {}): Promise<Doc> {
  if (options.engine === 'python') {
    return importedToDoc(specToImportedDiagram(await extractVisionSpecPython(imagePath, options)));
  }
  return importImageToDocJs(imagePath, options);
}
