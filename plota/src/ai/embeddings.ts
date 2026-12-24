/**
 * In-browser sentence embeddings via transformers.js.
 *
 * Nothing happens at import time: the ONNX runtime and the model are only
 * fetched when `loadEmbedder()` / `embed()` is first called. Every failure
 * path is swallowed into `status().state === 'error'` so React renders never
 * see a throw — callers fall back to lexical similarity.
 */
import type { FeatureExtractionPipeline } from '@huggingface/transformers';

// ───────────────────────────────────────────────── model registry
export interface EmbedModelDef {
  /** Hugging Face repo id — the only place a model name is hard-coded. */
  id: string;
  label: string;
  /** embedding width, informational */
  dims: number;
  /** approximate download size in MB (quantised weights) */
  sizeMB: number;
  /** dtype used on wasm/cpu */
  cpuDtype: 'fp32' | 'q8' | 'q4';
  /** dtype used on webgpu */
  gpuDtype: 'fp32' | 'fp16' | 'q4';
  /** some models want an instruction prefix */
  queryPrefix?: string;
  docPrefix?: string;
  note?: string;
}

export const MODELS: EmbedModelDef[] = [
  {
    id: 'Xenova/all-MiniLM-L6-v2',
    label: 'MiniLM L6 v2 (default, tiny)',
    dims: 384,
    sizeMB: 23,
    cpuDtype: 'q8',
    gpuDtype: 'fp32',
    note: 'Fast everywhere, works on plain WASM.',
  },
  {
    id: 'onnx-community/embeddinggemma-300m-ONNX',
    label: 'EmbeddingGemma 300M',
    dims: 768,
    sizeMB: 190,
    cpuDtype: 'q4',
    gpuDtype: 'q4',
    queryPrefix: 'task: search result | query: ',
    docPrefix: 'title: none | text: ',
    note: 'Higher quality, much larger download. WebGPU strongly recommended.',
  },
  {
    id: 'Xenova/bge-small-en-v1.5',
    label: 'BGE Small EN v1.5',
    dims: 384,
    sizeMB: 34,
    cpuDtype: 'q8',
    gpuDtype: 'fp32',
    note: 'Good English retrieval quality at a small size.',
  },
];

export const DEFAULT_MODEL_ID = 'Xenova/all-MiniLM-L6-v2';
const LS_KEY = 'plota.ai.embedModel';

export function modelDef(id: string): EmbedModelDef {
  return MODELS.find((m) => m.id === id) ?? MODELS[0];
}

// ───────────────────────────────────────────────── status
export type EmbedState = 'idle' | 'loading' | 'ready' | 'error';
export type EmbedDevice = 'webgpu' | 'wasm' | 'unknown';

export interface EmbedStatus {
  state: EmbedState;
  modelId: string;
  device: EmbedDevice;
  /** 0..1 while loading */
  progress: number;
  /** file currently downloading */
  file?: string;
  error?: string;
}

export type EmbedProgress = (s: EmbedStatus) => void;

function readStoredModel(): string {
  try {
    const v = globalThis.localStorage?.getItem(LS_KEY);
    if (v && MODELS.some((m) => m.id === v)) return v;
  } catch {
    /* private mode / no storage */
  }
  return DEFAULT_MODEL_ID;
}

export function hasWebGPU(): boolean {
  try {
    return typeof navigator !== 'undefined' && 'gpu' in navigator && !!navigator.gpu;
  } catch {
    return false;
  }
}

let state: EmbedState = 'idle';
let modelId = readStoredModel();
let device: EmbedDevice = 'unknown';
let progress = 0;
let progressFile: string | undefined;
let errorMsg: string | undefined;

let extractor: FeatureExtractionPipeline | null = null;
/** concurrency guard — all callers await the same promise */
let loading: Promise<boolean> | null = null;

const listeners = new Set<EmbedProgress>();

export function status(): EmbedStatus {
  return { state, modelId, device, progress, file: progressFile, error: errorMsg };
}

export function isReady(): boolean {
  return state === 'ready' && extractor !== null;
}

/** Subscribe to loader status changes. Returns an unsubscribe function. */
export function onStatus(fn: EmbedProgress): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function emit(): void {
  const s = status();
  for (const fn of listeners) {
    try {
      fn(s);
    } catch {
      /* a bad listener must not break the loader */
    }
  }
}

// ───────────────────────────────────────────────── vector cache
interface CacheEntry {
  text: string;
  vec: Float32Array;
}
const cache = new Map<string, CacheEntry>();
const MAX_CACHE = 4000;

/** FNV-1a, stable and cheap. Collisions are resolved by storing the text. */
export function hashText(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

const keyOf = (text: string): string => modelId + ':' + hashText(text) + ':' + text.length;

function cacheGet(text: string): Float32Array | undefined {
  const e = cache.get(keyOf(text));
  return e && e.text === text ? e.vec : undefined;
}

function cacheSet(text: string, vec: Float32Array): void {
  if (cache.size > MAX_CACHE) {
    // cheap eviction: drop the oldest quarter
    let n = Math.floor(MAX_CACHE / 4);
    for (const k of cache.keys()) {
      cache.delete(k);
      if (--n <= 0) break;
    }
  }
  cache.set(keyOf(text), { text, vec });
}

/** Synchronous cache read — used by the pure suggestion functions. */
export function cachedVector(text: string): Float32Array | undefined {
  return cacheGet(normalise(text));
}

export function clearCache(): void {
  cache.clear();
}

export function cacheSize(): number {
  return cache.size;
}

const normalise = (t: string): string => t.replace(/\s+/g, ' ').trim();

// ───────────────────────────────────────────────── loading
/**
 * Load (or return the already-loaded) feature-extraction pipeline.
 * Never throws: resolves `false` when the model is unavailable.
 */
export function loadEmbedder(onProgress?: EmbedProgress): Promise<boolean> {
  if (onProgress) onProgress(status());
  if (isReady()) return Promise.resolve(true);
  if (loading) {
    if (onProgress) {
      const off = onStatus((s) => {
        onProgress(s);
        if (s.state !== 'loading') off();
      });
    }
    return loading;
  }

  const off = onProgress ? onStatus(onProgress) : null;
  loading = (async (): Promise<boolean> => {
    state = 'loading';
    progress = 0;
    errorMsg = undefined;
    progressFile = undefined;
    const preferWebGPU = hasWebGPU() && !(typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent));
    device = preferWebGPU ? 'webgpu' : 'wasm';
    emit();

    const def = modelDef(modelId);
    try {
      const tf = await import('@huggingface/transformers');
      tf.env.allowLocalModels = false;
      tf.env.useBrowserCache = true;

      const build = (dev: 'webgpu' | 'wasm'): Promise<FeatureExtractionPipeline> =>
        tf.pipeline('feature-extraction', def.id, {
          device: dev,
          dtype: dev === 'webgpu' ? def.gpuDtype : def.cpuDtype,
          progress_callback: (info: { status?: string; file?: string; progress?: number }) => {
            if (info.status === 'progress' && typeof info.progress === 'number') {
              progress = Math.max(0, Math.min(1, info.progress / 100));
              progressFile = info.file;
              emit();
            }
          },
        });

      try {
        extractor = await build(device === 'webgpu' ? 'webgpu' : 'wasm');
      } catch (gpuErr) {
        if (device !== 'webgpu') throw gpuErr;
        // WebGPU adapter can exist and still fail to compile — retry on CPU.
        device = 'wasm';
        emit();
        extractor = await build('wasm');
      }

      state = 'ready';
      progress = 1;
      progressFile = undefined;
      emit();
      return true;
    } catch (err) {
      extractor = null;
      state = 'error';
      progress = 0;
      errorMsg = err instanceof Error ? err.message : String(err);
      emit();
      return false;
    } finally {
      loading = null;
      off?.();
    }
  })();

  return loading;
}

/** Switch model. Clears the pipeline + cache; the new model loads on next use. */
export function setModel(id: string): void {
  const next = modelDef(id).id;
  if (next === modelId) return;
  modelId = next;
  try {
    globalThis.localStorage?.setItem(LS_KEY, next);
  } catch {
    /* ignore */
  }
  void disposeInternal();
  cache.clear();
  state = 'idle';
  progress = 0;
  errorMsg = undefined;
  emit();
}

export function currentModel(): EmbedModelDef {
  return modelDef(modelId);
}

async function disposeInternal(): Promise<void> {
  const ex = extractor;
  extractor = null;
  try {
    await ex?.dispose?.();
  } catch {
    /* ignore */
  }
}

/** Free GPU/WASM memory. The next `embed()` reloads. */
export async function dispose(): Promise<void> {
  await disposeInternal();
  state = 'idle';
  progress = 0;
  emit();
}

// ───────────────────────────────────────────────── embedding
const BATCH = 16;

export interface EmbedOptions {
  /** apply the model's query prefix instead of the document prefix */
  asQuery?: boolean;
  /** do not trigger a download if the model is not loaded yet */
  noLoad?: boolean;
}

/**
 * Embed texts. Returns one unit-length Float32Array per input.
 * Returns `[]` when the model is unavailable — callers must handle that
 * (see `suggest.ts`, which falls back to lexical similarity).
 */
export async function embed(texts: string[], opts: EmbedOptions = {}): Promise<Float32Array[]> {
  if (!texts.length) return [];
  const clean = texts.map(normalise);

  const out = new Array<Float32Array | undefined>(clean.length);
  const todo: number[] = [];
  clean.forEach((t, i) => {
    const hit = cacheGet(t);
    if (hit) out[i] = hit;
    else if (t.length) todo.push(i);
    else out[i] = new Float32Array(0);
  });

  if (todo.length) {
    if (!isReady()) {
      if (opts.noLoad) return [];
      const ok = await loadEmbedder();
      if (!ok) return [];
    }
    const ex = extractor;
    if (!ex) return [];

    const def = modelDef(modelId);
    const prefix = (opts.asQuery ? def.queryPrefix : def.docPrefix) ?? '';

    try {
      for (let i = 0; i < todo.length; i += BATCH) {
        const idx = todo.slice(i, i + BATCH);
        const batch = idx.map((j) => prefix + clean[j]);
        const res = await ex(batch, { pooling: 'mean', normalize: true });
        const dims = res.dims as number[];
        const width = dims[dims.length - 1] ?? 0;
        const data = res.data as unknown as ArrayLike<number>;
        idx.forEach((j, k) => {
          const vec = new Float32Array(width);
          for (let d = 0; d < width; d++) vec[d] = data[k * width + d] ?? 0;
          cacheSet(clean[j], vec);
          out[j] = vec;
        });
      }
    } catch (err) {
      state = 'error';
      errorMsg = err instanceof Error ? err.message : String(err);
      emit();
      return [];
    }
  }

  return out.map((v) => v ?? new Float32Array(0));
}

/** Convenience for one string. Returns `undefined` when unavailable. */
export async function embedOne(text: string, opts?: EmbedOptions): Promise<Float32Array | undefined> {
  const [v] = await embed([text], opts);
  return v && v.length ? v : undefined;
}

/** Cosine similarity. Safe on empty / mismatched vectors (returns 0). */
export function cosine(a: Float32Array | undefined, b: Float32Array | undefined): number {
  if (!a || !b || !a.length || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return dot / Math.sqrt(na * nb);
}
