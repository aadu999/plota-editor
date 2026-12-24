/** Shape of the generated document-image manifest. See ./README.md. */

export interface DocFigureMeta {
  /** figure number as printed in the document, 1-based */
  num: number;
  /** the whole caption paragraph, "Figure 7. Phase 4 cloud preparation…" */
  caption: string;
  /** the caption with the "Figure n." prefix stripped */
  title: string;
  slug: string;
  file: string;
  /** the docx relationship id the image came in under */
  rid: string;
  sourceFile: string;
  sourceWidth: number;
  sourceHeight: number;
  /** pixel size of the downscaled WebP shipped here */
  width: number;
  height: number;
  bytes: number;
  /** size the document lays the picture out at, CSS px @96dpi */
  docWidthPx: number;
  docHeightPx: number;
  /** matching editable figure in src/figures, by figure number */
  vectorSlug: string | null;
  vectorTitle: string | null;
  /** inline WebP data URL, ~6 KB, safe to render 31 of at once */
  thumb: string;
}

export interface DocFigureManifest {
  generatedFrom: string;
  generatedBy: string;
  displayLongEdge: number;
  count: number;
  figures: DocFigureMeta[];
}

/** A document image with its build-resolved full-resolution URL attached. */
export interface DocFigure extends DocFigureMeta {
  /** asset URL in the normal build, a `data:` URL in the single-file build */
  url: string;
}
