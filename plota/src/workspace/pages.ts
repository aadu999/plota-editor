/**
 * Splitting a multi-page document into one file per page.
 *
 * "Save all pages to a folder…" has to answer two awkward questions, and both
 * are pure decisions, so they live here where they can be tested:
 *
 *   what is each file called?  `<document> — <page>.json`, run through the same
 *     `safeStem` rules as every other name, and de-duplicated against the other
 *     pages in the same run (two pages called "Overview" are legal in the
 *     document and impossible in a folder).
 *   what is *in* each file?   a complete, single-page DiagramFile — not a
 *     fragment. Each one has to reopen on its own, so it keeps version 2, gets
 *     its own id, and points `activePageId` at the page it holds.
 */
import type { DiagramFile } from '../engine/types';
import { DIAGRAM_EXT, diagramFileName, safeStem, uniqueFileName } from './names.ts';

export interface PageFile {
  name: string;
  file: DiagramFile;
}

/**
 * One `PageFile` per page, with names that cannot collide with each other.
 *
 * `taken` is the folder's existing contents: pass it and an export never
 * silently overwrites a file that was already there.
 */
export function pageFiles(file: DiagramFile, taken: Iterable<string> = []): PageFile[] {
  const used = new Set<string>(taken);
  const out: PageFile[] = [];
  for (const [index, page] of file.pages.entries()) {
    // A single-page document is just itself — no "— Page 1" suffix nobody asked for.
    const stem = file.pages.length === 1
      ? safeStem(file.title)
      : `${safeStem(file.title)} — ${safeStem(page.name || `Page ${index + 1}`)}`;
    const name = uniqueFileName(diagramFileName(stem), used);
    used.add(name);
    out.push({
      name,
      file: {
        id: `${file.id}_${page.id}`,
        version: 2,
        title: file.pages.length === 1 ? file.title : `${file.title} — ${page.name}`,
        pages: [page],
        activePageId: page.id,
        ...(file.meta ? { meta: file.meta } : {}),
      },
    });
  }
  return out;
}

/** Just the filenames — what the panel shows before anybody commits to writing. */
export const pageFileNames = (file: DiagramFile, taken: Iterable<string> = []): string[] =>
  pageFiles(file, taken).map((p) => p.name);

export { DIAGRAM_EXT };
