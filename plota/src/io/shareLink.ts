/**
 * Zero-backend URL-hash share links (`#d=<base64url(deflate-raw(json))>`).
 * Uses Web Streams (`CompressionStream` / `DecompressionStream`) with pure-TS
 * `inflateRaw` fallback so encode/decode work identically in browsers and Node.
 */
import type { Doc } from '../engine/types';
import { inflateRaw } from './inflateRaw';
import { normalizeDoc } from './serialize';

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

/** Encode a Plota `Doc` into a compact `#d=...` URL hash fragment. */
export async function encodeShareHash(doc: Doc): Promise<string> {
  const raw = new TextEncoder().encode(JSON.stringify(doc));
  const compressed = await runStream(raw, new CompressionStream('deflate-raw'));
  return HASH_PREFIX + toBase64Url(compressed);
}

/** Decode a `#d=...` hash fragment back into a normalized `Doc`, or `null` if invalid/absent. */
export async function decodeShareHash(hash: string): Promise<Doc | null> {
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
    const res = normalizeDoc(parsed);
    return res.ok ? res.doc : null;
  } catch {
    return null;
  }
}

export const MAX_SHARE_URL_LENGTH = 32768;

/** Build a full shareable URL for the current `Doc`. */
export async function buildShareUrl(doc: Doc, baseUrl = 'https://editor.plota.live/'): Promise<string> {
  const hash = await encodeShareHash(doc);
  const base = baseUrl.split('#')[0];
  const url = `${base}${hash}`;
  if (url.length > MAX_SHARE_URL_LENGTH) {
    throw new Error(`Share link exceeds ${MAX_SHARE_URL_LENGTH} characters (${url.length}). Export as .diagram.json instead.`);
  }
  return url;
}
