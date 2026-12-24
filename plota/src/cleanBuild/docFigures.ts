/**
 * Clean-build replacement for `src/docFigures/index.ts`.
 *
 * Keeps the whole export surface but ships no pictures, so the ~3.3 MB WebP
 * pack and its `import.meta.glob` never reach the bundle. Anything that asks
 * for a document image is told, honestly, that this build has none.
 */
export type { DocFigure, DocFigureMeta, DocFigureManifest } from '../docFigures/types.ts';
import type { DocFigure } from '../docFigures/types.ts';

export const DOC_FIGURES: DocFigure[] = [];
export const DOC_FIGURE_COUNT = 0;
export const DOC_FIGURE_SOURCE = '';
export const DOC_FIGURE_LONG_EDGE = 0;

export const getDocFigure = (_num: number): DocFigure | undefined => undefined;
export const getDocFigureBySlug = (_slug: string): DocFigure | undefined => undefined;
export const docFigureForVector = (_vectorSlug: string): DocFigure | undefined => undefined;
export const docFigureCached = (_num: number): string | null => null;

export function loadDocFigure(num: number): Promise<string> {
  return Promise.reject(new Error(`this build ships no document images, so there is no Figure ${num}`));
}

export function prefetchDocFigures(): void { /* nothing to warm */ }
