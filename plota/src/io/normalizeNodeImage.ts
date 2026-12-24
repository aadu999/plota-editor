import type { NodeImage } from '../engine/types';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const SAFE_IMAGE_URI = /^(?:https?:\/\/|asset:|data:image\/(?:png|jpeg|jpg|webp|gif|avif);base64,[A-Za-z0-9+/=]+$|data:image\/svg\+xml(?:;(?:charset=utf-8|utf8|base64))?,)/i;

export function isSafeImageUri(src: string): boolean {
  const s = src.trim();
  if (/^data:image\/svg\+xml/i.test(s)) {
    if (!SAFE_IMAGE_URI.test(s)) return false;
    const decoded = (() => { try { return decodeURIComponent(s); } catch { return s; } })();
    return !/<script\b|<foreignObject\b|javascript:|vbscript:|data:text\/html|\bon[a-z]+\s*=/i.test(decoded);
  }
  return SAFE_IMAGE_URI.test(s) || (s.startsWith('/') && !s.startsWith('//'));
}

export function normalizeNodeImage(value: unknown): NodeImage | undefined {
  if (!isRecord(value) || typeof value.src !== 'string' || !value.src) return undefined;
  const src = value.src.trim();
  if (!isSafeImageUri(src)) return undefined;
  const image: NodeImage = { src };
  if (typeof value.assetId === 'string' && value.assetId) image.assetId = value.assetId;
  if (value.fit === 'contain' || value.fit === 'cover' || value.fit === 'fill') image.fit = value.fit;
  if (typeof value.alt === 'string') image.alt = value.alt;
  if (typeof value.naturalW === 'number' && Number.isFinite(value.naturalW) && value.naturalW > 0) image.naturalW = value.naturalW;
  if (typeof value.naturalH === 'number' && Number.isFinite(value.naturalH) && value.naturalH > 0) image.naturalH = value.naturalH;
  return image;
}