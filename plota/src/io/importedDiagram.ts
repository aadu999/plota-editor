/**
 * The shape every "foreign clipboard" importer produces.
 *
 * It is deliberately *not* a full `Doc`: a paste is merged into the page the
 * user is already on, so theme/layers/export options must not travel with it.
 * `importedToDoc` wraps one in a real `Doc` for the rare full-document path.
 */
import type { DEdge, DNode, Doc, ID } from '../engine/types.ts';
import type { AssetTable } from '../assets/images';
import { THEME } from '../engine/theme.ts';
import { contentId } from '../layout/fingerprint.ts';

export interface ImportedDiagram {
  title: string;
  width: number;
  height: number;
  nodes: Record<ID, DNode>;
  edges: Record<ID, DEdge>;
  order: ID[];
  warnings: string[];
  /**
   * The reading axis the source asked for — `'LR'`, `'RL'`, `'TB'`, `'TD'`,
   * `'BT'` — when it said so.
   *
   * The geometry that arrives here is already laid out along it, so nothing
   * needs this to *place* anything. It matters afterwards: Auto layout, Tidy
   * and the AI `auto_layout` op all re-run the layout, and without this the
   * only record of "the author wrote `flowchart LR`" was gone by the time they
   * asked. `docToImported` used to drop the whole of `doc.meta`, so a pasted
   * LR chart re-laid itself out top-to-bottom the first time anything tidied
   * it — which is exactly how it was reported.
   */
  direction?: string;
  /**
   * The pictures the nodes point at.
   *
   * A node never carries its own artwork: it carries `image.src = 'asset:<id>'`
   * and the bytes live once in `Doc.meta.assets`. This type had no way to
   * express that, so every import that went through it arrived with live nodes
   * and dangling asset ids. Measured on a document of three `kind:'icon'` nodes
   * whose artwork existed only in `meta.assets`: "Import into this page" gave
   * 3 shapes, 0 assets and 0 painted images, while "Import as new document"
   * (which bypasses this type and hands the whole Doc to `loadFile`) gave
   * 3 assets and 3 painted images from the identical file.
   */
  assets?: AssetTable;
  /**
   * The source draws frames, so its connectors must paint above the shapes.
   *
   * See the note in `mermaidFlowchart.ts` where this is set: a `group` has an
   * opaque fill, and the default paint order put every connector inside a
   * Mermaid subgraph underneath its own frame.
   */
  edgesOnTop?: boolean;
  /** Suggested diagram classification, kicker & legend strip (`[kind, label][]`) for Vision/AI imports. */
  kicker?: string;
  diagramType?: string;
  legend?: Array<[string, string]>;
}

export type ImportOk = { ok: true; diagram: ImportedDiagram };
export type ImportErr = { ok: false; error: string };
export type ImportOutcome = ImportOk | ImportErr;

export const emptyDiagram = (title = 'Pasted diagram'): ImportedDiagram => ({
  title, width: 1280, height: 800, nodes: {}, edges: {}, order: [], warnings: [],
});

/** Recompute width/height from the content so the merge offset behaves. */
export function fitDiagram(diagram: ImportedDiagram): ImportedDiagram {
  const nodes = Object.values(diagram.nodes);
  if (nodes.length) {
    const hasLegend = Boolean(diagram.legend?.length);
    const legendRoom = hasLegend ? 84 : 0;
    diagram.width = Math.max(320, Math.round(Math.max(...nodes.map((n) => n.x + n.w)) + 40));
    diagram.height = Math.max(240, Math.round(Math.max(...nodes.map((n) => n.y + n.h)) + 40 + legendRoom));
  }
  return diagram;
}

/** Promote an imported diagram to a standalone document. */
export function importedToDoc(
  diagram: ImportedDiagram,
  // Content-derived by default so the same paste twice yields the same
  // document. Callers that need a distinct id still pass one.
  id = contentId('imp', `${diagram.title}|${diagram.order.join(',')}`),
): Doc {
  const hasOpaqueContainer = Object.values(diagram.nodes).some(
    (n) => n.kind === 'group' && (n.style?.fillOpacity ?? 0) > 0.15,
  );
  return {
    id,
    version: 1,
    title: diagram.title,
    ...(diagram.kicker ? { kicker: diagram.kicker } : {}),
    ...(diagram.kicker ? { banner: true } : {}),
    width: diagram.width,
    height: diagram.height,
    nodes: diagram.nodes,
    edges: diagram.edges,
    order: diagram.order,
    ...((diagram.edgesOnTop || hasOpaqueContainer) ? { edgesOnTop: true } : {}),
    layers: [{ id: 'base', name: 'Base', visible: true, locked: false }],
    theme: THEME,
    // Keep the artwork. This used to be a bare `{ source }`, which discarded
    // `assets` on the way through and left every `asset:` reference dangling.
    meta: {
      source: 'clipboard-import',
      ...(diagram.direction ? { direction: diagram.direction } : {}),
      ...(diagram.assets ? { assets: diagram.assets } : {}),
      ...(diagram.diagramType ? { diagramType: diagram.diagramType } : {}),
      ...(diagram.legend?.length ? { legend: diagram.legend } : {}),
    },
  };
}
