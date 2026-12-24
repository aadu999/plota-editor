/**
 * Where image import gets its models and runtimes, in one place.
 *
 * Nothing here is bundled into the app or committed to git: the detector, the
 * icon classifier, the text-recognition runtime and the ONNX runtime's wasm
 * are versioned files on `VISION_MODEL_BASE` (default
 * https://models.plota.live/vision/). They are fetched the first time someone
 * starts an image import, checked against the digest in their name, and kept
 * in the browser (or a local cache directory for the CLI), so later imports
 * work offline. Nothing is fetched from any other host during an import.
 *
 * Override the base for development or self-hosting with, in order:
 *   - `setVisionModelBase(url)` at runtime;
 *   - `globalThis.__PLOTA_VISION_MODEL_BASE__`;
 *   - `VITE_VISION_MODEL_BASE` at build time (web app);
 *   - `PLOTA_VISION_MODEL_BASE` in the environment (CLI).
 * A base can be a URL or, for the CLI, a local directory with the same layout.
 *
 * See docs/internal/vision/DECISIONS.md for why the files live where they do.
 */

/**
 * Which structure detector: YOLO11m (`int8` default, `fp32` high precision) or
 * D-FINE (Apache-2.0; `dfine-int8` = D-FINE-S, `dfine-fp32` = D-FINE-M).
 */
export type VisionModelPrecision = 'int8' | 'fp32' | 'dfine-int8' | 'dfine-fp32';

/**
 * The default detector: D-FINE-S (Apache-2.0). On the measured pictures it joins
 * the most connectors correctly and is the fastest and smallest (DECISIONS.md, status).
 */
export const DEFAULT_VISION_PRECISION: VisionModelPrecision = 'dfine-int8';

export const VISION_PRECISIONS: readonly VisionModelPrecision[] = ['dfine-int8', 'dfine-fp32', 'int8', 'fp32'];

export const DEFAULT_VISION_MODEL_BASE = 'https://models.plota.live/vision/';

/** One fetched file. `sha256` is its full SHA-256 (hex); a download that disagrees is rejected. */
export interface VisionAsset {
  /** path under the base */
  key: string;
  /** exact size in bytes, for progress when the server does not say */
  bytes: number;
  sha256: string;
  /** what the user is told is downloading */
  label: string;
  mime: string;
}

/** Progress of an import, for the UI and the CLI. */
export interface VisionProgress {
  phase: 'download' | 'prepare' | 'detect' | 'trace' | 'build';
  label: string;
  /** bytes so far and in total, while downloading */
  loaded?: number;
  total?: number;
}

export const VISION_MODELS = {
  // Stage 11 YOLO11m (2026-11-26). Older Stage 8 models stay on R2 for cached clients.
  int8: {
    key: 'yolo11s_struct.26008d8e1d7e.onnx',
    bytes: 10_130_983,
    sha256: '26008d8e1d7e28be6e79736eebb02f6c8f2e7c2f4815e2df1590ebe277aa7ebf',
    label: 'Shape detector',
    mime: 'application/octet-stream',
  },
  fp32: {
    key: 'yolo11s_struct_fp32.84843916c457.onnx',
    bytes: 38_196_909,
    sha256: '84843916c4575e3c474a46de89aa989dfbf4e20c959aec0a8f9927c444c990ea',
    label: 'Shape detector (high precision)',
    mime: 'application/octet-stream',
  },
  'dfine-int8': {
    key: 'dfine_s_struct_int8.c6d3d02ded07.onnx',
    bytes: 16_174_314,
    sha256: 'c6d3d02ded07c931cd30a1dafb32659d357d9851c768776fe6cd1d9f3542174f',
    label: 'Shape detector (alternative)',
    mime: 'application/octet-stream',
  },
  'dfine-fp32': {
    key: 'dfine_m_struct_fp32.ffc872b23ded.onnx',
    bytes: 80_605_893,
    sha256: 'ffc872b23ded8d7608910bc06e38e8198e3e3f6806a76b66f17a686fd5e31919',
    label: 'Shape detector (alternative, high precision)',
    mime: 'application/octet-stream',
  },
  icons: {
    key: 'icon_classifier.e0d5eacd9ef9.onnx',
    bytes: 6_284_190,
    sha256: 'e0d5eacd9ef93abc2a68d21a84b5e361eaf5f3048b7a5425c3ece7e47abcc0d8',
    label: 'Icon recogniser',
    mime: 'application/octet-stream',
  },
} as const satisfies Record<string, VisionAsset>;

/** tesseract.js and tesseract.js-core versions the files below were taken from (pinned in package.json). */
export const TESSERACT_VERSION = '7.0.0';
/** onnxruntime-web version the wasm below was taken from (pinned in package.json). */
export const ORT_WEB_VERSION = '1.21.0';

export const TESSERACT_ASSETS = {
  worker: {
    key: `tesseract/${TESSERACT_VERSION}/worker.min.js`,
    bytes: 111_307,
    sha256: '576b7df7e3393e137e51849357c9adb53fe7ac1bb69bfa06cf3d61520f182c6d',
    label: 'Text reader',
    mime: 'application/javascript',
  },
  /** the LSTM-only cores, one per wasm feature level */
  coreRelaxedSimd: {
    key: `tesseract/${TESSERACT_VERSION}/core/tesseract-core-relaxedsimd-lstm.wasm.js`,
    bytes: 3_905_767,
    sha256: '861a536cf9ef8e63cb644d57bab39c388f37f7d6b6f60024b741c5f6b39a59b3',
    label: 'Text reader',
    mime: 'application/javascript',
  },
  coreSimd: {
    key: `tesseract/${TESSERACT_VERSION}/core/tesseract-core-simd-lstm.wasm.js`,
    bytes: 3_899_472,
    sha256: 'c58b46a4c796c0b8afccf77591d5b875b6896b45d402bbce8caa6f5362447b38',
    label: 'Text reader',
    mime: 'application/javascript',
  },
  core: {
    key: `tesseract/${TESSERACT_VERSION}/core/tesseract-core-lstm.wasm.js`,
    bytes: 3_896_484,
    sha256: 'eef5f8b2f8e20e150680b20adaec4a60babafee3adbe8a94583c81fee46e8680',
    label: 'Text reader',
    mime: 'application/javascript',
  },
  /** English, the `4.0.0_best_int` LSTM data tesseract.js uses by default */
  eng: {
    key: `tesseract/${TESSERACT_VERSION}/lang/4.0.0_best_int/eng.traineddata.gz`,
    bytes: 2_952_873,
    sha256: '45b4cb346724ac1774f1c36f42f182b887bcdb28ebe63e6fff90ac41f3fcff91',
    label: 'English text data',
    mime: 'application/octet-stream',
  },
} as const satisfies Record<string, VisionAsset>;

export const ORT_WASM: VisionAsset = {
  key: `ort/${ORT_WEB_VERSION}/ort-wasm-simd-threaded.wasm`,
  bytes: 12_666_427,
  sha256: '06b3f98e5aa2fffec1e3ac57a48bf1073828c6624e14d210750bc596c2e35d65',
  label: 'Model runtime',
  mime: 'application/wasm',
};

/**
 * PaddleOCR PP-OCRv5 English mobile (Apache-2.0 models), run by the vendored
 * ppu-paddle-ocr web runner (`src/vendor/ppu-paddle-ocr`, MIT). The browser's
 * first text reader; tesseract is the fallback.
 */
export const PADDLE_ASSETS = {
  det: {
    key: 'paddleocr/v5-en-mobile/PP-OCRv5_mobile_det_infer.30acfc4e21f2.ort',
    bytes: 4_896_928,
    sha256: '30acfc4e21f2a23669d01a75aaeb92190f96874613108a0f7086bed264420abc',
    label: 'Text finder',
    mime: 'application/octet-stream',
  },
  rec: {
    key: 'paddleocr/v5-en-mobile/en_PP-OCRv5_mobile_rec_infer.74ff9e508379.ort',
    bytes: 7_962_368,
    sha256: '74ff9e508379375b5149a3c7764221fa9ba7680b7e2f2e458f26b7c7993a89b0',
    label: 'Text reader',
    mime: 'application/octet-stream',
  },
  dict: {
    key: 'paddleocr/v5-en-mobile/ppocrv5_en_dict.c60d46e9e01d.txt',
    bytes: 1_417,
    sha256: 'c60d46e9e01d500ed6388fe8681051eac9cf6692e0d57238315be171927a0a1b',
    label: 'Text reader',
    mime: 'text/plain',
  },
} as const satisfies Record<string, VisionAsset>;

/** onnxruntime-web's JS glue for that wasm; 1.21's "bundle" build still imports it beside itself. */
export const ORT_GLUE: VisionAsset = {
  key: `ort/${ORT_WEB_VERSION}/ort-wasm-simd-threaded.mjs`,
  bytes: 26_583,
  sha256: 'e9ba2350c370278fc90108f1514fb9ce6a4051341ab977b5b0dca7eca9e78dfa',
  label: 'Model runtime',
  mime: 'text/javascript',
};

/** The detector for a precision. */
export function detectorAsset(precision: VisionModelPrecision): VisionAsset {
  return VISION_MODELS[precision] ?? VISION_MODELS[DEFAULT_VISION_PRECISION];
}

let baseOverride: string | null = null;

/** Point image import at another copy of the files (a dev server, a mirror, a local directory). `null` restores the default. */
export function setVisionModelBase(base: string | null): void {
  baseOverride = base && base.trim() ? base.trim() : null;
}

function withSlash(base: string): string {
  return base.endsWith('/') ? base : `${base}/`;
}

function buildTimeBase(): string | undefined {
  try {
    // replaced statically by Vite; absent under plain Node
    const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
    return env?.VITE_VISION_MODEL_BASE || undefined;
  } catch {
    return undefined;
  }
}

function processBase(): string | undefined {
  const p = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  return p?.env?.PLOTA_VISION_MODEL_BASE || undefined;
}

/** The base every vision file is fetched from, ending in `/`. */
export function visionModelBase(): string {
  const g = (globalThis as { __PLOTA_VISION_MODEL_BASE__?: unknown }).__PLOTA_VISION_MODEL_BASE__;
  const fromGlobal = typeof g === 'string' && g.trim() ? g.trim() : undefined;
  return withSlash(baseOverride ?? fromGlobal ?? buildTimeBase() ?? processBase() ?? DEFAULT_VISION_MODEL_BASE);
}

/** Absolute location of an asset under the current base. */
export function visionAssetUrl(asset: VisionAsset, base = visionModelBase()): string {
  return `${withSlash(base)}${asset.key}`;
}

/** The leading hex of the SHA-256 of `bytes`. */
export async function sha256Hex(bytes: ArrayBuffer | Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('SHA-256 is not available here (the page must be served over https or from localhost)');
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const digest = await subtle.digest('SHA-256', view as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Throw unless `bytes` is the file `asset` names. */
export async function verifyAsset(asset: VisionAsset, bytes: ArrayBuffer | Uint8Array): Promise<void> {
  const hex = await sha256Hex(bytes);
  if (hex !== asset.sha256) {
    throw new Error(`${asset.label}: the downloaded file is damaged or out of date (${asset.key}). Try the import again.`);
  }
}

/** Cache API bucket the browser keeps vision files in. Keys are digest-named URLs, so versions never collide. */
export const VISION_CACHE_NAME = 'plota-vision-v1';

/**
 * Bytes an image import would still download in this browser (0 once
 * everything is kept). Cheap: reads the cache index, loads no runtime.
 */
export async function visionDownloadEstimate(precision: VisionModelPrecision): Promise<number> {
  const all: VisionAsset[] = [
    detectorAsset(precision), VISION_MODELS.icons, ORT_WASM, ORT_GLUE,
    TESSERACT_ASSETS.worker, TESSERACT_ASSETS.eng,
  ];
  // one of the three text-reader cores, whichever this browser's wasm features pick
  const cores = [TESSERACT_ASSETS.coreRelaxedSimd, TESSERACT_ASSETS.coreSimd, TESSERACT_ASSETS.core];
  const sum = (list: VisionAsset[]): number => list.reduce((s, a) => s + a.bytes, 0);
  try {
    if (typeof caches === 'undefined') return sum(all) + TESSERACT_ASSETS.coreSimd.bytes;
    const cache = await caches.open(VISION_CACHE_NAME);
    const missing: VisionAsset[] = [];
    for (const a of all) if (!(await cache.match(visionAssetUrl(a)))) missing.push(a);
    let coreCached = false;
    for (const c of cores) if (await cache.match(visionAssetUrl(c))) coreCached = true;
    if (!coreCached) missing.push(TESSERACT_ASSETS.coreSimd);
    return sum(missing);
  } catch {
    return sum(all) + TESSERACT_ASSETS.coreSimd.bytes;
  }
}

/** Megabytes, for messages. */
export function mb(bytes: number): string {
  return `${(bytes / 1_000_000).toFixed(bytes >= 10_000_000 ? 0 : 1)} MB`;
}
