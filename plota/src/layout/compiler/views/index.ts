/** Views (A0 Phase 9, PR 9.2): decomposition of a large chart into an overview and linked detail pages. */
export type * from './types.ts';
export { BLOCK_KIND, DECOMPOSE, decomposeBySections, setDecompose, type DecomposeOptions } from './decompose.ts';
export { compileViews, pageIdOf, viewLinkOf, type ViewLinkMeta, type ViewPage } from './pages.ts';
