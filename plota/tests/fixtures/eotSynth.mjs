/**
 * Synthetic Embedded OpenType files for the font tests: a TrueType font turned
 * into Compact Table Format, LZCOMP-compressed into MicroType Express, and
 * wrapped in an EOT header — the shape PowerPoint writes into ppt/fonts/*.fntdata.
 *
 * An encoder independent of the decoder under test (src/present/pptx/mtx.ts),
 * written from the same W3C MTX submission. The font used is the Inter Display
 * subset the repo already bundles (SIL OFL 1.1, src/style/fonts/LICENSE-Inter.txt).
 */
import { gunzipSync } from 'node:zlib';
import { INTER_TTF_GZ } from '../../src/style/interFontRaster.ts';

export const interTtf = (w = 400) => new Uint8Array(gunzipSync(Buffer.from(INTER_TTF_GZ[w], 'base64')));

const be16 = (b, o) => (b[o] << 8) | b[o + 1];
const be32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const s16 = (b, o) => { const v = be16(b, o); return v & 0x8000 ? v - 0x10000 : v; };

export function tables(b) {
  const out = new Map();
  const n = be16(b, 4);
  for (let i = 0; i < n; i++) {
    const o = 12 + i * 16;
    out.set(String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]), b.subarray(be32(b, o + 8), be32(b, o + 8) + be32(b, o + 12)));
  }
  return out;
}

/** Every glyph of an sfnt, decoded: contours, on-curve flags, absolute points, instructions (composites as their bytes). */
export function glyphs(b) {
  const t = tables(b);
  const long = be16(t.get('head'), 50) === 1;
  const n = be16(t.get('maxp'), 4);
  const loca = t.get('loca'); const glyf = t.get('glyf');
  const out = [];
  for (let g = 0; g < n; g++) {
    const a = long ? be32(loca, 4 * g) : 2 * be16(loca, 2 * g);
    const e = long ? be32(loca, 4 * g + 4) : 2 * be16(loca, 2 * g + 2);
    if (e === a) { out.push({ empty: true }); continue; }
    const p = glyf.subarray(a, e);
    const nc = s16(p, 0);
    const bbox = [s16(p, 2), s16(p, 4), s16(p, 6), s16(p, 8)];
    if (nc < 0) {
      // components up to the end of the last one (padding differs)
      let q = 10; let f;
      do { f = be16(p, q); q += 4 + (f & 1 ? 4 : 2) + (f & 8 ? 2 : f & 0x40 ? 4 : f & 0x80 ? 8 : 0); } while (f & 0x20);
      const ins = f & 0x100 ? [...p.subarray(q + 2, q + 2 + be16(p, q))] : [];
      out.push({ nc, bbox, comps: [...p.subarray(10, q)], ins });
      continue;
    }
    let q = 10; const ends = [];
    for (let i = 0; i < nc; i++) { ends.push(be16(p, q)); q += 2; }
    const il = be16(p, q); q += 2;
    const ins = [...p.subarray(q, q + il)]; q += il;
    const np = nc ? ends[nc - 1] + 1 : 0; const fl = [];
    while (fl.length < np) { const f = p[q++]; fl.push(f); if (f & 8) { const r = p[q++]; for (let k = 0; k < r; k++) fl.push(f); } }
    const xs = []; let x = 0;
    for (const f of fl) { if (f & 2) { const d = p[q++]; x += f & 16 ? d : -d; } else if (!(f & 16)) { x += s16(p, q); q += 2; } xs.push(x); }
    const ys = []; let y = 0;
    for (const f of fl) { if (f & 4) { const d = p[q++]; y += f & 32 ? d : -d; } else if (!(f & 32)) { y += s16(p, q); q += 2; } ys.push(y); }
    out.push({ nc, bbox, ends, ins, on: fl.map((f) => f & 1), xs, ys });
  }
  return out;
}

class Bytes {
  a = [];
  u8(v) { this.a.push(v & 255); }
  u16(v) { this.u8(v >> 8); this.u8(v); }
  u24(v) { this.u8(v >> 16); this.u8(v >> 8); this.u8(v); }
  u32(v) { this.u16(v >>> 16); this.u16(v & 0xffff); }
  le16(v) { this.u8(v); this.u8(v >> 8); }
  le32(v) { this.le16(v & 0xffff); this.le16(v >>> 16); }
  bytes(b) { for (const v of b) this.a.push(v); }
  u255(v) {
    if (v < 253) this.u8(v);
    else if (v < 506) { this.u8(255); this.u8(v - 253); }
    else if (v < 762) { this.u8(254); this.u8(v - 506); }
    else { this.u8(253); this.u16(v); }
  }
  done() { return new Uint8Array(this.a); }
}

/** WOFF2/MTX triplet encoding of one point delta. */
function triplet(dx, dy, on, flags, data) {
  const ax = Math.abs(dx); const ay = Math.abs(dy);
  const xs = dx < 0 ? 0 : 1; const ys = dy < 0 ? 0 : 1; const xy = xs + 2 * ys;
  const oc = on ? 0 : 128;
  if (dx === 0 && ay < 1280) { flags.push(oc + ((ay & 0xf00) >> 7) + ys); data.push(ay & 255); }
  else if (dy === 0 && ax < 1280) { flags.push(oc + 10 + ((ax & 0xf00) >> 7) + xs); data.push(ax & 255); }
  else if (ax < 65 && ay < 65) { flags.push(oc + 20 + ((ax - 1) & 0x30) + (((ay - 1) & 0x30) >> 2) + xy); data.push((((ax - 1) & 15) << 4) | ((ay - 1) & 15)); }
  else if (ax < 769 && ay < 769) { flags.push(oc + 84 + 12 * (((ax - 1) & 0x300) >> 8) + (((ay - 1) & 0x300) >> 6) + xy); data.push((ax - 1) & 255, (ay - 1) & 255); }
  else if (ax < 4096 && ay < 4096) { flags.push(oc + 120 + xy); data.push(ax >> 4, ((ax & 15) << 4) | (ay >> 8), ay & 255); }
  else { flags.push(oc + 124 + xy); data.push(ax >> 8, ax & 255, ay >> 8, ay & 255); }
}

/** TrueType → [CTF font, push data, instructions]. Instructions go to the code stream whole (no push split). */
function toCtf(ttf) {
  const t = tables(ttf);
  const gs = glyphs(ttf);
  const glyf = new Bytes(); const code = new Bytes();
  for (const g of gs) {
    if (g.empty) { glyf.u16(0); continue; }
    if (g.nc < 0) {
      glyf.u16(0xffff); for (const v of g.bbox) glyf.u16(v & 0xffff);
      glyf.bytes(g.comps);
      // WE_HAVE_INSTRUCTIONS on any component → the program follows
      let q = 0; let any = false; let f;
      do { f = (g.comps[q] << 8) | g.comps[q + 1]; if (f & 0x100) any = true; q += 4 + (f & 1 ? 4 : 2) + (f & 8 ? 2 : f & 0x40 ? 4 : f & 0x80 ? 8 : 0); } while (f & 0x20);
      if (any) { glyf.u255(0); glyf.u255(g.ins.length); code.bytes(g.ins); }
      continue;
    }
    const n = g.xs.length;
    const box = n ? [Math.min(...g.xs), Math.min(...g.ys), Math.max(...g.xs), Math.max(...g.ys)] : [0, 0, 0, 0];
    if (box.some((v, i) => v !== g.bbox[i])) { glyf.u16(0x7fff); glyf.u16(g.nc); for (const v of g.bbox) glyf.u16(v & 0xffff); }
    else glyf.u16(g.nc);
    g.ends.forEach((e, i) => glyf.u255(i ? e - g.ends[i - 1] : e));
    const flags = []; const data = [];
    let px = 0; let py = 0;
    for (let i = 0; i < n; i++) { triplet(g.xs[i] - px, g.ys[i] - py, g.on[i], flags, data); px = g.xs[i]; py = g.ys[i]; }
    glyf.bytes(flags); glyf.bytes(data);
    glyf.u255(0); glyf.u255(g.ins.length); code.bytes(g.ins);
  }
  // the CTF sfnt: same tables, glyf compact, loca empty
  const out = [];
  for (const [tag, data] of t) {
    if (tag === 'glyf') out.push([tag, glyf.done()]);
    else if (tag === 'loca') out.push([tag, new Uint8Array(0)]);
    else out.push([tag, data]);
  }
  out.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const w = new Bytes();
  w.u32(0x00010000); w.u16(out.length); w.u16(0); w.u16(0); w.u16(0);
  let off = 12 + 16 * out.length;
  for (const [tag, data] of out) {
    for (const c of tag) w.u8(c.charCodeAt(0));
    w.u32(0); w.u32(data.length ? off : 0); w.u32(data.length);
    off += (data.length + 3) & ~3;
  }
  for (const [, data] of out) { w.bytes(data); while (w.a.length % 4) w.u8(0); }
  return [w.done(), new Uint8Array(0), code.done()];
}

// ───────────────────────────────── LZCOMP encoder (adaptive Huffman, LZ77 copies, one-byte copies)
class BitOut {
  a = []; buf = 0; n = 0;
  bit(v) { this.buf = (this.buf << 1) | (v ? 1 : 0); if (++this.n === 8) { this.a.push(this.buf & 255); this.buf = 0; this.n = 0; } }
  value(v, n) { for (let i = n - 1; i >= 0; i--) this.bit((v >> i) & 1); }
  done() { if (this.n) this.a.push((this.buf << (8 - this.n)) & 255); return new Uint8Array(this.a); }
}

class Model {
  constructor(out, range) {
    this.out = out;
    const n = 2 * range;
    this.up = new Array(n).fill(0); this.left = new Array(n).fill(0); this.right = new Array(n).fill(0);
    this.code = new Array(n).fill(0); this.w = new Array(n).fill(0); this.idx = new Array(range).fill(0);
    this.w[0] = -1;
    for (let i = 2; i < n; i++) { this.up[i] = i >> 1; this.w[i] = 1; }
    for (let i = 1; i < range; i++) { this.left[i] = 2 * i; this.right[i] = 2 * i + 1; }
    for (let i = 0; i < range; i++) { this.code[i] = -1; this.code[range + i] = i; this.left[range + i] = -1; this.right[range + i] = -1; this.idx[i] = range + i; }
    const init = (a) => (this.code[a] < 0 ? (this.w[a] = init(this.left[a]) + init(this.right[a])) : this.w[a]);
    init(1);
    if (range > 256 && range < 512) {
      this.upd(this.idx[256]); this.upd(this.idx[257]);
      for (let i = 0; i < 12; i++) this.upd(this.idx[range - 3]);
      for (let i = 0; i < 6; i++) this.upd(this.idx[range - 2]);
    } else for (let j = 0; j < 2; j++) for (let i = 0; i < range; i++) this.upd(this.idx[i]);
  }
  swap(a, b) {
    const ua = this.up[a]; const ub = this.up[b];
    for (const k of ['left', 'right', 'code', 'w']) { const t = this[k][a]; this[k][a] = this[k][b]; this[k][b] = t; }
    this.up[a] = ua; this.up[b] = ub;
    for (const x of [a, b]) { if (this.code[x] < 0) { this.up[this.left[x]] = x; this.up[this.right[x]] = x; } else this.idx[this.code[x]] = x; }
  }
  upd(a) {
    for (; a !== 1; a = this.up[a]) {
      const wa = this.w[a]; let b = a - 1;
      if (this.w[b] === wa) { do { b--; } while (this.w[b] === wa); b++; if (b > 1) { this.swap(a, b); a = b; } }
      this.w[a] = wa + 1;
    }
    this.w[a]++;
  }
  write(sym) {
    let a = this.idx[sym]; const leaf = a; const path = [];
    do { const up = this.up[a]; path.push(this.right[up] === a ? 1 : 0); a = up; } while (a !== 1);
    for (let i = path.length - 1; i >= 0; i--) this.out.bit(path[i]);
    this.upd(leaf);
  }
}

const bitsUsed = (x) => (x <= 0 ? 1 : 32 - Math.clz32(x));

export function lzcompCompress(data) {
  const out = new BitOut();
  out.bit(0); // no run-length layer
  const dist = new Model(out, 8); const len = new Model(out, 8);
  out.value(data.length, 24);
  let ranges = 1;
  while (1 + (1 << (3 * ranges)) - 1 < data.length) ranges++;
  const DUP2 = 256 + 8 * ranges;
  const sym = new Model(out, DUP2 + 3);
  const heads = new Map();
  const key = (i) => data[i] | (data[i + 1] << 8) | (data[i + 2] << 16);
  const remember = (i) => { if (i + 2 < data.length) { const k = key(i); const l = heads.get(k) ?? []; l.push(i); if (l.length > 16) l.shift(); heads.set(k, l); } };
  let pos = 0;
  while (pos < data.length) {
    // the longest earlier match (not overlapping the current position)
    let best = 0; let bestSrc = -1;
    if (pos + 2 < data.length) {
      for (const src of heads.get(key(pos)) ?? []) {
        let l = 0;
        while (pos + l < data.length && src + l < pos && data[src + l] === data[pos + l]) l++;
        if (l > best) { best = l; bestSrc = src; }
      }
    }
    if (best >= 4 || (best === 3 && pos - bestSrc - best + 1 < 512)) {
      const distance = pos - bestSrc - best + 1;
      const value = best - (distance >= 512 ? 3 : 2);
      const nr = Math.max(1, Math.ceil(bitsUsed(distance - 1) / 3));
      // length: 2 bits per symbol, the high bit of each 3-bit symbol says "more follows"
      const bu = bitsUsed(value);
      let i = 2; while (bu > i) i += 2;
      let mask = 1 << (i - 1);
      let s = bu > 2 ? 2 : 0;
      if (value & mask) s |= 1; mask >>= 1; s <<= 1; if (value & mask) s |= 1; mask >>= 1;
      sym.write(256 + s + (nr - 1) * 8);
      for (let k = bu - 2; k >= 1;) {
        s = k > 2 ? 2 : 0;
        if (value & mask) s |= 1; mask >>= 1; s <<= 1; if (value & mask) s |= 1; mask >>= 1;
        k -= 2;
        len.write(s);
      }
      const dv = distance - 1;
      for (let k = (nr - 1) * 3; k >= 0; k -= 3) dist.write((dv >> k) & 7);
      for (let k = 0; k < best; k++) remember(pos + k);
      pos += best;
      continue;
    }
    const v = data[pos];
    if (pos >= 2 && data[pos - 2] === v) sym.write(DUP2);
    else if (pos >= 4 && data[pos - 4] === v) sym.write(DUP2 + 1);
    else if (pos >= 6 && data[pos - 6] === v) sym.write(DUP2 + 2);
    else sym.write(v);
    remember(pos);
    pos++;
  }
  return out.done();
}

/** TrueType → MicroType Express. */
export function ttfToMtx(ttf) {
  const [a, b, c] = toCtf(ttf).map(lzcompCompress);
  const w = new Bytes();
  w.u8(3); w.u24(0xffffff); w.u24(10 + a.length); w.u24(10 + a.length + b.length);
  w.bytes(a); w.bytes(b); w.bytes(c);
  return w.done();
}

/** Set the OS/2 fsType of a TrueType font (checksums are not maintained: the decoder does not need them). */
export function withFsType(ttf, fsType) {
  const b = ttf.slice();
  const n = be16(b, 4);
  for (let i = 0; i < n; i++) {
    const o = 12 + i * 16;
    if (String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]) === 'OS/2') { const off = be32(b, o + 8); b[off + 8] = fsType >> 8; b[off + 9] = fsType & 255; }
  }
  return b;
}

/** An EOT (version 2.1) around `data`; `mtx` and `xor` set the matching flags. */
export function eot(data, { family = 'Inter Display', weight = 400, italic = false, fsType = 0, mtx = true, xor = false } = {}) {
  let font = data;
  if (xor) font = font.map((v) => v ^ 0x50);
  const name = (s) => { const w = new Bytes(); w.le16(s.length * 2); for (const ch of s) w.le16(ch.charCodeAt(0)); return w.a; };
  const h = new Bytes();
  h.le32(0); h.le32(font.length); h.le32(0x00020001); h.le32((mtx ? 4 : 0) | (xor ? 0x10000000 : 0));
  for (let i = 0; i < 10; i++) h.u8(0);
  h.u8(1); h.u8(italic ? 1 : 0); h.le32(weight); h.le16(fsType); h.le16(0x504c);
  for (let i = 0; i < 6; i++) h.le32(0); // unicode + code page ranges
  h.le32(0); for (let i = 0; i < 4; i++) h.le32(0); h.le16(0);
  h.bytes(name(family)); h.le16(0); h.bytes(name(italic ? 'Italic' : 'Regular')); h.le16(0);
  h.bytes(name('Version 1')); h.le16(0); h.bytes(name(family)); h.le16(0); h.le16(0);
  h.bytes(font);
  const out = h.done();
  const size = out.length;
  out[0] = size & 255; out[1] = (size >> 8) & 255; out[2] = (size >> 16) & 255; out[3] = (size >>> 24) & 255;
  return out;
}
