/* The document-picture manifest; empty: see ./README.md. */
import type { DocFigureManifest } from "./types.ts"

export const DOC_FIGURE_MANIFEST: DocFigureManifest = {
  generatedFrom: "",
  generatedBy: "",
  displayLongEdge: 1500,
  // `count` must match `figures`: a count beside an empty list would advertise
  // pictures and then show none.
  count: 0,
  figures: [],
}

export const DOC_FIGURE_LIST = DOC_FIGURE_MANIFEST.figures
