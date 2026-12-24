/**
 * Minimal raw-DEFLATE (RFC 1951) decoder.
 *
 * draw.io stores `<diagram>` payloads as deflate-raw → base64 → URI-encode.
 * The browser can do the first step with `DecompressionStream('deflate-raw')`,
 * but that API does not exist under `node --test` (and not in older Safari),
 * so this pure-TS fallback keeps the whole path testable without adding pako.
 */

class BitReader {
  private pos = 0;
  private bit = 0;
  private readonly data: Uint8Array;

  constructor(data: Uint8Array) { this.data = data; }

  bits(count: number): number {
    let out = 0;
    for (let i = 0; i < count; i += 1) {
      if (this.pos >= this.data.length) throw new Error('deflate: out of input');
      out |= ((this.data[this.pos] >> this.bit) & 1) << i;
      this.bit += 1;
      if (this.bit === 8) { this.bit = 0; this.pos += 1; }
    }
    return out;
  }

  align(): void { if (this.bit) { this.bit = 0; this.pos += 1; } }

  bytes(count: number): Uint8Array {
    if (this.pos + count > this.data.length) throw new Error('deflate: out of input');
    const out = this.data.subarray(this.pos, this.pos + count);
    this.pos += count;
    return out;
  }
}

interface Huffman { counts: Int32Array; symbols: Int32Array }

function buildHuffman(lengths: Uint8Array): Huffman {
  const counts = new Int32Array(16);
  for (const len of lengths) counts[len] += 1;
  counts[0] = 0;
  const offsets = new Int32Array(16);
  for (let i = 1; i < 16; i += 1) offsets[i] = offsets[i - 1] + counts[i - 1];
  const symbols = new Int32Array(lengths.length);
  for (let sym = 0; sym < lengths.length; sym += 1) {
    if (lengths[sym]) symbols[offsets[lengths[sym]]++] = sym;
  }
  return { counts, symbols };
}

function decodeSymbol(reader: BitReader, table: Huffman): number {
  let code = 0;
  let first = 0;
  let index = 0;
  for (let len = 1; len < 16; len += 1) {
    code |= reader.bits(1);
    const count = table.counts[len];
    if (code - first < count) return table.symbols[index + (code - first)];
    index += count;
    first = (first + count) << 1;
    code <<= 1;
  }
  throw new Error('deflate: bad code');
}

const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CLEN_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

let fixedLit: Huffman | null = null;
let fixedDist: Huffman | null = null;
function fixedTables(): [Huffman, Huffman] {
  if (!fixedLit || !fixedDist) {
    const lit = new Uint8Array(288);
    lit.fill(8, 0, 144); lit.fill(9, 144, 256); lit.fill(7, 256, 280); lit.fill(8, 280, 288);
    fixedLit = buildHuffman(lit);
    fixedDist = buildHuffman(new Uint8Array(30).fill(5));
  }
  return [fixedLit, fixedDist];
}

/** Inflate a raw DEFLATE stream (no zlib/gzip header). Throws on bad input. */
export function inflateRaw(input: Uint8Array): Uint8Array {
  const reader = new BitReader(input);
  let out = new Uint8Array(Math.max(1024, input.length * 4));
  let len = 0;
  const push = (byte: number): void => {
    if (len === out.length) {
      const grown = new Uint8Array(out.length * 2);
      grown.set(out);
      out = grown;
    }
    out[len++] = byte;
  };

  for (;;) {
    const final = reader.bits(1);
    const type = reader.bits(2);
    if (type === 0) {
      reader.align();
      const header = reader.bytes(4);
      const count = header[0] | (header[1] << 8);
      for (const byte of reader.bytes(count)) push(byte);
    } else if (type === 1 || type === 2) {
      let lit: Huffman;
      let dist: Huffman;
      if (type === 1) {
        [lit, dist] = fixedTables();
      } else {
        const hlit = reader.bits(5) + 257;
        const hdist = reader.bits(5) + 1;
        const hclen = reader.bits(4) + 4;
        const clen = new Uint8Array(19);
        for (let i = 0; i < hclen; i += 1) clen[CLEN_ORDER[i]] = reader.bits(3);
        const clenTable = buildHuffman(clen);
        const lengths = new Uint8Array(hlit + hdist);
        for (let i = 0; i < lengths.length;) {
          const sym = decodeSymbol(reader, clenTable);
          if (sym < 16) { lengths[i++] = sym; continue; }
          let repeat = 0;
          let value = 0;
          if (sym === 16) { value = lengths[i - 1]; repeat = 3 + reader.bits(2); }
          else if (sym === 17) repeat = 3 + reader.bits(3);
          else repeat = 11 + reader.bits(7);
          while (repeat-- > 0 && i < lengths.length) lengths[i++] = value;
        }
        lit = buildHuffman(lengths.subarray(0, hlit));
        dist = buildHuffman(lengths.subarray(hlit));
      }
      for (;;) {
        const sym = decodeSymbol(reader, lit);
        if (sym === 256) break;
        if (sym < 256) { push(sym); continue; }
        const li = sym - 257;
        if (li >= LEN_BASE.length) throw new Error('deflate: bad length symbol');
        const length = LEN_BASE[li] + reader.bits(LEN_EXTRA[li]);
        const di = decodeSymbol(reader, dist);
        const distance = DIST_BASE[di] + reader.bits(DIST_EXTRA[di]);
        if (distance > len) throw new Error('deflate: bad distance');
        for (let i = 0; i < length; i += 1) push(out[len - distance]);
      }
    } else {
      throw new Error('deflate: unknown block type');
    }
    if (final) break;
  }
  return out.subarray(0, len);
}

/** Browser-first raw inflate: `DecompressionStream` when present, else the fallback. */
export async function inflateRawAsync(input: Uint8Array): Promise<Uint8Array> {
  const DS = (globalThis as { DecompressionStream?: new (f: string) => TransformStream }).DecompressionStream;
  if (DS) {
    try {
      const stream = new Blob([input as unknown as BlobPart]).stream().pipeThrough(new DS('deflate-raw'));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    } catch {
      /* fall through to the pure-TS path */
    }
  }
  return inflateRaw(input);
}

/** base64 → bytes, in both the browser and node. */
export function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, '');
  const g = globalThis as { atob?: (s: string) => string; Buffer?: { from(s: string, e: string): Uint8Array } };
  if (typeof g.atob === 'function') {
    const bin = g.atob(clean);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return out;
  }
  if (g.Buffer) return new Uint8Array(g.Buffer.from(clean, 'base64'));
  throw new Error('no base64 decoder available');
}
