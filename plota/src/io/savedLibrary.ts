/**
 * The browser diagram library ("Figures › My diagrams"), stored in IndexedDB
 * with `localStorage` as the fallback.
 *
 * `savedDiagrams.ts` is the original `localStorage` library and is kept as is:
 * it is the fallback when IndexedDB is missing or refuses the write, and it is
 * where every diagram saved by an older build still lives. This module puts
 * the two together so the UI sees one library:
 *
 *   - save    → IndexedDB; once that write is durable, the same diagram's old
 *               `localStorage` copy is removed so it stops eating the 5 MB
 *               budget. If IndexedDB fails, the `localStorage` library is
 *               tried; if that fails too the error names both reasons and the
 *               size, and nothing is marked saved.
 *   - list    → both, merged by id, newest wins.
 *   - load    → whichever holds the newest copy.
 *   - delete  → both.
 *
 * Unlike the `localStorage` library this one never evicts old saves to make
 * room: silently deleting the 21st-oldest diagram is data loss.
 */
import { resolveFileAssets, stringifyWithAssets } from './assetStore.ts';
import type { DiagramFile } from '../engine/types';
import type { DocStore } from './docStore';
import { docStore } from './docStore';
import {
  deleteSavedDiagram, listSavedDiagrams, loadSavedDiagram, saveDiagram,
  emitSavedDiagramsChanged,
} from './savedDiagrams';
import type { SavedDiagramSummary } from './savedDiagrams';

export type { SavedDiagramSummary };

const INDEX_KEY = 'library:index';
const fileKey = (id: string): string => `library:file:${id}`;

export interface LibraryDeps {
  /** IndexedDB (or a test double); `null` when unavailable */
  store?: DocStore | null;
  /** the legacy `localStorage` library; `null` when unavailable */
  storage?: Storage | null;
  now?: number;
}

export interface LibrarySaveResult extends SavedDiagramSummary {
  where: 'indexeddb' | 'localstorage';
  /** characters of JSON written */
  size: number;
}

const legacyStorage = (): Storage | null => {
  try { return globalThis.localStorage ?? null; } catch { return null; }
};
const resolve = (deps: LibraryDeps): { store: DocStore | null; storage: Storage | null } => ({
  store: deps.store === undefined ? docStore() : deps.store,
  storage: deps.storage === undefined ? legacyStorage() : deps.storage,
});

const isSummary = (v: unknown): v is SavedDiagramSummary => {
  if (!v || typeof v !== 'object') return false;
  const s = v as Partial<SavedDiagramSummary>;
  return typeof s.id === 'string' && typeof s.title === 'string'
    && typeof s.updatedAt === 'number' && typeof s.pageCount === 'number';
};

async function readIndex(store: DocStore): Promise<SavedDiagramSummary[]> {
  const v = await store.get<unknown>(INDEX_KEY);
  return Array.isArray(v) ? v.filter(isSummary) : [];
}

/** One index update at a time: two quick saves must not lose each other's entry. */
let queue: Promise<unknown> = Promise.resolve();
const serial = <T>(fn: () => Promise<T>): Promise<T> => {
  const next = queue.then(fn, fn);
  queue = next.catch(() => undefined);
  return next;
};

export const formatSize = (chars: number): string =>
  chars >= 1e6 ? `${(chars / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(chars / 1e3))} KB`;

const reason = (err: unknown): string => (err instanceof Error ? err.message : String(err)).replace(/[.\s]+$/, '');

/**
 * Save `file` to the library. Throws, with a message fit for the user, only
 * when no storage could take it.
 */
export function saveToLibraryStore(file: DiagramFile, deps: LibraryDeps = {}): Promise<LibrarySaveResult> {
  const { store, storage } = resolve(deps);
  const updatedAt = deps.now ?? Date.now();
  const summary: SavedDiagramSummary = { id: file.id, title: file.title, updatedAt, pageCount: file.pages.length };
  // pictures repeated across pages are stored once (io/assetStore.ts)
  const text = stringifyWithAssets(file as unknown as Record<string, unknown>);
  return serial(async () => {
    let idbError: unknown = null;
    if (store) {
      try {
        await store.set(fileKey(file.id), text);
        const index = (await readIndex(store)).filter((s) => s.id !== file.id);
        await store.set(INDEX_KEY, [summary, ...index]);
        // the durable copy is in IndexedDB now; drop the stale one from the
        // small budget (best effort: leaving it is harmless, it is older)
        if (storage) { try { deleteSavedDiagram(file.id, storage); } catch { /* keep going */ } }
        return { ...summary, where: 'indexeddb' as const, size: text.length };
      } catch (err) {
        idbError = err;
      }
    }
    if (storage) {
      try {
        saveDiagram(file, storage, updatedAt);
        return { ...summary, where: 'localstorage' as const, size: text.length };
      } catch (err) {
        throw new Error(
          `“${file.title}” (${file.pages.length} page${file.pages.length === 1 ? '' : 's'}, ${formatSize(text.length)}) `
          + `could not be saved in this browser — ${idbError ? `IndexedDB: ${reason(idbError)}; ` : ''}`
          + `local storage: ${reason(err)}. Download it as a file (Export › JSON) so nothing is lost.`,
        );
      }
    }
    throw new Error(
      `“${file.title}” could not be saved in this browser — `
      + (idbError ? `IndexedDB: ${reason(idbError)}` : 'browser storage is unavailable')
      + '. Download it as a file (Export › JSON) so nothing is lost.',
    );
  });
}

/** Every saved diagram, newest first, from both stores. Never throws. */
export async function listLibrary(deps: LibraryDeps = {}): Promise<SavedDiagramSummary[]> {
  const { store, storage } = resolve(deps);
  const byId = new Map<string, SavedDiagramSummary>();
  if (storage) { try { for (const s of listSavedDiagrams(storage)) byId.set(s.id, s); } catch { /* none */ } }
  if (store) {
    try {
      for (const s of await readIndex(store)) {
        const prev = byId.get(s.id);
        if (!prev || prev.updatedAt <= s.updatedAt) byId.set(s.id, s);
      }
    } catch { /* IndexedDB unreadable: the legacy list still shows */ }
  }
  return [...byId.values()].sort((a, b) => b.updatedAt - a.updatedAt);
}

/** The newest saved copy of `id`, or null. Never throws. */
export async function loadFromLibrary(id: string, deps: LibraryDeps = {}): Promise<DiagramFile | null> {
  const { store, storage } = resolve(deps);
  let legacy: { file: DiagramFile; at: number } | null = null;
  if (storage) {
    try {
      const file = loadSavedDiagram(id, storage);
      const at = listSavedDiagrams(storage).find((s) => s.id === id)?.updatedAt ?? 0;
      if (file) legacy = { file, at };
    } catch { /* none */ }
  }
  if (store) {
    try {
      const entry = (await readIndex(store)).find((s) => s.id === id);
      if (entry && (!legacy || entry.updatedAt >= legacy.at)) {
        const text = await store.get<unknown>(fileKey(id));
        if (typeof text === 'string') {
          const v = JSON.parse(text) as Record<string, unknown>;
          resolveFileAssets(v);
          return v as unknown as DiagramFile;
        }
      }
    } catch { /* fall back to the legacy copy */ }
  }
  return legacy?.file ?? null;
}

/** Remove `id` from both stores. True when anything was removed. */
export function deleteFromLibrary(id: string, deps: LibraryDeps = {}): Promise<boolean> {
  const { store, storage } = resolve(deps);
  return serial(async () => {
    let removed = false;
    if (storage) { try { removed = deleteSavedDiagram(id, storage) || removed; } catch { /* keep going */ } }
    if (store) {
      try {
        const index = await readIndex(store);
        const next = index.filter((s) => s.id !== id);
        if (next.length !== index.length) {
          await store.set(INDEX_KEY, next);
          await store.delete(fileKey(id));
          removed = true;
        }
      } catch { /* nothing more to do */ }
    }
    return removed;
  });
}

// ───────────────────────────────────────────── synchronous view for the UI
/**
 * The panels that show the library (the Figures browser, the assets panel,
 * the toolbar's count) render synchronously. They read this cache, which
 * starts as the `localStorage` list (available at once) and is replaced by the
 * merged list as soon as IndexedDB answers; every refresh fires
 * `SAVED_DIAGRAMS_EVENT`, which those panels already listen to.
 */
let cache: SavedDiagramSummary[] | null = null;

export function librarySnapshot(): SavedDiagramSummary[] {
  if (cache) return cache;
  const storage = legacyStorage();
  try { cache = storage ? listSavedDiagrams(storage) : []; } catch { cache = []; }
  void refreshLibrary();
  return cache;
}

export async function refreshLibrary(deps: LibraryDeps = {}): Promise<SavedDiagramSummary[]> {
  cache = await listLibrary(deps);
  emitSavedDiagramsChanged();
  return cache;
}
