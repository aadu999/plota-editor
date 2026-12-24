/**
 * A small .zip reader: stored and DEFLATE entries, no zip64, no encryption.
 *
 * `zip.ts` only writes archives. Office files (.pptx, .potx) are zips whose
 * parts are DEFLATE-compressed, so reading one needs an inflater. Entries are
 * inflated on demand with `inflateRawAsync`, which uses the platform's
 * `DecompressionStream('deflate-raw')` (browsers, Node 18+) and falls back to
 * the pure-TS decoder in `inflateRaw.ts`, so the same code runs in the editor,
 * the CLI and `node --test` without a dependency.
 */
import { inflateRawAsync } from './inflateRaw.ts';

export interface ZipReadEntry {
  name: string;
  method: number;
  compressedSize: number;
  size: number;
  /** offset of the local file header */
  offset: number;
}

export interface ZipReader {
  readonly entries: ZipReadEntry[];
  has(name: string): boolean;
  /** the entry's bytes, or `undefined` when there is no such entry */
  read(name: string): Promise<Uint8Array | undefined>;
  /** the entry as UTF-8 text */
  text(name: string): Promise<string | undefined>;
}

/** Hard cap on one inflated part, so a hostile archive cannot exhaust memory. */
const MAX_ENTRY = 64 * 1024 * 1024;

export function openZip(bytes: Uint8Array): ZipReader {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // the end-of-central-directory record sits in the last 22 + 65535 bytes
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 0xFFFF); i--) {
    if (dv.getUint32(i, true) === 0x06054B50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('not a zip archive (no end-of-central-directory record)');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const decoder = new TextDecoder();
  const entries: ZipReadEntry[] = [];
  for (let i = 0; i < count; i++) {
    if (p + 46 > bytes.length || dv.getUint32(p, true) !== 0x02014B50) throw new Error('corrupt zip central directory');
    const method = dv.getUint16(p + 10, true);
    const compressedSize = dv.getUint32(p + 20, true);
    const size = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const offset = dv.getUint32(p + 42, true);
    const name = decoder.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    entries.push({ name, method, compressedSize, size, offset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  const byName = new Map(entries.map((e) => [e.name.replace(/^\/+/, ''), e]));

  const read = async (name: string): Promise<Uint8Array | undefined> => {
    const e = byName.get(name.replace(/^\/+/, ''));
    if (!e) return undefined;
    if (e.size > MAX_ENTRY) throw new Error(`zip entry ${name} is too large (${e.size} bytes)`);
    if (dv.getUint32(e.offset, true) !== 0x04034B50) throw new Error(`corrupt zip entry ${name}`);
    const start = e.offset + 30 + dv.getUint16(e.offset + 26, true) + dv.getUint16(e.offset + 28, true);
    const raw = bytes.subarray(start, start + e.compressedSize);
    if (e.method === 0) return raw;
    if (e.method === 8) return inflateRawAsync(raw);
    throw new Error(`zip entry ${name} uses unsupported compression method ${e.method}`);
  };

  return {
    entries,
    has: (name) => byName.has(name.replace(/^\/+/, '')),
    read,
    text: async (name) => {
      const b = await read(name);
      return b ? new TextDecoder().decode(b) : undefined;
    },
  };
}
