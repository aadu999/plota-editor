/**
 * Where large browser-side payloads live: the diagram library and the crash
 * recovery snapshot.
 *
 * Both used to be JSON strings in `localStorage`, which is a per-origin budget
 * of about 5 MB of UTF-16 shared by everything the app keeps, with a 2 MB cap
 * of our own on each. A presentation deck with embedded images is around
 * 40 KB of JSON per page, so a 21-page deck (830 K characters) took most of
 * the library's budget and a 91-page one (3.6 M characters) could not be saved
 * at all ("My diagrams storage limit reached") and had no crash recovery.
 *
 * IndexedDB has no such budget (it is sized from free disk space), stores
 * objects by structured clone so nothing has to be stringified, and is
 * available everywhere `localStorage` is except some private-browsing modes.
 * So the payloads go here, and `localStorage` stays as the fallback and as the
 * place older builds' data is still read from.
 *
 * The interface is a tiny async key-value store so the rules above it
 * (`savedLibrary.ts`, `recovery.ts`) can be tested in node with
 * `memoryDocStore()`.
 */

export interface DocStore {
  get<T = unknown>(key: string): Promise<T | undefined>;
  /** resolves only once the write is durable (the transaction completed) */
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
}

const DB_NAME = 'plota-docs';
const STORE = 'kv';

type IDBLike = typeof indexedDB;

let dbPromise: Promise<IDBDatabase> | null = null;

const openAt = (idb: IDBLike, version?: number): Promise<IDBDatabase> => new Promise<IDBDatabase>((resolve, reject) => {
  let req: IDBOpenDBRequest;
  try { req = version ? idb.open(DB_NAME, version) : idb.open(DB_NAME); } catch (err) { reject(err); return; }
  req.onupgradeneeded = () => {
    if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
  };
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error ?? new Error('IndexedDB is unavailable'));
  req.onblocked = () => reject(new Error('IndexedDB is blocked by another tab'));
});

const openDb = (idb: IDBLike): Promise<IDBDatabase> => {
  if (dbPromise) return dbPromise;
  dbPromise = (async () => {
    let db = await openAt(idb);
    // a database without our store (created empty by something else, or an
    // interrupted upgrade) is repaired by a version bump, not given up on
    if (!db.objectStoreNames.contains(STORE)) {
      const next = db.version + 1;
      db.close();
      db = await openAt(idb, next);
    }
    // another tab upgrading the schema, or the browser clearing site data
    db.onversionchange = () => { db.close(); dbPromise = null; };
    db.onclose = () => { dbPromise = null; };
    return db;
  })();
  dbPromise.catch(() => { dbPromise = null; });
  return dbPromise;
};

const tx = <T>(idb: IDBLike, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest | void): Promise<T> =>
  openDb(idb).then((db) => new Promise<T>((resolve, reject) => {
    let result: T;
    const t = db.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    if (req) req.onsuccess = () => { result = req.result as T; };
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error ?? new Error('IndexedDB write failed'));
    t.onabort = () => reject(t.error ?? new Error('IndexedDB write was aborted (storage full?)'));
  }));

/** The real store, or `null` when this browser has no IndexedDB at all. */
export function idbDocStore(idb: IDBLike | undefined = globalThis.indexedDB): DocStore | null {
  if (!idb) return null;
  return {
    get: <T>(key: string) => tx<T | undefined>(idb, 'readonly', (s) => s.get(key)),
    set: (key, value) => tx<void>(idb, 'readwrite', (s) => { s.put(value, key); }),
    delete: (key) => tx<void>(idb, 'readwrite', (s) => { s.delete(key); }),
  };
}

/** In-memory equivalent, for tests. Values are cloned as IndexedDB would. */
export function memoryDocStore(opts: { failWrites?: boolean } = {}): DocStore & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>();
  return {
    data,
    get: <T>(key: string) => Promise.resolve(data.has(key) ? structuredClone(data.get(key)) as T : undefined),
    set: (key, value) => opts.failWrites
      ? Promise.reject(new Error('QuotaExceededError'))
      : (data.set(key, structuredClone(value)), Promise.resolve()),
    delete: (key) => { data.delete(key); return Promise.resolve(); },
  };
}

let override: DocStore | null | undefined;
/** The store the app uses; tests and the end-to-end hook can replace it. */
export function docStore(): DocStore | null {
  if (override !== undefined) return override;
  try { return idbDocStore(); } catch { return null; }
}
export function setDocStore(store: DocStore | null | undefined): void { override = store; }
