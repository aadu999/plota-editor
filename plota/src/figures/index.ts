/** Figures are bundled at build time so the app works offline and over file://. */
import type { Doc } from '../engine/types';
import { normalizeDoc } from '../io/serialize';

const mods = import.meta.glob('./*.json', { eager: true }) as Record<string, { default: unknown }>;

export interface FigureMeta {
  num: number; slug: string; title: string; kicker?: string;
  nodeCount: number; edgeCount: number;
}

const raw: Record<string, unknown> = {};
for (const [path, m] of Object.entries(mods)) {
  const slug = path.replace('./', '').replace('.json', '');
  if (slug === 'index') continue;
  raw[slug] = (m as { default: unknown }).default ?? m;
}

export const FIGURE_INDEX: FigureMeta[] = (() => {
  const idx = raw['_index'] as FigureMeta[] | undefined;
  if (Array.isArray(idx)) return [...idx].sort((a, b) => a.num - b.num);
  return Object.entries(raw).map(([slug, d]) => {
    const doc = d as Partial<Doc>;
    const num = Number(slug.match(/\d+/)?.[0] ?? 0);
    return {
      num, slug, title: doc.title ?? slug, kicker: doc.kicker,
      nodeCount: Object.keys(doc.nodes ?? {}).length,
      edgeCount: Object.keys(doc.edges ?? {}).length,
    };
  }).sort((a, b) => a.num - b.num);
})();

export function getFigure(slug: string): Doc | null {
  const r = raw[slug];
  if (!r) return null;
  const res = normalizeDoc(r);
  return res.ok ? res.doc : null;
}

/** Default starter figure slug (empty = open with a blank page; recovery is offered separately when present). */
export const FIRST_RUN_SLUG = '';
