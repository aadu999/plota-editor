/**
 * A store-only (uncompressed) .zip writer.
 *
 * Why it exists: exporting every page of a large document as SVG, PNG or
 * HTML used to fire one browser download per page. Browsers throttle a burst
 * of downloads from one page, and Chromium quietly dropped everything past the
 * first 18-19 files: a 91-page SVG export reported "Exported 91 separate
 * files" and delivered 19. One archive is one download, so nothing can go
 * missing.
 *
 * Store-only is deliberate. PNG and the JPEGs inside PDFs are already
 * compressed, SVG and HTML compress well but are not what makes the archive
 * large, and DEFLATE in JavaScript would cost seconds on the main thread for a
 * few percent. The format is the plain PKZIP layout (local headers, central
 * directory, end record) that every unzip tool, Finder and Explorer open.
 *
 * No zip64: an archive stays below 4 GB and 65 535 entries, which a browser
 * export never reaches; `zipParts` throws a clear error if it ever would.
 */

export interface ZipEntry {
  /** path inside the archive; '/' separates folders */
  name: string;
  data: Uint8Array | string;
}

let CRC_TABLE: Uint32Array | null = null;
const crcTable = (): Uint32Array => {
  if (CRC_TABLE) return CRC_TABLE;
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  CRC_TABLE = t;
  return t;
};

/** CRC-32 (IEEE 802.3), the checksum zip stores for every entry. */
export function crc32(bytes: Uint8Array, seed = 0): number {
  const t = crcTable();
  let c = (seed ^ 0xFFFFFFFF) >>> 0;
  for (let i = 0; i < bytes.length; i++) c = t[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);

/** MS-DOS date and time, the only timestamp the basic zip header holds. */
function dosDateTime(d: Date): { time: number; date: number } {
  const year = Math.max(1980, Math.min(2107, d.getFullYear()));
  return {
    time: ((d.getHours() & 31) << 11) | ((d.getMinutes() & 63) << 5) | ((d.getSeconds() >> 1) & 31),
    date: (((year - 1980) & 127) << 9) | (((d.getMonth() + 1) & 15) << 5) | (d.getDate() & 31),
  };
}

/**
 * Names made safe and distinct: no leading slash, no `..` segment, no
 * backslash, and a repeated name gets `-2`, `-3` before its extension, so no
 * entry overwrites another when the archive is unpacked.
 */
export function uniqueZipNames(names: string[]): string[] {
  const used = new Set<string>();
  return names.map((raw) => {
    const clean = raw.replace(/\\/g, '/').split('/').filter((p) => p && p !== '.' && p !== '..').join('/') || 'file';
    let candidate = clean;
    const dot = clean.lastIndexOf('.');
    const stem = dot > 0 ? clean.slice(0, dot) : clean;
    const ext = dot > 0 ? clean.slice(dot) : '';
    for (let n = 2; used.has(candidate.toLowerCase()); n++) candidate = `${stem}-${n}${ext}`;
    used.add(candidate.toLowerCase());
    return candidate;
  });
}

/**
 * The archive as a list of byte chunks, ready for `new Blob(parts)`. Kept as
 * parts so a 50 MB export is never copied into one more contiguous buffer.
 */
export function zipParts(entries: ZipEntry[], when: Date = new Date()): Uint8Array[] {
  if (entries.length > 0xFFFF) throw new Error(`too many files for one .zip (${entries.length})`);
  const { time, date } = dosDateTime(when);
  const names = uniqueZipNames(entries.map((e) => e.name));
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;

  entries.forEach((entry, i) => {
    const data = typeof entry.data === 'string' ? utf8(entry.data) : entry.data;
    const name = utf8(names[i]);
    const crc = crc32(data);
    if (offset + 30 + name.length + data.length > 0xFFFFFFFF) throw new Error('export is too large for one .zip (over 4 GB)');

    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034B50, true); // local file header
    lv.setUint16(4, 20, true);         // version needed: 2.0
    lv.setUint16(6, 0x0800, true);     // flags: names are UTF-8
    lv.setUint16(8, 0, true);          // method: stored
    lv.setUint16(10, time, true);
    lv.setUint16(12, date, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, name.length, true);
    lv.setUint16(28, 0, true);
    local.set(name, 30);

    const cd = new Uint8Array(46 + name.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014B50, true); // central directory header
    cv.setUint16(4, 20, true);         // made by: 2.0
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, time, true);
    cv.setUint16(14, date, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, name.length, true);
    // extra, comment, disk start, internal attrs, external attrs: all zero
    cv.setUint32(42, offset, true);
    cd.set(name, 46);

    parts.push(local, data);
    central.push(cd);
    offset += local.length + data.length;
  });

  const cdSize = central.reduce((a, c) => a + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054B50, true);   // end of central directory
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  return [...parts, ...central, end];
}

/** The archive as one Blob (browser only). */
export function zipBlob(entries: ZipEntry[], when?: Date): Blob {
  return new Blob(zipParts(entries, when) as BlobPart[], { type: 'application/zip' });
}
