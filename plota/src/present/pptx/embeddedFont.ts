/**
 * Fonts a PowerPoint file embeds (`p:embeddedFontLst` → `ppt/fonts/*.fntdata`),
 * unwrapped into TrueType so a converted template can measure and draw with
 * the face its designer used (Canva files embed Poppins this way).
 *
 * A `.fntdata` part is an Embedded OpenType (EOT) file, its font data usually
 * MicroType Express-compressed (`mtx.ts`) and sometimes XOR-obfuscated; Word's
 * `.odttf` parts are a TrueType font with the first 32 bytes XOR-ed with the
 * part's GUID. A bare TrueType/OpenType font is taken as it is.
 *
 * The font's own embedding permission (OS/2 `fsType`) decides what happens:
 *   - installable (0) or editable (bit 3): extracted and used, like any font
 *     the document carries;
 *   - preview & print (bit 2): used to draw this document only — the result
 *     says so (`embedding: 'preview'`), and an export of the document carries
 *     it as the document's own font, never as a separate file;
 *   - restricted (bit 1 alone): not extracted; the text falls back as it does
 *     for any font the viewer lacks;
 *   - bitmap-only (bit 9): not extracted (no outlines to use).
 * Anything that fails to decode falls back the same way, with a note.
 */
import { MtxError, mtxToTtf } from './mtx.ts';

export type Embedding = 'installable' | 'editable' | 'preview' | 'restricted';

export interface UnwrappedFont {
  /** TrueType/OpenType bytes; absent when the font may not be extracted */
  ttf?: Uint8Array;
  fsType: number;
  embedding: Embedding;
  /** family and style from the font (or the EOT header) */
  family?: string;
  weight?: number;
  italic?: boolean;
  /** how it came in */
  source: 'eot-mtx' | 'eot' | 'odttf' | 'sfnt';
  /** why it was not used, when `ttf` is absent */
  reason?: string;
}

const le16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const le32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const be16 = (b: Uint8Array, o: number) => (b[o] << 8) | b[o + 1];
const be32 = (b: Uint8Array, o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;

const isSfnt = (b: Uint8Array): boolean => {
  if (b.length < 12) return false;
  const v = be32(b, 0);
  return v === 0x00010000 || v === 0x4f54544f /* OTTO */ || v === 0x74727565 /* true */;
};

/** What `fsType` allows. */
export function embeddingOf(fsType: number): Embedding {
  if (fsType & 0x0008) return 'editable';
  if (fsType & 0x0004) return 'preview';
  if (fsType & 0x0002) return 'restricted';
  return 'installable';
}

/** The sfnt's table directory: tag → [offset, length]. */
export function sfntTables(b: Uint8Array): Map<string, [number, number]> {
  const out = new Map<string, [number, number]>();
  if (!isSfnt(b)) return out;
  const n = be16(b, 4);
  for (let i = 0; i < n && 12 + i * 16 + 16 <= b.length; i++) {
    const o = 12 + i * 16;
    const tag = String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
    const off = be32(b, o + 8); const len = be32(b, o + 12);
    if (off + len <= b.length) out.set(tag, [off, len]);
  }
  return out;
}

/** OS/2 fsType of an sfnt (0 when it has no OS/2 table). */
export function sfntFsType(b: Uint8Array): number {
  const t = sfntTables(b).get('OS/2');
  return t && t[1] >= 10 ? be16(b, t[0] + 8) : 0;
}

/** Family (name ID 16, else 1) of an sfnt. */
export function sfntFamily(b: Uint8Array): string | undefined {
  const t = sfntTables(b).get('name');
  if (!t) return undefined;
  const [off, len] = t;
  if (len < 6) return undefined;
  const count = be16(b, off + 2); const strings = off + be16(b, off + 4);
  const found: Record<number, string> = {};
  for (let i = 0; i < count; i++) {
    const r = off + 6 + i * 12;
    if (r + 12 > off + len) break;
    const pid = be16(b, r); const eid = be16(b, r + 2); const nid = be16(b, r + 6);
    const l = be16(b, r + 8); const so = strings + be16(b, r + 10);
    if ((nid !== 1 && nid !== 16) || so + l > b.length || found[nid]) continue;
    if (pid === 3 || pid === 0) {
      let s = '';
      for (let k = 0; k + 1 < l; k += 2) s += String.fromCharCode(be16(b, so + k));
      found[nid] = s;
    } else if (pid === 1 && eid === 0) {
      found[nid] = String.fromCharCode(...b.subarray(so, so + l));
    }
  }
  return (found[16] || found[1])?.trim() || undefined;
}

function finish(ttf: Uint8Array, source: UnwrappedFont['source'], header?: { fsType: number; family?: string; weight?: number; italic?: boolean }): UnwrappedFont {
  const fsType = sfntTables(ttf).has('OS/2') ? sfntFsType(ttf) : header?.fsType ?? 0;
  const embedding = embeddingOf(fsType);
  const base = { fsType, embedding, family: sfntFamily(ttf) ?? header?.family, weight: header?.weight, italic: header?.italic, source };
  if (embedding === 'restricted') return { ...base, reason: 'the font is marked "restricted license embedding": it is not extracted' };
  if (fsType & 0x0200) return { ...base, reason: 'the font allows bitmap embedding only: no outlines to use' };
  return { ...base, ttf };
}

/** `{GUID}.odttf` → its key bytes, as Office applies them. */
function odttfKey(name: string): number[] | undefined {
  const m = /\{?([0-9a-f]{8})-?([0-9a-f]{4})-?([0-9a-f]{4})-?([0-9a-f]{4})-?([0-9a-f]{12})\}?/i.exec(name);
  if (!m) return undefined;
  const hex = m.slice(1).join('');
  const bytes: number[] = [];
  for (let i = 0; i < 32; i += 2) bytes.push(parseInt(hex.slice(i, i + 2), 16));
  return bytes.reverse();
}

/**
 * Unwrap an embedded font part. Never throws: a font that cannot be decoded
 * comes back without `ttf` and with the reason.
 */
export function unwrapEmbeddedFont(data: Uint8Array, partName = ''): UnwrappedFont {
  try {
    if (isSfnt(data)) return finish(data, 'sfnt');
    if (/\.odttf$/i.test(partName)) {
      const key = odttfKey(partName.split('/').pop() ?? '');
      if (key && data.length > 32) {
        const b = data.slice();
        for (let i = 0; i < 32; i++) b[i] ^= key[i % 16];
        if (isSfnt(b)) return finish(b, 'odttf');
      }
    }
    // Embedded OpenType: little-endian header, MagicNumber 0x504C at offset 34
    if (data.length >= 82 && le16(data, 34) === 0x504c) {
      const eotSize = le32(data, 0); const fontSize = le32(data, 4); const flags = le32(data, 12);
      const italic = data[27] === 1; const weight = le32(data, 28); const fsType = le16(data, 32);
      let family: string | undefined;
      const famLen = le16(data, 82);
      if (84 + famLen <= data.length) {
        let s = '';
        for (let k = 0; k + 1 < famLen; k += 2) s += String.fromCharCode(le16(data, 84 + k));
        family = s.trim() || undefined;
      }
      const header = { fsType, family, weight, italic };
      if (embeddingOf(fsType) === 'restricted') {
        return { fsType, embedding: 'restricted', family, weight, italic, source: 'eot', reason: 'the font is marked "restricted license embedding": it is not extracted' };
      }
      const end = Math.min(eotSize || data.length, data.length);
      const start = end - fontSize;
      if (fontSize <= 0 || start < 82) throw new MtxError('EOT: font data out of range');
      let font = data.slice(start, end);
      if (flags & 0x10000000) for (let i = 0; i < font.length; i++) font[i] ^= 0x50;
      if (flags & 0x00000004) return finish(mtxToTtf(font), 'eot-mtx', header);
      if (!isSfnt(font)) throw new MtxError('EOT: the font data is not TrueType');
      return finish(font, 'eot', header);
    }
    return { fsType: 0, embedding: 'installable', source: 'sfnt', reason: 'not a font format Plota reads (EOT, ODTTF or TrueType)' };
  } catch (e) {
    return { fsType: 0, embedding: 'installable', source: 'eot', reason: `could not be decoded (${(e as Error).message})` };
  }
}

// ───────────────────────────────────────────────── metrics for measuring
export interface SfntMetrics {
  unitsPerEm: number;
  /** first-baseline ascent PowerPoint uses (em): hhea ascender, or OS/2 typo when USE_TYPO_METRICS */
  ascent: number;
  /** advance of a code point in em, undefined when the font has no glyph */
  advance(cp: number): number | undefined;
}

/** Read the metrics needed to measure text in an sfnt (cmap format 4/12 + hmtx). */
export function sfntMetrics(b: Uint8Array): SfntMetrics | undefined {
  const t = sfntTables(b);
  const head = t.get('head'); const hhea = t.get('hhea'); const hmtx = t.get('hmtx'); const cmap = t.get('cmap');
  if (!head || !hhea || !hmtx || !cmap) return undefined;
  const upm = be16(b, head[0] + 18) || 1000;
  const s16 = (o: number) => { const v = be16(b, o); return v & 0x8000 ? v - 0x10000 : v; };
  let ascent = s16(hhea[0] + 4) / upm;
  const os2 = t.get('OS/2');
  if (os2 && os2[1] >= 78) {
    const fsSel = be16(b, os2[0] + 62);
    if (fsSel & 0x80) ascent = s16(os2[0] + 68) / upm;
    else ascent = Math.max(ascent, be16(b, os2[0] + 74) / upm);
  }
  const nH = be16(b, hhea[0] + 34);
  const adv = (g: number) => be16(b, hmtx[0] + 4 * Math.min(g, nH - 1));
  // pick a Unicode subtable
  const [co] = cmap;
  const nSub = be16(b, co + 2);
  let sub = -1; let best = -1;
  for (let i = 0; i < nSub; i++) {
    const r = co + 4 + i * 8;
    const pid = be16(b, r); const eid = be16(b, r + 2); const off = co + be32(b, r + 4);
    const fmt = be16(b, off);
    const rank = fmt === 12 && (pid === 3 && eid === 10 || pid === 0) ? 3 : fmt === 4 && (pid === 3 && eid === 1 || pid === 0) ? 2 : 0;
    if (rank > best) { best = rank; sub = off; }
  }
  if (sub < 0 || best <= 0) return undefined;
  const fmt = be16(b, sub);
  const glyphOf = (cp: number): number => {
    if (fmt === 4) {
      if (cp > 0xffff) return 0;
      const segX2 = be16(b, sub + 6);
      const ends = sub + 14; const starts = ends + segX2 + 2; const deltas = starts + segX2; const ranges = deltas + segX2;
      for (let i = 0; i < segX2; i += 2) {
        const end = be16(b, ends + i);
        if (cp > end) continue;
        const start = be16(b, starts + i);
        if (cp < start) return 0;
        const delta = be16(b, deltas + i); const ro = be16(b, ranges + i);
        if (!ro) return (cp + delta) & 0xffff;
        const gi = be16(b, ranges + i + ro + 2 * (cp - start));
        return gi ? (gi + delta) & 0xffff : 0;
      }
      return 0;
    }
    const n = be32(b, sub + 12);
    for (let i = 0; i < n; i++) {
      const r = sub + 16 + i * 12;
      const s = be32(b, r); const e = be32(b, r + 4);
      if (cp >= s && cp <= e) return be32(b, r + 8) + (cp - s);
    }
    return 0;
  };
  const cache = new Map<number, number | undefined>();
  return {
    unitsPerEm: upm,
    ascent,
    advance(cp: number) {
      if (cache.has(cp)) return cache.get(cp);
      const g = glyphOf(cp);
      const v = g ? adv(g) / upm : undefined;
      cache.set(cp, v);
      return v;
    },
  };
}
