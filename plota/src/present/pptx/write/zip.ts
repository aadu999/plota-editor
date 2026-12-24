/**
 * A .zip writer for Office packages: DEFLATE for the XML parts (through the
 * platform's `CompressionStream('deflate-raw')`, in browsers and Node 18+),
 * stored for media that is already compressed, so a deck is a normal-sized
 * .pptx. Falls back to stored entries where compression is unavailable — an
 * Office package may store every part, it is only bigger.
 */
import { crc32 } from '../../../io/zip.ts';
import { utf8 } from './xml.ts';

export interface PackEntry { name: string; data: Uint8Array | string }

const STORE_EXT = /\.(png|jpe?g|gif|xlsx|docx|mp4|m4a|mp3|wdp|webp|fntdata|odttf)$/i;

async function deflateRaw(data: Uint8Array): Promise<Uint8Array | undefined> {
  const CS = (globalThis as { CompressionStream?: new (f: string) => { readable: ReadableStream; writable: WritableStream } }).CompressionStream;
  if (!CS) return undefined;
  try {
    const cs = new CS('deflate-raw');
    const w = cs.writable.getWriter();
    void w.write(data);
    void w.close();
    const chunks: Uint8Array[] = [];
    const r = cs.readable.getReader();
    for (;;) {
      const { done, value } = await r.read();
      if (done) break;
      chunks.push(value as Uint8Array);
    }
    const len = chunks.reduce((a, c) => a + c.length, 0);
    const out = new Uint8Array(len);
    let o = 0;
    for (const c of chunks) { out.set(c, o); o += c.length; }
    return out;
  } catch {
    return undefined;
  }
}

/** The archive bytes. `[Content_Types].xml` must be the first entry for some readers: pass it first. */
export async function packZip(entries: PackEntry[], o: { compress?: boolean; when?: Date } = {}): Promise<Uint8Array> {
  const when = o.when ?? new Date(Date.UTC(2020, 0, 1));
  const year = Math.max(1980, when.getUTCFullYear());
  const time = ((when.getUTCHours() & 31) << 11) | ((when.getUTCMinutes() & 63) << 5) | ((when.getUTCSeconds() >> 1) & 31);
  const date = (((year - 1980) & 127) << 9) | (((when.getUTCMonth() + 1) & 15) << 5) | (when.getUTCDate() & 31);
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const e of entries) {
    const data = typeof e.data === 'string' ? utf8(e.data) : e.data;
    const name = utf8(e.name);
    const crc = crc32(data);
    let body = data;
    let method = 0;
    if (o.compress !== false && data.length > 64 && !STORE_EXT.test(e.name)) {
      const z = await deflateRaw(data);
      if (z && z.length < data.length) { body = z; method = 8; }
    }
    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034B50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, method, true);
    lv.setUint16(10, time, true);
    lv.setUint16(12, date, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, body.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, name.length, true);
    local.set(name, 30);
    const cd = new Uint8Array(46 + name.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014B50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, method, true);
    cv.setUint16(12, time, true);
    cv.setUint16(14, date, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, body.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    cd.set(name, 46);
    parts.push(local, body);
    central.push(cd);
    offset += local.length + body.length;
    if (offset > 0xFFFFFFFF) throw new Error('the presentation is too large for one .pptx (over 4 GB)');
  }
  const cdSize = central.reduce((a, c) => a + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054B50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  const all = [...parts, ...central, end];
  const out = new Uint8Array(all.reduce((a, c) => a + c.length, 0));
  let p = 0;
  for (const c of all) { out.set(c, p); p += c.length; }
  return out;
}
