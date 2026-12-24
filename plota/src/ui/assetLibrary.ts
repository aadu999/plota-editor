/**
 * One index over everything the editor can drop on a canvas.
 *
 * The libraries themselves already existed — core shapes, the BPMN/UML/ERD/
 * network stencils, the bundled Lucide/Tabler/Simple icon catalogue (with the
 * Iconify fallback the Icons panel adds on top), the 31 converted figures,
 * diagrams saved in this browser, the pictures already embedded in the
 * document and the document's named styles. What was missing was a single
 * searchable view of them, and a record of what you used last.
 *
 * `searchAssets` is a pure function of its inputs so it can be tested; the
 * React panel and the toolbar dropdown both read from it.
 */
import type { Doc } from '../engine/types';
import { SHAPES, SHAPE_GROUPS } from '../engine/shapes.ts';
import { STENCIL_CATEGORIES } from '../stencils/catalog.ts';
import { DOC_FIGURE_LIST } from '../docFigures/manifest.ts';
import { fuzzyScore } from './fuzzy.ts';

export type AssetKind = 'shape' | 'stencil' | 'icon' | 'figure' | 'docimage' | 'saved' | 'image' | 'style';

export interface AssetItem {
  /** `${kind}:${ref}` — stable, used for recents */
  id: string;
  kind: AssetKind;
  label: string;
  /** library / category the item came from, shown as the group heading */
  group: string;
  /** what the placer needs: a ShapeKind, an icon id, a figure slug, … */
  ref: string;
  keywords?: string;
  /** small preview payload: an inline SVG for icons, a data URL for images */
  preview?: string;
  meta?: Record<string, unknown>;
}

export const KIND_LABEL: Record<AssetKind, string> = {
  shape: 'Shapes',
  stencil: 'Stencils',
  icon: 'Icons',
  figure: 'Figures',
  docimage: 'Document images',
  saved: 'My diagrams',
  image: 'Images in this document',
  style: 'Named styles',
};

export const KIND_ORDER: AssetKind[] = ['shape', 'stencil', 'icon', 'image', 'style', 'figure', 'docimage', 'saved'];

// ───────────────────────────────────────────────── sources
export const coreShapeAssets = (): AssetItem[] =>
  Object.entries(SHAPE_GROUPS).flatMap(([group, kinds]) =>
    kinds.map((k) => ({
      id: `shape:${k}`, kind: 'shape' as const, label: SHAPES[k].label,
      group, ref: k, keywords: `${k} ${group}`,
    })));

export const stencilAssets = (): AssetItem[] =>
  STENCIL_CATEGORIES.flatMap((cat) =>
    cat.kinds.map((k) => ({
      id: `stencil:${k}`, kind: 'stencil' as const,
      label: SHAPES[k]?.label ?? String(k), group: cat.title, ref: String(k),
      keywords: `${k} ${cat.title} stencil`,
    })));

/**
 * The A9 document's own rendered figures — one per caption, thumbnails inline
 * so the grid paints instantly. Searchable by figure number ("figure 17", "17")
 * and by any word of the caption, and each one knows the editable vector figure
 * it belongs with.
 */
export const docImageAssets = (): AssetItem[] =>
  DOC_FIGURE_LIST.map((f) => ({
    id: `docimage:${f.num}`,
    kind: 'docimage' as const,
    label: `Figure ${f.num}. ${f.title}`,
    group: 'Document figures',
    ref: String(f.num),
    keywords: `figure ${f.num} fig${String(f.num).padStart(2, '0')} ${f.caption} ${f.vectorSlug ?? ''} ${f.vectorTitle ?? ''} document image original screenshot png`,
    preview: f.thumb,
    meta: {
      num: f.num, vectorSlug: f.vectorSlug, vectorTitle: f.vectorTitle,
      w: f.width, h: f.height, caption: f.caption,
    },
  }));

export const imageAssets = (doc: Doc): AssetItem[] => {
  const table = (doc.meta?.assets ?? {}) as Record<string, { src?: string; name?: string; w?: number; h?: number }>;
  return Object.entries(table).map(([id, a]) => ({
    id: `image:${id}`, kind: 'image' as const,
    label: a.name || 'Image', group: 'Document', ref: id,
    preview: a.src, keywords: 'image picture upload asset',
    meta: { w: a.w, h: a.h },
  }));
};

export const namedStyleAssets = (doc: Doc): AssetItem[] => {
  const raw = (doc.meta?.namedStyles ?? []) as { key?: string; name?: string; target?: string }[];
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((e) => e && typeof e.key === 'string' && typeof e.name === 'string')
    .map((e) => ({
      id: `style:${e.key}`, kind: 'style' as const, label: e.name as string,
      group: e.target === 'edge' ? 'Connector styles' : 'Shape styles',
      ref: e.key as string, keywords: 'style theme named appearance',
    }));
};

// ───────────────────────────────────────────────── search
export interface AssetGroup { kind: AssetKind; label: string; items: AssetItem[] }

/**
 * Rank one flat pool against a query and bucket the survivors by kind.
 * An empty query keeps everything, in source order, capped per kind.
 */
export function searchAssets(pool: AssetItem[], query: string, perKind = 60): AssetGroup[] {
  const q = query.trim();
  const scored = q
    ? pool
        .map((a) => ({ a, s: Math.max(fuzzyScore(q, a.label), a.keywords ? fuzzyScore(q, a.keywords) - 40 : -1) }))
        .filter((r) => r.s >= 0)
        .sort((x, y) => y.s - x.s)
        .map((r) => r.a)
    : pool;

  const byKind = new Map<AssetKind, AssetItem[]>();
  for (const a of scored) {
    const list = byKind.get(a.kind);
    if (list) { if (list.length < perKind) list.push(a); } else byKind.set(a.kind, [a]);
  }
  return KIND_ORDER
    .filter((k) => byKind.has(k))
    .map((k) => ({ kind: k, label: KIND_LABEL[k], items: byKind.get(k)! }));
}

// ───────────────────────────────────────────────── recents
const RECENTS_KEY = 'plota.assets.recent';
const RECENTS_MAX = 18;
export const ASSET_RECENTS_EVENT = 'plota:asset-recents-changed';

export interface RecentAsset { id: string; kind: AssetKind; label: string; ref: string; at: number }

export function readRecents(store?: Storage): RecentAsset[] {
  try {
    const s = store ?? (typeof localStorage === 'undefined' ? undefined : localStorage);
    const raw = s?.getItem(RECENTS_KEY);
    if (!raw) return [];
    const list = JSON.parse(raw) as RecentAsset[];
    return Array.isArray(list) ? list.filter((r) => r && typeof r.id === 'string' && typeof r.label === 'string') : [];
  } catch { return []; }
}

/** Move `item` to the front of the recents list and persist it. Pure-ish: the
 *  merge itself is exported separately so it can be tested without storage. */
export function mergeRecent(list: RecentAsset[], item: RecentAsset): RecentAsset[] {
  return [item, ...list.filter((r) => r.id !== item.id)].slice(0, RECENTS_MAX);
}

export function noteRecent(item: Omit<RecentAsset, 'at'>, store?: Storage): RecentAsset[] {
  const next = mergeRecent(readRecents(store), { ...item, at: Date.now() });
  try {
    const s = store ?? (typeof localStorage === 'undefined' ? undefined : localStorage);
    s?.setItem(RECENTS_KEY, JSON.stringify(next));
  } catch { /* private mode — recents simply do not persist */ }
  try { globalThis.dispatchEvent?.(new Event(ASSET_RECENTS_EVENT)); } catch { /* non-DOM host */ }
  return next;
}

export function clearRecents(store?: Storage): void {
  try {
    const s = store ?? (typeof localStorage === 'undefined' ? undefined : localStorage);
    s?.removeItem(RECENTS_KEY);
  } catch { /* ignore */ }
  try { globalThis.dispatchEvent?.(new Event(ASSET_RECENTS_EVENT)); } catch { /* ignore */ }
}
