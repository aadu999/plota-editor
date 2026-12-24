/**
 * Icon catalogue access: search, grouping, and turning an entry into something
 * the canvas can draw. Icons become ordinary `icon` nodes carrying a data URL,
 * so a saved document never depends on this module being present.
 */
import type { ID, Vec } from '../../engine/types';
import { useEditor } from '../../engine/store';
import { mintId } from '../../engine/ids';
import { upsertAssetDraft } from '../images';
import { ICONS as BASE_ICONS } from './catalog';
import { CLOUD_FEATURED_IDS, CLOUD_ICONS } from './cloudMarks';
import { AWS_CATEGORY_LABEL } from './awsIndex';
import { loadAwsArt } from './awsArtStore';
import type { IconEntry } from './types';

export type { IconEntry, IconSet } from './types';

/**
 * The browsable catalogue: the generated slice plus the cloud tier.
 *
 * The cloud tier is assembled at load from two generated files — `catalog.ts`
 * for the glyphs and `cloudArt.ts` for the real vendor marks baked out of the
 * CC0/MIT Iconify packages — so no path data is duplicated and nothing is
 * fetched at runtime.
 */
export const ICONS: IconEntry[] = [...BASE_ICONS, ...CLOUD_ICONS];
export const ICON_COUNT = ICONS.length;

/**
 * What an empty search lists: the catalogue, Azure and Google Cloud, and the
 * AWS icons the app itself names (plus the group icons). The other ~740 AWS
 * icons are one query away — "aws", a service, or a category such as
 * "aws storage" — rather than 800 tiles to scroll past on open.
 */
const FEATURED: IconEntry[] = ICONS.filter((e) => !e.id.startsWith('cloud:') || CLOUD_FEATURED_IDS.has(e.id));

export const SET_LABEL: Record<string, string> = {
  lucide: 'Lucide · ISC',
  tabler: 'Tabler · MIT',
  simple: 'Brands · CC0',
  cloud: 'Cloud marks · Azure / Google Cloud',
  iconify: 'Iconify · on demand',
  ...Object.fromEntries(Object.entries(AWS_CATEGORY_LABEL).map(([k, v]) => [`aws:${k}`, `AWS · ${v}`])),
  'aws:Groups': 'AWS · Groups (frame badges)',
  'aws:Categories': 'AWS · Category icons',
};

/** A set's section heading — `aws:Compute` → "AWS · Compute". */
export const setLabel = (set: string): string => SET_LABEL[set] ?? set;

/**
 * Section order: AWS's group icons first (they badge frames), then AWS's own
 * categories in its order of names, then its category icons, then Azure and
 * Google Cloud, then the glyph sets.
 */
export const SET_ORDER = [
  'aws:Groups',
  ...Object.keys(AWS_CATEGORY_LABEL).filter((k) => k !== 'Groups' && k !== 'Categories')
    .sort((a, b) => AWS_CATEGORY_LABEL[a].localeCompare(AWS_CATEGORY_LABEL[b]))
    .map((k) => `aws:${k}`),
  'aws:Categories',
  'cloud', 'lucide', 'tabler', 'simple',
];

/** Default ink for a freshly placed icon — matches the theme's heading blue. */
export const ICON_INK = '#0F4C81';

const BY_ID = new Map(ICONS.map((i) => [i.id, i]));
export const findIcon = (id: string): IconEntry | undefined => BY_ID.get(id);

/** Inline an SVG string as a data URL, substituting `currentColor`. */
export function svgDataURL(svg: string, colour = ICON_INK): string {
  const painted = svg.replace(/currentColor/g, colour);
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(painted);
}

export function searchIcons(query: string, limit = 1000): IconEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return FEATURED.slice(0, limit);
  const terms = q.split(/\s+/);
  const scored: { e: IconEntry; s: number }[] = [];
  for (const e of ICONS) {
    let s = 0;
    for (const t of terms) {
      const name = e.name.toLowerCase();
      const short = (e.short ?? e.name).toLowerCase();
      if (name === t || short === t) s += 100;
      else if (name.startsWith(t) || short.startsWith(t)) s += 60;
      else if (name.includes(t) || short.includes(t)) s += 40;
      else if (e.tags.some((g) => g === t)) s += 30;
      else if (e.tags.some((g) => g.startsWith(t))) s += 18;
      else if (e.id.includes(t)) s += 10;
      else { s = -1; break; }
    }
    if (s > 0) scored.push({ e, s });
  }
  scored.sort((a, b) => b.s - a.s || a.e.name.localeCompare(b.e.name));
  return scored.slice(0, limit).map((x) => x.e);
}

export function groupBySet(list: IconEntry[]): [string, IconEntry[]][] {
  const m = new Map<string, IconEntry[]>();
  for (const e of list) {
    const a = m.get(e.set);
    if (a) a.push(e); else m.set(e.set, [e]);
  }
  const rank = (k: string) => { const i = SET_ORDER.indexOf(k); return i < 0 ? 99 : i; };
  return [...m.entries()].sort((a, b) => rank(a[0]) - rank(b[0]));
}

export const ICON_NODE_SIZE = 92;

/** The node payload for an icon — shared by click-to-place and drag-and-drop. */
export function iconNodeInit(e: { name: string; svg: string; id: string }, colour = ICON_INK) {
  const src = svgDataURL(e.svg, colour);
  return {
    kind: 'icon' as const,
    styleKey: 'icon',
    w: ICON_NODE_SIZE,
    h: ICON_NODE_SIZE,
    text: e.name,
    image: { src, fit: 'contain' as const, alt: e.name, naturalW: 24, naturalH: 24 },
    meta: { iconId: e.id },
  };
}

/** Place an icon as a first-class, connectable node. One undo step. */
export function placeIconNode(e: { name: string; svg: string; id: string }, at?: Vec): ID {
  if (!e.svg) {
    // an AWS icon whose artwork has not arrived yet (`awsArtStore.ts`): place
    // it when it does, rather than drop an empty picture on the canvas now
    void loadAwsArt().then(() => {
      const fresh = findIcon(e.id);
      if (fresh?.svg) placeIconNode(fresh, at);
    });
    return '';
  }
  const st = useEditor.getState();
  const init = iconNodeInit(e);
  const c = at ?? { x: 0, y: 0 };
  const id = mintId(st.doc, 'ico');
  st.mutate('Add icon', (d) => {
    const assetId = upsertAssetDraft(d, { src: init.image.src, w: 24, h: 24, name: e.name, mime: 'image/svg+xml' });
    d.nodes[id] = {
      ...init,
      id, layer: 'base',
      x: Math.round(c.x - init.w / 2), y: Math.round(c.y - init.h / 2),
      image: { ...init.image, src: 'asset:' + assetId, assetId },
    };
    d.order.push(id);
  });
  return id;
}
