/**
 * The view IR (A0 Phase 9, PR 9.2): a chart too large to read as one
 * drawing is drawn as several — an overview where each section is one block
 * and the connectors between sections are aggregated, and one detail view
 * per section with boundary stubs for its outside connections — linked to
 * each other. Each view is an ordinary flowchart model (`FlowGraphIR`), so
 * the existing pipeline (plan, constructors, optimiser, router) draws it.
 *
 * The technique is published: topological decomposition into components
 * laid out separately and then composed (Archambault, Munzner, Auber,
 * "TopoLayout", IEEE TVCG 13(2) 2007); a hierarchy of navigable views of a
 * large graph, a summary on top and the members of a cluster on demand
 * (Abello, van Ham, Krishnan, "ASK-GraphView", IEEE TVCG 12(5) 2006);
 * clustered graphs drawn with the clusters as abstract nodes (Eades & Feng,
 * "Multilevel visualization of clustered graphs", Graph Drawing 1996).
 * The decomposition rules, the stubs and their labels are ours.
 */
import type { FlowGraphIR } from '../../../io/mermaidFlowchart.ts';

/** Where a node of one view leads: another view, and the nodes it stands for there. */
export interface ViewLink {
  /** the view it opens */
  view: string;
  /** the nodes of that view it stands for (empty: the view as a whole) */
  nodes: string[];
  /** `drill`: a section block opens its detail; `continue`: a stub continues in another view */
  kind: 'drill' | 'continue';
}

export interface GraphView {
  /** `overview`, or `detail:<section id>` */
  id: string;
  kind: 'overview' | 'detail';
  title: string;
  /** the top-level section a detail view draws (null: the overview) */
  section: string | null;
  /** the chart's direction word for this view (a section's own `direction` for its detail) */
  dir: string;
  graph: FlowGraphIR;
  /**
   * Another drawing of the same view the pages judge against `graph` on the
   * routed document (the overview with mutual pairs as one two-headed
   * connector); absent when there is nothing to choose between.
   */
  alt?: FlowGraphIR;
  /** node id in this view → where it leads */
  links: Map<string, ViewLink>;
  /** the nodes of this view that are boundary stubs (stand for shapes drawn in another view) */
  stubs: Set<string>;
}

export interface ViewSet {
  /** what the chart was decomposed by */
  by: 'sections';
  views: GraphView[];
  /** the source chart's size, for reports */
  source: { shapes: number; connectors: number; sections: number };
}
