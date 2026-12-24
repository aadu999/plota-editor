/**
 * The file-level asset store: every large `data:` URI in a saved file (a
 * picture, an embedded font, a logo) is written once, under its content hash,
 * in the file's top-level `assets` map, and every place that used it holds
 * `asset:<key>` instead.
 *
 *   { "pages": [ … "src": "asset:blob_3k9x…" … ], "assets": { "blob_3k9x…": "data:image/png;base64,…" } }
 *
 * A converted 120-slide deck used to repeat each picture on every page that
 * showed it (each page keeps its own `meta.assets` table), so a 49 MB .pptx
 * saved as ~390 MB of JSON; with the store it saves at about its media size.
 *
 * The store lives on disk only. Loading resolves every reference back to the
 * data URI — one shared string per asset, so memory holds each picture once
 * too — and drops `assets`; nothing in memory ever sees a file-level key, so
 * every renderer, exporter, the MCP and the CLI keep reading `data:` URIs as
 * they always have. Old files (no `assets`) load exactly as before; their
 * repeated data URIs are shared in memory on load as well.
 *
 * Page-level asset tables (`doc.meta.assets`, keyed `a_…`/`as_…`) are
 * untouched: `asset:<id>` in a node still names an entry of its own page's
 * table first. File-level keys are prefixed `blob_` so the two never meet.
 */

/** Data URIs shorter than this stay inline (an icon's few hundred bytes are cheaper than a reference). */
export const STORE_MIN_CHARS = 512;
export const FILE_ASSET_PREFIX = 'blob_';

/**
 * A content key for a string: two independent 32-bit hashes (FNV-1a and a
 * multiplicative one) plus the length — 64 bits and a length, so two different
 * pictures sharing a key is not a practical concern for one file.
 */
export function contentKey(s: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b1;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 + c, 0x85ebca6b) ^ (h2 >>> 13);
  }
  return FILE_ASSET_PREFIX + (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36) + '_' + s.length.toString(36);
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * `JSON.stringify` of `value` with the store: large data URIs move into a
 * top-level `assets` map (the value must be an object). Keys follow the
 * value's own; `assets` is written last.
 */
export function stringifyWithAssets(value: Record<string, unknown>, space = 0): string {
  const assets: Record<string, string> = {};
  const keys = new Map<string, string>();
  const replacer = function (this: unknown, _k: string, v: unknown): unknown {
    if (typeof v === 'string' && v.length >= STORE_MIN_CHARS && v.startsWith('data:')) {
      let key = keys.get(v);
      if (!key) {
        key = contentKey(v);
        keys.set(v, key);
        assets[key] = v;
      }
      return 'asset:' + key;
    }
    return v;
  };
  const { assets: _old, ...rest } = value;
  const body = JSON.stringify(rest, replacer, space);
  if (!keys.size) return body;
  // splice the store in as the last key, without re-stringifying the body
  const close = body.lastIndexOf('}');
  const store = JSON.stringify(assets, null, space);
  const sep = space ? `,\n${' '.repeat(space)}"assets": ` : ',"assets":';
  const indented = space ? store.replace(/\n/g, '\n' + ' '.repeat(space)) : store;
  const head = body.slice(0, close).replace(/\s+$/, '');
  return head + (head.endsWith('{') ? sep.slice(1) : sep) + indented + (space ? '\n' : '') + '}';
}

/**
 * Resolve a parsed file in place: every `asset:<key>` string whose key is in
 * the top-level `assets` becomes that data URI (one shared string per key),
 * `assets` is removed, and repeated inline data URIs (files written before the
 * store) are shared too. Returns the number of references resolved and the
 * keys that were referenced but missing.
 */
export function resolveFileAssets(raw: Record<string, unknown>): { resolved: number; missing: string[] } {
  const store = isObj(raw.assets) ? raw.assets : undefined;
  if ('assets' in raw) delete raw.assets;
  const intern = new Map<string, string>();
  const missing = new Set<string>();
  let resolved = 0;
  const fix = (s: string): string => {
    if (s.startsWith('asset:' + FILE_ASSET_PREFIX)) {
      const key = s.slice(6);
      const v = store?.[key];
      if (typeof v === 'string') { resolved++; return v; }
      missing.add(key);
      return s;
    }
    if (s.length >= STORE_MIN_CHARS && s.startsWith('data:')) {
      const hit = intern.get(s);
      if (hit !== undefined) return hit;
      intern.set(s, s);
    }
    return s;
  };
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) {
        const x = v[i];
        if (typeof x === 'string') v[i] = fix(x);
        else if (x && typeof x === 'object') walk(x);
      }
    } else if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      for (const k in o) {
        const x = o[k];
        if (typeof x === 'string') o[k] = fix(x);
        else if (x && typeof x === 'object') walk(x);
      }
    }
  };
  walk(raw);
  return { resolved, missing: [...missing] };
}

// ───────────────────────────────────────────────── page asset tables
export interface AssetEntry { id?: string; src: string; [k: string]: unknown }

/**
 * Merge page-level asset table `src` into `dst` by content: an asset whose
 * picture `dst` already holds maps to that entry; one whose id is taken by a
 * different picture gets a fresh id. Returns old id → id in `dst` (only the
 * ids that changed). `dst` is modified.
 */
export function mergeAssetTables(dst: Record<string, AssetEntry>, src: Record<string, AssetEntry> | undefined): Map<string, string> {
  const remap = new Map<string, string>();
  if (!src) return remap;
  const bySrc = new Map<string, string>();
  for (const [id, a] of Object.entries(dst)) if (a && typeof a.src === 'string' && !bySrc.has(a.src)) bySrc.set(a.src, id);
  for (const [id, a] of Object.entries(src)) {
    if (!a || typeof a.src !== 'string') continue;
    const same = bySrc.get(a.src);
    if (same !== undefined) { if (same !== id) remap.set(id, same); continue; }
    let nid = id;
    if (dst[nid]) {
      const base = contentKey(a.src).replace(FILE_ASSET_PREFIX, 'a_');
      nid = base;
      for (let i = 2; dst[nid]; i++) nid = `${base}_${i}`;
      remap.set(id, nid);
    }
    dst[nid] = { ...a, ...(a.id !== undefined ? { id: nid } : {}) };
    bySrc.set(a.src, nid);
  }
  return remap;
}

/** Point a node's picture at the merged table's ids (`remap` from `mergeAssetTables`). */
export function remapImage<T extends { src?: string; assetId?: string }>(image: T | undefined, remap: Map<string, string>): T | undefined {
  if (!image || !remap.size) return image;
  const ref = image.assetId ?? (image.src?.startsWith('asset:') ? image.src.slice(6) : undefined);
  const to = ref !== undefined ? remap.get(ref) : undefined;
  if (!to) return image;
  return {
    ...image,
    ...(image.assetId !== undefined ? { assetId: to } : {}),
    ...(image.src?.startsWith('asset:') ? { src: 'asset:' + to } : {}),
  };
}
