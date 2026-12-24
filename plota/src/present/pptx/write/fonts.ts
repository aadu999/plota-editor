/**
 * The document's own fonts (`doc.meta.fonts`, decoded from an imported
 * template) embedded back into the .pptx, so the deck shows in the template's
 * face on a machine that does not have it.
 *
 * PowerPoint keeps embedded fonts as Embedded OpenType parts (`.fntdata`).
 * Each face is written as an uncompressed EOT (version 0x00020001): the
 * header PowerPoint reads (family, style, weight, panose, fsType, Unicode and
 * code-page ranges, checksum) around the TrueType data. The licence is kept:
 * a restricted font never reaches here (the importer does not extract it),
 * and the OS/2 fsType travels in the header unchanged, so a preview & print
 * font stays preview & print in PowerPoint.
 */
import { docFontsOf, type DocFont } from '../../../style/docFonts.ts';
import { embeddingOf, sfntTables } from '../embeddedFont.ts';
import type { Doc } from '../../../engine/types';
import { dataUri } from './xml.ts';

const be16 = (b: Uint8Array, o: number): number => (b[o] << 8) | b[o + 1];
const be32 = (b: Uint8Array, o: number): number => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];

function nameOf(ttf: Uint8Array, id: number): string {
  const t = sfntTables(ttf).get('name');
  if (!t) return '';
  const [off, len] = t;
  const count = be16(ttf, off + 2); const strings = off + be16(ttf, off + 4);
  for (let i = 0; i < count; i++) {
    const r = off + 6 + i * 12;
    if (r + 12 > off + len) break;
    if (be16(ttf, r + 6) !== id || be16(ttf, r) !== 3) continue;
    const l = be16(ttf, r + 8); const so = strings + be16(ttf, r + 10);
    let s = '';
    for (let k = 0; k + 1 < l && so + k + 1 < ttf.length; k += 2) s += String.fromCharCode(be16(ttf, so + k));
    return s;
  }
  return '';
}

/** TrueType bytes → an uncompressed Embedded OpenType. Undefined for a font EOT cannot carry. */
export function ttfToEot(ttf: Uint8Array, o: { family: string; weight: number; italic: boolean }): Uint8Array | undefined {
  const tables = sfntTables(ttf);
  const os2 = tables.get('OS/2'); const head = tables.get('head');
  if (!os2 || !head || os2[1] < 78) return undefined;
  const fsType = be16(ttf, os2[0] + 8);
  if (embeddingOf(fsType) === 'restricted') return undefined;
  const strs = [o.family, nameOf(ttf, 2) || (o.italic ? 'Italic' : 'Regular'), nameOf(ttf, 5), nameOf(ttf, 4) || o.family];
  const enc = strs.map((s) => {
    const b = new Uint8Array(s.length * 2);
    for (let i = 0; i < s.length; i++) { b[i * 2] = s.charCodeAt(i) & 255; b[i * 2 + 1] = s.charCodeAt(i) >> 8; }
    return b;
  });
  // fixed header (82 bytes) + 4 × (padding 2 + size 2 + string) + padding 2 + root string size 2
  const strBytes = enc.reduce((a, b) => a + 2 + b.length, 0) + 2 * (enc.length - 1) + 4;
  const size = 82 + strBytes + ttf.length;
  const out = new Uint8Array(size);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, size, true);
  dv.setUint32(4, ttf.length, true);
  dv.setUint32(8, 0x00020001, true);
  dv.setUint32(12, 0, true);
  out.set(ttf.subarray(os2[0] + 32, os2[0] + 42), 16); // panose
  out[26] = 1; // DEFAULT_CHARSET
  out[27] = o.italic ? 1 : 0;
  dv.setUint32(28, o.weight, true);
  dv.setUint16(32, fsType, true);
  dv.setUint16(34, 0x504C, true);
  for (let i = 0; i < 4; i++) dv.setUint32(36 + i * 4, be32(ttf, os2[0] + 42 + i * 4), true); // ulUnicodeRange1-4
  const v = be16(ttf, os2[0]);
  if (v >= 1 && os2[1] >= 86) for (let i = 0; i < 2; i++) dv.setUint32(52 + i * 4, be32(ttf, os2[0] + 78 + i * 4), true);
  dv.setUint32(60, be32(ttf, head[0] + 8), true); // checkSumAdjustment
  // reserved 64..79 and padding1 80..81 stay zero
  let p = 82;
  enc.forEach((b, i) => {
    if (i > 0) p += 2; // padding before every string after the first
    dv.setUint16(p, b.length, true); p += 2;
    out.set(b, p); p += b.length;
  });
  p += 2; // padding5
  dv.setUint16(p, 0, true); p += 2; // root string size
  out.set(ttf, p);
  return out;
}

export interface EmbedFace { family: string; bold: boolean; italic: boolean; eot: Uint8Array }

/** Every distinct face the pages carry, ready to embed (one per family, bold and italic slot). */
export function documentFaces(docs: Doc[]): EmbedFace[] {
  const seen = new Map<string, EmbedFace>();
  for (const d of docs) {
    for (const f of docFontsOf(d) as DocFont[]) {
      const bold = f.weight >= 600; const italic = f.style === 'italic';
      const key = `${f.family.toLowerCase()}|${bold}|${italic}`;
      if (seen.has(key)) continue;
      const du = dataUri(f.src);
      if (!du) continue;
      const eot = ttfToEot(du.bytes, { family: f.family, weight: f.weight, italic });
      if (eot) seen.set(key, { family: f.family, bold, italic, eot });
    }
  }
  return [...seen.values()];
}
