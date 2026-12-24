/**
 * Views → pages of one document (A0 Phase 9, PR 9.2). Every view is drawn by
 * the import's own pipeline (`docOfFlowIR`: its plan, constructors,
 * optimiser and router), and becomes one page; the links of the view IR
 * become node metadata — `meta.viewLink = { page, nodes, kind }` — so a
 * section block opens its detail page and a boundary stub the page (and the
 * shapes) it continues on.
 */
import type { DiagramFile, Doc, PageEntry } from '../../../engine/types.ts';
import { docOfFlowIR, type BuildOptions } from '../../../io/mermaidFlowchart.ts';
import { lastPlan } from '../plan/index.ts';
import { evaluateOnce } from '../objective/once.ts';
import { comparePenalty } from '../objective/penalty.ts';
import type { GraphView, ViewSet } from './types.ts';

/** The metadata a linked node carries (`DNode.meta.viewLink`). */
export interface ViewLinkMeta {
  /** the page it opens */
  page: string;
  /** the shapes on that page it stands for (empty: the page as a whole) */
  nodes: string[];
  kind: 'drill' | 'continue';
}

export interface ViewPage {
  view: GraphView;
  page: PageEntry;
  /** the plan the view was drawn under */
  plan: string | null;
  /** layout time, ms */
  ms: number;
}

const slug = (s: string): string => s.replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 48) || 'x';
/** A view's page id: deterministic, from the view's id. */
export const pageIdOf = (viewId: string): string => `page_${slug(viewId.replace(':', '_'))}`;

/** The link metadata of a node, if it has one. */
export function viewLinkOf(meta: Record<string, unknown> | undefined): ViewLinkMeta | null {
  const l = meta?.viewLink as ViewLinkMeta | undefined;
  return l && typeof l.page === 'string' ? l : null;
}

/** Draw every view with the import's pipeline and gather the pages into one document. */
/** `clock`: a timer for tools (the compiler reads no clock itself; `ms` is 0 without one). */
export function compileViews(set: ViewSet, options: BuildOptions = {}, title = 'Diagram', clock: () => number = () => 0): { file: DiagramFile; pages: ViewPage[] } {
  const pages: ViewPage[] = [];
  for (const view of set.views) {
    const t0 = clock();
    let doc: Doc = docOfFlowIR(view.graph, { ...options, dir: view.dir, title: view.title });
    let plan = lastPlan()?.name ?? null;
    if (view.alt) {
      // the other drawing ships only when the objective prefers it (P9)
      const alt = docOfFlowIR(view.alt, { ...options, dir: view.dir, title: view.title });
      if (comparePenalty(evaluateOnce(alt, view.dir).penalty, evaluateOnce(doc, view.dir).penalty) < 0) { doc = alt; plan = lastPlan()?.name ?? null; }
    }
    const ms = clock() - t0;
    doc.title = view.title;
    for (const [id, link] of view.links) {
      const n = doc.nodes[id];
      if (!n) continue;
      n.meta = { ...(n.meta ?? {}), viewLink: { page: pageIdOf(link.view), nodes: link.nodes, kind: link.kind } satisfies ViewLinkMeta };
    }
    pages.push({ view, page: { id: pageIdOf(view.id), name: view.kind === 'overview' ? 'Overview' : view.title, doc }, plan, ms });
  }
  const first = pages[0].page;
  return {
    file: { id: `file_${first.doc.id}`, version: 2, title, pages: pages.map((p) => p.page), activePageId: first.id, meta: { views: { by: set.by, source: set.source } } },
    pages,
  };
}
