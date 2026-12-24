/**
 * "Split into overview + details" on a document already on the canvas (A0
 * PR 9.2): the document read back as the flowchart model (`flowIROfDoc`, as
 * Tidy reads it), decomposed by its top-level sections and every view drawn
 * by the import's pipeline — the pages to add beside the one the user has.
 * The user's page is not changed.
 */
import type { Doc, PageEntry } from '../engine/types.ts';
import { compileViews, decomposeBySections } from './compiler/views/index.ts';
import { flowIROfDoc, pipelineSkip, tidyDirection } from './tidyPipeline.ts';

export type SplitResult = { ok: true; pages: PageEntry[] } | { ok: false; reason: string };

export function viewsOfDoc(doc: Doc): SplitResult {
  if (pipelineSkip(doc)) return { ok: false, reason: 'This page is not a flowchart the importer can split' };
  const { ir } = flowIROfDoc(doc);
  const boxes = new Map([...ir.nodes.keys(), ...ir.groups.keys()].map((id) => {
    const n = doc.nodes[id];
    return [id, { x: n.x, y: n.y, w: n.w, h: n.h }];
  }));
  const { dir } = tidyDirection(doc, boxes, ir.edges);
  const set = decomposeBySections(ir, dir, doc.title ? `${doc.title} — overview` : 'Overview');
  if (!set) return { ok: false, reason: 'Splitting needs at least two top-level sections' };
  const { file } = compileViews(set, { dir }, doc.title || 'Diagram');
  // page ids unique beside the document's own pages: prefixed by the source page
  const prefix = `${doc.id}_`;
  const rename = (id: string): string => prefix + id;
  for (const p of file.pages) {
    for (const n of Object.values(p.doc.nodes)) {
      const l = n.meta?.viewLink as { page: string } | undefined;
      if (l) n.meta = { ...n.meta, viewLink: { ...l, page: rename(l.page) } };
    }
    p.doc.id = rename(p.id);
  }
  return { ok: true, pages: file.pages.map((p) => ({ ...p, id: rename(p.id) })) };
}
