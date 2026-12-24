/**
 * Image/asset subsystem.
 *
 * Every bitmap or SVG that lands in a document is stored **once** in
 * `doc.meta.assets`, keyed by a content hash. Nodes only carry the asset id, so
 * dropping the same logo twenty times costs one data URL.
 *
 * Nothing here talks to the canvas directly: node creation goes through
 * `store.addNode` / `store.mutate`, so the whole subsystem is undoable.
 */
import type { Doc, DNode, ID, Vec } from '../engine/types';
import { useEditor } from '../engine/store';
import { mintId } from '../engine/ids';
import { canvasSize } from '../ui/util';

// ───────────────────────────────────────────────────────── asset table
export interface DocAsset {
  id: ID;
  /** data: URL, or an http(s) URL when the user chose not to inline it */
  src: string;
  w: number;
  h: number;
  name?: string;
  mime?: string;
  /** pre-edit pixels, so "Restore original" always has somewhere to go */
  original?: string;
}

export type AssetTable = Record<ID, DocAsset>;

export function assetsOf(doc: Doc): AssetTable {
  return ((doc.meta?.assets as AssetTable | undefined) ?? {});
}

/** FNV-1a over the source string — cheap, stable, good enough to dedupe. */
export function hashSrc(src: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < src.length; i++) {
    h ^= src.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return 'a_' + h.toString(36) + '_' + (src.length % 46656).toString(36);
}

/** Resolve a node's picture to something an `<image href>` can use. */
export function imageSrc(doc: Doc, n: DNode): string | undefined {
  const im = n.image;
  if (!im) return undefined;
  if (im.assetId) {
    const a = assetsOf(doc)[im.assetId];
    if (a) return a.src;
  }
  if (im.src && !im.src.startsWith('asset:')) return im.src;
  const ref = im.src?.slice(6);
  return ref ? assetsOf(doc)[ref]?.src : undefined;
}

/** Insert (or reuse) an asset inside an existing immer draft. Returns its id. */
export function upsertAssetDraft(
  d: Doc,
  a: Omit<DocAsset, 'id'>,
): ID {
  const id = hashSrc(a.src);
  if (!d.meta) d.meta = {};
  const table = (d.meta.assets ?? {}) as AssetTable;
  if (!table[id]) table[id] = { ...a, id };
  else if (a.original && !table[id].original) table[id].original = a.original;
  d.meta.assets = table;
  return id;
}

/** Drop assets no node references any more. Called after deletes/edits. */
export function gcAssets(d: Doc): void {
  const table = (d.meta?.assets ?? {}) as AssetTable;
  const used = new Set<string>();
  for (const n of Object.values(d.nodes)) {
    const im = n.image;
    if (!im) continue;
    if (im.assetId) used.add(im.assetId);
    if (im.src?.startsWith('asset:')) used.add(im.src.slice(6));
  }
  for (const id of Object.keys(table)) if (!used.has(id)) delete table[id];
}

// ───────────────────────────────────────────────────────── loading
export const MAX_EDGE = 2048;
export const MAX_NODE_EDGE = 240;

export interface LoadedImage {
  src: string;
  w: number;
  h: number;
  name: string;
  mime: string;
}

export function readAsDataURL(file: Blob): Promise<string> {
  return new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => res(String(fr.result));
    fr.onerror = () => rej(new Error('Could not read the file'));
    fr.readAsDataURL(file);
  });
}

export function loadHTMLImage(src: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => res(img);
    img.onerror = () => rej(new Error('The browser could not decode that image'));
    img.src = src;
  });
}

/** Natural size of an SVG data URL, falling back to its viewBox. */
function svgSize(svgText: string): { w: number; h: number } | null {
  const vb = svgText.match(/viewBox\s*=\s*"([-\d.eE\s,]+)"/);
  if (vb) {
    const p = vb[1].trim().split(/[\s,]+/).map(Number);
    if (p.length === 4 && p[2] > 0 && p[3] > 0) return { w: p[2], h: p[3] };
  }
  const w = svgText.match(/\bwidth\s*=\s*"(\d+(?:\.\d+)?)/);
  const h = svgText.match(/\bheight\s*=\s*"(\d+(?:\.\d+)?)/);
  if (w && h) return { w: Number(w[1]), h: Number(h[1]) };
  return null;
}

/**
 * Read a blob into a data URL, measure it, and downscale rasters whose long
 * edge exceeds `MAX_EDGE` so documents stay small. SVGs pass through untouched.
 */
/** Strip active script/foreignObject/event-handler/javascript: payloads from foreign SVGs. */
export function sanitizeSvg(svg: string): string {
  return svg
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject\b[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|xlink:href)\s*=\s*(['"])\s*(?:javascript:|data:text\/html)[\s\S]*?\2/gi, '$1=$2#$2');
}

export async function importBlob(blob: Blob, name = 'image'): Promise<LoadedImage> {
  const mime = blob.type || 'image/png';

  if (mime.includes('svg')) {
    const clean = sanitizeSvg(await blob.text());
    const s = svgSize(clean) ?? { w: 240, h: 240 };
    const src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(clean)}`;
    return { src, w: s.w, h: s.h, name, mime };
  }

  let src = await readAsDataURL(blob);

  const img = await loadHTMLImage(src);
  let w = img.naturalWidth || img.width;
  let h = img.naturalHeight || img.height;
  const long = Math.max(w, h);
  if (long > MAX_EDGE) {
    const k = MAX_EDGE / long;
    const tw = Math.max(1, Math.round(w * k));
    const th = Math.max(1, Math.round(h * k));
    const c = document.createElement('canvas');
    c.width = tw; c.height = th;
    const ctx = c.getContext('2d');
    if (ctx) {
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, tw, th);
      const out = mime === 'image/jpeg' ? c.toDataURL('image/jpeg', 0.9) : c.toDataURL('image/png');
      src = out; w = tw; h = th;
    }
  }
  return { src, w, h, name, mime };
}

export async function importURL(url: string): Promise<LoadedImage> {
  const name = decodeURIComponent(url.split('/').pop() ?? 'image').split('?')[0] || 'image';
  let res: Response;
  try {
    res = await fetch(url, { mode: 'cors' });
  } catch {
    throw new Error(
      'Could not fetch that URL — the server refused the cross-origin request (CORS). ' +
      'Download the image and drop it in instead.',
    );
  }
  if (!res.ok) throw new Error(`The server answered ${res.status} ${res.statusText}.`);
  const blob = await res.blob();
  if (!/^image\//.test(blob.type || '')) throw new Error('That URL does not point at an image.');
  return importBlob(blob, name);
}

// ───────────────────────────────────────────────────────── placement
/** Box for a node holding a `w × h` picture, capped at `MAX_NODE_EDGE`. */
export function fitBox(w: number, h: number, cap = MAX_NODE_EDGE): { w: number; h: number } {
  const long = Math.max(w, h) || 1;
  const k = Math.min(1, cap / long);
  return { w: Math.max(24, Math.round(w * k)), h: Math.max(24, Math.round(h * k)) };
}

/** Document-space centre of whatever the user is currently looking at. */
export function viewCentre(): Vec {
  const { w, h } = canvasSize();
  const { view } = useEditor.getState();
  return { x: (w / 2 - view.x) / view.zoom, y: (h / 2 - view.y) / view.zoom };
}

export interface PlaceOpts {
  at?: Vec;
  label?: string;
  /** stagger repeated drops so they do not stack perfectly */
  index?: number;
}

/** Create an `image` node for a loaded picture. One undo step. */
export function placeImageNode(img: LoadedImage, opt: PlaceOpts = {}): ID {
  const st = useEditor.getState();
  const box = fitBox(img.w, img.h);
  const off = (opt.index ?? 0) * 18;
  const c = opt.at ?? viewCentre();
  const at = { x: c.x + off, y: c.y + off };
  const id = mintId(st.doc, 'img');

  st.mutate('Add image', (d) => {
    const assetId = upsertAssetDraft(d, {
      src: img.src, w: img.w, h: img.h, name: img.name, mime: img.mime,
    });
    d.nodes[id] = {
      id, kind: 'image', styleKey: 'image', layer: 'base',
      x: Math.round(at.x - box.w / 2), y: Math.round(at.y - box.h / 2),
      w: box.w, h: box.h,
      text: opt.label ?? '',
      image: { src: 'asset:' + assetId, assetId, fit: 'contain', alt: img.name,
               naturalW: img.w, naturalH: img.h },
    } as DNode;
    d.order.push(id);
  });
  return id;
}

/**
 * Repoint a node at new pixels, keeping the pre-edit picture recoverable.
 * A single `mutate`, so background removal is one undo step.
 */
export function replaceNodeImage(
  nodeId: ID, src: string, w: number, h: number, label: string, original?: string,
): void {
  useEditor.getState().mutate(label, (d) => {
    const n = d.nodes[nodeId];
    if (!n?.image) return;
    const prev = n.image.assetId ? (d.meta?.assets as AssetTable | undefined)?.[n.image.assetId] : undefined;
    const assetId = upsertAssetDraft(d, {
      src, w, h,
      name: prev?.name,
      mime: 'image/png',
      original: original ?? prev?.original ?? prev?.src,
    });
    n.image = { ...n.image, src: 'asset:' + assetId, assetId, naturalW: w, naturalH: h };
    gcAssets(d);
  });
}

/** The picture this node started from, if any edit has been applied. */
export function originalSrc(doc: Doc, n: DNode): string | undefined {
  const id = n.image?.assetId;
  return id ? assetsOf(doc)[id]?.original : undefined;
}

export function restoreOriginal(nodeId: ID): void {
  const st = useEditor.getState();
  const n = st.doc.nodes[nodeId];
  const orig = n && originalSrc(st.doc, n);
  if (!orig) return;
  st.mutate('Restore original', (d) => {
    const node = d.nodes[nodeId];
    if (!node?.image) return;
    const assetId = upsertAssetDraft(d, {
      src: orig, w: node.image.naturalW ?? node.w, h: node.image.naturalH ?? node.h,
    });
    node.image = { ...node.image, src: 'asset:' + assetId, assetId };
    gcAssets(d);
  });
}
