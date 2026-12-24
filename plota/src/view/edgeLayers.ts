/**
 * Which connectors paint under the shapes and which paint over them — one
 * decision, shared by the canvas (`canvas/Canvas.tsx`) and the exporter
 * (`io/exportSvg.ts`) so what you see and what you get cannot drift.
 *
 * The reported defect: "there is no option to bring all connectors to front
 * over the shape". Per-edge `z > 0` already lifts *one* connector, but a
 * `group`/`lane`/`plane` has an opaque fill, so every connector that crosses
 * one disappears under it and the only cure was lifting each of them by hand.
 * Measured on the bundled `k8s-cluster` template, a connector runs straight
 * under a container that is painted after it, which is exactly the report.
 *
 * `Doc.edgesOnTop` is the document-level switch. **Absent means on**: every
 * connector paints above every shape unless the document says `false`. It
 * was the other way round, so that no saved diagram changed appearance, and
 * the result was that connectors vanished under frames in every document that
 * had not been told otherwise — reported again as "bring the connectors to the
 * front" across all kinds of diagram. An explicit `false` (the toggle turned
 * off) keeps the old per-edge `z` split. Labels are unaffected: they already
 * live in their own layer above everything (`tests/edgeLabelPaintOrder.test.mjs`).
 */

/** The minimum of `Doc` this module reads, so it stays testable without a store. */
export interface EdgeLayerDoc {
  edgesOnTop?: boolean;
}

/** An edge, as far as paint order is concerned. */
export interface ZEdge {
  z?: number;
}

/** Absent means on: a connector hidden under a frame is a defect, not a style. */
export const EDGES_ON_TOP_DEFAULT = true;

/** Is this document painting every connector above every shape? */
export function edgesOnTop(doc: EdgeLayerDoc | null | undefined): boolean {
  return (doc?.edgesOnTop ?? EDGES_ON_TOP_DEFAULT) !== false;
}

/**
 * Let arriving content ask for connectors in front, if the page has not said.
 *
 * The same first-to-speak rule as the declared axis and the declared title, and
 * for the same reason. Pasting a Mermaid chart with subgraphs onto a blank
 * canvas must show its connectors — the frames are opaque and would otherwise
 * swallow every one of them. Pasting it into a page where somebody has already
 * made this choice must not overturn it: `edgesOnTop` is a *document* setting
 * with a toolbar toggle, so an explicit `false` is a decision, not an absence.
 *
 * Returns whether it took effect, which is the part worth asserting.
 */
export function adoptEdgesInFront(
  target: { edgesOnTop?: boolean },
  arriving: { edgesOnTop?: boolean } | undefined,
): boolean {
  if (!arriving?.edgesOnTop || target.edgesOnTop !== undefined) return false;
  target.edgesOnTop = true;
  return true;
}

/**
 * Split the connectors into the group drawn before the shapes and the group
 * drawn after them. With `onTop` set every connector lands in `over`, which is
 * the whole point of the setting; otherwise the per-edge `z` decides, as it
 * always did.
 *
 * Order within each group is preserved, so a document's connector order (and
 * therefore which connector wins where two overlap) is unchanged.
 */
export function splitEdgeLayers<E extends ZEdge>(
  edges: readonly E[], onTop: boolean,
): { under: E[]; over: E[] } {
  if (onTop) return { under: [], over: [...edges] };
  return {
    under: edges.filter((e) => !((e.z ?? 0) > 0)),
    over: edges.filter((e) => (e.z ?? 0) > 0),
  };
}
