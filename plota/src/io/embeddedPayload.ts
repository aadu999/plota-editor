/**
 * Lossless diagram metadata embedded inside exported PNG files (and draw.io
 * `mxfile` PNG embeddings), inspired by ArkDraw's `embedded.ts`.
 *
 * - On export (`docToPng`), we inject an uncompressed UTF-8 PNG `iTXt` chunk
 *   with keyword `plota` right after `IHDR` containing the serialized Doc JSON.
 * - On import (`importImageInBrowser` / `importDiagramFromImageNode`), we scan
 *   PNG `iTXt` / `tEXt` / `zTXt` chunks for `plota` or `mxfile` / `mxGraphModel`
 *   BEFORE running the ML Vision + OCR pipeline, so re-opening any Plota or
 *   draw.io PNG recovers the exact editable graph instantaneously.
 */
import type { Doc } from '../engine/types.ts';
import { drawioTextToDiagram } from './importDrawio.ts';
import { importedToDoc } from './importedDiagram.ts';
import { inflateRaw } from './inflateRaw.ts';
import { docToJson, jsonToDiagramFile, jsonToDoc } from './serialize.ts';

export const PLOTA_PNG_KEYWORD = 'plota';
const PNG_SIG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: false });
const latin1 = new TextDecoder('latin1');

// Precompute CRC32 table for PNG chunk checksums.
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(typeBytes: Uint8Array, data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < typeBytes.length; i++) c = CRC_TABLE[(c ^ typeBytes[i]) & 0xff] ^ (c >>> 8);
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function isPngBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 33) return false;
  for (let i = 0; i < 8; i++) if (bytes[i] !== PNG_SIG[i]) return false;
  return true;
}

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = enc.encode(type);
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length, false);
  out.set(typeBytes, 4);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(typeBytes, data), false);
  return out;
}

/** Inject a UTF-8 `iTXt` chunk with keyword `plota` right after `IHDR`. */
export function embedDocInPngBytes(pngBytes: Uint8Array, doc: Doc): Uint8Array {
  if (!isPngBytes(pngBytes)) return pngBytes;
  const json = docToJson(doc, 0);
  const kw = enc.encode(PLOTA_PNG_KEYWORD);
  const text = enc.encode(json);
  // iTXt layout: keyword\0 + compFlag(0) + compMethod(0) + lang\0 + transKey\0 + utf8Text
  const payload = new Uint8Array(kw.length + 5 + text.length);
  payload.set(kw, 0);
  // bytes kw.length .. kw.length+4 are 0 (null, compFlag=0, compMethod=0, empty lang\0, empty trans\0)
  payload.set(text, kw.length + 5);
  const chunk = makeChunk('iTXt', payload);

  // PNG signature (8) + IHDR length(4)+type(4)+data(13)+crc(4) = 33 bytes
  const ihdrLen = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength).getUint32(8, false);
  const insertAt = 8 + 12 + ihdrLen;
  if (insertAt > pngBytes.length) return pngBytes;

  const out = new Uint8Array(pngBytes.length + chunk.length);
  out.set(pngBytes.subarray(0, insertAt), 0);
  out.set(chunk, insertAt);
  out.set(pngBytes.subarray(insertAt), insertAt + chunk.length);
  return out;
}

/** Read all `tEXt`, `zTXt`, and uncompressed `iTXt` chunks from a PNG byte buffer. */
export function readPngTextChunks(bytes: Uint8Array): Array<{ keyword: string; text: string }> {
  if (!isPngBytes(bytes)) return [];
  const out: Array<{ keyword: string; text: string }> = [];
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 8;
  while (pos + 12 <= bytes.length) {
    const len = dv.getUint32(pos, false);
    const type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
    const dataStart = pos + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > bytes.length) break;
    const data = bytes.subarray(dataStart, dataEnd);

    if (type === 'tEXt') {
      const nul = data.indexOf(0);
      if (nul > 0) out.push({ keyword: latin1.decode(data.subarray(0, nul)), text: latin1.decode(data.subarray(nul + 1)) });
    } else if (type === 'iTXt') {
      const nul = data.indexOf(0);
      if (nul > 0 && nul + 3 < data.length) {
        const keyword = latin1.decode(data.subarray(0, nul));
        const compFlag = data[nul + 1];
        const langEnd = data.indexOf(0, nul + 3);
        const transEnd = langEnd >= 0 ? data.indexOf(0, langEnd + 1) : -1;
        if (transEnd >= 0) {
          const body = data.subarray(transEnd + 1);
          if (compFlag === 0) {
            out.push({ keyword, text: dec.decode(body) });
          } else if (compFlag === 1 && body.length > 6) {
            // zlib header (2 bytes) + raw deflate + adler32 (4 bytes)
            try {
              const raw = inflateRaw(body.subarray(2, body.length - 4));
              out.push({ keyword, text: dec.decode(raw) });
            } catch { /* skip corrupt compressed chunk */ }
          }
        }
      }
    } else if (type === 'zTXt') {
      const nul = data.indexOf(0);
      if (nul > 0 && nul + 2 < data.length && data[nul + 1] === 0 && data.length > nul + 8) {
        try {
          const raw = inflateRaw(data.subarray(nul + 4, data.length - 4));
          out.push({ keyword: latin1.decode(data.subarray(0, nul)), text: latin1.decode(raw) });
        } catch { /* skip */ }
      }
    }

    if (type === 'IEND') break;
    pos = dataEnd + 4;
  }
  return out;
}

function decodeMxPayload(raw: string): string | null {
  let s = raw.trim();
  if (!s) return null;
  if (/^%3C/i.test(s)) {
    try { s = decodeURIComponent(s); } catch { /* keep */ }
  }
  if (/^\s*</.test(s)) return s;
  return null;
}

/**
 * Try to extract a lossless embedded Plota Doc (or draw.io mxfile) from PNG bytes.
 * Returns null for ordinary raster images so the caller falls through to Vision.
 */
export async function extractEmbeddedDocFromImageBytes(bytes: Uint8Array): Promise<Doc | null> {
  if (!isPngBytes(bytes)) return null;
  const chunks = readPngTextChunks(bytes);
  const plotaChunk = chunks.find((c) => c.keyword === PLOTA_PNG_KEYWORD);
  if (plotaChunk) {
    try {
      const trimmed = plotaChunk.text.trim();
      if (trimmed.includes('"pages"')) {
        const fileRes = jsonToDiagramFile(trimmed);
        if (fileRes.ok && fileRes.file.pages[0]?.doc) return fileRes.file.pages[0].doc;
      }
      const docRes = jsonToDoc(trimmed);
      if (docRes.ok) return docRes.doc;
    } catch { /* fall through */ }
  }
  const mxChunk = chunks.find((c) => c.keyword === 'mxfile' || c.keyword === 'mxGraphModel');
  if (mxChunk) {
    const xml = decodeMxPayload(mxChunk.text);
    if (xml) {
      const res = await drawioTextToDiagram(xml);
      if (res.ok) return importedToDoc(res.diagram);
    }
  }
  return null;
}
