/**
 * MicroType Express (MTX) decompression: the compressed font data inside an
 * Embedded OpenType (.eot / PowerPoint `.fntdata`) file, back to a TrueType font.
 *
 * Written from the W3C member submission "MicroType Express (MTX) Font Format"
 * (2008, https://www.w3.org/Submission/MTX/), which documents the format and
 * its decoder: an MTX file is three LZCOMP-compressed blocks —
 *
 *   1. the font in Compact Table Format (CTF): every table as in the TrueType
 *      file, except `glyf` (compact glyph records), `loca` (absent: rebuilt),
 *      `cvt ` (delta-coded) and `hdmx`/`VDMX` (bit-coded predictions);
 *   2. the glyph programs' initial push data (255SHORT values with hop codes);
 *   3. the rest of the glyph programs (raw instructions);
 *
 * and LZCOMP is LZ77 over three adaptive Huffman models, with an optional
 * run-length layer. The rebuilt font drops `hdmx` and `VDMX` (device metrics
 * every renderer recomputes) and any `DSIG` (the bytes changed).
 *
 * Every read is bounds-checked; a malformed file throws `MtxError` (the caller
 * falls back to the font's name as it does for any font it lacks).
 */

export class MtxError extends Error {}

// ───────────────────────────────────────────────── bit input (MSB first)
class Bits {
  private pos = 0;
  private count = 0;
  private buf = 0;
  private readonly b: Uint8Array;
  constructor(b: Uint8Array) { this.b = b; }
  bit(): number {
    if (this.count-- === 0) {
      if (this.pos >= this.b.length) throw new MtxError('LZCOMP: unexpected end of data');
      this.buf = this.b[this.pos++];
      this.count = 7;
    }
    this.buf = (this.buf << 1) & 0x1ff;
    return this.buf & 0x100 ? 1 : 0;
  }
  value(n: number): number {
    let v = 0;
    for (let i = 0; i < n; i++) v = v * 2 + this.bit();
    return v;
  }
}

// ───────────────────────────────────────────────── adaptive Huffman model
const ROOT = 1;

class AHuff {
  private readonly up: Int32Array;
  private readonly left: Int32Array;
  private readonly right: Int32Array;
  private readonly code: Int32Array;
  private readonly weight: Float64Array;
  private readonly index: Int32Array;
  private readonly bits: Bits;

  constructor(bits: Bits, range: number) {
    this.bits = bits;
    const n = 2 * range;
    this.up = new Int32Array(n); this.left = new Int32Array(n); this.right = new Int32Array(n);
    this.code = new Int32Array(n); this.weight = new Float64Array(n); this.index = new Int32Array(range);
    this.weight[0] = -1;
    for (let i = 2; i < n; i++) { this.up[i] = i >> 1; this.weight[i] = 1; }
    for (let i = 1; i < range; i++) { this.left[i] = 2 * i; this.right[i] = 2 * i + 1; }
    for (let i = 0; i < range; i++) {
      this.code[i] = -1;
      this.code[range + i] = i; this.left[range + i] = -1; this.right[range + i] = -1;
      this.index[i] = range + i;
    }
    this.initWeight(ROOT);
    if (range > 256 && range < 512) {
      // the symbol model starts biased towards the two shortest copies and the one-byte copies
      this.update(this.index[256]);
      this.update(this.index[257]);
      for (let i = 0; i < 12; i++) this.update(this.index[range - 3]);
      for (let i = 0; i < 6; i++) this.update(this.index[range - 2]);
    } else {
      for (let j = 0; j < 2; j++) for (let i = 0; i < range; i++) this.update(this.index[i]);
    }
  }

  private initWeight(a: number): number {
    if (this.code[a] < 0) this.weight[a] = this.initWeight(this.left[a]) + this.initWeight(this.right[a]);
    return this.weight[a];
  }

  private swap(a: number, b: number): void {
    const { up, left, right, code, weight, index } = this;
    const upa = up[a]; const upb = up[b];
    let t = left[a]; left[a] = left[b]; left[b] = t;
    t = right[a]; right[a] = right[b]; right[b] = t;
    t = code[a]; code[a] = code[b]; code[b] = t;
    t = weight[a]; weight[a] = weight[b]; weight[b] = t;
    up[a] = upa; up[b] = upb;
    for (const x of [a, b]) {
      if (code[x] < 0) { up[left[x]] = x; up[right[x]] = x; }
      else index[code[x]] = x;
    }
  }

  private update(a: number): void {
    const { weight, up } = this;
    for (; a !== ROOT; a = up[a]) {
      const w = weight[a];
      let b = a - 1;
      if (weight[b] === w) {
        do { b--; } while (weight[b] === w);
        b++;
        if (b > ROOT) { this.swap(a, b); a = b; }
      }
      weight[a] = w + 1;
    }
    weight[a]++;
  }

  read(): number {
    let a = ROOT;
    let sym: number;
    do {
      a = this.bits.bit() ? this.right[a] : this.left[a];
      if (a < 0 || a >= this.code.length) throw new MtxError('LZCOMP: bad Huffman code');
      sym = this.code[a];
    } while (sym < 0);
    this.update(a);
    return sym;
  }
}

// ───────────────────────────────────────────────── LZCOMP
const PRELOAD = 2 * 32 * 96 + 4 * 256;
const MAX_2BYTE_DIST = 512;
/** refuse to inflate a block past this (a font, not an archive) */
const MAX_OUT = 64 * 1024 * 1024;

/** Decompress one LZCOMP block. */
export function lzcompDecompress(data: Uint8Array): Uint8Array {
  const bits = new Bits(data);
  const runLength = bits.bit() === 1;
  const dist = new AHuff(bits, 8);
  const len = new AHuff(bits, 8);
  const outLen = bits.value(24);
  if (outLen > MAX_OUT) throw new MtxError('LZCOMP: block too large');
  let ranges = 1;
  while (1 + (1 << (3 * ranges)) - 1 < outLen) ranges++;
  const DUP2 = 256 + 8 * ranges; const DUP4 = DUP2 + 1; const DUP6 = DUP4 + 1;
  const sym = new AHuff(bits, DUP6 + 1);

  const win = new Uint8Array(PRELOAD + outLen);
  let i = 0;
  for (let k = 0; k < 32; k++) for (let j = 0; j < 96; j++) { win[i++] = k; win[i++] = j; }
  for (let j = 0; i < PRELOAD && j < 256; j++) { win[i++] = j; win[i++] = j; win[i++] = j; win[i++] = j; }

  // the run-length layer, applied to bytes as they leave the window
  let out = new Uint8Array(runLength ? Math.max(1024, outLen * 2) : outLen);
  let n = 0;
  let state = 100; let escape = 0; let count = 0;
  const emit = (v: number): void => {
    if (!runLength) { out[n++] = v; return; }
    const need = (k: number) => {
      if (n + k > MAX_OUT) throw new MtxError('LZCOMP: run-length output too large');
      if (n + k > out.length) { const o = new Uint8Array(Math.max(out.length * 2, n + k)); o.set(out); out = o; }
    };
    if (state === 0) {
      if (v === escape) state = 1;
      else { need(1); out[n++] = v; }
    } else if (state === 1) {
      count = v;
      if (count === 0) { need(1); out[n++] = escape; state = 0; } else state = 2;
    } else if (state === 2) {
      need(count);
      out.fill(v, n, n + count); n += count;
      state = 0;
    } else { escape = v; state = 0; }
  };

  let pos = 0;
  const base = PRELOAD;
  while (pos < outLen) {
    const s = sym.read();
    if (s < 256 || s === DUP2 || s === DUP4 || s === DUP6) {
      const v = s < 256 ? s : win[base + pos - (s === DUP2 ? 2 : s === DUP4 ? 4 : 6)];
      win[base + pos++] = v;
      emit(v);
      continue;
    }
    // copy item: the symbol carries the distance's symbol count and the length's first 3 bits
    let bitsv = s - 256;
    const nRanges = Math.floor(bitsv / 8) + 1;
    bitsv %= 8;
    let length = 0;
    for (;;) {
      const done = (bitsv & 4) === 0;
      length = length * 4 + (bitsv & 3);
      if (done) break;
      bitsv = len.read();
    }
    length += 2;
    let distance = 0;
    for (let r = 0; r < nRanges; r++) distance = distance * 8 + dist.read();
    distance += 1;
    if (distance >= MAX_2BYTE_DIST) length++;
    const start = pos - distance - length + 1;
    if (base + start < 0 || pos + length > outLen) throw new MtxError('LZCOMP: copy out of range');
    for (let j = 0; j < length; j++) {
      const v = win[base + start + j];
      win[base + pos++] = v;
      emit(v);
    }
  }
  return runLength ? out.subarray(0, n) : out;
}

// ───────────────────────────────────────────────── byte readers
class Reader {
  pos = 0;
  readonly b: Uint8Array;
  readonly what: string;
  constructor(b: Uint8Array, what: string) { this.b = b; this.what = what; }
  private need(k: number): void { if (this.pos + k > this.b.length) throw new MtxError(`MTX: ${this.what} ends early`); }
  u8(): number { this.need(1); return this.b[this.pos++]; }
  u16(): number { this.need(2); const v = (this.b[this.pos] << 8) | this.b[this.pos + 1]; this.pos += 2; return v; }
  i16(): number { const v = this.u16(); return v & 0x8000 ? v - 0x10000 : v; }
  bytes(k: number): Uint8Array { this.need(k); const v = this.b.subarray(this.pos, this.pos + k); this.pos += k; return v; }
  /** 255USHORT */
  u255(): number {
    const c = this.u8();
    if (c === 253) return this.u16();
    if (c === 255) return 253 + this.u8();
    if (c === 254) return 506 + this.u8();
    return c;
  }
  /** 255SHORT */
  s255(): number {
    let c = this.u8();
    if (c === 253) { const v = this.u16(); return v & 0x8000 ? v - 0x10000 : v; }
    let sign = 1;
    if (c === 250) { sign = -1; c = this.u8(); }
    const v = c === 255 ? 250 + this.u8() : c === 254 ? 500 + this.u8() : c;
    return v * sign;
  }
}

class Writer {
  private a = new Uint8Array(4096);
  n = 0;
  private grow(k: number): void {
    if (this.n + k <= this.a.length) return;
    const o = new Uint8Array(Math.max(this.a.length * 2, this.n + k)); o.set(this.a.subarray(0, this.n)); this.a = o;
  }
  u8(v: number): void { this.grow(1); this.a[this.n++] = v & 255; }
  u16(v: number): void { this.grow(2); this.a[this.n++] = (v >> 8) & 255; this.a[this.n++] = v & 255; }
  u32(v: number): void { this.u16((v >>> 16) & 0xffff); this.u16(v & 0xffff); }
  bytes(b: Uint8Array): void { this.grow(b.length); this.a.set(b, this.n); this.n += b.length; }
  pad4(): void { while (this.n % 4) this.u8(0); }
  done(): Uint8Array { return this.a.slice(0, this.n); }
}

// ───────────────────────────────────────────────── CTF glyph records
/** WOFF2 / MTX triplet: the point's (dx, dy) from its flag byte and extra bytes. */
function triplet(flag: number, r: Reader): [number, number] {
  const sgn = (f: number, v: number) => (f & 1 ? v : -v);
  if (flag < 10) return [0, sgn(flag, ((flag & 14) << 7) + r.u8())];
  if (flag < 20) return [sgn(flag, (((flag - 10) & 14) << 7) + r.u8()), 0];
  if (flag < 84) {
    const b0 = flag - 20; const b1 = r.u8();
    return [sgn(flag, 1 + (b0 & 0x30) + (b1 >> 4)), sgn(flag >> 1, 1 + ((b0 & 0x0c) << 2) + (b1 & 0x0f))];
  }
  if (flag < 120) {
    const b0 = flag - 84; const x = r.u8(); const y = r.u8();
    return [sgn(flag, 1 + ((Math.floor(b0 / 12)) << 8) + x), sgn(flag >> 1, 1 + (((b0 % 12) >> 2) << 8) + y)];
  }
  if (flag < 124) {
    const b1 = r.u8(); const b2 = r.u8(); const b3 = r.u8();
    return [sgn(flag, (b1 << 4) + (b2 >> 4)), sgn(flag >> 1, ((b2 & 0x0f) << 8) + b3)];
  }
  const b1 = r.u8(); const b2 = r.u8(); const b3 = r.u8(); const b4 = r.u8();
  return [sgn(flag, (b1 << 8) + b2), sgn(flag >> 1, (b3 << 8) + b4)];
}

/** Initial push data of one glyph program (hop codes expanded). */
function pushData(r: Reader, count: number): number[] {
  const v: number[] = [];
  while (v.length < count) {
    const c = r.b[r.pos];
    if (c === 251 || c === 252) {
      if (v.length < 2) throw new MtxError('MTX: hop code at the start of push data');
      r.pos++;
      const a = v[v.length - 2];
      v.push(a, r.s255(), a);
      if (c === 252) v.push(r.s255(), a);
    } else v.push(r.s255());
  }
  if (v.length !== count) throw new MtxError('MTX: push data overruns its count');
  return v;
}

/** TrueType instructions that push `values` (PUSHB/PUSHW, NPUSHB/NPUSHW for long runs). */
function pushInstructions(values: number[], w: Writer): void {
  let i = 0;
  while (i < values.length) {
    const byte = values[i] >= 0 && values[i] <= 255;
    let j = i;
    while (j < values.length && j - i < 255 && (values[j] >= 0 && values[j] <= 255) === byte) j++;
    const n = j - i;
    if (n <= 8) w.u8((byte ? 0xb0 : 0xb8) + n - 1);
    else { w.u8(byte ? 0x40 : 0x41); w.u8(n); }
    for (let k = i; k < j; k++) { if (byte) w.u8(values[k]); else w.u16(values[k] & 0xffff); }
    i = j;
  }
}

interface Streams { glyf: Reader; push: Reader; code: Reader }

/** The instructions of one glyph: its push data turned back into PUSH opcodes, then its code. */
function program(s: Streams): Uint8Array {
  const pushCount = s.glyf.u255();
  const codeSize = s.glyf.u255();
  const w = new Writer();
  pushInstructions(pushData(s.push, pushCount), w);
  w.bytes(s.code.bytes(codeSize));
  return w.done();
}

function simpleGlyph(s: Streams, nContours: number, bbox: number[] | null): Uint8Array {
  const r = s.glyf;
  const ends: number[] = [];
  let last = -1;
  for (let i = 0; i < nContours; i++) {
    const v = r.u255();
    last = i === 0 ? v : last + v;
    ends.push(last);
  }
  const nPoints = last + 1;
  if (nPoints < 0 || nPoints > 0xffff) throw new MtxError('MTX: bad point count');
  const flags = r.bytes(nPoints);
  const xs = new Int32Array(nPoints); const ys = new Int32Array(nPoints);
  let x = 0; let y = 0;
  for (let i = 0; i < nPoints; i++) {
    const [dx, dy] = triplet(flags[i] & 0x7f, r);
    x += dx; y += dy; xs[i] = x; ys[i] = y;
  }
  const ins = program(s);
  let box = bbox;
  if (!box) {
    let x0 = 0x7fffffff, y0 = 0x7fffffff, x1 = -0x7fffffff, y1 = -0x7fffffff;
    for (let i = 0; i < nPoints; i++) { x0 = Math.min(x0, xs[i]); x1 = Math.max(x1, xs[i]); y0 = Math.min(y0, ys[i]); y1 = Math.max(y1, ys[i]); }
    box = nPoints ? [x0, y0, x1, y1] : [0, 0, 0, 0];
  }
  const w = new Writer();
  w.u16(nContours); for (const v of box) w.u16(v & 0xffff);
  for (const e of ends) w.u16(e);
  w.u16(ins.length); w.bytes(ins);
  // flags with short-vector forms; coordinates as deltas
  const fx: number[] = []; const fyb: number[] = [];
  const xb = new Writer(); const yb = new Writer();
  let px = 0; let py = 0;
  for (let i = 0; i < nPoints; i++) {
    let f = flags[i] & 0x80 ? 0 : 1;
    const dx = xs[i] - px; const dy = ys[i] - py; px = xs[i]; py = ys[i];
    if (dx === 0) f |= 0x10;
    else if (dx > -256 && dx < 256) { f |= 0x02 | (dx > 0 ? 0x10 : 0); xb.u8(Math.abs(dx)); }
    else xb.u16(dx & 0xffff);
    if (dy === 0) f |= 0x20;
    else if (dy > -256 && dy < 256) { f |= 0x04 | (dy > 0 ? 0x20 : 0); yb.u8(Math.abs(dy)); }
    else yb.u16(dy & 0xffff);
    fx.push(f);
  }
  void fyb;
  // run-length the flags (REPEAT_FLAG)
  for (let i = 0; i < fx.length;) {
    let j = i + 1;
    while (j < fx.length && fx[j] === fx[i] && j - i <= 255) j++;
    const rep = j - i - 1;
    if (rep >= 2) { w.u8(fx[i] | 0x08); w.u8(rep); i = j; } else { w.u8(fx[i]); i++; }
  }
  w.bytes(xb.done()); w.bytes(yb.done());
  return w.done();
}

function compositeGlyph(s: Streams): Uint8Array {
  const r = s.glyf;
  const box = [r.i16(), r.i16(), r.i16(), r.i16()];
  const w = new Writer();
  w.u16(0xffff); for (const v of box) w.u16(v & 0xffff);
  let flags = 0;
  let instr = false;
  do {
    flags = r.u16();
    w.u16(flags); w.u16(r.u16());
    w.bytes(r.bytes(flags & 0x0001 ? 4 : 2));
    if (flags & 0x0008) w.bytes(r.bytes(2));
    else if (flags & 0x0040) w.bytes(r.bytes(4));
    else if (flags & 0x0080) w.bytes(r.bytes(8));
    if (flags & 0x0100) instr = true;
  } while (flags & 0x0020);
  if (instr) { const ins = program(s); w.u16(ins.length); w.bytes(ins); }
  return w.done();
}

// ───────────────────────────────────────────────── the font
interface Table { tag: string; data: Uint8Array }

const tagOf = (b: Uint8Array, o: number) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
const u16 = (b: Uint8Array, o: number) => (b[o] << 8) | b[o + 1];
const u32 = (b: Uint8Array, o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;

function checksum(b: Uint8Array): number {
  let s = 0;
  const n = b.length;
  for (let i = 0; i < n; i += 4) s = (s + (((b[i] << 24) | ((b[i + 1] ?? 0) << 16) | ((b[i + 2] ?? 0) << 8) | (b[i + 3] ?? 0)) >>> 0)) >>> 0;
  return s;
}

/** Write an sfnt from its tables (sorted, checksummed, `head.checkSumAdjustment` set). */
export function buildSfnt(tables: Table[], version = 0x00010000): Uint8Array {
  const ts = [...tables].sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));
  const n = ts.length;
  let es = 0; while ((1 << (es + 1)) <= n) es++;
  const w = new Writer();
  w.u32(version); w.u16(n); w.u16((1 << es) * 16); w.u16(es); w.u16(n * 16 - (1 << es) * 16);
  let off = 12 + 16 * n;
  const heads: number[] = [];
  for (const t of ts) {
    if (t.tag === 'head' && t.data.length >= 12) { t.data = t.data.slice(); t.data.set([0, 0, 0, 0], 8); }
    w.bytes(new TextEncoder().encode(t.tag)); w.u32(checksum(t.data)); w.u32(off); w.u32(t.data.length);
    heads.push(off);
    off += (t.data.length + 3) & ~3;
  }
  for (const t of ts) { w.bytes(t.data); w.pad4(); }
  const out = w.done();
  const hi = ts.findIndex((t) => t.tag === 'head');
  if (hi >= 0) {
    const adj = (0xb1b0afba - checksum(out)) >>> 0;
    const o = heads[hi] + 8;
    out[o] = adj >>> 24; out[o + 1] = (adj >>> 16) & 255; out[o + 2] = (adj >>> 8) & 255; out[o + 3] = adj & 255;
  }
  return out;
}

/** CTF (block 1) + push data (block 2) + code (block 3) → TrueType. */
export function ctfToTtf(ctf: Uint8Array, push: Uint8Array, code: Uint8Array): Uint8Array {
  if (ctf.length < 12) throw new MtxError('MTX: font block too short');
  const version = u32(ctf, 0);
  const n = u16(ctf, 4);
  if (12 + n * 16 > ctf.length) throw new MtxError('MTX: bad table directory');
  const raw = new Map<string, Uint8Array>();
  for (let i = 0; i < n; i++) {
    const o = 12 + i * 16;
    const tag = tagOf(ctf, o); const off = u32(ctf, o + 8); const len = u32(ctf, o + 12);
    if (off + len > ctf.length) throw new MtxError(`MTX: table ${tag} out of range`);
    raw.set(tag, ctf.subarray(off, off + len));
  }
  const head = raw.get('head'); const maxp = raw.get('maxp'); const glyfC = raw.get('glyf');
  const tables: Table[] = [];
  for (const [tag, data] of raw) {
    if (tag === 'glyf' || tag === 'loca' || tag === 'hdmx' || tag === 'VDMX' || tag === 'DSIG' || tag === 'cvt ' || tag === 'head') continue;
    tables.push({ tag, data: data.slice() });
  }
  const cvt = raw.get('cvt ');
  if (cvt && cvt.length >= 2) {
    const r = new Reader(cvt, 'cvt');
    const count = r.u16();
    const w = new Writer();
    let v = 0;
    for (let i = 0; i < count; i++) {
      const c = r.u8();
      let d: number;
      if (c < 238) d = c;
      else if (c >= 248) d = 238 * (c - 247) + r.u8();
      else if (c >= 239) d = -(238 * (c - 239) + r.u8());
      else d = r.i16();
      v = (v + d) & 0xffff;
      w.u16(v);
    }
    tables.push({ tag: 'cvt ', data: w.done() });
  }
  if (!head) throw new MtxError('MTX: no head table');
  const headOut = head.slice();
  if (glyfC && maxp && maxp.length >= 6) {
    const numGlyphs = u16(maxp, 4);
    const s: Streams = { glyf: new Reader(glyfC, 'glyf'), push: new Reader(push, 'push data'), code: new Reader(code, 'instructions') };
    const glyf = new Writer();
    const loca: number[] = [0];
    for (let g = 0; g < numGlyphs; g++) {
      const nc = s.glyf.i16();
      let data: Uint8Array | undefined;
      if (nc === -1) data = compositeGlyph(s);
      else if (nc === 0x7fff) {
        const real = s.glyf.i16();
        const box = [s.glyf.i16(), s.glyf.i16(), s.glyf.i16(), s.glyf.i16()];
        data = simpleGlyph(s, real, box);
      } else if (nc > 0) data = simpleGlyph(s, nc, null);
      else if (nc < 0) throw new MtxError(`MTX: glyph ${g} has ${nc} contours`);
      if (data) { glyf.bytes(data); glyf.pad4(); }
      loca.push(glyf.n);
    }
    const glyfOut = glyf.done();
    const long = glyfOut.length > 0x1fffe;
    const lw = new Writer();
    for (const o of loca) { if (long) lw.u32(o); else lw.u16(o / 2); }
    headOut[50] = 0; headOut[51] = long ? 1 : 0;
    tables.push({ tag: 'glyf', data: glyfOut }, { tag: 'loca', data: lw.done() });
  }
  tables.push({ tag: 'head', data: headOut });
  return buildSfnt(tables, version);
}

const u24 = (b: Uint8Array, o: number) => (b[o] << 16) | (b[o + 1] << 8) | b[o + 2];

/** MicroType Express bytes → TrueType bytes. */
export function mtxToTtf(mtx: Uint8Array): Uint8Array {
  if (mtx.length < 10) throw new MtxError('MTX: too short');
  const off2 = u24(mtx, 4); const off3 = u24(mtx, 7);
  if (!(10 <= off2 && off2 <= off3 && off3 <= mtx.length)) throw new MtxError('MTX: bad block offsets');
  const b1 = lzcompDecompress(mtx.subarray(10, off2));
  const b2 = off3 > off2 ? lzcompDecompress(mtx.subarray(off2, off3)) : new Uint8Array(0);
  const b3 = mtx.length > off3 ? lzcompDecompress(mtx.subarray(off3)) : new Uint8Array(0);
  return ctfToTtf(b1, b2, b3);
}
