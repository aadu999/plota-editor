/**
 * Clean-build replacement for `src/figures/index.ts`.
 *
 * `npm run build:single:clean` swaps this module in (see the
 * `strip-bundled-content` plugin in vite.config.ts) so the 31 Plota figure
 * documents — about 1.1 MB of JSON — are never pulled into the bundle. The
 * export surface is identical, so nothing that imports the figure library has
 * to know which build it is in: the library is simply empty.
 */
import type { Doc } from '../engine/types';

export interface FigureMeta {
  num: number; slug: string; title: string; kicker?: string;
  nodeCount: number; edgeCount: number;
}

export const FIGURE_INDEX: FigureMeta[] = [];

export function getFigure(_slug: string): Doc | null { return null; }

/** No bundled first-run document — the clean build opens on a blank canvas. */
export const FIRST_RUN_SLUG = '';
