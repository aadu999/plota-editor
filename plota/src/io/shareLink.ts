/**
 * Zero-backend URL-hash share links (`#d=<base64url(deflate-raw(json))>`).
 * Uses Web Streams (`CompressionStream` / `DecompressionStream`) with pure-TS
 * `inflateRaw` fallback so encode/decode work identically in browsers and Node.
 */
import type { DiagramFile, Doc } from '../engine/types';
import { inflateRaw } from './inflateRaw';
import { diagramFileFromValue } from './serialize';

const HASH_PREFIX = '#d=';

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(encoded: string): Uint8Array {
  const padded = encoded.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((encoded.length + 3) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

async function runStream(bytes: Uint8Array, transform: ReadableWritablePair<Uint8Array, BufferSource>): Promise<Uint8Array> {
  const blob = new Blob([bytes as Uint8Array<ArrayBuffer>]);
  const stream = blob.stream().pipeThrough(transform as unknown as ReadableWritablePair<Uint8Array, Uint8Array<ArrayBuffer>>);
  const buf = await new Response(stream).arrayBuffer();
  return new Uint8Array(buf);
}

/** Encode a `Doc`, or a file with all its pages, into a compact `#d=...` URL hash fragment. */
export async function encodeShareHash(doc: Doc | DiagramFile): Promise<string> {
  const raw = new TextEncoder().encode(JSON.stringify(doc));
  const compressed = await runStream(raw, new CompressionStream('deflate-raw'));
  return HASH_PREFIX + toBase64Url(compressed);
}

/** The shared page (the open one, of several), or `null` if the fragment is invalid or absent. */
export async function decodeShareHash(hash: string): Promise<Doc | null> {
  const f = await decodeShareFile(hash);
  return f ? (f.pages.find((p) => p.id === f.activePageId) ?? f.pages[0]).doc : null;
}

/** Everything a `#d=...` fragment holds: one page or several. */
export async function decodeShareFile(hash: string): Promise<DiagramFile | null> {
  if (!hash || !hash.startsWith(HASH_PREFIX)) return null;
  const payload = hash.slice(HASH_PREFIX.length).trim();
  if (!payload) return null;
  try {
    const compressed = fromBase64Url(payload);
    let raw: Uint8Array;
    if (typeof DecompressionStream === 'function') {
      raw = await runStream(compressed, new DecompressionStream('deflate-raw'));
    } else {
      raw = inflateRaw(compressed);
    }
    const parsed: unknown = JSON.parse(new TextDecoder().decode(raw));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const res = diagramFileFromValue(parsed as Record<string, unknown>);
    return res.ok ? res.file : null;
  } catch {
    return null;
  }
}

export const MAX_SHARE_URL_LENGTH = 32768;

/** Where a link made on this page should open: here, or the public editor when "here" is only this computer. */
export const shareBase = (href: string): string => {
  const u = new URL(href);
  return !/^https?:$/.test(u.protocol) || /^(localhost|127\.[\d.]+|\[::1\])$/.test(u.hostname) ? 'https://editor.plota.live/' : href;
};

/** Build a full shareable URL for the current `Doc`, or for a file with all its pages. */
export async function buildShareUrl(doc: Doc | DiagramFile, baseUrl = 'https://editor.plota.live/'): Promise<string> {
  const hash = await encodeShareHash(doc);
  const base = baseUrl.split('#')[0];
  const url = `${base}${hash}`;
  if (url.length > MAX_SHARE_URL_LENGTH) {
    throw new Error(`Share link exceeds ${MAX_SHARE_URL_LENGTH} characters (${url.length}). Export as .diagram.json instead.`);
  }
  return url;
}
