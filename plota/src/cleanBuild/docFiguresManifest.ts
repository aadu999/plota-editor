/**
 * Clean-build replacement for `src/docFigures/manifest.ts` (~290 KB of
 * captions and inline WebP thumbnails). See `src/cleanBuild/figures.ts`.
 */
import type { DocFigureManifest, DocFigureMeta } from '../docFigures/types.ts';

export const DOC_FIGURE_MANIFEST: DocFigureManifest = {
  generatedFrom: '',
  generatedBy: 'src/cleanBuild/docFiguresManifest.ts',
  displayLongEdge: 0,
  count: 0,
  figures: [],
};

export const DOC_FIGURE_LIST: DocFigureMeta[] = DOC_FIGURE_MANIFEST.figures;
