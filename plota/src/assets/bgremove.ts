/**
 * Client-side background removal. Two independent paths:
 *
 *  1. `floodRemove` — corner flood fill. Always available, instant, no network,
 *     works in the single-file build. Ideal for logos and screenshots sitting
 *     on a flat background.
 *  2. `aiMatte` — `@imgly/background-removal` (U²-Net class model), **lazily**
 *     imported the first time the user asks for it so the model never touches
 *     the initial bundle. Fails soft when offline or stubbed out.
 */
import { loadHTMLImage } from './images';

export interface FloodOpts {
  /** 0..255 colour distance from the sampled corner that still counts as background */
  tolerance?: number;
  /** soften the cut by one pixel so edges are not stair-stepped */
  feather?: boolean;
}

export const DEFAULT_TOLERANCE = 24;

/** Rasterise a picture (including SVG) at a sane working size. */
async function toCanvas(src: string, max = 1600): Promise<HTMLCanvasElement> {
  const img = await loadHTMLImage(src);
  let w = img.naturalWidth || img.width || 300;
  let h = img.naturalHeight || img.height || 300;
  const long = Math.max(w, h);
  if (long > max) { const k = max / long; w = Math.round(w * k); h = Math.round(h * k); }
  if (long < 64) { const k = 64 / long; w = Math.round(w * k); h = Math.round(h * k); }
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('This browser has no 2D canvas.');
  ctx.drawImage(img, 0, 0, w, h);
  return c;
}

export interface FloodResult { src: string; w: number; h: number; removed: number }

/**
 * Flood fill inwards from the four corners, clearing every contiguous pixel
 * within `tolerance` of the corner it grew from, then feather the boundary.
 */
export async function floodRemove(src: string, opt: FloodOpts = {}): Promise<FloodResult> {
  const tol = Math.max(0, Math.min(255, opt.tolerance ?? DEFAULT_TOLERANCE));
  const feather = opt.feather ?? true;

  const c = await toCanvas(src);
  const ctx = c.getContext('2d')!;
  const { width: w, height: h } = c;
  const img = ctx.getImageData(0, 0, w, h);
  const px = img.data;

  const n = w * h;
  const out = new Uint8Array(n);            // 1 = background
  const seen = new Uint8Array(n);
  const stack = new Int32Array(n);
  let sp = 0;

  const tol2 = tol * tol * 3;               // squared distance budget over r,g,b

  const seeds = [0, w - 1, (h - 1) * w, h * w - 1];
  for (const seed of seeds) {
    const si = seed * 4;
    const sr = px[si], sg = px[si + 1], sb = px[si + 2], sa = px[si + 3];
    if (seen[seed] && out[seed]) continue;
    sp = 0;
    stack[sp++] = seed;
    while (sp > 0) {
      const p = stack[--sp];
      if (seen[p]) continue;
      seen[p] = 1;
      const i = p * 4;
      const dr = px[i] - sr, dg = px[i + 1] - sg, db = px[i + 2] - sb, da = px[i + 3] - sa;
      const dist = dr * dr + dg * dg + db * db;
      // already-transparent pixels are background regardless of colour
      if (!(px[i + 3] < 8 || (dist <= tol2 && Math.abs(da) <= tol + 24))) continue;
      out[p] = 1;
      const x = p % w, y = (p / w) | 0;
      if (x > 0 && !seen[p - 1]) stack[sp++] = p - 1;
      if (x < w - 1 && !seen[p + 1]) stack[sp++] = p + 1;
      if (y > 0 && !seen[p - w]) stack[sp++] = p - w;
      if (y < h - 1 && !seen[p + w]) stack[sp++] = p + w;
    }
    // a seed can reach pixels a later seed must re-test from its own colour
    seen.fill(0);
    for (let p = 0; p < n; p++) if (out[p]) seen[p] = 1;
  }

  let removed = 0;
  for (let p = 0; p < n; p++) {
    if (out[p]) { px[p * 4 + 3] = 0; removed++; }
  }

  if (feather) {
    // one-pixel alpha ramp on kept pixels that touch the hole
    const alpha = new Uint8ClampedArray(n);
    for (let p = 0; p < n; p++) alpha[p] = px[p * 4 + 3];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = y * w + x;
        if (out[p] || alpha[p] === 0) continue;
        const edge =
          (x > 0 && out[p - 1]) || (x < w - 1 && out[p + 1]) ||
          (y > 0 && out[p - w]) || (y < h - 1 && out[p + w]);
        if (edge) px[p * 4 + 3] = Math.round(alpha[p] * 0.5);
      }
    }
  }

  ctx.putImageData(img, 0, 0);
  return { src: c.toDataURL('image/png'), w, h, removed: removed / n };
}

// ───────────────────────────────────────────────────────── AI matting
export type AIProgress = (phase: string, ratio: number) => void;

export interface AIResult { src: string; w: number; h: number }

let aiModule: Promise<typeof import('@imgly/background-removal')> | null = null;
const AI_PUBLIC_PATHS = [
  'https://cdn.jsdelivr.net/npm/@imgly/background-removal-data@1.7.0/dist/',
  'https://unpkg.com/@imgly/background-removal-data@1.7.0/dist/',
  'https://staticimgly.com/@imgly/background-removal-data/1.7.0/dist/',
];
const LOCAL_AI_PUBLIC_PATH = '/bgremove-model/';

/** True when the AI path *might* work — it is still allowed to fail later. */
export const aiAvailable = (): boolean =>
  typeof window !== 'undefined' && typeof navigator !== 'undefined' && navigator.onLine !== false;

async function hasReachableLocalModel(): Promise<boolean> {
  try {
    const res = await fetch(`${LOCAL_AI_PUBLIC_PATH}resources.json`, { method: 'GET' });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Lazy-load the matting model and cut the subject out. Never imported at module
 * scope: the dynamic import below is the only reference to the package, and the
 * single-file build aliases it to a stub that throws a friendly message.
 */
export async function aiMatte(src: string, onProgress?: AIProgress): Promise<AIResult> {
  if (!(await hasReachableLocalModel())) {
    throw new Error('AI matting needs local model assets at /bgremove-model/resources.json. Instant removal still works.');
  }
  if (!aiModule) aiModule = import('@imgly/background-removal');
  let mod: typeof import('@imgly/background-removal');
  try {
    mod = await aiModule;
  } catch {
    aiModule = null;
    throw new Error('AI matting is not bundled in this build — use instant removal instead.');
  }

  onProgress?.('Preparing', 0.02);
  let blob: Blob | null = null;
  let lastMsg = '';
  for (const publicPath of [LOCAL_AI_PUBLIC_PATH, ...AI_PUBLIC_PATHS]) {
    try {
      blob = await mod.removeBackground(src, {
        device: 'cpu',
        publicPath,
        progress: (key: string, current: number, total: number) => {
          const ratio = total > 0 ? current / total : 0;
          onProgress?.(key.startsWith('fetch') ? 'Downloading model' : 'Processing', ratio);
        },
      });
      break;
    } catch (err) {
      lastMsg = err instanceof Error ? err.message : String(err);
      if (/not bundled|not supported/i.test(lastMsg)) throw new Error(lastMsg);
      continue;
    }
  }
  if (!blob) {
    aiModule = null;
    throw new Error(
      /403|Resource metadata not found|fetch|network|Failed to/i.test(lastMsg)
        ? 'AI matting model could not be downloaded from its CDN mirrors. Instant removal still works.'
        : `AI matting failed: ${lastMsg}`,
    );
  }

  onProgress?.('Finishing', 0.98);
  const url = await new Promise<string>((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => res(String(fr.result));
    fr.onerror = () => rej(new Error('Could not read the matted image'));
    fr.readAsDataURL(blob);
  });
  const img = await loadHTMLImage(url);
  onProgress?.('Done', 1);
  return { src: url, w: img.naturalWidth, h: img.naturalHeight };
}
