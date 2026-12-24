/**
 * A fake `FileSystemDirectoryHandle`.
 *
 * The File System Access API cannot be reached from `node --test`, and even in
 * a browser Playwright cannot drive the native folder picker. So the workspace
 * takes a `WsDirectoryHandle` (src/workspace/types.ts) rather than the real
 * thing, and this is what the tests hand it: an in-memory folder that behaves
 * like a real one, including the permission state a restored handle comes back
 * in and the case-insensitive filenames macOS and Windows have.
 */

export function fakeDirectory(name = 'Diagrams', files = {}, options = {}) {
  const store = new Map(Object.entries(files).map(([k, v]) => [k, {
    text: typeof v === 'string' ? v : v.text,
    lastModified: (typeof v === 'string' ? 0 : v.lastModified) ?? 0,
  }]));
  const log = [];
  let permission = options.permission ?? 'granted';

  const find = (n) => [...store.keys()].find((k) => k.toLowerCase() === n.toLowerCase());

  const fileHandle = (key) => ({
    kind: 'file',
    get name() { return key; },
    async getFile() {
      const rec = store.get(key);
      if (!rec) throw new Error(`no such file: ${key}`);
      return {
        text: async () => rec.text,
        size: rec.text.length,
        lastModified: rec.lastModified,
      };
    },
    async createWritable() {
      let buf = '';
      return {
        async write(data) { buf += data; },
        async close() {
          log.push(`write ${key}`);
          store.set(key, { text: buf, lastModified: store.get(key)?.lastModified ?? Date.now() });
        },
      };
    },
  });

  return {
    kind: 'directory',
    name,
    /** test hooks */
    _files: store,
    _log: log,
    _setPermission(p) { permission = p; },
    _names() { return [...store.keys()]; },

    async *values() {
      for (const key of store.keys()) yield fileHandle(key);
      if (options.subdirectory) yield { kind: 'directory', name: options.subdirectory };
    },
    async getFileHandle(n, opts = {}) {
      const existing = find(n);
      if (existing) return fileHandle(existing);
      if (!opts.create) throw new Error(`NotFoundError: ${n}`);
      store.set(n, { text: '', lastModified: Date.now() });
      return fileHandle(n);
    },
    async removeEntry(n) {
      const existing = find(n);
      if (!existing) throw new Error(`NotFoundError: ${n}`);
      store.delete(existing);
      log.push(`remove ${existing}`);
    },
    async queryPermission() { return permission; },
    async requestPermission() {
      log.push('requestPermission');
      if (permission === 'prompt') permission = options.grantOnRequest === false ? 'denied' : 'granted';
      return permission;
    },
  };
}
