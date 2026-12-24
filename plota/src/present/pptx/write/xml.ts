/**
 * Small helpers for writing OOXML by hand: escaping, units, colours and the
 * DrawingML fragments every part repeats (fills, lines, transforms).
 */

/** Escape text for an XML text node or attribute; drops characters XML 1.0 forbids. */
export function esc(s: unknown): string {
  return String(s ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

export const NS = {
  a: 'http://schemas.openxmlformats.org/drawingml/2006/main',
  r: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
  p: 'http://schemas.openxmlformats.org/presentationml/2006/main',
  c: 'http://schemas.openxmlformats.org/drawingml/2006/chart',
  rel: 'http://schemas.openxmlformats.org/package/2006/relationships',
  ct: 'http://schemas.openxmlformats.org/package/2006/content-types',
};

export const REL = {
  officeDocument: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument',
  coreProps: 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties',
  extProps: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties',
  slide: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide',
  slideMaster: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster',
  slideLayout: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout',
  notesMaster: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesMaster',
  notesSlide: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide',
  theme: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme',
  presProps: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/presProps',
  viewProps: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/viewProps',
  tableStyles: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/tableStyles',
  image: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image',
  hyperlink: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink',
  chart: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart',
  package: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/package',
  font: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/font',
};

export const CT = {
  presentation: 'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml',
  potx: 'application/vnd.openxmlformats-officedocument.presentationml.template.main+xml',
  slide: 'application/vnd.openxmlformats-officedocument.presentationml.slide+xml',
  slideMaster: 'application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml',
  slideLayout: 'application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml',
  notesMaster: 'application/vnd.openxmlformats-officedocument.presentationml.notesMaster+xml',
  notesSlide: 'application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml',
  theme: 'application/vnd.openxmlformats-officedocument.theme+xml',
  presProps: 'application/vnd.openxmlformats-officedocument.presentationml.presProps+xml',
  viewProps: 'application/vnd.openxmlformats-officedocument.presentationml.viewProps+xml',
  tableStyles: 'application/vnd.openxmlformats-officedocument.presentationml.tableStyles+xml',
  core: 'application/vnd.openxmlformats-package.core-properties+xml',
  app: 'application/vnd.openxmlformats-officedocument.extended-properties+xml',
  chart: 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  rels: 'application/vnd.openxmlformats-package.relationships+xml',
};

/** One relationship list (`*.rels`). */
export class Rels {
  private readonly list: { id: string; type: string; target: string; external?: boolean }[] = [];
  private readonly byKey = new Map<string, string>();

  /** Add (or reuse, for the same type and target) a relationship; returns its id. */
  add(type: string, target: string, external = false): string {
    const key = `${type}|${target}|${external ? 1 : 0}`;
    const had = this.byKey.get(key);
    if (had) return had;
    const id = `rId${this.list.length + 1}`;
    this.list.push({ id, type, target, ...(external ? { external } : {}) });
    this.byKey.set(key, id);
    return id;
  }

  get size(): number { return this.list.length; }

  xml(): string {
    return `${XML_HEAD}<Relationships xmlns="${NS.rel}">${this.list.map((r) => `<Relationship Id="${r.id}" Type="${r.type}" Target="${esc(r.target)}"${r.external ? ' TargetMode="External"' : ''}/>`).join('')}</Relationships>`;
  }
}

// ───────────────────────────────────────────── colours

export interface Rgba { hex: string; a: number }

const NAMED: Record<string, string> = {
  white: 'FFFFFF', black: '000000', red: 'FF0000', green: '008000', blue: '0000FF', gray: '808080', grey: '808080',
  silver: 'C0C0C0', navy: '000080', orange: 'FFA500', yellow: 'FFFF00', purple: '800080', teal: '008080',
};

/** A CSS colour as RRGGBB + alpha, or undefined for none / a paint server / unknown. */
export function parseColor(c: string | undefined | null): Rgba | undefined {
  if (!c) return undefined;
  const s = c.trim().toLowerCase();
  if (!s || s === 'none' || s === 'transparent' || s.startsWith('url(')) return undefined;
  let m = /^#([0-9a-f]{3,4})$/.exec(s);
  if (m) {
    const h = m[1];
    const hex = (h[0] + h[0] + h[1] + h[1] + h[2] + h[2]).toUpperCase();
    return { hex, a: h.length === 4 ? parseInt(h[3] + h[3], 16) / 255 : 1 };
  }
  m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/.exec(s);
  if (m) return { hex: m[1].toUpperCase(), a: m[2] ? parseInt(m[2], 16) / 255 : 1 };
  m = /^rgba?\(\s*([\d.]+)%?\s*[, ]\s*([\d.]+)%?\s*[, ]\s*([\d.]+)%?\s*(?:[,/]\s*([\d.]+%?)\s*)?\)$/.exec(s);
  if (m) {
    const ch = [m[1], m[2], m[3]].map((v) => Math.max(0, Math.min(255, Math.round(Number(v)))));
    let a = 1;
    if (m[4] !== undefined) a = m[4].endsWith('%') ? Number(m[4].slice(0, -1)) / 100 : Number(m[4]);
    return { hex: ch.map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase(), a: Math.max(0, Math.min(1, a)) };
  }
  if (NAMED[s]) return { hex: NAMED[s], a: 1 };
  return undefined;
}

/** `<a:srgbClr>` with an optional alpha (0…1). */
export function srgb(hex: string, alpha = 1, extra = ''): string {
  const a = Math.round(Math.max(0, Math.min(1, alpha)) * 100000);
  const inner = (a < 100000 ? `<a:alpha val="${a}"/>` : '') + extra;
  return inner ? `<a:srgbClr val="${hex}">${inner}</a:srgbClr>` : `<a:srgbClr val="${hex}"/>`;
}

export function solidFill(c: Rgba | undefined, alpha = 1): string {
  if (!c) return '<a:noFill/>';
  return `<a:solidFill>${srgb(c.hex, c.a * alpha)}</a:solidFill>`;
}

// ───────────────────────────────────────────── numbers

export const int = (v: number): number => (Number.isFinite(v) ? Math.round(v) : 0);

/** Degrees → DrawingML angle (60 000ths), normalised to 0…360. */
export const ang = (deg: number): number => int((((deg % 360) + 360) % 360) * 60000);

/** `<a:xfrm>` (or `<p:xfrm>` for graphic frames). */
export function xfrm(x: number, y: number, w: number, h: number, o: { rot?: number; flipH?: boolean; flipV?: boolean; tag?: string } = {}): string {
  const tag = o.tag ?? 'a:xfrm';
  const attrs = `${o.rot ? ` rot="${ang(o.rot)}"` : ''}${o.flipH ? ' flipH="1"' : ''}${o.flipV ? ' flipV="1"' : ''}`;
  return `<${tag}${attrs}><a:off x="${int(x)}" y="${int(y)}"/><a:ext cx="${Math.max(0, int(w))}" cy="${Math.max(0, int(h))}"/></${tag}>`;
}

export const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);

/** Base64 → bytes, in the browser and in Node. */
export function fromBase64(b64: string): Uint8Array {
  const B = (globalThis as { Buffer?: { from(s: string, enc: string): Uint8Array } }).Buffer;
  if (B) return new Uint8Array(B.from(b64, 'base64'));
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** A data URI's MIME type and bytes. */
export function dataUri(src: string): { mime: string; bytes: Uint8Array } | undefined {
  const m = /^data:([^;,]*)((?:;[^;,]*)*?),(.*)$/s.exec(src);
  if (!m) return undefined;
  const mime = (m[1] || 'text/plain').toLowerCase();
  const b64 = /;base64/i.test(m[2]);
  try {
    return { mime, bytes: b64 ? fromBase64(m[3].replace(/\s+/g, '')) : utf8(decodeURIComponent(m[3])) };
  } catch {
    return undefined;
  }
}

/** Pixel size of a PNG, JPEG, GIF or SVG, when the header says. */
export function imageSize(mime: string, bytes: Uint8Array): [number, number] | undefined {
  try {
    if (mime === 'image/png' && bytes.length > 24) {
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      return [dv.getUint32(16), dv.getUint32(20)];
    }
    if (mime === 'image/gif' && bytes.length > 10) return [bytes[6] | (bytes[7] << 8), bytes[8] | (bytes[9] << 8)];
    if (mime === 'image/jpeg') {
      let i = 2;
      while (i + 9 < bytes.length) {
        if (bytes[i] !== 0xFF) { i++; continue; }
        const mk = bytes[i + 1];
        const len = (bytes[i + 2] << 8) | bytes[i + 3];
        if (mk >= 0xC0 && mk <= 0xCF && mk !== 0xC4 && mk !== 0xC8 && mk !== 0xCC) {
          return [(bytes[i + 7] << 8) | bytes[i + 8], (bytes[i + 5] << 8) | bytes[i + 6]];
        }
        i += 2 + len;
      }
    }
    if (mime === 'image/svg+xml') {
      const s = new TextDecoder().decode(bytes.subarray(0, 4096));
      const vb = /viewBox\s*=\s*["']\s*[-\d.e]+[\s,]+[-\d.e]+[\s,]+([\d.e]+)[\s,]+([\d.e]+)/i.exec(s);
      if (vb) return [Number(vb[1]), Number(vb[2])];
      const w = /\bwidth\s*=\s*["']([\d.]+)/i.exec(s); const h = /\bheight\s*=\s*["']([\d.]+)/i.exec(s);
      if (w && h) return [Number(w[1]), Number(h[1])];
    }
  } catch { /* unreadable header */ }
  return undefined;
}

/** FNV-1a over the bytes (sampled for big ones): dedupes media. */
export function hashBytes(b: Uint8Array): string {
  let h = 0x811C9DC5;
  const step = Math.max(1, Math.floor(b.length / 65536));
  for (let i = 0; i < b.length; i += step) { h ^= b[i]; h = Math.imul(h, 0x01000193); }
  h ^= b.length;
  return (h >>> 0).toString(36) + b.length.toString(36);
}
