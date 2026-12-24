/**
 * Bundled presentation templates: the showcase deck (every layout, neutral
 * Plota content) built by `buildDeck` in each theme — one showcase per theme. The JSON files are
 * generated — `npm run present:templates` rewrites them, and
 * tests/present.test.mjs fails when they drift from the builder.
 *
 * The UI lists `DECK_TEMPLATES` and calls `loadDeckTemplate(id)`; the JSON is
 * imported lazily, so a bundle pays for a template only when it is opened.
 */
import type { DiagramFile } from '../../engine/types';
import { THEME } from '../../engine/theme.ts';
import { buildDeck, type DeckResult } from '../deck.ts';
import { THEMES } from '../themes.ts';
import SHOWCASE from '../showcase.json' with { type: 'json' };

export interface DeckTemplate {
  id: string;
  title: string;
  theme: string;
  description: string;
  slides: number;
}

const TITLES: Record<string, string> = {
  aero: 'Aero', studio: 'Studio', midnight: 'Midnight', paper: 'Paper', ember: 'Ember', ocean: 'Ocean', mono: 'Mono',
};

/** The templates the start card shows as chips; the rest sit behind its "More…" picker. */
export const FEATURED_DECKS: readonly string[] = ['aero', 'studio', 'midnight'];

export const DECK_TEMPLATES: readonly DeckTemplate[] = Object.keys(TITLES).map((id) => ({
  id,
  title: `Plota presentation template — ${TITLES[id]}`,
  theme: id,
  description: THEMES[id].label,
  slides: SHOWCASE.slides.length,
}));

/** The deck a template file holds, built fresh from the showcase spec. */
export function buildDeckTemplate(id: string): DeckResult {
  const t = DECK_TEMPLATES.find((x) => x.id === id);
  if (!t) throw new Error(`unknown deck template "${id}"`);
  const spec = { ...SHOWCASE, meta: { ...SHOWCASE.meta, id: `plota_template_${id}`, title: t.title } };
  return buildDeck(spec, { theme: t.theme });
}

/**
 * The bundler (Vite, the CLI build) serves JSON as a JavaScript module, and a
 * browser refuses that for an import that asks for `type: 'json'`; plain Node
 * (tests) needs the attribute. Try the bundler's form first, then Node's.
 */
const json = (plain: () => Promise<{ default: unknown }>, node: () => Promise<{ default: unknown }>) =>
  () => plain().catch(() => node());
const LOADERS: Record<string, () => Promise<{ default: unknown }>> = {
  aero: json(() => import('./aero.diagram.json'), () => import('./aero.diagram.json', { with: { type: 'json' } })),
  studio: json(() => import('./studio.diagram.json'), () => import('./studio.diagram.json', { with: { type: 'json' } })),
  midnight: json(() => import('./midnight.diagram.json'), () => import('./midnight.diagram.json', { with: { type: 'json' } })),
  paper: json(() => import('./paper.diagram.json'), () => import('./paper.diagram.json', { with: { type: 'json' } })),
  ember: json(() => import('./ember.diagram.json'), () => import('./ember.diagram.json', { with: { type: 'json' } })),
  ocean: json(() => import('./ocean.diagram.json'), () => import('./ocean.diagram.json', { with: { type: 'json' } })),
  mono: json(() => import('./mono.diagram.json'), () => import('./mono.diagram.json', { with: { type: 'json' } })),
};

/** A template as an editable document (pages get the reference theme back). */
export async function loadDeckTemplate(id: string): Promise<DiagramFile> {
  const load = LOADERS[id];
  if (!load) throw new Error(`unknown deck template "${id}"`);
  const file = structuredClone((await load()).default) as DiagramFile;
  for (const p of file.pages) p.doc.theme = THEME;
  return file;
}
