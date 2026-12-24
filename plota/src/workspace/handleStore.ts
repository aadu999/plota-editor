/**
 * Remembering the folder across reloads.
 *
 * A `FileSystemDirectoryHandle` is a structured-cloneable object, so it can be
 * put in IndexedDB and taken out again after a restart — which is the only way
 * to keep a workspace without asking for the folder every single time. It
 * cannot go in `localStorage`: that stores strings, and a stringified handle is
 * worthless.
 *
 * What survives is the *handle*, not the *permission*. On the way back the
 * browser hands it over in the `prompt` state and one click re-grants it; see
 * `ensurePermission` in ./folder.ts.
 */
import type { WsDirectoryHandle, WsFileHandle } from './types.ts';

export interface HandleStore {
  load(): Promise<WsDirectoryHandle | null>;
  save(handle: WsDirectoryHandle): Promise<void>;
  clear(): Promise<void>;
}

/** The same store, holding the single file that "Save to file…" writes back to. */
export interface FileHandleStore {
  load(): Promise<WsFileHandle | null>;
  save(handle: WsFileHandle): Promise<void>;
  clear(): Promise<void>;
}

const DB_NAME = 'diagrammer-workspace';
const STORE = 'handles';
const KEY = 'directory';
const FILE_KEY = 'file';

type IDBLike = typeof indexedDB;

const openDb = (idb: IDBLike): Promise<IDBDatabase> => new Promise((resolve, reject) => {
  const req = idb.open(DB_NAME, 1);
  req.onupgradeneeded = () => {
    if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
  };
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error ?? new Error('IndexedDB is unavailable'));
});

const run = <T>(db: IDBDatabase, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    req.onsuccess = () => resolve(req.result as T);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  }).finally(() => db.close());

/** The real store. Every method fails soft: a lost handle is not a broken app. */
export function idbHandleStore(idb: IDBLike | undefined = globalThis.indexedDB): HandleStore {
  return {
    async load() {
      if (!idb) return null;
      try {
        const value = await run<unknown>(await openDb(idb), 'readonly', (s) => s.get(KEY));
        return value && typeof value === 'object' && (value as WsDirectoryHandle).kind === 'directory'
          ? (value as WsDirectoryHandle)
          : null;
      } catch { return null; }
    },
    async save(handle) {
      if (!idb) return;
      try { await run(await openDb(idb), 'readwrite', (s) => s.put(handle, KEY)); } catch { /* not fatal */ }
    },
    async clear() {
      if (!idb) return;
      try { await run(await openDb(idb), 'readwrite', (s) => s.delete(KEY)); } catch { /* not fatal */ }
    },
  };
}

/**
 * The file handle, under its own key in the same database.
 *
 * Separate from the folder deliberately: a user can have both — a workspace
 * folder for the library and one file they keep re-saving — and losing one
 * must not lose the other.
 */
export function idbFileHandleStore(idb: IDBLike | undefined = globalThis.indexedDB): FileHandleStore {
  return {
    async load() {
      if (!idb) return null;
      try {
        const value = await run<unknown>(await openDb(idb), 'readonly', (s) => s.get(FILE_KEY));
        return value && typeof value === 'object' && (value as WsFileHandle).kind === 'file'
          ? (value as WsFileHandle)
          : null;
      } catch { return null; }
    },
    async save(handle) {
      if (!idb) return;
      try { await run(await openDb(idb), 'readwrite', (s) => s.put(handle, FILE_KEY)); } catch { /* not fatal */ }
    },
    async clear() {
      if (!idb) return;
      try { await run(await openDb(idb), 'readwrite', (s) => s.delete(FILE_KEY)); } catch { /* not fatal */ }
    },
  };
}

/** In-memory equivalent — used by tests, and when IndexedDB is blocked. */
export function memoryHandleStore(initial: WsDirectoryHandle | null = null): HandleStore {
  let held = initial;
  return {
    load: () => Promise.resolve(held),
    save: (h) => { held = h; return Promise.resolve(); },
    clear: () => { held = null; return Promise.resolve(); },
  };
}

export function memoryFileHandleStore(initial: WsFileHandle | null = null): FileHandleStore {
  let held = initial;
  return {
    load: () => Promise.resolve(held),
    save: (h) => { held = h; return Promise.resolve(); },
    clear: () => { held = null; return Promise.resolve(); },
  };
}
