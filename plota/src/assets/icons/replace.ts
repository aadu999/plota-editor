/**
 * Replacing the picture on a shape that already exists.
 *
 * Until now the icon library could only ever *add*: every tile placed a new
 * node. Swapping one icon for another meant deleting the old shape, which took
 * its connectors, its group membership, its size, its style and its position
 * with it — so in practice people redrew that corner of the diagram. Reported
 * as: "there is no option to replace an icon by selecting the icon and search
 * for a replacement and replace."
 *
 * A replace changes exactly two things — the picture and, when the label was
 * the old icon's name, the label — and leaves everything else the node has.
 *
 * The selection rules and the label rule are pure and unit-tested; only
 * `replaceIconOnNodes` touches the store.
 */
import type { DNode, ID } from "../../engine/types"
import { useEditor } from "../../engine/store"
import { upsertAssetDraft } from "../images"
import { svgDataURL, ICON_INK } from "./index"
import { nextIconLabel, replaceableIconIds } from "./replaceRules"

export {
  iconDropTarget,
  nextIconLabel,
  replaceableIconIds,
} from "./replaceRules"

/**
 * Swap in a picture that is already a data URL. One undo step.
 *
 * The drag-and-drop path needs this: the palette arms the glyph it is dragging
 * as a finished `src`, and for an Iconify icon that string is the only copy —
 * it was fetched for the drag and is in no bundled catalogue. Re-resolving by
 * id would find nothing and silently do nothing.
 */
export function replaceIconSrcOnNodes(
  ids: readonly ID[],
  entry: { id: string; name: string; src: string },
): number {
  const st = useEditor.getState()
  const targets = replaceableIconIds(st.doc, ids)
  if (!targets.length) return 0
  st.mutate(`Replace icon with ${entry.name}`, (d) => {
    const assetId = upsertAssetDraft(d, {
      src: entry.src,
      w: 24,
      h: 24,
      name: entry.name,
      mime: "image/svg+xml",
    })
    for (const id of targets) paint(d.nodes[id], assetId, entry)
  })
  return targets.length
}

/** The one place a node's picture and caption are rewritten. */
function paint(
  n: DNode | undefined,
  assetId: string,
  entry: { id: string; name: string },
): void {
  if (!n) return
  const oldName =
    (n.image?.alt as string | undefined) ??
    (n.meta?.iconName as string | undefined)
  n.text = nextIconLabel(n.text, oldName, entry.name)
  n.image = {
    ...(n.image ?? {}),
    src: "asset:" + assetId,
    assetId,
    fit: n.image?.fit ?? "contain",
    alt: entry.name,
    naturalW: 24,
    naturalH: 24,
  }
  n.meta = { ...(n.meta ?? {}), iconId: entry.id }
}

/**
 * Swap the picture on every replaceable node in `ids`. One undo step.
 * Returns how many nodes changed.
 */
export function replaceIconOnNodes(
  ids: readonly ID[],
  entry: { id: string; name: string; svg: string },
  colour = ICON_INK,
): number {
  const st = useEditor.getState()
  const targets = replaceableIconIds(st.doc, ids)
  if (!targets.length) return 0
  const src = svgDataURL(entry.svg, colour)
  st.mutate(`Replace icon with ${entry.name}`, (d) => {
    const assetId = upsertAssetDraft(d, {
      src,
      w: 24,
      h: 24,
      name: entry.name,
      mime: "image/svg+xml",
    })
    for (const id of targets) paint(d.nodes[id], assetId, entry)
  })
  return targets.length
}
