/**
 * Fonts a document carries (`doc.meta.fonts`): the faces a converted
 * PowerPoint file embedded (`present/pptx/embeddedFont.ts`), so its text draws
 * in the face its designer used rather than a fallback.
 *
 *   meta.fonts: [{ family: 'Poppins', weight: 700, style: 'normal',
 *                  src: 'data:font/ttf;base64,…', embedding: 'installable' }]
 *
 * Every page of the file lists the same faces (one shared string in memory,
 * one copy on disk through the file's asset store). An SVG export with
 * `embedFonts` writes an `@font-face` for each face whose family it draws;
 * the app registers them with the FontFace API. `embedding: 'preview'` marks a
 * font licensed for preview & print only: it draws this document and travels
 * inside it, and is never offered as a separate file.
 */
import type { Doc } from '../engine/types';

export interface DocFont {
  family: string;
  weight: number;
  style: 'normal' | 'italic';
  /** a `data:font/ttf|otf|woff|woff2;base64,` URI */
  src: string;
  embedding?: 'installable' | 'editable' | 'preview';
}

const SRC = /^data:(?:font\/(?:ttf|otf|woff2?|sfnt)|application\/(?:font-sfnt|x-font-ttf|font-woff2?|octet-stream));base64,[A-Za-z0-9+/=]+$/;
const FAMILY = /^[^"'\\<>{};]{1,80}$/;

/** The document's fonts, validated (a bad entry is skipped: it reaches CSS). */
export function docFontsOf(doc: Pick<Doc, 'meta'> | undefined): DocFont[] {
  const raw = doc?.meta?.fonts;
  if (!Array.isArray(raw)) return [];
  const out: DocFont[] = [];
  for (const f of raw as Record<string, unknown>[]) {
    if (!f || typeof f !== 'object') continue;
    const family = typeof f.family === 'string' ? f.family.trim() : '';
    const src = typeof f.src === 'string' ? f.src : '';
    if (!FAMILY.test(family) || !SRC.test(src)) continue;
    const weight = typeof f.weight === 'number' && f.weight >= 100 && f.weight <= 900 ? Math.round(f.weight) : 400;
    const style = f.style === 'italic' ? 'italic' : 'normal';
    const embedding = f.embedding === 'editable' || f.embedding === 'preview' ? f.embedding : 'installable';
    out.push({ family, weight, style, src, embedding });
  }
  return out;
}

const fmt = (src: string): string => {
  const m = /^data:[^/]+\/(?:x-font-)?([\w-]+)/.exec(src)?.[1] ?? 'ttf';
  return m === 'woff2' ? 'woff2' : m === 'woff' || m === 'font-woff' ? 'woff' : m === 'otf' ? 'opentype' : 'truetype';
};

/** `@font-face` rules for the document's fonts — only the families `used` names, when given. */
export function docFontFaces(doc: Pick<Doc, 'meta'> | undefined, used?: string): string {
  const fonts = docFontsOf(doc);
  if (!fonts.length) return '';
  const lower = used?.toLowerCase();
  return fonts
    .filter((f) => lower === undefined || lower.includes(f.family.toLowerCase()))
    .map((f) => `@font-face{font-family:'${f.family}';font-style:${f.style};font-weight:${f.weight};font-display:block;src:url(${f.src}) format('${fmt(f.src)}');}`)
    .join('');
}

const registered = new Set<string>();
let lastSeen: unknown;

/** Add the document's fonts to `document.fonts` (each face once). Browser only; a no-op elsewhere. */
export function registerDocFonts(doc: Pick<Doc, 'meta'> | undefined): void {
  const g = globalThis as unknown as {
    document?: { fonts?: { add(f: unknown): void } };
    FontFace?: new (family: string, src: string, d: { weight: string; style: string; display: string }) => { load(): Promise<unknown> };
  };
  const fonts = g.document?.fonts;
  if (!fonts || !g.FontFace) return;
  // called on every editor change: only a new font list is worth looking at
  const raw = doc?.meta?.fonts;
  if (!raw || raw === lastSeen) return;
  lastSeen = raw;
  for (const f of docFontsOf(doc)) {
    const key = `${f.family}|${f.weight}|${f.style}|${f.src.length}|${f.src.slice(-48)}`;
    if (registered.has(key)) continue;
    registered.add(key);
    try {
      const face = new g.FontFace(f.family, `url(${f.src})`, { weight: String(f.weight), style: f.style, display: 'block' });
      fonts.add(face);
      face.load().catch(() => undefined);
    } catch { /* a face the browser refuses falls back like any missing font */ }
  }
}
